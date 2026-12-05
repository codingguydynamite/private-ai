import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "../git/git";
import { mergeDisjointRanges } from "./merge-ranges";
import type { Segment } from "./types";

export function parseSegments(text: string, markerSize: number): Segment[] {
	const markers = [
		`${"<".repeat(markerSize)} local`,
		`${"|".repeat(markerSize)} base`,
		"=".repeat(markerSize),
		`${">".repeat(markerSize)} remote`,
	];
	const result: Segment[] = [];
	let stage = 0;
	let parts = ["", "", "", ""];
	for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
		const marker = markers.indexOf(line.replace(/\n$/, ""));
		if (marker < 0) {
			parts[stage] += line;
			continue;
		}
		if (marker !== stage) throw new Error("Ambiguous conflict markers");
		if (stage === 0 && parts[0]) result.push({ type: "text", text: parts[0] });
		if (++stage === 4) {
			result.push({
				type: "conflict",
				local: parts[1],
				base: parts[2],
				remote: parts[3],
			});
			stage = 0;
			parts = ["", "", "", ""];
		}
	}
	if (stage) throw new Error("Incomplete conflict markers");
	if (parts[0]) result.push({ type: "text", text: parts[0] });
	return result;
}

export function assemble(segments: Segment[], resolutions: string[]): string {
	if (
		resolutions.length !== segments.filter((s) => s.type === "conflict").length
	)
		throw new Error("Missing or extra hunk resolution");
	let index = 0;
	return segments
		.map((s) => (s.type === "text" ? s.text : resolutions[index++]))
		.join("");
}

export function isValidJson(text: string): boolean {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
}

export async function mergeText(local: string, base: string, remote: string) {
	const contents = {
		local: local.replace(/\r\n?/g, "\n"),
		base: base.replace(/\r\n?/g, "\n"),
		remote: remote.replace(/\r\n?/g, "\n"),
	};
	const dir = await fs.mkdtemp(join(tmpdir(), "pai-merge-"));
	try {
		for (const [name, text] of Object.entries(contents)) {
			await fs.writeFile(join(dir, name), text, { mode: 0o600 });
		}
		const run = async (size: number) => {
			const result = await runGit(
				[
					"merge-file",
					"-p",
					"--diff3",
					`--marker-size=${size}`,
					"-L",
					"local",
					"-L",
					"base",
					"-L",
					"remote",
					"local",
					"base",
					"remote",
				],
				{ cwd: dir },
			);
			if (result.code < 0 || result.code > 127)
				throw new Error("Git merge-file failed");
			return result;
		};
		const merged = await run(15);
		if (!merged.code) return { clean: true as const, text: merged.stdout };
		if (contents.base) {
			const text = await mergeDisjointRanges(
				dir,
				contents.base,
				contents.local,
				contents.remote,
			);
			if (text !== undefined) return { clean: true as const, text };
		}
		const segments = parseSegments(merged.stdout, 15);
		const markerText = (await run(7)).stdout;
		return { clean: false as const, segments, markerText };
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}
