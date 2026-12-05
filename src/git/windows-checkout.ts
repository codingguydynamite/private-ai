import {
	hasCaseCollision,
	hasWindowsDeviceName,
	validateDestPath,
} from "../core/paths";
import { fail, runGit } from "./git";

const checkoutConfig = [
	"-c",
	"core.protectNTFS=false",
	"-c",
	"core.protectHFS=true",
];
const devicePatterns = [
	"[Cc][Oo][Nn]",
	"[Pp][Rr][Nn]",
	"[Aa][Uu][Xx]",
	"[Nn][Uu][Ll]",
	"[Cc][Oo][Mm][1-9]",
	"[Ll][Pp][Tt][1-9]",
];

interface TreeEntry {
	mode: string;
	path: string;
}

async function treeEntries(cwd: string, commit: string): Promise<TreeEntry[]> {
	if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))
		fail("invalid checkout commit");
	const tree = await runGit(["ls-tree", "-r", "-t", "-z", commit], { cwd });
	if (tree.code !== 0) fail("could not inspect checkout tree");
	return tree.stdout
		.split("\0")
		.filter(Boolean)
		.map((entry) => ({
			mode: entry.slice(0, 6),
			path: entry.slice(entry.indexOf("\t") + 1),
		}));
}

function validateSparseTree(entries: TreeEntry[]): void {
	if (hasCaseCollision(entries.map((entry) => entry.path)).length)
		fail("checkout tree has a case collision");
	for (const entry of entries) {
		if (!["040000", "100644", "100755"].includes(entry.mode)) {
			fail("checkout tree contains a link or unsupported entry");
		}
		const parts = entry.path.split("/");
		const safeParts = parts.map((part, index) => {
			if (!hasWindowsDeviceName(part)) return part;
			if (index < 3 || parts[0] !== "profiles" || parts[2] !== "files") {
				fail("reserved name outside profile files");
			}
			return "device-placeholder";
		});
		if (
			/[<>:"|?*~\p{Cc}\uFFFD]/u.test(entry.path) ||
			parts.some((part) =>
				/[ .]\.|[ .]$|^(?:conin\$|conout\$|(?:com|lpt)[¹²³])(?:\.|$)/i.test(
					part,
				),
			)
		) {
			fail("unsafe Windows checkout path");
		}
		validateDestPath(safeParts.join("/"));
	}
}

/**
 * Git for Windows rejects device names even in sparse entries. Allow them in
 * the index only after pinning and validating both trees and excluding the
 * device names from the worktree. The exception is scoped to one Git process;
 * the clone retains Git's normal NTFS path protection.
 */
export async function windowsCheckoutArgs(
	cwd: string,
	commits: string[],
): Promise<string[]> {
	if (process.platform !== "win32") return [];
	const trees = await Promise.all(
		[...new Set(commits)].map((commit) => treeEntries(cwd, commit)),
	);
	if (
		!trees.some((entries) =>
			entries.some(({ path }) => hasWindowsDeviceName(path)),
		)
	)
		return [];
	trees.forEach(validateSparseTree);

	const excluded = devicePatterns.flatMap((pattern) => [
		`!${pattern}`,
		`!${pattern}.*`,
	]);
	const sparse = await runGit(
		[
			...checkoutConfig,
			"sparse-checkout",
			"set",
			"--no-cone",
			"--",
			"*",
			...excluded,
		],
		{ cwd },
	);
	if (sparse.code !== 0) fail("could not set safe sparse checkout");
	return checkoutConfig;
}

/** Returns false when the selected branch is unborn in an empty remote. */
export async function cloneWorkingTree(
	url: string,
	cwd: string,
	timeoutMs: number,
	branch: string,
	existingBranch = false,
): Promise<boolean> {
	const args = [
		"clone",
		"--origin",
		"origin",
		"--config",
		"core.autocrlf=false",
		"--config",
		"core.longpaths=true",
		"--no-checkout",
		...(existingBranch ? ["--single-branch", "--branch", branch] : []),
		"--",
		url,
		cwd,
	];
	if ((await runGit(args, { timeoutMs })).code !== 0) fail("git clone failed");

	const ref = `refs/heads/${branch}`;
	const remoteRef = `refs/remotes/origin/${branch}`;
	const head = await runGit(
		["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`],
		{ cwd },
	);
	if (head.code !== 0) {
		const refs = await runGit(
			["for-each-ref", "--format=%(refname)", "refs/remotes/origin/"],
			{ cwd },
		);
		if (refs.code !== 0)
			fail("Could not inspect the private repository branches");
		if (
			refs.stdout
				.split(/\r?\n/)
				.some((ref) => ref && ref !== "refs/remotes/origin/HEAD")
		) {
			fail("Selected branch does not exist in the private repository");
		}
	}

	if ((await runGit(["symbolic-ref", "HEAD", ref], { cwd })).code !== 0)
		fail("Could not select the configuration branch");
	if (head.code !== 0) return false;

	const commit = head.stdout.trim();
	const options = await windowsCheckoutArgs(cwd, [commit]);
	const checkout = await runGit(
		[...options, "read-tree", "--reset", "-u", commit],
		{ cwd, timeoutMs },
	);
	if (checkout.code !== 0) fail("git checkout failed");
	if (
		(await runGit(["update-ref", ref, commit], { cwd })).code !== 0 ||
		(await runGit(["branch", `--set-upstream-to=${remoteRef}`], { cwd }))
			.code !== 0
	) {
		fail("Could not set tracking for the configuration branch");
	}
	return true;
}
