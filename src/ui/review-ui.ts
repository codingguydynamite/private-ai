import { allowedChoices } from "../core/review-choices";
import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import { readIfExists } from "../core/fsx";
import { contentHash, isBinary } from "../core/hash";
import { resolveInside } from "../core/paths";
import { clearPending } from "../core/pending";
import type { Choice, ConflictData, Decision, PlanItem, Project, SyncPlan, SyncUi } from "../core/types";
import { conflictMarkerText, editConflict } from "./conflict-ui";
import { choiceLabel, rows, type ReviewRow } from "./review-model";
import type { Services } from "./services";
import { showDiff } from "./virtual-docs";
import { renderConflictDraft } from "./conflict-blocks";
import { hasConflictEditor, openConflictEditor } from "./conflict-editor";
import { colleagueChanges, yourChanges } from "./conflict-labels";

type DraftDirectory = () => Promise<string>;
type ReviewMode = "sync" | "pull";

function printable(bytes?: Uint8Array): string {
  if (!bytes) return "";
  return isBinary(bytes) ? "[Binary file]" : Buffer.from(bytes).toString("utf8");
}

async function pickPlanRow(
  items: ReviewRow[],
  statusOnly: boolean,
  confirmation?: ReviewRow,
  activeDest?: string,
): Promise<PlanItem | "apply" | undefined> {
  const pick = vscode.window.createQuickPick<ReviewRow>();
  const apply = { iconPath: new vscode.ThemeIcon("check"), tooltip: "Apply" };
  const cancel = { iconPath: new vscode.ThemeIcon("close"), tooltip: statusOnly ? "Close" : "Cancel" };
  pick.title = statusOnly ? "Private AI status" : "Review sync changes";
  pick.placeholder = statusOnly ? "Select a file to preview its changes"
    : confirmation ? "Review the selected resolutions, then apply the changes"
    : "Select a file to compare versions or resolve a conflict";
  pick.ignoreFocusOut = !statusOnly;
  pick.items = confirmation ? [confirmation, ...items] : items;
  const active = confirmation ?? items.find((row) => row.item?.dest === activeDest && row.item);
  if (active) pick.activeItems = [active];
  pick.buttons = statusOnly ? [cancel] : [apply, cancel];

  try {
    return await new Promise((resolve) => {
      pick.onDidHide(() => resolve(undefined));
      pick.onDidTriggerButton((button) => resolve(button === apply ? "apply" : undefined));
      pick.onDidAccept(() => {
        const selected = pick.selectedItems[0];
        if (!selected) return;
        if (selected === confirmation) resolve("apply");
        else if (selected.item) resolve(selected.item);
      });
      pick.show();
    });
  } finally {
    pick.dispose();
  }
}

export class ReviewUi implements SyncUi {
  constructor(
    private readonly services: Services,
    private readonly root: string,
    private readonly project: Project,
    private initialDest?: string,
    private readonly mode: ReviewMode = "sync",
    private readonly resolveInSync: (dest: string) => PromiseLike<unknown> =
      (dest) => vscode.commands.executeCommand("privateAiConfig.reviewConflict", project.workspaceUri, dest),
  ) {}

  private async diff(item: PlanItem, conflict?: ConflictData, readOnlyPreview = false): Promise<boolean> {
    const repoPath = "profiles/" + this.project.profileId + "/files/" + item.dest;
    const local = conflict
      ? conflict.local
      : item.local ? await readIfExists(await resolveInside(this.root, item.dest)) : undefined;
    const remote = conflict
      ? conflict.remote
      : item.remote ? await readIfExists(await resolveInside(this.services.repo.repoDir, repoPath)) : undefined;
    if ((local && contentHash(local)) !== item.local || (remote && contentHash(remote)) !== item.remote) {
      void vscode.window.showWarningMessage("A reviewed file changed. Run the command again to see the current plan.");
      return false;
    }
    const title = `${readOnlyPreview ? "Read-only preview · " : ""}${yourChanges} ↔ ${colleagueChanges} · ${item.dest}`;
    await showDiff(item.dest, printable(local), printable(remote), title, [yourChanges, colleagueChanges]);
    return true;
  }

  private async choose(
    item: PlanItem,
    conflict: ConflictData | undefined,
    getPendingDir: DraftDirectory,
    fileOnly = false,
    compare = false,
  ): Promise<Decision | undefined> {
    const options: { label: string; choice: Choice | "compare" }[] = allowedChoices(item)
      .filter((choice) => !fileOnly || choice !== "merged")
      .map((choice) => ({ label: choiceLabel(item, choice), choice }));
    if (compare) options.push({ label: "Compare full versions", choice: "compare" });

    while (true) {
      const pick = await vscode.window.showQuickPick(options, {
        title: item.dest,
        placeHolder: item.warnings.join(", ") || item.action,
      });
      if (!pick) return;
      if (pick.choice === "compare") {
        if (!await this.diff(item, conflict)) return;
        if (await vscode.window.showInformationMessage("Compare the versions, then choose a file-level action.", "Choose action") !== "Choose action") return;
        continue;
      }
      const decision: Decision = { dest: item.dest, choice: pick.choice };
      if (pick.choice === "merged" && item.action === "CONFLICT") {
        const markers = conflict && conflictMarkerText(conflict);
        if (markers === undefined) {
          void vscode.window.showInformationMessage("Choose a version or skip this conflict to continue.");
          return;
        }
        const resolved = await editConflict(await getPendingDir(), item.dest, markers);
        if (resolved === undefined) return;
        decision.mergedContent = resolved;
      }
      return decision;
    }
  }

