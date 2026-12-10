import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PrivateRepo } from "../git/private-repo";
import { applyToWorkspace } from "./apply";
import { pruneBackups } from "./backup";
import { readIfExists } from "./fsx";
import { contentHash } from "./hash";
import { acquireLock } from "./lock";
import { resolveInside } from "./paths";
import type { StateStore } from "./state";
import { type PublishChoice, publish } from "./sync-publish";
import { type EngineSettings, snapshot, type Tracked } from "./sync-snapshot";
import { prepareWorkspaceOps, savePullBaseline } from "./sync-workspace";
import type {
	Action,
	SyncPlan,
	SyncResult,
	SyncUi,
	WorkspaceLink,
} from "./types";

interface GitChangeCheck {
	mode?: "pull" | "sync";
	onPlan: (plan: SyncPlan) => void;
	canApply: (plan: SyncPlan) => Promise<boolean>;
	isCurrent?: () => boolean;
}

type BlockedSync = Extract<SyncResult, { status: "blocked" }>;

const automaticActions = new Set<Action>([
	"NONE",
	"ADOPT",
	"ADD_TO_WORKSPACE",
	"UPDATE_WORKSPACE",
	"ADD_TO_REPO",
	"UPDATE_REPO",
]);

function isCleanSync(plan: SyncPlan): boolean {
	return (
		!plan.massDeletion &&
		plan.items.every(
			(item) =>
				!item.needsDecision &&
				!item.warnings.length &&
				automaticActions.has(item.action),
		)
	);
}

export class UnsavedWorkspaceFile extends Error {
	constructor(readonly dest: string) {
		super(`Save ${dest} before syncing.`);
	}
}

export class SyncEngine {
	constructor(
		private state: StateStore,
		private repo: PrivateRepo,
		private settings: EngineSettings,
		private ui: SyncUi,
		private isTracked: Tracked,
		private scanTracked?: () => Promise<Set<string>>,
	) {}
	sync(
		project: WorkspaceLink,
		mode: "pull" | "sync",
		options?: { reviewEveryRound: boolean },
	): Promise<SyncResult> {
		return this.run(project, mode, undefined, options?.reviewEveryRound);
	}

	inspect(project: WorkspaceLink) {
		return this.withReadyRepo(project, async () => {
			const tip = await this.repo.fetchAndFastForward(true);
			if (typeof tip !== "string") return tip;
			const skipped = new Set<string>();
			const { plan, conflicts } = await this.readSnapshot(
				project,
				skipped,
				true,
			);
			for (const { dest } of plan.items) this.assertSaved(dest);
			return {
				status: "ready" as const,
				plan,
				conflicts,
				skipped: [...skipped],
			};
		});
	}

	checkAfterGitChange(
		project: WorkspaceLink,
		options: GitChangeCheck,
	): Promise<SyncResult> {
		return this.run(project, options.mode ?? "sync", options);
	}

	private async withReadyRepo<T>(
		project: WorkspaceLink,
		work: () => Promise<T>,
	): Promise<T | BlockedSync> {
		if (this.state.workspaceIdFor(project.workspaceUri) !== project.workspaceId)
			throw new Error("Project identity mismatch");
		const lock = await acquireLock(this.settings.storage);
		if (!lock) return { status: "blocked", reason: "locked" };
		try {
			const reason = await this.repo.preflight(this.settings.remote);
			if (reason) return { status: "blocked", reason };
			return await work();
		} finally {
			await lock.release();
		}
	}

	private run(
		project: WorkspaceLink,
		mode: "pull" | "sync",
		check?: GitChangeCheck,
		reviewEveryRound = false,
	): Promise<SyncResult> {
		return this.withReadyRepo<SyncResult>(project, async () => {
			const skipped = new Set<string>();
			let workspaceChanged = false;
			for (let round = 0; round < 3; round++) {
				const tip = await this.repo.fetchAndFastForward(round === 0);
				if (typeof tip !== "string") return tip;
				const choices = new Map<string, PublishChoice>();
				const result = await this.pull(
					project,
					tip,
					skipped,
					round === 0,
					choices,
					check,
					reviewEveryRound,
				);
				if (mode === "pull" || result.status === "cancelled") return result;
				workspaceChanged ||= result.status === "pulled";
				const outcome = await publish(
					this.repo,
					this.state,
					project,
					tip,
					choices,
					skipped,
					this.isTracked,
					this.settings.workspaceRoot,
					check?.isCurrent,
				);
				if (outcome === "empty")
					return workspaceChanged && result.status === "up-to-date"
						? { ...result, status: "pulled" }
						: result;
				if (outcome !== "retry") return outcome;
			}
			const latest = await this.repo.fetchAndFastForward();
			if (typeof latest !== "string") return latest;
			return {
				status: "pulled-not-pushed",
				detail: "Remote kept moving",
				skipped: [...skipped],
			};
		});
	}

