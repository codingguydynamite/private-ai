import { readFile, writeFile } from "node:fs/promises";
import { assert, expect, it, vi } from "vitest";
import type { ExtensionContext, TextDocument } from "vscode";
import { validateResolution } from "../../src/core/pending";
import {
	conflictBlocks,
	renderConflictDraft,
} from "../../src/ui/conflict-blocks";
import {
	installConflictEditor,
	openConflictEditor,
} from "../../src/ui/conflict-editor";
import { tempDir } from "../helpers/temp";

const mocks = vi.hoisted(() => ({
	editor: undefined as unknown,
	command: vi.fn(),
	provider: vi.fn(),
	comparison: vi.fn(),
	close: vi.fn(),
	open: vi.fn(),
	show: vi.fn(),
	warn: vi.fn(),
	tabs: [] as unknown[],
}));
vi.mock("../../src/ui/conflict-comparison", () => ({
	ConflictComparison: class {
		show = mocks.comparison;
		contains = () => false;
		async showResult() {}
		async close() {}
	},
}));
vi.mock("vscode", () => ({
	Uri: { file: (file: string) => file },
	EventEmitter: class {
		event() {}
		fire() {}
	},
	ThemeColor: class {},
	StatusBarAlignment: { Right: 1 },
	TextEditorRevealType: { InCenterIfOutsideViewport: 0 },
	TabInputText: class {
		constructor(readonly uri: string) {}
	},
	Range: class {
		constructor(
			readonly start: { offset: number },
			readonly end: { offset: number },
		) {}
	},
	Selection: class {
		constructor(
			readonly anchor: unknown,
			readonly active: unknown,
		) {}
	},
	CodeLens: class {
		constructor(
			_range: unknown,
			readonly command: unknown,
		) {}
	},
	window: {
		createTextEditorDecorationType: () => ({}),
		createStatusBarItem: () => ({ show() {}, hide() {} }),
		onDidChangeActiveTextEditor: () => ({}),
		onDidChangeVisibleTextEditors: () => ({}),
		get visibleTextEditors() {
			return mocks.editor ? [mocks.editor] : [];
		},
		showTextDocument: mocks.show,
		showWarningMessage: mocks.warn,
		tabGroups: {
			get all() {
				return [{ tabs: mocks.tabs }];
			},
			close: mocks.close,
			onDidChangeTabs: () => ({}),
		},
	},
	commands: {
		registerCommand: (_id: string, handler: unknown) => mocks.command(handler),
	},
	languages: {
		registerCodeLensProvider: (_schemes: unknown, provider: unknown) =>
			mocks.provider(provider),
	},
	workspace: {
		openTextDocument: mocks.open,
		onDidChangeTextDocument: () => ({}),
	},
}));

const dest = "AGENTS.md";
const draft = renderConflictDraft({
	dest,
	kind: "content",
	segments: [
		{ type: "text", text: "Title\n" },
		{
			type: "conflict",
			local: "mine\n",
			base: "previous\n",
			remote: "theirs\n",
		},
	],
});
assert.isDefined(draft);

it("renders two named sides and rejects drafts with unresolved markers", () => {
	expect(draft).toContain("Your changes");
	expect(draft).toContain("Colleague's changes");
	expect(draft).not.toContain("previous");
	expect(() => validateResolution(dest, Buffer.from(draft))).toThrow(
		/markers/i,
	);
});

it("keeps old draft markers out of the editor actions and rejects them as unresolved", () => {
	const oldDraft = [
		"<<<<<<<<<<<<<<< Workspace",
		"mine",
		"||||||||||||||| Last synced version",
		"previous",
		"=============== Colleague's changes",
		"theirs",
		">>>>>>>>>>>>>>> End conflict",
		"",
	].join("\r\n");
	expect(conflictBlocks(oldDraft)).toEqual([]);
	expect(() => validateResolution(dest, Buffer.from(oldDraft))).toThrow(
		/markers/i,
	);
});

