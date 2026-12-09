import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import type { ExtensionContext, InputBoxOptions } from "vscode";
import {
	createProfileAndPush,
	linkProject,
	unlinkProject,
} from "../../src/core/profile-ops";
import { StateStore } from "../../src/core/state";
import { SyncEngine } from "../../src/core/sync-engine";
import { runGit } from "../../src/git/git";
import { PrivateRepo } from "../../src/git/private-repo";
import { connectRepository } from "../../src/ui/connect-repository";
import type { Services } from "../../src/ui/services";
import { readSettings } from "../../src/ui/settings";
import { tempDir } from "../helpers/temp";

const ui = vi.hoisted(() => ({
	input: vi.fn(),
	warn: vi.fn(),
	info: vi.fn(),
	update: vi.fn(),
}));

vi.mock("vscode", () => ({
	ConfigurationTarget: { Global: 1 },
	ProgressLocation: { Notification: 15 },
	window: {
		showInputBox: ui.input,
		showWarningMessage: ui.warn,
		showInformationMessage: ui.info,
		withProgress: (
			_options: unknown,
			task: (progress: { report(): void }) => Promise<unknown>,
		) => task({ report() {} }),
	},
	workspace: { getConfiguration: () => ({ update: ui.update }) },
}));

afterEach(() => {
	vi.resetAllMocks();
	vi.unstubAllEnvs();
});

async function git(args: string[], cwd: string): Promise<string> {
	const result = await runGit(args, { cwd });
	expect(result.code, result.stderr).toBe(0);
	return result.stdout.trim();
}

async function emptyRepository() {
	const root = await tempDir();
	const storage = join(root, "storage");
	const bare = join(root, "private.git");
	const remote = pathToFileURL(bare).href;
	const branch = "team-config";
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "gitconfig"));
	await git(["config", "--global", "user.useConfigOnly", "true"], root);
	await git(["init", "--bare", "--initial-branch=main", bare], root);
	// Call the local Git transport directly so the test also runs without an MSYS shell.
	const localTransport =
		"ext::git %s " +
		bare.replaceAll("\\", "/").replaceAll("%", "%%").replaceAll(" ", "% ");
	await git(["config", "--global", "protocol.ext.allow", "always"], root);
	await git(
		["config", "--global", `url.${localTransport}.insteadOf`, remote],
		root,
	);
	const settings = {
		...readSettings({ get: (_name, fallback) => fallback }),
		branch,
	};
	const workspaceStateMap = new Map<string, unknown>();
	const ctx = {
		globalState: { get: () => undefined, update: async () => {} },
		workspaceState: {
			get: <T>(key: string): T | undefined =>
				workspaceStateMap.get(key) as T | undefined,
			update: async (key: string, value: unknown) => {
				if (value === undefined) workspaceStateMap.delete(key);
				else workspaceStateMap.set(key, value);
			},
		},
	} as unknown as ExtensionContext;
	const repo = new PrivateRepo(join(storage, "repo"), branch);
	const state = new StateStore(storage);
	const services = { ctx, storage, state, settings, repo } as Services;
	ui.input.mockImplementation(async (options: InputBoxOptions) => {
		if (options.title === "Connect Repository (1/2)") return remote;
		if (options.title === "Connect Repository (2/2)") return options.value;
		if (options.prompt?.includes("email")) return "developer@example.invalid";
		return "Private AI Developer";
	});
	return { root, storage, bare, remote, branch, repo, state, services };
}

it("connects an empty repository with a partial Git identity and publishes the project's first managed file", async () => {
	const { root, storage, bare, remote, branch, repo, state, services } =
		await emptyRepository();
	await git(["config", "--global", "user.name", "Existing Author"], root);
	expect(await git(["ls-remote", "--heads", "--", remote], root)).toBe("");

	await connectRepository(services);

	expect(ui.warn).not.toHaveBeenCalled();
	expect(await repo.preflight(remote)).toBeUndefined();
	expect(await git(["show", "-s", "--format=%an <%ae>", branch], bare)).toBe(
		"Existing Author <developer@example.invalid>",
	);
	expect(await git(["ls-tree", "--name-only", branch], bare)).toBe(
		".gitattributes\nprivate-ai.json",
	);

	await createProfileAndPush(
		storage,
		repo,
		remote,
		"project",
		"Team instructions",
	);
	const workspace = join(root, "workspace");
	await mkdir(workspace);
	const linked = await linkProject(
		storage,
		state,
		repo,
		pathToFileURL(workspace).href,
		"project",
		remote,
	);
	expect(linked.profileId).toBe("project");
	expect(
		await git(["show", `${branch}:profiles/project/profile.json`], bare),
	).toContain("Team instructions");
	expect(await readFile(join(repo.repoDir, "private-ai.json"), "utf8")).toBe(
		'{"version": 1}\n',
	);

	const dest = "AGENTS.md";
	await writeFile(join(workspace, dest), "Team instructions\n");
	const engine = new SyncEngine(
		state,
		repo,
		{ remote, storage, patterns: [dest], excludes: [] },
		{ review: async () => [] },
		() => false,
	);
	expect(await engine.sync(linked, "sync")).toMatchObject({ status: "synced" });
	expect(
		await git(["show", `${branch}:profiles/project/files/${dest}`], bare),
	).toBe("Team instructions");
	expect(await git(["log", "--reverse", "--format=%s", branch], bare)).toBe(
		[
			"pai: initialize repository",
			"pai: create profile project",
			"pai: sync project (1 file)",
		].join("\n"),
	);
}, 20_000);

