// File-system helpers for repo/state writes.
// No `vscode` import (src/core rule).

import * as crypto from "node:crypto";
import * as fsp from "node:fs/promises";
import * as path from "node:path";

/** Read a file's bytes; returns undefined when the file does not exist. */
export async function readIfExists(p: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await fsp.readFile(p));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/**
 * Atomic write with a temporary file and rename. The temp file is created in the
 * SAME directory as the target so the rename is on the same volume. Parent
 * directories are created on demand. The temp file is removed on failure so
 * partial writes never leave stray files behind.
 */
export async function atomicWrite(p: string, bytes: Uint8Array | string, mode?: number): Promise<void> {
  const abs = path.resolve(p);
  const dir = path.dirname(abs);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(abs)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  );
  try {
    const fh = await fsp.open(tmp, "w", mode);
    try {
      await fh.writeFile(bytes);
      await fh.datasync();
    } finally {
      await fh.close();
    }
    await fsp.rename(tmp, abs);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/** Remove a file if it exists; missing files are not an error. */
export async function removeIfExists(p: string): Promise<void> {
  try {
    await fsp.rm(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
}

function isInside(parent: string, child: string): boolean {
  const p = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return child.startsWith(p);
}

/**
 * Remove now-empty parent directories of `fileOrDir` up to (not including)
 * `stopAt`. Stops at the first non-empty directory.
 */
export async function removeEmptyParents(fileOrDir: string, stopAt: string): Promise<void> {
  let dir = path.dirname(path.resolve(fileOrDir));
  const stop = path.resolve(stopAt);
  while (isInside(stop, dir) && path.resolve(dir) !== stop) {
    let entries: string[];
    try {
      entries = await fsp.readdir(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") break;
      throw e;
    }
    if (entries.length > 0) break;
    await fsp.rmdir(dir);
    dir = path.dirname(dir);
  }
}