it("returns from Edit to the same conflict and reopens the saved draft from review", async () => {
	const { TabInputText } = await import("vscode");
	const dir = await tempDir();
	installConflictEditor({ subscriptions: [] } as unknown as ExtensionContext);
	const action = mocks.command.mock.calls[0][0] as (
		uri: string,
		action: string,
		line?: number,
	) => Promise<void>;
	const provider = mocks.provider.mock.calls[0][0] as {
		provideCodeLenses(doc: TextDocument): { command: { title: string } }[];
	};
	mocks.open.mockImplementation(async (file: string) => {
		let text = await readFile(file, "utf8");
		const doc = {
			uri: file,
			isDirty: false,
			getText: () => text,
			get lineCount() {
				return text.split("\n").length;
			},
			type(textToInsert: string) {
				text = text.replace("mine\n", `${textToInsert}\n`);
				this.isDirty = true;
			},
			replace(start: number, end: number, value: string) {
				text = text.slice(0, start) + value + text.slice(end);
				this.isDirty = true;
			},
			positionAt: (offset: number) => ({
				offset,
				line: text.slice(0, offset).split("\n").length - 1,
			}),
			lineAt: () => ({ range: {} }),
			async save() {
				await writeFile(file, text);
				this.isDirty = false;
				return true;
			},
		};
		type Range = { start: { offset: number }; end: { offset: number } };
		mocks.editor = {
			document: doc,
			selection: { active: { line: 1 } },
			revealRange() {},
			setDecorations() {},
			async edit(
				edit: (builder: { replace(range: Range, value: string): void }) => void,
			) {
				edit({
					replace: (range, value) =>
						doc.replace(range.start.offset, range.end.offset, value),
				});
				return true;
			},
		};
		mocks.tabs = [{ input: Reflect.construct(TabInputText, [file]) }];
		return doc;
	});
	mocks.show.mockImplementation(() => mocks.editor);
	const titles = (doc: unknown) =>
		provider
			.provideCodeLenses(doc as TextDocument)
			.map((lens) => lens.command.title);
	const open = () =>
		openConflictEditor({
			dest,
			text: draft,
			draftDir: dir,
			workspaceText: "mine\n",
		});

	const first = open();
	await vi.waitFor(() => expect(mocks.comparison).toHaveBeenCalledOnce());
	const doc = mocks.open.mock.results[0].value as Promise<{
		uri: string;
		getText(): string;
		isDirty: boolean;
		type(value: string): void;
	}>;
	const document = await doc;
	expect(titles(document)).toContain("Keep your changes");
	expect(titles(document)).not.toContain("Conflict 1 of 1 · Draft line 2");
	await action(document.uri, "edit", 1);
	expect(titles(document)).toContain("Back to conflict");
	expect(conflictBlocks(document.getText())).toHaveLength(1);
	document.type("edited mine");
	await action(document.uri, "back-edit");
	expect(titles(document)).toContain("Use colleague's changes");
	expect(mocks.comparison).toHaveBeenLastCalledWith(
		expect.objectContaining({ line: 1, local: "edited mine\n" }),
	);
	await action(document.uri, "back");
	await expect(first).resolves.toBeUndefined();
	expect(document.isDirty).toBe(false);
	expect(mocks.close).toHaveBeenCalled();
	const reopened = open();
	await vi.waitFor(() => expect(mocks.comparison).toHaveBeenCalledTimes(4));
	const reopenedDoc = await mocks.open.mock.results[1].value;
	expect(titles(reopenedDoc)).toContain("Keep your changes");
	expect(conflictBlocks(reopenedDoc.getText())[0].local).toBe("edited mine\n");
	await action(reopenedDoc.uri, "edit", 1);
	await action(reopenedDoc.uri, "use-edit");
	expect(reopenedDoc.getText()).toBe("Title\nedited mine\n");
	expect(titles(reopenedDoc)).toContain("Use this file");
	await action(reopenedDoc.uri, "use");
	await expect(reopened).resolves.toMatchObject({
		dest,
		choice: "merged",
		mergedContent: Uint8Array.from(Buffer.from("Title\nedited mine\n")),
	});
});
