import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, beforeEach, expect, it, vi } from "vitest";
import { saveConnection } from "../../src/core/project-storage";
import { StateStore } from "../../src/core/state";
import { loadAccess } from "../../src/mcp/access";
import { configureMcp } from "../../src/ui/mcp-setup";
import type { Services } from "../../src/ui/services";
import { tempDir } from "../helpers/temp";

const mocks = vi.hoisted(() => ({
	folder: vi.fn(),
	pick: vi.fn(),
	copy: vi.fn(),
	inform: vi.fn(),
}));

vi.mock("vscode", () => ({
	workspace: { isTrusted: true },
	window: { showQuickPick: mocks.pick, showInformationMessage: mocks.inform },
	env: { clipboard: { writeText: mocks.copy } },
}));
vi.mock("../../src/ui/services", () => ({ targetFolder: mocks.folder }));

beforeEach(() => vi.resetAllMocks());

async function fixture() {
	const dir = await tempDir();
	const storage = join(dir, "Kamil's Private AI");
	const extensionPath = join(dir, "extension");
	await mkdir(join(extensionPath, "dist"), { recursive: true });
	await writeFile(join(extensionPath, "dist", "mcp.js"), "server");
	const root = join(dir, "workspace");
	const workspaceUri = pathToFileURL(root).href;
	mocks.folder.mockResolvedValue({
		uri: { fsPath: root, toString: () => workspaceUri },
	});
	const state = new StateStore(storage);
	const id = state.workspaceIdFor(workspaceUri);
	await state.saveWorkspaceLink({
		workspaceId: id,
		workspaceUri,
		projectId: "dev",
		linkedAt: "initial-link",
	});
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
	if (!connectionId) throw new Error("Missing test connection");
	const ctx = { extensionPath, globalStorageUri: { fsPath: storage } };
	return {
		services: {
			uri: { toString: () => workspaceUri },
			storage,
			ctx,
			state,
			settings,
		} as unknown as Services,
		args: [join(storage, "mcp", "server.js"), storage, id, connectionId],
		root,
		storage,
		id,
	};
}

it("copies Claude Desktop JSON with the installed server and access for the selected project", async () => {
	const { services, args, storage, id, root } = await fixture();
	const action = "Copy Claude Desktop MCP configuration";
	mocks.pick.mockResolvedValue(action);
	await configureMcp(services);

	expect(mocks.pick).toHaveBeenCalledWith(
		expect.arrayContaining([action]),
		expect.anything(),
	);
	expect(mocks.copy).toHaveBeenCalledWith(
		JSON.stringify(
			{
				mcpServers: { "private-ai": { command: "node", args } },
			},
			null,
			2,
		),
	);
	assert.isDefined(args[0]);
	expect(await readFile(args[0], "utf8")).toBe("server");
	expect(await loadAccess(storage, id)).toMatchObject({
		access: { root, workspaceId: id },
	});
	expect(mocks.inform).toHaveBeenCalledWith(
		expect.stringContaining("Edit Config"),
	);
});

it.each([
	["PowerShell", "''"],
	["Bash / Zsh", "'\\''"],
])(
	"copies a local Claude Code registration command for %s",
	async (shell, escapedQuote) => {
		const { services, args, storage, id } = await fixture();
		const action = "Copy Claude Code MCP command";
		mocks.pick.mockResolvedValueOnce(action).mockResolvedValueOnce(shell);
		await configureMcp(services);

		const quoted = args.map((arg) => `'${arg.replaceAll("'", escapedQuote)}'`);
		expect(mocks.pick).toHaveBeenCalledWith(
			expect.arrayContaining([action]),
			expect.anything(),
		);
		expect(mocks.copy).toHaveBeenCalledWith(
			"claude mcp add --transport stdio --scope local private-ai -- node " +
				quoted.join(" "),
		);
		expect(await loadAccess(storage, id)).toMatchObject({
			access: { workspaceId: id },
		});
	},
);
