import { hasCaseCollision, validateDestPath } from "./paths";
import type {
	Action,
	Baseline,
	ConflictKind,
	PlanItem,
	SyncPlan,
} from "./types";

interface Side {
	hash: string;
	binary: boolean;
}
interface PlannerInput {
	baseline: Baseline;
	local: ReadonlyMap<string, Side>;
	remote: ReadonlyMap<string, Side>;
	linkedProfile: string;
	baseBinary?: ReadonlySet<string>;
}

function classify(
	base?: string,
	local?: string,
	remote?: string,
): Action | ConflictKind {
	if (base === undefined) {
		if (local === undefined) return "ADD_TO_WORKSPACE";
		if (remote === undefined) return "ADD_TO_REPO";
		return local === remote ? "ADOPT" : "add-add";
	}
	if (local === undefined) {
		if (remote === undefined) return "FORGET";
		return remote === base ? "DELETE_IN_REPO" : "delete-modify";
	}
	if (remote === undefined)
		return local === base ? "DELETE_IN_WORKSPACE" : "modify-delete";
	if (local === remote) return local === base ? "NONE" : "ADOPT";
	if (local === base) return "UPDATE_WORKSPACE";
	if (remote === base) return "UPDATE_REPO";
	return "MERGE";
}

export function buildPlan(input: PlannerInput): SyncPlan {
	const basePaths = Object.keys(input.baseline.files);
	const missing = basePaths.filter((dest) => !input.local.has(dest)).length;
	const massDeletion = missing >= 3 && missing * 2 >= basePaths.length;
	const paths = [
		...new Set([...basePaths, ...input.local.keys(), ...input.remote.keys()]),
	].sort();
	if (hasCaseCollision(paths).length)
		throw new Error("Destination case collision");
	const items = paths.map((dest): PlanItem => {
		validateDestPath(dest);
		const entry = Object.hasOwn(input.baseline.files, dest)
			? input.baseline.files[dest]
			: undefined;
		const left = input.local.get(dest);
		const right = input.remote.get(dest);
		const base = entry?.hash,
			local = left?.hash,
			remote = right?.hash;
		let classification = classify(base, local, remote);
		if (
			classification === "MERGE" &&
			(left?.binary || right?.binary || input.baseBinary?.has(dest))
		)
			classification = "binary";
		if (massDeletion && classification === "DELETE_IN_REPO")
			classification = "ADD_TO_WORKSPACE";
		const common = {
			dest,
			base,
			local,
			remote,
			origin: input.linkedProfile,
			warnings: [],
		};
		switch (classification) {
			case "add-add":
			case "modify-delete":
			case "delete-modify":
			case "binary":
			case "content":
				return {
					...common,
					action: "CONFLICT",
					conflictKind: classification,
					needsDecision: true,
				};
			default:
				return {
					...common,
					action: classification,
					needsDecision: classification.startsWith("DELETE_"),
				};
		}
	});
	return { items, massDeletion };
}
