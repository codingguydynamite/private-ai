import { randomUUID } from "node:crypto";
import { join } from "node:path";
import * as vscode from "vscode";
import { applyIgnore, computeEntries, workspacePrefix } from "../core/ignore";
import { validateDestPath } from "../core/paths";
import { Blocked, withLock } from "../core/project-ops";
import { isExcludedName, matchesPattern } from "../core/scanner";
import type { WorkspaceLink } from "../core/types";
import { clientFileIgnored, clientGitPath } from "../git/client-file";
import { untrackCommand } from "./outside-sync-guide";
import { type Services, targetFolder } from "./services";
import { preview, syncCommand } from "./sync-command";

const historyUrl =
	"https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository";

async function explainTracking(root: string, dest: string): Promise<boolean> {
	const path = await clientGitPath(root, dest);
	if (!path) return false;
	const copy = "Copy untrack command";
	const history = "Open history-rewrite guide";
	const choice = await vscode.window.showWarningMessage(
		`Project Git tracks ${path}.`,
		{
			modal: true,
			detail:
				"Copy untrack command: run it from the Git repository root to keep your local copy and stage the removal. Review the staged change before committing.\n\nThe guide opens GitHub Docs for a manual history rewrite to remove old copies.",
		},
		copy,
		history,
	);
	if (choice === history) {
		await vscode.env.openExternal(vscode.Uri.parse(historyUrl));
		return false;
	}
	if (choice !== copy) return false;
	const shell = await vscode.window.showQuickPick(
		["PowerShell", "Bash / Zsh"],
		{ title: "Choose your terminal shell" },
	);
	if (!shell) return false;
	await vscode.env.clipboard.writeText(
		untrackCommand(path, shell === "PowerShell" ? "powershell" : "posix"),
	);
	return (
		(await vscode.window.showInformationMessage(
			"Command copied. Run it in your terminal, review and commit the removal, then recheck this file.",
			"Recheck",
		)) === "Recheck"
	);
}

async function protectFile(
	s: Services,
	root: string,
	project: WorkspaceLink,
	dest: string,
): Promise<boolean> {
	if (await clientFileIgnored(root, dest)) return true;
	const target = s.settings.ignoreTarget;
	if (target === "none") {
		void vscode.window.showInformationMessage(
			"Add a Git ignore rule for this path, then run Sync. Automatic ignore updates are off.",
		);
		return false;
	}
	const label =
		target === "exclude" ? "local Git exclude file" : "workspace .gitignore";
	if (
		(await vscode.window.showWarningMessage(
			`Update the ${label} before syncing this file?`,
			{
				modal: true,
				detail:
					target === "gitignore"
						? "This updates the managed block in a project file."
						: "This updates the managed block in your local clone.",
			},
			"Update ignore rules",
		)) !== "Update ignore rules"
	)
		return false;

	return withLock(s.storage, async () => {
		const prefix = await workspacePrefix(root);
		if (prefix === undefined) return false;
		const view = await preview(s, root, project);
		if (
			view.tracked.has(dest) ||
			!view.plan.items.some((item) => item.dest === dest)
		)
			return false;
		if (
			target === "gitignore" &&
			vscode.workspace.textDocuments.some(
				(doc) => doc.isDirty && doc.uri.fsPath === join(root, ".gitignore"),
			)
		) {
			void vscode.window.showWarningMessage(
				"Save .gitignore before updating its managed block.",
			);
			return false;
		}
		const entries = computeEntries(
			view.plan.items.map((item) => item.dest),
			s.settings.patterns,
			view.tracked,
			prefix,
		);
		await applyIgnore(
			root,
			target,
			entries,
			join(s.storage, "backups", project.workspaceId, randomUUID()),
		);
		if (await clientFileIgnored(root, dest)) return true;
		void vscode.window.showWarningMessage(
			"Git still lists this path as eligible for staging. Check for an overriding ignore rule.",
		);
		return false;
	});
}

export async function bringBackIntoSync(
	s: Services,
	workspaceUri?: string,
	path?: string,
): Promise<void> {
	const folder = await targetFolder(workspaceUri);
	if (!folder || path === undefined) {
		void vscode.window.showInformationMessage(
			"Choose a file under Outside sync in the Private AI view.",
		);
		return;
	}
	const dest = validateDestPath(path);
	const root = folder.uri.fsPath;
	const project = (await s.state.listWorkspaceLinks({ readOnly: true })).find(
		(item) => item.workspaceUri === folder.uri.toString(),
	);
	if (!project) throw new Blocked("not-linked");
	if (!(await s.repo.isConnectedTo(s.settings.remote)))
		throw new Blocked("not-connected");
	if ((await s.repo.checkedOutBranch()) !== s.settings.branch)
		throw new Blocked("clone-wrong-branch");

	let view = await preview(s, root, project);
	const reason = view.skipReasons.get(dest);
	if (reason === "excluded") {
		const parts = dest.split("/");
		if (
			parts.some(
				(part) => isExcludedName(part) || part.toLowerCase() === "node_modules",
			)
		) {
			void vscode.window.showInformationMessage(
				"A built-in exclusion protects this path. Choose a supported path for shareable settings.",
			);
		} else if (
			matchesPattern(dest, s.settings.excludes) ||
			s.settings.excludes.includes(`${dest}/`)
		) {
			await vscode.commands.executeCommand(
				"workbench.action.openSettings",
				"privateAiConfig.excludePatterns",
			);
		}
		return;
	}
	if (reason && reason !== "client-owned") return;
	if (view.tracked.has(dest)) {
		if (!(await explainTracking(root, dest))) return;
		view = await preview(s, root, project);
		if (view.tracked.has(dest)) {
			void vscode.window.showInformationMessage(
				"The path is still tracked. Finish the Git step, then use Bring back into sync again.",
			);
			return;
		}
	}
	if (!view.plan.items.some((item) => item.dest === dest)) {
		void vscode.window.showInformationMessage(
			"This path is not currently eligible. Check the managed and excluded patterns.",
		);
		return;
	}
	if (
		(await workspacePrefix(root)) !== undefined &&
		!(await protectFile(s, root, project, dest))
	)
		return;
	if (
		(await vscode.window.showInformationMessage(
			"This file is eligible for the next workspace sync.",
			"Sync",
		)) === "Sync"
	) {
		await syncCommand("sync", s, folder.uri.toString());
	}
}
