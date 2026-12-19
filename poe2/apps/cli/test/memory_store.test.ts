// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { parsePromotionEvidence } from "@pob4agents/game-data";
import { releaseFileLock, tryAcquireFileLock } from "@pob4agents/platform";
import {
  appendMemoryEntry,
  forgetMemoryEntry,
  MAX_MEMORY_ENTRIES,
  MEMORY_STORE_SCHEMA,
  type MemoryStore,
  promoteMemoryEntry,
  readMemoryStore,
  resolveMemoryStore,
} from "../src/knowledge/memory_store.js";

function makeEntryInput(id: string) {
  return {
    id,
    topic: "lock-test",
    text: `note ${id}`,
    source: { kind: "command" as const, ref: "pob2 summary" },
    context: { patch: "0.5.5", treeVersion: "0_5", today: "2026-12-06" },
    createdAt: "2026-12-06T00:00:00.000Z",
  };
}

describe("memory_store locking and entry cap", () => {
  let rootDir = "";

  before(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-memstore-"));
  });

  after(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it("refuses writes with POE2-MEMORY-INVALID while another process holds the lock, then succeeds once released", () => {
    const store: MemoryStore = resolveMemoryStore(path.join(rootDir, "lock-timeout"));
    fs.mkdirSync(store.dir, { recursive: true, mode: 0o700 });
    const lockPath = path.join(store.dir, "memory.lock");
    const token = tryAcquireFileLock(lockPath, 30);
    assert.ok(token !== null, "test must acquire memory.lock");

    try {
      assert.throws(
        () => appendMemoryEntry(store, makeEntryInput("blocked-1")),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-MEMORY-INVALID" &&
          /memory\.lock/.test(err.message),
      );
    } finally {
      releaseFileLock(lockPath, token);
    }

    const entries = appendMemoryEntry(store, makeEntryInput("after-release"));
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.id, "after-release");
  });

  it("serializes concurrent cross-process writers without dropping updates", async () => {
    const runtimeDir = path.join(rootDir, "lock-concurrent");
    const store = resolveMemoryStore(runtimeDir);
    const cliEntry = path.resolve(import.meta.dirname, "../src/cli/index.js");
    const workers = 4;

    await Promise.all(
      Array.from({ length: workers }, (_, idx) => {
        return new Promise<void>((resolve, reject) => {
          const child = spawn(
            process.execPath,
            [
              cliEntry,
              "knowledge",
              "remember",
              "--topic",
              "concurrent",
              "--text",
              `worker-${idx}`,
              "--command",
              "pob2 summary",
              "--json",
            ],
            {
              env: {
                ...process.env,
                POB2_OFFLINE: "1",
                POB2_RUNTIME_DIR: runtimeDir,
              },
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          let stderr = "";
          child.stderr.on("data", (chunk: Buffer | string) => {
            stderr += typeof chunk === "string" ? chunk : chunk.toString("utf8");
          });
          child.on("error", reject);
          child.on("exit", (code) => {
            if (code === 0) {
              resolve();
            } else {
              reject(new Error(`worker ${idx} exited ${String(code)}: ${stderr}`));
            }
          });
        });
      }),
    );

    const saved = readMemoryStore(store);
    assert.equal(saved.length, workers);
    const texts = new Set(saved.map((entry) => entry.text));
    for (let idx = 0; idx < workers; idx += 1) {
      assert.ok(texts.has(`worker-${idx}`), `missing update from worker-${idx}`);
    }
  });

  it("enforces the 2,000-entry cap and allows appending again after forgetting one", () => {
    const store = resolveMemoryStore(path.join(rootDir, "entry-cap"));
    fs.mkdirSync(store.dir, { recursive: true, mode: 0o700 });

    const fullEntries = Array.from({ length: MAX_MEMORY_ENTRIES }, (_, idx) => ({
      id: `m-cap-${idx}`,
      createdAt: "2026-12-06T00:00:00.000Z",
      topic: "cap",
      text: `entry ${idx}`,
      trust: "unverified",
      source: { kind: "command", ref: "pob2 summary" },
      patch: "0.5.5",
      treeVersion: "0_5",
    }));
    fs.writeFileSync(
      store.file,
      JSON.stringify({ schema: MEMORY_STORE_SCHEMA, game: "poe2", entries: fullEntries }),
      "utf8",
    );

    assert.throws(
      () => appendMemoryEntry(store, makeEntryInput("m-overflow")),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-MEMORY-INVALID" &&
        err.details?.limit === MAX_MEMORY_ENTRIES &&
        err.message.includes(String(MAX_MEMORY_ENTRIES)),
    );

    assert.equal(forgetMemoryEntry(store, "m-cap-0"), true);
    const afterAdd = appendMemoryEntry(store, makeEntryInput("m-after-forget"));
    assert.equal(afterAdd.length, MAX_MEMORY_ENTRIES);
    assert.equal(afterAdd[afterAdd.length - 1]?.id, "m-after-forget");
  });

  it("creates no directory when forget or promote meets a store that does not exist", () => {
    const runtimeDir = path.join(rootDir, "absent-store");
    const store = resolveMemoryStore(runtimeDir);

    assert.equal(forgetMemoryEntry(store, "m-absent"), false);
    assert.equal(fs.existsSync(runtimeDir), false, "forget must not create the store directory");

    const evidence = parsePromotionEvidence({
      command: "verify",
      metric: "CombinedDPS",
      before: 100,
      after: 110,
      delta: 10,
      rev: 3,
      statsDigest: "abc",
      patch: "0.5.5",
      treeVersion: "0_5",
    });
    assert.throws(
      () => promoteMemoryEntry(store, "m-absent", evidence),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-MEMORY-INVALID" &&
        err.message === "No memory entry 'm-absent' to promote." &&
        err.details?.id === "m-absent",
    );
    assert.equal(fs.existsSync(runtimeDir), false, "promote must not create the store directory");
  });

  it("still creates the owner-only store directory on the first append, then changes it in place", () => {
    const store = resolveMemoryStore(path.join(rootDir, "first-append"));
    assert.equal(fs.existsSync(store.dir), false);

    assert.equal(appendMemoryEntry(store, makeEntryInput("m-first")).length, 1);
    assert.equal(fs.statSync(store.dir).isDirectory(), true);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(store.dir).mode & 0o777, 0o700);
    }

    assert.equal(forgetMemoryEntry(store, "m-unknown"), false);
    assert.equal(forgetMemoryEntry(store, "m-first"), true);
    assert.deepEqual(readMemoryStore(store), []);
    assert.equal(fs.existsSync(path.join(store.dir, "memory.lock")), false);
  });
});
