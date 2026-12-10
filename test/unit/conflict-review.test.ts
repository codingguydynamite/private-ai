import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { contentHash } from "../../src/core/hash";
import type {
	ConflictData,
	SyncPlan,
	WorkspaceLink,
} from "../../src/core/types";
import { ReviewUi } from "../../src/ui/review-ui";
import type { Services } from "../../src/ui/services";
import { tempDir } from "../helpers/temp";

interface Button {
	tooltip: string;
}
interface Row {
	item?: unknown;
}

const mocks = vi.hoisted(() => ({
	planAction: vi.fn(),
	openDocument: vi.fn(),
	showDocument: vi.fn(),
	showInformation: vi.fn(),
	showWarning: vi.fn(),
	showQuickPick: vi.fn(),
}));

vi.mock("vscode", () => ({
	ThemeIcon: class {},
	Uri: { file: (file: string) => file },
	window: {
		createQuickPick: () => {
			let trigger: (button: Button) => void;
			let accept: () => void;
			const pick = {
				buttons: [] as Button[],
				items: [] as Row[],
				selectedItems: [] as Row[],
				onDidHide() {},
				onDidTriggerButton: (listener: typeof trigger) => {
					trigger = listener;
				},
				onDidAccept: (listener: typeof accept) => {
					accept = listener;
				},
				show: () => {
					const action = mocks.planAction();
					if (action === "Select") {
						pick.selectedItems = pick.items;
						accept();
					} else {
						const button = pick.buttons.find(
							(entry) => entry.tooltip === action,
						);
						if (!button) throw new Error("Unrecognized action");
						trigger(button);
					}
				},
				dispose() {},
			};
			return pick;
		},
		showTextDocument: mocks.showDocument,
		showInformationMessage: mocks.showInformation,
		showWarningMessage: mocks.showWarning,
		showQuickPick: mocks.showQuickPick,
	},
	workspace: { openTextDocument: mocks.openDocument },
}));
vi.mock("../../src/ui/virtual-docs", () => ({ showDiff: vi.fn() }));

it.each([
	{ actions: ["Select"], outcome: "Apply" },
	{ actions: ["Select", "Cancel"], outcome: "Cancel" },
	{ actions: ["Apply"], outcome: "Apply" },
])(
	"cleans up the manual draft after $actions",
	async ({ actions, outcome }) => {
		vi.resetAllMocks();
		const storage = await tempDir();
		const root = await tempDir();
		const project: WorkspaceLink = {
			workspaceId: "project",
			workspaceUri: "file:///workspace",
			projectId: "main",
			linkedAt: "",
		};
		const services = { storage } as Services;
		const dest = "AGENTS.md";
		const workspaceFile = join(root, dest);
		await writeFile(workspaceFile, "mine\n");
		const conflict = {
			dest,
			kind: "content",
			local: Buffer.from("mine\n"),
			remote: Buffer.from("theirs\n"),
		} satisfies ConflictData;
		const plan: SyncPlan = {
			items: [
				{
					action: "CONFLICT",
					conflictKind: conflict.kind,
					dest,
					local: contentHash(conflict.local),
					remote: contentHash(conflict.remote),
					origin: project.projectId,
					needsDecision: true,
					warnings: [],
				},
			],
			massDeletion: false,
		};
		const conflicts = [conflict];
		if (outcome === "Cancel") {
			plan.items.push({ ...plan.items[0], dest: "CLAUDE.md" });
			conflicts.push({ ...conflict, dest: "CLAUDE.md" });
		}

		for (const action of actions) mocks.planAction.mockReturnValueOnce(action);
		mocks.showQuickPick.mockResolvedValue({ choice: "merged" });
		mocks.showWarning.mockResolvedValue("Keep editing");
		let draft = "";
		mocks.openDocument.mockImplementation(async (file: string) => {
			expect(await readFile(file, "utf8")).toMatch(/^<<<<<<< local/);
			draft = file;
			return { isDirty: false };
		});
		mocks.showInformation
			.mockResolvedValueOnce("Use this file")
			.mockImplementationOnce(async () => {
				await writeFile(draft, "resolved\n");
				return "Use this file";
			});

		const result = await new ReviewUi(services, root, project).review(
			plan,
			conflicts,
		);
		if (outcome === "Apply") {
			expect(result).toEqual([
				{
					dest,
					choice: "merged",
					mergedContent: Uint8Array.from(Buffer.from("resolved\n")),
				},
			]);
		} else {
			expect(result).toBeUndefined();
		}
		expect(mocks.planAction).toHaveBeenCalledTimes(actions.length);
		expect(mocks.showWarning).toHaveBeenCalledWith(
			expect.stringMatching(/conflict markers/i),
			"Keep editing",
		);
		await expect(
			readdir(join(storage, "pending", project.workspaceId)),
		).resolves.toEqual([]);
		await expect(readFile(workspaceFile, "utf8")).resolves.toBe("mine\n");
	},
);
