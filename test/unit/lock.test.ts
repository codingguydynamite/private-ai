import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";

import { acquireLock, STALE_MS } from "../../src/core/lock";

describe("acquireLock", () => {
	let root: string;

	beforeEach(async () => {
		root = await fsp.mkdtemp(path.join(os.tmpdir(), "lock-test-"));
	});

	afterEach(async () => {
		await fsp.rm(root, { recursive: true, force: true });
	});

	function ownerPath(): string {
		return path.join(root, "lock", "owner.json");
	}

	function readOwner() {
		return fsp.readFile(ownerPath(), "utf8");
	}

	it("creates the lock/ dir and owner.json holding its pid + a fresh heartbeat", async () => {
		const lock = await acquireLock(root);
		assert.isDefined(lock);

		const raw = JSON.parse(await readOwner());
		expect(raw.pid).toBe(process.pid);
		expect(typeof raw.heartbeat).toBe("number");
		expect(Math.abs(Date.now() - raw.heartbeat)).toBeLessThan(STALE_MS);

		await lock.release();
	});

	it("grants exactly one of several simultaneous claims on the same folder", async () => {
		const claims = await Promise.all(
			Array.from({ length: 8 }, () => acquireLock(root)),
		);
		try {
			expect(claims.filter(Boolean)).toHaveLength(1);
		} finally {
			await Promise.all(claims.map((lock) => lock?.release()));
		}
	});

	it("a second acquire returns undefined while the first lock is held", async () => {
		const a = await acquireLock(root);
		assert.isDefined(a);
		const b = await acquireLock(root);
		expect(b).toBeUndefined();
		await a.release();
	});

	it("release allows re-acquire", async () => {
		const a = await acquireLock(root);
		assert.isDefined(a);
		await a.release();
		// The lock file is gone after release.
		let exists = true;
		try {
			await fsp.access(ownerPath());
		} catch {
			exists = false;
		}
		expect(exists).toBe(false);

		const b = await acquireLock(root);
		assert.isDefined(b);
		await b.release();
	});

	it("takes over a lock whose pid is not alive", async () => {
		// pid 0 has no corresponding process on any platform, so it reads as dead.
		await fsp.mkdir(path.join(root, "lock"), { recursive: true });
		await fsp.writeFile(
			ownerPath(),
			JSON.stringify({ pid: 0, heartbeat: Date.now() }),
			"utf8",
		);

		const lock = await acquireLock(root);
		assert.isDefined(lock);
		const raw = JSON.parse(await readOwner());
		expect(raw.pid).toBe(process.pid);
		await lock.release();
	});

	it("takes over a lock whose heartbeat is older than the stale threshold", async () => {
		// Live pid (ours) but an old heartbeat → treated as stale.
		const oldHeartbeat = Date.now() - (STALE_MS + 60_000);
		await fsp.mkdir(path.join(root, "lock"), { recursive: true });
		await fsp.writeFile(
			ownerPath(),
			JSON.stringify({ pid: process.pid, heartbeat: oldHeartbeat }),
			"utf8",
		);

		const lock = await acquireLock(root);
		assert.isDefined(lock);
		const raw = JSON.parse(await readOwner());
		expect(raw.pid).toBe(process.pid);
		expect(raw.heartbeat).toBeGreaterThan(oldHeartbeat);
		await lock.release();
	});

	it("treats a corrupt owner.json as missing and takes the lock", async () => {
		await fsp.mkdir(path.join(root, "lock"), { recursive: true });
		await fsp.writeFile(ownerPath(), "{ not json", "utf8");

		const lock = await acquireLock(root);
		assert.isDefined(lock);
		await lock.release();
	});
});
