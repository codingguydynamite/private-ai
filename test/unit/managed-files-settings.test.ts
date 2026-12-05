import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { matchesPattern } from "../../src/core/scanner";
import { command } from "../../src/ui/commands";
import type { Services } from "../../src/ui/services";
import { readSettings } from "../../src/ui/settings";

const executeCommand = vi.hoisted(() => vi.fn());
vi.mock("vscode", () => ({ commands: { executeCommand }, window: {} }));

const manifest = JSON.parse(readFileSync(resolve("package.json"), "utf8"));

it("opens the managed patterns setting from the view title command", async () => {
	await command("configureManagedFiles", {} as Services);
	expect(executeCommand).toHaveBeenCalledWith(
		"workbench.action.openSettings",
		"@id:privateAiConfig.managedPatterns",
	);
	expect(manifest.contributes.menus["view/title"]).toContainEqual(
		expect.objectContaining({
			command: "privateAiConfig.configureManagedFiles",
			when: "view == privateAiConfig.status",
		}),
	);
});

it("prepopulates VS Code Settings with the runtime defaults", () => {
	const settings = readSettings({ get: (_name, fallback) => fallback });
	expect(
		manifest.contributes.configuration.properties[
			"privateAiConfig.managedPatterns"
		],
	).toMatchObject({
		default: settings.patterns,
		items: { type: "string" },
	});
});

it("uses configured paths, including an empty list, in place of discovery defaults", () => {
	const settingsWith = (patterns: string[]) =>
		readSettings({
			get: <T>(name: string, fallback: T) =>
				name === "managedPatterns" ? (patterns as T) : fallback,
		});
	const { patterns } = settingsWith(["WORKFLOW.md", "config/ai/"]);
	expect(matchesPattern("WORKFLOW.md", patterns)).toBe(true);
	expect(matchesPattern("config/ai/team.md", patterns)).toBe(true);
	expect(matchesPattern("AGENTS.md", patterns)).toBe(false);
	expect(settingsWith([]).patterns).toEqual([]);
});
