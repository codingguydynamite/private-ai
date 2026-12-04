import type { Choice, PlanItem, SyncPlan } from "../core/types";
import { colleagueChanges } from "./conflict-labels";

export function choiceLabel(item: PlanItem, choice: Choice): string {
  switch (choice) {
    case "skip":
      return "Skip this file";
    case "merged":
      return item.action === "MERGED" ? "Use clean merge" : "Resolve manually";
    case "mine":
      if (item.conflictKind === "delete-modify") return "Keep your deletion and sync it";
      if (item.conflictKind === "modify-delete") return "Keep your changes and re-add the file";
      if (item.action === "DELETE_IN_REPO") return "Publish deletion to repository";
      if (item.action === "DELETE_IN_WORKSPACE") return "Keep workspace file and re-add it to repository";
      if (item.action.endsWith("_REPO")) return "Publish workspace version";
      return "Keep your changes";
    case "theirs":
      if (item.conflictKind === "modify-delete") return "Accept the colleague's deletion";
      if (item.conflictKind === "delete-modify") return "Restore the file with colleague's changes";
      if (item.action === "DELETE_IN_WORKSPACE") return "Delete workspace file";
      if (item.action === "DELETE_IN_REPO") return "Restore workspace file from repository";
      return "Use " + colleagueChanges.toLowerCase();
  }
}

export interface ReviewRow {
  label: string;
  description?: string;
  item?: PlanItem;
}

export function rows(plan: SyncPlan): ReviewRow[] {
  const files = plan.items.map((item) => ({
    label: item.action + "  " + item.dest,
    description: item.warnings.join(", "),
    item,
  }));
  return plan.massDeletion
    ? [{ label: "Missing workspace files will be restored to prevent mass deletion." }, ...files]
    : files;
}
