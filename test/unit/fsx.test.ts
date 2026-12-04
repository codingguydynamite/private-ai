import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as os from "node:os";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import {
  readIfExists,
  atomicWrite,
  removeIfExists,
  removeEmptyParents,
} from "../../src/core/fsx";

const exists = async (p: string): Promise<boolean> => {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
};

describe("fsx", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "pai-fsx-"));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  describe("readIfExists", () => {
    it("returns undefined for a missing file", async () => {
      expect(await readIfExists(path.join(dir, "nope.txt"))).toBeUndefined();
    });

    it("returns the bytes for an existing file", async () => {
      const p = path.join(dir, "a.txt");
      await fsp.writeFile(p, "hi");
      expect(new TextDecoder().decode(await readIfExists(p))).toBe("hi");
    });
  });

  describe("atomicWrite", () => {
    it("creates parent directories and writes the content", async () => {
      const p = path.join(dir, "a", "b", "c.txt");
      await atomicWrite(p, "hello");
      expect(new TextDecoder().decode(await fsp.readFile(p))).toBe("hello");
    });

    it("accepts raw bytes", async () => {
      const p = path.join(dir, "bin.bin");
      await atomicWrite(p, new Uint8Array([1, 2, 3]));
      expect(Array.from(await fsp.readFile(p))).toEqual([1, 2, 3]);
    });

    it("overwrites an existing file", async () => {
      const p = path.join(dir, "w.txt");
      await atomicWrite(p, "old");
      await atomicWrite(p, "new");
      expect(new TextDecoder().decode(await fsp.readFile(p))).toBe("new");
    });

    it("leaves no temp file behind", async () => {
      const p = path.join(dir, "sub", "c.txt");
      await atomicWrite(p, "data");
      const entries = await fsp.readdir(path.dirname(p));
      expect(entries).toEqual(["c.txt"]);
    });

    it("leaves no partial target when the write fails", async () => {
      // Writing through an existing directory path must fail.
      const sub = path.join(dir, "blocker");
      await fsp.mkdir(sub);
      await expect(atomicWrite(sub, "x")).rejects.toThrow();
      expect(await exists(sub)).toBe(true); // original dir untouched
      expect((await fsp.readdir(dir)).filter((f) => f.startsWith(".blocker"))).toHaveLength(0);
    });
  });

  describe("removeIfExists", () => {
    it("removes an existing file", async () => {
      const p = path.join(dir, "gone.txt");
      await fsp.writeFile(p, "x");
      await removeIfExists(p);
      expect(await exists(p)).toBe(false);
    });

    it("is a no-op for a missing file", async () => {
      await expect(removeIfExists(path.join(dir, "nope"))).resolves.toBeUndefined();
    });
  });

  describe("removeEmptyParents", () => {
    it("removes empty parents up to (not including) stopAt", async () => {
      const p = path.join(dir, "a", "b", "f.txt");
      await atomicWrite(p, "x");
      await fsp.rm(p);
      await removeEmptyParents(p, dir);
      expect(await exists(path.join(dir, "a", "b"))).toBe(false);
      expect(await exists(path.join(dir, "a"))).toBe(false);
      expect(await exists(dir)).toBe(true);
    });

    it("stops at the first non-empty parent", async () => {
      const keep = path.join(dir, "a", "keep.txt");
      const p = path.join(dir, "a", "b", "f.txt");
      await fsp.mkdir(path.dirname(keep), { recursive: true });
      await fsp.writeFile(keep, "keep");
      await atomicWrite(p, "x");
      await fsp.rm(p);
      await removeEmptyParents(p, dir);
      expect(await exists(path.join(dir, "a", "b"))).toBe(false);
      expect(await exists(path.join(dir, "a"))).toBe(true);
      expect(await exists(keep)).toBe(true);
    });

    it("does not remove stopAt even when empty", async () => {
      const p = path.join(dir, "x", "f.txt");
      await atomicWrite(p, "x");
      await fsp.rm(p);
      await removeEmptyParents(p, path.join(dir, "x"));
      expect(await exists(path.join(dir, "x"))).toBe(true);
    });

    it("is a no-op when the parent does not exist", async () => {
      await expect(
        removeEmptyParents(path.join(dir, "ghost", "f.txt"), dir)
      ).resolves.toBeUndefined();
    });
  });
});
