// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { RED_TEXT_PROBE_DEGRADED_PREFIX } from "@pob4agents/analyzer";
import {
  AppError,
  isRecord,
  isUnknownArray,
  shareCodeToXml,
  TOKEN_HEADER,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
  BridgePool,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import { CLI_VERSION, startDaemonServer, writeDaemonState } from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema, DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { handleTreeApplyRpc } from "../src/daemon/handlers/tree_apply.js";
import { handleTreeWeaponSetClearRpc } from "../src/daemon/handlers/tree_weapon_set_clear.js";
import type { DaemonRpcHost, DaemonSlotRecord } from "../src/daemon/types.js";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

const HEART_OF_THE_WELL_RAW = [
  "Rarity: UNIQUE",
  "Heart of the Well",
  "Diamond",
  "Item Level: 82",
  "Limited to: 1",
  "Implicits: 0",
  "{desecrated}Gain 10% of Damage as Extra Physical Damage",
  "{desecrated}16% increased Attack Speed",
  "{desecrated}20% increased Critical Hit Chance",
  "{desecrated}15% increased Stun Buildup",
].join("\n");

interface MockDaemon {
  readonly runtimeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly requests: Array<{ readonly action: string; readonly params: Record<string, unknown> }>;
  close(): Promise<void>;
}

async function startMockTreeDaemon(
  responder: (
    action: string,
    params: Record<string, unknown>,
  ) => { readonly status?: number; readonly body: Record<string, unknown> },
): Promise<MockDaemon> {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-ws-clear-"));
  const token = "test-daemon-token-ws-clear";
  const requests: Array<{ readonly action: string; readonly params: Record<string, unknown> }> = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    req.on("end", () => {
      if (req.headers[TOKEN_HEADER.toLowerCase()] !== token) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
        return;
      }
      const parsed = parseJsonObj(Buffer.concat(chunks).toString("utf8"));
      const action = typeof parsed.action === "string" ? parsed.action : "";
      const params = isRecord(parsed.params) ? parsed.params : {};
      requests.push({ action, params });
      const reply = responder(action, params);
      res.writeHead(reply.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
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

  return {
    runtimeDir,
    env: {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_NO_CHANGELOG_NOTICE: "1",
    },
    requests,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    },
  };
}

describe("pob2 tree weapon-set clear, 3-WS tree display, and Unique Desecrated inspect CLI", () => {
  it("supports dry-run and --apply for tree weapon-set clear and rejects invalid set indices before daemon", async () => {
    const daemon = await startMockTreeDaemon((action, params) => {
      assert.equal(action, "tree_optimize");
      assert.equal(params.mode, "weapon-set-clear");
      const apply = params.apply === true;
      return {
        body: {
          ok: true,
          result: {
            ok: true,
            game: "poe2",
            mode: "weapon-set-clear",
            target: "main",
            weaponSet: params.weaponSet,
            applied: apply,
            dryRun: !apply,
            removedNodeCount: 24,
            removedNodeIds: [301, 302],
            removedAttributeOverrideIds: [301],
            removedSocketNodeIds: [],
            ...(apply
              ? {
                  points: {
                    used: 117,
                    usedMax: 124,
                    weaponSets: [
                      { used: 30, max: 30 },
                      { used: 29, max: 30 },
                      { used: 0, max: 30 },
                    ],
                    ascUsed: 8,
                    ascMax: 8,
                    sockets: 3,
                  },
                  rev: 2,
                  undoDepth: 1,
                }
              : { rev: 1 }),
          },
        },
      };
    });

    try {
      // Fail-fast on invalid weapon set indices with 0 daemon hits.
      for (const argv of [
        ["tree", "weapon-set", "clear", "--json"],
        ["tree", "weapon-set", "clear", "0", "--json"],
        ["tree", "weapon-set", "clear", "4", "--json"],
      ]) {
        const bad = await captureCli(argv, { runtimeDir: daemon.runtimeDir, env: daemon.env });
        assert.equal(bad.code, 1, `Expected exit 1 for ${argv.join(" ")}`);
        const env = CliErrorEnvelopeSchema.parse(JSON.parse(bad.stdout));
        assert.equal(env.code, "POE2-INVALID-ARGS");
      }
      assert.equal(daemon.requests.length, 0);

      // Dry-run default
      const dryMd = await captureCli(["tree", "weapon-set", "clear", "3"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
      });
      assert.equal(dryMd.code, 0, dryMd.stderr);
      assert.ok(
        dryMd.stdout.includes("Dry-run preview: would clear 24 exclusive WS3"),
        dryMd.stdout,
      );
      assert.ok(dryMd.stdout.includes("--apply"), dryMd.stdout);
      assert.equal(daemon.requests[0]?.params.apply, false);
      assert.equal(daemon.requests[0]?.params.weaponSet, 3);

      // Commit with --apply
      const applyMd = await captureCli(["tree", "weapon-set", "clear", "3", "--apply"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
      });
      assert.equal(applyMd.code, 0, applyMd.stderr);
      assert.ok(applyMd.stdout.includes("Cleared 24 exclusive WS3"), applyMd.stdout);
      assert.ok(applyMd.stdout.includes("Ascendancy 8/8"), applyMd.stdout);
      assert.ok(!applyMd.stdout.includes("WS3 0/30"), applyMd.stdout);
      assert.equal(daemon.requests[1]?.params.apply, true);
    } finally {
      await daemon.close();
    }
  });

  it("renders WS3 in pob2 tree when WS3 > 0 and omits WS3 while preserving Ascendancy 8/8 when WS3 = 0", async () => {
    let ws3Used = 24;
    const daemon = await startMockTreeDaemon((action) => {
      assert.equal(action, "tree");
      return {
        body: {
          ok: true,
          result: {
            ok: true,
            game: "poe2",
            className: "Duelist",
            ascendClassName: "Master at Arms",
            allocatedCount: ws3Used > 0 ? 183 : 159,
            points: {
              used: 117,
              usedMax: 124,
              weaponSets: [
                { used: 30, max: 30 },
                { used: 29, max: 30 },
                { used: ws3Used, max: 30 },
              ],
              ascUsed: 8,
              ascMax: 8,
              sockets: 3,
            },
          },
        },
      };
    });

    try {
      const withWs3 = await captureCli(["tree"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
      });
      assert.equal(withWs3.code, 0, withWs3.stderr);
      assert.ok(
        withWs3.stdout.includes(
          "Points: Passives 117/124 (7 unallocated) | WS1 30/30 / WS2 29/30 / WS3 24/30 | Ascendancy 8/8 | Jewel sockets 3",
        ),
        withWs3.stdout,
      );

      ws3Used = 0;
      const withoutWs3 = await captureCli(["tree"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
      });
      assert.equal(withoutWs3.code, 0, withoutWs3.stderr);
      assert.ok(
        withoutWs3.stdout.includes(
          "Points: Passives 117/124 (7 unallocated) | WS1 30/30 / WS2 29/30 | Ascendancy 8/8 | Jewel sockets 3",
        ),
        withoutWs3.stdout,
      );
      assert.ok(!withoutWs3.stdout.includes("Ascendancy 0/30"));
    } finally {
      await daemon.close();
    }
  });

  it("renders Heart of the Well as legal with intrinsic unique desecrated label in pob2 item inspect", async () => {
    const res = await captureCli(["item", "inspect", "--text", HEART_OF_THE_WELL_RAW], {
      env: { POB2_NO_CHANGELOG_NOTICE: "1" },
    });
    assert.equal(res.code, 0, res.stderr);
    assert.ok(res.stdout.includes("Legal(1.0+): true"), res.stdout);
    assert.ok(res.stdout.includes("Desecrated: 4 (unique intrinsic)"), res.stdout);
    assert.ok(!res.stdout.includes("Desecrated: 4/1"), res.stdout);
    assert.ok(!res.stdout.includes("[Legality]"), res.stdout);
  });

  it("renders corrupted Omen of Putrefaction Runic Ward helmet as legal with Putrefaction label in pob2 item inspect", async () => {
    const putrefactionRaw = [
      "Rarity: RARE",
      "Lost Coronet",
      "Runeforged Cryptic Crown",
      "Armour: 86",
      "Energy Shield: 24",
      "Runic Ward: 254",
      "Item Level: 81",
      "LevelReq: 80",
      "Implicits: 0",
      "{desecrated}+146 to maximum Life",
      "{desecrated}+25 to Intelligence",
      "{desecrated}+34% to Lightning Resistance",
      "{desecrated}50% increased Warcry Speed",
      "{desecrated}46% increased Rage Cost Efficiency",
      "{desecrated}74% increased Glory generation",
      "Corrupted",
    ].join("\n");
    const res = await captureCli(["item", "inspect", "--text", putrefactionRaw], {
      env: { POB2_NO_CHANGELOG_NOTICE: "1" },
    });
    assert.equal(res.code, 0, res.stderr);
    assert.ok(res.stdout.includes("Legal(1.0+): true"), res.stdout);
    assert.ok(res.stdout.includes("Crafted: 0/1"), res.stdout);
    assert.ok(res.stdout.includes("Desecrated: 6/6 (Omen of Putrefaction)"), res.stdout);
    assert.ok(!res.stdout.includes("Runic Ward: 254"), res.stdout);
    assert.ok(!res.stdout.includes("[Legality]"), res.stdout);
  });
});

const WS3_RED_TEXT_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="93" className="Duelist" ascendClassName="Master at Arms"/>',
  '  <Tree activeSpec="1">',
  '    <Spec treeVersion="1_0" nodes="10,101,201,301,302">',
  '      <WeaponSet1 nodes="101"/>',
  '      <WeaponSet2 nodes="201"/>',
  '      <WeaponSet3 nodes="301,302"/>',
  "    </Spec>",
  "  </Tree>",
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Items activeItemSet="1"><ItemSet id="1"/></Items>',
  "  <Config/>",
  "</PathOfBuilding2>",
].join("\n");

interface FakeWsClearBridgeController {
  xml: string;
  failNextImport: boolean;
  failAllRedTextProbes: boolean;
}

function createWsClearMockSpawner(ctrl: FakeWsClearBridgeController): BridgeChildSpawner {
  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    stdin.on("data", (chunk: Buffer | string) => {
      buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
      let idx = buf.indexOf("\n");
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.length > 0) {
          const parsed: unknown = JSON.parse(line);
          if (
            isRecord(parsed) &&
            typeof parsed.id === "number" &&
            typeof parsed.method === "string"
          ) {
            const params = isRecord(parsed.params) ? parsed.params : {};
            let response: Record<string, unknown>;
            if (parsed.method === "version") {
              response = {
                id: parsed.id,
                ok: true,
                result: { pobVersion: "0.26.0", bridge: "2.0.0" },
              };
            } else if (parsed.method === "import_code") {
              if (ctrl.failNextImport) {
                ctrl.failNextImport = false;
                response = { id: parsed.id, ok: false, error: "simulated engine import failure" };
              } else {
                ctrl.xml = shareCodeToXml(String(params.code ?? ""));
                response = { id: parsed.id, ok: true, result: { ok: true } };
              }
            } else if (parsed.method === "export_code") {
              response = { id: parsed.id, ok: true, result: { code: xmlToShareCode(ctrl.xml) } };
            } else if (parsed.method === "get_build_info") {
              const hasWs3 = ctrl.xml.includes("<WeaponSet3");
              response = {
                id: parsed.id,
                ok: true,
                result: {
                  level: 93,
                  className: "Duelist",
                  ascendClassName: "Master at Arms",
                  treeVersion: "1_0",
                  points: {
                    display: hasWs3
                      ? "117 / 124  30 / 30  29 / 30  2 / 30  8 / 8"
                      : "117 / 124  30 / 30  29 / 30  0 / 30  8 / 8",
                    used: 117,
                    usedMax: 124,
                    weaponSets: [
                      { used: 30, max: 30 },
                      { used: 29, max: 30 },
                    ],
                    ascUsed: hasWs3 ? 2 : 0,
                    ascMax: 30,
                    sockets: 3,
                  },
                },
              };
            } else if (parsed.method === "red_text_probe") {
              if (ctrl.failAllRedTextProbes) {
                response = { id: parsed.id, ok: false, error: "probe crashed" };
              } else {
                // Red-text source only exists while WS3 is allocated in ctrl.xml.
                const hasWs3 = ctrl.xml.includes("<WeaponSet3");
                response = {
                  id: parsed.id,
                  ok: true,
                  result: {
                    game: "poe2",
                    activeWeaponSet: 1,
                    items: hasWs3
                      ? [
                          {
                            slot: "Amulet",
                            itemId: 9,
                            itemName: "WS3 Trigger Amulet",
                            rarity: "UNIQUE",
                            isJewel: false,
                            isFlaskOrCharm: false,
                            weaponSet: null,
                            inWeaponSetActive: true,
                            line: "Triggers Unmodeled WS3 Burst on Swap",
                            extraFragment: "on Swap",
                          },
                        ]
                      : [],
                    skills: [],
                    treeNodes: [],
                    bondedRunes: [],
                  },
                };
              }
            } else {
              response = { id: parsed.id, ok: true, result: { ok: true } };
            }
            stdout.write(`${JSON.stringify(response)}\n`);
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.26.0", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      pid: process.pid,
      stdin,
      stdout,
      stderr,
      get killed() {
        return killed;
      },
      get exitCode() {
        return exitCode;
      },
      kill: () => {
        if (!killed) {
          killed = true;
          exitCode = 0;
          stdin.end();
          stdout.end();
          stderr.end();
          emitter.emit("exit", 0, null);
        }
        return true;
      },
    });
    return child;
  };
}

function createWsClearBridgeFactory(
  tmpDir: string,
  ctrl: FakeWsClearBridgeController,
): BridgeClientFactory {
  const spawner = createWsClearMockSpawner(ctrl);
  return (slotName) =>
    new BridgeClient({
      slotName,
      engineDir: tmpDir,
      runtimeDir: tmpDir,
      spawnChild: spawner,
      launchSpecOverride: {
        exe: "mock",
        args: [],
        cwd: tmpDir,
        env: {},
        gameDir: tmpDir,
        dataRoot: tmpDir,
        bridgeLua: path.join(tmpDir, "bridge.lua"),
        runnerLua: path.join(tmpDir, "runner.lua"),
        backend: "custom-cmd",
      },
      skipVersionProbe: true,
    });
}

function readWarnings(obj: Readonly<Record<string, unknown>>): readonly string[] {
  return isUnknownArray(obj.warnings)
    ? obj.warnings.filter((w): w is string => typeof w === "string")
    : [];
}

describe("handleTreeWeaponSetClearRpc real daemon handler contract", () => {
  it("handles dry-run, --apply + undo, import_code failure rollback, and drops stale red-text warnings once WS3 is cleared", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ws-clear-rpc-"));
    const ctrl: FakeWsClearBridgeController = {
      xml: WS3_RED_TEXT_BUILD_XML,
      failNextImport: false,
      failAllRedTextProbes: false,
    };
    const daemon = await startDaemonServer({
      runtimeDir,
      engineDir: runtimeDir,
      offline: true,
      disableGlobalIdle: true,
      announceStderr: () => {},
      bridgeClientFactory: createWsClearBridgeFactory(runtimeDir, ctrl),
    });
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

    try {
      const loadRes = await captureCli(["load", xmlToShareCode(WS3_RED_TEXT_BUILD_XML), "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(loadRes.code, 0, loadRes.stderr);

      // 1a. Unacked dry-run fails closed with exit 2 and RED_TEXT_GATE_REQUIRED.
      const blockedDry = await captureCli(["tree", "weapon-set", "clear", "3", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(blockedDry.code, 2, blockedDry.stderr);
      assert.equal(parseJsonObj(blockedDry.stdout).code, "RED_TEXT_GATE_REQUIRED");

      // 1b. Autonomous dry-run emits pre-clear AUTONOMOUS warning and leaves build untouched.
      const dryRes = await captureCli(
        ["tree", "weapon-set", "clear", "3", "--autonomous", "--json"],
        { runtimeDir, env },
      );
      assert.equal(dryRes.code, 0, dryRes.stderr);
      const dryObj = parseJsonObj(dryRes.stdout);
      assert.equal(dryObj.applied, false);
      assert.equal(dryObj.removedNodeCount, 2);
      assert.ok(
        readWarnings(dryObj).some(
          (w) => w.includes("[RED-TEXT-GATE: AUTONOMOUS]") && w.includes("NEEDS-IN-GAME-CHECK"),
        ),
        `Expected pre-clear AUTONOMOUS warning on dry-run, got: ${JSON.stringify(dryObj.warnings)}`,
      );
      assert.ok(ctrl.xml.includes("<WeaponSet3"));

      // 2. Engine-first rollback: when import_code fails on --apply, slot state stays intact.
      ctrl.failNextImport = true;
      const failApply = await captureCli(
        ["tree", "weapon-set", "clear", "3", "--apply", "--autonomous", "--json"],
        {
          runtimeDir,
          env,
        },
      );
      assert.notEqual(failApply.code, 0);
      assert.ok(ctrl.xml.includes("<WeaponSet3"));

      // 3. Successful --apply clears WS3 (which also clears the red-text source) -> no stale RED-TEXT-GATE warning!
      const applyRes = await captureCli(
        ["tree", "weapon-set", "clear", "3", "--apply", "--autonomous", "--json"],
        {
          runtimeDir,
          env,
        },
      );
      assert.equal(applyRes.code, 0, applyRes.stderr);
      const applyObj = parseJsonObj(applyRes.stdout);
      assert.equal(applyObj.applied, true);
      assert.equal(applyObj.undoDepth, 1);
      assert.ok(!ctrl.xml.includes("<WeaponSet3"));
      assert.ok(
        !readWarnings(applyObj).some((w) => w.includes("[RED-TEXT-GATE")),
        `Stale pre-clear RED-TEXT-GATE warning leaked after WS3 removal: ${JSON.stringify(applyObj.warnings)}`,
      );
      assert.ok(isRecord(applyObj.points));
      assert.equal(applyObj.points.ascUsed, 8);
      assert.equal(applyObj.points.ascMax, 8);

      // 4. Undo restores WS3 cleanly.
      const undoRes = await captureCli(["undo", "--json"], { runtimeDir, env });
      assert.equal(undoRes.code, 0, undoRes.stderr);
      assert.ok(ctrl.xml.includes("<WeaponSet3"));
    } finally {
      await daemon.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("preserves [red-text-probe-degraded] on --apply when both pre- and post-clear probes fail, and clears redoStack when committedCode is null", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ws-clear-degraded-"));
    const ctrl: FakeWsClearBridgeController = {
      xml: WS3_RED_TEXT_BUILD_XML,
      failNextImport: false,
      failAllRedTextProbes: true,
    };
    const pool = new BridgePool({
      clientFactory: createWsClearBridgeFactory(tmpDir, ctrl),
    });
    const rec: DaemonSlotRecord = {
      slotName: "main",
      committedCode: null,
      sourceLabel: "ws3-test",
      buildInfo: null,
      rev: 1,
      undoStack: [],
      redoStack: [{ code: "stale-redo", sourceLabel: "stale", buildInfo: null }],
    };
    const host: DaemonRpcHost = {
      runtimeDir: tmpDir,
      engineDir: tmpDir,
      assetsDir: undefined,
      dataDir: undefined,
      offline: true,
      getUpdateEngineDir: () => tmpDir,
      getEnv: () => ({}),
      getPlatform: () => process.platform,
      getBridgePool: () => pool,
      hasLoadedSlot: () => true,
      requireLoadedSlot: () => rec,
      getSlotRecord: () => rec,
      ensureSlotRehydrated: async () => {},
      persistSlotsRecovery: () => {},
      loadIntoSlot: async () => ({}),
      runBridgeRpc: async () => ({}),
      registerRpcHandler: () => {},
    };

    try {
      const res = await handleTreeWeaponSetClearRpc(host, {
        target: "main",
        weaponSet: 3,
        apply: true,
      });
      assert.equal(res.applied, true);
      assert.equal(rec.rev, 2);
      // exported.code fallback populated undoStack (and cleared stale redoStack).
      assert.equal(rec.undoStack.length, 1);
      assert.equal(rec.redoStack.length, 0);
      assert.equal(rec.redTextProbeDegradedRev, 2);
      const warns = readWarnings(res);
      assert.ok(
        warns.some((w) => w.includes(RED_TEXT_PROBE_DEGRADED_PREFIX)),
        `Expected ${RED_TEXT_PROBE_DEGRADED_PREFIX} on double probe degradation, got: ${JSON.stringify(warns)}`,
      );
    } finally {
      await pool.closeAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handleTreeApplyRpc rejects non-empty ws3 when Manifold Master #50042 is absent from shared", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-apply-ws3-guard-"));
    const ctrl: FakeWsClearBridgeController = {
      xml: WS3_RED_TEXT_BUILD_XML,
      failNextImport: false,
      failAllRedTextProbes: true,
    };
    const pool = new BridgePool({
      clientFactory: createWsClearBridgeFactory(tmpDir, ctrl),
    });
    const rec: DaemonSlotRecord = {
      slotName: "main",
      committedCode: xmlToShareCode(WS3_RED_TEXT_BUILD_XML),
      sourceLabel: "ws3-apply-guard",
      buildInfo: null,
      rev: 1,
      undoStack: [],
      redoStack: [],
    };
    const host: DaemonRpcHost = {
      runtimeDir: tmpDir,
      engineDir: tmpDir,
      assetsDir: locatePoe2Assets().assetsRoot,
      dataDir: undefined,
      offline: true,
      getUpdateEngineDir: () => tmpDir,
      getEnv: () => ({}),
      getPlatform: () => process.platform,
      getBridgePool: () => pool,
      hasLoadedSlot: () => true,
      requireLoadedSlot: () => rec,
      getSlotRecord: () => rec,
      ensureSlotRehydrated: async () => {},
      persistSlotsRecovery: () => {},
      loadIntoSlot: async () => ({}),
      runBridgeRpc: async () => ({}),
      registerRpcHandler: () => {},
    };

    try {
      await assert.rejects(
        () =>
          handleTreeApplyRpc(host, {
            target: "main",
            shared: [50986, 56910],
            ws3: [41210],
            apply: true,
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.message.includes("50042"),
      );
      assert.equal(rec.rev, 1);
    } finally {
      await pool.closeAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
