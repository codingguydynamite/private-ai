import { randomUUID } from "node:crypto";
import { mkdir, rename, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { atomicWrite, readIfExists } from "../core/fsx";
import { acquireLock } from "../core/lock";
import { resolveInside } from "../core/paths";

// A quick VSIX reinstall can cancel VS Code's pending uninstall hook.
// Only treat a replaced installation of the same version as a reinstall.
export async function prepareInstallation(
	installation: string,
	storage: string,
	version: string,
) {
	const directory = await stat(installation, { bigint: true });
	const identity = `${version}\n${directory.ino}:${directory.birthtimeNs}`;
	await mkdir(storage, { recursive: true });
	// Another window may be activating against the same profile.
	let lock = await acquireLock(storage);
	for (let attempt = 0; !lock && attempt < 40; attempt++) {
		await delay(50);
		lock = await acquireLock(storage);
	}
	if (!lock) throw new Error("Private AI storage is busy");
	try {
		const marker = await resolveInside(storage, "installation");
		const previous = new TextDecoder().decode(await readIfExists(marker));
		if (previous === identity) return;
		let archived: string | undefined;
		if (previous.startsWith(`${version}\n`)) {
			const projects = await resolveInside(storage, "projects");
			const backup = await resolveInside(storage, `reinstall-${randomUUID()}`);
			try {
				await rename(projects, backup);
				archived = backup;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
		await atomicWrite(marker, identity, 0o600);
		return archived;
	} finally {
		await lock.release();
	}
}
