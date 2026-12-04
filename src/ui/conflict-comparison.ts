import * as vscode from "vscode";
import type { ConflictBlock } from "./conflict-blocks";
import { document, releaseDocument, updateDocument } from "./virtual-docs";
import { colleagueChanges, yourChanges } from "./conflict-labels";

type Comparison = "sides" | "result";

const labels: Record<Comparison, [string, string]> = {
  sides: [yourChanges, colleagueChanges],
  result: [yourChanges, "Resolution"],
};

export class ConflictComparison {
  private documents?: { left: vscode.Uri; right: vscode.Uri; kind: Comparison };
  private pending = Promise.resolve();

  constructor(private readonly dest: string) {}

  contains(uri: string): boolean {
    return this.documents?.left.toString() === uri || this.documents?.right.toString() === uri;
  }

  private tabs(): vscode.Tab[] {
    return vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) =>
      tab.input instanceof vscode.TabInputTextDiff && this.contains(tab.input.original.toString()) &&
      this.contains(tab.input.modified.toString()));
  }

  show(block: ConflictBlock): Promise<void> {
    return this.schedule(() => this.open("sides", block.local, block.remote));
  }

  showResult(workspace: string, draft: string): Promise<void> {
    return this.schedule(() => this.open("result", workspace, draft));
  }

  private schedule(callback: () => Promise<void>): Promise<void> {
    const next = this.pending.then(callback);
    this.pending = next.catch(() => {});
    return next;
  }

  private async open(kind: Comparison, left: string, right: string): Promise<void> {
    if (this.documents?.kind === kind && this.tabs().length) {
      updateDocument(this.documents.left, left);
      updateDocument(this.documents.right, right);
      return;
    }
    const column = this.tabs()[0]?.group.viewColumn ?? vscode.ViewColumn.Beside;
    await this.closePair();
    const [leftLabel, rightLabel] = labels[kind];
    const pair = {
      left: document(leftLabel + "/" + this.dest, left, true),
      right: document(rightLabel + "/" + this.dest, right, true),
      kind,
    };
    this.documents = pair;
    try {
      await vscode.commands.executeCommand("vscode.diff", pair.left, pair.right,
        `${leftLabel} ↔ ${rightLabel} · ${this.dest}`,
        { preview: false, preserveFocus: true, viewColumn: column });
    } catch (error) {
      await this.closePair();
      throw error;
    }
  }

  close(): Promise<void> {
    return this.schedule(() => this.closePair());
  }

  private async closePair(): Promise<void> {
    const pair = this.documents;
    if (!pair) return;
    const tabs = this.tabs();
    this.documents = undefined;
    try {
      if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
    } finally {
      releaseDocument(pair.left);
      releaseDocument(pair.right);
    }
  }
}
