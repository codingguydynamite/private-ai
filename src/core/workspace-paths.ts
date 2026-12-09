// Per-workspace storage paths.
// Each VS Code window/workspace gets its own isolated storage root under globalStorage.
// No `vscode` import (src/core rule).

import { createHash } from "node:crypto";
import * as path from "node:path";

/** Compute the project ID for a workspace URI (first 12 hex chars of sha256). */
export function projectIdFor(workspaceUri: string): string {
	return createHash("sha256")
		.update(workspaceUri, "utf8")
		.digest("hex")
		.slice(0, 12);
}

/** Compute the per-workspace storage root under a base directory. */
export function workspaceRoot(baseDir: string, workspaceUri: string): string {
	const projectId = projectIdFor(workspaceUri);
	return path.join(baseDir, "workspaces", projectId);
}

/** Get the repo directory for a workspace root. */
export function repoDir(root: string): string {
	return path.join(root, "repo");
}

/** Get the state directory for a workspace root. */
export function stateDir(root: string): string {
	return path.join(root, "state");
}

/** Get the lock directory for a workspace root. */
export function lockDir(root: string): string {
	return path.join(root, "lock");
}

/** Get the MCP directory for a workspace root. */
export function mcpDir(root: string): string {
	return path.join(root, "mcp");
}
