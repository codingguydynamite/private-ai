import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runGit } from "../git/git";
import { atomicWrite, readIfExists } from "./fsx";
import { resolveInside, validateDestPath } from "./paths";

const begin = "# >>> PRIVATE AI CONFIG MANAGER >>>";
const end = "# <<< PRIVATE AI CONFIG MANAGER <<<";

function block(text: string) {
	const lines = [...text.matchAll(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g)];
	const starts = lines.filter((l) => l[0].replace(/[\r\n]+$/, "") === begin);
	const ends = lines.filter((l) => l[0].replace(/[\r\n]+$/, "") === end);
	if (!starts.length && !ends.length) return undefined;
	if (
		starts.length !== 1 ||
		ends.length !== 1 ||
		starts[0].index >= ends[0].index
	)
		throw new Error("Invalid ignore block markers");
	return { start: starts[0].index, end: ends[0].index + ends[0][0].length };
}

export function removeBlock(text: string): string {
	const span = block(text);
	return span ? text.slice(0, span.start) + text.slice(span.end) : text;
}

export function updateBlock(text: string, entries: readonly string[]): string {
	if (!entries.length) return removeBlock(text);
	if (entries.some((e) => !e.startsWith("/") || /[\r\n\0]/.test(e)))
		throw new Error("Invalid ignore entry");
	const eol = text.match(/\r\n|\n|\r/)?.[0] ?? "\n";
	const content = [begin, ...new Set(entries), end, ""].join(eol);
	const span = block(text);
	if (span) return text.slice(0, span.start) + content + text.slice(span.end);
	return text + (text && !/[\r\n]$/.test(text) ? eol : "") + content;
}

export function computeEntries(
	managedDests: readonly string[],
	dirPatterns: readonly string[],
	trackedFiles: ReadonlySet<string>,
	prefix: string,
): string[] {
	const base = prefix ? `${validateDestPath(prefix.replace(/\/$/, ""))}/` : "";
	const entries = new Set<string>();
	const dirs = dirPatterns
		.filter(
			(p) => p.endsWith("/") && ![...trackedFiles].some((d) => d.startsWith(p)),
		)
		.map((p) => `${validateDestPath(p.slice(0, -1))}/`);
	function add(dest: string) {
		if (/[\r\n]/.test(dest))
			throw new Error("Destination cannot be represented in Git ignore rules");
		entries.add(`/${(base + dest).replace(/[[\]*?\\]/g, "\\$&")}`);
	}
	for (const dir of dirs) add(dir);
	for (const dest of managedDests) {
		validateDestPath(dest);
		if (!trackedFiles.has(dest) && !dirs.some((dir) => dest.startsWith(dir)))
			add(dest);
	}
	return [...entries].sort();
}

export async function workspacePrefix(
	root: string,
): Promise<string | undefined> {
	const result = await runGit(["rev-parse", "--show-prefix"], { cwd: root });
	if (result.code) return undefined;
	return result.stdout.replace(/\r?\n$/, "");
}

export async function listTracked(root: string): Promise<Set<string>> {
	if ((await workspacePrefix(root)) === undefined) return new Set();
	const result = await runGit(["ls-files", "-z", "--", "."], { cwd: root });
	if (result.code) throw new Error("Cannot enumerate client-owned files");
	return new Set(
		result.stdout.split("\0").filter(Boolean).map(validateDestPath),
	);
}

export async function applyIgnore(
	root: string,
	target: "none" | "exclude" | "gitignore",
	entries: readonly string[],
	backupDir?: string,
	confirmUpdate?: () => Promise<boolean>,
) {
	if (target === "none") return "unchanged";
	const prefix = await workspacePrefix(root);
	if (prefix === undefined) return "not-git";
	let path: string;
	if (target === "exclude") {
		const result = await runGit(
			["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"],
			{ cwd: root },
		);
		if (result.code) throw new Error("Cannot locate Git exclude file");
		path = resolve(root, result.stdout.replace(/\r?\n$/, ""));
	} else {
		if (prefix) {
			const anchor = `/${prefix.replace(/[[\]*?\\]/g, "\\$&")}`;
			entries = entries.map((entry) => {
				if (!entry.startsWith(anchor))
					throw new Error("Ignore entry outside the opened workspace");
				return `/${entry.slice(anchor.length)}`;
			});
		}
		path = await resolveInside(root, ".gitignore");
	}
	const stat = await fs.lstat(path).catch((error) => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	});
	if (stat && !stat.isFile())
		throw new Error("Ignore target must be a regular file");
	const previous = await readIfExists(path);
	const text = Buffer.from(previous ?? []).toString("utf8");
	if (previous && !Buffer.from(text).equals(previous))
		throw new Error("Ignore file is not UTF-8");
	const next = updateBlock(text, entries);
	if (next === text) return "unchanged";
	if (confirmUpdate) {
		if (!(await confirmUpdate())) return "unchanged";
		const current = await readIfExists(path);
		if (
			current === undefined
				? previous !== undefined
				: !previous || !Buffer.from(current).equals(previous)
		)
			throw new Error("Ignore file changed during confirmation");
	}
	if (previous) {
		const dir =
			backupDir ?? (await fs.mkdtemp(join(tmpdir(), "pai-ignore-backup-")));
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(join(dir, `${randomUUID()}.bak`), previous, {
			flag: "wx",
			mode: 0o600,
		});
	}
	await fs.mkdir(dirname(path), { recursive: true });
	await atomicWrite(path, next);
	return "updated";
}
