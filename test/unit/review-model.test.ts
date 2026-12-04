import { allowedChoices } from "../../src/core/review-choices";
import { expect, it } from "vitest";
import type { Action, Choice, ConflictKind, PlanItem } from "../../src/core/types";
import { rows } from "../../src/ui/review-model";

function item(action: Action, conflictKind?: ConflictKind): PlanItem {
  return {
    action,
    conflictKind,
    dest: "AGENTS.md",
    origin: "main",
    needsDecision: true,
    warnings: [],
  };
}

it("shows warnings and a separate explanation when restoring missing workspace files", () => {
  const file = { ...item("ADD_TO_WORKSPACE"), warnings: ["warning"] };
  const [notice, row] = rows({ items: [file], massDeletion: true });
  expect(notice.label).toMatch(/restor.*mass deletion/i);
  expect(notice.item).toBeUndefined();
  expect(row.description).toBe("warning");
});

const conflictChoices: Record<ConflictKind, Choice[]> = {
  content: ["mine", "theirs", "merged", "skip"],
  "add-add": ["mine", "theirs", "merged", "skip"],
  binary: ["mine", "theirs", "skip"],
  "delete-modify": ["mine", "theirs", "skip"],
  "modify-delete": ["mine", "theirs", "skip"],
};

it.each(Object.entries(conflictChoices) as [ConflictKind, Choice[]][])(
  "offers the choices for %s conflicts",
  (kind, choices) => expect(allowedChoices(item("CONFLICT", kind))).toEqual(choices),
);

it("offers publication, merge, and deletion choices when a decision is required", () => {
  for (const action of ["ADD_TO_REPO", "UPDATE_REPO"] as const) {
    expect(allowedChoices(item(action))).toEqual(["mine", "skip"]);
  }
  for (const action of ["DELETE_IN_REPO", "DELETE_IN_WORKSPACE"] as const) {
    expect(allowedChoices(item(action))).toEqual(["mine", "theirs", "skip"]);
  }
  expect(allowedChoices(item("MERGED"))).toEqual(["merged", "mine", "skip"]);
  expect(allowedChoices({ ...item("UPDATE_REPO"), needsDecision: false })).toEqual([]);
});
