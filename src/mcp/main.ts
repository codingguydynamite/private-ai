import { basename, dirname, isAbsolute } from "node:path";
import { createInterface } from "node:readline/promises";
import { dispatch } from "./protocol";
import { runTool } from "./run-tool";

async function main() {
	const [storage, id, connectionId, mode, ...extra] = process.argv.slice(2);
	if (
		!storage ||
		!connectionId ||
		!isAbsolute(storage) ||
		basename(storage) !== id ||
		basename(dirname(storage)) !== "projects" ||
		!/^[a-f0-9]{12}$/.test(id ?? "")
	)
		throw new Error();
	if ((mode !== undefined && mode !== "copilot") || extra.length > 0)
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
	console.error("Private AI could not start. Check the project connection.");
	process.exitCode = 1;
});
