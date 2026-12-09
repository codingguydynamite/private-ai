// Isolation regression test: two fake "windows" (workspace URIs) connect to
// different repos and sync independently without interference.

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { createProfileAndPush, linkProject } from "../../src/core/profile-ops";
import { StateStore } from "../../src/core/state";
import { workspaceRoot } from "../../src/core/workspace-paths";
import { runGit } from "../../src/git/git";
import { PrivateRepo } from "../../src/git/private-repo";
import { tempDir } from "../helpers/temp";

async function git(args: string[], cwd: string): Promise<string> {
	const result = await runGit(args, { cwd });
	expect(result.code, result.stderr).toBe(0);
	return result.stdout.trim();
}

async function setupRemote(root: string, name: string) {
	const bare = join(root, `${name}.git`);
	const remote = pathToFileURL(bare).href;
	await git(["init", "--bare", "--initial-branch=main", bare], root);
	const transport =
		"ext::git %s " +
		bare.replaceAll("\\", "/").replaceAll("%", "%%").replaceAll(" ", "% ");
	await git(["config", "--global", "protocol.ext.allow", "always"], root);
	await git(["config", "--global", `url.${transport}.insteadOf`, remote], root);
	return { bare, remote };
}

afterEach(() => {
	vi.unstubAllEnvs();
});

it("two workspaces connect to different repos and keep independent state", async () => {
	const root = await tempDir();
	const storage = join(root, "storage");
	const branch = "team-config";
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "gitconfig"));
	vi.stubEnv("GIT_AUTHOR_NAME", "Test");
	vi.stubEnv("GIT_AUTHOR_EMAIL", "test@example.invalid");
	vi.stubEnv("GIT_COMMITTER_NAME", "Test");
	vi.stubEnv("GIT_COMMITTER_EMAIL", "test@example.invalid");
	await git(["config", "--global", "user.useConfigOnly", "true"], root);

	const repo1 = await setupRemote(root, "repo1");
	const repo2 = await setupRemote(root, "repo2");
	const identity = { name: "Test", email: "test@example.invalid" };

	// Workspace 1 connects to repo1.
	const ws1Uri = "file:///workspace/project1";
	const ws1Root = workspaceRoot(storage, ws1Uri);
	const ws1Repo = new PrivateRepo(join(ws1Root, "repo"), branch);
	const ws1State = new StateStore(ws1Root);
	await ws1Repo.connect(repo1.remote, identity, false);
	await createProfileAndPush(
		ws1Root,
		ws1Repo,
		repo1.remote,
		"profile1",
		"Team 1",
	);
	await linkProject(
		ws1Root,
		ws1State,
		ws1Repo,
		ws1Uri,
		"profile1",
		repo1.remote,
	);

	// Workspace 2 connects to repo2.
	const ws2Uri = "file:///workspace/project2";
	const ws2Root = workspaceRoot(storage, ws2Uri);
	const ws2Repo = new PrivateRepo(join(ws2Root, "repo"), branch);
	const ws2State = new StateStore(ws2Root);
	await ws2Repo.connect(repo2.remote, identity, false);
	await createProfileAndPush(
		ws2Root,
		ws2Repo,
		repo2.remote,
		"profile2",
		"Team 2",
	);
	await linkProject(
		ws2Root,
		ws2State,
		ws2Repo,
		ws2Uri,
		"profile2",
		repo2.remote,
	);

	// The two workspaces keep independent project links.
	const ws1Projects = await ws1State.listProjects();
	const ws2Projects = await ws2State.listProjects();
	expect(ws1Projects).toHaveLength(1);
	expect(ws1Projects[0].workspaceUri).toBe(ws1Uri);
	expect(ws2Projects).toHaveLength(1);
	expect(ws2Projects[0].workspaceUri).toBe(ws2Uri);

	// The two clones point at different remotes.
	const origin1 = await git(
		["config", "--get", "remote.origin.url"],
		join(ws1Root, "repo"),
	);
	const origin2 = await git(
		["config", "--get", "remote.origin.url"],
		join(ws2Root, "repo"),
	);
	expect(origin1).toContain("repo1.git");
	expect(origin2).toContain("repo2.git");
}, 60_000);

it("different workspace URIs map to different workspace roots", () => {
	const base = join("storage");
	const a = workspaceRoot(base, "file:///workspace/projectA");
	const b = workspaceRoot(base, "file:///workspace/projectB");
	expect(a).not.toBe(b);
	expect(a).toContain("workspaces");
	expect(b).toContain("workspaces");
});
