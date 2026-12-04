import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as os from "node:os";
import * as fsp from "node:fs/promises";
import * as path from "node:path";

import {
  acquireLock,
  STALE_MS,
} from "../../src/core/lock";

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
    expect(lock).toBeDefined();

    const raw = JSON.parse(await readOwner());
    expect(raw.pid).toBe(process.pid);
    expect(typeof raw.heartbeat).toBe("number");
    expect(Math.abs(Date.now() - raw.heartbeat)).toBeLessThan(STALE_MS);

    await lock!.release();
  });

  it("a second acquire returns undefined while the first lock is held", async () => {
    const a = await acquireLock(root);
    expect(a).toBeDefined();
    const b = await acquireLock(root);
    expect(b).toBeUndefined();
    await a!.release();
  });

  it("release allows re-acquire", async () => {
    const a = await acquireLock(root);
    await a!.release();
    // The lock file is gone after release.
    let exists = true;
    try {
      await fsp.access(ownerPath());
    } catch {
      exists = false;
    }
    expect(exists).toBe(false);

    const b = await acquireLock(root);
    expect(b).toBeDefined();
    await b!.release();
  });

  it("takes over a lock whose pid is not alive", async () => {
    // pid 0 has no corresponding process on any platform, so it reads as dead.
    await fsp.mkdir(path.join(root, "lock"), { recursive: true });
    await fsp.writeFile(
      ownerPath(),
      JSON.stringify({ pid: 0, heartbeat: Date.now() }),
      "utf8"
    );

    const lock = await acquireLock(root);
    expect(lock).toBeDefined();
    const raw = JSON.parse(await readOwner());
    expect(raw.pid).toBe(process.pid);
    await lock!.release();
  });

  it("takes over a lock whose heartbeat is older than the stale threshold", async () => {
    // Live pid (ours) but an old heartbeat → treated as stale.
    const oldHeartbeat = Date.now() - (STALE_MS + 60_000);
    await fsp.mkdir(path.join(root, "lock"), { recursive: true });
    await fsp.writeFile(
      ownerPath(),
      JSON.stringify({ pid: process.pid, heartbeat: oldHeartbeat }),
      "utf8"
    );

    const lock = await acquireLock(root);
    expect(lock).toBeDefined();
    const raw = JSON.parse(await readOwner());
    expect(raw.pid).toBe(process.pid);
    expect(raw.heartbeat).toBeGreaterThan(oldHeartbeat);
    await lock!.release();
  });

  it("treats a corrupt owner.json as missing and takes the lock", async () => {
    await fsp.mkdir(path.join(root, "lock"), { recursive: true });
    await fsp.writeFile(ownerPath(), "{ not json", "utf8");

    const lock = await acquireLock(root);
    expect(lock).toBeDefined();
    await lock!.release();
  });

});
