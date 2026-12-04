import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as os from "node:os";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";

import { StateStore } from "../../src/core/state";
import type { Baseline, Project } from "../../src/core/types";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function makeProject(id: string): Project {
  return {
    id,
    workspaceUri: "file:///work/" + id,
    profileId: "default",
    linkedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("StateStore", () => {
  let root: string;
  let store: StateStore;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "state-store-"));
    store = new StateStore(root);
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  describe("projectIdFor", () => {
    it("returns the first 12 hex chars of the sha256 of the URI", () => {
      expect(store.projectIdFor("file:///work/a")).toBe(sha("file:///work/a").slice(0, 12));
      expect(store.projectIdFor("file:///work/a")).toMatch(/^[0-9a-f]{12}$/);
    });
  });

  describe("projects", () => {
    it("round-trips a project through save and list", async () => {
      await store.saveProject(makeProject("p1"));
      await store.saveProject(makeProject("p2"));
      const list = await store.listProjects();
      expect(list).toHaveLength(2);
      expect(list.find((p) => p.id === "p1")).toEqual(makeProject("p1"));
      expect(list.find((p) => p.id === "p2")).toEqual(makeProject("p2"));
    });

    it("saveProject overwrites an existing entry with the same id", async () => {
      await store.saveProject(makeProject("p1"));
      const updated = { ...makeProject("p1"), profileId: "other" };
      await store.saveProject(updated);
      const list = await store.listProjects();
      expect(list).toHaveLength(1);
      expect(list[0].profileId).toBe("other");
    });

    it("removeProject deletes the entry and its baseline file", async () => {
      const id = store.projectIdFor("file:///work/gone");
      await store.saveProject(makeProject(id));
      await store.writeBaseline({
        version: 1,
        projectId: id,
        profileId: "default",
        baseCommit: null,
        files: {},
      });
      await store.removeProject(id);
      expect(await store.listProjects()).toEqual([]);
      await expect(
        fsp.access(path.join(root, "state", "baseline", `${id}.json`))
      ).rejects.toThrow();
    });

    it("returns an empty list when projects.json is missing", async () => {
      expect(await store.listProjects()).toEqual([]);
    });

    it("treats corrupt projects.json as missing and renames it", async () => {
      const p = path.join(root, "state", "projects.json");
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(p, "{ not json");
      expect(await store.listProjects()).toEqual([]);
      await expect(fsp.access(p)).rejects.toThrow();
      const siblings = await fsp.readdir(path.dirname(p));
      expect(
        siblings.some((f) => f.startsWith("projects.json.corrupt-"))
      ).toBe(true);
    });
  });

  describe("baselines", () => {
    it("round-trips a baseline", async () => {
      const id = "abc123abc123";
      const baseline: Baseline = {
        version: 1,
        projectId: id,
        profileId: "default",
        baseCommit: sha("commit"),
        files: {
          "AGENTS.md": { hash: sha("content"), origin: "default" },
        },
      };
      await store.writeBaseline(baseline);
      await expect(store.readBaseline(id)).resolves.toEqual(baseline);
    });

    it("returns an empty baseline for a missing file", async () => {
      const id = store.projectIdFor("file:///work/none");
      await store.saveProject(makeProject(id));
      const baseline = await store.readBaseline(id);
      expect(baseline).toEqual({
        version: 1,
        projectId: id,
        profileId: "default",
        baseCommit: null,
        files: {},
      });
    });

    it("rejects a baseline with an invalid dest path as corrupt", async () => {
      const id = "bad000bad000";
      const p = path.join(root, "state", "baseline", `${id}.json`);
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(
        p,
        JSON.stringify({
          version: 1,
          projectId: id,
          profileId: "default",
          baseCommit: null,
          files: { "../x": { hash: sha("x"), origin: "default" } },
        })
      );
      const baseline = await store.readBaseline(id);
      expect(baseline.files).toEqual({});
      await expect(fsp.access(p)).rejects.toThrow();
      const siblings = await fsp.readdir(path.dirname(p));
      expect(siblings.some((f) => f.startsWith(`${id}.json.corrupt-`))).toBe(true);
    });

    it("treats corrupt baseline JSON as missing and renames it", async () => {
      const id = "abc123abc123";
      const p = path.join(root, "state", "baseline", `${id}.json`);
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(p, "garbage");
      const baseline = await store.readBaseline(id);
      expect(baseline.files).toEqual({});
      expect(baseline.projectId).toBe(id);
      await expect(fsp.access(p)).rejects.toThrow();
    });

    it("writeBaseline validates dest paths before writing", async () => {
      await expect(
        store.writeBaseline({
          version: 1,
          projectId: "abc123abc123",
          profileId: "default",
          baseCommit: null,
          files: { "../x": { hash: sha("x"), origin: "default" } },
        })
      ).rejects.toThrow();
    });
  });

  it("only retrieves a detached baseline for the same project, profile, remote and branch", async () => {
    const project = makeProject(store.projectIdFor("file:///work/project"));
    const source = { remote: "private.git", branch: "main" };
    const baseline: Baseline = {
      version: 1,
      projectId: project.id,
      profileId: project.profileId,
      baseCommit: "a".repeat(40),
      files: { "AGENTS.md": { hash: sha("instructions"), origin: project.profileId } },
    };

    await store.saveDetachedBaseline(baseline, source);
    await expect(store.readDetachedBaseline(project, source)).resolves.toEqual(baseline);
    await expect(store.readDetachedBaseline(makeProject(store.projectIdFor("file:///work/other")), source)).resolves.toBeUndefined();
    await expect(store.readDetachedBaseline({ ...project, profileId: "other" }, source)).resolves.toBeUndefined();
    await expect(store.readDetachedBaseline(project, { ...source, remote: "other.git" })).resolves.toBeUndefined();
    await expect(store.readDetachedBaseline(project, { ...source, branch: "other" })).resolves.toBeUndefined();
  });

  describe("blobs", () => {
    it("round-trips a blob by its content hash", async () => {
      const bytes = new TextEncoder().encode("base content");
      const hash = await store.putBlob(bytes);
      expect(hash).toBe(sha("base content"));
      const readBack = await store.getBlob(hash);
      expect(readBack).toEqual(bytes);
    });

    it("putBlob is idempotent for existing content", async () => {
      const bytes = new TextEncoder().encode("same");
      const h1 = await store.putBlob(bytes);
      const h2 = await store.putBlob(new TextEncoder().encode("same"));
      expect(h1).toBe(h2);
    });

    it("getBlob returns undefined for a missing hash", async () => {
      expect(await store.getBlob(sha("never-stored"))).toBeUndefined();
    });
  });
});
