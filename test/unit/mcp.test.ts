import { expect, it, vi } from "vitest";
import { version } from "../../package.json";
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

it("advertises the workspace-scoped sync and discovery tools", async () => {
	const invoke = vi.fn();
	const reply = await dispatch(
		{ jsonrpc: "2.0", id: 1, method: "tools/list" },
		invoke,
	);
	expect(reply).toMatchObject({
		result: {
			tools: ["planSync", "readConflict", "applySync", "listOutsideSync"].map(
				(name) => ({
					name,
				}),
			),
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
