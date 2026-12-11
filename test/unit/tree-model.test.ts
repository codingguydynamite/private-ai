import { expect, it } from "vitest";
import type { Action, PlanItem } from "../../src/core/types";
import { buildPanelModel } from "../../src/ui/tree-model";

function file(dest: string, action: Action): PlanItem {
	return {
		dest,
		action,
		origin: "example",
		needsDecision: false,
		warnings: [],
	};
}

it("allows unlinking after disconnect so another repository can be chosen", () => {
	const view = buildPanelModel({
		branch: "main",
		remote: "old",
		connected: false,
		project: {
			workspaceId: "project",
			workspaceUri: "file:///workspace",
			projectId: "example",
			linkedAt: "",
		},
	});
	expect(view.nodes[3].children?.map((node) => node.command)).toContain(
		"privateAiConfig.unlinkProject",
	);
});

it("shows the disconnected repository and a connect action", () => {
	const view = buildPanelModel({
		branch: "main",
		connected: false,
		remote: "",
	});

	expect(
		view.nodes.map(({ label, description }) => [label, description]),
	).toEqual([
		["Connect Repository", "Disconnected"],
		["Project", "No project linked"],
		["Files", "No managed files"],
		["Actions", undefined],
	]);
	expect(view.nodes[0].command).toBe("privateAiConfig.connectRepository");
	expect(view.statusText).toBeUndefined();
});

it("hides credentials in the repository label and offers to link an unlinked folder", () => {
	const view = buildPanelModel({
		branch: "main",
		connected: true,
		remote: "ssh://user@example.com/team/private.git?token=hidden",
	});

	expect(view.nodes[0].description).toBe(
		"Connected · example.com/team/private.git",
	);
	expect(view.nodes[1].description).toBe("No project linked");
	expect(view.nodes[1].command).toBe("privateAiConfig.linkProject");
	expect(view.nodes[3].children).toContainEqual({
		label: "Create Project",
		command: "privateAiConfig.createProject",
	});
	expect(JSON.stringify(view)).not.toContain("user@");
	expect(JSON.stringify(view)).not.toContain("token=hidden");
	expect(view.statusText).toBeUndefined();
});

it("shows the linked project, last sync, file states, and pending count", () => {
	const plan = {
		items: [
			file("AGENTS.md", "NONE"),
			file(".codex/local.md", "ADD_TO_REPO"),
			file(".codex/incoming.md", "UPDATE_WORKSPACE"),
			file("notes.md", "CONFLICT"),
		],
		massDeletion: false,
	};
	const view = buildPanelModel({
		branch: "main",
		connected: true,
		remote: "C:/private/repo.git",
		project: {
			workspaceId: "project",
			workspaceUri: "file:///workspace",
			projectId: "example",
			linkedAt: "",
		},
		lastSync: "21 Nov 2026",
		plan,
		clientOwned: new Set(["CLAUDE.md"]),
		skipped: new Set(["CLAUDE.md", ".codex/Oversized.md"]),
	});

	expect(view.nodes[0].description).toBe("Connected · repo.git");
	expect(view.nodes[1]).toMatchObject({
		description: "example",
		children: [{ label: "Last sync", description: "21 Nov 2026" }],
	});
	const files = view.nodes[2].children?.flatMap(
		(group) => group.children ?? [],
	);
	expect(files).toHaveLength(6);
	expect(
		files?.map(({ label, description }) => ({ label, description })),
	).toEqual(
		expect.arrayContaining([
			{ label: "AGENTS.md", description: "In sync" },
			{ label: ".codex/local.md", description: "Local change" },
			{ label: ".codex/incoming.md", description: "Remote change" },
			{ label: "CLAUDE.md", description: "Tracked by project Git" },
			{ label: ".codex/Oversized.md", description: "Skipped by sync" },
		]),
	);
	expect(files?.find((file) => file.label === "notes.md")).toMatchObject({
		command: "privateAiConfig.reviewConflict",
		arguments: ["file:///workspace", "notes.md"],
	});
	expect(view.nodes[3].children).toContainEqual({
		label: "Sync",
		command: "privateAiConfig.sync",
		arguments: ["file:///workspace"],
	});
	expect(view.statusText).toBe("example · 3 pending changes");
});
