import type { Choice, PlanItem } from "./types";

export function allowedChoices(item: PlanItem): Choice[] {
	if (!item.needsDecision) return [];
	if (item.action === "MERGED") return ["merged", "mine", "skip"];
	if (
		item.action === "CONFLICT" &&
		(item.conflictKind === "content" || item.conflictKind === "add-add")
	) {
		return ["mine", "theirs", "merged", "skip"];
	}
	if (item.action === "CONFLICT" || item.action.startsWith("DELETE_"))
		return ["mine", "theirs", "skip"];
	return ["mine", "skip"];
}
