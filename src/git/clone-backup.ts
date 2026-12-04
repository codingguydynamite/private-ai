import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { resolveInside, validateDestPath } from "../core/paths";
import { runGit, fail } from "./git";
import type { PrivateRepo } from "./private-repo";

function dirtyFiles(output: string) {
  const records = output.split("\0");
  if (records.pop() !== "" || output.includes("\uFFFD")) fail("Unreadable Git status");
  const files = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record[2] !== " ") fail("Invalid Git status");
    const status = record.slice(0, 2);
    if (status.includes("U") || status === "AA" || status === "DD")
      fail("Resolve the unmerged index before restoring");
    const dest = validateDestPath(record.slice(3));
    // With -z Git emits the destination first, then a separate source path.
    if (/[RC]/.test(status)) {
      const source = validateDestPath(records[++i]);
      // A replacement at the old name may be ignored and absent from status.
      if (status.includes("R")) files.push({ status: "D ", dest: source });
    }
    files.push({ status, dest });
  }
  return files;
}

export async function backupAndDiscard(repo: PrivateRepo, backupDir: string): Promise<void> {
  const cwd = repo.repoDir;
  if (!(await repo.isCloned())) fail("No clone to back up");
  const status = await runGit(["status", "--porcelain=v1", "-z", "-uall"], { cwd });
  if (status.code !== 0) fail("Could not inspect clone");
  const files = dirtyFiles(status.stdout);
  if (!files.length) return;
  await mkdir(backupDir, { recursive: true });
  const backedUp = new Set<string>();
  for (const { status, dest } of files) {
    if (backedUp.has(dest)) continue;
    const source = await resolveInside(cwd, dest);
    try {
      if (!(await lstat(source)).isFile()) fail("Only regular files can be backed up");
    } catch (error) {
      if (status.includes("D") && (error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const target = await resolveInside(backupDir, dest);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target, constants.COPYFILE_EXCL);
    backedUp.add(dest);
  }

  const tracked = files.filter(({ status }) => status !== "??");
  const metadata = tracked.length ? await mkdtemp(join(backupDir, "restore-")) : undefined;
  const pathspec = metadata && join(metadata, "paths");
  if (pathspec) {
    const paths = [...new Set(tracked.map((file) => file.dest))];
    await writeFile(pathspec, paths.join("\0") + "\0", { flag: "wx" });
  }

  // The index can contain a third version, distinct from both HEAD and the working copy.
  if (metadata && tracked.some(({ status }) => status[0] !== " ")) {
    const patch = await runGit(
      [
        "diff",
        "--cached",
        "--binary",
        "--no-ext-diff",
        "--no-textconv",
        "--output=" + join(metadata, "index.patch"),
        "HEAD",
        "--",
      ],
      { cwd },
    );
    if (patch.code !== 0) fail("Could not back up staged changes");
  }

  for (const { status, dest } of files) {
    if (status === "??") await rm(await resolveInside(cwd, dest));
  }
  if (pathspec) {
    const restore = await runGit(
      [
        "--literal-pathspecs",
        "restore",
        "--source=HEAD",
        "--staged",
        "--worktree",
        "--pathspec-from-file=" + pathspec,
        "--pathspec-file-nul",
      ],
      { cwd },
    );
    if (restore.code !== 0) fail("Could not restore clone");
  }
}
