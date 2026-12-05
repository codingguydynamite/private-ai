import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

export async function findExecutable(
	paths: string[],
): Promise<string | undefined> {
	for (const path of paths) {
		if (!isAbsolute(path)) continue;
		try {
			if (!(await stat(path)).isFile()) continue;
			await access(path, constants.X_OK);
			return path;
		} catch {
			/* Continue to the next installation. */
		}
	}
}

export function codexLaunchArgs(mcpArgs: string[]): string[] {
	return [
		"-c",
		'mcp_servers.private-ai.command="node"',
		"-c",
		`mcp_servers.private-ai.args=${JSON.stringify(mcpArgs)}`,
	];
}

export async function resolveCodex(extensionPath?: string) {
	const windows = process.platform === "win32";
	const name = windows ? "codex.exe" : "codex";
	const candidates: string[] = [];
	if (extensionPath) {
		const os = windows
			? "windows"
			: process.platform === "darwin"
				? "macos"
				: process.platform;
		const arch =
			process.arch === "x64"
				? "x86_64"
				: process.arch === "arm64"
					? "aarch64"
					: process.arch;
		candidates.push(
			join(extensionPath, "bin", `${os}-${arch}`, name),
			join(extensionPath, "bin", `${process.platform}-${process.arch}`, name),
		);
	}
	const dirs = (process.env.PATH ?? "")
		.split(delimiter)
		.map((p) => p.replace(/^"|"$/g, ""))
		.filter(isAbsolute);
	candidates.push(
		...dirs.map((dir) => join(dir, name)),
		join(homedir(), ".local", "bin", name),
	);
	const binary = await findExecutable(candidates);
	if (binary) return { binary, prefix: [] as string[] };
	if (!windows) return;

	// npm on Windows installs a shell shim. Start its JS entry with Node so
	// the terminal's shell never interprets the TOML or the workspace path.
	const entry = await findExecutable(
		dirs.map((dir) =>
			join(dir, "node_modules", "@openai", "codex", "bin", "codex.js"),
		),
	);
	const node =
		entry && (await findExecutable(dirs.map((dir) => join(dir, "node.exe"))));
	if (node && entry) return { binary: node, prefix: [entry] };

	let desktop =
		process.env.CODEX_ELECTRON_RESOURCES_PATH &&
		(await findExecutable([
			join(process.env.CODEX_ELECTRON_RESOURCES_PATH, name),
		]));
	if (!desktop && process.env.SystemRoot) {
		try {
			const powershell = join(
				process.env.SystemRoot,
				"System32",
				"WindowsPowerShell",
				"v1.0",
				"powershell.exe",
			);
			const { stdout } = await promisify(execFile)(
				powershell,
				[
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					"Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 -ExpandProperty InstallLocation",
				],
				{ windowsHide: true, timeout: 8000 },
			);
			if (isAbsolute(stdout.trim()))
				desktop = await findExecutable([
					join(stdout.trim(), "app", "resources", name),
				]);
		} catch {
			/* The desktop package may be absent or unavailable on this host. */
		}
	}
	return desktop ? { binary: desktop, prefix: [] as string[] } : undefined;
}
