import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { clearPending, readResolved, writePending } from "../../src/core/pending";
import { tempDir } from "../helpers/temp";

it.each(["<<<<<<< local\r\n", "text\n>>>>>>> remote", "text\r<<<<<<< local"])(
  "rejects an unresolved conflict marker at the start of a line",
  async (text) => {
    const dir = await tempDir();
    await writePending(dir, "AGENTS.md", text);
    await expect(readResolved(dir, "AGENTS.md")).rejects.toThrow(/conflict markers/i);
  },
);

it("rejects invalid JSON and returns the exact bytes of a valid saved resolution", async () => {
  const dir = await tempDir();
  const dest = ".claude/settings.JSON";
  const file = await writePending(dir, dest, "{ invalid");
  await expect(readResolved(dir, dest)).rejects.toThrow(/invalid JSON/i);

  const resolved = '{\r\n  "enabled": true\r\n}\r\n';
  await writeFile(file, resolved);
  expect(Buffer.from(await readResolved(dir, dest))).toEqual(Buffer.from(resolved));
});

it("preserves a draft when the same conflict is reopened", async () => {
  const dir = await tempDir();
  const file = await writePending(dir, "AGENTS.md", "first draft\n");
  await writeFile(file, "manual edits\n");
  await expect(writePending(dir, "AGENTS.md", "second draft\n")).resolves.toBe(file);
  await expect(readFile(file, "utf8")).resolves.toBe("manual edits\n");
});

it("removes only the pending run directory and tolerates repeated cleanup", async () => {
  const root = await tempDir();
  const run = join(root, "run");
  await mkdir(join(root, "other-run"));
  await writePending(run, ".claude/settings.json", "{}\n");
  await clearPending(run);
  await clearPending(run);
  await expect(readdir(root)).resolves.toEqual(["other-run"]);
});

it("rejects destinations escaping the pending directory", async () => {
  const root = await tempDir();
  const run = join(root, "run");
  await expect(writePending(run, "../escape", "text")).rejects.toThrow();
  await expect(readdir(root)).resolves.toEqual([]);
});