it("reports a rejected first push and lets the user reconnect after gaining write access", async () => {
	const { root, bare, remote, branch, repo, services } =
		await emptyRepository();
	await git(["config", "--global", "user.name", "Existing Author"], root);
	await git(
		["config", "--global", "user.email", "developer@example.invalid"],
		root,
	);
	await git(["config", "receive.hideRefs", `refs/heads/${branch}`], bare);

	await connectRepository(services);

	expect(ui.warn).toHaveBeenCalledWith(
		expect.stringMatching(/first commit.*write access/i),
	);
	expect(ui.update).not.toHaveBeenCalled();
	expect(await repo.isCloned()).toBe(false);
	expect(await git(["for-each-ref", "refs/heads/"], bare)).toBe("");

	await git(["config", "--unset", "receive.hideRefs"], bare);
	await connectRepository(services);

	expect(await repo.preflight(remote)).toBeUndefined();
	expect(await git(["rev-list", "--count", branch], bare)).toBe("1");
}, 20_000);

it.each([
	{ change: "unchanged", action: "UPDATE_REPO" },
	{ change: "compatible", action: "MERGED" },
	{ change: "overlapping", action: "CONFLICT" },
])(
	"reuses the last synced file when relinking with $change remote content",
	async ({ change, action }) => {
		const { root, storage, bare, remote, branch, repo, state, services } =
			await emptyRepository();
		await connectRepository(services);
		const profile = "project";
		await createProfileAndPush(storage, repo, remote, profile, "");
		const workspace = join(root, "workspace");
		await mkdir(workspace);
		const workspaceUri = pathToFileURL(workspace).href;
		const linked = await linkProject(
			storage,
			state,
			repo,
			workspaceUri,
			profile,
			remote,
		);
		const dest = "AGENTS.md";
		const repoPath = `profiles/${profile}/files/${dest}`;
		const localFile = join(workspace, dest);
		const engine = new SyncEngine(
			state,
			repo,
			{ remote, storage, patterns: [dest], excludes: [] },
			{ review: async () => [] },
			() => false,
		);

		await writeFile(localFile, "Original heading\n\nTeam instructions\n");
		expect(await engine.sync(linked, "sync")).toMatchObject({
			status: "synced",
		});
		await unlinkProject(storage, state, linked, {
			source: async () => ({ remote, branch }),
		});
		expect(await state.listProjects()).toEqual([]);
		await writeFile(
			localFile,
			"Original heading\n\nTeam instructions\nAdd tests.\n",
		);
		if (change !== "unchanged") {
			const incoming =
				change === "compatible"
					? "Updated heading\n\nTeam instructions\n"
					: "Original heading\n\nTeam instructions\nRun lint.\n";
			await writeFile(join(repo.repoDir, repoPath), incoming);
			expect(
				await repo.commitPaths([repoPath], "colleague update"),
			).toBeTruthy();
			expect(await repo.push()).toBe("ok");
		}

		const relinked = await linkProject(
			storage,
			state,
			repo,
			workspaceUri,
			profile,
			remote,
		);
		const inspection = await engine.inspect(relinked);
		expect(inspection).toMatchObject({
			status: "ready",
			plan: { items: [{ dest, action }] },
		});
		if (action === "CONFLICT") {
			expect(inspection).toMatchObject({
				conflicts: [{ dest, kind: "content" }],
			});
			return;
		}
		expect(await engine.sync(relinked, "sync")).toMatchObject({
			status: "synced",
		});
		const expected = `${change === "compatible" ? "Updated" : "Original"} heading\n\nTeam instructions\nAdd tests.`;
		expect(await git(["show", `${branch}:${repoPath}`], bare)).toBe(expected);
		expect(await readFile(localFile, "utf8")).toBe(`${expected}\n`);
	},
	20_000,
);
