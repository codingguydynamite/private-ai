import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { z } from "zod";
import { runGit } from "../git/git";
import {
	hasCaseCollision,
	hasWindowsDeviceName,
	resolveInside,
	validateDestPath,
} from "./paths";
import type { ProjectFile } from "./types";

const idSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const manifestSchema = z.object({
	version: z.literal(1),
	description: z.string(),
});
type Manifest = z.infer<typeof manifestSchema>;

function parseManifest(value: unknown): Manifest {
	const result = manifestSchema.safeParse(value);
	if (!result.success) throw new Error("Invalid project manifest");
	return result.data;
}

function missing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function projectDirectory(repo: string, id: string) {
	if (!idSchema.safeParse(id).success) throw new Error("Invalid project id");
	validateDestPath(id);
	await resolveInside(repo, "projects");
	return resolveInside(repo, `projects/${id}`);
}

export async function projectExists(
	repo: string,
	id: string,
): Promise<boolean> {
	await projectDirectory(repo, id);
	const manifest = await resolveInside(repo, `projects/${id}/project.json`);
	try {
		return (await fs.lstat(manifest)).isFile();
	} catch (error) {
		if (missing(error)) return false;
		throw error;
	}
}

export async function listProjects(repo: string): Promise<string[]> {
	const directory = await resolveInside(repo, "projects");
	const entries = await fs
		.readdir(directory, { withFileTypes: true })
		.catch((error) => {
			if (missing(error)) return [];
			throw error;
		});
	const ids: string[] = [];
	for (const entry of entries) {
		await resolveInside(repo, `projects/${entry.name}`);
		if (entry.isDirectory() && (await projectExists(repo, entry.name)))
			ids.push(entry.name);
	}
	return ids.sort();
}

export async function readProject(repo: string, id: string): Promise<Manifest> {
	await projectDirectory(repo, id);
	const manifest = await resolveInside(repo, `projects/${id}/project.json`);
	const text = await fs.readFile(manifest, "utf8");
	try {
		return parseManifest(JSON.parse(text));
	} catch {
		throw new Error("Invalid project manifest");
	}
}

type OnSkippedPath = (dest: string) => void;

export async function listProjectFiles(
	repo: string,
	id: string,
	onSkipped?: OnSkippedPath,
): Promise<ProjectFile[]> {
	await readProject(repo, id);
	if (onSkipped && process.platform === "win32")
		await reportSparseFiles(repo, id, onSkipped);
	return collectFiles(repo, id, onSkipped);
}

async function reportSparseFiles(
	repo: string,
	id: string,
	onSkipped: OnSkippedPath,
): Promise<void> {
	const root = `projects/${id}/files`;
	const result = await runGit(["ls-files", "-t", "-z", "--", root], {
		cwd: repo,
	});
	if (result.code !== 0) return; // Directory-backed project readers may have no Git index.
	const prefix = `S ${root}/`;
	for (const entry of result.stdout.split("\0")) {
		if (!entry.startsWith(prefix)) continue;
		const dest = entry.slice(prefix.length);
		if (hasWindowsDeviceName(dest)) onSkipped(dest);
	}
}

async function collectFiles(
	repo: string,
	id: string,
	onSkipped?: OnSkippedPath,
): Promise<ProjectFile[]> {
	const files: ProjectFile[] = [];
	const root = `projects/${id}/files`;
	const directory = await resolveInside(repo, root);
	try {
		await fs.lstat(directory);
	} catch (error) {
		if (missing(error)) return [];
		throw error;
	}
	async function walk(relative: string, absolute: string): Promise<void> {
		for (const entry of await fs.readdir(absolute, { withFileTypes: true })) {
			const dest = relative + entry.name;
			if (hasWindowsDeviceName(dest)) {
				onSkipped?.(dest);
				continue;
			}
			validateDestPath(dest);
			const repoPath = `${root}/${dest}`;
			const target = await resolveInside(repo, repoPath);
			if (entry.isDirectory()) await walk(`${dest}/`, target);
			else if (entry.isFile()) files.push({ dest, origin: id, repoPath });
			else throw new Error("Unsupported project file");
		}
	}
	await walk("", directory);
	const destinations = files.map((file) => file.dest);
	if (hasCaseCollision(destinations).length)
		throw new Error("Project destination case collision");
	return files.sort((a, b) => (a.dest < b.dest ? -1 : a.dest > b.dest ? 1 : 0));
}

export async function writeNewProject(
	repo: string,
	id: string,
	description: string,
): Promise<string[]> {
	const directory = await projectDirectory(repo, id);
	const manifest = parseManifest({ version: 1, description });
	await collectFiles(repo, id);
	await fs.mkdir(directory, { recursive: true });
	const repoPath = `projects/${id}/project.json`;
	const target = await resolveInside(repo, repoPath);
	const temporary = await resolveInside(
		repo,
		`projects/${id}/${randomUUID()}.tmp`,
	);
	const handle = await fs.open(temporary, "wx");
	try {
		try {
			await handle.writeFile(`${JSON.stringify(manifest, null, 2)}\n`);
		} finally {
			await handle.close();
		}
		// Publish complete bytes atomically. A concurrent creator keeps its manifest.
		try {
			await fs.link(temporary, target);
		} catch (error) {
			if (
				(error as NodeJS.ErrnoException).code !== "EPERM" ||
				process.platform !== "win32"
			)
				throw error;
			await fs.copyFile(temporary, target, fs.constants.COPYFILE_EXCL);
		}
	} finally {
		await fs.unlink(temporary);
	}
	return [repoPath];
}
