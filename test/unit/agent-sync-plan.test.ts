import { describe, expect, it } from "vitest";
import {
	conflictDetails,
	prepareDecisions,
	syncPlanId,
} from "../../src/agent/sync-plan";
import type { ConflictData, SyncPlan } from "../../src/core/types";

const dest = "AGENTS.md";
const conflict: ConflictData = {
	dest,
	kind: "content",
	base: Buffer.from("before\nbase\nafter\n"),
	local: Buffer.from("before\nours\nafter\n"),
	remote: Buffer.from("before\ntheirs\nafter\n"),
	segments: [
		{ type: "text", text: "new heading\n" },
		{ type: "conflict", local: "ours\n", remote: "theirs\n", base: "base\n" },
		{ type: "text", text: "new ending\n" },
	],
};
const plan: SyncPlan = {
	items: [
		{
			dest,
			action: "CONFLICT",
			conflictKind: "content",
			needsDecision: true,
			warnings: [],
			origin: "main",
			base: "base-hash",
			local: "local-hash",
			remote: "remote-hash",
		},
	],
	massDeletion: false,
};

describe("agent sync plan", () => {
	it("binds a plan to the workspace configuration and file versions", () => {
		const id = syncPlanId("project/config", plan);
		expect(syncPlanId("project/config", structuredClone(plan))).toBe(id);
		expect(syncPlanId("another project/config", plan)).not.toBe(id);
		expect(
			syncPlanId("project/config", {
				...plan,
				items: [{ ...plan.items[0], remote: "new-tip" }],
			}),
		).not.toBe(id);
	});

	it("supplies the competing edits and surrounding context and preserves clean sections in the result", () => {
		expect(conflictDetails(conflict, 1, 0)).toMatchObject({
			status: "conflict",
			hunkCount: 1,
			local: "ours\n",
			base: "base\n",
			remote: "theirs\n",
			before: "new heading\n",
			after: "new ending\n",
		});
		const result = prepareDecisions(
			plan,
			[conflict],
			[{ dest, choice: "merged", resolutions: ["both\n"] }],
		);
		expect(result).toEqual([
			{
				dest,
				choice: "merged",
				mergedContent: Buffer.from("new heading\nboth\nnew ending\n"),
			},
		]);
	});

	it("rejects omitted, duplicate and extra decisions", () => {
		const decision = { dest, choice: "theirs" as const };
		expect(() => prepareDecisions(plan, [conflict], [])).toThrow(/decision/i);
		expect(() =>
			prepareDecisions(plan, [conflict], [decision, decision]),
		).toThrow(/duplicate/i);
		expect(() =>
			prepareDecisions(
				plan,
				[conflict],
				[{ ...decision, dest: "../AGENTS.md" }],
			),
		).toThrow();
	});

	it("rejects unresolved markers, invalid JSON and truncated hunk lists", () => {
		expect(() =>
			prepareDecisions(
				plan,
				[conflict],
				[{ dest, choice: "merged", resolutions: ["<<<<<<< local\n"] }],
			),
		).toThrow(/marker/i);
		expect(() =>
			prepareDecisions(
				plan,
				[conflict],
				[{ dest, choice: "merged", resolutions: [] }],
			),
		).toThrow(/hunk/i);
		const jsonDest = ".claude/settings.json";
		const json = { ...plan, items: [{ ...plan.items[0], dest: jsonDest }] };
		expect(() =>
			prepareDecisions(
				json,
				[{ ...conflict, dest: jsonDest }],
				[{ dest: jsonDest, choice: "merged", resolutions: ["not json"] }],
			),
		).toThrow(/JSON/);
	});

	it("withholds binary or sensitive contents and paginates large text hunks", () => {
		expect(
			conflictDetails({ ...conflict, local: Buffer.from([0, 1]) }, 1, 0),
		).toEqual({ status: "binary" });
		expect(
			conflictDetails(
				{ ...conflict, local: Buffer.from("password=abcdefghijklmnopq") },
				1,
				0,
			),
		).toEqual({ status: "sensitive" });
		const long = {
			...conflict,
			local: Buffer.from(`${"a".repeat(4_000)}b`),
			segments: undefined,
		};
		expect(conflictDetails(long, 1, 0)).toMatchObject({ nextOffset: 4_000 });
		expect(conflictDetails(long, 1, 4_000)).toMatchObject({ local: "b" });
	});
});
