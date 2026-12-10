import { access as canAccess } from "node:fs/promises";
import * as v from "vscode";
import { version } from "../../package.json";
import { projectStorage } from "../core/project-storage";
import { StateStore } from "../core/state";
import { loadAccess } from "../mcp/access";
import { mcpRuntimePath } from "./mcp-runtime";

interface McpHost {
	lm: {
		registerMcpServerDefinitionProvider(
			id: string,
			provider: {
				onDidChangeMcpServerDefinitions: v.Event<void>;
				provideMcpServerDefinitions(): Promise<object[]>;
			},
		): v.Disposable;
	};
	McpStdioServerDefinition: new (
		label: string,
		command: string,
		args: string[],
		env: Record<string, string>,
		version: string,
	) => object;
}

function mcpHost() {
	// The sync extension also supports editor versions from before the MCP API.
	if (!("lm" in v) || !("McpStdioServerDefinition" in v)) return;
	const host = v as typeof v & Partial<McpHost>;
	const { lm, McpStdioServerDefinition } = host;
	if (
		typeof lm?.registerMcpServerDefinitionProvider === "function" &&
		typeof McpStdioServerDefinition === "function"
	) {
		return { lm, McpStdioServerDefinition };
	}
}

export function supportsCopilotMcp(): boolean {
	return mcpHost() !== undefined;
}

export function installCopilotMcp(
	ctx: v.ExtensionContext,
): (() => void) | undefined {
	const host = mcpHost();
	if (!ctx.globalStorageUri || !host) return;
	const globalStorage = ctx.globalStorageUri.fsPath;
	const server = mcpRuntimePath(ctx);
	const state = new StateStore(globalStorage);
	const changed = new v.EventEmitter<void>();
	const registration = host.lm.registerMcpServerDefinitionProvider(
		"privateAiConfig.copilot",
		{
			onDidChangeMcpServerDefinitions: changed.event,
			async provideMcpServerDefinitions() {
				const folders = v.workspace.workspaceFolders ?? [];
				if (!v.workspace.isTrusted || !folders.length) return [];
				if (
					!(await canAccess(server).then(
						() => true,
						() => false,
					))
				)
					return [];
				const definitions = await Promise.all(
					folders.map(async (folder) => {
						const id = state.workspaceIdFor(folder.uri.toString());
						const storage = await projectStorage(
							globalStorage,
							folder.uri.toString(),
						);
						const grant = await loadAccess(storage, id, true).catch(
							() => undefined,
						);
						if (grant?.access.root !== folder.uri.fsPath) return [];
						const label =
							folders.length === 1
								? "Private AI"
								: `Private AI (${folder.name}, ${id})`;
						return [
							new host.McpStdioServerDefinition(
								label,
								"node",
								[server, storage, id, grant.access.connectionId, "copilot"],
								{},
								version,
							),
						];
					}),
				);
				return definitions.flat();
			},
		},
	);
	ctx.subscriptions.push(changed, registration);
	return () => changed.fire();
}
