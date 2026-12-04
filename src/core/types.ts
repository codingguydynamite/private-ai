// Shared types for Private AI.
// Files in src/core/** must not import `vscode`.

export type DestPath = string;
export type Sha256 = string;

export interface Project { id: string; workspaceUri: string; profileId: string; linkedAt: string }

export interface ProfileFile { dest: DestPath; origin: string; repoPath: string }

export interface BaselineEntry { hash: Sha256; origin: string }
export interface Baseline {
  version: 1; projectId: string; profileId: string;
  baseCommit: string | null; files: Record<DestPath, BaselineEntry>;
}

export type Action =
  | 'NONE' | 'ADOPT' | 'FORGET'
  | 'ADD_TO_WORKSPACE' | 'UPDATE_WORKSPACE' | 'DELETE_IN_WORKSPACE'
  | 'ADD_TO_REPO' | 'UPDATE_REPO' | 'DELETE_IN_REPO'
  | 'MERGE' | 'MERGED' | 'CONFLICT';
export type ConflictKind = 'content' | 'add-add' | 'binary' | 'delete-modify' | 'modify-delete';

export interface PlanItem {
  dest: DestPath; action: Action; conflictKind?: ConflictKind;
  base?: Sha256; local?: Sha256; remote?: Sha256;
  origin: string; needsDecision: boolean; warnings: string[];
}
export interface SyncPlan { items: PlanItem[]; massDeletion: boolean }

export type Segment =
  | { type: 'text'; text: string }
  | { type: 'conflict'; local: string; base: string; remote: string };

export interface ConflictData {
  dest: DestPath; kind: ConflictKind;
  base?: Uint8Array; local?: Uint8Array; remote?: Uint8Array;
  segments?: Segment[]; markerText?: string;
}

export type Choice = 'mine' | 'theirs' | 'merged' | 'skip';
export interface Decision {
  dest: DestPath; choice: Choice;
  mergedContent?: Uint8Array; target?: 'origin' | 'override';
}

export interface SyncUi {
  review(plan: SyncPlan, conflicts: ConflictData[]): Promise<Decision[] | undefined>;
}

export type BlockReason =
  | 'locked' | 'not-connected' | 'not-linked' | 'clone-busy' | 'clone-wrong-branch'
  | 'clone-dirty' | 'clone-unpushed' | 'offline' | 'auth';

export type SyncResult =
  | { status: 'up-to-date' | 'pulled' | 'synced' | 'cancelled'; commit?: string; skipped: DestPath[] }
  | { status: 'pulled-not-pushed'; detail: string; skipped: DestPath[] }
  | { status: 'blocked'; reason: BlockReason; detail?: string };

// Error classes.

export type GitErrorKind = 'timeout' | 'failed' | 'not-installed';

/** Thrown when a destination path is rejected by the path-safety checks. */
export class PathError extends Error {
  readonly path: string;
  constructor(path: string, message?: string) {
    super(message ?? `Invalid path: ${JSON.stringify(path)}`);
    this.name = 'PathError';
    this.path = path;
  }
}

/** Thrown by the Git runner for timeouts and a missing Git binary. */
export class GitError extends Error {
  readonly kind: GitErrorKind;
  readonly stderr: string;
  constructor(kind: GitErrorKind, stderr: string, message?: string) {
    super(message ?? `git ${kind}`);
    this.name = 'GitError';
    this.kind = kind;
    this.stderr = stderr;
  }
}
