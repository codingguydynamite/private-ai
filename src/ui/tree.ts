import * as vscode from "vscode";
import { type Services, services } from "./services";
import { preview } from "./sync-command";
import { buildPanelModel, type TreeModel, type TreeNode } from "./tree-model";

function activeFolder(): vscode.WorkspaceFolder | undefined {
	const uri = vscode.window.activeTextEditor?.document.uri;
	return uri && vscode.workspace.getWorkspaceFolder(uri);
}

async function loadTree(
	s: Services,
	folder: vscode.WorkspaceFolder,
): Promise<TreeModel> {
	const { remote, branch } = s.settings;
	const connected = await s.repo.isConnectedTo(remote);
	const branchMismatch =
		connected && (await s.repo.checkedOutBranch()) !== branch;
	const repository = { connected, remote, branch, branchMismatch };
	const links = await s.state.listWorkspaceLinks({ readOnly: true });
	const workspaceUri = folder.uri.toString();
	const project = links.find((p) => p.workspaceUri === workspaceUri);
	if (
		!project ||
		s.state.workspaceIdFor(workspaceUri) !== project.workspaceId
	) {
		return buildPanelModel(repository);
	}

	try {
		const view =
			connected && !branchMismatch
				? await preview(s, folder.uri.fsPath, project)
				: undefined;
		const baseline =
			view?.baseline ??
			(await s.state.readBaseline(project.workspaceId, { readOnly: true }));
		const lastSync = baseline.baseCommit
			? (await s.state.baselineUpdatedAt(project.workspaceId))?.toLocaleString()
			: undefined;
		const clientOwned = new Set(
			[...(view?.skipped ?? [])].filter((dest) => view?.tracked.has(dest)),
		);
		return buildPanelModel({
			...repository,
			project,
			lastSync,
			plan: view?.plan,
			skipped: view?.skipped,
			skipReasons: view?.skipReasons,
			clientOwned,
			previewUnavailable: branchMismatch,
		});
	} catch {
		return buildPanelModel({
			...repository,
			project,
			lastSync: "Unavailable",
			previewUnavailable: true,
		});
	}
}

class StatusTree
	implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable
{
	private readonly change = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.change.event;
	private model = buildPanelModel({
		connected: false,
		remote: "",
		branch: "main",
	});
	private generation = 0;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly status: vscode.StatusBarItem,
	) {}

	getChildren(node?: TreeNode): TreeNode[] {
		return node ? (node.children ?? []) : this.model.nodes;
	}

	getTreeItem(node: TreeNode): vscode.TreeItem {
		let state = vscode.TreeItemCollapsibleState.None;
		if (node.children?.length)
			state = node.expanded
				? vscode.TreeItemCollapsibleState.Expanded
				: vscode.TreeItemCollapsibleState.Collapsed;
		const item = new vscode.TreeItem(node.label, state);
		item.description = node.description;
		item.tooltip = node.tooltip;
		if (node.icon) item.iconPath = new vscode.ThemeIcon(node.icon);
		item.contextValue = node.contextValue;
		if (node.command)
			item.command = {
				title: node.label,
				command: node.command,
				arguments: node.arguments,
			};
		if (node.arguments)
			item.id = JSON.stringify([node.command, ...node.arguments, node.label]);
		return item;
	}

	async refresh(): Promise<void> {
		const generation = ++this.generation;
		let model: TreeModel;
		try {
			const folder = activeFolder() ?? vscode.workspace.workspaceFolders?.[0];
			if (!folder)
				model = buildPanelModel({
					connected: false,
					remote: "",
					branch: "main",
				});
			else {
				model = await loadTree(
					await services(this.context, folder.uri),
					folder,
				);
				const scope = (nodes: TreeNode[]) => {
					for (const node of nodes) {
						if (node.command && !node.arguments)
							node.arguments = [folder.uri.toString()];
						if (node.children) scope(node.children);
					}
				};
				scope(model.nodes);
				if ((vscode.workspace.workspaceFolders?.length ?? 0) > 1)
					model.nodes = [
						{
							label: folder.name,
							icon: "folder",
							expanded: true,
							children: model.nodes,
						},
					];
			}
		} catch {
			model = buildPanelModel({
				connected: false,
				remote: "",
				branch: "main",
				previewUnavailable: true,
			});
		}
		if (generation !== this.generation) return;

		this.model = model;
		if (model.statusText && model.workspaceUri) {
			this.status.text = model.statusText;
			this.status.command = {
				command: "privateAiConfig.sync",
				title: "Sync private configuration",
				arguments: [model.workspaceUri],
			};
			this.status.show();
		} else {
			this.status.hide();
		}
		this.change.fire();
	}

	dispose(): void {
		++this.generation;
		this.change.dispose();
	}
}

export function installTree(
	context: vscode.ExtensionContext,
): () => Promise<void> {
	if (
		!vscode.window.registerTreeDataProvider ||
		!vscode.window.createStatusBarItem
	) {
		return async () => {};
	}
	const status = vscode.window.createStatusBarItem(
		"privateAiConfig.project",
		vscode.StatusBarAlignment.Left,
	);
	status.name = "Private AI";
	status.tooltip = "Sync private configuration with the repository";
	const tree = new StatusTree(context, status);
	const refresh = () => tree.refresh();
	let pendingRefresh: ReturnType<typeof setTimeout> | undefined;
	function scheduleRefresh(): void {
		clearTimeout(pendingRefresh);
		pendingRefresh = setTimeout(() => void refresh(), 250);
	}
	function refreshChangedFiles(uris: readonly vscode.Uri[]): void {
		if (uris.some((uri) => vscode.workspace.getWorkspaceFolder(uri)))
			scheduleRefresh();
	}
	if (context.globalStorageUri) {
		const baselines = vscode.Uri.joinPath(context.globalStorageUri, "projects");
		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(
				baselines,
				"{*/connection.json,*/state/projects.json,*/state/baseline/*.json}",
			),
		);
		context.subscriptions.push(
			watcher,
			watcher.onDidCreate(scheduleRefresh),
			watcher.onDidChange(scheduleRefresh),
			watcher.onDidDelete(scheduleRefresh),
		);
	}
	let currentFolder = activeFolder()?.uri.toString();
	context.subscriptions.push(
		status,
		tree,
		{ dispose: () => clearTimeout(pendingRefresh) },
		vscode.window.registerTreeDataProvider("privateAiConfig.status", tree),
		vscode.window.onDidChangeActiveTextEditor(() => {
			const folder = activeFolder()?.uri.toString();
			if (folder === currentFolder) return;
			currentFolder = folder;
			void refresh();
		}),
		vscode.workspace.onDidChangeWorkspaceFolders(() => void refresh()),
		vscode.workspace.onDidSaveTextDocument((document) =>
			refreshChangedFiles([document.uri]),
		),
		vscode.workspace.onDidCreateFiles((event) =>
			refreshChangedFiles(event.files),
		),
		vscode.workspace.onDidDeleteFiles((event) =>
			refreshChangedFiles(event.files),
		),
		vscode.workspace.onDidRenameFiles((event) =>
			refreshChangedFiles(
				event.files.flatMap(({ oldUri, newUri }) => [oldUri, newUri]),
			),
		),
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration("privateAiConfig")) void refresh();
		}),
	);
	void refresh();
	return refresh;
}
