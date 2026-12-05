interface Configuration {
	get<T>(name: string, fallback: T): T;
}
export function readSettings(config: Configuration) {
	const get = config.get.bind(config);
	const afterGitChange = get<boolean | "off" | "review" | "pull">(
		"sync.afterGitChange",
		true,
	);
	return {
		remote: get("repositoryUrl", ""),
		branch: get("defaultBranch", "main"),
		patterns: get("managedPatterns", [
			"AGENTS.md",
			"CLAUDE.md",
			"GEMINI.md",
			".cursorrules",
			".windsurfrules",
			".clinerules",
			".github/copilot-instructions.md",
			".claude/",
			".codex/",
			".cursor/",
			".cline/",
		]),
		excludes: get<string[]>("excludePatterns", []),
		ignoreTarget: get<"exclude" | "gitignore" | "none">(
			"ignoreTarget",
			"exclude",
		),
		backupRetention: get("backupRetention", 10),
		maxRetries: get("sync.maxRetries", 3),
		afterGitChange: afterGitChange !== false && afterGitChange !== "off",
	};
}
export type Settings = ReturnType<typeof readSettings>;
