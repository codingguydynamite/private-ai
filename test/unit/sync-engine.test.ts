import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { contentHash } from "../../src/core/hash";
import { StateStore } from "../../src/core/state";
import { SyncEngine } from "../../src/core/sync-engine";
import { snapshot } from "../../src/core/sync-snapshot";
import type { PlanItem, WorkspaceLink } from "../../src/core/types";
import { PrivateRepo } from "../../src/git/private-repo";
import { tempDir } from "../helpers/temp";

vi.mock("../../src/core/sync-snapshot", () => ({ snapshot: vi.fn() }));

it.each([
	{ incoming: false, status: "up-to-date" },
	{ incoming: true, status: "pulled" },
])(
	"reports $status with a skipped conflict when incoming = $incoming",
	async ({ incoming, status }) => {
		const dir = await tempDir();
		const root = join(dir, "workspace");
		const storage = join(dir, "storage");
		await Promise.all([mkdir(root), mkdir(storage)]);
		const state = new StateStore(storage);
		const workspaceUri = pathToFileURL(root).href;
		const project: WorkspaceLink = {
			workspaceId: state.workspaceIdFor(workspaceUri),
			workspaceUri,
			projectId: "main",
			linkedAt: new Date().toISOString(),
		};
		const repo = new PrivateRepo(join(dir, "repo"), "main");
		vi.spyOn(repo, "preflight").mockResolvedValue(undefined);
		vi.spyOn(repo, "fetchAndFastForward").mockResolvedValue("tip");
		const push = vi.spyOn(repo, "push").mockResolvedValue("ok");
		const conflict = "text.txt";
		const items: PlanItem[] = [
			{
				dest: conflict,
				action: "CONFLICT",
				conflictKind: "content",
				needsDecision: true,
				origin: "main",
				warnings: [],
			},
		];
		const bytes = Buffer.from("Incoming changes\n");
		const remote = new Map<
			string,
			{ bytes: Uint8Array; hash: string; binary: boolean; origin: string }
		>();
		if (incoming) {
			items.push({
				dest: "WORKFLOW.md",
				action: "ADD_TO_WORKSPACE",
				needsDecision: false,
				origin: "main",
				warnings: [],
			});
			remote.set("WORKFLOW.md", {
				bytes,
				hash: contentHash(bytes),
				binary: false,
				origin: "main",
			});
		}
		vi.mocked(snapshot).mockResolvedValueOnce({
			plan: { items, massDeletion: false },
			conflicts: [],
			remote,
			merged: new Map(),
			skipReasons: new Map(),
		});
		const engine = new SyncEngine(
			state,
			repo,
			{ remote: dir, storage, patterns: [], excludes: [] },
			{ review: async () => [{ dest: conflict, choice: "skip" }] },
			() => false,
		);
		expect(await engine.sync(project, "sync")).toMatchObject({
			status,
			skipped: [conflict],
		});
		expect(push).not.toHaveBeenCalled();
		const file = readFile(join(root, "WORKFLOW.md"), "utf8");
		if (incoming) await expect(file).resolves.toBe(bytes.toString());
		else await expect(file).rejects.toMatchObject({ code: "ENOENT" });
	},
);
