import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, expect, it, vi } from "vitest";
import type { ExtensionContext } from "vscode";
import { atomicWrite } from "../../src/core/fsx";
import { projectStorage, saveConnection } from "../../src/core/project-storage";
import { StateStore } from "../../src/core/state";
import { loadAccess } from "../../src/mcp/access";
import { runTool } from "../../src/mcp/run-tool";
import { installCopilotMcp } from "../../src/ui/copilot-mcp";
import { configureMcp } from "../../src/ui/mcp-setup";
import type { Services } from "../../src/ui/services";
import { tempDir } from "../helpers/temp";

const mocks = vi.hoisted(() => ({
	folder: vi.fn(),
	pick: vi.fn(),
	confirm: vi.fn(),
	copy: vi.fn(),
	inform: vi.fn(),
	register: vi.fn(),
	changed: vi.fn(),
	workspace: {
		isTrusted: true,
		workspaceFolders: [] as {
			name: string;
			uri: { fsPath: string; toString(): string };
		}[],
	},
}));

vi.mock("vscode", () => ({
	workspace: mocks.workspace,
	window: {
		showQuickPick: mocks.pick,
		showWarningMessage: mocks.confirm,
		showInformationMessage: mocks.inform,
	},
	env: { clipboard: { writeText: mocks.copy } },
	lm: { registerMcpServerDefinitionProvider: mocks.register },
	EventEmitter: class {
		event = vi.fn();
		fire = mocks.changed;
		dispose = vi.fn();
	},
	McpStdioServerDefinition: class {
		constructor(
			readonly label: string,
			readonly command: string,
			readonly args: string[],
		) {}
	},
}));
vi.mock("../../src/ui/services", () => ({ targetFolder: mocks.folder }));

beforeEach(() => {
	vi.resetAllMocks();
	mocks.workspace.isTrusted = true;
	mocks.workspace.workspaceFolders = [];
	mocks.register.mockReturnValue({ dispose: vi.fn() });
});

async function fixture() {
	const dir = await tempDir();
	const globalStorage = join(dir, "Private AI");
	const extensionPath = join(dir, "extension");
	const server = join(globalStorage, "mcp", "server.js");
	await atomicWrite(join(extensionPath, "dist", "mcp.js"), "server");

	const root = join(dir, "project");
	const workspaceUri = pathToFileURL(root).href;
	const storage = await projectStorage(globalStorage, workspaceUri);
	const state = new StateStore(storage);
	const folder = {
		name: "project",
		uri: { fsPath: root, toString: () => workspaceUri },
	};
	const id = state.workspaceIdFor(workspaceUri);
	const project = {
		workspaceId: id,
		workspaceUri,
		projectId: "dev",
		linkedAt: "initial-link",
	};
	await state.saveWorkspaceLink(project);
	mocks.folder.mockResolvedValue(folder);
	mocks.workspace.workspaceFolders = [folder];
	const settings = {
		remote: join(dir, "remote"),
		branch: "main",
		patterns: ["AGENTS.md"],
		excludes: [],
		backupRetention: 10,
		ignoreTarget: "none",
	};
	const connectionId = await saveConnection(
		storage,
		settings.remote,
		settings.branch,
	);
	const ctx = {
		extensionPath,
		globalStorageUri: { fsPath: globalStorage },
		subscriptions: [],
	} as unknown as ExtensionContext;
	const services = {
		uri: folder.uri,
		ctx,
		storage,
		state,
		settings,
	} as unknown as Services;
	const changed = installCopilotMcp(ctx);
	const provider: { provideMcpServerDefinitions(): Promise<unknown[]> } =
		mocks.register.mock.calls[0][1];
	return {
		connectionId,
		services,
		storage,
		server,
		id,
		folder,
		project,
		changed,
		provider,
	};
}

it("advertises the selected project over stdio after Copilot consent and removes it when disconnected", async () => {
	const {
		connectionId,
		services,
		storage,
		server,
		id,
		folder,
		changed,
		provider,
	} = await fixture();
	expect(mocks.register).toHaveBeenCalledWith(
		"privateAiConfig.copilot",
		expect.anything(),
	);
	expect(await provider.provideMcpServerDefinitions()).toEqual([]);

	mocks.pick.mockResolvedValue("Connect GitHub Copilot");
	await configureMcp(services);
	expect(await provider.provideMcpServerDefinitions()).toEqual([]);
	await expect(loadAccess(storage, id)).rejects.toThrow();

	mocks.confirm.mockResolvedValue("Connect");
	await configureMcp(services);
	changed?.();
	expect(mocks.changed).toHaveBeenCalledOnce();
	expect(mocks.pick).toHaveBeenCalledWith(
		expect.arrayContaining(["Connect GitHub Copilot"]),
		expect.anything(),
	);
	expect(mocks.copy).not.toHaveBeenCalled();
	expect(await readFile(server, "utf8")).toBe("server");
	expect(await provider.provideMcpServerDefinitions()).toEqual([
		expect.objectContaining({
			command: "node",
			args: [server, storage, id, connectionId, "copilot"],
		}),
	]);

	mocks.workspace.workspaceFolders = [];
	expect(await provider.provideMcpServerDefinitions()).toEqual([]);
	mocks.workspace.workspaceFolders = [folder];
	mocks.workspace.isTrusted = false;
	expect(await provider.provideMcpServerDefinitions()).toEqual([]);
	mocks.workspace.isTrusted = true;

	mocks.pick.mockResolvedValue("Disconnect external agents");
	await configureMcp(services);
	expect(await provider.provideMcpServerDefinitions()).toEqual([]);
});

it("binds Copilot consent to the current link and preserves it when copying settings for another client", async () => {
	const { services, storage, id, project, provider } = await fixture();
	const copy = "Copy settings for another MCP client";
	mocks.pick.mockResolvedValue(copy);
	await configureMcp(services);
	expect(await provider.provideMcpServerDefinitions()).toEqual([]);
	await expect(
		runTool(storage, id, "planSync", {}, { copilot: true }),
	).rejects.toThrow("Connect GitHub Copilot");

	mocks.pick.mockResolvedValue("Connect GitHub Copilot");
	mocks.confirm.mockResolvedValue("Connect");
	await configureMcp(services);
	mocks.pick.mockResolvedValue(copy);
	await configureMcp(services);
	expect(await provider.provideMcpServerDefinitions()).toHaveLength(1);

	await services.state.saveWorkspaceLink({ ...project, linkedAt: "relinked" });
	expect(await provider.provideMcpServerDefinitions()).toEqual([]);
	await configureMcp(services);
	expect(await provider.provideMcpServerDefinitions()).toEqual([]);
	await expect(
		runTool(storage, id, "planSync", {}, { copilot: true }),
	).rejects.toThrow("Connect GitHub Copilot");
});

it("rejects an old agent registration after the folder reconnects", async () => {
	const { services, storage, id, connectionId } = await fixture();
	if (!connectionId) throw new Error("Missing test connection");
	mocks.pick.mockResolvedValue("Copy settings for another MCP client");
	await configureMcp(services);
	await saveConnection(
		storage,
		services.settings.remote,
		services.settings.branch,
	);
	await expect(loadAccess(storage, id)).rejects.toThrow("Connection changed");
	await configureMcp(services);
	await expect(
		runTool(storage, id, "planSync", {}, { connectionId }),
	).rejects.toThrow("Connection changed");
});
