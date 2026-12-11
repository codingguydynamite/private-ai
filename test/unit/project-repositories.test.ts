import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import type { ExtensionContext, InputBoxOptions } from "vscode";
import { atomicWrite } from "../../src/core/fsx";
import { createProjectAndPush } from "../../src/core/project-ops";
import { saveConnection } from "../../src/core/project-storage";
import { runGit } from "../../src/git/git";
import { accessPath, loadAccess } from "../../src/mcp/access";
import { runTool } from "../../src/mcp/run-tool";
import { command } from "../../src/ui/commands";
import { connectRepository } from "../../src/ui/connect-repository";
import { services as projectServices } from "../../src/ui/services";
import { tempDir } from "../helpers/temp";

const ui = vi.hoisted(() => ({
	input: vi.fn(),
	pick: vi.fn(),
	warn: vi.fn(),
	info: vi.fn(),
	update: vi.fn(),
}));

vi.mock("vscode", () => ({
	ConfigurationTarget: { Global: 1 },
	ProgressLocation: { Notification: 15 },
	window: {
		showInputBox: ui.input,
		showQuickPick: ui.pick,
		showWarningMessage: ui.warn,
		showInformationMessage: ui.info,
		withProgress: (
			_options: unknown,
			task: (progress: { report(): void }) => Promise<unknown>,
		) => task({ report() {} }),
	},
	workspace: {
		textDocuments: [],
		getConfiguration: () => ({
			update: ui.update,
			get: (_name: string, fallback: unknown) => fallback,
		}),
	},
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

it("disconnects locally after the remote disappears and archives unpublished work", async () => {
	const root = await tempDir();
	const ctx = {
		globalStorageUri: { fsPath: join(root, "storage") },
	} as ExtensionContext;
	const uri = {
		fsPath: root,
		toString: () => pathToFileURL(root).href,
	} as import("vscode").Uri;
	const remote = pathToFileURL(join(root, "missing.git")).href;
	const { storage, repo } = await projectServices(ctx, uri);
	await saveConnection(storage, remote, "main");
	await git(["init", "--initial-branch=main", repo.repoDir], root);
	await git(["remote", "add", "origin", remote], repo.repoDir);
	await writeFile(join(repo.repoDir, "local.md"), "unpublished");
	const s = await projectServices(ctx, uri);
	const preflight = vi.spyOn(s.repo, "preflight");
	ui.warn.mockResolvedValueOnce(undefined).mockResolvedValueOnce("Disconnect");
	await command("disconnectRepository", s);
	expect(await repo.isCloned()).toBe(true);
	await command("disconnectRepository", s);
	expect(preflight).not.toHaveBeenCalled();
	expect(await repo.isCloned()).toBe(false);
	expect((await projectServices(ctx, uri)).settings.connectionId).toBeNull();
	const backups = join(storage, "backups", "_clone");
	const [backup] = await readdir(backups);
	expect(await readFile(join(backups, backup, "local.md"), "utf8")).toBe(
		"unpublished",
	);
});

it("syncs identical projects independently through two folder connections", async () => {
	const root = await tempDir();
	vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "gitconfig"));
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	await git(["config", "--global", "protocol.ext.allow", "always"], root);
	const ctx = {
		globalStorageUri: { fsPath: join(root, "storage") },
	} as ExtensionContext;
	const projects = [];
	for (const name of ["backend", "frontend"]) {
		const target = join(root, `${name}.git`);
		await git(["init", "--bare", "--initial-branch=main", target], root);
		const url = pathToFileURL(target).href;
		const transport = `ext::git %s ${target.replaceAll("\\", "/").replaceAll("%", "%%").replaceAll(" ", "% ")}`;
		await git(["config", "--global", `url.${transport}.insteadOf`, url], root);
		const rootPath = join(root, name);
		await mkdir(rootPath);
		const uri = {
			fsPath: rootPath,
			toString: () => pathToFileURL(rootPath).href,
		} as import("vscode").Uri;
		const fresh = await projectServices(ctx, uri);
		expect(fresh.settings.remote).toBe("");
		ui.input.mockImplementation(async (o: InputBoxOptions) =>
			o.title?.endsWith("(1/3)")
				? url
				: o.title?.endsWith("(2/3)")
					? "main"
					: o.title?.endsWith("(3/3)")
						? "default"
						: o.prompt?.includes("email")
							? "dev@example.invalid"
							: "Developer",
		);
		await connectRepository(fresh);
		const s = await projectServices(ctx, uri);
		expect(s.settings.remote).toBe(url);
		const [project] = await s.state.listWorkspaceLinks();
		expect(project).toMatchObject({
			projectId: "default",
			workspaceUri: uri.toString(),
		});
		expect(ui.pick).not.toHaveBeenCalled();
		await writeFile(join(rootPath, "AGENTS.md"), `${name}\n`);
		projects.push({ name, rootPath, target, s, project, uri });
	}
	await Promise.all(
		projects.map(async ({ name, rootPath, target, s, project }) => {
			expect(
				await s
					.engine(rootPath, { review: async () => [] })
					.sync(project, "sync"),
			).toMatchObject({ status: "synced" });
			expect(
				await git(["show", "main:projects/default/files/AGENTS.md"], target),
			).toBe(name);
			expect(await readFile(join(rootPath, "AGENTS.md"), "utf8")).toBe(
				`${name}\n`,
			);
		}),
	);
	const [a, b] = projects;
	for (const { s, project, rootPath } of projects) {
		await atomicWrite(
			await accessPath(s.storage, project.workspaceId),
			JSON.stringify({
				connectionId: s.settings.connectionId,
				workspaceId: project.workspaceId,
				linkedAt: project.linkedAt,
				projectId: project.projectId,
				root: rootPath,
				settings: s.settings,
			}),
		);
		expect(
			(await loadAccess(s.storage, project.workspaceId)).project.workspaceId,
		).toBe(project.workspaceId);
	}
	ui.warn.mockResolvedValue("Disconnect");
	await command("disconnectRepository", a.s);
	await expect(
		loadAccess(a.s.storage, a.project.workspaceId),
	).rejects.toThrow();
	expect(await a.s.repo.isCloned()).toBe(false);
	expect(await readFile(join(a.rootPath, "AGENTS.md"), "utf8")).toBe(
		"backend\n",
	);
	const reopened = await projectServices(ctx, b.uri);
	expect(
		(await loadAccess(reopened.storage, b.project.workspaceId)).project
			.workspaceId,
	).toBe(b.project.workspaceId);
	await writeFile(join(b.rootPath, "AGENTS.md"), "updated frontend\n");
	expect(
		await runTool(
			reopened.storage,
			b.project.workspaceId,
			"planSync",
			{},
			{ connectionId: b.s.settings.connectionId ?? undefined },
		),
	).toMatchObject({
		workspace: b.rootPath,
		changes: [{ dest: "AGENTS.md", action: "UPDATE_REPO" }],
	});
	expect(
		await reopened
			.engine(b.rootPath, { review: async () => [] })
			.sync(b.project, "sync"),
	).toMatchObject({ status: "synced" });
	expect(
		await git(["show", "main:projects/default/files/AGENTS.md"], b.target),
	).toBe("updated frontend");
}, 40000);

it("offers projects only on connection and preserves or switches the link on reconnect", async () => {
	const root = await tempDir();
	vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "gitconfig"));
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	const bare = join(root, "private.git");
	await git(["init", "--bare", "--initial-branch=main", bare], root);
	const url = pathToFileURL(bare).href;
	const transport = `ext::git %s ${bare.replaceAll("\\", "/").replaceAll("%", "%%").replaceAll(" ", "% ")}`;
	await git(["config", "--global", "protocol.ext.allow", "always"], root);
	await git(["config", "--global", `url.${transport}.insteadOf`, url], root);
	const ctx = {
		globalStorageUri: { fsPath: join(root, "storage") },
	} as ExtensionContext;
	const uri = {
		fsPath: root,
		toString: () => pathToFileURL(root).href,
	} as import("vscode").Uri;
	const current = () => projectServices(ctx, uri);
	ui.input.mockImplementation(async (o: InputBoxOptions) => {
		if (o.title?.endsWith("(1/3)")) return url;
		if (o.title?.endsWith("(2/3)")) return "team";
		if (o.title?.endsWith("(3/3)")) return "alpha";
		return o.prompt?.includes("email") ? "dev@example.invalid" : "Developer";
	});
	await connectRepository(await current());
	const s = await current();
	const [first] = await s.state.listWorkspaceLinks();
	expect(first.projectId).toBe("alpha");
	await createProjectAndPush(s.storage, s.repo, url, "beta", "");
	ui.input.mockClear();
	await connectRepository(s);
	expect(ui.input).not.toHaveBeenCalled();
	ui.warn.mockResolvedValue("Disconnect");
	await command("disconnectRepository", s);
	ui.pick
		.mockResolvedValueOnce({ branch: "team" })
		.mockImplementationOnce(async () => {
			await writeFile(join(s.repo.repoDir, "local.md"), "unpublished");
			return "beta";
		});
	await expect(connectRepository(await current())).rejects.toMatchObject({
		reason: "clone-dirty",
	});
	expect(await s.state.listWorkspaceLinks()).toEqual([first]);
	for (const id of ["alpha", "beta"]) {
		await command("disconnectRepository", await current());
		ui.pick.mockResolvedValueOnce({ branch: "team" }).mockResolvedValueOnce(id);
		await connectRepository(await current());
		expect(ui.pick).toHaveBeenLastCalledWith(
			["alpha", "beta"],
			expect.objectContaining({ title: "Connect Repository (3/3)" }),
		);
		const links = await s.state.listWorkspaceLinks();
		expect(links).toEqual([
			id === "alpha" ? first : expect.objectContaining({ projectId: id }),
		]);
	}
	expect(await git(["rev-list", "--count", "team"], bare)).toBe("3");
}, 40000);
