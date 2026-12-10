import { fileURLToPath } from "node:url";
import type { PrivateRepo } from "../git/private-repo";
import { atomicWrite, readIfExists, removeIfExists } from "./fsx";
import { contentHash, isBinary, normalizeEol } from "./hash";
import { resolveInside } from "./paths";
import type { StateStore } from "./state";
import type { Tracked } from "./sync-snapshot";
import type { SyncResult, WorkspaceLink } from "./types";

export interface PublishChoice {
	hash?: string;
}
export async function publish(
	repo: PrivateRepo,
	state: StateStore,
	project: WorkspaceLink,
	tip: string,
	choices: Map<string, PublishChoice>,
	skipped: Set<string>,
	isTracked: Tracked,
	workspaceRoot?: string,
	isCurrent?: () => boolean,
): Promise<SyncResult | "retry" | "empty"> {
	const baseline = await state.readBaseline(project.workspaceId),
		root = workspaceRoot ?? fileURLToPath(project.workspaceUri);
	const writes = [];
	for (const [dest, choice] of choices) {
		if (skipped.has(dest)) continue;
		const base = Object.hasOwn(baseline.files, dest)
			? baseline.files[dest]
			: undefined;
		if (base?.hash === choice.hash) continue;
		const bytes = await readIfExists(await resolveInside(root, dest));
		if (
			(bytes && contentHash(bytes)) !== choice.hash ||
			(await isTracked(dest))
		)
			throw new Error("Workspace changed after review");
		const repoPath = `projects/${project.projectId}/files/${dest}`;
		const target = await resolveInside(repo.repoDir, repoPath);
		writes.push({
			dest,
			repoPath,
			target,
			bytes: bytes && (isBinary(bytes) ? bytes : normalizeEol(bytes)),
		});
	}
	if (!writes.length) return "empty";
	if (isCurrent?.() === false)
		return { status: "cancelled", skipped: [...skipped] };
	for (const w of writes) {
		if (w.bytes === undefined) await removeIfExists(w.target);
		else await atomicWrite(w.target, w.bytes);
		const actual = await readIfExists(w.target);
		if ((actual && contentHash(actual)) !== (w.bytes && contentHash(w.bytes)))
			throw new Error("Clone write verification failed");
	}
	const fileLabel = writes.length === 1 ? "file" : "files";
	const commit = await repo.commitPaths(
		writes.map((w) => w.repoPath),
		`sync ${project.projectId} (${writes.length} ${fileLabel})`,
	);
	if (!commit) return "empty";
	if (isCurrent?.() === false) {
		return (
			(await repo.undoRunCommit(tip, commit)) ?? {
				status: "cancelled",
				skipped: [...skipped],
			}
		);
	}
	let result: Awaited<ReturnType<PrivateRepo["push"]>>;
	try {
		result = await repo.push();
	} catch {
		result = "error";
	}
	if (result !== "ok") {
		const blocked = await repo.undoRunCommit(tip, commit);
		if (blocked) return blocked;
		return result === "rejected"
			? "retry"
			: {
					status: "pulled-not-pushed",
					detail: "Git push failed",
					skipped: [...skipped],
				};
	}
	for (const w of writes) {
		if (w.bytes === undefined) delete baseline.files[w.dest];
		else
			Object.defineProperty(baseline.files, w.dest, {
				value: {
					hash: await state.putBlob(w.bytes),
					origin: project.projectId,
				},
				enumerable: true,
				writable: true,
				configurable: true,
			});
	}
	await state.writeBaseline({ ...baseline, baseCommit: commit });
	return { status: "synced", commit, skipped: [...skipped] };
}
