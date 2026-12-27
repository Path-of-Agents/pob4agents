// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, ownValue } from "@pob4agents/core";
import { UpdateAppError } from "@pob4agents/platform";
import { loadUpdateState, loadUpdateStateForEngine, STATE_UPDATED } from "@pob4agents/updater";
import { saveUpdateState } from "../src/engine/state.js";
import {
  MAX_PERSISTED_ENGINES,
  UPDATE_STATE_LOCK_FILENAME,
  withUpdateStateLock,
} from "../src/engine/state_store.js";

describe("update_state lock live-PID boundary and engines LRU cap", () => {
  it("refuses to preempt a live-PID .update_state.lock at 30s and aborts commit if lock ownership is lost", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-state-lock-live-pid-"));
    try {
      const rtDir = path.join(tmp, "rt");
      fs.mkdirSync(rtDir, { recursive: true });
      const lockPath = path.join(rtDir, UPDATE_STATE_LOCK_FILENAME);
      const livePayload = JSON.stringify({
        pid: process.pid,
        ts: Date.now() / 1000 - 45,
        token: "active-live-holder",
      });
      fs.writeFileSync(lockPath, livePayload, "utf8");
      const age45 = new Date(Date.now() - 45_000);
      fs.utimesSync(lockPath, age45, age45);

      // Live PID aged 45s (> 30s corrupt threshold, < 300s live-PID ceiling) must NOT be preempted.
      assert.throws(
        () =>
          saveUpdateState(
            { game: "poe2", state: STATE_UPDATED, engineDir: path.join(tmp, "eng-blocked") },
            rtDir,
            {},
            { platform: "win32", lockWaitMs: 60 },
          ),
        (err: unknown) =>
          err instanceof UpdateAppError && err.message.includes("Timed out waiting"),
      );
      assert.equal(
        fs.readFileSync(lockPath, "utf8"),
        livePayload,
        "live holder's lock file must remain untouched",
      );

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

      // Pre-commit token check refuses commit if another process took over the lock mid-section.
      const stateFile = path.join(rtDir, "update_state.json");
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
