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
	const projectDir = join(storage, "repo", "projects", "dev");
	const dest = "AGENTS.md";
	const second = "CLAUDE.md";
	await Promise.all([
		mkdir(root),
		mkdir(join(projectDir, "files"), { recursive: true }),
	]);
	const state = new StateStore(storage);
	const workspaceUri = pathToFileURL(root).href;
	const id = state.workspaceIdFor(workspaceUri);
	const project = {
		workspaceId: id,
		workspaceUri,
		projectId: "dev",
		linkedAt: "initial-link",
	};
	await state.saveWorkspaceLink(project);
	await state.writeBaseline({
		version: 1,
		workspaceId: id,
		projectId: "dev",
		baseCommit: null,
		files: {},
	});
	await writeFile(
		join(projectDir, "project.json"),
		JSON.stringify({ version: 1, description: "test", extends: [] }),
	);
	const workspaceFile = join(root, dest);
	const remoteFile = join(projectDir, "files", dest);
	await writeFile(workspaceFile, "mine\n");
	await writeFile(remoteFile, "theirs\n");
	const connectionId = await saveConnection(storage, storage, "main");
	const grant = await accessPath(storage, id);
	await atomicWrite(
		grant,
		JSON.stringify({
			connectionId,
			root,
			workspaceId: id,
			linkedAt: project.linkedAt,
			projectId: "dev",
			settings: {
				remote: storage,
				branch: "main",
				patterns: [dest, second],
				excludes: [],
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
	await writeFile(join(root, second), "local instructions");
	await writeFile(join(projectDir, "files", second), "shared instructions");
	const first = await plan();
	expect(ff).toHaveBeenCalledWith(true);
	for (const decisions of [[], [{ dest, choice: "skip" }]]) {
		expect(
			await runTool(storage, id, "applySync", { planId: first, decisions }),
		).toMatchObject({
			status: "conflicts-pending",
			conflicts: expect.arrayContaining([dest, second]),
		});
	}
	expect(
		await runTool(storage, id, "readConflict", {
			planId: first,
			hunk: 1,
			dest,
		}),
	).toMatchObject({ status: "conflict", local: "mine\n", remote: "theirs\n" });
	await writeFile(workspaceFile, "mine updated\n");
	const decisions = [
		{ dest, choice: "merged", resolutions: ["combined\n"] },
		{ dest: second, choice: "theirs" },
	];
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
	expect(await readFile(join(root, second), "utf8")).toBe(
		"shared instructions",
	);
	expect(await readdir(join(storage, "mcp", id))).not.toContain("request.json");
	const [backup] = await readdir(backups);
	expect(await readFile(join(backups, backup, dest), "utf8")).toBe(
		"mine updated\n",
	);
	await rm(grant);
	await expect(plan()).rejects.toThrow();
}, 20_000);
