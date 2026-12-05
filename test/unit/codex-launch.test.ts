import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { codexLaunchArgs, findExecutable } from "../../src/ui/codex-launch";
import { tempDir } from "../helpers/temp";

it("skips missing executables and launches a path containing spaces directly", async () => {
	const dir = await tempDir();
	const binary = join(dir, "Codex CLI");
	await writeFile(binary, "");
	await chmod(binary, 0o755);
	expect(await findExecutable([join(dir, "missing"), dir, binary])).toBe(
		binary,
	);
	expect(await findExecutable([join(dir, "missing")])).toBeUndefined();
});

it("passes MCP paths as one config argument without shell quoting", () => {
	const paths = [
		"C:\\User Files\\it's me\\server.js",
		"C:\\User Files",
		"project",
	];
	const args = codexLaunchArgs(paths);
	expect(args.slice(0, 3)).toEqual([
		"-c",
		'mcp_servers.private-ai.command="node"',
		"-c",
	]);
	expect(
		JSON.parse(args[3].slice("mcp_servers.private-ai.args=".length)),
	).toEqual(paths);
});
