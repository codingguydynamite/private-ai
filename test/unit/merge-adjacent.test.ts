import { expect, it, vi } from "vitest";
import { mergeDisjointRanges } from "../../src/core/merge-ranges";
import { runGit } from "../../src/git/git";

vi.mock("../../src/git/git", () => ({ runGit: vi.fn() }));

const base = "before\nfirst\nsecond\nafter\n";

it.each([
  {
    name: "replacements of adjacent lines",
    local: "before\nFIRST\nsecond\nafter\n",
    remote: "before\nfirst\nSECOND\nafter\n",
    localDiff: "@@ -2 +2 @@\n",
    remoteDiff: "@@ -3 +3 @@\n",
    expected: "before\nFIRST\nSECOND\nafter\n",
  },
  {
    name: "an insertion between the two edited lines",
    local: "before\nFIRST\nSECOND\nafter\n",
    remote: "before\nfirst\nadded\nsecond\nafter\n",
    localDiff: "@@ -2,2 +2,2 @@\n",
    remoteDiff: "@@ -2,0 +3 @@\n",
    expected: undefined,
  },
  {
    name: "an insertion after a replacement",
    local: "before\nFIRST\nsecond\nafter\n",
    remote: "before\nfirst\nadded\nsecond\nafter\n",
    localDiff: "@@ -2 +2 @@\n",
    remoteDiff: "@@ -2,0 +3 @@\n",
    expected: "before\nFIRST\nadded\nsecond\nafter\n",
  },
  {
    name: "an insertion before a replacement",
    local: "before\nfirst\nSECOND\nafter\n",
    remote: "before\nfirst\nadded\nsecond\nafter\n",
    localDiff: "@@ -3 +3 @@\n",
    remoteDiff: "@@ -2,0 +3 @@\n",
    expected: "before\nfirst\nadded\nSECOND\nafter\n",
  },
  {
    name: "different replacements of one line",
    local: "before\nFIRST\nsecond\nafter\n",
    remote: "before\nother first\nsecond\nafter\n",
    localDiff: "@@ -2 +2 @@\n",
    remoteDiff: "@@ -2 +2 @@\n",
    expected: undefined,
  },
  {
    name: "different insertions at the same position",
    local: "before\nfirst\nlocal\nsecond\nafter\n",
    remote: "before\nfirst\nremote\nsecond\nafter\n",
    localDiff: "@@ -2,0 +3 @@\n",
    remoteDiff: "@@ -2,0 +3 @@\n",
    expected: undefined,
  },
])("merges only disjoint changes for $name", async ({ local, remote, localDiff, remoteDiff, expected }) => {
  vi.mocked(runGit).mockImplementation(async (args) => ({
    code: 1, stdout: args.at(-1) === "local" ? localDiff : remoteDiff, stderr: "",
  }));
  expect(await mergeDisjointRanges("", base, local, remote)).toBe(expected);
});
