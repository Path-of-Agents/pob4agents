// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  atomicWriteFile,
  refreshFileLock,
  releaseFileLock,
  tryAcquireFileLock,
} from "@pob4agents/platform";

function withLockPath(fn: (lockPath: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-file-lock-"));
  try {
    fn(path.join(dir, "test.lock"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeLock(lockPath: string, payload: Record<string, unknown>): void {
  fs.writeFileSync(lockPath, JSON.stringify(payload), "utf8");
}

describe("@pob4agents/platform file locks", () => {
  it("excludes a second holder and releases only with the holder's token", () => {
    withLockPath((lockPath) => {
      const token = tryAcquireFileLock(lockPath, 60);
      assert.notEqual(token, null);
      assert.equal(tryAcquireFileLock(lockPath, 60), null);
      releaseFileLock(lockPath, "not-the-token");
      assert.equal(fs.existsSync(lockPath), true);
      releaseFileLock(lockPath, token ?? "");
      assert.equal(fs.existsSync(lockPath), false);
    });
  });

  it("breaks a lock whose holder died or that outlived its stale age", () => {
    withLockPath((lockPath) => {
      writeLock(lockPath, { pid: 0x7ffffff0, ts: Date.now() / 1000, token: "dead" });
      assert.notEqual(tryAcquireFileLock(lockPath, 60), null);
      fs.rmSync(lockPath);
      writeLock(lockPath, { pid: process.pid, ts: Date.now() / 1000 - 120, token: "old" });
      assert.notEqual(tryAcquireFileLock(lockPath, 60), null);
    });
  });

  it("never lets a holder that outlived its stale age release its successor's lock", () => {
    withLockPath((lockPath) => {
      const slow = tryAcquireFileLock(lockPath, 60);
      assert.notEqual(slow, null);
      // The slow holder's lock ages past the stale limit and a second process takes over.
      const parsed: unknown = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      writeLock(lockPath, { ...Object(parsed), ts: Date.now() / 1000 - 120 });
      const next = tryAcquireFileLock(lockPath, 60);
      assert.notEqual(next, null);
      releaseFileLock(lockPath, slow ?? "");
      assert.equal(fs.existsSync(lockPath), true, "the successor's lock must survive");
      assert.equal(tryAcquireFileLock(lockPath, 60), null);
      releaseFileLock(lockPath, next ?? "");
      assert.equal(fs.existsSync(lockPath), false);
    });
  });

  it("renews a held lock so a holder that waits past the stale age keeps it", () => {
    withLockPath((lockPath) => {
      const token = tryAcquireFileLock(lockPath, 60);
      assert.ok(token !== null);
      const age = (): void => {
        // Longer than a fresh payload, so a renewal must not leave its tail behind.
        writeLock(lockPath, {
          pid: process.pid,
          ts: Date.now() / 1000 - 120,
          token,
          pad: "x".repeat(40),
        });
        const old = new Date(Date.now() - 120_000);
        fs.utimesSync(lockPath, old, old);
      };
      age();
      assert.equal(refreshFileLock(lockPath, token), "renewed");
      const renewed = fs.readFileSync(lockPath, "utf8");
      assert.ok(renewed.endsWith(`"token":"${token}"}`), renewed);
      assert.ok(Date.now() / 1000 - Number(/"ts":([\d.]+)/.exec(renewed)?.[1]) < 60, renewed);
      assert.ok(Date.now() - fs.statSync(lockPath).mtimeMs < 60_000);
      assert.equal(tryAcquireFileLock(lockPath, 60), null, "a renewed lock is not stale");
      assert.equal(refreshFileLock(lockPath, "not-the-token"), "lost");

      age();
      const next = tryAcquireFileLock(lockPath, 60);
      assert.notEqual(next, null, "the same lock, not renewed, is broken");
      assert.equal(refreshFileLock(lockPath, token), "lost", "nor renews its successor's");
      releaseFileLock(lockPath, next ?? "");
      assert.equal(refreshFileLock(lockPath, token), "lost", "a missing lock is not created");
      assert.equal(fs.existsSync(lockPath), false);

      // Failures that say nothing about the holder: a new holder's still empty file, and a
      // path that cannot be opened for writing (a directory here; a sharing violation on
      // Windows); neither is touched.
      fs.writeFileSync(lockPath, "");
      assert.equal(refreshFileLock(lockPath, token), "failed");
      assert.equal(fs.readFileSync(lockPath, "utf8"), "");
      fs.rmSync(lockPath);
      fs.mkdirSync(lockPath);
      assert.equal(refreshFileLock(lockPath, token), "failed");
      assert.equal(fs.statSync(lockPath).isDirectory(), true);
    });
  });
});

describe("atomicWriteFile", () => {
  it("writes bytes and text in place and leaves no temp file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-atomic-"));
    try {
      const target = path.join(dir, "nested", "cache.bin");
      atomicWriteFile(target, new Uint8Array([0, 1, 2, 255]));
      assert.deepEqual([...fs.readFileSync(target)], [0, 1, 2, 255]);
      atomicWriteFile(target, "text", { ensureTrailingNewline: true });
      assert.equal(fs.readFileSync(target, "utf8"), "text\n");
      assert.deepEqual(fs.readdirSync(path.dirname(target)), ["cache.bin"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
