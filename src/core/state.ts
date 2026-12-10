// Local state store under the global storage directory.
// No `vscode` import (src/core rule).

import { createHash } from "node:crypto";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { z } from "zod";
import { atomicWrite, readIfExists, removeIfExists } from "./fsx";
import { validateDestPath } from "./paths";
import type { Baseline, Sha256, WorkspaceLink } from "./types";

// Zod schemas validate every JSON file on read and write.

const WorkspaceLinkSchema = z.object({
	workspaceId: z.string(),
	workspaceUri: z.string(),
	projectId: z.string(),
	linkedAt: z.string(),
});

const WorkspaceLinksSchema = z.record(z.string(), WorkspaceLinkSchema);

const Sha256Schema = z
	.string()
	.regex(/^[0-9a-f]{64}$/, "hash must be a 64-char lowercase sha256 hex");

const BaselineEntrySchema = z.object({
	hash: Sha256Schema,
	origin: z.string(),
});

const DestPathKey = z.string().refine((p) => {
	try {
		validateDestPath(p);
		return true;
	} catch {
		return false;
	}
}, "invalid dest path");

const BaselineSchema = z.object({
	version: z.literal(1),
	workspaceId: z.string(),
	projectId: z.string(),
	baseCommit: z.string().nullable(),
	files: z.record(DestPathKey, BaselineEntrySchema),
});

// --- helpers ---

const decoder = new TextDecoder();

interface StateReadOptions {
	readOnly?: boolean;
}

export interface RepositorySource {
	remote: string;
	branch: string;
}

/**
 * Read a JSON file and validate it with `schema`. Returns undefined when the
 * file is missing or fails validation; a failing file is renamed to
 * `<name>.corrupt-<timestamp>` unless this is a read-only lookup.
 */
async function readJsonOrMissing<T>(
	filePath: string,
	schema: z.ZodType<T>,
	options?: StateReadOptions,
): Promise<T | undefined> {
	const raw = await readIfExists(filePath);
	if (raw === undefined) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(decoder.decode(raw));
	} catch {
		if (!options?.readOnly) await renameCorrupt(filePath);
		return undefined;
	}
	const result = schema.safeParse(parsed);
	if (!result.success) {
		if (!options?.readOnly) await renameCorrupt(filePath);
		return undefined;
	}
	return result.data;
}

async function renameCorrupt(filePath: string): Promise<void> {
	await fsp.rename(filePath, `${filePath}.corrupt-${Date.now()}`);
}

// --- StateStore ---

export class StateStore {
	constructor(private readonly rootDir: string) {}

	private get stateDir(): string {
		return path.join(this.rootDir, "state");
	}

	private get workspaceLinksPath(): string {
		return path.join(this.stateDir, "workspace-links.json");
	}

	private baselinePath(workspaceId: string): string {
		return path.join(this.stateDir, "baseline", `${workspaceId}.json`);
	}

	private detachedBaselinePath(
		workspaceId: string,
		projectId: string,
		source: RepositorySource,
	): string {
		const key = createHash("sha256")
			.update(
				JSON.stringify([workspaceId, projectId, source.remote, source.branch]),
			)
			.digest("hex");
		return path.join(this.stateDir, "detached-baseline", `${key}.json`);
	}

	private blobPath(hash: string): string {
		return path.join(this.stateDir, "blobs", hash);
	}

	private async writeJson(filePath: string, data: unknown): Promise<void> {
		await atomicWrite(filePath, `${JSON.stringify(data, null, 2)}\n`);
	}

	/** workspaceId = first 12 hex chars of sha256 of the workspace folder URI string. */
	workspaceIdFor(workspaceUri: string): string {
		return createHash("sha256")
			.update(workspaceUri, "utf8")
			.digest("hex")
			.slice(0, 12);
	}

