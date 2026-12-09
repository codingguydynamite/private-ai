import { isAbsolute } from "node:path";
import { z } from "zod";
import { readIfExists } from "../core/fsx";
import { resolveInside } from "../core/paths";
import { readConnection } from "../core/project-storage";
import { StateStore } from "../core/state";

export const accessSchema = z.object({
	connectionId: z.string().uuid(),
	root: z.string().refine(isAbsolute),
	projectId: z.string().regex(/^[a-f0-9]{12}$/),
	linkedAt: z.string(),
	profile: z.string(),
	copilot: z.literal(true).optional(),
	settings: z.object({
		remote: z.string().min(1),
		branch: z.string().min(1),
		patterns: z.array(z.string()),
		excludes: z.array(z.string()),
		backupRetention: z.number().int().nonnegative(),
		maxRetries: z.number().int().positive(),
		ignoreTarget: z.enum(["none", "exclude", "gitignore"]),
	}),
});
export function accessPath(storage: string, id: string) {
	if (!/^[a-f0-9]{12}$/.test(id)) throw new Error("Invalid project");
	return resolveInside(storage, `mcp/${id}/access.json`);
}
export function settingsPath(storage: string, id: string) {
	if (!/^[a-f0-9]{12}$/.test(id)) throw new Error("Invalid project");
	return resolveInside(storage, `mcp/${id}/settings.json`);
}
export async function loadAccess(storage: string, id: string, copilot = false) {
	const state = new StateStore(storage);
	const bytes = await readIfExists(await accessPath(storage, id));
	if (!bytes) throw new Error("Configure MCP access first");
	const access = accessSchema.parse(JSON.parse(Buffer.from(bytes).toString()));
	const connection = await readConnection(storage);
	if (
		connection?.connectionId !== access.connectionId ||
		connection.remote !== access.settings.remote ||
		connection.branch !== access.settings.branch
	)
		throw new Error("Connection changed");
	if (copilot && !access.copilot)
		throw new Error("Connect GitHub Copilot for this project first");
	const current = await readIfExists(await settingsPath(storage, id));
	if (current) {
		const settings = accessSchema.shape.settings.parse(
			JSON.parse(Buffer.from(current).toString()),
		);
		if (
			access.settings.remote !== settings.remote ||
			access.settings.branch !== settings.branch
		)
			throw new Error("Connection changed");
		access.settings = settings;
	}
	const project = (await state.listProjects({ readOnly: true })).find(
		(p) => p.id === id,
	);
	if (
		!project ||
		state.projectIdFor(project.workspaceUri) !== id ||
		access.projectId !== id ||
		project.linkedAt !== access.linkedAt ||
		project.profileId !== access.profile
	)
		throw new Error("Link changed");
	return { access, project, state };
}
