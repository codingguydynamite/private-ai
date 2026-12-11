import { win32 } from "node:path";
import { validateDestPath } from "../core/paths";
import type { SnapshotSkipReason } from "../core/sync-snapshot";
import type { Action, SyncPlan, WorkspaceLink } from "../core/types";

type Command =
	| "configureMcp"
	| "connectRepository"
	| "disconnectRepository"
	| "createProject"
	| "linkProject"
	| "unlinkProject"
	| "sync"
	| "pull"
	| "showStatus"
	| "reviewConflict"
	| "bringBackIntoSync"
	| "openRepository"
	| "refresh";

export interface TreeNode {
	label: string;
	description?: string;
	children?: TreeNode[];
	command?: `privateAiConfig.${Command}`;
	arguments?: string[];
	contextValue?: string;
	expanded?: boolean;
	icon?: string;
	tooltip?: string;
}

export interface TreeModel {
	nodes: TreeNode[];
	statusText?: string;
	workspaceUri?: string;
}

interface TreeInput {
	connected: boolean;
	remote: string;
	project?: WorkspaceLink;
	lastSync?: string;
	plan?: SyncPlan;
	clientOwned?: ReadonlySet<string>;
	skipped?: ReadonlySet<string>;
	previewUnavailable?: boolean;
}

