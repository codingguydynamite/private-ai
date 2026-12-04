import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { atomicWrite } from "../core/fsx";
import { resolveInside } from "../core/paths";
import { removePrivateAiSettings } from "./settings";

const extensionId = "codingguydynamite.private-ai";
const registryName = "." + extensionId + "-uninstall";

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function statIfExists(path: string) {
  return lstat(path).catch((error: unknown) => {
    if (!missing(error)) throw error;
    return undefined;
  });
}

async function storagePaths(storage: string) {
  const globalStorage = dirname(storage);
  if (basename(globalStorage) !== "globalStorage" || basename(storage) !== extensionId) {
    throw new Error("Unexpected Private AI storage location");
  }
  const home = await realpath(dirname(globalStorage));
  const parent = await resolveInside(home, "globalStorage");
  const stat = await statIfExists(parent);
  if (stat && !stat.isDirectory()) throw new Error("Invalid global storage directory");
  const target = await resolveInside(home, "globalStorage/" + extensionId);
  const targetStat = await statIfExists(target);
  if (targetStat && !targetStat.isDirectory()) throw new Error("Invalid Private AI storage directory");
  return { home, target };
}

function registryPath(installation: string): Promise<string> {
  return resolveInside(dirname(installation), registryName);
}

export async function trackUninstallStorage(installation: string, storage: string): Promise<void> {
  // The host runs the uninstall script without ExtensionContext. Keep the
  // locators outside versioned extension folders so they survive updates.
  const { target } = await storagePaths(storage);
  const uri = pathToFileURL(target).href;
  const registry = await registryPath(installation);
  await mkdir(registry, { recursive: true, mode: 0o700 });
  const name = createHash("sha256").update(uri).digest("hex") + ".uri";
  await atomicWrite(await resolveInside(registry, name), uri, 0o600);
}

async function clearSettings(home: string, storage: string): Promise<void> {
  const settings = await resolveInside(home, "settings.json");
  const stat = await statIfExists(settings);
  if (!stat) return;
  if (!stat.isFile()) throw new Error("Settings must be a regular file");
  const previous = await readFile(settings);
  const contents = previous.toString("utf8");
  if (!Buffer.from(contents).equals(previous)) throw new Error("Settings must be UTF-8");
  const next = removePrivateAiSettings(contents);
  if (next === contents) return;

  await mkdir(storage, { recursive: true });
  const backup = await resolveInside(storage, "uninstall-settings-" + randomUUID() + ".bak");
  await writeFile(backup, previous, { flag: "wx", mode: 0o600 });
  if (!(await readFile(settings)).equals(previous)) throw new Error("Settings changed during uninstall");
  await atomicWrite(settings, next, stat.mode & 0o777);
}

async function cleanProfile(registry: string, name: string): Promise<boolean> {
  const entry = await resolveInside(registry, name);
  if (!(await statIfExists(entry))?.isFile()) return false;
  const uri = await readFile(entry, "utf8");
  if (createHash("sha256").update(uri).digest("hex") + ".uri" !== name) return false;
  const storage = fileURLToPath(uri);
  const paths = await storagePaths(storage).catch(async (error: unknown) => {
    // VS Code can delete an entire profile before the extension is uninstalled.
    if (!missing(error)) throw error;
    await rm(entry, { force: true });
    return undefined;
  });
  if (!paths) return true;
  const { home, target } = paths;
  const settingsCleared = await clearSettings(home, target).then(() => true, () => false);
  await rm(target, { recursive: true, force: true, maxRetries: 3 });
  if (settingsCleared) await rm(entry, { force: true });
  return settingsCleared;
}

export async function cleanUninstalledExtension(installation: string): Promise<boolean> {
  const registry = await registryPath(installation);
  if (!(await statIfExists(registry))) return true;
  const entries = (await readdir(registry)).filter(name => /^[a-f0-9]{64}\.uri$/.test(name));
  const results = await Promise.all(entries.map(name => cleanProfile(registry, name).catch(() => false)));
  await rmdir(registry).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST" && !missing(error)) throw error;
  });
  return results.every(Boolean);
}
