import { randomUUID } from "node:crypto";
import { join } from "node:path";
import * as v from "vscode";
import {
	applyIgnore,
	computeEntries,
	listTracked,
	workspacePrefix,
} from "../core/ignore";
import { validateDestPath } from "../core/paths";
import { Blocked, withLock } from "../core/project-ops";
import { UnsavedWorkspaceFile } from "../core/sync-engine";
import { snapshot } from "../core/sync-snapshot";
import type { SyncResult, WorkspaceLink } from "../core/types";
import { ReviewUi } from "./review-ui";
import {
	folder,
	type Services,
	targetFolder,
	workspaceFileIsDirty,
} from "./services";
import { SyncProgress } from "./sync-progress";
export async function preview(s: Services, root: string, p: WorkspaceLink) {
	if (s.state.workspaceIdFor(p.workspaceUri) !== p.workspaceId)
		throw new Error("Project identity mismatch");
	const tracked = await listTracked(root),
		skipped = new Set<string>();
	const baseline = await s.state.readBaseline(p.workspaceId, {
		readOnly: true,
	});
	const { plan, conflicts, skipReasons } = await snapshot(
		root,
		s.repo.repoDir,
		baseline,
		p.projectId,
		{ ...s.settings, storage: s.storage },
		(d) => tracked.has(d),
		s.state,
		skipped,
	);
	return { plan, conflicts, skipReasons, tracked, skipped, baseline };
}

export async function updateIgnore(
	s: Services,
	root: string,
	project: WorkspaceLink,
	progress: SyncProgress,
) {
	const target = s.settings.ignoreTarget;
	if (target === "none") return;
	await withLock(s.storage, async () => {
		const prefix = await workspacePrefix(root);
		if (prefix === undefined) {
			const key = `nonGit.${project.workspaceId}`;
			if (!s.ctx.globalState.get(key)) {
				void v.window.showInformationMessage(
					"Folder is outside Git. Ignore rules were skipped.",
				);
				await s.ctx.globalState.update(key, true);
			}
			return;
		}
		const view = await preview(s, root, project);
		const entries = computeEntries(
			view.plan.items.map((i) => i.dest),
			s.settings.patterns,
			view.tracked,
			prefix,
		);
		const confirm =
			target === "gitignore"
				? () =>
						progress.pauseWhile(async () => {
							if (workspaceFileIsDirty(root, ".gitignore")) {
								void v.window.showWarningMessage(
									"Save .gitignore before updating its managed block.",
								);
								return false;
							}
							return (
								(await v.window.showWarningMessage(
									"Update the managed block in the workspace .gitignore? This edits a client file.",
									"Update",
								)) === "Update" && !workspaceFileIsDirty(root, ".gitignore")
							);
						})
				: undefined;
		await applyIgnore(
			root,
			target,
			entries,
			join(s.storage, "backups", project.workspaceId, randomUUID()),
			confirm,
		);
	});
}

export async function syncCommand(
	name: "showStatus" | "pull" | "sync",
	s: Services,
	workspaceUri?: string,
	initialDest?: string,
) {
	const f =
		workspaceUri === undefined
			? await folder()
			: await targetFolder(workspaceUri);
	if (!f) return;
	const statusOnly = name === "showStatus";
	if (statusOnly && !(await s.repo.isConnectedTo(s.settings.remote)))
		throw new Blocked("not-connected");
	const project = (
		await s.state.listWorkspaceLinks({ readOnly: statusOnly })
	).find((p) => p.workspaceUri === f.uri.toString());
	if (!project) throw new Blocked("not-linked");
	const root = f.uri.fsPath;
	const ui = new ReviewUi(
		s,
		root,
		project,
		initialDest,
		statusOnly ? "sync" : name,
		(dest) =>
			syncCommand("sync", s, project.workspaceUri, validateDestPath(dest)),
	);
	const progress = new SyncProgress(
		statusOnly
			? "Checking private configuration"
			: "Syncing private configuration",
	);
	if (statusOnly) {
		const view = await progress.run(() => preview(s, root, project));
		await ui.review(view.plan, view.conflicts, true);
		return;
	}
	let result: Exclude<SyncResult, { status: "blocked" }>;
	try {
		result = await progress.run(async () => {
			const result = await s
				.engine(root, {
					review: (plan, conflicts) => {
						const review = () => ui.review(plan, conflicts);
						return name === "pull" ||
							plan.items.some((item) => item.needsDecision)
							? progress.pauseWhile(review)
							: review();
					},
				})
				.sync(project, name);
			if (result.status === "blocked") throw new Blocked(result.reason);
			if (result.status !== "cancelled")
				await updateIgnore(s, root, project, progress);
			return result;
		});
	} catch (error) {
		if (!(error instanceof UnsavedWorkspaceFile)) throw error;
		void v.window.showWarningMessage(error.message);
		return;
	}
	const descriptions = {
		"up-to-date": "Already up to date",
		pulled: "Workspace pulled",
		synced: "Changes synced",
		cancelled: "Review cancelled",
		"pulled-not-pushed": "Publication failed",
	};
	const message =
		descriptions[result.status] +
		(result.skipped.length ? ` · ${result.skipped.length} skipped` : "");
	if (result.status === "pulled-not-pushed")
		void v.window.showWarningMessage(`${message} · ${result.detail}`);
	else void v.window.showInformationMessage(message);
}
