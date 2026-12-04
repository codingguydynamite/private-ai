import { publish, type PublishChoice } from "./sync-publish";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { StateStore } from "./state";
import { PrivateRepo } from "../git/private-repo";
import { acquireLock } from "./lock";
import { applyToWorkspace, type WorkspaceOp } from "./apply";
import { snapshot, type EngineSettings, type Tracked } from "./sync-snapshot";
import { contentHash, isBinary, normalizeEol } from "./hash";
import { readIfExists } from "./fsx";
import { resolveInside } from "./paths";
import { pruneBackups } from "./backup";
import type { Action, Baseline, Decision, Project, SyncPlan, SyncResult, SyncUi } from "./types";

type PullSnapshot = Awaited<ReturnType<typeof snapshot>> & { root: string; baseline: Baseline };

interface GitChangeCheck {
  onPlan: (plan: SyncPlan) => void;
  canApply: (plan: SyncPlan) => Promise<boolean>;
  isCurrent?: () => boolean;
}

type BlockedSync = Extract<SyncResult, { status: "blocked" }>;

const automaticActions = new Set<Action>([
  "NONE", "ADOPT", "ADD_TO_WORKSPACE", "UPDATE_WORKSPACE", "ADD_TO_REPO", "UPDATE_REPO",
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
    super("Save " + dest + " before syncing.");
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
    project: Project,
    mode: "pull" | "sync",
    options?: { reviewEveryRound: boolean },
  ): Promise<SyncResult> {
    return this.run(project, mode, undefined, options?.reviewEveryRound);
  }

  inspect(project: Project) {
    return this.withReadyRepo(project, async () => {
      const tip = await this.repo.fetchAndFastForward(true);
      if (typeof tip !== "string") return tip;
      const skipped = new Set<string>();
      const { plan, conflicts } = await this.readSnapshot(project, skipped, true);
      for (const { dest } of plan.items) this.assertSaved(dest);
      return { status: "ready" as const, plan, conflicts, skipped: [...skipped] };
    });
  }

  checkAfterGitChange(project: Project, options: GitChangeCheck): Promise<SyncResult> {
    return this.run(project, "sync", options);
  }

  private async withReadyRepo<T>(project: Project, work: () => Promise<T>): Promise<T | BlockedSync> {
    if (this.state.projectIdFor(project.workspaceUri) !== project.id)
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
    project: Project,
    mode: "pull" | "sync",
    check?: GitChangeCheck,
    reviewEveryRound = false,
  ): Promise<SyncResult> {
    return this.withReadyRepo<SyncResult>(project, async () => {
      const skipped = new Set<string>();
      let workspaceChanged = false;
      for (let round = 0; round < (this.settings.maxRetries ?? 3); round++) {
        const tip = await this.repo.fetchAndFastForward(round === 0);
        if (typeof tip !== "string") return tip;
        const choices = new Map<string, PublishChoice>();
        const result = await this.pull(project, tip, skipped, round === 0, choices, check, reviewEveryRound);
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
      return { status: "pulled-not-pushed", detail: "Remote kept moving", skipped: [...skipped] };
    });
  }

  private async readSnapshot(project: Project, skipped: Set<string>, readOnly = false) {
    const root = this.settings.workspaceRoot ?? fileURLToPath(project.workspaceUri);
    const baseline = await this.state.readBaseline(project.id, { readOnly });
    const tracked = await this.scanTracked?.();
    return {
      root,
      baseline,
      ...(await snapshot(
        root,
        this.repo.repoDir,
        baseline,
        project.profileId,
        this.settings,
        tracked ? (dest) => tracked.has(dest) : this.isTracked,
        this.state,
        skipped,
      )),
    };
  }

  private async pull(
    project: Project,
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
      if (!changed || !baseline.baseCommit || !isCleanSync(plan) || !(await check.canApply(plan)))
        return { status: "cancelled", skipped: [...skipped] };
    } else {
      for (const { dest } of plan.items) this.assertSaved(dest);
    }
    const review =
      !check && (reviewEveryRound || (changed && (first || plan.items.some((i) => i.needsDecision))));
    const decisions = review ? await this.ui.review(plan, conflicts) : [];
    if (!decisions) return { status: "cancelled", skipped: [...skipped] };
    const ops = await this.prepareWorkspaceOps(currentSnapshot, decisions, skipped, publishChoices, !check);
    const projectBackupDir = join(this.settings.storage, "backups", project.id);
    const expected = new Map(plan.items.map((item) => [item.dest, item.local]));
    const result = await applyToWorkspace(root, ops, {
      projectBackupDir,
      runId: Date.now() + "-" + randomUUID(),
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
        "Apply failed at " + result.failed.dest + ". Verified paths: " + result.applied.join(", "),
      );
    }
    await this.savePullBaseline(currentSnapshot, skipped, project.profileId, tip);
    await pruneBackups(projectBackupDir, this.settings.backupRetention ?? 10);
    return { status: result.applied.length ? "pulled" : "up-to-date", commit: tip, skipped: [...skipped] };
  }

  private async prepareWorkspaceOps(
    { root, plan, remote, merged }: PullSnapshot,
    decisions: Decision[],
    skipped: Set<string>,
    publishChoices: Map<string, PublishChoice>,
    checkSaved: boolean,
  ) {
    const choices = new Map(decisions.map((d) => [d.dest, d]));
    const ops: WorkspaceOp[] = [];
    for (const item of plan.items) {
      const { dest, action } = item;
      const decision = choices.get(dest);
      if (item.needsDecision && !decision) throw new Error("Missing review decision");
      if (decision?.choice === "skip") {
        skipped.add(dest);
        continue;
      }
      if (checkSaved) this.assertSaved(dest);
      const choice =
        decision?.choice ??
        (action === "MERGED" ? "merged" : action.endsWith("_WORKSPACE") ? "theirs" : "mine");
      if (choice === "mine") {
        publishChoices.set(dest, { hash: item.local });
        continue;
      }
      const bytes =
        choice === "theirs" ? remote.get(dest)?.bytes : (decision?.mergedContent ?? merged.get(dest));
      if (choice === "merged" && !bytes) throw new Error("Missing resolved content");
      publishChoices.set(dest, { hash: bytes && contentHash(bytes) });
      if (bytes === undefined && item.local === undefined) continue;
      const current = await readIfExists(await resolveInside(root, dest));
      if ((current && contentHash(current)) !== item.local || (await this.isTracked(dest)))
        throw new Error("Workspace changed during review");
      ops.push(bytes === undefined ? { dest, delete: true } : { dest, write: bytes });
    }
    return ops;
  }

  private async savePullBaseline(
    { baseline, remote }: PullSnapshot,
    skipped: ReadonlySet<string>,
    profileId: string,
    tip: string,
  ) {
    const files = Object.fromEntries(Object.entries(baseline.files).filter(([dest]) => skipped.has(dest)));
    for (const [dest, file] of remote) {
      if (skipped.has(dest)) continue;
      const hash = await this.state.putBlob(isBinary(file.bytes) ? file.bytes : normalizeEol(file.bytes));
      Object.defineProperty(files, dest, {
        value: { hash, origin: file.origin },
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    await this.state.writeBaseline({ ...baseline, profileId: profileId, baseCommit: tip, files });
  }

  private assertSaved(dest: string): void {
    if (this.settings.hasUnsavedChanges?.(dest)) throw new UnsavedWorkspaceFile(dest);
  }
}
