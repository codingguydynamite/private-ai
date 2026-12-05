import * as fs from "node:fs/promises";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	listProfileFiles,
	listProfiles,
	profileExists,
	readProfile,
	writeNewProfile,
} from "../../src/core/profiles";
import { tempDir } from "../helpers/temp";

describe("profiles", () => {
	let repo: string;
	beforeEach(async () => {
		repo = await tempDir();
	});

	async function file(id: string, dest: string) {
		const target = path.join(repo, "profiles", id, "files", dest);
		await fs.mkdir(path.dirname(target), { recursive: true });
		await fs.writeFile(target, "fixture");
	}

	it("discovers profiles by manifest and preserves an existing manifest", async () => {
		expect(await listProfiles(repo)).toEqual([]);
		await file("unfinished", "AGENTS.md");
		expect(await profileExists(repo, "unfinished")).toBe(false);
		expect(await writeNewProfile(repo, "client", "Client")).toEqual([
			"profiles/client/profile.json",
		]);
		await expect(
			writeNewProfile(repo, "client", "Replacement"),
		).rejects.toThrow();
		expect(
			JSON.parse(
				await fs.readFile(
					path.join(repo, "profiles/client/profile.json"),
					"utf8",
				),
			),
		).toEqual({ version: 1, description: "Client" });
		expect(await readProfile(repo, "client")).toEqual({
			version: 1,
			description: "Client",
		});
		expect(await listProfiles(repo)).toEqual(["client"]);
		expect(await listProfileFiles(repo, "client")).toEqual([]);
	});

	it("reads only the linked profile's own files, even when an old manifest contains extends", async () => {
		await writeNewProfile(repo, "shared", "");
		await writeNewProfile(repo, "client", "");
		await file("shared", "SHARED.md");
		await file("client", "AGENTS.md");
		await fs.writeFile(
			path.join(repo, "profiles/client/profile.json"),
			JSON.stringify({ version: 1, description: "", extends: ["shared"] }),
		);
		expect(await listProfileFiles(repo, "client")).toEqual([
			{
				dest: "AGENTS.md",
				origin: "client",
				repoPath: "profiles/client/files/AGENTS.md",
			},
		]);
	});

	it.each(["../escape", "Upper", "-first", "a".repeat(64)])(
		"rejects invalid id %s",
		async (id) => {
			await expect(writeNewProfile(repo, id, "")).rejects.toThrow();
			await expect(profileExists(repo, id)).rejects.toThrow();
		},
	);

	it("rejects an invalid manifest version", async () => {
		await writeNewProfile(repo, "client", "");
		await fs.writeFile(
			path.join(repo, "profiles/client/profile.json"),
			'{"version":2}',
		);
		await expect(readProfile(repo, "client")).rejects.toThrow();
	});

	it("rejects invalid destination paths in the file tree", async () => {
		await writeNewProfile(repo, "client", "");
		await file("client", ".git/config");
		await expect(listProfileFiles(repo, "client")).rejects.toThrow();
	});
});
