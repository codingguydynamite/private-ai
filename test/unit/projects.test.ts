import * as fs from "node:fs/promises";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	listProjectFiles,
	listProjects,
	projectExists,
	readProject,
	writeNewProject,
} from "../../src/core/projects";
import { tempDir } from "../helpers/temp";

describe("projects", () => {
	let repo: string;
	beforeEach(async () => {
		repo = await tempDir();
	});

	async function file(id: string, dest: string) {
		const target = path.join(repo, "projects", id, "files", dest);
		await fs.mkdir(path.dirname(target), { recursive: true });
		await fs.writeFile(target, "fixture");
	}

	it("discovers projects by manifest and preserves an existing manifest", async () => {
		expect(await listProjects(repo)).toEqual([]);
		await file("unfinished", "AGENTS.md");
		expect(await projectExists(repo, "unfinished")).toBe(false);
		expect(await writeNewProject(repo, "client", "Client")).toEqual([
			"projects/client/project.json",
		]);
		await expect(
			writeNewProject(repo, "client", "Replacement"),
		).rejects.toThrow();
		expect(
			JSON.parse(
				await fs.readFile(
					path.join(repo, "projects/client/project.json"),
					"utf8",
				),
			),
		).toEqual({ version: 1, description: "Client" });
		expect(await readProject(repo, "client")).toEqual({
			version: 1,
			description: "Client",
		});
		expect(await listProjects(repo)).toEqual(["client"]);
		expect(await listProjectFiles(repo, "client")).toEqual([]);
	});

	it("reads only the linked project's own files, even when an old manifest contains extends", async () => {
		await writeNewProject(repo, "shared", "");
		await writeNewProject(repo, "client", "");
		await file("shared", "SHARED.md");
		await file("client", "AGENTS.md");
		await fs.writeFile(
			path.join(repo, "projects/client/project.json"),
			JSON.stringify({ version: 1, description: "", extends: ["shared"] }),
		);
		expect(await listProjectFiles(repo, "client")).toEqual([
			{
				dest: "AGENTS.md",
				origin: "client",
				repoPath: "projects/client/files/AGENTS.md",
			},
		]);
	});

	it.each(["../escape", "Upper", "-first", "a".repeat(64)])(
		"rejects invalid id %s",
		async (id) => {
			await expect(writeNewProject(repo, id, "")).rejects.toThrow();
			await expect(projectExists(repo, id)).rejects.toThrow();
		},
	);

	it("rejects an invalid manifest version", async () => {
		await writeNewProject(repo, "client", "");
		await fs.writeFile(
			path.join(repo, "projects/client/project.json"),
			'{"version":2}',
		);
		await expect(readProject(repo, "client")).rejects.toThrow();
	});

	it("rejects invalid destination paths in the file tree", async () => {
		await writeNewProject(repo, "client", "");
		await file("client", ".git/config");
		await expect(listProjectFiles(repo, "client")).rejects.toThrow();
	});
});
