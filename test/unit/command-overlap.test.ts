import { assert, beforeEach, expect, it, vi } from "vitest";
import type { ExtensionContext } from "vscode";
import type { ConflictData, SyncPlan, SyncUi } from "../../src/core/types";
import { activate } from "../../src/extension";

const mocks = vi.hoisted(() => ({
	commands: new Map<string, () => Promise<unknown>>(),
	progress: vi.fn(),
	refresh: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
	services: vi.fn(),
	folder: vi.fn(),
	sync: vi.fn(),
	review: vi.fn(),
	recovery: vi.fn(),
	background: undefined as
		| ((work: () => Promise<void>) => Promise<void>)
		| undefined,
}));

vi.mock("vscode", () => ({
	ProgressLocation: { Window: 10 },
	commands: {
		registerCommand: (name: string, callback: () => Promise<unknown>) =>
			mocks.commands.set(name, callback),
	},
	window: {
		createOutputChannel: () => ({ appendLine() {} }),
		withProgress: mocks.progress,
		showWarningMessage: mocks.warn,
		showErrorMessage: mocks.error,
		showInformationMessage: mocks.info,
	},
}));
vi.mock("../../src/ui/services", () => ({
	services: mocks.services,
	folder: mocks.folder,
	targetFolder: mocks.folder,
}));
vi.mock("../../src/ui/virtual-docs", () => ({ installDocuments() {} }));
vi.mock("../../src/ui/conflict-editor", () => ({ installConflictEditor() {} }));
vi.mock("../../src/ui/tree", () => ({ installTree: () => mocks.refresh }));
vi.mock("../../src/ui/outside-sync", () => ({
	bringBackIntoSync: mocks.recovery,
}));
vi.mock("../../src/ui/git-sync", () => ({
	installGitSync: (
		_context: unknown,
		_refresh: unknown,
		run: typeof mocks.background,
	) => {
		mocks.background = run;
	},
}));
vi.mock("../../src/core/ignore", () => ({
	listTracked: async () => new Set(),
}));
vi.mock("../../src/core/sync-snapshot", () => ({
	snapshot: async () => ({
		plan: { massDeletion: false, items: [] },
		conflicts: [],
	}),
}));
vi.mock("../../src/ui/review-ui", () => ({
	ReviewUi: class {
		acceptedAi = false;
		constructor(
			_services: unknown,
			_root: unknown,
			_project: unknown,
			_dest: unknown,
			_mode: unknown,
			private readonly resolveInSync?: (dest: string) => Promise<void>,
		) {}
		review(plan: SyncPlan, conflicts: ConflictData[], statusOnly?: boolean) {
			return mocks.review(plan, conflicts, statusOnly, this.resolveInSync);
		}
	},
}));

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((finish) => {
		resolve = finish;
	});
	return { promise, resolve };
}

function run(name: string): Promise<unknown> {
	const command = mocks.commands.get(`privateAiConfig.${name}`);
	assert.isDefined(command);
	return command();
}

const upToDate = { status: "up-to-date", skipped: [] };

beforeEach(() => {
	vi.resetAllMocks();
	mocks.commands.clear();
	mocks.background = undefined;
	const workspaceUri = "file:///workspace";
	mocks.folder.mockResolvedValue({
		uri: { toString: () => workspaceUri, fsPath: "/workspace" },
	});
	mocks.services.mockReturnValue({
		settings: { ignoreTarget: "none" },
		repo: { isConnectedTo: async () => true },
		state: {
			listWorkspaceLinks: async () => [
				{ workspaceId: "project", workspaceUri },
			],
			workspaceIdFor: () => "project",
			readBaseline: async () => ({}),
		},
		engine: (_root: string, ui: SyncUi) => ({ sync: () => mocks.sync(ui) }),
	});
	mocks.progress.mockImplementation(
		(_options: unknown, task: () => Promise<unknown>) => task(),
	);
	mocks.sync.mockResolvedValue(upToDate);
	activate({ subscriptions: [] } as unknown as ExtensionContext);
});