const fileStates: Record<Action, string> = {
	NONE: "In sync",
	ADOPT: "Pending baseline",
	FORGET: "Pending removal",
	ADD_TO_WORKSPACE: "Remote change",
	UPDATE_WORKSPACE: "Remote change",
	DELETE_IN_WORKSPACE: "Remote change",
	ADD_TO_REPO: "Local change",
	UPDATE_REPO: "Local change",
	DELETE_IN_REPO: "Local change",
	MERGE: "Pending merge",
	MERGED: "Pending merge",
	CONFLICT: "Conflict",
};
function repositoryHost(remote: string): string | undefined {
	const scpHost = /^git@([a-z0-9.-]+):/i.exec(remote)?.[1];
	if (scpHost) return scpHost;
	if (
		remote.startsWith("/") ||
		/^[A-Za-z]:[\\/]/.test(remote) ||
		remote.startsWith("file://")
	) {
		return "Local repository";
	}
	try {
		const url = new URL(remote);
		if (url.protocol === "ssh:" || url.protocol === "https:")
			return url.hostname || undefined;
	} catch {
		return undefined;
	}
}
function repositoryLabel(remote: string): string | undefined {
	const host = repositoryHost(remote);
	if (!host) return;
	if (host === "Local repository") return win32.basename(remote) || host;
	const scp = /^git@[a-z0-9.-]+:\/*([^?#]*)/i.exec(remote);
	if (scp) return scp[1] ? `${host}/${scp[1]}` : host;
	const url = new URL(remote);
	return `${url.host}${url.pathname.replace(/\/$/, "")}`;
}

function action(label: string, command: Command): TreeNode {
	return { label, command: `privateAiConfig.${command}` };
}

function actions(input: PanelInput): TreeNode[] {
	const refresh = action("Refresh", "refresh");
	const unlink = action("Unlink Project", "unlinkProject");
	if (!input.connected) return input.project ? [unlink, refresh] : [refresh];
	const nodes = [action("Create Project", "createProject")];
	if (input.project) {
		nodes.push(
			{ ...action("Sync", "sync"), arguments: [input.project.workspaceUri] },
			action("Pull", "pull"),
		);
		if (!input.branchMismatch) nodes.push(action("Show Status", "showStatus"));
		nodes.push(unlink);
	}
	nodes.push(
		action("Open Repository", "openRepository"),
		action("Disconnect Repository", "disconnectRepository"),
		refresh,
	);
	if (input.project)
		nodes.push({
			...action("Connect External Agent", "configureMcp"),
			icon: "plug",
		});
	return nodes;
}

function fileActions(input: TreeInput) {
	const states = new Map<string, Action | undefined>(
		input.plan?.items.map((item) => [item.dest, item.action]),
	);
	for (const dest of [...(input.skipped ?? []), ...(input.clientOwned ?? [])]) {
		if (!states.has(dest)) states.set(dest, undefined);
	}
	return [...states.keys()]
		.sort()
		.map((dest) => ({ dest, action: states.get(dest) }));
}

function repositoryNode(input: PanelInput): TreeNode {
	const label = input.connected ? repositoryLabel : repositoryHost;
	const name = label(input.remote);
	const state = input.connected ? "Connected" : "Disconnected";
	const repository: TreeNode = {
		label: "Repository",
		icon: "repo",
		description: name ? `${state} · ${name}` : state,
	};
	if (input.connected) {
		repository.expanded = true;
		repository.children = [
			{ label: "Branch", description: input.branch, icon: "git-branch" },
		];
		if (input.branchMismatch) {
			repository.description = "Clone is on a different branch";
			repository.tooltip =
				"The clone must be on the configured branch to preview or sync files.";
		}
	} else {
		repository.label = "Connect Repository";
		repository.command = "privateAiConfig.connectRepository";
		repository.tooltip =
			"Choose a private Git repository and the branch that will store your configuration files.";
	}
	return repository;
}

function projectNode(input: PanelInput): TreeNode {
	const projectId = input.project?.projectId;
	const project: TreeNode = {
		label: "Project",
		description: projectId ?? "No project linked",
		icon: "folder",
		expanded: true,
		children: projectId
			? [{ label: "Last sync", description: input.lastSync ?? "Never" }]
			: undefined,
	};
	if (input.connected && !input.project) {
		project.label = "Link Project";
		project.command = "privateAiConfig.linkProject";
		project.tooltip =
			"Choose the Private AI project to sync with this workspace folder.";
	}
	return project;
}

function statusText(input: TreeInput) {
	const projectId = input.project?.projectId;
	if (!input.connected || !projectId) return;
	const pending = input.plan?.items.filter(
		({ dest, action }) =>
			action !== "NONE" &&
			!input.skipped?.has(dest) &&
			!input.clientOwned?.has(dest),
	).length;
	return (
		projectId +
		" · " +
		(pending === undefined
			? "status unavailable"
			: `${pending} pending ${pending === 1 ? "change" : "changes"}`)
	);
}

interface PanelInput extends TreeInput {
	branch: string;
	branchMismatch?: boolean;
	skipReasons?: ReadonlyMap<string, SnapshotSkipReason>;
}

const skipLabels: Record<SnapshotSkipReason, string> = {
	"client-owned": "Tracked by project Git",
	excluded: "Excluded by pattern",
	"reserved-name": "Reserved file name",
	symlink: "Symbolic link",
	"depth-limit": "Folder depth limit",
	"file-limit": "Scan file limit",
	"too-large": "File exceeds 1 MB",
	"project-path": "Unsupported path in project",
};

function filesNode(input: PanelInput): TreeNode {
	const entries = fileActions(input);
	const managed: TreeNode[] = [];
	const outside: TreeNode[] = [];
	for (const { dest, action } of entries) {
		const file: TreeNode = {
			label: dest,
			description: action && fileStates[action],
			icon: "file",
		};
		if (input.clientOwned?.has(dest) || input.skipped?.has(dest)) {
			const reason =
				input.skipReasons?.get(dest) ??
				(input.clientOwned?.has(dest) ? "client-owned" : undefined);
			file.description = reason ? skipLabels[reason] : "Skipped by sync";
			file.tooltip = `${dest}\n${file.description}`;
			if (
				input.project &&
				(reason === "client-owned" || reason === "excluded")
			) {
				try {
					file.arguments = [input.project.workspaceUri, validateDestPath(dest)];
					file.command = "privateAiConfig.bringBackIntoSync";
					file.contextValue = "outsideSync";
				} catch {
					// Unsupported paths remain visible with their skip reason.
				}
			}
			outside.push(file);
		} else {
			file.tooltip = `${dest}\n${file.description}`;
			if (input.project && action === "CONFLICT") {
				file.command = "privateAiConfig.reviewConflict";
				file.arguments = [input.project.workspaceUri, dest];
				file.contextValue = "syncConflict";
				file.icon = "warning";
			}
			managed.push(file);
		}
	}
	return {
		label: "Files",
		icon: "files",
		expanded: true,
		description: input.previewUnavailable
			? "Status unavailable"
			: entries.length
				? undefined
				: "No managed files",
		children: [
			{
				label: "Managed by Private AI",
				description: String(managed.length),
				children: managed,
				expanded: true,
			},
			{
				label: "Outside sync",
				description: String(outside.length),
				children: outside,
				expanded: true,
			},
		].filter((group) => group.children.length),
	};
}

export function buildPanelModel(input: PanelInput): TreeModel {
	return {
		nodes: [
			repositoryNode(input),
			projectNode(input),
			filesNode(input),
			{
				label: "Actions",
				children: actions(input),
				icon: "tools",
				expanded: true,
			},
		],
		statusText: statusText(input),
		workspaceUri: input.project?.workspaceUri,
	};
}
