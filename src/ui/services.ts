import { join, relative } from "node:path";
import * as vscode from "vscode";
import { listTracked } from "../core/ignore";
import { StateStore } from "../core/state";
import { SyncEngine } from "../core/sync-engine";
import type { SyncUi } from "../core/types";
import { repoDir, workspaceRoot } from "../core/workspace-paths";
import { PrivateRepo } from "../git/private-repo";
import { readSettings } from "./settings";

const connectionKey = "connection";

export interface Connection {
	remote: string;
	branch: string;
}

export function readConnection(
	ctx: vscode.ExtensionContext,
): Connection | undefined {
	return ctx.workspaceState.get<Connection>(connectionKey);
}

export async function writeConnection(
	ctx: vscode.ExtensionContext,
	connection: Connection,
): Promise<void> {
	await ctx.workspaceState.update(connectionKey, connection);
}

export async function clearConnection(
	ctx: vscode.ExtensionContext,
): Promise<void> {
	await ctx.workspaceState.update(connectionKey, undefined);
}

export function workspaceUri(): string | undefined {
	const folders = vscode.workspace.workspaceFolders;
	if (!folders?.length) return undefined;
	return folders[0].uri.toString();
}

export function services(ctx: vscode.ExtensionContext) {
	const workspace = workspaceUri();
	const base = ctx.globalStorageUri.fsPath;
	const storage = workspace ? workspaceRoot(base, workspace) : base;
	const state = new StateStore(storage);
	const configured = readSettings(
		vscode.workspace.getConfiguration("privateAiConfig"),
	);
	// The per-workspace connection is the source of truth; configured
	// settings only fill in until this workspace connects.
	const connection = readConnection(ctx);
	const settings = connection
		? { ...configured, remote: connection.remote, branch: connection.branch }
		: configured;
	const repo = new PrivateRepo(repoDir(storage), settings.branch);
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
	return { ctx, storage, state, settings, repo, engine };
}
export type Services = ReturnType<typeof services>;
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
