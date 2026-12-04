// Git runner. No `vscode` import — this file must stay portable.
// Hard rule 9: git is always started with spawn and an argument array, never a shell string.
// Hard rule 7: errors and logs never carry stderr, URLs with credentials, or API keys.

import { spawn } from "node:child_process";
import { GitError } from "../core/types";

/** Default per-command timeout; clone/fetch call sites pass 300 s. */
export const DEFAULT_TIMEOUT_MS = 60_000;

export interface RunGitOptions {
  cwd?: string;
  /** Timeout in milliseconds. Defaults to 60 s. */
  timeoutMs?: number;
}

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

/**
 * Runs `git args...` in `cwd`. Never throws on a non-zero exit — the code is returned.
 * Throws `GitError` only for a timeout (kind 'timeout') or a missing git binary
 * (kind 'not-installed'). `stderr` is captured but never embedded in error messages.
 */
export function runGit(args: string[], opts: RunGitOptions = {}): Promise<GitResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
    GIT_OPTIONAL_LOCKS: "0",
  };
  return new Promise<GitResult>((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      // Argument array, never a shell string.
      child = spawn("git", args, { cwd: opts.cwd, env });
    } catch {
      reject(new GitError("not-installed", "", "git binary not found"));
      return;
    }

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;

    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      settle(() => {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        reject(
          new GitError(
            "timeout",
            "",
            "Git waited for input: check SSH agent, host key, or commit signing"
          )
        );
      });
    }, timeoutMs);

    child.stdout?.on("data", (d: Buffer) => {
      stdout.push(d);
    });
    child.stderr?.on("data", (d: Buffer) => {
      stderr.push(d);
    });
    child.on("error", () => {
      // ENOENT (or the same failure on Windows) means the binary is missing.
      settle(() => reject(new GitError("not-installed", "", "git binary not found")));
    });
    child.on("close", (code) => {
      settle(() => resolve({ stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"), code: code ?? -1 }));
    });
  });
}

/**
 * Validates a remote URL: non-empty, does not start with '-',
 * no whitespace, no `user:password@` part. Accepted forms: `ssh://`, `https://`,
 * `git@host:path`, absolute local paths and `file://`. Returns the url when valid;
 * throws `GitError` (kind 'failed') otherwise.
 */
export function validateRemoteUrl(url: string): string {
  const fail = (): never => {
    throw new GitError("failed", "", "invalid remote URL");
  };
  if (url === "") return fail();
  if (url.startsWith("-")) return fail();
  // Any whitespace (ASCII or Unicode) is rejected.
  if (/[\p{White_Space}]/u.test(url)) return fail();
  // A `user:password@` part is anywhere before the host (also scp-style git@host).
  if (/[^\s/:@]+:[^\s/@]+@/.test(url)) return fail();
  if (
    url.startsWith("ssh://") ||
    url.startsWith("https://") ||
    url.startsWith("file://") ||
    /^git@[a-z0-9.-]+:/i.test(url)
  ) {
    return url;
  }
  // Absolute local paths: `/...`, `C:\...`, `C:/...` (any drive letter).
  if (/^\/[^/]/.test(url) || /^[a-zA-Z]:[\\/]/.test(url)) return url;
  return fail();
}

/**
 * Throws a `GitError` of kind `failed` with a generic message. Callers must
 * never embed stderr, URLs, or file content in the message (hard rule 7).
 */
export function fail(message: string): never {
  throw new GitError("failed", "", message);
}

/**
 * Scrubs text so it can be safely logged (hard rule 7). Replaces file paths,
 * `file://`, `https://` and `ssh://` URLs (credentials are swallowed with the
 * URL), and any remaining `user:password@host` host parts with `<url>`.
 */
export function redact(text: string): string {
  let out = text;
  // 1. Scheme URLs (https://, ssh://, file://, ...). Credentials, if any, are
  //    swallowed together with the URL.
  out = out.replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"'<>]+/g, "<url>");
  // 2. `user:password@host` tokens without a scheme (e.g. scp-style remotes
  //    left on a log line). Runs before the path rule so the path part of
  //    `user:pass@host/x.git` is swallowed here, not later.
  out = out.replace(/[^\s"'<>:]+:[^\s"'<>@/]+@[^\s"'<>]+/g, "<url>");
  // 3. Absolute paths: `/...` and Windows drive paths `C:\...`, `C:/...`.
  out = out.replace(/\/[^\s"'<>:]*[^\s"'<>]+|[A-Za-z]:[\\/][^\s"'<>]+/g, "<url>");
  return out;
}
