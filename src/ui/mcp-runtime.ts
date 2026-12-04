import * as v from "vscode";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite, readIfExists } from "../core/fsx";
import { StateStore } from "../core/state";
import { accessPath, settingsPath } from "../mcp/access";
import { readSettings } from "./settings";

export function mcpRuntimePath(ctx: v.ExtensionContext) {
  return join(ctx.globalStorageUri.fsPath, "mcp", "server.js");
}

export async function installMcpRuntime(ctx: v.ExtensionContext) {
  const target = mcpRuntimePath(ctx);
  const source = await readFile(join(ctx.extensionPath, "dist", "mcp.js"));
  const installed = await readIfExists(target);
  if (!installed || !source.equals(installed)) await atomicWrite(target, source);
  return target;
}

// Keep registrations valid across extension upgrades and keep the external
// process in sync with changes to managed paths for an open linked workspace.
export function maintainMcpAccess(ctx: v.ExtensionContext, onRefresh?: () => void) {
  if (!ctx.globalStorageUri) return;
  async function refresh() {
    const storage = ctx.globalStorageUri.fsPath;
    if (!(await readIfExists(mcpRuntimePath(ctx)))) return;
    await installMcpRuntime(ctx);
    const state = new StateStore(storage);
    const settings = readSettings(v.workspace.getConfiguration("privateAiConfig"));
    for (const folder of v.workspace.workspaceFolders ?? []) {
      const id = state.projectIdFor(folder.uri.toString());
      if (await readIfExists(await accessPath(storage, id))) {
        await atomicWrite(await settingsPath(storage, id), JSON.stringify(settings));
      }
    }
  }
  let pending = Promise.resolve();
  const schedule = () => {
    pending = pending.then(refresh).then(onRefresh).catch(() => {
      void v.window.showWarningMessage("Could not refresh the external Private AI connection.");
    });
  };
  schedule();
  ctx.subscriptions.push(
    v.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("privateAiConfig")) schedule();
    }),
    v.workspace.onDidChangeWorkspaceFolders(schedule),
  );
}
