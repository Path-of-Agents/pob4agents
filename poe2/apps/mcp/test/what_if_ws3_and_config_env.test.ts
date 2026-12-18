// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, ownValue } from "@pob4agents/core";
import { loadMcpServerConfig, type McpEngineWorker, startMcpHttpServer } from "../src/index.js";
import {
  buildTestXml,
  callModernTool,
  createStatefulTestWorker,
  DOOM_BOW_TEXT,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

// Weapon Set 3 is refused on any other class or ascendancy, so the build under test is this one.
const MASTER_AT_ARMS_XML = buildTestXml({
  level: 94,
  className: "Duelist",
  ascendClassName: "Master at Arms",
  classId: 3,
  weaponText: DOOM_BOW_TEXT,
  notes: "Weapon Set 3 baseline notes",
});

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

interface RecordedWorkerCall {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function createRecordingWhatIfWorker(
  workerId: string,
  calls: RecordedWorkerCall[],
): McpEngineWorker {
  const base = createStatefulTestWorker(workerId);
  let activeAllocMode = 0;
  let gemQuality = 20;
  let skillSet1 = true;
  let skillSet2 = false;
  let skillSet3 = false;

  const wrappedCall: McpEngineWorker["analyzerWorker"]["call"] = async (method, params) => {
    const rec: Record<string, unknown> = isRecord(params) ? { ...params } : {};
    calls.push({ method, params: rec });

    if (method === "get_weapon_set_state") {
      return {
        allocMode: activeAllocMode,
        nodeModes: {},
        skillWeaponSets: [{ index: 1, set1: skillSet1, set2: skillSet2, set3: skillSet3 }],
      };
    }
    if (method === "set_alloc_mode") {
      const next = typeof rec.mode === "number" ? Math.trunc(rec.mode) : activeAllocMode;
      const changed = next !== activeAllocMode;
      activeAllocMode = next;
      return { ok: true, changed, allocMode: activeAllocMode };
    }
    if (method === "set_skill_weapon_set") {
      const next1 = typeof rec.set1 === "boolean" ? rec.set1 : skillSet1;
      const next2 = typeof rec.set2 === "boolean" ? rec.set2 : skillSet2;
      const next3 = typeof rec.set3 === "boolean" ? rec.set3 : skillSet3;
      const changed = next1 !== skillSet1 || next2 !== skillSet2 || next3 !== skillSet3;
      skillSet1 = next1;
      skillSet2 = next2;
      skillSet3 = next3;
      return { ok: true, changed, matchedCount: 1 };
    }
    if (method === "list_skills") {
      return {
        mainSocketGroup: 1,
        groups: [
          {
            index: 1,
            enabled: true,
            gems: [{ name: "Spark", level: 20, quality: gemQuality, enabled: true }],
          },
        ],
      };
    }
    if (method === "set_gem") {
      const nextQ = typeof rec.quality === "number" ? Math.trunc(rec.quality) : gemQuality;
      const changed = nextQ !== gemQuality;
      gemQuality = nextQ;
      return { ok: true, changed };
    }
    if (method === "cow_restore") {
      activeAllocMode = 0;
      gemQuality = 20;
      skillSet1 = true;
      skillSet2 = false;
      skillSet3 = false;
    }
    return base.analyzerWorker.call(method, params);
  };

  return {
    ...base,
    analyzerWorker: {
      ...base.analyzerWorker,
      call: wrappedCall,
      async callBatch(batch) {
        const out: Record<string, unknown>[] = [];
        for (const item of batch) {
          out.push(await wrappedCall(item.method, item.params ?? {}));
        }
        return out;
      },
    },
  };
}

describe("MCP what_if WS3/set3, quality bounds, and config env isolation", () => {
  it("supports alloc_mode 0..3, set3 skill bindings, and 0..50 quality bounds across what_if and craft_and_item", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-ws3-quality-"));
    const recordedCalls: RecordedWorkerCall[] = [];
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createRecordingWhatIfWorker(id, recordedCalls),
    });

    try {
      // Inspect published JSON schemas for alloc_mode (0..3), set3, gem_quality (0..50), and craft quality (0..50).
      const listRes = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer token-alice",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: { _meta: MODERN_META },
        }),
      });
      assert.equal(listRes.status, 200);
      const listJson: unknown = JSON.parse(await listRes.text());
      assert.ok(isRecord(listJson) && isRecord(listJson.result));
      const tools = listJson.result.tools;
      assert.ok(Array.isArray(tools));
      const whatIfTool = tools.find((t) => isRecord(t) && t.name === "poe2_what_if");
      const craftTool = tools.find((t) => isRecord(t) && t.name === "poe2_craft_and_item");
      assert.ok(isRecord(whatIfTool) && isRecord(whatIfTool.inputSchema));
      assert.ok(isRecord(craftTool) && isRecord(craftTool.inputSchema));
      const whatIfProps = whatIfTool.inputSchema.properties;
      const craftProps = craftTool.inputSchema.properties;
      assert.ok(isRecord(whatIfProps) && isRecord(craftProps));

      const allocModeProp = ownValue(whatIfProps, "alloc_mode");
      assert.ok(isRecord(allocModeProp));
      assert.equal(allocModeProp.minimum, 0);
      assert.equal(allocModeProp.maximum, 3);
      assert.ok(String(allocModeProp.description ?? "").includes("0|1|2|3"));

      const set3Prop = ownValue(whatIfProps, "set3");
      assert.ok(isRecord(set3Prop));
      assert.equal(set3Prop.type, "boolean");

      const gemQualityProp = ownValue(whatIfProps, "gem_quality");
      assert.ok(isRecord(gemQualityProp));
      assert.equal(gemQualityProp.minimum, 0);
      assert.equal(gemQualityProp.maximum, 50);

      const craftQualityProp = ownValue(craftProps, "quality");
      assert.ok(isRecord(craftQualityProp));
      assert.equal(craftQualityProp.minimum, 0);
      assert.equal(craftQualityProp.maximum, 50);

      // Import a build for live tool execution.
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: MASTER_AT_ARMS_XML,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");

      // 1. alloc_mode: 3 passes schema and reaches set_alloc_mode with mode=3.
      recordedCalls.length = 0;
      const ws3Tree = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "tree",
        build_id: buildId,
        alloc_mode: 3,
      });
      assert.equal(ws3Tree.isError, false, JSON.stringify(ws3Tree.payload));
      assert.equal(ws3Tree.payload.verified, true);
      assert.ok(
        recordedCalls.some((c) => c.method === "set_alloc_mode" && c.params.mode === 3),
        `Expected set_alloc_mode({ mode: 3 }), saw ${JSON.stringify(recordedCalls)}`,
      );

      // 2. alloc_mode: 4 and -1 are rejected by schema validation.
      for (const badMode of [4, -1]) {
        const rejected = await callModernTool(server, "token-alice", "poe2_what_if", {
          action: "tree",
          build_id: buildId,
          alloc_mode: badMode,
        });
        assert.equal(rejected.isError, true, `Expected alloc_mode=${badMode} to fail`);
      }

      // 3. set3 passes schema, reaches set_skill_weapon_set with set3=true, and surfaces in ops detail.
      recordedCalls.length = 0;
      const set3Res = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "skill",
        build_id: buildId,
        gem_group: 1,
        set3: true,
      });
      assert.equal(set3Res.isError, false, JSON.stringify(set3Res.payload));
      assert.equal(set3Res.payload.verified, true);
      assert.ok(
        recordedCalls.some(
          (c) =>
            c.method === "set_skill_weapon_set" && c.params.index === 1 && c.params.set3 === true,
        ),
        `Expected set_skill_weapon_set({ index: 1, set3: true }), saw ${JSON.stringify(recordedCalls)}`,
      );
      const ops = set3Res.payload.ops;
      assert.ok(Array.isArray(ops));
      assert.ok(
        ops.some((op) => isRecord(op) && String(op.detail ?? "").includes("set3=true")),
        `Expected set3=true in ops projection, saw ${JSON.stringify(ops)}`,
      );

      // 4. set3 is rejected on non-skill branches and empty skill mutations are rejected.
      const set3WrongBranch = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "tree",
        build_id: buildId,
        alloc_mode: 3,
        set3: true,
      });
      assert.equal(set3WrongBranch.isError, true);
      assert.ok(isRecord(set3WrongBranch.payload.error));
      assert.equal(set3WrongBranch.payload.error.code, "POE2-INVALID-ARGS");

      const emptySkill = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "skill",
        build_id: buildId,
        gem_group: 1,
      });
      assert.equal(emptySkill.isError, true);
      assert.ok(isRecord(emptySkill.payload.error));
      assert.equal(emptySkill.payload.error.code, "POE2-INVALID-ARGS");

      // 5. gem_quality: 50 passes and reaches set_gem; 51 and -1 are rejected.
      recordedCalls.length = 0;
      const gemQ50 = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "skill",
        build_id: buildId,
        gem_group: 1,
        gem_index: 1,
        gem_quality: 50,
      });
      assert.equal(gemQ50.isError, false, JSON.stringify(gemQ50.payload));
      assert.equal(gemQ50.payload.verified, true);
      assert.ok(
        recordedCalls.some(
          (c) =>
            c.method === "set_gem" &&
            c.params.group === 1 &&
            c.params.index === 1 &&
            c.params.quality === 50,
        ),
        `Expected set_gem({ group: 1, index: 1, quality: 50 }), saw ${JSON.stringify(recordedCalls)}`,
      );

      for (const badQuality of [51, -1]) {
        const rejected = await callModernTool(server, "token-alice", "poe2_what_if", {
          action: "skill",
          build_id: buildId,
          gem_group: 1,
          gem_index: 1,
          gem_quality: badQuality,
        });
        assert.equal(rejected.isError, true, `Expected gem_quality=${badQuality} to fail`);
      }

      // 6. craft_odds accepts catalyst quality=50 and rejects 51 / -1.
      const craftQ50 = await callModernTool(server, "token-alice", "poe2_craft_and_item", {
        mode: "craft_odds",
        base: "Amethyst Ring",
        ilvl: 82,
        lever: "Exalted Orb",
        omens: ["Omen of Catalysing Exaltation"],
        want: ["Cast Speed"],
        quality: 50,
        catalyst: "caster",
      });
      assert.equal(craftQ50.isError, false, JSON.stringify(craftQ50.payload));
      assert.equal(craftQ50.payload.ok, true);
      assert.equal(typeof craftQ50.payload.hitProbability, "number");

      for (const badCraftQuality of [51, -1]) {
        const rejected = await callModernTool(server, "token-alice", "poe2_craft_and_item", {
          mode: "craft_odds",
          base: "Amethyst Ring",
          want: ["Cast Speed"],
          quality: badCraftQuality,
          catalyst: "caster",
        });
        assert.equal(rejected.isError, true, `Expected craft quality=${badCraftQuality} to fail`);
      }
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves runtimeDir strictly from injected env instead of leaking process.env", () => {
    const prevRuntimeDir = process.env.POB2_RUNTIME_DIR;
    const prevHome = process.env.POB2_HOME;
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-config-env-"));
    const processRuntime = path.join(tmpBase, "from-process-env");
    const injectedRuntime = path.join(tmpBase, "from-injected-env");
    const injectedHome = path.join(tmpBase, "from-injected-home");

    try {
      process.env.POB2_RUNTIME_DIR = processRuntime;
      process.env.POB2_HOME = path.join(tmpBase, "process-home");

      const cfgFromRuntime = loadMcpServerConfig({}, { POB2_RUNTIME_DIR: injectedRuntime });
      assert.equal(cfgFromRuntime.runtimeDir, path.resolve(injectedRuntime));
      assert.equal(cfgFromRuntime.engineDir, path.join(path.resolve(injectedRuntime), "engine"));
      assert.equal(cfgFromRuntime.dataDir, path.join(path.resolve(injectedRuntime), "mcp"));

      const cfgFromHome = loadMcpServerConfig({}, { POB2_HOME: injectedHome });
      const expectedHomeRuntime = path.join(path.resolve(injectedHome), ".runtime");
      assert.equal(cfgFromHome.runtimeDir, expectedHomeRuntime);
      assert.equal(cfgFromHome.engineDir, path.join(expectedHomeRuntime, "engine"));
      assert.equal(cfgFromHome.dataDir, path.join(expectedHomeRuntime, "mcp"));

      const cfgEmptyEnv = loadMcpServerConfig({}, {});
      assert.notEqual(cfgEmptyEnv.runtimeDir, path.resolve(processRuntime));
    } finally {
      if (prevRuntimeDir === undefined) {
        delete process.env.POB2_RUNTIME_DIR;
      } else {
        process.env.POB2_RUNTIME_DIR = prevRuntimeDir;
      }
      if (prevHome === undefined) {
        delete process.env.POB2_HOME;
      } else {
        process.env.POB2_HOME = prevHome;
      }
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});
