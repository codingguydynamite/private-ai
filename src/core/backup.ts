import * as fs from "node:fs/promises";
import { dirname } from "node:path";
import { resolveInside, validateDestPath } from "./paths";

export async function backupFile(
	projectBackupDir: string,
	runId: string,
	root: string,
	dest: string,
) {
	validateDestPath(runId);
	if (runId.includes("/")) throw new Error("Invalid run id");
	const source = await resolveInside(root, dest);
	try {
		await fs.lstat(source);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	await fs.mkdir(projectBackupDir, { recursive: true });
	const backup = await resolveInside(projectBackupDir, `${runId}/${dest}`);
	await fs.mkdir(dirname(backup), { recursive: true });
	await fs.copyFile(source, backup, fs.constants.COPYFILE_EXCL);
}

export async function pruneBackups(dir: string, keep: number) {
	if (!Number.isSafeInteger(keep) || keep < 0)
		throw new Error("Invalid backup retention");
	const entries = await fs
		.readdir(dir, { withFileTypes: true })
		.catch((error) => {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw error;
		});
	const runs = [];
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const absolute = await resolveInside(dir, entry.name);
		runs.push({ absolute, mtime: (await fs.stat(absolute)).mtimeMs });
	}
	runs.sort(
		(a, b) => b.mtime - a.mtime || b.absolute.localeCompare(a.absolute),
	);
	for (const run of runs.slice(keep))
		await fs.rm(run.absolute, { recursive: true });
}
