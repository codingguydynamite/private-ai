import { afterEach, expect, it, vi } from "vitest";
import type { ExtensionContext } from "vscode";
import { installGitSync } from "../../src/ui/git-sync";

const mocks = vi.hoisted(() => ({
	extension: vi.fn(),
	services: vi.fn(),
	getWorkspaceFolder: vi.fn(),
	clientGitReady: vi.fn(),
	notify: vi.fn(),
	shellEvent: vi.fn(),
}));
vi.mock("vscode", () => ({
	extensions: { getExtension: mocks.extension },
	workspace: {
		workspaceFolders: [
			{
				name: "Unrelated",
				uri: { toString: () => "file:///other", fsPath: "/other" },
			},
			{
				name: "App",
				uri: { toString: () => "file:///repo/app", fsPath: "/repo/app" },
			},
		],
		textDocuments: [],
		onDidChangeConfiguration: () => ({ dispose() {} }),
		getWorkspaceFolder: mocks.getWorkspaceFolder,
	},
	window: {
		showInformationMessage: mocks.notify,
		onDidEndTerminalShellExecution: mocks.shellEvent,
	},
	commands: { executeCommand: vi.fn() },
}));
vi.mock("../../src/git/client-state", () => ({
	clientGitReady: mocks.clientGitReady,
}));
vi.mock("../../src/ui/services", () => ({ services: mocks.services }));

afterEach(() => vi.useRealTimers());

it("coalesces repeated Git events, waits for a rebase, and refreshes on a branch switch", async () => {
	vi.useFakeTimers();
	const workspaceUri = "file:///repo/app";
	const folder = {
		name: "App",
		uri: { toString: () => workspaceUri, fsPath: "/repo/app" },
	};
	let notifyState: () => void = () => {};
	const noopListener = () => ({ dispose() {} });
	const repo = {
		rootUri: { fsPath: "/repo", toString: () => "file:///repo" },
		state: {
			HEAD: { name: "main", commit: "one" },
			rebaseCommit: undefined as string | undefined,
			mergeChanges: [],
			onDidChange: (listener: () => void) => {
				notifyState = listener;
				return noopListener();
			},
		},
	};
	const api = {
		repositories: [repo],
		getRepository: (uri: { fsPath: string }) =>
			uri.fsPath === "/other"
				? null
				: { ...repo, rootUri: { ...repo.rootUri } },
		onDidOpenRepository: noopListener,
		onDidCloseRepository: noopListener,
	};
	mocks.shellEvent.mockReturnValue(noopListener());
	mocks.extension.mockReturnValue({
		isActive: true,
		exports: {
			enabled: true,
			onDidChangeEnablement: noopListener,
			getAPI: () => api,
		},
	});
	const check = vi.fn().mockResolvedValue({ status: "cancelled" });
	mocks.services.mockReturnValue({
		settings: { afterGitChange: true },
		state: { listWorkspaceLinks: () => [{ workspaceUri }] },
		engine: () => ({ checkAfterGitChange: check }),
	});
	mocks.clientGitReady.mockResolvedValue(true);
	mocks.getWorkspaceFolder.mockReturnValue(folder);
	const subscriptions: { dispose: () => void }[] = [];
	const refresh = vi.fn().mockResolvedValue(undefined);
	installGitSync({ subscriptions } as unknown as ExtensionContext, refresh);
	const settle = () => vi.advanceTimersByTimeAsync(400);

	repo.state.HEAD.commit = "during-rebase";
	repo.state.rebaseCommit = "busy";
	notifyState();
	await settle();
	expect(check).not.toHaveBeenCalled();

	repo.state.HEAD.commit = "rebased";
	repo.state.rebaseCommit = undefined;
	notifyState();
	notifyState();
	await settle();
	expect(check).toHaveBeenCalledOnce();
	expect(
		mocks.services.mock.calls.every(([, uri]) => uri.fsPath === "/repo/app"),
	).toBe(true);
	notifyState();
	await settle();
	expect(check).toHaveBeenCalledOnce();
	expect(
		mocks.services.mock.calls.every(([, uri]) => uri.fsPath === "/repo/app"),
	).toBe(true);

	Object.assign(repo.state.HEAD, {
		ahead: 0,
		upstream: {
			remote: "origin",
			name: "main",
			commit: repo.state.HEAD.commit,
		},
	});
	notifyState();
	notifyState();
	await settle();
	expect(check).toHaveBeenCalledTimes(2);

	const shell = mocks.shellEvent.mock.calls[0][0];
	const execution = {
		cwd: folder.uri,
		commandLine: { value: "git push", isTrusted: true },
	};
	shell({ execution, exitCode: 1 });
	await settle();
	expect(check).toHaveBeenCalledTimes(2);
	shell({ execution, exitCode: 0 });
	await settle();
	expect(check.mock.lastCall?.[1]).toMatchObject({ mode: "sync" });
	shell({
		execution: {
			...execution,
			commandLine: { value: "git pull", isTrusted: true },
		},
		exitCode: 0,
	});
	await settle();
	expect(check).toHaveBeenCalledTimes(4);
	expect(check.mock.lastCall?.[1]).toMatchObject({ mode: "pull" });
	refresh.mockClear();
	repo.state.HEAD = { name: "other", commit: "different" };
	notifyState();
	await settle();
	expect(refresh).toHaveBeenCalledOnce();
	expect(check).toHaveBeenCalledTimes(4);
	for (const subscription of subscriptions) subscription.dispose();
});
