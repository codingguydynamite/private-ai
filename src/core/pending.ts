import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { readIfExists } from "./fsx";
import { isValidJson } from "./merge";
import { resolveInside, validateDestPath } from "./paths";

export class PendingResolutionError extends Error {}

/** Create the draft once so reopening it preserves the user's saved edits. */
export async function writePending(
	dir: string,
	dest: string,
	markerText: string,
): Promise<string> {
	validateDestPath(dest);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const file = await resolveInside(dir, dest);
	await mkdir(dirname(file), { recursive: true, mode: 0o700 });
	try {
		await writeFile(file, markerText, { flag: "wx", mode: 0o600 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		return resolveInside(dir, dest);
	}
	return file;
}

export async function readResolved(
	dir: string,
	dest: string,
): Promise<Uint8Array> {
	const bytes = await readIfExists(await resolveInside(dir, dest));
	if (!bytes)
		throw new PendingResolutionError(
			"The pending file is missing. Save it before using it.",
		);
	validateResolution(dest, bytes);
	return bytes;
}

export function validateResolution(dest: string, bytes: Uint8Array): void {
	const text = Buffer.from(bytes).toString("utf8");
	if (
		/^(?:<{7} |>{7} |<{15} |\|{15} Last synced version|={15} (?:Private profile|Colleague's changes)|>{15} End conflict)/m.test(
			text,
		)
	) {
		throw new PendingResolutionError(
			"The pending file still contains conflict markers.",
		);
	}
	if (dest.toLowerCase().endsWith(".json") && !isValidJson(text)) {
		throw new PendingResolutionError("The pending file contains invalid JSON.");
	}
}

/** Remove an isolated pending run directory. */
export async function clearPending(dir: string): Promise<void> {
	await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
