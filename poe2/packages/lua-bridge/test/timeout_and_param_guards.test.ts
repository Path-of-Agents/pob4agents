// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { BuildStateTracker } from "../src/bridge/build_state.js";
import { BridgeClient } from "../src/bridge/client.js";
import {
  estimateBatchCandidateCount,
  planBatchShards,
} from "../src/bridge/elastic_batch_sharding.js";
import {
  callEvalNodePaths,
  callEvalUnallocatedNotables,
  type EvalNodePathsCaller,
} from "../src/bridge/eval_node_paths.js";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_STARTUP_TIMEOUT_MS,
  EVAL_BATCH_RPC_TIMEOUT_MS,
  LONG_RPC_METHODS,
  LONG_RPC_TIMEOUT_MS,
  normalizeBridgeRequestParams,
  resolveRpcTimeoutMs,
  SNAPSHOT_BATCH_RPC_TIMEOUT_MS,
} from "../src/bridge/protocol.js";
import { maybeClassifyAddItemError } from "../src/item_base_guard.js";
import { callBatchOrSequential } from "../src/snapshot/helpers.js";

describe("lua-bridge timeout SSOT and prototype-safe param guards", () => {
  it("exports unified timeout constants and keeps gem_search long timeout and ping read-only", async () => {
    assert.equal(DEFAULT_STARTUP_TIMEOUT_MS, 30_000);
    assert.equal(DEFAULT_REQUEST_TIMEOUT_MS, 20_000);
    assert.equal(SNAPSHOT_BATCH_RPC_TIMEOUT_MS, 30_000);
    assert.equal(LONG_RPC_TIMEOUT_MS, 35_000);
    assert.equal(EVAL_BATCH_RPC_TIMEOUT_MS, 60_000);
    assert.equal(LONG_RPC_METHODS.has("gem_search"), true);
    assert.equal(resolveRpcTimeoutMs("gem_search", undefined, 20_000), LONG_RPC_TIMEOUT_MS);
    assert.equal(resolveRpcTimeoutMs("import_code", undefined, 20_000), LONG_RPC_TIMEOUT_MS);
    assert.equal(resolveRpcTimeoutMs("get_stats", undefined, 20_000), DEFAULT_REQUEST_TIMEOUT_MS);

    const seenTimeouts: Array<number | undefined> = [];
    const fakeCaller: EvalNodePathsCaller = {
      async call(method, _params, timeoutMs) {
        seenTimeouts.push(timeoutMs);
        if (method === "eval_node_paths") {
          return {
            useFullDPS: false,
            baseStats: {},
            evaluatedCount: 0,
            elapsedMs: 1,
            results: [],
          };
        }
        return {
          useFullDPS: false,
          dpsKey: "CombinedDPS",
          baseDps: 100_000,
          baseEhp: 40_000,
          evaluatedCount: 0,
          skippedLockedCount: 0,
          errorCount: 0,
          elapsedMs: 1,
          nodes: [],
        };
      },
    };
    await callEvalNodePaths(fakeCaller, { candidates: [] });
    await callEvalUnallocatedNotables(fakeCaller, {});
    assert.deepEqual(seenTimeouts, [EVAL_BATCH_RPC_TIMEOUT_MS, EVAL_BATCH_RPC_TIMEOUT_MS]);

    let batchTimeoutSeen: number | undefined;
    await callBatchOrSequential(
      {
        slotName: "main",
        lastGoodCode: null,
        hasLoadedBuild: true,
        isAlive: () => true,
        getRequestCount: () => 0,
        call: async () => ({}),
        callBatch: async (_calls, timeoutMs) => {
          batchTimeoutSeen = timeoutMs;
          return [{}];
        },
        getCaps: () => ({}),
        getGeneration: () => 1,
      },
      [{ method: "get_stats" }],
    );
    assert.equal(batchTimeoutSeen, SNAPSHOT_BATCH_RPC_TIMEOUT_MS);

    const tracker = new BuildStateTracker();
    tracker.recordLoaded("code-1");
    assert.equal(tracker.isCleanSinceRecord(), true);
    tracker.noteResult("ping");
    assert.equal(tracker.isCleanSinceRecord(), true);
    tracker.noteResult("set_config");
    assert.equal(tracker.isCleanSinceRecord(), false);
  });

  it("reads add_item raw via ownValue so inherited prototype properties cannot spoof classification", () => {
    const baseErr = new Error("item base not recognised");
    const protoCarrier: Record<string, unknown> = Object.create({
      raw: "Rarity: RARE\nFake\nNot A Real Base",
    });
    assert.equal(maybeClassifyAddItemError("add_item", protoCarrier, baseErr), null);

    const ownClassified = maybeClassifyAddItemError(
      "add_item",
      { raw: "Rarity: RARE\nFake\nNot A Real Base" },
      baseErr,
    );
    assert.ok(ownClassified instanceof AppError);
    assert.equal(ownClassified.code, "POE2-INVALID-ITEM-BASE");
  });

  it("validates BridgeRequest.params as plain record while preserving unknown Lua method passthrough", async () => {
    assert.deepEqual(normalizeBridgeRequestParams(undefined), {});
    assert.deepEqual(normalizeBridgeRequestParams({ foo: 1 }), { foo: 1 });
    for (const bad of [null, "str", 42, [1, 2], true]) {
      assert.throws(
        () => normalizeBridgeRequestParams(bad),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-bridge-req-guard-"));
    try {
      const client = new BridgeClient({ engineDir: tmpDir, runtimeDir: tmpDir });
      let sawMethod = "";
      let sawParams: Readonly<Record<string, unknown>> = {};
      client.callRaw = async (method, params = {}) => {
        sawMethod = method;
        sawParams = params;
        return { echoed: true };
      };

      // Unknown custom Lua method passes through cleanly with plain params or omitted params.
      const passRes = await client.request({
        id: "req-1",
        method: "custom_lua_probe",
        params: { depth: 2 },
      });
      assert.equal(passRes.ok, true);
      assert.equal(sawMethod, "custom_lua_probe");
      assert.deepEqual(sawParams, { depth: 2 });

      const omittedRes = await client.request({
        id: "req-2",
        method: "custom_lua_probe",
      });
      assert.equal(omittedRes.ok, true);
      assert.deepEqual(sawParams, {});
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("ignores prototype-inherited keys in elastic_batch_sharding candidate estimation and planning", () => {
    const inheritedShardCount: Record<string, unknown> = Object.create({
      shardCount: 4,
      candidates: [{ key: "a" }, { key: "b" }],
      nodeIds: [1, 2, 3],
      entries: [{ slot: "Helmet" }],
    });
    assert.equal(estimateBatchCandidateCount("eval_node_paths", inheritedShardCount), 0);
    assert.equal(estimateBatchCandidateCount("eval_compare_slots", inheritedShardCount), 0);
    assert.equal(
      estimateBatchCandidateCount("eval_unallocated_notables", inheritedShardCount),
      800,
    );
    assert.equal(planBatchShards("eval_node_paths", inheritedShardCount, 2), null);

    const ownPlan = planBatchShards(
      "eval_node_paths",
      { candidates: [{ key: "a" }, { key: "b" }, { key: "c" }, { key: "d" }] },
      2,
    );
    assert.ok(ownPlan !== null);
    assert.equal(ownPlan.shards.length, 2);
  });
});
