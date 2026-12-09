import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { updateBlock } from "../../src/core/ignore";
import { StateStore } from "../../src/core/state";
import { runGit } from "../../src/git/git";
import { command } from "../../src/ui/commands";
import type { Services } from "../../src/ui/services";
import { tempDir } from "../helpers/temp";

const mocks = vi.hoisted(() => ({ warn: vi.fn(), folder: vi.fn() }));

vi.mock("vscode", () => ({ window: { showWarningMessage: mocks.warn } }));
vi.mock("../../src/ui/services", () => ({ folder: mocks.folder }));

it.each([
	{
		ignoreTarget: "gitignore",
		choice: "Keep Ignored by Git",
		linked: false,
		ignored: true,
	},
	{
		ignoreTarget: "gitignore",
		choice: "Allow Git to Track",
		linked: false,
		ignored: false,
	},
	{ ignoreTarget: "gitignore", choice: undefined, linked: true, ignored: true },
	{
		ignoreTarget: "none",
		choice: "Unlink Project",
		linked: false,
		ignored: true,
	},
] as const)(
	"applies the unlink choice $choice with ignore target $ignoreTarget",
	async ({ ignoreTarget, choice, linked, ignored }) => {
		const root = await tempDir();
		const workspace = join(root, "workspace");
		const storage = join(root, "storage");
		await mkdir(workspace);
		expect((await runGit(["init", "--quiet"], { cwd: workspace })).code).toBe(
			0,
		);

		const uri = pathToFileURL(workspace);
		const state = new StateStore(storage);
		const id = state.projectIdFor(uri.href);
		await state.saveProject({
			id,
			workspaceUri: uri.href,
			profileId: "team",
			linkedAt: new Date().toISOString(),
		});
		await state.writeBaseline({
			version: 1,
			projectId: id,
			profileId: "team",
			baseCommit: null,
			files: {},
		});
		const aiFile = join(workspace, "AGENTS.md");
		const instructions = "Team instructions\n";
		const ignoreFile = join(workspace, ".gitignore");
		const userRules = "/local.log\n";
		const managedRules = updateBlock(userRules, ["/AGENTS.md"]);
		await Promise.all([
			writeFile(aiFile, instructions),
			writeFile(ignoreFile, managedRules),
		]);
		mocks.folder.mockResolvedValue({
			uri: { fsPath: workspace, toString: () => uri.href },
		});
		mocks.warn.mockImplementation((_message, _options, ...buttons: string[]) =>
			Promise.resolve(choice && buttons.includes(choice) ? choice : undefined),
		);

		await command("unlinkProject", {
			uri: { fsPath: workspace, toString: () => uri.href },
			state,
			storage,
			settings: { ignoreTarget },
		} as Services);

		const buttons =
			ignoreTarget === "none"
				? ["Unlink Project"]
				: ["Keep Ignored by Git", "Allow Git to Track"];
		expect(mocks.warn).toHaveBeenLastCalledWith(
			"Unlink this project from Private AI?",
			expect.objectContaining({
				modal: true,
				detail: expect.stringContaining("All your files stay in place."),
			}),
			...buttons,
		);
		expect(
			(await state.listProjects()).some((project) => project.id === id),
		).toBe(linked);
		expect(await readFile(aiFile, "utf8")).toBe(instructions);
		expect(await readFile(ignoreFile, "utf8")).toBe(
			ignored ? managedRules : userRules,
		);
	},
);
