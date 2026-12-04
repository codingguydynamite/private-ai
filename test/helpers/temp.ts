// Test helper for fresh temp directories that are removed
// automatically after each test. Fixtures only — no production code imports
// this, and this file must not import `vscode`.

import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach } from "vitest";

const pending: string[] = [];

// Registered once per test-file process; removes every directory created by
// tempDir() in that file when each test finishes.
afterEach(async () => {
  const dirs = pending.splice(0, pending.length);
  for (const dir of dirs) {
    await removeRobust(dir);
  }
});

/**
 * Creates a fresh temp directory and arranges for it to be removed after the
 * current test finishes. Each call gets its own unique directory.
 */
export async function tempDir(prefix = "pai-test-"): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  pending.push(dir);
  return dir;
}

/**
 * rm -rf with retries: on Windows, git.exe can still hold a file handle in
 * the repository briefly after its last command has exited, so the first
 * attempt may fail with EBUSY/EPERM and needs a short pause before the tree
 * is removable. Giving up silently after the retries is intentional: every
 * directory is unique (mkdtemp), so a leftover never affects other tests.
 */
async function removeRobust(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch {
      // Retry after a short pause (e.g. a git.exe handle not released yet).
      await new Promise((resolve) => {
        setTimeout(resolve, 150);
      });
    }
  }
}
