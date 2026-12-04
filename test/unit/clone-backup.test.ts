import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runGit } from "../../src/git/git";
import { PrivateRepo } from "../../src/git/private-repo";
import { tempDir } from "../helpers/temp";

async function dirtyClone() {
  const parent = await tempDir();
  const root = join(parent, "repo");
  const backup = join(parent, "backup");
  await mkdir(root);
  async function git(...args: string[]) {
    expect((await runGit(args, { cwd: root })).code).toBe(0);
  }
  const original = "instrukcja zespołu.md";
  const renamed = "nowa instrukcja.md";
  await git("init");
  await git("config", "core.quotepath", "true");
  await writeFile(join(root, original), "original");
  await git("add", "--", original);
  await git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "initial",
  );
  await git("mv", "--", original, renamed);
  await writeFile(join(root, "index-only.md"), "staged change");
  await git("add", "--", "index-only.md");
  await writeFile(join(root, "index-only.md"), "unstaged change");
  await writeFile(join(root, renamed), "working copy");
  await writeFile(join(root, "żółć.md"), "untracked");
  return { root, backup, original, renamed, repo: new PrivateRepo(root, "main") };
}

it("backs up renamed and untracked Unicode paths and restores the clone", async () => {
  const { root, backup, original, renamed, repo } = await dirtyClone();
  await writeFile(join(root, ".git", "info", "exclude"), original + "\n");
  await writeFile(join(root, original), "ignored replacement");
  await repo.backupAndDiscard(backup);
  expect(await readFile(join(backup, original), "utf8")).toBe("ignored replacement");
  expect(await readFile(join(backup, renamed), "utf8")).toBe("working copy");
  expect(await readFile(join(backup, "żółć.md"), "utf8")).toBe("untracked");
  expect(await readFile(join(root, original), "utf8")).toBe("original");
  expect(await runGit(["status", "--porcelain"], { cwd: root })).toMatchObject({ code: 0, stdout: "" });
  const metadata = (await readdir(backup)).find((name) => name.startsWith("restore-"));
  expect(metadata).toBeDefined();
  const patch = join(backup, metadata!, "index.patch");
  expect((await runGit(["apply", "--cached", patch], { cwd: root })).code).toBe(0);
  expect(await runGit(["show", ":index-only.md"], { cwd: root })).toMatchObject({
    code: 0,
    stdout: "staged change",
  });
});

it("preserves the index and working copy when the backup cannot be written", async () => {
  const { root, backup, renamed, repo } = await dirtyClone();
  await mkdir(join(backup, renamed), { recursive: true });
  const status = () => runGit(["status", "--porcelain=v1", "-z"], { cwd: root });
  const before = await status();
  await expect(repo.backupAndDiscard(backup)).rejects.toThrow();
  expect(await status()).toEqual(before);
  expect(await readFile(join(root, renamed), "utf8")).toBe("working copy");
});
