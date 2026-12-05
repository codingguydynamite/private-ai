import { createHash } from "node:crypto";
import { isBinary } from "../core/hash";
import { assemble } from "../core/merge";
import { validateDestPath } from "../core/paths";
import { validateResolution } from "../core/pending";
import { allowedChoices } from "../core/review-choices";
import { scanSecrets } from "../core/secrets";
import type {
	Choice,
	ConflictData,
	Decision,
	PlanItem,
	Segment,
	SyncPlan,
} from "../core/types";

type Hunk = Extract<Segment, { type: "conflict" }>;
interface AgentDecision {
	dest: string;
	choice: Choice;
	resolutions?: string[];
}

export class AgentDecisionError extends Error {}

export function syncPlanId(scope: string, plan: SyncPlan): string {
	return createHash("sha256")
		.update(JSON.stringify([scope, plan]))
		.digest("hex");
}

function decode(bytes?: Uint8Array): string | undefined {
	if (!bytes) return;
	if (isBinary(bytes)) throw new Error("Binary conflict");
	return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
		bytes,
	);
}

function conflictText(conflict: ConflictData) {
	try {
		if (conflict.kind !== "binary") {
			return {
				local: decode(conflict.local),
				base: decode(conflict.base),
				remote: decode(conflict.remote),
			};
		}
	} catch {
		// Keep the original bytes available through file-level choices only.
	}
}

function segmentsFor(
	conflict: ConflictData,
	text: NonNullable<ReturnType<typeof conflictText>>,
): Segment[] {
	return (
		conflict.segments ?? [
			{
				type: "conflict",
				local: text.local ?? "",
				base: text.base ?? "",
				remote: text.remote ?? "",
			},
		]
	);
}

function sensitive(
	text: NonNullable<ReturnType<typeof conflictText>>,
): boolean {
	return Object.values(text).some(
		(value) => value !== undefined && scanSecrets(value).length > 0,
	);
}

export function conflictDetails(
	conflict: ConflictData,
	hunk: number,
	offset: number,
) {
	const text = conflictText(conflict);
	if (!text) return { status: "binary" };
	if (sensitive(text)) return { status: "sensitive" };
	const segments = segmentsFor(conflict, text);
	const indexes = segments.flatMap((segment, index) =>
		segment.type === "conflict" ? [index] : [],
	);
	const index = indexes[hunk - 1];
	const segment = segments[index];
	if (segment?.type !== "conflict")
		return { status: "invalid-hunk", hunkCount: indexes.length };
	const before = segments[index - 1];
	const after = segments[index + 1];
	const end = offset + 4_000;
	const nextOffset =
		end <
		Math.max(segment.local.length, segment.remote.length, segment.base.length)
			? end
			: undefined;
	return {
		status: "conflict",
		dest: conflict.dest,
		hunk,
		hunkCount: indexes.length,
		offset,
		nextOffset,
		local: text.local === undefined ? null : segment.local.slice(offset, end),
		remote:
			text.remote === undefined ? null : segment.remote.slice(offset, end),
		base: text.base === undefined ? null : segment.base.slice(offset, end),
		before:
			before?.type === "text"
				? before.text.slice(-1_500).split("\n").slice(-21).join("\n")
				: "",
		after:
			after?.type === "text"
				? after.text.slice(0, 1_500).split("\n").slice(0, 20).join("\n")
				: "",
	};
}

export function agentChoices(
	item: PlanItem,
	conflict?: ConflictData,
): Choice[] {
	const choices = allowedChoices(item);
	if (!choices.includes("merged") || !conflict) return choices;
	const text = conflictText(conflict);
	return text && !sensitive(text)
		? choices
		: choices.filter((choice) => choice !== "merged");
}

function mergedResolution(
	conflict: ConflictData,
	resolutions: string[] | undefined,
): Uint8Array {
	const text = conflictText(conflict);
	if (!text || sensitive(text))
		throw new AgentDecisionError(
			"This conflict requires a file-level choice or manual review.",
		);
	const segments = segmentsFor(conflict, text);
	const hunks = segments.filter(
		(segment): segment is Hunk => segment.type === "conflict",
	);
	if (!resolutions || resolutions.length !== hunks.length) {
		throw new AgentDecisionError(
			`Provide one replacement for each of the ${hunks.length} conflict hunks.`,
		);
	}
	for (const [index, hunk] of hunks.entries()) {
		const resolution = resolutions[index];
		if (/^(?:<{7}|>{7}|\|{7})/m.test(resolution)) {
			throw new AgentDecisionError(
				"The AI resolution contains a conflict marker.",
			);
		}
		if (
			resolution.length >
			3 * (hunk.local.length + hunk.remote.length) + 200
		) {
			throw new AgentDecisionError(
				"The AI resolution exceeds the hunk length limit.",
			);
		}
	}
	const merged = assemble(segments, resolutions);
	const bytes = Buffer.from(merged);
	if (
		bytes.length > 1024 * 1024 ||
		isBinary(bytes) ||
		(merged === "" && text.local && text.remote)
	) {
		throw new AgentDecisionError(
			"The merged result is oversized, binary, or empty despite content on both sides.",
		);
	}
	if (scanSecrets(merged).length)
		throw new AgentDecisionError(
			"The proposed content contains a possible credential. Review it manually.",
		);
	validateResolution(conflict.dest, bytes);
	return bytes;
}

export function prepareDecisions(
	plan: SyncPlan,
	conflicts: ConflictData[],
	input: AgentDecision[],
): Decision[] {
	const required = new Map(
		plan.items
			.filter((item) => item.needsDecision)
			.map((item) => [item.dest, item]),
	);
	const byPath = new Map(
		conflicts.map((conflict) => [conflict.dest, conflict]),
	);
	const decisions = new Map<string, Decision>();
	for (const { dest, choice, resolutions } of input) {
		validateDestPath(dest);
		if (decisions.has(dest))
			throw new AgentDecisionError(`Duplicate decision for ${dest}.`);
		const item = required.get(dest);
		const conflict = byPath.get(dest);
		if (!item || !agentChoices(item, conflict).includes(choice)) {
			throw new AgentDecisionError(`That choice is unavailable for ${dest}.`);
		}
		const customMerge = choice === "merged" && item.action === "CONFLICT";
		if (resolutions && !customMerge)
			throw new AgentDecisionError(
				"Hunk replacements only apply to a text conflict.",
			);
		const decision: Decision = { dest, choice };
		if (customMerge) {
			if (!conflict)
				throw new AgentDecisionError("Conflict details are unavailable.");
			decision.mergedContent = mergedResolution(conflict, resolutions);
		}
		decisions.set(dest, decision);
	}
	if (decisions.size !== required.size)
		throw new AgentDecisionError(
			"Provide a decision for every item that requires one.",
		);
	return [...decisions.values()];
}
