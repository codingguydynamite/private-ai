import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { atomicWrite } from "../../src/core/fsx";
import { saveConnection } from "../../src/core/project-storage";
import { StateStore } from "../../src/core/state";
import { PrivateRepo } from "../../src/git/private-repo";
import { accessPath } from "../../src/mcp/access";
import { runTool } from "../../src/mcp/run-tool";
import { tempDir } from "../helpers/temp";

it("resolves a text conflict headlessly, revalidates the plan and backs up before publishing", async () => {
	const storage = await tempDir();
	const root = join(storage, "workspace");
	const profile = join(storage, "repo", "profiles", "dev");
	const dest = "AGENTS.md";
	await Promise.all([
		mkdir(root),
		mkdir(join(profile, "files"), { recursive: true }),
	]);
	const state = new StateStore(storage);
	const workspaceUri = pathToFileURL(root).href;
	const id = state.projectIdFor(workspaceUri);
	const project = {
		id,
		workspaceUri,
		profileId: "dev",
		linkedAt: "initial-link",
	};
	await state.saveProject(project);
	await state.writeBaseline({
		version: 1,
		projectId: id,
		profileId: "dev",
		baseCommit: null,
		files: {},
	});
	await writeFile(
		join(profile, "profile.json"),
		JSON.stringify({ version: 1, description: "test", extends: [] }),
	);
	const workspaceFile = join(root, dest);
	const remoteFile = join(profile, "files", dest);
	await writeFile(workspaceFile, "mine\n");
	await writeFile(remoteFile, "theirs\n");
	const connectionId = await saveConnection(storage, storage, "main");
	const grant = await accessPath(storage, id);
	await atomicWrite(
		grant,
		JSON.stringify({
			connectionId,
			root,
			projectId: id,
			linkedAt: project.linkedAt,
			profile: "dev",
			settings: {
				remote: storage,
				branch: "main",
				patterns: [dest],
				excludes: [],
				maxRetries: 3,
				backupRetention: 10,
				ignoreTarget: "none",
			},
		}),
	);
	vi.spyOn(PrivateRepo.prototype, "preflight").mockResolvedValue(undefined);
	const ff = vi
		.spyOn(PrivateRepo.prototype, "fetchAndFastForward")
		.mockResolvedValue("tip");
	vi.spyOn(PrivateRepo.prototype, "commitPaths").mockResolvedValue("commit");
	const push = vi.spyOn(PrivateRepo.prototype, "push").mockResolvedValue("ok");
	const plan = async () =>
		z
			.object({ planId: z.string() })
			.parse(await runTool(storage, id, "planSync", {})).planId;
	const first = await plan();
	expect(ff).toHaveBeenCalledWith(true);
	for (const decisions of [[], [{ dest, choice: "skip" }]]) {
		expect(
			await runTool(storage, id, "applySync", { planId: first, decisions }),
		).toMatchObject({
			status: "conflicts-pending",
			conflicts: [dest],
		});
	}
	expect(
		await runTool(storage, id, "readConflict", {
			planId: first,
			hunk: 1,
			dest,
		}),
	).toMatchObject({ status: "conflict", local: "mine\n", remote: "theirs\n" });
	expect(
		await runTool(storage, id, "applySync", {
			planId: first,
			decisions: [{ dest, choice: "theirs" }],
		}),
	).toMatchObject({ status: "approval-required" });
	expect(push).not.toHaveBeenCalled();
	await writeFile(workspaceFile, "mine updated\n");
	const decisions = [{ dest, choice: "merged", resolutions: ["combined\n"] }];
	expect(
		await runTool(storage, id, "applySync", { planId: first, decisions }),
	).toMatchObject({ status: "stale-plan" });
	expect(
		await runTool(storage, id, "applySync", {
			planId: await plan(),
			decisions,
		}),
	).toMatchObject({ status: "synced" });
	expect(await readFile(workspaceFile, "utf8")).toBe("combined\n");
	expect(await readFile(remoteFile, "utf8")).toBe("combined\n");
	expect(push).toHaveBeenCalledOnce();
	const backups = join(storage, "backups", id);
	const [backup] = await readdir(backups);
	expect(await readFile(join(backups, backup, dest), "utf8")).toBe(
		"mine updated\n",
	);
	await rm(grant);
	await expect(plan()).rejects.toThrow();
}, 20_000);