  private async resolveConflict(
    item: PlanItem,
    conflict: ConflictData,
    getPendingDir: DraftDirectory,
  ): Promise<Decision | undefined> {
    const text = renderConflictDraft(conflict);
    if (text === undefined) return this.choose(item, conflict, getPendingDir, true, true);
    return openConflictEditor({
      dest: item.dest, text, draftDir: await getPendingDir(), workspaceText: printable(conflict.local),
      choose: () => this.choose(item, conflict, getPendingDir, true),
    });
  }

  async review(plan: SyncPlan, conflicts: ConflictData[], statusOnly = false): Promise<Decision[] | undefined> {
    const items = plan.items.filter((item) => !statusOnly && this.mode === "sync"
      ? item.needsDecision : item.action !== "NONE");
    if (!items.length) {
      if (statusOnly) void vscode.window.showInformationMessage("No pending changes in the local preview.");
      return [];
    }
    const pendingPath = "pending/" + this.project.id + "/" + randomUUID();
    let usedDraft = false;
    const getPendingDir: DraftDirectory = async () => {
      const dir = await resolveInside(this.services.storage, pendingPath);
      usedDraft = true;
      return dir;
    };
    try {
      return await this.reviewPlan({ ...plan, items }, conflicts, statusOnly, getPendingDir);
    } finally {
      if (usedDraft) await clearPending(await resolveInside(this.services.storage, pendingPath));
    }
  }

  private async reviewPlan(
    plan: SyncPlan,
    conflicts: ConflictData[],
    statusOnly: boolean,
    getPendingDir: DraftDirectory,
  ): Promise<Decision[] | undefined> {
    const decisions = new Map<string, Decision>();
    const conflictsByPath = new Map(conflicts.map((conflict) => [conflict.dest, conflict]));
    const reviewRows = rows(plan);
    let initial = plan.items.find((item) => item.dest === this.initialDest && item.action === "CONFLICT");
    let activeDest: string | undefined;
    this.initialDest = undefined;
    const useEditor = hasConflictEditor();
    while (true) {
      const ready = plan.items.every((item) => !item.needsDecision || decisions.has(item.dest));
      if (!statusOnly && this.mode === "sync" && ready) break;

      const items = reviewRows.map((row) => {
        const decision = row.item && decisions.get(row.item.dest);
        if (!row.item || !decision) return row;
        const selected = decision.choice === "merged" && row.item.action === "CONFLICT"
          ? "Use edited resolution" : choiceLabel(row.item, decision.choice);
        const description = [row.description, selected].filter(Boolean).join(" · ");
        const label = useEditor && row.item.action === "CONFLICT"
          ? `${decision.choice === "skip" ? "Skipped" : "Resolution ready"}  ${row.item.dest}` : row.label;
        return { ...row, label, description };
      });
      const confirmation = !statusOnly && this.mode === "pull" && useEditor && conflicts.length && ready
        ? { label: "Apply to workspace", description: "Keep the resolution local until you run Sync" }
        : undefined;
      const pick = initial ?? await pickPlanRow(items, statusOnly, confirmation, activeDest);
      initial = undefined;
      if (!pick) return;
      if (pick === "apply") {
        let reviewedConflict = false;
        for (const item of plan.items) {
          if (!item.needsDecision || decisions.has(item.dest)) continue;
          const conflict = conflictsByPath.get(item.dest);
          activeDest = item.dest;
          const decision = conflict && useEditor
            ? await this.resolveConflict(item, conflict, getPendingDir)
            : await this.choose(item, conflict, getPendingDir);
          if (!decision) break;
          if (conflict && useEditor) reviewedConflict = true;
          decisions.set(item.dest, decision);
        }
        if (!reviewedConflict && plan.items.every((item) => !item.needsDecision || decisions.has(item.dest))) break;
        continue;
      }
      activeDest = pick.dest;
      const conflict = conflictsByPath.get(pick.dest);
      if (statusOnly && conflict) {
        if (!await this.diff(pick, conflict, true)) return;
        const action = await vscode.window.showInformationMessage(
          "This conflict preview is read-only. Resolve in Sync opens an editable draft.",
          "Resolve in Sync", "Back to Status",
        );
        if (action === "Back to Status") continue;
        if (action === "Resolve in Sync") {
          await this.resolveInSync(pick.dest);
        }
        return;
      }
      if (conflict && useEditor) {
        const decision = await this.resolveConflict(pick, conflict, getPendingDir);
        if (decision) decisions.set(decision.dest, decision);
        continue;
      }
      if (!await this.diff(pick, conflict)) return;
      if (!statusOnly && pick.needsDecision) {
        const decision = await this.choose(pick, conflict, getPendingDir);
        if (decision) decisions.set(decision.dest, decision);
      }
    }
    return [...decisions.values()];
  }
}
