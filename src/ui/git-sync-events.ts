import * as vscode from "vscode";
import type { GitHead } from "./git-sync-trigger";
export interface GitRepository {
	rootUri: vscode.Uri;
	state: {
		HEAD?: Omit<GitHead, "branch"> & { name?: string };
		rebaseCommit?: unknown;
		mergeChanges: readonly unknown[];
		onDidChange: vscode.Event<void>;
	};
}

export interface GitApi {
	repositories: readonly GitRepository[];
	getRepository(uri: vscode.Uri): GitRepository | null;
	onDidOpenRepository: vscode.Event<GitRepository>;
	onDidCloseRepository: vscode.Event<GitRepository>;
}

export interface GitExtension {
	enabled: boolean;
	onDidChangeEnablement: vscode.Event<boolean>;
	getAPI(version: 1): GitApi;
}

export function readHead(repo: GitRepository): GitHead {
	const head = repo.state.HEAD;
	return {
		branch: head?.name,
		commit: head?.commit,
		ahead: head?.ahead,
		upstream: head?.upstream && { ...head.upstream },
	};
}

export function gitBusy(repo: GitRepository): boolean {
	return Boolean(repo.state.rebaseCommit) || repo.state.mergeChanges.length > 0;
}

interface ShellEvent {
	exitCode?: number;
	execution: {
		cwd?: vscode.Uri;
		commandLine: { value: string; isTrusted: boolean };
	};
}

export function watchTerminalGit(
	onGit: (cwd: vscode.Uri, mode: "pull" | "sync") => void,
) {
	// Shell integration is optional on the minimum supported VS Code version.
	const window: typeof vscode.window & {
		onDidEndTerminalShellExecution?: vscode.Event<ShellEvent>;
	} = vscode.window;
	return window.onDidEndTerminalShellExecution?.(({ execution, exitCode }) => {
		if (exitCode !== 0 || !execution.cwd || !execution.commandLine.isTrusted)
			return;
		const match = /^git(?:\.exe)?[ \t]+(pull|push)$/.exec(
			execution.commandLine.value.trim(),
		);
		if (match) onGit(execution.cwd, match[1] === "pull" ? "pull" : "sync");
	});
}
