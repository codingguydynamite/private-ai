import { fetchBranch } from "./branches";
// Sync-time and setup git flows for the private clone.
// No `vscode` import — must stay portable. Hard rule 9: git via spawn +
// argument array. Hard rule 7: no stderr in errors or results.

import type { Dirent } from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import type { SyncResult } from "../core/types";
import { readIfExists } from "../core/fsx";
import { runGit, fail } from "./git";
import { windowsCheckoutArgs } from "./windows-checkout";
import type { GitIdentity, PrivateRepo } from "./private-repo";

/** The blocked variant of SyncResult, returned when an operation is refused. */
export type BlockedResult = Extract<SyncResult, { status: "blocked" }>;

const LONG_TIMEOUT_MS = 300_000;
const COMMIT_PREFIX = "pai: ";

/** The local config settings every clone gets. */
export async function applyCloneSetup(
  repo: PrivateRepo,
  identity?: GitIdentity
): Promise<void> {
  const settings: Array<[string, string]> = [
    ["core.autocrlf", "false"],
    ["core.longpaths", "true"],
    ["commit.gpgsign", "false"],
  ];
  for (const [key, value] of settings) {
    const r = await runGit(["config", key, value], { cwd: repo.repoDir });
    if (r.code !== 0) fail("failed to configure the clone");
  }
  if (!identity) return;
  const { name, email } = await readGitIdentity(repo.repoDir);
  if (!name) await setConfig(repo.repoDir, "user.name", identity.name);
  if (!email) await setConfig(repo.repoDir, "user.email", identity.email);
}

export async function readGitIdentity(cwd: string): Promise<Partial<GitIdentity>> {
  const [name, email] = await Promise.all([
    resolvedConfig(cwd, "user.name"),
    resolvedConfig(cwd, "user.email"),
  ]);
  return { name, email };
}

/** `git config <key>` resolved against local + global; undefined when unset. */
async function resolvedConfig(cwd: string, key: string): Promise<string | undefined> {
  const r = await runGit(["config", "--get", key], { cwd });
  return r.code === 0 ? r.stdout.trim() : undefined;
}

async function setConfig(cwd: string, key: string, value: string): Promise<void> {
  const r = await runGit(["config", key, value], { cwd });
  if (r.code !== 0) fail("failed to store git identity");
}

/** Creates the first commit and returns whether the push succeeded. */
export async function initializeEmptyRemote(repo: PrivateRepo): Promise<boolean> {
  const marker = "private-ai.json";
  await fsp.writeFile(path.join(repo.repoDir, marker), '{"version": 1}\n', { flag: "wx" });
  await fsp.writeFile(path.join(repo.repoDir, ".gitattributes"), "* -text\n", { flag: "wx" });
  const add = await runGit(["add", "--", marker, ".gitattributes"], {
    cwd: repo.repoDir,
  });
  if (add.code !== 0) fail("Could not stage the files for the first commit.");
  const commit = await runGit(["commit", "-m", `${COMMIT_PREFIX}initialize repository`], {
    cwd: repo.repoDir,
  });
  if (commit.code !== 0) fail("Could not create the first commit. Check your Git author settings and commit hooks.");
  const push = await runGit(["push", "-u", "origin", `refs/heads/${repo.branchName}`], {
    cwd: repo.repoDir,
    timeoutMs: LONG_TIMEOUT_MS,
  });
  return push.code === 0;
}

/**
 * `git fetch origin <branch>` then `git merge --ff-only
 * origin/<branch>`; returns the new HEAD. A fetch failure maps to
 * `blocked/auth` when credentials are involved, else `blocked/offline`.
 * stderr is never surfaced (hard rule 7).
 */
export async function fetchAndFastForward(
  repo: PrivateRepo, alreadyFetched = false
): Promise<string | BlockedResult> {
  if (!alreadyFetched) {
    const reason = await fetchBranch(repo.repoDir, repo.branchName);
    if (reason) return { status:"blocked", reason };
  }
  const target = `refs/remotes/origin/${repo.branchName}`;
  const revisions = await Promise.all(["HEAD", target].map((ref) =>
    runGit(["rev-parse", "--verify", ref + "^{commit}"], { cwd: repo.repoDir }),
  ));
  if (revisions.some((revision) => revision.code !== 0)) fail("could not resolve fast-forward commits");
  const commits = revisions.map((revision) => revision.stdout.trim());
  if (commits[0] === commits[1]) return commits[0];
  const options = await windowsCheckoutArgs(repo.repoDir, commits);
  const merge = await runGit([...options, "merge", "--ff-only", commits[1]], { cwd: repo.repoDir });
  if (merge.code !== 0) fail("fast-forward merge failed");
  const head = await runGit(["rev-parse", "HEAD"], { cwd: repo.repoDir });
  if (head.code !== 0) fail("git rev-parse failed");
  return head.stdout.trim();
}

