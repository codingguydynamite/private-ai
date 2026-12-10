import { expect, it } from "vitest";
import { buildPlan } from "../../src/core/planner";
import type { Baseline } from "../../src/core/types";

const baseline: Baseline = {
	version: 1,
	workspaceId: "p",
	projectId: "own",
	baseCommit: null,
	files: {},
};
const side = (hash: string) => ({ hash, binary: false, origin: "own" });
const rows = [
	["", "", "x", "ADD_TO_WORKSPACE"],
	["", "x", "", "ADD_TO_REPO"],
	["", "x", "x", "ADOPT"],
	["", "x", "y", "CONFLICT", "add-add"],
	["x", "x", "x", "NONE"],
	["x", "y", "x", "UPDATE_REPO"],
	["x", "x", "y", "UPDATE_WORKSPACE"],
	["x", "y", "y", "ADOPT"],
	["x", "y", "z", "MERGE"],
	["x", "", "x", "DELETE_IN_REPO"],
	["x", "x", "", "DELETE_IN_WORKSPACE"],
	["x", "", "y", "CONFLICT", "delete-modify"],
	["x", "y", "", "CONFLICT", "modify-delete"],
	["x", "", "", "FORGET"],
];
rows.forEach(([b, l, r, action, kind], index) => {
	it(`table row ${index + 1}`, () => {
		const input = {
			baseline: {
				...baseline,
				files: b ? { file: side(b) } : ({} as Baseline["files"]),
			},
			local: new Map(l ? [["file", side(l)]] : []),
			remote: new Map(r ? [["file", side(r)]] : []),
			linkedProject: "own",
		};
		const [item] = buildPlan(input).items;
		expect(item.action).toBe(action);
		expect(item.conflictKind).toBe(kind);
		expect(item.needsDecision).toBe([4, 10, 11, 12, 13].includes(index + 1));
	});
});
it.each([2, 3])("mass deletion with %i of five missing", (missing) => {
	const paths = ["e", "c", "b", "d", "a"];
	const files = Object.fromEntries(paths.map((p) => [p, side("x")]));
	const plan = buildPlan({
		baseline: { ...baseline, files },
		linkedProject: "own",
		remote: new Map(Object.entries(files)),
		local: new Map(paths.slice(missing).map((p) => [p, side("x")])),
	});
	expect(plan.items.map((i) => i.dest)).toEqual([...paths].sort());
	expect(plan.massDeletion).toBe(missing === 3);
	expect(plan.items.find((i) => i.dest === "e")?.action).toBe(
		missing === 3 ? "ADD_TO_WORKSPACE" : "DELETE_IN_REPO",
	);
});
it.each(["base", "local", "remote"])("binary %s in row nine", (which) => {
	const plan = buildPlan({
		baseline: { ...baseline, files: { a: side("x") } },
		baseBinary: new Set(which === "base" ? ["a"] : []),
		local: new Map([["a", { ...side("y"), binary: which === "local" }]]),
		remote: new Map([["a", { ...side("z"), binary: which === "remote" }]]),
		linkedProject: "own",
	});
	expect(plan.items[0]).toMatchObject({
		action: "CONFLICT",
		conflictKind: "binary",
		needsDecision: true,
	});
});
