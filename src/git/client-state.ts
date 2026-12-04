import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { resolveInside } from "../core/paths";
import { runGit } from "./git";

const operations = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "index.lock"];

export async function clientGitReady(root: string, branch: string | undefined, commit: string): Promise<boolean> {
  const cwd = { cwd: root };
  const directory = await runGit(["rev-parse", "--absolute-git-dir"], cwd);
  const gitDir = directory.stdout.replace(/\r?\n$/, "");
  if (directory.code || !isAbsolute(gitDir)) return false;
  for (const operation of operations) {
    const path = await resolveInside(gitDir, operation);
    const present = await lstat(path).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    if (present) return false;
  }
  const [head, ref, index] = await Promise.all([
    runGit(["rev-parse", "--verify", "HEAD"], cwd),
    runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd),
    runGit(["ls-files", "--unmerged", "-z"], cwd),
  ]);
  const sameBranch = branch === undefined ? ref.code === 1 : !ref.code && ref.stdout.trim() === branch;
  return !head.code && head.stdout.trim() === commit && sameBranch && !index.code && !index.stdout;
}
