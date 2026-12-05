import * as fs from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { applyToWorkspace } from "../../src/core/apply";
import { pruneBackups } from "../../src/core/backup";
import { tempDir } from "../helpers/temp";

async function setup() {
	const root = await tempDir(),
		projectBackupDir = await tempDir();
	return {
		root,
		ctx: { projectBackupDir, runId: "run", patterns: ["parent/cfg/"] },
	};
}
it("backs up original bytes, verifies writes and leaves no temporary files", async () => {
	const { root, ctx } = await setup();
	await fs.writeFile(join(root, "file"), Buffer.from([0, 255]));
	expect(
		await applyToWorkspace(
			root,
			[{ dest: "file", write: Buffer.from("new") }],
			ctx,
		),
	).toEqual({ applied: ["file"] });
	expect(await fs.readFile(join(ctx.projectBackupDir, "run/file"))).toEqual(
		Buffer.from([0, 255]),
	);
	expect(await fs.readdir(root)).toEqual(["file"]);
});
it("backs up deletions and removes only empty managed parents", async () => {
	const { root, ctx } = await setup();
	await fs.mkdir(join(root, "parent/cfg/sub"), { recursive: true });
	const dest = "parent/cfg/sub/file";
	await fs.writeFile(join(root, dest), "old");
	expect(await applyToWorkspace(root, [{ dest, delete: true }], ctx)).toEqual({
		applied: [dest],
	});
	expect(
		await fs.readFile(join(ctx.projectBackupDir, "run", dest), "utf8"),
	).toBe("old");
	expect(await fs.readdir(join(root, "parent"))).toEqual([]);
});
it("stops on verification failure and reports verified paths", async () => {
	const { root, ctx } = await setup(),
		write = Buffer.from("new");
	const result = await applyToWorkspace(
		root,
		[
			{ dest: "one", write },
			{ dest: "two", write, expectHash: "invalid" },
			{ dest: "three", write },
		],
		ctx,
	);
	expect(result).toMatchObject({ applied: ["one"], failed: { dest: "two" } });
	expect((await fs.readdir(root)).sort()).toEqual(["one", "two"]);
});
it("prunes oldest backup runs", async () => {
	const dir = await tempDir();
	for (const [index, name] of ["z", "a", "b"].entries()) {
		const run = join(dir, name);
		await fs.mkdir(run);
		await fs.utimes(run, 1000 + index, 1000 + index);
	}
	await pruneBackups(dir, 2);
	expect((await fs.readdir(dir)).sort()).toEqual(["a", "b"]);
});
