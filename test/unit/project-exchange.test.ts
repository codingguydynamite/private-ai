import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { createProjectAndPush, linkProject } from "../../src/core/project-ops";
import { StateStore } from "../../src/core/state";
import { SyncEngine } from "../../src/core/sync-engine";
import { PrivateRepo } from "../../src/git/private-repo";
import { tempDir } from "../helpers/temp";

it("exchanges instructions between two workspaces linked to the same standalone project", async () => {
	const root = await tempDir();
	const storage = join(root, "storage");
	const remote = join(root, "private.git");
	const projectId = "project";
	const dest = "AGENTS.md";
	const repo = new PrivateRepo(join(storage, "repo"), "main");
	const state = new StateStore(storage);
	const author = join(root, "author-workspace");
	const colleague = join(root, "colleague-workspace");
	await Promise.all([
		mkdir(author),
		mkdir(colleague),
		mkdir(repo.repoDir, { recursive: true }),
	]);
	vi.spyOn(repo, "preflight").mockResolvedValue(undefined);
	vi.spyOn(repo, "fetchAndFastForward").mockResolvedValue("tip");
	const commit = vi.spyOn(repo, "commitPaths").mockResolvedValue("commit");
	const push = vi.spyOn(repo, "push").mockResolvedValue("ok");
	const engine = new SyncEngine(
		state,
		repo,
		{ remote, storage, patterns: [dest], excludes: [] },
		{ review: async () => [] },
		() => false,
	);

	await createProjectAndPush(storage, repo, remote, projectId, "Project team");
	const authorLink = await linkProject(
		storage,
		state,
		repo,
		pathToFileURL(author).href,
		projectId,
		remote,
	);
	const colleagueLink = await linkProject(
		storage,
		state,
		repo,
		pathToFileURL(colleague).href,
		projectId,
		remote,
	);

	const authorFile = join(author, dest);
	const colleagueFile = join(colleague, dest);
	await writeFile(authorFile, "Team instructions\n");
	expect(await engine.sync(authorLink, "sync")).toMatchObject({
		status: "synced",
	});
	expect(await engine.sync(colleagueLink, "pull")).toMatchObject({
		status: "pulled",
	});
	expect(await readFile(colleagueFile, "utf8")).toBe("Team instructions\n");

	await writeFile(
		colleagueFile,
		"Team instructions\nAdd tests for new behavior.\n",
	);
	expect(await engine.sync(colleagueLink, "sync")).toMatchObject({
		status: "synced",
	});
	expect(await engine.sync(authorLink, "pull")).toMatchObject({
		status: "pulled",
	});
	expect(await readFile(authorFile, "utf8")).toBe(
		"Team instructions\nAdd tests for new behavior.\n",
	);
	expect(commit).toHaveBeenLastCalledWith(
		[`projects/${projectId}/files/${dest}`],
		expect.any(String),
	);
	expect(push).toHaveBeenCalledTimes(3);

	const oldFile = join(author, "OLD.md");
	const oldContent = "Instructions kept in the workspace\n";
	await writeFile(oldFile, oldContent);
	const baseline = await state.readBaseline(authorLink.workspaceId);
	baseline.files["OLD.md"] = {
		hash: await state.putBlob(Buffer.from(oldContent)),
		origin: "shared",
	};
	await state.writeBaseline(baseline);
	expect(await engine.sync(authorLink, "pull")).toMatchObject({
		status: "up-to-date",
	});
	expect(await readFile(oldFile, "utf8")).toBe(oldContent);
	expect(
		await repo.readFile(`projects/${projectId}/files/OLD.md`),
	).toBeUndefined();
});