/**
 * `git add -A -- <paths>` then commit with a prefixed subject;
 * returns the new commit id, or null when nothing was staged for those paths.
 */
export async function commitPaths(
  repo: PrivateRepo,
  paths: string[],
  subject: string
): Promise<string | null> {
  if (paths.length === 0) return null;
  const add = await runGit(["add", "-A", "--", ...paths], { cwd: repo.repoDir });
  if (add.code !== 0) fail("git add failed");
  const staged = await runGit(["diff", "--cached", "--quiet", "--", ...paths], {
    cwd: repo.repoDir,
  });
  if (staged.code === 0) return null; // nothing changed among the given paths
  const commit = await runGit(["commit", "-m", COMMIT_PREFIX + subject], { cwd: repo.repoDir });
  if (commit.code !== 0) fail("git commit failed");
  const head = await runGit(["rev-parse", "HEAD"], { cwd: repo.repoDir });
  if (head.code !== 0) fail("git rev-parse failed");
  return head.stdout.trim();
}

/**
 * `git push --porcelain origin <branch>`; `ok` on exit 0,
 * `rejected` when a line starts with `!` and contains `[rejected]`,
 * otherwise `error`.
 */
export async function push(repo: PrivateRepo): Promise<"ok" | "rejected" | "error"> {
  const r = await runGit(["push", "--porcelain", "origin", repo.branchName], {
    cwd: repo.repoDir,
    timeoutMs: LONG_TIMEOUT_MS,
  });
  if (r.code === 0) return "ok";
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("!") && line.includes("[rejected]")) return "rejected";
  }
  return "error";
}

/**
 * The only place `git reset --hard` is used (hard rule 4).
 * All guards must hold, in order: HEAD == runCommit, runCommit^ == T, and a
 * clean `git status --porcelain`. Then `git reset --hard <T>`. On any guard
 * failure nothing is done and the blocked result is returned.
 */
export async function undoRunCommit(
  repo: PrivateRepo,
  T: string,
  runCommit: string
): Promise<void | BlockedResult> {
  const head = await runGit(["rev-parse", "HEAD"], { cwd: repo.repoDir });
  if (head.code !== 0 || head.stdout.trim() !== runCommit) {
    return { status: "blocked", reason: "clone-unpushed" };
  }
  const parent = await runGit(["rev-parse", `${runCommit}^`], { cwd: repo.repoDir });
  if (parent.code !== 0 || parent.stdout.trim() !== T) {
    return { status: "blocked", reason: "clone-unpushed" };
  }
  const status = await runGit(["status", "--porcelain"], { cwd: repo.repoDir });
  if (status.code !== 0 || status.stdout.trim() !== "") {
    return { status: "blocked", reason: "clone-unpushed" };
  }
  const options = await windowsCheckoutArgs(repo.repoDir, [runCommit, T]);
  const reset = await runGit([...options, "reset", "--hard", T], { cwd: repo.repoDir });
  if (reset.code !== 0) fail("git reset failed");
}

/** Reads a clone file (repo-relative path, `/` separators); undefined when missing. */
export async function readFile(
  repo: PrivateRepo,
  repoPath: string
): Promise<Uint8Array | undefined> {
  return readIfExists(path.join(repo.repoDir, ...repoPath.split("/")));
}

/** Lists files directly inside a clone directory; repo-relative `/` paths. */
export async function listFiles(
  repo: PrivateRepo,
  dirRepoPath: string
): Promise<string[]> {
  const abs =
    dirRepoPath === ""
      ? repo.repoDir
      : path.join(repo.repoDir, ...dirRepoPath.split("/"));
  let entries: Dirent[];
  try {
    entries = await fsp.readdir(abs, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const prefix = dirRepoPath === "" ? "" : `${dirRepoPath}/`;
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => prefix + entry.name);
}
