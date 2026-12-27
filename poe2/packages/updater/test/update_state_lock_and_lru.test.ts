// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, ownValue } from "@pob4agents/core";
import { UpdateAppError } from "@pob4agents/platform";
import {
  EngineBusyError,
  loadUpdateState,
  loadUpdateStateForEngine,
  STATE_UPDATED,
} from "@pob4agents/updater";
import { saveUpdateState } from "../src/engine/state.js";
import {
  MAX_PERSISTED_ENGINES,
  UPDATE_STATE_LOCK_FILENAME,
  withUpdateStateLock,
} from "../src/engine/state_store.js";

describe("update_state lock live-PID boundary and engines LRU cap", () => {
  it("never preempts a live-PID .update_state.lock past 30s/300s while reclaiming dead-PID and corrupt >30s locks", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-state-lock-live-pid-"));
    try {
      const rtDir = path.join(tmp, "rt");
      fs.mkdirSync(rtDir, { recursive: true });
      const lockPath = path.join(rtDir, UPDATE_STATE_LOCK_FILENAME);

      // Live PID aged both 45s (> 30s) and 360s (> 300s) must NEVER be preempted; contender throws EngineBusyError.
      for (const ageSec of [45, 360] as const) {
        const livePayload = JSON.stringify({
          pid: process.pid,
          ts: Date.now() / 1000 - ageSec,
          token: `active-live-holder-${ageSec}`,
        });
        fs.writeFileSync(lockPath, livePayload, "utf8");
        const oldDate = new Date(Date.now() - ageSec * 1000);
        fs.utimesSync(lockPath, oldDate, oldDate);

        assert.throws(
          () =>
            saveUpdateState(
              { game: "poe2", state: STATE_UPDATED, engineDir: path.join(tmp, `eng-${ageSec}`) },
              rtDir,
              {},
              { platform: "win32", lockWaitMs: 60 },
            ),
          (err: unknown) =>
            err instanceof EngineBusyError && err.message.includes("Timed out waiting"),
        );
        assert.equal(
          fs.readFileSync(lockPath, "utf8"),
          livePayload,
          `live holder's lock file (age=${ageSec}s) must remain untouched`,
        );
      }

      // Dead PID lock is reclaimed immediately and save succeeds.
      fs.writeFileSync(
        lockPath,
        JSON.stringify({ pid: 0x7ffffff0, ts: Date.now() / 1000, token: "dead-holder" }),
        "utf8",
      );
      saveUpdateState(
        {
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: path.join(tmp, "eng-after-dead"),
          releaseTag: "poe2-v0.3.0",
        },
        rtDir,
        {},
        { platform: "win32", lockWaitMs: 200 },
      );
      const afterDead = loadUpdateStateForEngine(path.join(tmp, "eng-after-dead"), rtDir, {
        env: {},
        platform: "win32",
      });
      assert.equal(afterDead.releaseTag, "poe2-v0.3.0");

      // Corrupt/truncated lock aged > 30s is reclaimed and save succeeds.
      fs.writeFileSync(lockPath, "{corrupt", "utf8");
      const age35 = new Date(Date.now() - 35_000);
      fs.utimesSync(lockPath, age35, age35);
      saveUpdateState(
        {
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: path.join(tmp, "eng-after-corrupt"),
          releaseTag: "poe2-v0.3.1",
        },
        rtDir,
        {},
        { platform: "win32", lockWaitMs: 200 },
      );
      const afterCorrupt = loadUpdateStateForEngine(path.join(tmp, "eng-after-corrupt"), rtDir, {
        env: {},
        platform: "win32",
      });
      assert.equal(afterCorrupt.releaseTag, "poe2-v0.3.1");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("fails closed before commit when lock ownership is lost or refreshFileLock returns failed (empty or truncated JSON)", (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-state-lock-fail-closed-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engSeed = path.join(tmp, "eng-seed");
      const lockPath = path.join(rtDir, UPDATE_STATE_LOCK_FILENAME);
      const stateFile = saveUpdateState(
        {
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: engSeed,
          releaseTag: "poe2-v0.3.0-initial",
        },
        rtDir,
        {},
        { platform: "win32" },
      );
      const initialStateText = fs.readFileSync(stateFile, "utf8");

      // 1. Lost ownership (another holder overwrote lock token) aborts commit.
      assert.throws(
        () =>
          withUpdateStateLock(
            stateFile,
            (assertStillHeld) => {
              fs.writeFileSync(
                lockPath,
                JSON.stringify({ pid: process.pid, ts: Date.now() / 1000, token: "successor" }),
                "utf8",
              );
              assertStillHeld();
            },
            { lockWaitMs: 200 },
          ),
        (err: unknown) =>
          err instanceof UpdateAppError && err.message.includes("Lost PoB2 update state lock"),
      );
      fs.rmSync(lockPath, { force: true });

      // 2. Empty file or truncated corrupt JSON inside critical section -> refreshFileLock returns "failed"
      // -> saveUpdateState MUST throw (never fail-open), keep update_state.json intact, and not delete lockPath.
      for (const corruptedLockBody of ["", '{"pid":123,"token":"trunc'] as const) {
        let injected = false;
        const origReadFileSync = fs.readFileSync;
        const readSpy = t.mock.method(
          fs,
          "readFileSync",
          (...args: Parameters<typeof fs.readFileSync>) => {
            const target = args[0];
            if (
              !injected &&
              typeof target === "string" &&
              path.resolve(target) === path.resolve(stateFile)
            ) {
              injected = true;
              fs.writeFileSync(lockPath, corruptedLockBody, "utf8");
            }
            return origReadFileSync.apply(fs, args);
          },
        );
        try {
          assert.throws(
            () =>
              saveUpdateState(
                {
                  game: "poe2",
                  state: STATE_UPDATED,
                  engineDir: path.join(tmp, "eng-must-not-write"),
                  releaseTag: "poe2-v9.9.9-bad",
                },
                rtDir,
                {},
                { platform: "win32", lockWaitMs: 200 },
              ),
            (err: unknown) =>
              err instanceof UpdateAppError &&
              err.message.includes("Failed to verify PoB2 update state lock ownership"),
          );
        } finally {
          readSpy.mock.restore();
        }
        assert.equal(injected, true, "expected spy to inject corrupted lock mid-critical-section");
        assert.equal(
          fs.readFileSync(stateFile, "utf8"),
          initialStateText,
          "existing update_state.json must remain byte-identical when lock verification fails",
        );
        assert.equal(
          fs.existsSync(lockPath),
          true,
          "corrupted/unowned lock file must not be deleted by releaseFileLock",
        );
        assert.equal(fs.readFileSync(lockPath, "utf8"), corruptedLockBody);
        fs.rmSync(lockPath, { force: true });
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("caps persisted engines map deterministically via LRU + checkedAt pruning across repeated directory switches", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-engines-lru-cap-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const total = MAX_PERSISTED_ENGINES + 8;
      for (let i = 1; i <= total; i += 1) {
        const tag = String(i).padStart(2, "0");
        saveUpdateState(
          {
            game: "poe2",
            state: STATE_UPDATED,
            engineDir: path.join(tmp, `eng-${tag}`),
            checkedAt: 1_000 + i,
            releaseTag: `poe2-v0.3.${i}`,
          },
          rtDir,
          {},
          { platform: "win32" },
        );
      }
      const rawDefault = loadUpdateState(rtDir, {});
      const defaultEngines = ownValue(rawDefault, "engines");
      assert.ok(isRecord(defaultEngines));
      assert.equal(
        Object.keys(defaultEngines).length,
        MAX_PERSISTED_ENGINES,
        `engines map must stay capped at ${MAX_PERSISTED_ENGINES}`,
      );
      // Oldest 8 (eng-01..eng-08) evicted; eng-09..eng-40 retained.
      assert.deepEqual(
        loadUpdateStateForEngine(path.join(tmp, "eng-01"), rtDir, { env: {}, platform: "win32" }),
        {},
      );
      assert.deepEqual(
        loadUpdateStateForEngine(path.join(tmp, "eng-08"), rtDir, { env: {}, platform: "win32" }),
        {},
      );
      assert.equal(
        loadUpdateStateForEngine(path.join(tmp, "eng-09"), rtDir, { env: {}, platform: "win32" })
          .releaseTag,
        "poe2-v0.3.9",
      );

      // Re-saving (touching) eng-09 promotes it to MRU so the next new engine evicts eng-10 instead.
      saveUpdateState(
        {
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: path.join(tmp, "eng-09"),
          checkedAt: 2_000,
          releaseTag: "poe2-v0.3.9-touched",
        },
        rtDir,
        {},
        { platform: "win32" },
      );
      saveUpdateState(
        {
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: path.join(tmp, "eng-99"),
          checkedAt: 2_001,
          releaseTag: "poe2-v0.3.99",
        },
        rtDir,
        {},
        { platform: "win32" },
      );
      assert.equal(
        loadUpdateStateForEngine(path.join(tmp, "eng-09"), rtDir, { env: {}, platform: "win32" })
          .releaseTag,
        "poe2-v0.3.9-touched",
      );
      assert.deepEqual(
        loadUpdateStateForEngine(path.join(tmp, "eng-10"), rtDir, { env: {}, platform: "win32" }),
        {},
      );
      assert.equal(
        loadUpdateStateForEngine(path.join(tmp, "eng-99"), rtDir, { env: {}, platform: "win32" })
          .releaseTag,
        "poe2-v0.3.99",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
