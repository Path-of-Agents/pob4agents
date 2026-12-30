// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildTreeScene, loadTreeVizBaseMap } from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, isRecord, TOKEN_HEADER } from "@pob4agents/core";
import { BridgeClient } from "@pob4agents/lua-bridge";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { parseJewelOverlaySpec } from "../src/cli/commands/builds/tree_view_args.js";
import {
  buildSceneFromJewelRadar,
  extractLiveTreeContext,
  fetchLiveTreeContextBestEffort,
} from "../src/cli/commands/builds/tree_viz_scenes.js";
import { toTreeSceneInput } from "../src/cli/commands/builds/tree_viz_store.js";
import type { CliCommandContext } from "../src/cli/types.js";
import { CLI_VERSION, DaemonManager, writeDaemonState } from "../src/index.js";

const SAMPLE_CONFIG_OPTIONS_LUA = `
local configSettings = {
  { section = "General", col = 1 },
  { var = "enemyDistance", type = "count", label = "Enemy Distance:" },
  { var = "enemyLightningResist", type = "countAllowZero", label = "Enemy Lightning Resist:" },
  { var = "conditionFullLife", type = "check", label = "Full Life" },
}
return configSettings
`;

function createMockEngineDir(tmp: string): string {
  const engineDir = path.join(tmp, "engine");
  fs.mkdirSync(path.join(engineDir, "PoE2", "Modules"), { recursive: true });
  fs.mkdirSync(path.join(engineDir, "Data", "bridge"), { recursive: true });
  fs.writeFileSync(
    path.join(engineDir, "PoE2", "Modules", "ConfigOptions.lua"),
    SAMPLE_CONFIG_OPTIONS_LUA,
    "utf8",
  );
  fs.writeFileSync(path.join(engineDir, "PoE2", "Launch.lua"), "-- stub\n", "utf8");
  fs.writeFileSync(path.join(engineDir, "Data", "bridge", "bridge.lua"), "-- stub\n", "utf8");
  return engineDir;
}

class RecordingBridgeClient extends BridgeClient {
  readonly seenCalls: Array<{ readonly method: string; readonly params: unknown }> = [];

  override async callRaw(
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    this.seenCalls.push({ method, params });
    return {};
  }
}

