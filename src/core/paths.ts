// Path safety. All paths read from a manifest, a directory listing,
// a baseline file or a decision pass through here before any file operation.
// No `vscode` import (this is src/core).

import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { PathError } from "./types";
import type { DestPath } from "./types";

// Windows reserved device names, with or without an extension, any case.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Validate a destination path. Returns the same string when valid; throws
 * `PathError` for anything that could escape the workspace or hit a platform
 * trap: empty, absolute, drive letter, backslashes, NUL, empty/`.`/`..`
 * segments, a `.git` segment (any case), segments ending in space or dot, and
 * Windows reserved names.
 */
export function validateDestPath(p: string): DestPath {
  if (typeof p !== "string" || p === "") {
    throw new PathError(p, "empty path");
  }
  if (p.includes(String.fromCharCode(0))) {
    throw new PathError(p, "path contains a NUL byte");
  }
  if (p.startsWith("/")) {
    throw new PathError(p, "absolute path is not allowed");
  }
  if (/^[a-zA-Z]:/.test(p)) {
    throw new PathError(p, "drive letter is not allowed");
  }
  if (p.includes("\\")) {
    throw new PathError(p, "backslash is not allowed");
  }
  for (const seg of p.split("/")) {
    if (seg === "" || seg === "." || seg === "..") {
      throw new PathError(p, `invalid path segment: ${JSON.stringify(seg)}`);
    }
    if (/^\.git$/i.test(seg)) {
      throw new PathError(p, "the '.git' segment is reserved");
    }
    if (/[. ]$/.test(seg)) {
      throw new PathError(p, `segment ends with a space or dot: ${JSON.stringify(seg)}`);
    }
    if (RESERVED.test(seg)) {
      throw new PathError(p, `reserved device name: ${JSON.stringify(seg)}`);
    }
  }
  return p;
}

export function hasWindowsDeviceName(dest: string): boolean {
  return dest.split("/").some((part) => RESERVED.test(part));
}

/** Convert OS-native separators to the internal `/` form. */
export function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

/** True when `target` is the same as or nested under `root` (case-sensitive). */
function isInside(root: string, target: string): boolean {
  const r = root.endsWith(path.sep) ? root.slice(0, -1) : root;
  return target === r || target.startsWith(r + path.sep);
}

/** Return the deepest ancestor of `start` that exists on disk, or null. */
async function deepestExisting(start: string): Promise<string | null> {
  let cur = start;
  // Bound the walk so a malformed path cannot loop forever.
  for (let i = 0; i < 4096; i++) {
    try {
      await fsp.lstat(cur);
      return cur;
    } catch {
      // does not exist; climb to the parent
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
  return null;
}

/**
 * Validate `dest`, join it under `root`, and confirm the real path of the
 * deepest existing ancestor stays inside the real path of `root` (this defeats
 * symlinks/junctions that point outside). Refuses the target itself when it
 * already exists as a symbolic link. Returns the joined, OS-native path.
 */
export async function resolveInside(
  root: string,
  dest: DestPath
): Promise<string> {
  validateDestPath(dest);
  const joined = path.join(root, dest);
  const realRoot = await fsp.realpath(root);
  const ancestor = await deepestExisting(joined);
  if (ancestor !== null) {
    const realAncestor = await fsp.realpath(ancestor);
    if (!isInside(realRoot, realAncestor)) {
      throw new PathError(dest, "resolves outside the root directory");
    }
  }
  try {
    const st = await fsp.lstat(joined);
    if (st.isSymbolicLink()) {
      throw new PathError(dest, "target is a symbolic link");
    }
  } catch (err) {
    if (!(err && (err as NodeJS.ErrnoException).code === "ENOENT")) {
      throw err;
    }
  }
  return joined;
}

/** True when `absPath` exists and is a symbolic link; false otherwise. */
export async function isSymlink(absPath: string): Promise<boolean> {
  try {
    const st = await fsp.lstat(absPath);
    return st.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Return the members of `paths` that collide on a case-insensitive filesystem
 * (same path ignoring case and separators). Empty when nothing collides.
 */
export function hasCaseCollision(paths: string[]): string[] {
  const groups = new Map<string, Set<string>>();
  for (const p of paths) {
    const key = toPosix(p).toLowerCase();
    let set = groups.get(key);
    if (!set) {
      set = new Set();
      groups.set(key, set);
    }
    set.add(p);
  }
  const result: string[] = [];
  for (const set of groups.values()) {
    if (set.size > 1) {
      for (const p of set) result.push(p);
    }
  }
  return result;
}
