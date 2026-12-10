import type { WorkspaceOp } from "./apply";
import { readIfExists } from "./fsx";
import { contentHash, isBinary, normalizeEol } from "./hash";
import { resolveInside } from "./paths";
import type { StateStore } from "./state";
import type { PublishChoice } from "./sync-publish";
import type { snapshot, Tracked } from "./sync-snapshot";
import type { Baseline, Decision } from "./types";

type PullSnapshot = Awaited<ReturnType<typeof snapshot>> & {
	root: string;
	baseline: Baseline;
};

export async function prepareWorkspaceOps(
	{ root, plan, remote, merged }: PullSnapshot,
	decisions: Decision[],
	skipped: Set<string>,
	publishChoices: Map<string, PublishChoice>,
	isTracked: Tracked,
	assertSaved?: (dest: string) => void,
) {
	const choices = new Map(decisions.map((d) => [d.dest, d]));
	const ops: WorkspaceOp[] = [];
	for (const item of plan.items) {
		const { dest, action } = item;
		const decision = choices.get(dest);
		if (item.needsDecision && !decision)
			throw new Error("Missing review decision");
		if (decision?.choice === "skip") {
			skipped.add(dest);
			continue;
		}
		assertSaved?.(dest);
		const choice =
			decision?.choice ??
			(action === "MERGED"
				? "merged"
				: action.endsWith("_WORKSPACE")
					? "theirs"
					: "mine");
		if (choice === "mine") {
			publishChoices.set(dest, { hash: item.local });
			continue;
		}
		const bytes =
			choice === "theirs"
				? remote.get(dest)?.bytes
				: (decision?.mergedContent ?? merged.get(dest));
		if (choice === "merged" && !bytes)
			throw new Error("Missing resolved content");
		publishChoices.set(dest, { hash: bytes && contentHash(bytes) });
		if (bytes === undefined && item.local === undefined) continue;
		const current = await readIfExists(await resolveInside(root, dest));
		if (
			(current && contentHash(current)) !== item.local ||
			(await isTracked(dest))
		)
			throw new Error("Workspace changed during review");
		ops.push(
			bytes === undefined ? { dest, delete: true } : { dest, write: bytes },
		);
	}
	return ops;
}

export async function savePullBaseline(
	state: StateStore,
	{ baseline, remote }: PullSnapshot,
	skipped: ReadonlySet<string>,
	projectId: string,
	tip: string,
) {
	const files = Object.fromEntries(
		Object.entries(baseline.files).filter(([dest]) => skipped.has(dest)),
	);
	for (const [dest, file] of remote) {
		if (skipped.has(dest)) continue;
		const hash = await state.putBlob(
			isBinary(file.bytes) ? file.bytes : normalizeEol(file.bytes),
		);
		Object.defineProperty(files, dest, {
			value: { hash, origin: file.origin },
			enumerable: true,
			configurable: true,
			writable: true,
		});
	}
	await state.writeBaseline({
		...baseline,
		projectId,
		baseCommit: tip,
		files,
	});
}
