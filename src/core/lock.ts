// File lock for the global storage directory.
// No `vscode` import (src/core rule).
//
// Layout: <rootDir>/lock/owner.json holding { pid, heartbeat }.
// The lock directory is created with a non-recursive fs.mkdir so creation
// is atomic; the owner file is then read before claiming. A lock is
// considered stale when its pid is not alive or its heartbeat is older
// than STALE_MS; a stale lock is removed and taken over.

import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { z } from "zod";

import { atomicWrite, readIfExists, removeIfExists } from "./fsx";

/** The holder rewrites its heartbeat every 30 seconds. */
export const HEARTBEAT_MS = 30_000;
/** A lock is stale when its heartbeat is older than 2 minutes. */
export const STALE_MS = 2 * 60_000;

/** Handle returned by `acquireLock`; `release` stops the heartbeat and removes the lock. */
export interface LockHandle {
  release(): Promise<void>;
}

const OwnerSchema = z.object({
  pid: z.number().int().nonnegative(),
  heartbeat: z.number(),
});
type Owner = z.infer<typeof OwnerSchema>;

/**
 * Whether a process with the given pid currently exists.
 * `process.kill(pid, 0)` sends no signal: it succeeds when the process
 * exists (even if it belongs to another user, in which case EPERM is
 * thrown — still alive) and fails with ESRCH when it does not.
 * pid 0 (or negative) never names a process, so it reads as dead.
 */
export function isPidAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function renameCorrupt(ownerPath: string): Promise<void> {
  await fsp
    .rename(ownerPath, `${ownerPath}.corrupt-${Date.now()}`)
    .catch(() => {});
}

/** Read and validate the owner file; a corrupt file is renamed and treated as missing. */
async function readOwner(ownerPath: string): Promise<Owner | undefined> {
  const raw = await readIfExists(ownerPath);
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    await renameCorrupt(ownerPath);
    return undefined;
  }
  const result = OwnerSchema.safeParse(parsed);
  if (!result.success) {
    await renameCorrupt(ownerPath);
    return undefined;
  }
  return result.data;
}

function isLive(owner: Owner, now: number): boolean {
  return isPidAlive(owner.pid) && now - owner.heartbeat <= STALE_MS;
}

async function writeOwn(ownerPath: string): Promise<void> {
  const json = `${JSON.stringify({ pid: process.pid, heartbeat: Date.now() }, null, 2)}\n`;
  await atomicWrite(ownerPath, json);
}

function makeHandle(ownerPath: string): LockHandle {
  const timer = setInterval(() => {
    // A failed refresh just lets the lock age out; never throw from a timer.
    void writeOwn(ownerPath).catch(() => {});
  }, HEARTBEAT_MS);
  timer.unref();

  let released = false;
  return {
    async release(): Promise<void> {
      if (released) return;
      released = true;
      clearInterval(timer);
      // Only remove the lock when it is still ours, so a lock that was
      // taken over from us while this process was unresponsive is kept.
      const owner = await readOwner(ownerPath);
      if (owner !== undefined && owner.pid === process.pid) {
        await removeIfExists(ownerPath);
      }
    },
  };
}

/**
 * Acquire the global-storage lock for `rootDir`.
 * Returns a handle, or undefined when another live lock is held.
 */
export async function acquireLock(rootDir: string): Promise<LockHandle | undefined> {
  const lockDir = path.join(rootDir, "lock");
  const ownerPath = path.join(lockDir, "owner.json");

  // Exclusive directory creation is the atomic claim.
  try {
    await fsp.mkdir(lockDir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const owner = await readOwner(ownerPath);
    const now = Date.now();
    if (owner !== undefined && isLive(owner, now)) {
      return undefined;
    }
    if (owner !== undefined) {
      // Stale: remove and take.
      await removeIfExists(ownerPath);
    }
    await writeOwn(ownerPath);
    // Verify we still own the file after the write; if another process
    // won the race, loop and re-evaluate.
    const check = await readOwner(ownerPath);
    if (check !== undefined && check.pid === process.pid) {
      return makeHandle(ownerPath);
    }
  }
  return undefined;
}
