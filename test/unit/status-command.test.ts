import { beforeEach, expect, it, vi } from "vitest";
import type { ExtensionContext } from "vscode";
import { activate } from "../../src/extension";

const mocks = vi.hoisted(() => ({
	commands: new Map<string, () => Promise<unknown>>(),
	withProgress: vi.fn((_options: unknown, task: () => Promise<unknown>) =>
		task(),
	),
	showErrorMessage: vi.fn(),
	showWarningMessage: vi.fn(),
	services: vi.fn(),
	folder: vi.fn(),
	review: vi.fn(),
	listTracked: vi.fn(),
	snapshot: vi.fn(),
}));

vi.mock("vscode", () => ({
	ProgressLocation: { Window: 10 },
	window: {
		createOutputChannel: () => ({ appendLine() {} }),
		withProgress: mocks.withProgress,
		showErrorMessage: mocks.showErrorMessage,
		showWarningMessage: mocks.showWarningMessage,
	},
	commands: {
		registerCommand: (name: string, callback: () => Promise<unknown>) =>
			mocks.commands.set(name, callback),
	},
}));
vi.mock("../../src/ui/services", () => ({
	services: mocks.services,
	folder: mocks.folder,
	targetFolder: mocks.folder,
}));
vi.mock("../../src/ui/virtual-docs", () => ({ installDocuments() {} }));
vi.mock("../../src/ui/review-ui", () => ({
	ReviewUi: class {
		review = mocks.review;
	},
}));
vi.mock("../../src/core/ignore", () => ({ listTracked: mocks.listTracked }));
vi.mock("../../src/core/sync-snapshot", () => ({ snapshot: mocks.snapshot }));

function fixture(connected: boolean) {
	const workspaceUri = "file:///workspace";
	const project = {
		workspaceId: "project",
		projectId: "example",
		workspaceUri,
	};
	mocks.folder.mockResolvedValue({
		uri: { toString: () => workspaceUri, fsPath: "/workspace" },
	});
	mocks.listTracked.mockResolvedValue(new Set());
	const plan = { items: [], massDeletion: false };
	mocks.snapshot.mockResolvedValue({ plan, conflicts: [] });
	const services = {
		settings: { remote: "/remote" },
		repo: {
			isConnectedTo: vi.fn().mockResolvedValue(connected),
			preflight: vi.fn(),
			repoDir: "/clone",
		},
		engine: vi.fn(),
		state: {
			listWorkspaceLinks: vi.fn().mockResolvedValue([project]),
			workspaceIdFor: vi.fn().mockReturnValue(project.workspaceId),
			readBaseline: vi.fn().mockResolvedValue({ files: {} }),
		},
	};
	mocks.services.mockReturnValue(services);
	activate({ subscriptions: [] } as unknown as ExtensionContext);
	const showStatus = mocks.commands.get("privateAiConfig.showStatus");
	if (!showStatus) throw new Error("Show Status was not registered");
	return { showStatus, services, project, plan };
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.commands.clear();
});

it("runs the status preview with progress and read-only state without sync or preflight", async () => {
	const { showStatus, services, project, plan } = fixture(true);
	await showStatus();
	expect(mocks.withProgress).toHaveBeenCalledOnce();
	expect(services.repo.isConnectedTo).toHaveBeenCalledWith(
		services.settings.remote,
	);
	expect(services.state.listWorkspaceLinks).toHaveBeenCalledWith({
		readOnly: true,
	});
	expect(services.state.readBaseline).toHaveBeenCalledWith(
		project.workspaceId,
		{
			readOnly: true,
		},
	);
	expect(mocks.review).toHaveBeenCalledWith(plan, [], true);
	expect(services.repo.preflight).not.toHaveBeenCalled();
	expect(services.engine).not.toHaveBeenCalled();
});

it("reports a missing connection without building a status preview", async () => {
	const { showStatus, services } = fixture(false);
	await showStatus();
	expect(mocks.showWarningMessage).toHaveBeenCalledWith(
		"Connect a private repository to continue.",
		"Connect",
	);
	expect(services.state.listWorkspaceLinks).not.toHaveBeenCalled();
	expect(mocks.snapshot).not.toHaveBeenCalled();
	expect(mocks.showErrorMessage).not.toHaveBeenCalled();
});
