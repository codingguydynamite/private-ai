// Local state store under the global storage directory.
// No `vscode` import (src/core rule).

import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";

import type { Baseline, Project, Sha256 } from "./types";
import { validateDestPath } from "./paths";
import { atomicWrite, readIfExists, removeIfExists } from "./fsx";

// Zod schemas validate every JSON file on read and write.

const ProjectSchema = z.object({
  id: z.string(),
  workspaceUri: z.string(),
  profileId: z.string(),
  linkedAt: z.string(),
});

const ProjectsFileSchema = z.record(z.string(), ProjectSchema);

const Sha256Schema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "hash must be a 64-char lowercase sha256 hex");

const BaselineEntrySchema = z.object({
  hash: Sha256Schema,
  origin: z.string(),
});

const DestPathKey = z
  .string()
  .refine((p) => {
    try {
      validateDestPath(p);
      return true;
    } catch {
      return false;
    }
  }, "invalid dest path");

const BaselineSchema = z.object({
  version: z.literal(1),
  projectId: z.string(),
  profileId: z.string(),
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

  private get projectsPath(): string {
    return path.join(this.stateDir, "projects.json");
  }

  private baselinePath(projectId: string): string {
    return path.join(this.stateDir, "baseline", `${projectId}.json`);
  }

  private detachedBaselinePath(projectId: string, profileId: string, source: RepositorySource): string {
    const key = createHash("sha256")
      .update(JSON.stringify([projectId, profileId, source.remote, source.branch]))
      .digest("hex");
    return path.join(this.stateDir, "detached-baseline", `${key}.json`);
  }

  private blobPath(hash: string): string {
    return path.join(this.stateDir, "blobs", hash);
  }

  private async writeJson(filePath: string, data: unknown): Promise<void> {
    await atomicWrite(filePath, JSON.stringify(data, null, 2) + "\n");
  }

  /** projectId = first 12 hex chars of sha256 of the workspace folder URI string. */
  projectIdFor(workspaceUri: string): string {
    return createHash("sha256").update(workspaceUri, "utf8").digest("hex").slice(0, 12);
  }

  async listProjects(options?: StateReadOptions): Promise<Project[]> {
    const data = await readJsonOrMissing(this.projectsPath, ProjectsFileSchema, options);
    if (data === undefined) return [];
    return [...Object.values(data)];
  }

  async saveProject(project: Project): Promise<void> {
    const parsed = ProjectSchema.parse(project);
    const data = (await readJsonOrMissing(this.projectsPath, ProjectsFileSchema)) ?? {};
    data[parsed.id] = parsed;
    await this.writeJson(this.projectsPath, data);
  }

  /** Remove the project entry and its baseline file. */
  async removeProject(projectId: string): Promise<void> {
    const data = await readJsonOrMissing(this.projectsPath, ProjectsFileSchema);
    if (data !== undefined) {
      delete data[projectId];
      await this.writeJson(this.projectsPath, data);
    }
    await removeIfExists(this.baselinePath(projectId));
  }

  /** Read a baseline; returns an empty baseline when the file is missing or corrupt. */
  async readBaseline(projectId: string, options?: StateReadOptions): Promise<Baseline> {
    const existing = await readJsonOrMissing(
      this.baselinePath(projectId),
      BaselineSchema,
      options,
    );
    if (existing !== undefined) {
      // Only files from the linked profile may establish a sync baseline.
      const files = Object.fromEntries(Object.entries(existing.files).filter(([, entry]) => entry.origin === existing.profileId));
      return { ...existing, files };
    }
    const project = (await this.listProjects(options)).find((p) => p.id === projectId);
    return {
      version: 1,
      projectId,
      profileId: project?.profileId ?? "",
      baseCommit: null,
      files: {},
    };
  }

  /** Return the modification time of the last stored sync baseline, if present. */
  async baselineUpdatedAt(projectId: string): Promise<Date | undefined> {
    if (!/^[0-9a-f]{12}$/.test(projectId)) throw new Error("Invalid project identity");
    const stat = await fsp.lstat(this.baselinePath(projectId)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    return stat?.isFile() ? stat.mtime : undefined;
  }
  async writeBaseline(baseline: Baseline): Promise<void> {
    const parsed = BaselineSchema.parse(baseline);
    await this.writeJson(this.baselinePath(parsed.projectId), parsed);
  }

  async saveDetachedBaseline(baseline: Baseline, source: RepositorySource): Promise<void> {
    const parsed = BaselineSchema.parse(baseline);
    await this.writeJson(this.detachedBaselinePath(parsed.projectId, parsed.profileId, source), parsed);
  }

  async readDetachedBaseline(project: Project, source: RepositorySource): Promise<Baseline | undefined> {
    const { id, profileId } = project;
    const baseline = await readJsonOrMissing(this.detachedBaselinePath(id, profileId, source), BaselineSchema);
    if (baseline?.projectId === id && baseline.profileId === profileId) return baseline;
  }

  /**
   * Store content-addressed blob under `blobs/<hash>` (if not already there)
   * and return the hash.
   */
  async putBlob(bytes: Uint8Array): Promise<Sha256> {
    const hash =
      createHash("sha256").update(bytes).digest("hex") as Sha256;
    if ((await readIfExists(this.blobPath(hash))) === undefined) {
      await atomicWrite(this.blobPath(hash), bytes);
    }
    return hash;
  }

  async getBlob(hash: Sha256): Promise<Uint8Array | undefined> {
    return readIfExists(this.blobPath(hash));
  }
}
