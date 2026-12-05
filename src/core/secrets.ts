const rules: readonly [string, RegExp][] = [
	["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
	["openai-key", /sk-[A-Za-z0-9_-]{20,}/],
	["github-token", /ghp_[A-Za-z0-9]{36}/],
	["github-pat", /github_pat_[A-Za-z0-9_]{20,}/],
	["aws-key", /AKIA[0-9A-Z]{16}/],
	["slack-token", /xox[baprs]-[A-Za-z0-9-]{10,}/],
	[
		"credential-assignment",
		/(api[_-]?key|token|secret|password)\s*[:=]\s*["']?[A-Za-z0-9_-]{16,}/i,
	],
];

export function scanSecrets(text: string): { rule: string; line: number }[] {
	const hits: { rule: string; line: number }[] = [];
	text.split(/\r\n?|\n/).forEach((value, index) => {
		for (const [rule, pattern] of rules) {
			if (pattern.test(value)) hits.push({ rule, line: index + 1 });
		}
	});
	return hits;
}
