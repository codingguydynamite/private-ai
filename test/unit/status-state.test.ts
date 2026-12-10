import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { StateStore } from "../../src/core/state";
import { tempDir } from "../helpers/temp";

it("leaves corrupt project and baseline files untouched during a read-only state lookup", async () => {
	const root = await tempDir();
	const store = new StateStore(root);
	const id = store.workspaceIdFor("file:///work/project");
	const stateDir = join(root, "state");
	const baselineDir = join(stateDir, "baseline");
	const projectFile = join(stateDir, "projects.json");
	const baselineFile = join(baselineDir, `${id}.json`);
	await mkdir(baselineDir, { recursive: true });
	await writeFile(projectFile, "{ invalid projects");
	await writeFile(baselineFile, "{}");

	await expect(store.listWorkspaceLinks({ readOnly: true })).resolves.toEqual(
		[],
	);
	await expect(
		store.readBaseline(id, { readOnly: true }),
	).resolves.toMatchObject({ files: {} });
	await expect(readFile(projectFile, "utf8")).resolves.toBe(
		"{ invalid projects",
	);
	await expect(readFile(baselineFile, "utf8")).resolves.toBe("{}");
	expect((await readdir(stateDir)).sort()).toEqual([
		"baseline",
		"projects.json",
	]);
	await expect(readdir(baselineDir)).resolves.toEqual([`${id}.json`]);
});