	async listWorkspaceLinks(
		options?: StateReadOptions,
	): Promise<WorkspaceLink[]> {
		const data = await readJsonOrMissing(
			this.workspaceLinksPath,
			WorkspaceLinksSchema,
			options,
		);
		if (data === undefined) return [];
		return [...Object.values(data)];
	}

	async saveWorkspaceLink(project: WorkspaceLink): Promise<void> {
		const parsed = WorkspaceLinkSchema.parse(project);
		const data =
			(await readJsonOrMissing(
				this.workspaceLinksPath,
				WorkspaceLinksSchema,
			)) ?? {};
		data[parsed.workspaceId] = parsed;
		await this.writeJson(this.workspaceLinksPath, data);
	}

	/** Remove the project entry and its baseline file. */
	async removeWorkspaceLink(workspaceId: string): Promise<void> {
		const data = await readJsonOrMissing(
			this.workspaceLinksPath,
			WorkspaceLinksSchema,
		);
		if (data !== undefined) {
			delete data[workspaceId];
			await this.writeJson(this.workspaceLinksPath, data);
		}
		await removeIfExists(this.baselinePath(workspaceId));
	}

	/** Read a baseline; returns an empty baseline when the file is missing or corrupt. */
	async readBaseline(
		workspaceId: string,
		options?: StateReadOptions,
	): Promise<Baseline> {
		const existing = await readJsonOrMissing(
			this.baselinePath(workspaceId),
			BaselineSchema,
			options,
		);
		if (existing !== undefined) {
			// Only files from the linked project may establish a sync baseline.
			const files = Object.fromEntries(
				Object.entries(existing.files).filter(
					([, entry]) => entry.origin === existing.projectId,
				),
			);
			return { ...existing, files };
		}
		const project = (await this.listWorkspaceLinks(options)).find(
			(p) => p.workspaceId === workspaceId,
		);
		return {
			version: 1,
			workspaceId,
			projectId: project?.projectId ?? "",
			baseCommit: null,
			files: {},
		};
	}

	/** Return the modification time of the last stored sync baseline, if present. */
	async baselineUpdatedAt(workspaceId: string): Promise<Date | undefined> {
		if (!/^[0-9a-f]{12}$/.test(workspaceId))
			throw new Error("Invalid project identity");
		const stat = await fsp
			.lstat(this.baselinePath(workspaceId))
			.catch((error: NodeJS.ErrnoException) => {
				if (error.code === "ENOENT") return undefined;
				throw error;
			});
		return stat?.isFile() ? stat.mtime : undefined;
	}
	async writeBaseline(baseline: Baseline): Promise<void> {
		const parsed = BaselineSchema.parse(baseline);
		await this.writeJson(this.baselinePath(parsed.workspaceId), parsed);
	}

	async saveDetachedBaseline(
		baseline: Baseline,
		source: RepositorySource,
	): Promise<void> {
		const parsed = BaselineSchema.parse(baseline);
		await this.writeJson(
			this.detachedBaselinePath(parsed.workspaceId, parsed.projectId, source),
			parsed,
		);
	}

	async readDetachedBaseline(
		project: WorkspaceLink,
		source: RepositorySource,
	): Promise<Baseline | undefined> {
		const { workspaceId: id, projectId } = project;
		const baseline = await readJsonOrMissing(
			this.detachedBaselinePath(id, projectId, source),
			BaselineSchema,
		);
		if (baseline?.workspaceId === id && baseline.projectId === projectId)
			return baseline;
	}

	/**
	 * Store content-addressed blob under `blobs/<hash>` (if not already there)
	 * and return the hash.
	 */
	async putBlob(bytes: Uint8Array): Promise<Sha256> {
		const hash = createHash("sha256").update(bytes).digest("hex") as Sha256;
		if ((await readIfExists(this.blobPath(hash))) === undefined) {
			await atomicWrite(this.blobPath(hash), bytes);
		}
		return hash;
	}

	async getBlob(hash: Sha256): Promise<Uint8Array | undefined> {
		return readIfExists(this.blobPath(hash));
	}
}