it("ignores repeated Sync and other commands before opening progress, then accepts a new Sync", async () => {
	const first = deferred();
	mocks.sync.mockImplementationOnce(async () => {
		await first.promise;
		return upToDate;
	});
	const running = run("sync");
	await Promise.all([run("sync"), run("pull"), run("refresh")]);
	await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
	expect(mocks.sync).toHaveBeenCalledOnce();
	expect(mocks.progress).toHaveBeenCalledOnce();
	expect(mocks.refresh).not.toHaveBeenCalled();
	expect(mocks.warn).not.toHaveBeenCalled();

	first.resolve();
	await running;
	expect(mocks.refresh).toHaveBeenCalledOnce();
	await run("sync");
	expect(mocks.sync).toHaveBeenCalledTimes(2);
	expect(mocks.info).toHaveBeenCalledTimes(2);
});

it("ignores an occupied shared lock and keeps reporting unrelated errors", async () => {
	mocks.sync.mockResolvedValueOnce({ status: "blocked", reason: "locked" });
	mocks.sync.mockRejectedValueOnce(new Error("Sync failed"));
	await run("sync");
	expect(mocks.warn).not.toHaveBeenCalled();
	expect(mocks.error).not.toHaveBeenCalled();
	await run("sync");
	expect(mocks.error).toHaveBeenCalledOnce();
	await run("sync");
	expect(mocks.info).toHaveBeenCalledWith("Already up to date");
});

it("does not leave a progress spinner while waiting for the recovery Recheck action", async () => {
	const recheck = deferred();
	mocks.recovery.mockReturnValueOnce(recheck.promise);
	const waiting = run("bringBackIntoSync");
	await run("sync");
	await vi.waitFor(() => expect(mocks.recovery).toHaveBeenCalledOnce());
	expect(mocks.sync).not.toHaveBeenCalled();
	expect(mocks.progress).not.toHaveBeenCalled();
	recheck.resolve();
	await waiting;
	await run("sync");
	expect(mocks.sync).toHaveBeenCalledOnce();
});

it("shares the command slot with automatic Git checks without queuing another run", async () => {
	const check = deferred();
	const work = vi.fn(() => check.promise);
	const background = mocks.background;
	assert.isDefined(background);
	const running = background(work);
	await Promise.all([run("sync"), background(work)]);
	expect(work).toHaveBeenCalledOnce();
	expect(mocks.progress).not.toHaveBeenCalled();
	check.resolve();
	await running;
	await run("sync");
	expect(mocks.sync).toHaveBeenCalledOnce();
});

it("starts the requested conflict sync from Show Status within the same operation", async () => {
	mocks.review.mockImplementationOnce(
		(
			_plan,
			_conflicts,
			statusOnly,
			resolveInSync: (dest: string) => Promise<void>,
		) => {
			expect(statusOnly).toBe(true);
			return resolveInSync("AGENTS.md");
		},
	);
	await run("showStatus");
	expect(mocks.sync).toHaveBeenCalledOnce();
	expect(mocks.error).not.toHaveBeenCalled();
});

it("clears progress during a sync decision and resumes after approval", async () => {
	const confirmation = deferred();
	const publication = deferred();
	const visible = vi.fn();
	const hidden = vi.fn();
	mocks.progress.mockImplementation(
		async (_options: unknown, task: () => Promise<void>) => {
			visible();
			try {
				await task();
			} finally {
				hidden();
			}
		},
	);
	mocks.review.mockImplementationOnce(async () => {
		await confirmation.promise;
		return [];
	});
	mocks.sync.mockImplementationOnce(async (ui: SyncUi) => {
		await ui.review(
			{
				massDeletion: false,
				items: [
					{
						dest: "AGENTS.md",
						origin: "main",
						action: "CONFLICT",
						needsDecision: true,
						warnings: [],
					},
				],
			},
			[],
		);
		await publication.promise;
		return upToDate;
	});
	const running = run("sync");
	await vi.waitFor(() => expect(mocks.review).toHaveBeenCalledOnce());
	expect(visible).toHaveBeenCalledOnce();
	expect(hidden).toHaveBeenCalledOnce();
	await run("sync");
	expect(mocks.progress).toHaveBeenCalledOnce();
	confirmation.resolve();
	await vi.waitFor(() => expect(visible).toHaveBeenCalledTimes(2));
	expect(hidden).toHaveBeenCalledOnce();
	publication.resolve();
	await running;
	expect(hidden).toHaveBeenCalledTimes(2);
});
