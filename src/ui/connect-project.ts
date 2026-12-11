import * as vscode from "vscode";
import { createProjectAndPush, linkProject } from "../core/project-ops";
import { listProjects } from "../core/projects";
import type { PrivateRepo } from "../git/private-repo";
import type { Services } from "./services";

const ui = vscode.window;

export function validateProjectName(value: string) {
	return /^[a-z0-9][a-z0-9-]{0,62}$/.test(value)
		? undefined
		: "Use 1–63 lowercase letters, digits or hyphens. Start with a letter or digit.";
}

export async function connectProject(
	s: Services,
	repo: PrivateRepo,
	remote: string,
) {
	const title = "Connect Repository (3/3)";
	const projects = await listProjects(repo.repoDir);
	const id = projects.length
		? await ui.showQuickPick(projects, {
				title,
				placeHolder: "Choose a project to link to this workspace folder",
			})
		: await ui.showInputBox({
				title,
				prompt:
					"No projects on this repository branch. Enter a project name to create and link it.",
				placeHolder: "team-config",
				validateInput: validateProjectName,
			});
	if (!id) {
		void ui.showInformationMessage(
			"Private repository connected. Project selection cancelled.",
		);
		return;
	}
	const { storage, state } = s;
	const uri = s.uri.toString();
	await ui.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: projects.length
				? "Linking project"
				: "Creating and linking project",
		},
		async () => {
			if (!projects.length)
				await createProjectAndPush(storage, repo, remote, id, "");
			const previous = (await state.listWorkspaceLinks()).find(
				(link) => link.workspaceUri === uri,
			);
			await linkProject(storage, state, repo, uri, id, remote, previous);
		},
	);
	void ui.showInformationMessage(
		`Private repository connected. Project "${id}" linked.`,
	);
}
