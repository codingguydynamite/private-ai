import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
	cleanUninstalledExtension,
	trackUninstallStorage,
} from "../../src/uninstall/cleanup";
import { prepareInstallation } from "../../src/uninstall/installation";
import { removePrivateAiSettings } from "../../src/uninstall/settings";
import { tempDir } from "../helpers/temp";

const id = "codingguydynamite.private-ai";

it("keeps unrelated JSONC settings and comments, including nested lookalike keys", () => {
	const contents =
		'\uFEFF{\r\n  // User settings\r\n  "privateAiConfig.repositoryUrl": "file:///private",\r\n  "other": {"privateAiConfig.sync.afterGitChange": true, "value": ["//}",],},\r\n  "privateAiConfig.chat.shareConflictContent": true\r\n}\r\n';
	const next = removePrivateAiSettings(contents);
	expect(next).toEqual(
		'\uFEFF{\r\n  // User settings\r\n  \r\n  "other": {"privateAiConfig.sync.afterGitChange": true, "value": ["//}",],}\r\n  \r\n}\r\n',
	);
	expect(removePrivateAiSettings(next)).toBe(next);
	expect(removePrivateAiSettings("// No settings yet\n")).toBe(
		"// No settings yet\n",
	);
	expect(
		JSON.parse(
			removePrivateAiSettings(
				'{"privateAiConfig.x":true,"privateAiConfig.y":false}',
			),
		),
	).toEqual({});
	expect(() =>
		removePrivateAiSettings('{"privateAiConfig.x": /* invalid */ }'),
	).toThrow();
});

async function setup() {
	const root = await tempDir();
	const extensions = join(root, "extensions");
	const previous = join(extensions, `${id}-1.0.0`);
	const current = join(extensions, `${id}-1.1.0`);
	const user = join(root, "User");
	const storage = join(user, "globalStorage", id);
	await Promise.all([
		mkdir(previous, { recursive: true }),
		mkdir(current, { recursive: true }),
		mkdir(storage, { recursive: true }),
	]);
	return { root, previous, current, user, storage };
}

it("archives stale connections on same-version replacement but preserves upgrades and reloads", async () => {
	const { previous, current, storage } = await setup();
	const data = join(storage, "projects", "abcdef123456");
	await mkdir(data, { recursive: true });
	await writeFile(join(data, "connection.json"), "saved");
	await prepareInstallation(previous, storage, "1.0.0");
	await prepareInstallation(current, storage, "1.1.0");
	await prepareInstallation(current, storage, "1.1.0");
	expect(await readFile(join(data, "connection.json"), "utf8")).toBe("saved");
	await rename(current, `${current}-old`);
	await mkdir(current);
	const archive = await prepareInstallation(current, storage, "1.1.0");
	await expect(readFile(join(data, "connection.json"))).rejects.toMatchObject({
		code: "ENOENT",
	});
	expect(
		await readFile(
			join(archive ?? "", "abcdef123456", "connection.json"),
			"utf8",
		),
	).toBe("saved");
	await mkdir(data, { recursive: true });
	await writeFile(join(data, "connection.json"), "new");
	await prepareInstallation(current, storage, "1.1.0");
	expect(await readFile(join(data, "connection.json"), "utf8")).toBe("new");
});

it("cleans registered profiles on uninstall and preserves workspace files, Git ignores and sibling storage", async () => {
	const { root, previous, current, user, storage } = await setup();
	const profile = join(user, "profiles", "test-profile");
	const profileStorage = join(profile, "globalStorage", id);
	const workspace = join(root, "project");
	const sibling = join(user, "globalStorage", "another-extension");
	const dirs = [
		join(storage, "repo"),
		join(storage, "state"),
		join(storage, "backups"),
		join(storage, "mcp"),
		profileStorage,
		workspace,
		sibling,
	];
	await Promise.all(dirs.map((dir) => mkdir(dir, { recursive: true })));
	await Promise.all(
		dirs.map((dir) => writeFile(join(dir, "data"), "contents")),
	);
	await writeFile(join(workspace, "AGENTS.md"), "working copy\r\n");
	await writeFile(join(workspace, ".gitignore"), "/AGENTS.md\n");
	for (const home of [user, profile]) {
		await writeFile(
			join(home, "settings.json"),
			'{"editor.fontSize":15,"privateAiConfig.sync.afterGitChange":false}',
		);
	}

	await trackUninstallStorage(previous, storage);
	await trackUninstallStorage(current, profileStorage);
	expect(await readFile(join(storage, "repo", "data"), "utf8")).toBe(
		"contents",
	);
	expect(await cleanUninstalledExtension(current)).toBe(true);
	expect(await cleanUninstalledExtension(current)).toBe(true);

	for (const dir of [storage, profileStorage])
		await expect(readFile(join(dir, "data"))).rejects.toMatchObject({
			code: "ENOENT",
		});
	for (const home of [user, profile]) {
		expect(
			JSON.parse(await readFile(join(home, "settings.json"), "utf8")),
		).toEqual({ "editor.fontSize": 15 });
	}
	expect(await readFile(join(sibling, "data"), "utf8")).toBe("contents");
	expect(await readFile(join(workspace, "AGENTS.md"), "utf8")).toBe(
		"working copy\r\n",
	);
	expect(await readFile(join(workspace, ".gitignore"), "utf8")).toBe(
		"/AGENTS.md\n",
	);
});

it("refuses a registered storage directory replaced by a file", async () => {
	const { current, user, storage } = await setup();
	await writeFile(
		join(user, "settings.json"),
		'{"privateAiConfig.ignoreTarget":"none"}',
	);
	await trackUninstallStorage(current, storage);
	await rmdir(storage);
	await writeFile(storage, "unrelated file");
	expect(await cleanUninstalledExtension(current)).toBe(false);
	expect(await readFile(storage, "utf8")).toBe("unrelated file");
	expect(await readFile(join(user, "settings.json"), "utf8")).toContain(
		"privateAiConfig.ignoreTarget",
	);
});

it("removes extension data when settings are invalid and leaves those settings available to repair", async () => {
	const { current, user, storage } = await setup();
	const invalid = '{"privateAiConfig.repositoryUrl": }';
	await writeFile(join(user, "settings.json"), invalid);
	await writeFile(join(storage, "data"), "contents");
	await trackUninstallStorage(current, storage);

	expect(await cleanUninstalledExtension(current)).toBe(false);
	await expect(readFile(join(storage, "data"))).rejects.toMatchObject({
		code: "ENOENT",
	});
	expect(await readFile(join(user, "settings.json"), "utf8")).toBe(invalid);
	await writeFile(
		join(user, "settings.json"),
		'{"privateAiConfig.repositoryUrl":"local"}',
	);
	expect(await cleanUninstalledExtension(current)).toBe(true);
	expect(await readFile(join(user, "settings.json"), "utf8")).toBe("{}");
});
