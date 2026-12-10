import { expect, it, vi } from "vitest";
import { bringBackIntoSync } from "../../src/ui/outside-sync";
import type { Services } from "../../src/ui/services";

const mocks = vi.hoisted(() => ({
	showWarningMessage: vi.fn(
		async (_message: string, _options: unknown, ...buttons: string[]) =>
			buttons[1],
	),
	openExternal: vi.fn(),
	writeText: vi.fn(),
	syncCommand: vi.fn(),
}));

vi.mock("vscode", () => ({
	window: { showWarningMessage: mocks.showWarningMessage },
	env: {
		openExternal: mocks.openExternal,
		clipboard: { writeText: mocks.writeText },
	},
	Uri: { parse: (uri: string) => uri },
}));
vi.mock("../../src/ui/services", () => ({
	targetFolder: async () => ({
		uri: { fsPath: "/workspace", toString: () => "file:///workspace" },
	}),
}));
vi.mock("../../src/ui/sync-command", () => ({
	preview: async () => ({
		skipReasons: new Map([["AGENTS.md", "client-owned"]]),
		tracked: new Set(["AGENTS.md"]),
	}),
	syncCommand: mocks.syncCommand,
}));
vi.mock("../../src/git/client-file", () => ({
	clientGitPath: async () => "project/AGENTS.md",
}));

it("labels the documentation action as a guide for a manual history rewrite", async () => {
	const services = {
		settings: { branch: "main" },
		state: {
			listWorkspaceLinks: async () => [{ workspaceUri: "file:///workspace" }],
		},
		repo: {
			isConnectedTo: async () => true,
			checkedOutBranch: async () => "main",
		},
	} as unknown as Services;

	await bringBackIntoSync(services, "file:///workspace", "AGENTS.md");

	expect(mocks.showWarningMessage).toHaveBeenCalledWith(
		"Project Git tracks project/AGENTS.md.",
		expect.objectContaining({
			modal: true,
			detail: expect.stringContaining("manual history rewrite"),
		}),
		"Copy untrack command",
		"Open history-rewrite guide",
	);
	expect(mocks.openExternal).toHaveBeenCalledWith(
		expect.stringContaining("docs.github.com/"),
	);
	expect(mocks.writeText).not.toHaveBeenCalled();
	expect(mocks.syncCommand).not.toHaveBeenCalled();
});
