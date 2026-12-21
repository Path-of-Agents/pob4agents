// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createBuildSourceResolver } from "@pob4agents/analyzer";
import { AppError } from "@pob4agents/core";
import { sanitizeClipboardBuildImportError } from "../src/cli/clipboard.js";
import { applyD2CoreVariantFlag } from "../src/cli/commands/builds/build_io_format.js";
import { type DaemonSlotOpsHost, executeDaemonSlotLoad } from "../src/daemon/slot_ops.js";
import type { DaemonSlotRecord } from "../src/daemon/types.js";

const SAMPLE_WEGAME_JSON = JSON.stringify({
  format: "wegame",
  version: 1,
  role: { level: 88, class_name: "Warrior" },
  talent_tree: { hashes: [10] },
  equipments: [],
  jewel_data: "[]",
  skills: [],
});

describe("CLI --var helper, clipboard pob.codes/Maxroll handling, and daemon warnings/stats preservation", () => {
  it("applies --var <N> to d2core URLs and rejects non-d2core sources with POE2-INVALID-ARGS", () => {
    assert.equal(
      applyD2CoreVariantFlag("https://www.d2core.com/poe2/planner?bd=26mc", 8, "load"),
      "https://www.d2core.com/poe2/planner?bd=26mc&var=8",
    );
    assert.equal(
      applyD2CoreVariantFlag("https://www.d2core.com/poe2/planner?bd=26mc&var=2", 5, "load"),
      "https://www.d2core.com/poe2/planner?bd=26mc&var=5",
    );
    assert.equal(
      applyD2CoreVariantFlag("d2core.com/poe2/planner?bd=26mc", 3, "import"),
      "https://www.d2core.com/poe2/planner?bd=26mc&var=3",
    );
    assert.throws(
      () => applyD2CoreVariantFlag("https://pobb.in/abc123", 2, "load"),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.message.includes("d2core.com"),
    );
  });

  it("preserves Maxroll planner guidance through clipboard error sanitization", () => {
    const err = new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Maxroll PoE2 planner URLs cannot be fetched directly.",
      { details: { reason: "maxroll_planner_unsupported" } },
    );
    const sanitized = sanitizeClipboardBuildImportError(err);
    assert.equal(sanitized.code, "POE2-IMPORT-ERROR");
    assert.ok(sanitized.message.includes("Export PoB"));
  });

  it("preserves import warnings and stats in createBuildSourceResolver and executeDaemonSlotLoad", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-stats-"));
    const jsonPath = path.join(tmpDir, "wegame.json");
    try {
      fs.writeFileSync(jsonPath, SAMPLE_WEGAME_JSON, "utf8");
      const resolver = createBuildSourceResolver({ offline: true });
      const resolved = await resolver.resolve(jsonPath);
      assert.ok(Array.isArray(resolved.warnings));
      assert.ok(resolved.warnings.some((w) => w.includes("[wegame-empty-equipment]")));
      assert.equal(resolved.stats?.equippedItemsCount, 0);

      const slot: DaemonSlotRecord = {
        slotName: "main",
        committedCode: null,
        sourceLabel: null,
        buildInfo: null,
        rev: 0,
        undoStack: [],
        redoStack: [],
      };
      const host: DaemonSlotOpsHost = {
        engineDir: "",
        offline: true,
        getEnv: () => ({}),
        getPlatform: () => process.platform,
        getBridgePool: () => null,
        getSlotRecord: () => slot,
        requireLoadedSlot: () => slot,
        persistSlotsRecovery: () => {},
        scheduleSlotPrewarm: () => {},
      };

      const loadRes = await executeDaemonSlotLoad(host, {
        target: "main",
        source: jsonPath,
      });
      assert.equal(loadRes.ok, true);
      assert.ok(
        Array.isArray(loadRes.importWarnings) &&
          loadRes.importWarnings.some(
            (w) => typeof w === "string" && w.includes("[wegame-empty-equipment]"),
          ),
      );
      assert.ok(
        typeof loadRes.importStats === "object" &&
          loadRes.importStats !== null &&
          "equippedItemsCount" in loadRes.importStats,
      );

      await assert.rejects(
        () =>
          executeDaemonSlotLoad(host, {
            target: "main",
            source: jsonPath,
            strict: true,
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.details?.strictFidelity === true,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
