import { assert, expect, it, vi } from "vitest";
import { contentHash } from "../../src/core/hash";
import type {
	ConflictData,
	Decision,
	SyncPlan,
	WorkspaceLink,
} from "../../src/core/types";
import { ReviewUi } from "../../src/ui/review-ui";
import type { Services } from "../../src/ui/services";
import { tempDir } from "../helpers/temp";

interface Button {
	tooltip: string;
}
interface Item {
	item?: unknown;
}
const mocks = vi.hoisted(() => ({
	open: vi.fn<(options: { text: string }) => Promise<Decision | undefined>>(),
	quickPick: vi.fn(),
	diff: vi.fn(),
	planStep: vi.fn(),
}));
vi.mock("../../src/ui/conflict-editor", () => ({
	hasConflictEditor: () => true,
	openConflictEditor: mocks.open,
}));
vi.mock("../../src/ui/virtual-docs", () => ({ showDiff: mocks.diff }));
vi.mock("vscode", () => ({
	ThemeIcon: class {},
	window: {
		showQuickPick: mocks.quickPick,
		createQuickPick: () => {
			let accept: (button: Button) => void;
			const pick = {
				items: [] as Item[],
				buttons: [] as Button[],
				onDidHide() {},
				onDidAccept() {},
				dispose() {},
				onDidTriggerButton(listener: typeof accept) {
					accept = listener;
				},
				show: () => {
					mocks.planStep();
					const apply = pick.buttons.find(
						(button) => button.tooltip === "Apply",
					);
					assert.isDefined(apply);
					accept(apply);
				},
			};
			return pick;
		},
	},
}));

it("opens the selected conflict directly and syncs after the draft is accepted", async () => {
	const root = await tempDir();
	const storage = await tempDir();
	const dest = "AGENTS.md";
	const project: WorkspaceLink = {
		workspaceId: "p",
		workspaceUri: "file:///workspace",
		projectId: "main",
		linkedAt: "",
	};
	const conflict = {
		dest,
		kind: "content",
		local: Buffer.from("mine\n"),
		remote: Buffer.from("project\n"),
		segments: [
			{
				type: "conflict",
				local: "mine\n",
				base: "base\n",
				remote: "project\n",
			},
		],
	} satisfies ConflictData;
	const plan: SyncPlan = {
		massDeletion: false,
		items: [
			{
				dest,
				origin: "main",
				action: "CONFLICT",
				conflictKind: "content",
				warnings: [],
				needsDecision: true,
				local: contentHash(conflict.local),
				remote: contentHash(conflict.remote),
			},
		],
	};
	let resolve: (decision: Decision) => void = () => {};
	mocks.open.mockImplementation(
		() =>
			new Promise((finish) => {
				resolve = finish;
			}),
	);
	const pending = new ReviewUi(
		{ storage } as Services,
		root,
		project,
		dest,
	).review(plan, [conflict]);
	await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledOnce());
	expect(mocks.open.mock.calls[0][0].text).toMatch(
		/Your changes[\s\S]+Colleague's changes/,
	);
	expect(mocks.diff).not.toHaveBeenCalled();
	expect(mocks.quickPick).not.toHaveBeenCalled();
	expect(mocks.planStep).not.toHaveBeenCalled();
	const decision: Decision = {
		dest,
		choice: "merged",
		mergedContent: Buffer.from("resolved\n"),
	};
	resolve(decision);
	await expect(pending).resolves.toEqual([decision]);
	expect(mocks.planStep).not.toHaveBeenCalled();
});
