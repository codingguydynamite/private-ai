import { workspacePrefix } from "../core/ignore";
import { validateDestPath } from "../core/paths";
import { runGit } from "./git";

export async function clientGitPath(
	root: string,
	dest: string,
): Promise<string | undefined> {
	validateDestPath(dest);
	const prefix = await workspacePrefix(root);
	return prefix === undefined ? undefined : validateDestPath(prefix + dest);
}

export async function clientFileIgnored(
	root: string,
	dest: string,
): Promise<boolean> {
	validateDestPath(dest);
	const result = await runGit(["check-ignore", "--quiet", "--", dest], {
		cwd: root,
	});
	if (result.code > 1 || result.code < 0)
		throw new Error("Git could not check the file's ignore rule");
	return result.code === 0;
}
