import { expect, it } from "vitest";
import { readSettings } from "../../src/ui/settings";

it.each([
	[undefined, true],
	[true, true],
	[false, false],
	["off", false],
	["review", true],
	["pull", true],
] as const)("reads the auto sync preference %s as %s", (value, enabled) => {
	const settings = readSettings({
		get: (name, fallback) =>
			name === "sync.afterGitChange" && value !== undefined
				? (value as typeof fallback)
				: fallback,
	});
	expect(settings.afterGitChange).toBe(enabled);
});
