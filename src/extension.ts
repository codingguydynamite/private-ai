import * as v from "vscode";
import { version } from "../package.json";
import { validateDestPath } from "./core/paths";
import { Blocked } from "./core/project-ops";
import { redact } from "./git/git";
import { command, handledCommands, showBlocked } from "./ui/commands";
import { installConflictEditor } from "./ui/conflict-editor";
import { installCopilotMcp } from "./ui/copilot-mcp";
import { installGitSync } from "./ui/git-sync";
import { maintainMcpAccess } from "./ui/mcp-runtime";
import { bringBackIntoSync } from "./ui/outside-sync";
import { type Services, services, targetFolder } from "./ui/services";
import { syncCommand } from "./ui/sync-command";
import { installTree } from "./ui/tree";
import { installDocuments } from "./ui/virtual-docs";
import { trackUninstallStorage } from "./uninstall/cleanup";
import { prepareInstallation } from "./uninstall/installation";

const treeChangingCommands = new Set([
	"connectRepository",
	"disconnectRepository",
	"createProject",
	"linkProject",
	"unlinkProject",
	"sync",
	"pull",
	"reviewConflict",
	"bringBackIntoSync",
]);

function fileArguments(args: unknown[]): [string?, string?] {
	const element = args[0];
	const values: unknown[] =
		element &&
		typeof element === "object" &&
		"arguments" in element &&
		Array.isArray(element.arguments)
			? element.arguments
			: args;
	return [
		typeof values[0] === "string" ? values[0] : undefined,
		typeof values[1] === "string" ? values[1] : undefined,
	];
}

export async function activate(ctx: v.ExtensionContext) {
	const log = v.window.createOutputChannel("Private AI");
	ctx.subscriptions.push(log);
	if (
		ctx.globalStorageUri &&
		ctx.extensionMode === v.ExtensionMode.Production
	) {
		const storage = ctx.globalStorageUri.fsPath;
		await trackUninstallStorage(ctx.extensionPath, storage).catch(() => {
			log.appendLine("Could not prepare Private AI uninstall cleanup.");
		});
		const archive = await prepareInstallation(
			ctx.extensionPath,
			storage,
			version,
		);
		if (archive)
			void v.window
				.showInformationMessage(
					"Private AI was reinstalled. Previous connections and local clones were archived.",
					"Show Backup",
				)
				.then((choice) => {
					if (choice === "Show Backup")
						return v.commands.executeCommand(
							"revealFileInOS",
							v.Uri.file(archive),
						);
				});
	}
	let running = false;
	async function runExclusive<T>(
		work: () => Promise<T>,
	): Promise<T | undefined> {
		if (running) return;
		running = true;
		try {
			return await work();
		} finally {
			running = false;
		}
	}

	const refreshCopilot = installCopilotMcp(ctx);
	maintainMcpAccess(ctx, refreshCopilot);
	installDocuments(ctx);
	installConflictEditor(ctx);
	const refreshTree = installTree(ctx);
	installGitSync(ctx, refreshTree, runExclusive);
	for (const name of [
		...handledCommands,
		"refresh",
		"reviewConflict",
		"bringBackIntoSync",
	] as const) {
		ctx.subscriptions.push(
			v.commands.registerCommand(
				`privateAiConfig.${name}`,
				(...args: unknown[]) =>
					runExclusive(async () => {
						let s: Services | undefined;
						log.appendLine(redact(name));
						try {
							const [uri, dest] = fileArguments(args);
							if (name === "refresh") return await refreshTree();
							const folder = await targetFolder(uri);
							if (!folder) return;
							s = await services(ctx, folder.uri);
							if (name === "bringBackIntoSync")
								return await bringBackIntoSync(s, folder.uri.toString(), dest);
							if (name === "reviewConflict") {
								return await syncCommand(
									"sync",
									s,
									folder.uri.toString(),
									dest === undefined ? undefined : validateDestPath(dest),
								);
							}
							if (name === "sync" && uri !== undefined)
								return await syncCommand(name, s, uri);
							return await command(name, s);
						} catch (error) {
							try {
								if (!s || !(error instanceof Blocked)) throw error;
								if (
									error.reason === "locked" &&
									(name === "connectRepository" || name === "linkProject")
								) {
									void v.window.showInformationMessage(
										"Another Private AI operation is using the repository. Retry when it finishes.",
									);
								} else await showBlocked(s, error.reason);
							} catch (failure) {
								if (failure instanceof Blocked && failure.reason === "locked")
									return;
								void v.window.showErrorMessage(
									"Private AI could not complete " +
										name +
										". Check the repository connection and file permissions.",
								);
							}
						} finally {
							if (
								name === "connectRepository" ||
								name === "disconnectRepository" ||
								name === "configureMcp" ||
								name === "linkProject" ||
								name === "unlinkProject"
							)
								refreshCopilot?.();
							if (treeChangingCommands.has(name)) void refreshTree();
						}
					}),
			),
		);
	}
}
