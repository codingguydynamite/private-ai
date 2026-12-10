import { listTracked, workspacePrefix } from "../core/ignore";
import { validateDestPath } from "../core/paths";
import { matchesPattern, scanWorkspace } from "../core/scanner";
import { untrackCommand } from "../ui/outside-sync-guide";
import { quoteShellArgument } from "../ui/shell-arguments";

export async function listOutsideSync(
	root: string,
	patterns: string[],
	excludes: string[],
	knownPaths: string[],
) {
	const known = new Set(knownPaths);
	const tracked = await listTracked(root);
	const candidates = [...tracked].filter(
		(dest) => known.has(dest) || matchesPattern(dest, patterns),
	);
	const scan = await scanWorkspace(root, {
		patterns: [],
		excludes,
		extraDests: candidates,
		isTracked: (dest) => tracked.has(dest),
	});
	if (scan.skipped.some((item) => item.reason === "file-limit"))
		throw new Error("Workspace scan file limit reached");
	const prefix = await workspacePrefix(root);
	const files = scan.skipped
		.filter((item) => item.reason === "client-owned")
		.map((item) => item.dest)
		.sort()
		.map((dest) => {
			if (prefix === undefined) throw new Error("Project Git root changed");
			const path = validateDestPath(prefix + dest);
			const rewrite = (shell: "powershell" | "posix") =>
				`git filter-repo --sensitive-data-removal --invert-paths --path=${quoteShellArgument(path, shell)}`;
			return {
				dest,
				untrack: {
					powershell: untrackCommand(path, "powershell"),
					posix: untrackCommand(path, "posix"),
				},
				rewriteHistory: {
					powershell: rewrite("powershell"),
					posix: rewrite("posix"),
				},
			};
		});
	return {
		workspace: root,
		files,
		syncGuidance:
			"Offer to sync the listed files with Private AI. For files the user selects, show the matching untrack command to run from the project Git root. It keeps the working copy and stages removal. Review and commit the removal and ensure the path is ignored. Then use planSync, review the entire workspace plan with the user, and use applySync for the agreed changes.",
		historyGuidance:
			"Old commits retain the file. Only for a separate, explicit history cleanup request, show the rewriteHistory command for use in a fresh clone of the project repository with git-filter-repo installed. Include any former paths and coordinate with collaborators before publishing rewritten history.",
		historyGuide:
			"https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository",
	};
}
