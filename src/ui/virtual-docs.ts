import { randomUUID } from "node:crypto";
import * as vscode from "vscode";

const scheme = "private-ai";
const documents = new Map<string, { text: string; retain: boolean }>();
let changes: vscode.EventEmitter<vscode.Uri> | undefined;

export function installDocuments(context: vscode.ExtensionContext): void {
	const change = new vscode.EventEmitter<vscode.Uri>();
	changes = change;
	context.subscriptions.push(
		change,
		vscode.workspace.registerTextDocumentContentProvider(scheme, {
			onDidChange: change.event,
			provideTextDocumentContent: (uri) =>
				documents.get(uri.toString())?.text ?? "",
		}),
		vscode.workspace.onDidCloseTextDocument(({ uri }) => {
			if (!documents.get(uri.toString())?.retain) releaseDocument(uri);
		}),
		{
			dispose: () => {
				changes = undefined;
				documents.clear();
			},
		},
	);
}

export function document(
	name: string,
	text: string,
	retain = false,
): vscode.Uri {
	const uri = vscode.Uri.from({
		scheme,
		path: `/${randomUUID()}/${name}`,
	});
	documents.set(uri.toString(), { text, retain });
	return uri;
}

export function updateDocument(uri: vscode.Uri, text: string): void {
	const current = documents.get(uri.toString());
	if (!current || current.text === text) return;
	current.text = text;
	changes?.fire(uri);
}

export function releaseDocument(uri: vscode.Uri): void {
	documents.delete(uri.toString());
}

export async function showDiff(
	dest: string,
	left: string,
	right: string,
	title: string,
	labels?: [string, string],
): Promise<void> {
	const leftDoc = document(labels ? `${labels[0]}/${dest}` : dest, left);
	const rightDoc = document(labels ? `${labels[1]}/${dest}` : dest, right);
	try {
		await vscode.commands.executeCommand(
			"vscode.diff",
			leftDoc,
			rightDoc,
			title,
			{ preview: true },
		);
	} catch (error) {
		releaseDocument(leftDoc);
		releaseDocument(rightDoc);
		throw error;
	}
}
