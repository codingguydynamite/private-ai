import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import { createInterface } from "node:readline/promises";
import { dispatch } from "./protocol";
import { pendingRequest, requestPath, runTool } from "./run-tool";

async function main() {
	const [storage, id, connectionId, mode, requestId, approvalClient] =
		process.argv.slice(2);
	if (
		!storage ||
		!connectionId ||
		!isAbsolute(storage) ||
		basename(storage) !== id ||
		basename(dirname(storage)) !== "projects" ||
		!/^[a-f0-9]{12}$/.test(id ?? "")
	)
		throw new Error();
	if (mode === "approve") {
		if (approvalClient !== undefined && approvalClient !== "copilot")
			throw new Error();
		if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error();
		const request = pendingRequest.parse(
			JSON.parse(await readFile(await requestPath(storage, id), "utf8")),
		);
		if (
			request.requestId !== requestId ||
			requestId !==
				createHash("sha256").update(JSON.stringify(request.input)).digest("hex")
		)
			throw new Error();
		const terminal = createInterface({
			input: process.stdin,
			output: process.stdout,
		});
		try {
			const result = await runTool(storage, id, "applySync", request.input, {
				connectionId,
				copilot: approvalClient === "copilot",
				async approve(lines) {
					console.log(
						// biome-ignore lint/suspicious/noControlCharactersInRegex: Strip terminal control characters from the approval prompt.
						lines.join("\n").replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ""),
					);
					return (
						(await terminal.question(
							"Apply and publish these decisions? Type yes: ",
						)) === "yes"
					);
				},
			});
			console.log(JSON.stringify(result));
		} finally {
			terminal.close();
		}
		return;
	}
	if ((mode !== undefined && mode !== "copilot") || requestId !== undefined)
		throw new Error();
	const copilot = mode === "copilot";
	const stream = createInterface({ input: process.stdin, crlfDelay: Infinity });
	for await (const line of stream) {
		let value: unknown;
		try {
			value = JSON.parse(line);
		} catch {
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					id: null,
					error: { code: -32700, message: "Parse error" },
				})}\n`,
			);
			continue;
		}
		const reply = await dispatch(value, (name, args) =>
			runTool(storage, id, name, args, { copilot, connectionId }),
		);
		if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
	}
}
void main().catch(() => {
	console.error(
		"Private AI could not start or approve this request. Check the project connection and the current request ID.",
	);
	process.exitCode = 1;
});
