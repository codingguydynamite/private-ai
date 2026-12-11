import * as fs from "node:fs/promises";
import type { PrivateRepo } from "../git/private-repo";
import { acquireLock } from "./lock";
import { readProject, writeNewProject } from "./projects";
import type { RepositorySource, StateStore } from "./state";
import type { BlockReason, WorkspaceLink } from "./types";

export class Blocked extends Error {
	constructor(readonly reason: BlockReason) {
		super(`Operation blocked: ${reason}`);
	}
}
export async function withLock<T>(
	storage: string,
	work: () => Promise<T>,
): Promise<T> {
	await fs.mkdir(storage, { recursive: true });
	const lock = await acquireLock(storage);
	if (!lock) throw new Blocked("locked");
	try {
		return await work();
	} finally {
		await lock.release();
	}
}
export async function createProjectAndPush(
	storage: string,
	repo: PrivateRepo,
	remote: string,
	id: string,
	description: string,
) {
	return withLock(storage, async () => {
		const reason = await repo.preflight(remote);
		if (reason) throw new Blocked(reason);
		for (let attempt = 0; attempt < 2; attempt++) {
			const tip = await repo.fetchAndFastForward(attempt === 0);
			if (typeof tip !== "string") throw new Blocked(tip.reason);
			const paths = await writeNewProject(repo.repoDir, id, description);
			const commit = await repo.commitPaths(paths, `create project ${id}`);
			if (!commit) throw new Error("Project was not committed");
			let result: Awaited<ReturnType<PrivateRepo["push"]>>;
			try {
				result = await repo.push();
			} catch {
				result = "error";
			}
			if (result === "ok") return;
			const blocked = await repo.undoRunCommit(tip, commit);
			if (blocked) throw new Blocked(blocked.reason);
			if (result !== "rejected") {
				// A simultaneous receive-pack can report a remote ref lock failure.
				const latest = await repo.fetchAndFastForward();
				if (typeof latest !== "string") throw new Blocked(latest.reason);
				if (latest === tip) throw new Error("Project push failed");
			}
		}
		throw new Error("Remote kept moving during project creation");
	});
}
export async function linkProject(
	storage: string,
	state: StateStore,
	repo: PrivateRepo,
	workspaceUri: string,
	projectId: string,
	remote: string,
	replacing?: WorkspaceLink,
) {
	return withLock(storage, async () => {
		const reason = await repo.preflight(remote);
		if (reason) throw new Blocked(reason);
		await readProject(repo.repoDir, projectId);
		const id = state.workspaceIdFor(workspaceUri);
		const current = (await state.listWorkspaceLinks()).find(
			(p) => p.workspaceId === id,
		);
		if (current && !replacing)
			throw new Error("Unlink this folder before linking another project");
		if (
			replacing &&
			(!current ||
				current.workspaceUri !== workspaceUri ||
				current.linkedAt !== replacing.linkedAt ||
				current.projectId !== replacing.projectId)
		)
			throw new Blocked("not-linked");
		if (current?.projectId === projectId) return current;
		const project = {
			workspaceId: id,
			workspaceUri,
			projectId,
			linkedAt: new Date().toISOString(),
		};
		const source = { remote, branch: repo.branchName };
		const previous = await state.readDetachedBaseline(project, source);
		const canResume =
			previous?.baseCommit &&
			(await repo.hasCommitOnRemoteBranch(previous.baseCommit));
		const original = current && (await state.readBaseline(id));
		if (original?.baseCommit && original.projectId === current?.projectId)
			await state.saveDetachedBaseline(original, source);
		await state.writeBaseline(
			canResume
				? previous
				: {
						version: 1,
						workspaceId: id,
						projectId,
						baseCommit: null,
						files: {},
					},
		);
		try {
			await state.saveWorkspaceLink(project);
		} catch (error) {
			if (original) await state.writeBaseline(original);
			throw error;
		}
		return project;
	});
}
interface UnlinkOptions {
	cleanup?: () => Promise<void>;
	source: () => Promise<RepositorySource | undefined>;
}

export async function unlinkProject(
	storage: string,
	state: StateStore,
	project: WorkspaceLink,
	options: UnlinkOptions,
) {
	await withLock(storage, async () => {
		if (state.workspaceIdFor(project.workspaceUri) !== project.workspaceId)
			throw new Error("Invalid project identity");
		const current = (await state.listWorkspaceLinks()).find(
			(p) => p.workspaceId === project.workspaceId,
		);
		if (
			current?.linkedAt !== project.linkedAt ||
			current.projectId !== project.projectId ||
			current.workspaceUri !== project.workspaceUri
		) {
			throw new Blocked("not-linked");
		}
		const baseline = await state.readBaseline(project.workspaceId);
		if (baseline.baseCommit && baseline.projectId === project.projectId) {
			const source = await options.source();
			if (source) await state.saveDetachedBaseline(baseline, source);
		}
		await options.cleanup?.();
		await state.removeWorkspaceLink(project.workspaceId);
	});
}
