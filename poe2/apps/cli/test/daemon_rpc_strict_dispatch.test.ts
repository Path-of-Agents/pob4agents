// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, isRecord, ok, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, type BridgeClientFactory } from "@pob4agents/lua-bridge";
import { DaemonManager } from "../src/daemon/manager.js";

const SAMPLE_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="1"/></Tree>',
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Items activeItemSet="1"><ItemSet id="1"/></Items>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

function createStubBridgeFactory(
  runtimeDir: string,
  calls: Array<{ readonly method: string; readonly params: Readonly<Record<string, unknown>> }>,
): BridgeClientFactory {
  const sampleCode = xmlToShareCode(SAMPLE_BUILD_XML);
  return (slotName) => {
    const client = new BridgeClient({ slotName, engineDir: runtimeDir, runtimeDir });
    let alive = true;
    client.isAlive = () => alive;
    client.start = async () => {
      alive = true;
      return ok(undefined);
    };
    client.close = async () => {
      alive = false;
    };
    client.getCaps = () => ({ cowSnapshot: true });
    client.callBatch = async (batch) => {
      const out: Array<Record<string, unknown>> = [];
      for (const item of batch) {
        out.push(await client.callRaw(item.method, item.params ?? {}));
      }
      return out;
    };
    client.callRaw = async (method, params = {}) => {
      calls.push({ method, params });
      if (method === "import_code") {
        client.hasLoadedBuild = true;
        return { ok: true };
      }
      if (method === "export_code") return { code: sampleCode };
      if (method === "save_xml") return { xml: SAMPLE_BUILD_XML };
      if (method === "get_build_info") {
        return {
          level: 90,
          className: "Witch",
          ascendClassName: "Infernalist",
          treeVersion: "1_0",
        };
      }
      if (method === "get_build_header") return {};
      if (method === "get_notes") return { text: "" };
      if (method === "get_sidebar") return { warnings: [] };
      if (method === "get_stats") return { stats: { CombinedDPS: 100_000, TotalEHP: 40_000 } };
      if (method === "list_items") return { slots: [], items: [] };
      if (method === "list_skills") return { groups: [], mainSocketGroup: 1 };
      if (method === "list_config") return { inputs: {}, customMods: "" };
      if (method === "red_text_probe") return { items: [], skills: [], passives: [] };
      if (method === "cow_snapshot") return { snapId: "snap-1" };
      if (method === "cow_restore") return { ok: true };
      if (method === "rank_uniques_slot") {
        return { slot: params.slot, results: [], scanned: 0 };
      }
      return { ok: true };
    };
    return client;
  };
}

describe("DaemonManager strict RPC dispatch and typed params", () => {
  it("rejects unknown keys on ordinary actions, accepts load.strict and uniques search+include_raw, and preserves what_if specs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-strict-rpc-"));
    const calls: Array<{
      readonly method: string;
      readonly params: Readonly<Record<string, unknown>>;
    }> = [];
    const manager = new DaemonManager({
      runtimeDir: tmpDir,
      token: "test-token",
      disableGlobalIdle: true,
      offline: true,
      bridgeClientFactory: createStubBridgeFactory(tmpDir, calls),
    });

    try {
      for (const [action, badParams] of [
        ["ping", { unexpected: 1 }],
        ["status", { extra: "x" }],
        ["load", { source: SAMPLE_BUILD_XML, unknownFlag: true }],
        ["summary", { target: "main", bogus: 1 }],
        ["uniques", { target: "main", slot: "Helmet", extraKey: true }],
        ["uniques", { target: "main", slot: "   " }],
        ["extreme", { target: "main", extraField: true }],
        ["bridge_rpc", { method: "version", unknownTopLevel: 1 }],
        ["spirit", { target: "main", rogue: true }],
      ] as const) {
        await assert.rejects(
          () => manager.dispatch(action, badParams),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-INVALID-ARGS" &&
            err.message.includes(`Invalid params for daemon RPC action '${action}'`),
          `Expected strict rejection for ${action}`,
        );
      }

      // load.strict is accepted and delivered through typed dispatch.
      const loaded = await manager.dispatch("load", {
        target: "main",
        source: SAMPLE_BUILD_XML,
        strict: true,
      });
      assert.equal(loaded.ok, true);
      assert.equal(loaded.loaded, true);

      // uniques & item_db accept search + include_raw and forward them to rank_uniques_slot.
      calls.length = 0;
      const uniqRes = await manager.dispatch("uniques", {
        target: "main",
        slot: "Helmet",
        search: "Crown",
        include_raw: true,
        top: 5,
      });
      assert.equal(uniqRes.slot, "Helmet");
      const rankCall = calls.find((c) => c.method === "rank_uniques_slot");
      assert.ok(rankCall !== undefined);
      assert.equal(rankCall.params.search, "Crown");
      assert.equal(rankCall.params.includeRaw, true);

      const itemDbRes = await manager.dispatch("item_db", {
        target: "main",
        slot: "Ring 1",
        search: "Ming",
        include_raw: false,
      });
      assert.equal(itemDbRes.slot, "Ring 1");

      // what_if preserves extension mutation keys (e.g. level, configVars) cleanly.
      const whatIfRes = await manager.dispatch("what_if", {
        target: "main",
        apply: false,
        level: 95,
      });
      assert.equal(whatIfRes.ok, true);
      assert.ok(
        calls.some((c) => c.method === "set_build_field" && c.params.field === "level"),
        "what_if must preserve dynamic mutation keys into analyzer",
      );

      // Typed handler receives parsed data and runs extreme.full without schema rejection.
      let receivedFull: boolean | null | undefined;
      manager.registerRpcHandler("extreme", (parsed) => {
        receivedFull = parsed.full;
        return { ok: true, fullEcho: parsed.full === true };
      });
      const extRes = await manager.dispatch("extreme", { target: "main", full: true });
      assert.equal(receivedFull, true);
      assert.equal(isRecord(extRes) && extRes.fullEcho, true);
    } finally {
      await manager.shutdownAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
