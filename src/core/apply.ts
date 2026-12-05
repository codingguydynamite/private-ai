import * as fs from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { backupFile } from "./backup";
import { readIfExists, removeEmptyParents, removeIfExists } from "./fsx";
import { contentHash } from "./hash";
import { resolveInside, validateDestPath } from "./paths";
import type { DestPath, Sha256 } from "./types";

export interface WorkspaceOp {
	dest: DestPath;
	write?: Uint8Array;
	delete?: true;
	expectHash?: Sha256;
}
interface ApplyContext {
	projectBackupDir: string;
	runId: string;
	patterns: readonly string[];
	verifyBeforeWrite?: (op: WorkspaceOp) => Promise<void>;
}

export async function applyToWorkspace(
	root: string,
	ops: WorkspaceOp[],
	ctx: ApplyContext,
): Promise<{
	applied: DestPath[];
	failed?: { dest: DestPath; error: string };
}> {
	const applied: DestPath[] = [];
	for (const op of ops) {
		try {
			if ((op.write !== undefined) === !!op.delete)
				throw new Error("Invalid workspace operation");
			const target = await resolveInside(root, op.dest);
			await backupFile(ctx.projectBackupDir, ctx.runId, root, op.dest);
			if (op.write !== undefined) {
				const temporary = await resolveInside(
					root,
					`${op.dest}.pai-tmp-${ctx.runId}`,
				);
				await fs.mkdir(dirname(target), { recursive: true });
				const handle = await fs.open(temporary, "wx", 0o600);
				try {
					try {
						await handle.writeFile(op.write);
					} finally {
						await handle.close();
					}
					await ctx.verifyBeforeWrite?.(op);
					await fs.rename(temporary, target);
				} finally {
					await removeIfExists(temporary);
				}
			} else {
				await ctx.verifyBeforeWrite?.(op);
				await removeIfExists(target);
				const managed = ctx.patterns
					.filter((p) => p.endsWith("/") && op.dest.startsWith(p))
					.sort((a, b) => a.length - b.length)[0];
				if (managed)
					await removeEmptyParents(
						target,
						dirname(resolve(root, validateDestPath(managed.slice(0, -1)))),
					);
			}
			const after = await readIfExists(await resolveInside(root, op.dest));
			if (
				op.write !== undefined
					? after === undefined ||
						contentHash(after) !== (op.expectHash ?? contentHash(op.write))
					: after !== undefined
			) {
				throw new Error("Verification failed");
			}
			applied.push(op.dest);
		} catch {
			return {
				applied,
				failed: {
					dest: op.dest,
					error: "Workspace change failed verification or could not be applied",
				},
			};
		}
	}
	return { applied };
}