	private async readSnapshot(
		project: WorkspaceLink,
		skipped: Set<string>,
		readOnly = false,
	) {
		const root =
			this.settings.workspaceRoot ?? fileURLToPath(project.workspaceUri);
		const baseline = await this.state.readBaseline(project.workspaceId, {
			readOnly,
		});
		const tracked = await this.scanTracked?.();
		return {
			root,
			baseline,
			...(await snapshot(
				root,
				this.repo.repoDir,
				baseline,
				project.projectId,
				this.settings,
				tracked ? (dest) => tracked.has(dest) : this.isTracked,
				this.state,
				skipped,
			)),
		};
	}

	private async pull(
		project: WorkspaceLink,
		tip: string,
		skipped: Set<string>,
		first: boolean,
		publishChoices: Map<string, PublishChoice>,
		check: GitChangeCheck | undefined,
		reviewEveryRound: boolean,
	): Promise<SyncResult> {
		const currentSnapshot = await this.readSnapshot(project, skipped);
		const { root, baseline, plan, conflicts } = currentSnapshot;
		const changed = plan.items.some((i) => i.action !== "NONE");
		if (check) {
			check.onPlan(plan);
			if (
				!changed ||
				!baseline.baseCommit ||
				!isCleanSync(plan) ||
				!(await check.canApply(plan))
			)
				return { status: "cancelled", skipped: [...skipped] };
		} else {
			for (const { dest } of plan.items) this.assertSaved(dest);
		}
		const review =
			!check &&
			(reviewEveryRound ||
				(changed && (first || plan.items.some((i) => i.needsDecision))));
		const decisions = review ? await this.ui.review(plan, conflicts) : [];
		if (!decisions) return { status: "cancelled", skipped: [...skipped] };
		const ops = await prepareWorkspaceOps(
			currentSnapshot,
			decisions,
			skipped,
			publishChoices,
			this.isTracked,
			check ? undefined : (dest) => this.assertSaved(dest),
		);
		const projectBackupDir = join(
			this.settings.storage,
			"backups",
			project.workspaceId,
		);
		const expected = new Map(plan.items.map((item) => [item.dest, item.local]));
		const result = await applyToWorkspace(root, ops, {
			projectBackupDir,
			runId: `${Date.now()}-${randomUUID()}`,
			patterns: this.settings.patterns,
			// A file can change after review and before its turn in the write loop.
			verifyBeforeWrite: async ({ dest }) => {
				const tracked = await this.isTracked(dest);
				const current = await readIfExists(await resolveInside(root, dest));
				if (
					tracked ||
					(current && contentHash(current)) !== expected.get(dest) ||
					check?.isCurrent?.() === false
				) {
					throw new Error("Workspace changed during sync");
				}
				if (!check) this.assertSaved(dest);
			},
		});
		if (result.failed) {
			if (!check) this.assertSaved(result.failed.dest);
			throw new Error(
				"Apply failed at " +
					result.failed.dest +
					". Verified paths: " +
					result.applied.join(", "),
			);
		}
		await savePullBaseline(
			this.state,
			currentSnapshot,
			skipped,
			project.projectId,
			tip,
		);
		await pruneBackups(projectBackupDir, this.settings.backupRetention ?? 10);
		return {
			status: result.applied.length ? "pulled" : "up-to-date",
			commit: tip,
			skipped: [...skipped],
		};
	}

	private assertSaved(dest: string): void {
		if (this.settings.hasUnsavedChanges?.(dest))
			throw new UnsavedWorkspaceFile(dest);
	}
}
