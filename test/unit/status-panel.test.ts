import { expect, it } from "vitest";
import { buildPanelModel } from "../../src/ui/tree-model";

it("offers connection from the main view before setup and displays the selected branch after it", () => {
	const disconnected = buildPanelModel({
		connected: false,
		remote: "",
		branch: "main",
	});
	expect(disconnected.nodes[0].command).toBe(
		"privateAiConfig.connectRepository",
	);

	const connected = buildPanelModel({
		connected: true,
		remote: "ssh://git@example.com/team/rules.git",
		branch: "team/ai-rules",
	});
	expect(connected.nodes[0].description).toBe(
		"Connected · example.com/team/rules.git",
	);
	expect(connected.nodes[0].children).toContainEqual(
		expect.objectContaining({ label: "Branch", description: "team/ai-rules" }),
	);
	expect(connected.nodes[1].command).toBe("privateAiConfig.linkProject");
});

it("distinguishes managed changes from project-owned and excluded files", () => {
	const panel = buildPanelModel({
		connected: true,
		remote: "https://example.com/team/rules.git",
		branch: "main",
		project: {
			workspaceId: "p",
			workspaceUri: "file:///project",
			projectId: "typescript-team",
			linkedAt: "",
		},
		plan: {
			massDeletion: false,
			items: [
				{
					dest: "AGENTS.md",
					action: "NONE",
					origin: "typescript-team",
					warnings: [],
					needsDecision: false,
				},
				{
					dest: ".codex/rules.md",
					action: "ADD_TO_REPO",
					origin: "typescript-team",
					warnings: [],
					needsDecision: false,
				},
			],
		},
		skipped: new Set(["CLAUDE.md", ".codex/settings.local.json"]),
		clientOwned: new Set(["CLAUDE.md"]),
		skipReasons: new Map([[".codex/settings.local.json", "excluded"]]),
	});
	const [managed, excluded] = panel.nodes[2].children ?? [];
	expect(managed).toMatchObject({
		label: "Managed by Private AI",
		description: "2",
		children: [
			{ label: ".codex/rules.md", description: "Local change" },
			{ label: "AGENTS.md", description: "In sync" },
		],
	});
	expect(excluded).toMatchObject({
		label: "Outside sync",
		description: "2",
		children: [
			{
				label: ".codex/settings.local.json",
				description: "Excluded by pattern",
			},
			{ label: "CLAUDE.md", description: "Tracked by project Git" },
		],
	});
	expect(panel.statusText).toBe("typescript-team · 1 pending change");
});
