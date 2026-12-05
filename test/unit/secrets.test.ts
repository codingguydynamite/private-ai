import { expect, it } from "vitest";
import { scanSecrets } from "../../src/core/secrets";

it.each([
	[
		"private-key",
		"-----BEGIN RSA PRIVATE KEY-----",
		"-----BEGIN PUBLIC KEY-----",
	],
	["openai-key", `sk-${"a".repeat(20)}`, `sk-${"a".repeat(19)}`],
	["github-token", `ghp_${"A".repeat(36)}`, `ghp_${"A".repeat(35)}`],
	[
		"github-pat",
		`github_pat_${"_".repeat(20)}`,
		`github_pat_${"_".repeat(19)}`,
	],
	["aws-key", `AKIA${"1".repeat(16)}`, `AKIA${"1".repeat(15)}`],
	["slack-token", `xoxb-${"a".repeat(10)}`, `xoxb-${"a".repeat(9)}`],
	["credential-assignment", `API_KEY = '${"a".repeat(16)}`, "token=short"],
])("detects %s and returns only its rule and line", (rule, hit, miss) => {
	expect(scanSecrets(`${miss}\r\n${hit}`)).toEqual([{ rule, line: 2 }]);
});
