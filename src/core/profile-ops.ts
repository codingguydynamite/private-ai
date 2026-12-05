import * as fs from "node:fs/promises";
import type { PrivateRepo } from "../git/private-repo";
import { acquireLock } from "./lock";
import { readProfile, writeNewProfile } from "./profiles";
import type { RepositorySource, StateStore } from "./state";
import type { BlockReason, Project } from "./types";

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
export async function createProfileAndPush(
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
			const paths = await writeNewProfile(repo.repoDir, id, description);
			const commit = await repo.commitPaths(paths, `create profile ${id}`);
			if (!commit) throw new Error("Profile was not committed");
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
				if (latest === tip) throw new Error("Profile push failed");
			}
		}
		throw new Error("Remote kept moving during profile creation");
	});
}
export async function linkProject(
	storage: string,
	state: StateStore,
	repo: PrivateRepo,
	workspaceUri: string,
	profileId: string,
	remote: string,
) {
	return withLock(storage, async () => {
		const reason = await repo.preflight(remote);
		if (reason) throw new Blocked(reason);
		await readProfile(repo.repoDir, profileId);
		const id = state.projectIdFor(workspaceUri);
		if ((await state.listProjects()).some((p) => p.id === id))
			throw new Error("Unlink this folder before linking another profile");
		const project = {
			id,
			workspaceUri,
			profileId,
			linkedAt: new Date().toISOString(),
		};
		const previous = await state.readDetachedBaseline(project, {
			remote,
			branch: repo.branchName,
		});
		const canResume =
			previous?.baseCommit &&
			(await repo.hasCommitOnRemoteBranch(previous.baseCommit));
		await state.writeBaseline(
			canResume
				? previous
				: { version: 1, projectId: id, profileId, baseCommit: null, files: {} },
		);
		await state.saveProject(project);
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
	project: Project,
	options: UnlinkOptions,
) {
	await withLock(storage, async () => {
		if (state.projectIdFor(project.workspaceUri) !== project.id)
			throw new Error("Invalid project identity");
		const current = (await state.listProjects()).find(
			(p) => p.id === project.id,
		);
		if (
			current?.linkedAt !== project.linkedAt ||
			current.profileId !== project.profileId ||
			current.workspaceUri !== project.workspaceUri
		) {
			throw new Blocked("not-linked");
		}
		const baseline = await state.readBaseline(project.id);
		if (baseline.baseCommit && baseline.profileId === project.profileId) {
			const source = await options.source();
			if (source) await state.saveDetachedBaseline(baseline, source);
		}
		await options.cleanup?.();
		await state.removeProject(project.id);
	});
}
