import * as vscode from "vscode";
import { isBinary, normalizeEol } from "../core/hash";
import {
	PendingResolutionError,
	readResolved,
	writePending,
} from "../core/pending";
import type { ConflictData } from "../core/types";

function markerSection(bytes?: Uint8Array): string {
	if (!bytes) return "";
	const text = Buffer.from(normalizeEol(bytes)).toString("utf8");
	return text && !text.endsWith("\n") ? `${text}\n` : text;
}

export function conflictMarkerText(conflict: ConflictData): string | undefined {
	if (
		[conflict.local, conflict.base, conflict.remote].some(
			(bytes) => bytes && isBinary(bytes),
		)
	) {
		return undefined;
	}
	return (
		conflict.markerText ??
		[
			"<<<<<<< local\n",
			markerSection(conflict.local),
			"||||||| base\n",
			markerSection(conflict.base),
			"=======\n",
			markerSection(conflict.remote),
			">>>>>>> remote\n",
		].join("")
	);
}

export async function editConflict(
	dir: string,
	dest: string,
	markerText: string,
): Promise<Uint8Array | undefined> {
	const file = await writePending(dir, dest, markerText);
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
	await vscode.window.showTextDocument(doc, { preview: false });

	while (
		(await vscode.window.showInformationMessage(
			"Resolve the conflict in the pending editor, then choose Use this file.",
			"Use this file",
			"Cancel",
		)) === "Use this file"
	) {
		try {
			if (doc.isDirty && !(await doc.save())) {
				throw new PendingResolutionError(
					"Save the pending file before using it.",
				);
			}
			return await readResolved(dir, dest);
		} catch (error) {
			if (!(error instanceof PendingResolutionError)) throw error;
			if (
				(await vscode.window.showWarningMessage(
					error.message,
					"Keep editing",
				)) !== "Keep editing"
			)
				return;
		}
	}
}
