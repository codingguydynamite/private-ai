import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { conflictDetails, syncPlanId } from "../agent/sync-plan";
import {
	applyInput,
	describePlan,
	readInput,
	reviewAgentPlan,
} from "../agent/tools";
import { atomicWrite } from "../core/fsx";
import {
	applyIgnore,
	computeEntries,
	listTracked,
	workspacePrefix,
} from "../core/ignore";
import { resolveInside, validateDestPath } from "../core/paths";
import { withLock } from "../core/profile-ops";
import { SyncEngine } from "../core/sync-engine";
import type { SyncUi } from "../core/types";
import { PrivateRepo } from "../git/private-repo";
import { loadAccess } from "./access";
import type { ToolName } from "./protocol";

export function requestPath(storage: string, id: string) {
	if (!/^[a-f0-9]{12}$/.test(id)) throw new Error("Invalid project");
	return resolveInside(storage, `mcp/${id}/request.json`);
}

export async function runTool(
	storage: string,
	id: string,
	name: ToolName,
	raw: unknown,
	options: {
		connectionId?: string;
		copilot?: boolean;
		approve?: (lines: string[]) => Promise<boolean>;
	} = {},
) {
	const { copilot, approve } = options;
	const { access, state, project } = await loadAccess(storage, id, copilot);
	if (
		options.connectionId !== undefined &&
		access.connectionId !== options.connectionId
	)
		throw new Error("Connection changed");
	const scope = JSON.stringify(access);
	const { root, settings } = access;
	const repo = new PrivateRepo(join(storage, "repo"), settings.branch);
	const engine = (ui: SyncUi) =>
		new SyncEngine(
			state,
			repo,
			{ ...settings, storage, workspaceRoot: root },
			ui,
			async (dest) => (await listTracked(root)).has(dest),
			() => listTracked(root),
		);
	if (name !== "applySync") {
		const inspected = await engine({ review: async () => undefined }).inspect(
			project,
		);
		if (inspected.status !== "ready") return inspected;
		const { plan, conflicts, skipped } = inspected;
		if (name === "planSync")
			return describePlan(
				scope,
				root,
				project.profileId,
				settings.branch,
				plan,
				conflicts,
				skipped,
			);
		const input = readInput.parse(raw);
		validateDestPath(input.dest);
		if (input.planId !== syncPlanId(scope, plan))
			return { status: "stale-plan" };
		const conflict = conflicts.find((c) => c.dest === input.dest);
		if (!conflict) return { status: "not-a-conflict" };
		if (
			JSON.stringify((await loadAccess(storage, id, copilot)).access) !== scope
		)
			return { status: "access-changed" };
		return conflictDetails(conflict, input.hunk, input.offset ?? 0);
	}
	const input = applyInput.parse(raw);
	let stop: object | undefined;
	let dests: string[] = [];
	const result = await engine({
		review: async (plan, conflicts) => {
			if (
				JSON.stringify((await loadAccess(storage, id, copilot)).access) !==
					scope ||
				input.planId !== syncPlanId(scope, plan)
			) {
				stop = { status: "stale-plan" };
				return;
			}
			const review = reviewAgentPlan(plan, conflicts, input);
			if (review.status === "conflicts-pending") {
				stop = review;
				return;
			}
			const { changes, decisions } = review;
			if (review.requiresApproval) {
				const byPath = new Map(decisions.map((d) => [d.dest, d]));
				const lines = changes.map((i) =>
					[i.dest, i.action, byPath.get(i.dest)?.choice, ...i.warnings]
						.filter(Boolean)
						.join("  "),
				);
				if (!approve) {
					const requestId = createHash("sha256")
						.update(JSON.stringify(input))
						.digest("hex");
					await atomicWrite(
						await requestPath(storage, id),
						JSON.stringify({ input, requestId }),
					);
					stop = {
						status: "approval-required",
						requestId,
						changes: lines,
						command: "node",
						args: [
							process.argv[1],
							storage,
							id,
							access.connectionId,
							"approve",
							requestId,
							...(copilot ? ["copilot"] : []),
						],
						instruction:
							"Show the user this command and its arguments for their interactive terminal.",
					};
					return;
				}
				if (!(await approve(lines))) {
					stop = { status: "cancelled" };
					return;
				}
			}
			dests = plan.items.map((i) => i.dest);
			return decisions;
		},
	}).sync(project, "sync", { reviewEveryRound: true });
	if (stop) return stop;
	if (
		result.status === "blocked" ||
		result.status === "cancelled" ||
		settings.ignoreTarget === "none"
	)
		return result;
	try {
		await withLock(storage, async () => {
			if (
				JSON.stringify((await loadAccess(storage, id, copilot)).access) !==
				scope
			)
				throw new Error("Link changed");
			const prefix = await workspacePrefix(root);
			if (prefix === undefined) return;
			const entries = computeEntries(
				dests,
				settings.patterns,
				await listTracked(root),
				prefix,
			);
			await applyIgnore(
				root,
				settings.ignoreTarget,
				entries,
				join(storage, "backups", project.id, randomUUID()),
			);
		});
		return result;
	} catch {
		return { ...result, ignoreUpdateFailed: true };
	}
}
export const pendingRequest = z.object({
	requestId: z.string().regex(/^[0-9a-f]{64}$/),
	input: applyInput,
});
