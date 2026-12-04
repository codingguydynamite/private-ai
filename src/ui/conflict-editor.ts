import * as vscode from "vscode";
import { readResolved, PendingResolutionError, writePending } from "../core/pending";
import type { Decision } from "../core/types";
import { conflictBlocks, conflictBlockEdit, type ConflictBlock } from "./conflict-blocks";
import { ConflictComparison } from "./conflict-comparison";

const commandId = "privateAiConfig.conflictEditorAction";
type Action = "actions" | "back" | "use" | "previous" | "next" | "local" | "remote" | "edit" |
  "block" | "use-edit" | "back-edit" | "focus";
const keepYourChanges = "Keep your changes";
const useColleagueChanges = "Use colleague's changes";

interface Options {
  dest: string;
  text: string;
  draftDir: string;
  workspaceText: string;
  choose?: () => Promise<Decision | undefined>;
}
interface Session extends Options {
  document: vscode.TextDocument;
  comparison: ConflictComparison;
  editing?: { line: number; initialBlank?: string };
  finish: (decision?: Decision) => void;
  busy: boolean;
}

const sessions = new Map<string, Session>();
let installed = false;
let refreshEditor: () => void = () => {};

export function hasConflictEditor(): boolean {
  return installed;
}

function jump(editor: vscode.TextEditor, offset: number): void {
  const position = editor.document.positionAt(offset);
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

function lens(doc: vscode.TextDocument, line: number, title: string, action: Action): vscode.CodeLens {
  return new vscode.CodeLens(doc.lineAt(line).range, {
    title, command: commandId, arguments: [doc.uri.toString(), action, line],
  });
}

function lenses(doc: vscode.TextDocument): vscode.CodeLens[] {
  const session = sessions.get(doc.uri.toString());
  if (!session) return [];
  const blocks = conflictBlocks(doc.getText());
  if (session.editing) {
    const line = Math.min(session.editing.line, doc.lineCount - 1);
    return [lens(doc, line, "Use edited changes", "use-edit"), lens(doc, line, "Back to conflict", "back-edit")];
  }
  const output = [lens(doc, 0, "Back to sync review", "back")];
  if (!blocks.length) output.unshift(lens(doc, 0, "Use this file", "use"));
  blocks.forEach((block, index) => {
    const { line } = block;
    output.push(
      lens(doc, line, keepYourChanges, "local"),
      lens(doc, line, useColleagueChanges, "remote"),
      lens(doc, line, "Edit", "edit"),
    );
    if (index > 0) output.push(lens(doc, line, "Previous conflict", "previous"));
    if (index < blocks.length - 1) output.push(lens(doc, line, "Next conflict", "next"));
  });
  return output;
}

async function pickAction(session: Session, blocks: ConflictBlock[]): Promise<Action | "file" | undefined> {
  type Entry = vscode.QuickPickItem & { action: Action | "file" };
  const entries: Entry[] = [];
  if (session.editing) {
    entries.push(
      { label: "Use edited changes", action: "use-edit" },
      { label: "Back to conflict", action: "back-edit" },
    );
  } else {
    if (blocks.length) entries.push(
      { label: keepYourChanges, action: "local" },
      { label: useColleagueChanges, action: "remote" },
      { label: "Edit", action: "edit" },
      { label: "Compare changes", action: "block" },
    );
    if (blocks.length > 1) entries.push(
      { label: "Next conflict", action: "next" }, { label: "Previous conflict", action: "previous" },
    );
    if (!blocks.length) entries.push({ label: "Use this file", action: "use" });
    if (session.choose) entries.push({ label: "File options…", action: "file" });
    entries.push({ label: "Back to sync review", action: "back" });
  }
  return (await vscode.window.showQuickPick(entries, { title: session.dest }))?.action;
}

function localStart(doc: vscode.TextDocument, block: ConflictBlock): number {
  return doc.getText().indexOf("\n", block.start) + 1;
}

function replace(editor: vscode.TextEditor, start: number, end: number, text: string): Thenable<boolean> {
  const doc = editor.document;
  return editor.edit((builder) => builder.replace(new vscode.Range(doc.positionAt(start), doc.positionAt(end)), text));
}

async function showNext(session: Session, editor: vscode.TextEditor, offset: number): Promise<void> {
  const remaining = conflictBlocks(editor.document.getText());
  const next = remaining.find((candidate) => candidate.start >= offset) ?? remaining[0];
  if (next) {
    jump(editor, next.start);
    await session.comparison.show(next);
  } else {
    await session.comparison.showResult(session.workspaceText, editor.document.getText());
  }
}

async function runAction(session: Session, action: Action, line?: number): Promise<void> {
  if (session.busy) return;
  session.busy = true;
  try {
    const { document: doc, draftDir, comparison } = session;
    const editor = vscode.window.visibleTextEditors.find((entry) => entry.document === doc);
    if (action === "focus") {
      await vscode.window.showTextDocument(doc, { viewColumn: editor?.viewColumn, preview: false });
      return;
    }
    const blocks = conflictBlocks(doc.getText());
    const selected = line ?? editor?.selection.active.line ?? 0;
    const choice = action === "actions" ? await pickAction(session, blocks) : action;
    if (!choice || sessions.get(doc.uri.toString()) !== session) return;
    if (choice === "back") {
      if (doc.isDirty && !await doc.save()) throw new PendingResolutionError("Save the conflict draft before returning to review.");
      return session.finish();
    }
    if (choice === "file") {
      const decision = await session.choose?.();
      if (decision) session.finish(decision);
      return;
    }
    if (choice === "use") {
      if (doc.isDirty && !await doc.save()) throw new PendingResolutionError("Save the conflict draft before using it.");
      const bytes = await readResolved(draftDir, session.dest);
      return session.finish({ dest: session.dest, choice: "merged", mergedContent: bytes });
    }
    if (!editor) return;
    if ((choice === "use-edit" || choice === "back-edit") && session.editing) {
      const { line: editLine, initialBlank } = session.editing;
      const edited = blocks.find((block) => block.line === editLine);
      if (edited) {
        const text = edited.local === initialBlank ? "" : edited.local;
        if (choice === "use-edit") {
          if (!await replace(editor, edited.start, edited.end, text)) return;
        } else if (text !== edited.local) {
          const start = localStart(doc, edited);
          if (!await replace(editor, start, start + edited.local.length, text)) return;
        }
      }
      session.editing = undefined;
      refreshEditor();
      await showNext(session, editor, edited?.start ?? doc.getText().length);
      return;
    }
    if (!blocks.length || session.editing) return;
    if (choice === "next" || choice === "previous") {
      const next = choice === "next"
        ? blocks.find((block) => block.line > selected) ?? blocks[0]
        : blocks.filter((block) => block.line < selected).at(-1) ?? blocks[blocks.length - 1];
      jump(editor, next.start);
      await comparison.show(next);
      return;
    }
    const block = blocks.filter((candidate) => candidate.line <= selected).at(-1) ?? blocks[0];
    if (choice === "block") {
      jump(editor, block.start);
      await comparison.show(block);
      return;
    }
    if (choice === "edit") {
      const start = localStart(doc, block);
      const initialBlank = block.local ? undefined : doc.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
      if (initialBlank && !await replace(editor, start, start, initialBlank)) return;
      const end = start + block.local.replace(/\r?\n$/, "").length;
      session.editing = { line: block.line, initialBlank };
      editor.selection = new vscode.Selection(doc.positionAt(start), doc.positionAt(end));
      editor.revealRange(editor.selection);
      refreshEditor();
      await comparison.show(block);
      return;
    }
    if (choice !== "local" && choice !== "remote") return;
    const edit = conflictBlockEdit(block, choice);
    if (await replace(editor, edit.start, edit.end, edit.text)) await showNext(session, editor, edit.start);
  } catch (error) {
    void vscode.window.showWarningMessage(error instanceof PendingResolutionError
      ? error.message : "The conflict action could not complete. Your draft is still available.");
  } finally {
    session.busy = false;
  }
}

export function installConflictEditor(context: vscode.ExtensionContext): void {
  if (!("languages" in vscode) || !vscode.languages.registerCodeLensProvider) return;
  installed = true;
  const change = new vscode.EventEmitter<void>();
  const decoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true, backgroundColor: new vscode.ThemeColor("editor.findMatchHighlightBackground"),
  });
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right);
  status.name = "Private AI conflict actions";
  refreshEditor = () => {
    for (const editor of vscode.window.visibleTextEditors) {
      const doc = editor.document;
      const blocks = sessions.has(doc.uri.toString()) ? conflictBlocks(doc.getText()) : [];
      editor.setDecorations(decoration, blocks.map((block) => new vscode.Range(
        doc.positionAt(block.start), doc.positionAt(block.end - 1),
      )));
    }
    const uri = vscode.window.activeTextEditor?.document.uri.toString();
    const companion = uri && [...sessions.values()].find((session) => session.comparison.contains(uri));
    if (uri && sessions.has(uri)) {
      status.text = "$(merge) Conflict actions";
      status.command = commandId;
      status.show();
    } else if (companion) {
      status.text = "$(edit) Edit conflict draft";
      status.command = { title: "Edit conflict draft", command: commandId, arguments: [companion.document.uri.toString(), "focus"] };
      status.show();
    } else status.hide();
    change.fire();
  };
  context.subscriptions.push(change, decoration, status, vscode.languages.registerCodeLensProvider(
    [{ scheme: "file" }, { scheme: "vscode-remote" }],
    { onDidChangeCodeLenses: change.event, provideCodeLenses: lenses },
  ), vscode.commands.registerCommand(commandId, (uri?: string, action: Action = "actions", line?: number) => {
    const key = uri ?? vscode.window.activeTextEditor?.document.uri.toString();
    const session = key && sessions.get(key);
    if (session) return runAction(session, action, line);
  }), vscode.workspace.onDidChangeTextDocument(({ document: doc }) => {
    if (sessions.has(doc.uri.toString())) refreshEditor();
  }), vscode.window.onDidChangeActiveTextEditor(refreshEditor),
  vscode.window.onDidChangeVisibleTextEditors(refreshEditor),
  vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
    for (const tab of closed) {
      if (tab.input instanceof vscode.TabInputText) sessions.get(tab.input.uri.toString())?.finish();
    }
  }), { dispose: () => {
    installed = false;
    refreshEditor = () => {};
    for (const session of sessions.values()) session.finish();
  } });
}

export async function openConflictEditor(options: Options): Promise<Decision | undefined> {
  const uri = vscode.Uri.file(await writePending(options.draftDir, options.dest, options.text));
  const doc = await vscode.workspace.openTextDocument(uri);
  const key = uri.toString();
  let complete: (decision?: Decision) => void = () => {};
  const done = new Promise<Decision | undefined>((resolve) => { complete = resolve; });
  const session: Session = {
    ...options, document: doc, comparison: new ConflictComparison(options.dest), busy: false,
    finish: (decision) => {
      if (sessions.get(key) !== session) return;
      sessions.delete(key);
      refreshEditor();
      complete(decision);
    },
  };
  sessions.set(key, session);
  try {
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    const first = conflictBlocks(doc.getText())[0];
    if (first) jump(editor, first.start);
    refreshEditor();
    if (first) {
      session.busy = true;
      try { await session.comparison.show(first); } catch {
        // The editable draft still works if the companion diff cannot open.
      } finally { session.busy = false; }
    }
    const decision = await done;
    if (!doc.isDirty) {
      const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) =>
        tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === key);
      if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
    }
    return decision;
  } finally {
    session.finish();
    await session.comparison.close().catch(() => {});
  }
}
