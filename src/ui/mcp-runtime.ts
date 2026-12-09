import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as v from "vscode";
import { atomicWrite, readIfExists } from "../core/fsx";
import { accessPath, settingsPath } from "../mcp/access";
import { services } from "./services";

export function mcpRuntimePath(ctx: v.ExtensionContext) {
	return join(ctx.globalStorageUri.fsPath, "mcp", "server.js");
}

export async function installMcpRuntime(ctx: v.ExtensionContext) {
	const target = mcpRuntimePath(ctx);
	const source = await readFile(join(ctx.extensionPath, "dist", "mcp.js"));
	const installed = await readIfExists(target);
	if (!installed || !source.equals(installed))
		await atomicWrite(target, source);
	return target;
}

// Keep registrations valid across extension upgrades and keep the external
// process in sync with changes to managed paths for an open linked workspace.
export function maintainMcpAccess(
	ctx: v.ExtensionContext,
	onRefresh?: () => void,
) {
	if (!ctx.globalStorageUri) return;
	async function refresh() {
		if (!(await readIfExists(mcpRuntimePath(ctx)))) return;
		await installMcpRuntime(ctx);
		// Per-workspace storage: grants live under the window's workspace root.
		const s = services(ctx);
		for (const folder of v.workspace.workspaceFolders ?? []) {
			const id = s.state.projectIdFor(folder.uri.toString());
			if (await readIfExists(await accessPath(s.storage, id))) {
				await atomicWrite(
					await settingsPath(s.storage, id),
					JSON.stringify(s.settings),
				);
			}
		}
	}
	let pending = Promise.resolve();
	const schedule = () => {
		pending = pending
			.then(refresh)
			.then(onRefresh)
			.catch(() => {
				void v.window.showWarningMessage(
					"Could not refresh the external Private AI connection.",
				);
			});
	};
	schedule();
	ctx.subscriptions.push(
		v.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration("privateAiConfig")) schedule();
		}),
		v.workspace.onDidChangeWorkspaceFolders(schedule),
	);
}
