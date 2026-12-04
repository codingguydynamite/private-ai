import { z } from "zod";
import type { SyncPlan, ConflictData, Decision } from "../core/types";
import { agentChoices, prepareDecisions, syncPlanId } from "./sync-plan";

const planId = z.string().regex(/^[a-f0-9]{64}$/);
export const readInput = z.strictObject({
  planId,
  dest: z.string().min(1),
  hunk: z.number().int().min(1),
  offset: z.number().int().min(0).optional(),
});
export const applyInput = z.strictObject({
  planId,
  allowPartial: z.boolean().optional(),
  decisions: z
    .array(
      z
        .object({
          dest: z.string().min(1),
          choice: z.enum(["mine", "theirs", "merged", "skip"]),
          resolutions: z.array(z.string().max(1024 * 1024)).optional(),
        })
        .strict(),
    )
    .max(2_000),
});

export function describePlan(
  scope: string,
  root: string,
  profile: string,
  branch: string,
  plan: SyncPlan,
  conflicts: ConflictData[],
  skipped: string[],
) {
  const byPath = new Map(conflicts.map((conflict) => [conflict.dest, conflict]));
  return {
    status: plan.items.some(({ action }) => action !== "NONE") ? "ready" : "up-to-date",
    workspace: root,
    profile,
    branch,
    planId: syncPlanId(scope, plan),
    massDeletion: plan.massDeletion,
    skipped,
    changes: plan.items
      .filter(({ action }) => action !== "NONE")
      .map((item) => ({
        dest: item.dest,
        action: item.action,
        conflictKind: item.conflictKind,
        warnings: item.warnings,
        choices: agentChoices(item, byPath.get(item.dest)),
        workspaceExists: item.local !== undefined,
        colleagueVersionExists: item.remote !== undefined,
      })),
  };
}

export function needsApproval(plan: SyncPlan, decisions: Decision[]): boolean {
  const choices = new Map(decisions.map((d) => [d.dest, d.choice]));
  return (
    plan.massDeletion ||
    decisions.some((d) => d.choice === "skip") ||
    plan.items.some(
      (i) =>
        i.action !== "NONE" &&
        (i.warnings.length > 0 ||
          i.action.startsWith("DELETE_") ||
          (i.action === "CONFLICT" && choices.get(i.dest) !== "merged")),
    )
  );
}

export function reviewAgentPlan(plan: SyncPlan, conflicts: ConflictData[], input: z.infer<typeof applyInput>) {
  const changes = plan.items.filter((item) => item.action !== "NONE");
  const proposed = new Map(input.decisions.map((d) => [d.dest, d.choice]));
  const pending = changes
    .filter(
      (item) => item.action === "CONFLICT" && (!proposed.has(item.dest) || proposed.get(item.dest) === "skip"),
    )
    .map((item) => item.dest);
  if (pending.length && !input.allowPartial) return { status: "conflicts-pending" as const, conflicts: pending };

  const decisions = prepareDecisions(plan, conflicts, input.decisions);
  const changeCount = changes.filter((item) => proposed.get(item.dest) !== "skip").length;
  if (pending.length && !changeCount) return { status: "conflicts-pending" as const, conflicts: pending };
  return {
    status: "ready" as const,
    changes,
    changeCount,
    decisions,
    partial: pending.length > 0,
    requiresApproval: needsApproval(plan, decisions),
  };
}
