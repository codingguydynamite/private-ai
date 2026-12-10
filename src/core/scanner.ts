import * as fs from "node:fs/promises";
import { join } from "node:path";
import { contentHash, isBinary } from "./hash";
import { hasWindowsDeviceName, resolveInside, validateDestPath } from "./paths";
import type { DestPath, Sha256 } from "./types";

export function matchesPattern(
	dest: string,
	patterns: readonly string[],
): boolean {
	return patterns.some((p) =>
		p.endsWith("/") ? dest.startsWith(p) : dest === p,
	);
}

export function isExcludedName(name: string): boolean {
	return /^(?:\.env(?:\..*)?|.*\.(?:pem|key)|id_rsa.*|.*\.local\.(?:json|md)|\.credentials\.json|auth\.json|scheduled_tasks\.lock|\.DS_Store)$/i.test(
		name,
	);
}

interface ScanOptions {
	patterns: readonly string[];
	excludes: readonly string[];
	extraDests: readonly DestPath[];
	isTracked: (dest: DestPath) => boolean | Promise<boolean>;
}

export type WorkspaceSkipReason =
	| "excluded"
	| "reserved-name"
	| "symlink"
	| "depth-limit"
	| "file-limit"
	| "client-owned"
	| "too-large";

export async function scanWorkspace(root: string, options: ScanOptions) {
	const files = new Map<DestPath, { hash: Sha256; binary: boolean }>();
	const skipped: { dest: DestPath; reason: WorkspaceSkipReason }[] = [];
	const skip = (dest: string, reason: WorkspaceSkipReason) => {
		skipped.push({ dest, reason });
	};
	const targets = [...options.patterns, ...options.extraDests];
	for (const target of targets) validateDestPath(target.replace(/\/$/, ""));
	const extras = new Set(options.extraDests);
	let count = 0;
	let limited = false;

	async function walk(
		parent: string,
		absolute: string,
		depth: number,
	): Promise<void> {
		for (const entry of await fs.readdir(absolute, { withFileTypes: true })) {
			if (limited) return;
			const dest = parent + entry.name;
			const selected =
				extras.has(dest) || matchesPattern(dest, options.patterns);
			if (!selected && !targets.some((t) => t.startsWith(`${dest}/`))) continue;
			if ([".git", "node_modules"].includes(entry.name.toLowerCase())) {
				skip(dest, "excluded");
				continue;
			}
			if (hasWindowsDeviceName(dest)) {
				skip(dest, "reserved-name");
				continue;
			}
			validateDestPath(dest);
			if (
				matchesPattern(dest, options.excludes) ||
				options.excludes.includes(`${dest}/`) ||
				isExcludedName(entry.name)
			) {
				skip(dest, "excluded");
				continue;
			}
			// Parent was verified before traversal. Inspect the leaf without following it.
			const stat = await fs.lstat(join(absolute, entry.name));
			if (stat.isSymbolicLink()) {
				skip(dest, "symlink");
				continue;
			}
			if (depth > 12) {
				skip(dest, "depth-limit");
				continue;
			}
			const target = await resolveInside(root, dest);
			if (stat.isDirectory()) {
				await walk(`${dest}/`, target, depth + 1);
			} else if (stat.isFile() && selected) {
				if (++count > 2000) {
					skip(dest, "file-limit");
					limited = true;
					return;
				}
				if (await options.isTracked(dest)) {
					skip(dest, "client-owned");
					continue;
				}
				if (stat.size > 1024 * 1024) {
					skip(dest, "too-large");
					continue;
				}
				const bytes = await fs.readFile(target);
				files.set(dest, { hash: contentHash(bytes), binary: isBinary(bytes) });
			}
		}
	}
	await walk("", root, 1);
	return { files, skipped };
}
