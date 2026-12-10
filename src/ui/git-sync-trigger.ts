export interface GitHead {
	branch?: string;
	commit?: string;
	ahead?: number;
	upstream?: { remote: string; name: string; commit?: string };
}

export function gitSyncTrigger(
	before: GitHead | undefined,
	after: GitHead,
): "refresh" | "pull" | "sync" | undefined {
	if (!before) return;
	if (before.branch !== after.branch) return "refresh";
	if (before.commit !== after.commit)
		return after.branch && after.commit ? "pull" : "refresh";
	if (!after.branch || !after.commit || !after.upstream) return;
	const { upstream } = after;
	if (!before.upstream)
		return upstream.commit === after.commit ? "sync" : undefined;
	if (
		before.upstream.remote !== upstream.remote ||
		before.upstream.name !== upstream.name
	)
		return;
	if (
		upstream.commit === after.commit &&
		before.upstream.commit !== upstream.commit
	)
		return "sync";
	if (
		before.ahead !== undefined &&
		after.ahead !== undefined &&
		after.ahead < before.ahead
	)
		return "sync";
}
