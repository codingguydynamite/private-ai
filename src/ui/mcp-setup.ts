import { execFile } from "node:child_process";
import { access as canAccess } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import * as v from "vscode";
import { atomicWrite, removeIfExists } from "../core/fsx";
import { withLock } from "../core/project-ops";
import { readConnection } from "../core/project-storage";
import {
	accessPath,
	accessSchema,
	loadAccess,
	settingsPath,
} from "../mcp/access";
import { codexLaunchArgs, resolveCodex } from "./codex-launch";
import { supportsCopilotMcp } from "./copilot-mcp";
import { installMcpRuntime } from "./mcp-runtime";
import { type Services, targetFolder } from "./services";
import { quoteShellArgument } from "./shell-arguments";

const claudeRegistrationArgs = [
	"mcp",
	"add",
	"--transport",
	"stdio",
	"--scope",
	"local",
	"private-ai",
	"--",
	"node",
];

async function claudeExecutable(): Promise<string> {
	const extension = v.extensions.getExtension("anthropic.claude-code");
	if (extension) {
		const binary = process.platform === "win32" ? "claude.exe" : "claude";
		const bundled = join(
			extension.extensionPath,
			"resources",
			"native-binary",
			binary,
		);
		try {
			await canAccess(bundled);
			return bundled;
		} catch {
			/* The CLI may be installed separately on the workspace host. */
		}
	}
	return "claude";
}

