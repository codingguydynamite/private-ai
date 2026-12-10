import * as fs from "node:fs/promises";
import * as path from "node:path";
import { expect, it } from "vitest";
import {
	isExcludedName,
	matchesPattern,
	scanWorkspace,
} from "../../src/core/scanner";
import { tempDir } from "../helpers/temp";

it("matches complete paths or directory descendants", () => {
	expect(matchesPattern("a/b", ["a/"])).toBe(true);
	expect(matchesPattern("a/b", ["a"])).toBe(false);
	expect(matchesPattern("a", ["a"])).toBe(true);
	for (const name of [
		".env",
		".env.dev",
		"x.pem",
		"x.key",
		"id_rsa.pub",
		"settings.local.json",
		"x.local.md",
		".credentials.json",
		"auth.json",
		".DS_Store",
	])
		expect(isExcludedName(name)).toBe(true);
});

it("filters excluded and client-owned files and reports size and depth limits", async () => {
	const root = await tempDir();
	const deep = `cfg/${"dir/".repeat(13)}deep`;
	for (const dest of [
		"cfg/ok",
		"extra",
		"cfg/.env",
		"cfg/settings.local.json",
		"cfg/node_modules/pkg",
		"cfg/tracked",
		"cfg/large",
		"cfg/excluded",
		deep,
	]) {
		const target = path.join(root, dest);
		await fs.mkdir(path.dirname(target), { recursive: true });
		await fs.writeFile(
			target,
			dest.endsWith("large") ? Buffer.alloc(1024 * 1024 + 1) : "data",
		);
	}
	const result = await scanWorkspace(root, {
		patterns: ["cfg/"],
		excludes: ["cfg/excluded"],
		extraDests: ["extra"],
		isTracked: (d) => d === "cfg/tracked",
	});
	expect([...result.files.keys()].sort()).toEqual(["cfg/ok", "extra"]);
	expect(result.skipped.map((s) => s.reason)).toEqual(
		expect.arrayContaining(["depth-limit", "too-large", "client-owned"]),
	);
});

it("excludes the Claude scheduler runtime lock", () => {
	expect(isExcludedName("scheduled_tasks.lock")).toBe(true);
});
