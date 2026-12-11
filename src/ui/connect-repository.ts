import * as vscode from "vscode";
import { withLock } from "../core/project-ops";
import { readConnection, saveConnection } from "../core/project-storage";
import { GitError } from "../core/types";
import { isBranchName, listRemoteBranches } from "../git/branches";
import { validateRemoteUrl } from "../git/git";
import { type GitIdentity, PrivateRepo } from "../git/private-repo";
import { readGitIdentity } from "../git/private-repo-ops";
import { connectProject } from "./connect-project";
import type { Services } from "./services";

const ui = vscode.window;

async function selectBranch(
	remote: string,
	configured: string,
): Promise<{ branch: string; existing: boolean } | undefined> {
	const title = "Connect Repository (2/3)";
	let branches: string[];
	try {
		branches = await ui.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: "Finding repository branches",
			},
			() => listRemoteBranches(remote),
		);
	} catch {
		await ui.showWarningMessage(
			"Could not list branches. Check the repository address and your Git authentication.",
		);
		return;
	}

	if (branches.length) {
		const items = branches.map((branch) => ({
			label: branch,
			branch,
			description: branch === configured ? "Configured branch" : undefined,
		}));
		items.sort(
			(a, b) =>
				Number(b.branch === configured) - Number(a.branch === configured),
		);
		const selected = await ui.showQuickPick(
			[
				...items,
				{ label: "Enter branch name…", branch: "", description: undefined },
			],
			{
				title,
				placeHolder:
					"Choose the branch that will hold your configuration files",
			},
		);
		if (!selected) return;
		if (selected.branch) return { branch: selected.branch, existing: true };
	}

	const branch = await ui.showInputBox({
		title,
		prompt: branches.length
			? "Enter an existing branch name"
			: "Private AI will create and push the first commit on this branch",
		value: configured,
		validateInput: async (value) => {
			if (!(await isBranchName(value))) return "Enter a valid Git branch name";
			if (branches.length && !branches.includes(value))
				return "This branch does not exist in the repository";
		},
	});
	return branch ? { branch, existing: branches.length > 0 } : undefined;
}

async function completeIdentity(cwd: string): Promise<GitIdentity | undefined> {
	const current = await readGitIdentity(cwd);
	const name =
		current.name ||
		(
			await ui.showInputBox({ prompt: "Git author name for the private clone" })
		)?.trim();
	if (!name) return;
	const email =
		current.email ||
		(
			await ui.showInputBox({
				prompt: "Git author email for the private clone",
			})
		)?.trim();
	if (email) return { name, email };
}

export async function connectRepository(s: Services): Promise<void> {
	const current = await readConnection(s.storage);
	if (current?.connectionId && (await s.repo.isConnectedTo(current.remote))) {
		void ui.showInformationMessage(
			"This folder already has a connected repository.",
		);
		return;
	}
	const remote = await ui.showInputBox({
		title: "Connect Repository (1/3)",
		prompt: "Private Git repository URL or local path",
		placeHolder: "https://host/team/ai-config.git",
		value: s.settings.remote,
		validateInput: (value) => {
			try {
				validateRemoteUrl(value);
			} catch {
				return "Enter a supported remote without embedded credentials";
			}
		},
	});
	if (!remote) return;
	const selection = await selectBranch(remote, s.settings.branch);
	if (!selection) return;
	const { branch } = selection;

	const connected = await ui.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: "Connecting private repository",
		},
		async (progress) =>
			withLock(s.storage, async () => {
				progress.report({ message: "Checking local clone and Git identity" });
				const cloned = await s.repo.isCloned();
				if (cloned && !(await s.repo.isConnectedTo(remote))) {
					await ui.showWarningMessage(
						"Disconnect the current repository first.",
					);
					return;
				}
				if (cloned && (await s.repo.checkedOutBranch()) !== branch) {
					await ui.showWarningMessage(
						"The clone is on another branch. Disconnect it before choosing a different branch.",
					);
					return;
				}
				const previous = await readConnection(s.storage);
				const differentBranch = branch !== previous?.branch;
				const differentRemote = remote !== previous?.remote;
				if (
					(differentBranch || differentRemote) &&
					(await s.state.listWorkspaceLinks({ readOnly: true })).length
				) {
					await ui.showWarningMessage(
						"Unlink this project before changing its repository or branch.",
					);
					return;
				}

				const identity = await completeIdentity(
					cloned ? s.repo.repoDir : s.storage,
				);
				if (!identity) return;
				const repo = new PrivateRepo(s.repo.repoDir, branch);
				const message = selection.existing
					? "Cloning and configuring the selected branch"
					: "Initializing the selected branch";
				progress.report({
					message: cloned ? "Configuring existing clone" : message,
				});
				try {
					await repo.connect(remote, identity, selection.existing);
				} catch (error) {
					if (!(error instanceof GitError)) throw error;
					void ui.showWarningMessage(error.message);
					return;
				}
				progress.report({ message: "Saving connection settings" });
				if (
					!cloned ||
					!previous?.connectionId ||
					differentBranch ||
					differentRemote
				)
					await saveConnection(s.storage, remote, branch);
				return repo;
			}),
	);
	if (connected) await connectProject(s, connected, remote);
}