export async function configureMcp(s: Services) {
	if (!v.workspace.isTrusted) return;
	const f = await targetFolder(s.uri.toString());
	if (!f) return;
	const project = (await s.state.listWorkspaceLinks({ readOnly: true })).find(
		(p) => p.workspaceUri === f.uri.toString(),
	);
	if (!project) {
		void v.window.showWarningMessage(
			"Link this workspace to a private project first.",
		);
		return;
	}
	const connection = await readConnection(s.storage);
	const path = await accessPath(s.storage, project.workspaceId);
	const copilot = "Connect GitHub Copilot";
	const claude = "Connect Claude Code";
	const claudeCommand = "Copy Claude Code MCP command";
	const claudeDesktop = "Copy Claude Desktop MCP configuration";
	const launch = "Start Codex with Private AI";
	const codex = "Copy Codex MCP configuration";
	const copy = "Copy settings for another MCP client";
	const action = await v.window.showQuickPick(
		[
			...(supportsCopilotMcp() ? [copilot] : []),
			claude,
			claudeCommand,
			claudeDesktop,
			launch,
			codex,
			copy,
			"Disconnect external agents",
		],
		{
			title: `Connect an external agent to ${project.projectId}`,
			placeHolder:
				"Connecting allows conflict text to reach the agent and its provider, and authorizes requested syncs, including conflict resolutions, deletions and pushes.",
		},
	);
	if (!action) return;
	if (action === "Disconnect external agents") {
		await withLock(s.storage, () => removeIfExists(path));
		void v.window.showInformationMessage(
			"External sync access revoked for this project.",
		);
		return;
	}
	if (
		action === copilot &&
		(await v.window.showWarningMessage(
			"Connect GitHub Copilot to this Private AI project?",
			{
				modal: true,
				detail:
					"Copilot and its model provider may receive conflict text. Copilot can apply requested conflict resolutions and deletions and push changes to the private branch.",
			},
			"Connect",
		)) !== "Connect"
	)
		return;
	const shell =
		action === claudeCommand
			? await v.window.showQuickPick(["PowerShell", "Bash / Zsh"], {
					title: "Choose your terminal shell",
				})
			: undefined;
	if (action === claudeCommand && !shell) return;
	const cli =
		action === launch
			? await v.window.withProgress(
					{
						location: v.ProgressLocation.Notification,
						title: "Locating Codex CLI",
					},
					() =>
						resolveCodex(
							v.extensions.getExtension("openai.chatgpt")?.extensionPath,
						),
				)
			: undefined;
	if (action === launch && !cli) {
		void v.window.showWarningMessage(
			"Codex CLI was not found on this workspace host. Install the Codex extension or run npm install -g @openai/codex, reload VS Code and try again.",
		);
		return;
	}
	if (
		!connection?.connectionId ||
		connection.remote !== s.settings.remote ||
		connection.branch !== s.settings.branch
	) {
		void v.window.showWarningMessage("Connect this project repository first.");
		return;
	}
	const access = accessSchema.parse({
		connectionId: connection.connectionId,
		root: f.uri.fsPath,
		workspaceId: project.workspaceId,
		linkedAt: project.linkedAt,
		projectId: project.projectId,
		settings: s.settings,
	});
	const server = await installMcpRuntime(s.ctx);
	const args = [
		server,
		s.storage,
		project.workspaceId,
		connection.connectionId,
	];
	let clipboardText: string | undefined;
	if (action === claude) {
		try {
			await promisify(execFile)(
				await claudeExecutable(),
				[...claudeRegistrationArgs, ...args],
				{ cwd: f.uri.fsPath, timeout: 15000, windowsHide: true },
			);
		} catch {
			void v.window.showWarningMessage(
				"Claude registration failed. Check that the Claude CLI is installed and remove an existing local private-ai registration before reconnecting.",
			);
			return;
		}
	} else if (shell) {
		const quotedArgs = args.map((arg) =>
			quoteShellArgument(arg, shell === "PowerShell" ? "powershell" : "posix"),
		);
		clipboardText = ["claude", ...claudeRegistrationArgs, ...quotedArgs].join(
			" ",
		);
	} else if (action !== launch && action !== copilot) {
		clipboardText =
			action === codex
				? `[mcp_servers.private-ai]\ncommand = "node"\nargs = ${JSON.stringify(args)}\n`
				: JSON.stringify(
						{ mcpServers: { "private-ai": { command: "node", args } } },
						null,
						2,
					);
	}
	await withLock(s.storage, async () => {
		if (
			(await readConnection(s.storage))?.connectionId !==
			connection.connectionId
		)
			throw new Error("Connection changed");
		const previous = await loadAccess(s.storage, project.workspaceId).catch(
			() => undefined,
		);
		const keepCopilot =
			previous?.access.copilot &&
			previous.access.settings.remote === access.settings.remote &&
			previous.access.settings.branch === access.settings.branch;
		if (action === copilot || keepCopilot) access.copilot = true;
		await atomicWrite(
			await settingsPath(s.storage, project.workspaceId),
			JSON.stringify(access.settings),
		);
		await atomicWrite(path, JSON.stringify(access));
	});
	if (cli) {
		const task = new v.Task(
			{ type: "private-ai-codex" },
			f,
			"Codex",
			"Private AI",
			new v.ProcessExecution(
				cli.binary,
				[...cli.prefix, ...codexLaunchArgs(args)],
				{ cwd: f.uri.fsPath },
			),
		);
		task.presentationOptions = { focus: true, panel: v.TaskPanelKind.New };
		await v.tasks.executeTask(task);
		return;
	}
	if (clipboardText) await v.env.clipboard.writeText(clipboardText);
	let message = "Private AI MCP launch settings copied.";
	if (action === copilot) {
		message =
			"Private AI MCP is available to GitHub Copilot. Open Copilot Chat in this workspace and ask it to sync your AI files.";
	} else if (action === claude) {
		message =
			"Claude Code connected. Restart its session to load the sync tools.";
	} else if (action === claudeCommand) {
		message =
			"Command copied. Run it from the linked folder with the Claude CLI, then start a new Claude Code session.";
	} else if (action === claudeDesktop) {
		message =
			"Configuration copied. In Claude Desktop, go to Settings → Developer → Edit Config. Add private-ai to mcpServers, then restart Claude Desktop.";
	}
	void v.window.showInformationMessage(message);
}
