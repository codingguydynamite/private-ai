import { join, relative } from "node:path";
import * as vscode from "vscode";
import { listTracked } from "../core/ignore";
import { projectStorage, readConnection } from "../core/project-storage";
import { StateStore } from "../core/state";
import { SyncEngine } from "../core/sync-engine";
import type { SyncUi } from "../core/types";
import { PrivateRepo } from "../git/private-repo";
import { readSettings } from "./settings";
export async function services(ctx: vscode.ExtensionContext, uri: vscode.Uri) {
	const storage = await projectStorage(
		ctx.globalStorageUri.fsPath,
		uri.toString(),
	);
	const state = new StateStore(storage);
	const settings = {
		...readSettings(vscode.workspace.getConfiguration("privateAiConfig", uri)),
		...(await readConnection(storage)),
	};
	const repo = new PrivateRepo(join(storage, "repo"), settings.branch);
	const engine = (root: string, ui: SyncUi) =>
		new SyncEngine(
			state,
			repo,
			{
				...settings,
				storage,
				workspaceRoot: root,
				hasUnsavedChanges: (dest) => workspaceFileIsDirty(root, dest),
			},
			ui,
			async (dest) => (await listTracked(root)).has(dest),
			() => listTracked(root),
		);
	return { ctx, uri, storage, state, settings, repo, engine };
}
export type Services = Awaited<ReturnType<typeof services>>;
export function workspaceFileIsDirty(root: string, dest: string): boolean {
	const path = join(root, dest);
	return vscode.workspace.textDocuments.some(
		(document) =>
			document.isDirty && relative(path, document.uri.fsPath) === "",
	);
}
export async function targetFolder(uri?: string) {
	if (uri === undefined) return folder();
	return vscode.workspace.workspaceFolders?.find(
		(candidate) => candidate.uri.toString() === uri,
	);
}
export async function folder() {
	const folders = vscode.workspace.workspaceFolders;
	if (folders?.length === 1) return folders[0];
	return vscode.window.showWorkspaceFolderPick({
		placeHolder: "Choose the workspace folder",
	});
}
