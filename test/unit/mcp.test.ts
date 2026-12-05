import { expect, it, vi } from "vitest";
import { version } from "../../package.json";
import { needsApproval } from "../../src/agent/tools";
import type { PlanItem } from "../../src/core/types";
import { dispatch } from "../../src/mcp/protocol";

it("reports the extension version during initialization", async () => {
	const reply = await dispatch(
		{ jsonrpc: "2.0", id: 1, method: "initialize" },
		vi.fn(),
	);
	expect(reply).toMatchObject({
		result: { serverInfo: { name: "private-ai", version } },
	});
});

it("advertises only the three workspace-scoped sync tools", async () => {
	const invoke = vi.fn();
	const reply = await dispatch(
		{ jsonrpc: "2.0", id: 1, method: "tools/list" },
		invoke,
	);
	expect(reply).toMatchObject({
		result: {
			tools: ["planSync", "readConflict", "applySync"].map((name) => ({
				name,
			})),
		},
	});
	expect(invoke).not.toHaveBeenCalled();
});

it.each([
	{ planId: "a".repeat(64), decisions: [], approved: true },
	{
		planId: "a".repeat(64),
		decisions: [{ dest: "a.md", choice: "mine", target: "origin" }],
	},
])("rejects unsupported apply arguments", async (arguments_) => {
	const invoke = vi.fn();
	const reply = await dispatch(
		{
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: {
				name: "applySync",
				arguments: arguments_,
			},
		},
		invoke,
	);
	expect(reply).toHaveProperty("error");
	expect(invoke).not.toHaveBeenCalled();
});

it("requires individual approval for deletions and skips", () => {
	const item: PlanItem = {
		dest: "a.md",
		action: "CONFLICT",
		origin: "team",
		warnings: [],
		needsDecision: true,
	};
	const merged = { dest: item.dest, choice: "merged" as const };
	expect(needsApproval({ massDeletion: false, items: [item] }, [merged])).toBe(
		false,
	);
	expect(
		needsApproval({ massDeletion: false, items: [item] }, [
			{ ...merged, choice: "skip" },
		]),
	).toBe(true);
	expect(
		needsApproval(
			{ massDeletion: false, items: [{ ...item, action: "DELETE_IN_REPO" }] },
			[],
		),
	).toBe(true);
});
