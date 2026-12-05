import { expect, it } from "vitest";
import { assemble, parseSegments } from "../../src/core/merge";

it("keeps clean text between ordered Git conflicts, including an empty base", () => {
	const sections = [
		"<<<<<<<<<<<<<<< local",
		"first local",
		"||||||||||||||| base",
		"first base",
		"===============",
		"first remote",
		">>>>>>>>>>>>>>> remote",
		"",
		"=======",
		"unchanged Markdown",
		"",
		"<<<<<<<<<<<<<<< local",
		"second local",
		"||||||||||||||| base",
		"===============",
		"second remote",
		">>>>>>>>>>>>>>> remote",
		"",
	];
	const segments = parseSegments(sections.join("\n"), 15);
	expect(segments).toEqual([
		{
			type: "conflict",
			local: "first local\n",
			base: "first base\n",
			remote: "first remote\n",
		},
		{ type: "text", text: "\n=======\nunchanged Markdown\n\n" },
		{
			type: "conflict",
			local: "second local\n",
			base: "",
			remote: "second remote\n",
		},
	]);
	expect(assemble(segments, ["first remote\n", "second local\n"])).toBe(
		"first remote\n\n=======\nunchanged Markdown\n\nsecond local\n",
	);
});
