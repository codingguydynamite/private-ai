import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { atomicWrite, readIfExists } from "./fsx";
import { resolveInside } from "./paths";
import { StateStore } from "./state";

export async function projectStorage(
	globalStorage: string,
	workspaceUri: string,
) {
	const id = new StateStore(globalStorage).workspaceIdFor(workspaceUri);
	await mkdir(globalStorage, { recursive: true });
	return resolveInside(globalStorage, `projects/${id}`);
}

const schema = z.object({
	remote: z.string(),
	branch: z.string(),
	connectionId: z.string().uuid().nullable(),
});
export async function readConnection(storage: string) {
	const bytes = await readIfExists(join(storage, "connection.json"));
	if (bytes)
		return schema.parse(JSON.parse(Buffer.from(bytes).toString("utf8")));
}

export async function saveConnection(
	storage: string,
	remote: string,
	branch: string,
	connectionId: string | null = randomUUID(),
) {
	await atomicWrite(
		join(storage, "connection.json"),
		JSON.stringify({ remote, branch, connectionId }),
		0o600,
	);
	return connectionId;
}