describe("tree visualization full daemon context and bridge_rpc config whitespace validation", () => {
  it("requests full tree context in fetchLiveTreeContextBestEffort and extracts nodeModes-only weapon sets plus >15 overrides", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-viz-full-"));
    const token = "tree-viz-full-token";
    const seenRequests: Array<Record<string, unknown>> = [];

    const overrides: Record<string, unknown> = {};
    for (let i = 1; i <= 20; i += 1) {
      overrides[String(2000 + i)] = {
        name: i % 3 === 0 ? "Strength" : i % 3 === 1 ? "Dexterity" : "Intelligence",
      };
    }

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer | string) =>
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, "utf8")),
      );
      req.on("end", () => {
        if (req.headers[TOKEN_HEADER.toLowerCase()] !== token) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (isRecord(parsed)) {
          seenRequests.push(parsed);
        }
        const params = isRecord(parsed) && isRecord(parsed.params) ? parsed.params : {};
        const isFull = params.full === true;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            result: {
              ok: true,
              game: "poe2",
              className: "Duelist",
              ascendClassName: "Master at Arms",
              allocatedNodes: [2001, 2002, 2003, 2004],
              overrides: isFull ? overrides : { "2001": overrides["2001"] },
              weaponSetState: isFull
                ? {
                    activeWeaponSet: 1,
                    nodeModes: { "2001": 0, "2002": 1, "2003": 2, "2004": 3 },
                  }
                : { activeWeaponSet: 1 },
            },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const addr = server.address();
      assert.ok(addr !== null && typeof addr === "object");
      writeDaemonState(runtimeDir, {
        game: "poe2",
        protocol: DAEMON_PROTOCOL_VERSION,
        cli_version: CLI_VERSION,
        pid: process.pid,
        host: "127.0.0.1",
        port: addr.port,
        token,
        started_at: new Date().toISOString(),
        pob_dir: runtimeDir,
      });

      const ctx: CliCommandContext = {
        command: "tree",
        rawArgv: ["tree", "view"],
        subArgs: ["view"],
        cwd: runtimeDir,
        runtimeDir,
        env: { POB2_RUNTIME_DIR: runtimeDir },
        options: { platform: process.platform },
        version: CLI_VERSION,
        flags: {
          json: false,
          compact: false,
          quiet: false,
          offline: true,
          autonomous: false,
          fields: undefined,
          section: undefined,
          outPath: undefined,
          maxOutputBytes: undefined,
          redTextAck: undefined,
          help: false,
          version: false,
        },
        io: { stdout: () => {}, stderr: () => {} },
        registry: {
          register: () => {},
          get: () => undefined,
          list: () => [],
          formatBriefHelp: () => "",
          formatFullHelp: () => "",
          formatCommandHelp: () => null,
        },
      };

      const live = await fetchLiveTreeContextBestEffort(ctx, "main");
      assert.ok(live !== null);
      assert.equal(seenRequests.length, 1);
      const sentParams = isRecord(seenRequests[0]?.params) ? seenRequests[0].params : {};
      assert.equal(sentParams.full, true);
      assert.deepEqual(live.weaponSets, {
        ws1: [2002],
        ws2: [2003],
        ws3: [2004],
      });
      assert.equal(Object.keys(live.attrOverrides ?? {}).length, 20);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("rejects whitespace-padded config keys in bridge_rpc set_config and reset_config before calling Lua", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-bridge-rpc-ws-"));
    try {
      const rt = path.join(tmp, "rt");
      fs.mkdirSync(rt, { recursive: true });
      const engineDir = createMockEngineDir(tmp);
      const clients: RecordingBridgeClient[] = [];

      const manager = new DaemonManager({
        runtimeDir: rt,
        engineDir,
        token: "test-ws-token",
        env: { POB2_RUNTIME_DIR: rt, POB2_ENGINE_DIR: engineDir },
        offline: true,
        bridgeClientFactory: (slotName: string) => {
          const client = new RecordingBridgeClient({
            engineDir,
            runtimeDir: rt,
            slotName,
          });
          clients.push(client);
          return client;
        },
      });
      try {
        const slot = manager.getSlotRecord("main");
        slot.committedCode = "stub-code";
        slot.rev = 1;

        for (const method of ["set_config", "reset_config"] as const) {
          for (const paddedKey of [" enemyDistance", "enemyDistance "]) {
            await assert.rejects(
              () =>
                manager.dispatch("bridge_rpc", {
                  target: "main",
                  method,
                  params: { var: paddedKey, value: 1 },
                }),
              (err: unknown) => {
                assert.ok(err instanceof AppError);
                assert.equal(err.code, "POE2-INVALID-FIELD");
                assert.equal(err.exitCode, EXIT_CODES.INVALID_ARGS);
                const suggestions = err.details?.suggestions;
                assert.ok(Array.isArray(suggestions) && suggestions[0] === "enemyDistance");
                return true;
              },
            );
          }
        }
        const totalBridgeCalls = clients.reduce((acc, c) => acc + c.seenCalls.length, 0);
        assert.equal(
          totalBridgeCalls,
          0,
          "whitespace-padded config keys must never reach Lua bridge_rpc",
        );
      } finally {
        await manager.shutdownAll();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("defaults undying_hate and heroic tragedy jewel radar & CLI specs to very_large radius", () => {
    const { sceneInput } = buildSceneFromJewelRadar(
      {
        candidates: [
          { jewelFamily: "Undying Hate", socketNodeId: 45196 },
          { jewelFamily: "Heroic Tragedy", socketNodeId: 58953 },
        ],
      },
      null,
      null,
    );
    assert.deepEqual(sceneInput.jewels, [
      { kind: "undying_hate", socketNodeId: 45196, tier: "very_large" },
      { kind: "undying_hate", socketNodeId: 58953, tier: "very_large" },
    ]);
    assert.deepEqual(parseJewelOverlaySpec("45196:undying_hate"), {
      kind: "undying_hate",
      socketNodeId: 45196,
      tier: "very_large",
    });
    assert.deepEqual(parseJewelOverlaySpec("uh:45196"), {
      kind: "undying_hate",
      socketNodeId: 45196,
      tier: "very_large",
    });
    assert.deepEqual(parseJewelOverlaySpec("60735:heroic_tragedy"), {
      kind: "undying_hate",
      socketNodeId: 60735,
      tier: "very_large",
      conquerorType: "kalguur",
    });
    assert.deepEqual(parseJewelOverlaySpec("heroic_tragedy:60735"), {
      kind: "undying_hate",
      socketNodeId: 60735,
      tier: "very_large",
      conquerorType: "kalguur",
    });
    assert.deepEqual(parseJewelOverlaySpec("ht:60735:very_large"), {
      kind: "undying_hate",
      socketNodeId: 60735,
      tier: "very_large",
      conquerorType: "kalguur",
    });
    assert.throws(
      () => parseJewelOverlaySpec("60735:bogus_tier"),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.match(err.message, /undying_hate/);
        assert.match(err.message, /heroic_tragedy/);
        return true;
      },
    );

    // From Nothing candidates resolve by keystone anchorName (never colliding onto socketNodeId) and deduplicate.
    const bm = loadTreeVizBaseMap();
    const ksNames = [...bm.keystoneIds]
      .map((id) => bm.nodes.get(id))
      .filter((n) => n !== undefined && n.name.length > 0)
      .slice(0, 2);
    assert.equal(ksNames.length, 2);
    const { sceneInput: fnScene } = buildSceneFromJewelRadar(
      {
        candidates: [
          { jewelFamily: "From Nothing", socketNodeId: 61834, anchorName: ksNames[0]?.name },
          { jewelFamily: "From Nothing", socketNodeId: 61834, anchorName: ksNames[1]?.name },
          { jewelFamily: "From Nothing", socketNodeId: 61834, anchorName: ksNames[0]?.name },
        ],
      },
      null,
      bm,
    );
    assert.deepEqual(fnScene.jewels, [
      { kind: "from_nothing", keystoneNodeId: ksNames[0]?.nodeId, tier: "small" },
      { kind: "from_nothing", keystoneNodeId: ksNames[1]?.nodeId, tier: "small" },
    ]);

    const liveConquered = {
      allocated: [61834, 63659],
      conqueringSockets: {
        "61834": { conquerorType: "abyss", jewelSeed: 8205 },
      },
      conqueredNodes: [
        {
          nodeId: 63659,
          name: "Grand Tribute",
          originalName: "Clever Construction",
          conquerorType: "abyss",
          desecrated: true,
          socketId: 61834,
        },
      ],
    };
    const { sceneInput: liveScene } = buildSceneFromJewelRadar(
      {
        candidates: [
          { jewelFamily: "Undying Hate", socketNodeId: 61834, seed: 8205 },
          { jewelFamily: "Heroic Tragedy", socketNodeId: 58953 },
          { jewelFamily: "Undying Hate", socketNodeId: 61834, seed: 9999 },
          { jewelFamily: "Undying Hate", socketNodeId: 58953 },
          { jewelFamily: "Heroic Tragedy", socketNodeId: 61834 },
        ],
      },
      liveConquered,
      null,
    );
    assert.deepEqual(liveScene.jewels, [
      {
        kind: "undying_hate",
        socketNodeId: 61834,
        tier: "very_large",
        liveSimulated: true,
        conquerorType: "abyss",
        conqueredNotables: [
          {
            nodeId: 63659,
            name: "Grand Tribute",
            originalName: "Clever Construction",
            conquerorType: "abyss",
            desecrated: true,
          },
        ],
      },
      { kind: "undying_hate", socketNodeId: 58953, tier: "very_large" },
      { kind: "undying_hate", socketNodeId: 61834, tier: "very_large" },
      { kind: "undying_hate", socketNodeId: 58953, tier: "very_large" },
      { kind: "undying_hate", socketNodeId: 61834, tier: "very_large" },
    ]);

    const baseMap = loadTreeVizBaseMap();
    const builtDual = buildTreeScene(baseMap, toTreeSceneInput(liveScene));
    const uhOverlays = builtDual.jewels.filter((j) => j.kind === "undying_hate");
    assert.equal(uhOverlays.length, 5);
    assert.equal(uhOverlays[0]?.liveSimulated, true);
    assert.equal(uhOverlays[0]?.r01Disclaimer, undefined);
    assert.equal(uhOverlays[0]?.conqueredNotables?.length, 1);
    for (let idx = 1; idx < uhOverlays.length; idx += 1) {
      assert.equal(uhOverlays[idx]?.liveSimulated, undefined);
      assert.equal(uhOverlays[idx]?.conqueredNotables, undefined);
      assert.ok((uhOverlays[idx]?.r01Disclaimer ?? "").includes("R-01"));
    }

    // Strict /^\d+$/ override keys: malformed trailing-garbage keys like "63659abc" must be ignored.
    const strictCtx = extractLiveTreeContext({
      allocatedNodes: [61834, 63659],
      overrides: {
        "63659abc": { why: "conquered", name: "GarbageKey", nodeType: "Notable" },
        "61834xyz": { why: "conquered", nodeType: "Socket", conquerorType: "abyss" },
      },
    });
    assert.ok(strictCtx !== null);
    assert.equal(strictCtx.conqueredNodes, undefined);
    assert.equal(strictCtx.conqueringSockets, undefined);

    const { sceneInput: guardScene } = buildSceneFromJewelRadar(
      { candidates: [{ jewelFamily: "Undying Hate", socketNodeId: 61834 }] },
      { ...liveConquered, timelessGuardWarning: "treeVersion 1_1 mismatch" },
      null,
    );
    assert.deepEqual(guardScene.jewels, [
      {
        kind: "undying_hate",
        socketNodeId: 61834,
        tier: "very_large",
        guardWarning: "treeVersion 1_1 mismatch",
      },
    ]);
  });
});
