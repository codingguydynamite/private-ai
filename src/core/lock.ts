// Cross-process lock for one project checkout.
import { randomUUID } from "node:crypto";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { z } from "zod";

import { atomicWrite, readIfExists, removeIfExists } from "./fsx";

/** The holder rewrites its heartbeat every 30 seconds. */
export const HEARTBEAT_MS = 30_000;
/** A lock is stale when its heartbeat is older than 2 minutes. */
export const STALE_MS = 2 * 60_000;

/** Handle returned by `acquireLock`; `release` stops the heartbeat and removes the lock. */
export interface LockHandle {
	release(): Promise<void>;
}

const OwnerSchema = z.object({
	token: z.string().uuid().optional(),
	pid: z.number().int().nonnegative(),
	heartbeat: z.number(),
});
type Owner = z.infer<typeof OwnerSchema>;

/**
 * Whether a process with the given pid currently exists.
 * `process.kill(pid, 0)` sends no signal: it succeeds when the process
 * exists (even if it belongs to another user, in which case EPERM is
 * thrown — still alive) and fails with ESRCH when it does not.
 * pid 0 (or negative) never names a process, so it reads as dead.
 */
export function isPidAlive(pid: number): boolean {
	if (pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

async function readOwner(ownerPath: string): Promise<Owner | undefined> {
	const raw = await readIfExists(ownerPath);
	if (raw === undefined) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(raw));
	} catch {
		return undefined;
	}
	const result = OwnerSchema.safeParse(parsed);
	if (!result.success) {
		return undefined;
	}
	return result.data;
}

function isLive(owner: Owner, now: number): boolean {
	return isPidAlive(owner.pid) && now - owner.heartbeat <= STALE_MS;
}

async function writeOwn(ownerPath: string, token: string): Promise<void> {
	const json = `${JSON.stringify({ token, pid: process.pid, heartbeat: Date.now() }, null, 2)}\n`;
	await atomicWrite(ownerPath, json);
}

function makeHandle(ownerPath: string, token: string): LockHandle {
	let pending = Promise.resolve();
	const timer = setInterval(() => {
		// A failed refresh just lets the lock age out; never throw from a timer.
		pending = pending
			.then(async () => {
				if ((await readOwner(ownerPath))?.token === token)
					await writeOwn(ownerPath, token);
			})
			.catch(() => {});
	}, HEARTBEAT_MS);
	timer.unref();

	let released = false;
	return {
		async release(): Promise<void> {
			if (released) return;
			released = true;
			clearInterval(timer);
			await pending;
			// Only remove the lock when it is still ours, so a lock that was
			// taken over from us while this process was unresponsive is kept.
			const owner = await readOwner(ownerPath);
			if (owner?.token === token) {
				await removeIfExists(ownerPath);
			}
		},
	};
}

/**
 * Acquire the global-storage lock for `rootDir`.
 * Returns a handle, or undefined when another live lock is held.
 */
export async function acquireLock(
	rootDir: string,
): Promise<LockHandle | undefined> {
	const lockDir = path.join(rootDir, "lock");
	const ownerPath = path.join(lockDir, "owner.json");

	await fsp.mkdir(rootDir, { recursive: true });
	const token = randomUUID();
	const candidate = await fsp.mkdtemp(path.join(rootDir, ".lock-"));
	const record = path.join(candidate, "owner.json");
	// Rename a populated directory so contenders can only observe complete records.
	async function claim() {
		try {
			await fsp.rmdir(lockDir);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST")
				throw error;
		}
		try {
			await fsp.rename(candidate, lockDir);
			return makeHandle(ownerPath, token);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(code ?? ""))
				throw error;
			if (!(await fsp.stat(lockDir).catch(() => undefined))?.isDirectory())
				throw error;
		}
	}
	try {
		await writeOwn(record, token);
		const acquired = await claim();
		if (acquired) return acquired;
		const owner = await readOwner(ownerPath);
		if (owner && isLive(owner, Date.now())) return;
		if (!owner && !(await readIfExists(ownerPath))) return await claim();
		const recovery = path.join(
			lockDir,
			`recover-${owner?.token ?? owner?.pid ?? "invalid"}`,
		);
		try {
			await fsp.mkdir(recovery);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
			if ((error as NodeJS.ErrnoException).code === "ENOENT")
				return await claim();
			throw error;
		}
		try {
			const current = await readOwner(ownerPath);
			if (current && isLive(current, Date.now())) return;
			if (JSON.stringify(current) !== JSON.stringify(owner)) return;
			await removeIfExists(ownerPath);
		} finally {
			await fsp.rmdir(recovery);
		}
		return await claim();
	} finally {
		await removeIfExists(record);
		await fsp.rmdir(candidate).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
	}
}
