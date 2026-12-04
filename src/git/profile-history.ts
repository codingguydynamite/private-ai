import { createHash } from "node:crypto";
import { normalizeEol } from "../core/hash";
import { validateDestPath } from "../core/paths";
import { runGit } from "./git";

const fileChange = /^:(100644|100755) (100644|100755) ([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) M$/;

function blobIds(bytes: Uint8Array, sha256: boolean): Set<string> {
  return new Set([bytes, normalizeEol(bytes)].map((version) =>
    createHash(sha256 ? "sha256" : "sha1")
      .update(`blob ${version.length}\0`)
      .update(version)
      .digest("hex")));
}

export async function isPreviousProfileVersion(
  repo: string, repoPath: string, local: Uint8Array, current: Uint8Array,
): Promise<boolean> {
  validateDestPath(repoPath);
  const history = await runGit([
    "--literal-pathspecs", "log", "--first-parent", "--diff-merges=first-parent", "--no-renames",
    "--no-abbrev", "--raw", "-z", "--format=", "HEAD", "--", repoPath,
  ], { cwd: repo });
  if (history.code !== 0) return false;

  const entries = history.stdout.split("\0");
  let expected: string | undefined;
  let localIds: Set<string> | undefined;
  for (let index = 0; index + 1 < entries.length; index += 2) {
    if (entries[index + 1] !== repoPath) continue;
    const change = fileChange.exec(entries[index]);
    // Stop at a creation, deletion, or change away from a regular file.
    if (!change) return false;
    const [, , , before, after] = change;
    if (expected === undefined) {
      const sha256 = after.length === 64;
      if (!blobIds(current, sha256).has(after)) return false;
      localIds = blobIds(local, sha256);
    } else if (after !== expected) {
      return false;
    }
    if (localIds?.has(before)) return true;
    expected = before;
  }
  return false;
}
