import { expect, it } from "vitest";
import { type GitHead, gitSyncTrigger } from "../../src/ui/git-sync-trigger";

const main: GitHead = { branch: "main", commit: "one" };

it("checks on a new commit on the same branch", () => {
	expect(gitSyncTrigger(main, { ...main, commit: "two" })).toBe("check");
	expect(gitSyncTrigger(main, { ...main })).toBeUndefined();
	expect(gitSyncTrigger(undefined, main)).toBeUndefined();
});

it("checks after a push with unchanged HEAD and ignores a fetch of incoming commits", () => {
	const upstream = { remote: "origin", name: "main" };
	const ahead = { ...main, ahead: 1, upstream: { ...upstream, commit: "old" } };
	const pushed = {
		...main,
		ahead: 0,
		upstream: { ...upstream, commit: main.commit },
	};
	expect(gitSyncTrigger(ahead, pushed)).toBe("check");
	expect(gitSyncTrigger(main, pushed)).toBe("check");
	expect(
		gitSyncTrigger(pushed, {
			...pushed,
			upstream: { ...upstream, commit: "incoming" },
		}),
	).toBeUndefined();
	expect(gitSyncTrigger(pushed, { ...pushed })).toBeUndefined();
});

it("refreshes status for a switch, detached head or initial checkout", () => {
	expect(gitSyncTrigger(main, { branch: "other", commit: "two" })).toBe(
		"refresh",
	);
	expect(gitSyncTrigger(main, { commit: "two" })).toBe("refresh");
	expect(gitSyncTrigger({ branch: "main" }, main)).toBe("check");
});
