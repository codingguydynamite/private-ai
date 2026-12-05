import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import * as v from "vscode";
import { applyIgnore } from "../core/ignore";
import {
	Blocked,
	createProfileAndPush,
	linkProject,
	unlinkProject,
	withLock,
} from "../core/profile-ops";
import { listProfiles } from "../core/profiles";
import type { BlockReason } from "../core/types";
import {
	connectRepository,
	rememberDisconnectedSource,
	rememberedConnection,
} from "./connect-repository";
import { configureMcp } from "./mcp-setup";
import { folder, type Services } from "./services";
import { syncCommand } from "./sync-command";

const ui = v.window;
const config = () => v.workspace.getConfiguration("privateAiConfig");

export const handledCommands = [
	"configureMcp",
	"connectRepository",
	"disconnectRepository",
	"createProfile",
	"linkProject",
	"unlinkProject",
	"sync",
	"pull",
	"showStatus",
	"openRepository",
	"configureManagedFiles",
] as const;

export async function showBlocked(s: Services, reason: BlockReason) {
	if (reason === "locked") return;
	const messages: Record<Exclude<BlockReason, "locked">, string> = {
		"not-connected": "Connect a private repository to continue.",
		"not-linked": "Link this workspace folder to a profile to continue.",
		"clone-busy":
			"Finish the merge or rebase in the private clone to continue.",
		"clone-wrong-branch":
			"Switch the private clone to the configured branch to continue.",
		"clone-dirty": "The private clone has uncommitted changes.",
		"clone-unpushed":
			"The private clone has commits that still need to be pushed.",
		offline:
			"The private repository could not be reached. Check the connection and retry.",
		auth: "Git could not authenticate to the private repository. Check your Git credentials and retry.",
	};
	const actions: Partial<Record<BlockReason, string[]>> = {
		"not-connected": ["Connect"],
		"not-linked": ["Link project"],
		"clone-busy": ["Open repository"],
		"clone-wrong-branch": ["Open repository"],
		"clone-dirty": ["Open repository", "Back up and discard"],
		"clone-unpushed": ["Retry push", "Discard local commits"],
	};
	const choices = actions[reason];
	if (!choices) {
		void ui.showWarningMessage(messages[reason]);
		return;
	}
	const action = await ui.showWarningMessage(messages[reason], ...choices);
	if (action === "Connect") return connectRepository(s);
	if (action === "Link project") return command("linkProject", s);
	if (action === "Open repository") return openRepo(s);
	if (!action) return;
	if (
		action === "Discard local commits" &&
		(await ui.showWarningMessage(
			"Archive the local clone and reconnect? Workspace files stay in place and can be published in the next sync.",
			{ modal: true },
			"Discard",
		)) !== "Discard"
	)
		return;
	await withLock(s.storage, async () => {
		if ((await s.repo.preflight(s.settings.remote)) !== reason) return;
		const backup = join(s.storage, "backups", "_clone", randomUUID());
		if (action === "Retry push") {
			if ((await s.repo.push()) !== "ok") throw new Error("Push failed");
		}
		if (action === "Back up and discard") await s.repo.backupAndDiscard(backup);
		if (action === "Discard local commits") {
			await fs.mkdir(join(s.storage, "backups", "_clone"), { recursive: true });
			await fs.rename(s.repo.repoDir, backup);
			await s.repo.connect(s.settings.remote);
		}
	});
}
function openRepo(s: Services) {
	return v.commands.executeCommand(
		"vscode.openFolder",
		v.Uri.file(s.repo.repoDir),
		true,
	);
}
export async function command(
	name: (typeof handledCommands)[number],
	s: Services,
) {
	const { settings, repo, state, storage } = s;
	switch (name) {
		case "configureMcp":
			return configureMcp(s);
		case "sync":
		case "pull":
		case "showStatus":
			return syncCommand(name, s);
		case "configureManagedFiles":
			return v.commands.executeCommand(
				"workbench.action.openSettings",
				"@id:privateAiConfig.managedPatterns",
			);
		case "openRepository":
			return openRepo(s);
		case "connectRepository":
			return connectRepository(s);
		case "disconnectRepository": {
			if (
				(await ui.showWarningMessage(
					"Remove the private clone from this machine? Project links and baselines are kept.",
					{ modal: true },
					"Disconnect",
				)) !== "Disconnect"
			)
				return;
			return withLock(storage, async () => {
				const reason = await repo.preflight(settings.remote);
				if (reason) throw new Blocked(reason);
				await rememberDisconnectedSource(s);
				await fs.rm(repo.repoDir, { recursive: true });
				await config().update(
					"repositoryUrl",
					"",
					v.ConfigurationTarget.Global,
				);
			});
		}
		case "createProfile": {
			const id = await ui.showInputBox({
				prompt: "New profile ID",
				validateInput: (x) =>
					/^[a-z0-9][a-z0-9-]{0,62}$/.test(x)
						? undefined
						: "Use lowercase letters, digits or hyphens",
			});
			if (!id) return;
			const description = await ui.showInputBox({
				prompt: "Profile description",
			});
			if (description === undefined) return;
			await createProfileAndPush(
				storage,
				repo,
				settings.remote,
				id,
				description,
			);
			return;
		}
		case "linkProject":
		case "unlinkProject": {
			const f = await folder();
			if (!f) return;
			const uri = f.uri.toString();
			if (name === "linkProject") {
				const profiles = await ui.withProgress(
					{
						location: v.ProgressLocation.Notification,
						title: "Loading private profiles",
					},
					async () => {
						if (!(await repo.isCloned())) throw new Blocked("not-connected");
						return listProfiles(repo.repoDir);
					},
				);
				const id = await ui.showQuickPick(profiles, {
					placeHolder: "Link this workspace folder to a profile",
				});
				if (!id) return;
				await ui.withProgress(
					{
						location: v.ProgressLocation.Notification,
						title: "Checking repository and linking project",
					},
					() => linkProject(storage, state, repo, uri, id, settings.remote),
				);
				void ui
					.showInformationMessage("Project linked. Sync now?", "Sync")
					.then((action) => {
						if (action === "Sync")
							return v.commands.executeCommand("privateAiConfig.sync", uri);
					});
			} else {
				const p = (await state.listProjects()).find(
					(p) => p.workspaceUri === uri,
				);
				if (!p) throw new Blocked("not-linked");
				const keepIgnored = "Keep Ignored by Git";
				const allowTracking = "Allow Git to Track";
				const managesIgnoreRules = settings.ignoreTarget !== "none";
				const buttons = managesIgnoreRules
					? [keepIgnored, allowTracking]
					: ["Unlink Project"];
				const detail = managesIgnoreRules
					? `${keepIgnored} keeps the rules Private AI added. ${allowTracking} removes those rules, so your AI files may appear in Source Control and can be added to future commits.`
					: "Your Git ignore rules stay as they are.";
				const answer = await ui.showWarningMessage(
					"Unlink this project from Private AI?",
					{
						modal: true,
						detail: `All your files stay in place. Private AI stops syncing this folder.\n\n${detail}`,
					},
					...buttons,
				);
				if (!answer) return;
				await unlinkProject(storage, state, p, {
					source: async () =>
						settings.remote ? settings : rememberedConnection(s),
					cleanup:
						answer === allowTracking
							? async () => {
									await applyIgnore(
										f.uri.fsPath,
										settings.ignoreTarget,
										[],
										join(storage, "backups", p.id, randomUUID()),
									);
								}
							: undefined,
				});
			}
			return;
		}
	}
}
