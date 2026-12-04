import { expect, it } from "vitest";
import { untrackCommand } from "../../src/ui/outside-sync-guide";

it("quotes a literal Git-root-relative path for both supported shells", () => {
  const dest = "packages/app/.claude/[test] O'Brien.md";
  expect(untrackCommand(dest, "powershell")).toBe(
    "git --literal-pathspecs rm --cached -- 'packages/app/.claude/[test] O''Brien.md'",
  );
  expect(untrackCommand(dest, "posix")).toBe(
    "git --literal-pathspecs rm --cached -- 'packages/app/.claude/[test] O'\\''Brien.md'",
  );
});

it("escapes PowerShell's typographic apostrophes", () => {
  expect(untrackCommand("dir/agent’s.md", "powershell")).toContain("'dir/agent’’s.md'");
});

it("rejects traversal and terminal control characters", () => {
  expect(() => untrackCommand("../outside", "posix")).toThrow();
  expect(() => untrackCommand("line\nbreak", "powershell")).toThrow();
});
