import { describe, it, expect, vi } from "vitest";
import * as path from "node:path";
import {
  validateDestPath,
  resolveInside,
  toPosix,
  hasCaseCollision,
} from "../../src/core/paths";
import { PathError } from "../../src/core/types";

const filesystem = vi.hoisted(() => ({ lstat: vi.fn(), realpath: vi.fn() }));
vi.mock("node:fs/promises", () => filesystem);

describe("validateDestPath", () => {
  const bad: Array<[string, string]> = [
    ["dotdot segment", "../x"],
    ["absolute", "/abs"],
    ["drive letter", "C:\\x"],
    ["backslash", "a\\b"],
    ["empty segment", "a//b"],
    [".git segment", ".git/config"],
    [".git any case", ".GIT/x"],
    ["reserved name", "CON.md"],
    ["trailing dot", "a./b"],
    ["trailing space", "foo /b"],
    ["empty string", ""],
    ["reserved no extension", "nul"],
  ];

  for (const [name, input] of bad) {
    it(`rejects ${name}`, () => {
      expect(() => validateDestPath(input)).toThrow(PathError);
    });
  }

  it("rejects a path containing a NUL byte", () => {
    const input = "a" + String.fromCharCode(0) + "b";
    expect(() => validateDestPath(input)).toThrow(PathError);
  });

  it("accepts a valid nested path and returns it unchanged", () => {
    expect(validateDestPath("a/b/c.txt")).toBe("a/b/c.txt");
  });
});

describe("toPosix", () => {
  it("converts backslashes to forward slashes", () => {
    expect(toPosix("a\\b\\c")).toBe("a/b/c");
  });
});

describe("hasCaseCollision", () => {
  it("detects a case-only collision", () => {
    const hit = hasCaseCollision(["Agents.md", "AGENTS.md"]);
    expect(hit).toContain("Agents.md");
    expect(hit).toContain("AGENTS.md");
  });

  it("returns nothing when there is no collision", () => {
    expect(hasCaseCollision(["a.md", "b.md"])).toEqual([]);
  });
});

describe("resolveInside", () => {
  const root = path.resolve("workspace");

  it("resolves a new nested path under an existing workspace", async () => {
    filesystem.lstat.mockImplementation(async (file: string) => {
      if (file !== root) throw Object.assign(new Error("Missing file"), { code: "ENOENT" });
    });
    filesystem.realpath.mockImplementation(async (file: string) => file);
    await expect(resolveInside(root, "a/b/c.txt")).resolves.toBe(path.join(root, "a", "b", "c.txt"));
  });

  it("rejects a symlinked parent even when its destination does not exist yet", async () => {
    const link = path.join(root, "link");
    filesystem.lstat.mockImplementation(async (file: string) => {
      if (file !== link) throw Object.assign(new Error("Missing file"), { code: "ENOENT" });
    });
    filesystem.realpath.mockImplementation(async (file: string) => file === link ? path.resolve("outside") : file);
    await expect(resolveInside(root, "link/new.txt")).rejects.toThrow(/outside the root/);
  });

  it("rejects a symlink at the target even when it points inside the workspace", async () => {
    filesystem.lstat.mockResolvedValue({ isSymbolicLink: () => true });
    filesystem.realpath.mockImplementation(async (file: string) => file);
    await expect(resolveInside(root, "linked.txt")).rejects.toThrow(/target is a symbolic link/);
  });
});
