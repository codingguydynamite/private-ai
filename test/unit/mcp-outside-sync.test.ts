import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runGit } from "../../src/git/git";
import { listOutsideSync } from "../../src/mcp/outside-sync";
import { tempDir } from "../helpers/temp";

it("lists tracked managed and project paths while respecting local and configured exclusions", async () => {
	const repo = await tempDir();
	const root = join(repo, "nested");
	await mkdir(root);
	const paths = [
		"agent's notes.md",
		"project.md",
		"excluded.md",
		"settings.local.json",
		"other.md",
	];
	for (const path of [...paths, "pending.md"])
		await writeFile(join(root, path), "private contents");
	expect((await runGit(["init"], { cwd: repo })).code).toBe(0);
	expect((await runGit(["add", "--", ...paths], { cwd: root })).code).toBe(0);
	const index = () => runGit(["ls-files", "--stage"], { cwd: repo });
	const before = await index();
	const result = await listOutsideSync(
		root,
		["agent's notes.md", "pending.md", "excluded.md", "settings.local.json"],
		["excluded.md"],
		["project.md"],
	);
	expect(result.files.map((file) => file.dest)).toEqual([
		"agent's notes.md",
		"project.md",
	]);
	expect(result.files[0].untrack.powershell).toBe(
		"git --literal-pathspecs rm --cached -- 'nested/agent''s notes.md'",
	);
	expect(result.files[0].rewriteHistory.posix).toContain(
		"--path='nested/agent'\\''s notes.md'",
	);
	expect(JSON.stringify(result)).not.toContain("private contents");
	expect(await index()).toEqual(before);
});
