import { assert, expect, it } from "vitest";
import type { ConflictData } from "../../src/core/types";
import {
	conflictBlockEdit,
	conflictBlocks,
	renderConflictDraft,
} from "../../src/ui/conflict-blocks";

const conflict: ConflictData = {
	dest: "AGENTS.md",
	kind: "content",
	segments: [
		{ type: "text", text: "unchanged\n\n" },
		{
			type: "conflict",
			local: "workspace one\n",
			base: "base one\n",
			remote: "project one\n",
		},
		{ type: "text", text: "context\n" },
		{
			type: "conflict",
			local: "",
			base: "base two\n",
			remote: "project two\n",
		},
		{ type: "text", text: "tail without newline" },
	],
};

it("finds the highlighted blocks and preserves surrounding text and line endings", () => {
	const rendered = renderConflictDraft(conflict);
	assert.isDefined(rendered);
	const draft = rendered.replaceAll("\n", "\r\n");
	const blocks = conflictBlocks(draft);
	expect(blocks).toHaveLength(2);
	const firstEdit = conflictBlockEdit(blocks[0], "remote");
	const first =
		draft.slice(0, firstEdit.start) +
		firstEdit.text +
		draft.slice(firstEdit.end);
	const secondEdit = conflictBlockEdit(conflictBlocks(first)[0], "local");
	const second =
		first.slice(0, secondEdit.start) +
		secondEdit.text +
		first.slice(secondEdit.end);
	expect(second).toBe(
		"unchanged\r\n\r\nproject one\r\ncontext\r\ntail without newline",
	);
	expect(conflictBlocks(second)).toEqual([]);
});

it("uses a full draft for text without hunks and skips binary and delete conflicts", () => {
	const full = {
		...conflict,
		segments: undefined,
		local: Buffer.from("mine"),
		remote: Buffer.from("theirs"),
	};
	const draft = renderConflictDraft(full);
	assert.isDefined(draft);
	const block = conflictBlocks(draft)[0];
	expect(block).toMatchObject({ line: 0, local: "mine\n", remote: "theirs\n" });
	expect(
		renderConflictDraft({ ...full, kind: "delete-modify" }),
	).toBeUndefined();
	expect(
		renderConflictDraft({ ...full, local: Buffer.from([0]) }),
	).toBeUndefined();
});
