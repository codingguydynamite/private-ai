import { copyFile, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { writeNewProfile } from "../../src/core/profiles";
import { StateStore } from "../../src/core/state";
import { SyncEngine } from "../../src/core/sync-engine";
import { PrivateRepo } from "../../src/git/private-repo";
import { tempDir } from "../helpers/temp";

async function setup(existingLocalFile = false) {
	const dir = await tempDir();
	const root = join(dir, "workspace");
	const storage = join(dir, "storage");
	const repo = new PrivateRepo(join(dir, "clone"), "main");
	await Promise.all([mkdir(root), mkdir(storage), mkdir(repo.repoDir)]);
	await writeNewProfile(repo.repoDir, "team", "Team instructions");
	const files = join(repo.repoDir, "profiles", "team", "files");
	await mkdir(files, { recursive: true });
	const remoteFile = join(files, "CLAUDE.md");
	await writeFile(remoteFile, "Original\n");
	if (existingLocalFile)
		await writeFile(join(files, "AGENTS.md"), "Original\n");

	const state = new StateStore(storage);
	const workspaceUri = pathToFileURL(root).href;
	const project = {
		id: state.projectIdFor(workspaceUri),
		workspaceUri,
		profileId: "team",
		linkedAt: new Date().toISOString(),
	};
	vi.spyOn(repo, "preflight").mockResolvedValue(undefined);
	vi.spyOn(repo, "fetchAndFastForward").mockResolvedValue("tip");
	const commit = vi.spyOn(repo, "commitPaths").mockResolvedValue("published");
	const push = vi.spyOn(repo, "push").mockResolvedValue("ok");
	const undo = vi.spyOn(repo, "undoRunCommit").mockResolvedValue(undefined);
	const review = vi.fn().mockResolvedValue([]);
	const engine = new SyncEngine(
		state,
		repo,
		{
			remote: dir,
			storage,
			patterns: ["AGENTS.md", "CLAUDE.md"],
			excludes: [],
		},
		{ review },
		() => false,
	);
	expect(await engine.sync(project, "pull")).toMatchObject({
		status: "pulled",
	});
	review.mockClear();
	return {
		dir,
		root,
		files,
		remoteFile,
		engine,
		project,
		commit,
		push,
		undo,
		review,
	};
}

it.each([false, true])(
	"publishes saved local changes with incoming updates = %s",
	async (incoming) => {
		const { dir, root, files, remoteFile, engine, project, push, review } =
			await setup(incoming);
		if (incoming)
			await copyFile(join(root, "AGENTS.md"), join(dir, "local.backup"));
		await writeFile(join(root, "AGENTS.md"), "Local instructions\n");
		if (incoming) {
			await copyFile(remoteFile, join(dir, "remote.backup"));
			await writeFile(remoteFile, "Colleague instructions\n");
		}

		const callbacks = { onPlan: vi.fn(), canApply: async () => true };
		expect(await engine.checkAfterGitChange(project, callbacks)).toMatchObject({
			status: "synced",
		});
		expect(await readFile(join(files, "AGENTS.md"), "utf8")).toBe(
			"Local instructions\n",
		);
		expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe(
			incoming ? "Colleague instructions\n" : "Original\n",
		);
		expect(push).toHaveBeenCalledOnce();
		expect(review).not.toHaveBeenCalled();
		await engine.checkAfterGitChange(project, callbacks);
		expect(push).toHaveBeenCalledOnce();
	},
);

it("leaves deletions for review and does not publish other edits with them", async () => {
	const { dir, root, remoteFile, engine, project, commit, push } =
		await setup();
	await copyFile(remoteFile, join(dir, "deleted.backup"));
	await unlink(remoteFile);
	await writeFile(join(root, "AGENTS.md"), "Local instructions\n");

	const canApply = vi.fn().mockResolvedValue(true);
	expect(
		await engine.checkAfterGitChange(project, { onPlan: vi.fn(), canApply }),
	).toMatchObject({ status: "cancelled" });
	expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("Original\n");
	expect(canApply).not.toHaveBeenCalled();
	expect(commit).not.toHaveBeenCalled();
	expect(push).not.toHaveBeenCalled();
});

it("undoes the private commit if the workspace changes just before publishing", async () => {
	const { root, engine, project, commit, push, undo } = await setup();
	await writeFile(join(root, "AGENTS.md"), "Local instructions\n");
	let current = true;
	commit.mockImplementation(async () => {
		current = false;
		return "published";
	});

	expect(
		await engine.checkAfterGitChange(project, {
			onPlan: vi.fn(),
			canApply: async () => true,
			isCurrent: () => current,
		}),
	).toMatchObject({ status: "cancelled" });
	expect(undo).toHaveBeenCalledWith("tip", "published");
	expect(push).not.toHaveBeenCalled();
});
