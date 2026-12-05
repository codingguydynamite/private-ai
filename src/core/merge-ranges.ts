import { runGit } from "../git/git";

interface Edit {
	start: number;
	end: number;
	replacement: string;
}

const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

async function readEdits(
	cwd: string,
	side: "local" | "remote",
	base: string[],
	text: string,
) {
	const result = await runGit(
		[
			"diff",
			"--no-index",
			"--no-ext-diff",
			"--no-textconv",
			"--no-color",
			"--text",
			"--unified=0",
			"--inter-hunk-context=0",
			"--",
			"base",
			side,
		],
		{ cwd },
	);
	if (result.code !== 0 && result.code !== 1) return;

	const changed = lines(text);
	const edits: Edit[] = [];
	const rebuilt: string[] = [];
	let position = 0;
	for (const [, oldLine, oldCount, newLine, newCount] of result.stdout.matchAll(
		hunk,
	)) {
		const removed = Number(oldCount ?? 1);
		const added = Number(newCount ?? 1);
		// Git uses the preceding line number for a zero-length range.
		const start = Number(oldLine) - Number(removed !== 0);
		const from = Number(newLine) - Number(added !== 0);
		const end = start + removed;
		if (
			start < position ||
			end > base.length ||
			from < 0 ||
			from + added > changed.length
		)
			return;
		const replacement = changed.slice(from, from + added).join("");
		rebuilt.push(base.slice(position, start).join(""), replacement);
		position = end;
		edits.push({ start, end, replacement });
	}
	rebuilt.push(base.slice(position).join(""));
	if (rebuilt.join("") === text) return edits;
}

export async function mergeDisjointRanges(
	cwd: string,
	baseText: string,
	localText: string,
	remoteText: string,
) {
	const base = lines(baseText);
	const [local, remote] = await Promise.all([
		readEdits(cwd, "local", base, localText),
		readEdits(cwd, "remote", base, remoteText),
	]);
	if (!local || !remote) return;

	const edits = [...local, ...remote].sort(
		(a, b) => a.start - b.start || a.end - b.end,
	);
	const merged: string[] = [];
	let position = 0;
	let previous: Edit | undefined;
	for (const edit of edits) {
		const sameRange =
			previous?.start === edit.start && previous.end === edit.end;
		if (sameRange && previous?.replacement === edit.replacement) continue;
		// Touching ranges are independent. Distinct insertions at the same position conflict.
		if (sameRange || edit.start < position) return;
		merged.push(base.slice(position, edit.start).join(""), edit.replacement);
		position = edit.end;
		previous = edit;
	}
	merged.push(base.slice(position).join(""));
	return merged.join("");
}
