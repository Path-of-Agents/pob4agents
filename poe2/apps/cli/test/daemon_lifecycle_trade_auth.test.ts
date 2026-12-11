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
import { isRecord, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import {
  CliErrorEnvelopeSchema,
  DiagnoseOutputSchema,
  LoadOutputSchema,
  StopOutputSchema,
  SummaryOutputSchema,
} from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const POE2_XML_LV90 = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Witch" ascendClassName="Infernalist" />
  <Notes>^7Infernalist Bossing Build Notes</Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101,102" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>`;

const POE2_XML_LV94 = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="94" className="Witch" ascendClassName="Infernalist" />
  <Notes>^7Upgraded Bossing Build</Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101,102,103,104" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>`;

const POE1_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" className="Witch" ascendClassName="Necromancer" />
</PathOfBuilding>`;

const CN_RITUAL_TABLET_TEXT = `物品类别: 先驱石板
稀有度: 魔法
驱灵仪式石板
--------
剩余使用次数: 7
--------
你的地图中的驱灵仪式祭坛有 18% 几率包含额外贡品
地图中的怪物群大小增加 12%
`;

const HELMET_RAW = `Item Class: Helmets
Rarity: Rare
Blight Crown
Kamasan Tiara
Sockets: S
--------
Energy Shield: 220
--------
Item Level: 82
--------
+80 to maximum Life
+35% to Fire Resistance
+30% to Cold Resistance
`;

interface MockEngineState {
  level: number;
  tribute: number;
  helmetRaw: string;
  xml: string;
  nodes: number[];
  snaps: Map<string, { level: number; tribute: number; helmetRaw: string; xml: string }>;
  snapSeq: number;
}

function parseJsonUnknown(raw: string): unknown {
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed = parseJsonUnknown(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function computeMockStats(st: MockEngineState): Record<string, number> {
  const hasLife = st.helmetRaw.includes("+80 to maximum Life");
  const hasFire = st.helmetRaw.includes("+35% to Fire Resistance");
  const hasCold = st.helmetRaw.includes("+30% to Cold Resistance");
  const levelBoost = (st.level - 90) * 5000;
  return {
    CombinedDPS: 185000 + levelBoost + (hasLife ? 8000 : 0),
    TotalDPS: 185000 + levelBoost + (hasLife ? 8000 : 0),
    FullDPS: 185000 + levelBoost + (hasLife ? 8000 : 0),
    TotalEHP: 42000 + (st.level - 90) * 1200 + (hasLife ? 4500 : 0) + (hasFire ? 3000 : 0),
    Life: 2400 + (st.level - 90) * 35 + (hasLife ? 160 : 0),
    EnergyShield: 2800,
    Mana: 1100,
    Spirit: 160,
    SpiritUnreserved: 40,
    Str: 85,
    ReqStr: 70,
    Dex: 90,
    ReqDex: 65,
    Int: 210,
    ReqInt: 180,
    FireResist: hasFire ? 75 : 52,
    FireResistMax: 75,
    FireOvercap: hasFire ? 18 : 0,
    ColdResist: hasCold ? 75 : 55,
    ColdResistMax: 75,
    ColdOvercap: hasCold ? 5 : 0,
    LightningResist: 75,
    LightningResistMax: 75,
    LightningOvercap: 22,
    ChaosResist: 15,
    ChaosResistMax: 75,
    PhysicalMaximumHitTaken: 14500,
    FireMaximumHitTaken: 28000,
    ColdMaximumHitTaken: 28000,
    LightningMaximumHitTaken: 28000,
    ChaosMaximumHitTaken: 16000,
    Tribute: st.tribute,
  };
}

function dispatchMockLuaRpc(
  st: MockEngineState,
  method: string,
  params: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (method === "version") {
    return {
      pobVersion: "0.15.0-mock",
      bridge: "2.0.0",
      caps: { cowSnapshot: true, directCalc: false, localeSwitch: false },
    };
  }
  if (method === "import_code") {
    const code = typeof params.code === "string" ? params.code : "";
    const xml = shareCodeToXml(code);
    st.xml = xml;
    const lvlM = /level="(\d+)"/.exec(xml);
    st.level = lvlM?.[1] !== undefined ? Number.parseInt(lvlM[1], 10) : 90;
    const nodesM = /nodes="([^"]+)"/.exec(xml);
    if (nodesM?.[1] !== undefined) {
      st.nodes = nodesM[1]
        .split(",")
        .map((n) => Number.parseInt(n, 10))
        .filter((n) => Number.isFinite(n));
    }
    return { ok: true };
  }
  if (method === "export_code") {
    const curXml = st.xml.replace(/level="\d+"/, `level="${st.level}"`);
    return { code: xmlToShareCode(curXml) };
  }
  if (method === "save_xml") {
    return { xml: st.xml.replace(/level="\d+"/, `level="${st.level}"`) };
  }
  if (method === "get_build_info") {
    return {
      level: st.level,
      classId: 7,
      className: "Witch",
      ascendClassName: "Infernalist",
      treeVersion: "0_5",
      points: { used: st.nodes.length, total: 123 },
    };
  }
  if (method === "get_stats") {
    return { stats: computeMockStats(st) };
  }
  if (method === "get_notes") {
    return { text: "^7Infernalist Bossing Build Notes" };
  }
  if (method === "list_items") {
    return {
      items: [
        {
          id: 1,
          name: "Blight Crown",
          baseName: "Kamasan Tiara",
          type: "Helmet",
          rarity: "Rare",
          raw: st.helmetRaw,
        },
      ],
      slots: [{ name: "Helmet", selItemId: 1 }],
    };
  }
  if (method === "item_raw") {
    return { id: 1, raw: st.helmetRaw };
  }
  if (method === "add_item") {
    if (typeof params.raw === "string") {
      st.helmetRaw = params.raw;
    }
    return { id: 1 };
  }
  if (method === "list_skills") {
    return {
      groups: [
        {
          index: 1,
          label: "Main Spark",
          enabled: true,
          gems: [{ index: 1, name: "Spark", level: 20, quality: 20, enabled: true }],
        },
      ],
    };
  }
  if (method === "list_config") {
    return { inputs: { enemyIsBoss: "Pinnacle" }, customMods: "" };
  }
  if (method === "get_tree_state") {
    return {
      classId: 7,
      className: "Witch",
      ascendClassName: "Infernalist",
      allocatedNodes: [...st.nodes],
      allocatedCount: st.nodes.length,
    };
  }
  if (method === "get_weapon_set_state") {
    return { activeWeaponSet: 1, weaponSet1Points: 4, weaponSet2Points: 4 };
  }
  if (method === "get_engine_diagnostics") {
    return { ok: true, unparsedMods: [], warnings: [] };
  }
  if (method === "deep_audit_probe") {
    return { unparsedMods: [], lineageSupports: [], vaalLimbs: [] };
  }
  if (method === "eval_honest_dehydration") {
    return { flagged: false, inflatedStats: [], notes: [] };
  }
  if (method === "cow_snapshot") {
    st.snapSeq += 1;
    const snapId = `snap-${st.snapSeq}`;
    st.snaps.set(snapId, {
      level: st.level,
      tribute: st.tribute,
      helmetRaw: st.helmetRaw,
      xml: st.xml,
    });
    return { snapId };
  }
  if (method === "cow_restore") {
    const snapId = typeof params.snapId === "string" ? params.snapId : "";
    const snap = st.snaps.get(snapId);
    if (snap !== undefined) {
      st.level = snap.level;
      st.tribute = snap.tribute;
      st.helmetRaw = snap.helmetRaw;
      st.xml = snap.xml;
    }
    if (params.drop === true) {
      st.snaps.delete(snapId);
    }
    return { ok: true };
  }
  if (method === "cow_drop") {
    const snapId = typeof params.snapId === "string" ? params.snapId : "";
    st.snaps.delete(snapId);
    return { ok: true };
  }
  if (method === "set_build_field") {
    if (params.field === "level" && typeof params.value === "number") {
      st.level = params.value;
    }
    return { ok: true };
  }
  if (method === "set_skill_weapon_set") {
    return { ok: true, noOp: true };
  }
  if (method === "rank_uniques_slot") {
    return {
      slot: params.slotName ?? "Helmet",
      results: [{ name: "Atziri's Disdain", dpsDeltaPct: 4.2, ehpDeltaPct: 12.5 }],
    };
  }
  if (method === "compute_grad_build") {
    return { gradients: [{ stat: "maximum_life", dDps: 0.1, dEhp: 25.0 }] };
  }
  return { ok: true };
}

function createMockBridgeSpawner(): BridgeChildSpawner {
  return () => {
    const state: MockEngineState = {
      level: 90,
      tribute: 320,
      helmetRaw: HELMET_RAW,
      xml: POE2_XML_LV90,
      nodes: [100, 101, 102],
      snaps: new Map(),
      snapSeq: 0,
    };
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
            const p = isRecord(parsed.params) ? parsed.params : {};
            const result = dispatchMockLuaRpc(state, parsed.method, p);
            stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.15.0-mock", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99999,
      get exitCode() {
        return exitCode;
      },
      get killed() {
        return killed;
      },
      kill(): boolean {
        if (!killed) {
          killed = true;
          exitCode = 0;
          emitter.emit("exit", 0, null);
        }
        return true;
      },
    });
    return child;
  };
}

function createMockClientFactory(runtimeDir: string): BridgeClientFactory {
  const spawner = createMockBridgeSpawner();
  return (slotName: string) =>
    new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      spawnChild: spawner,
      launchSpecOverride: {
        exe: "mock-luajit",
        args: [],
        cwd: runtimeDir,
        env: {},
        gameDir: runtimeDir,
        dataRoot: runtimeDir,
        bridgeLua: path.join(runtimeDir, "bridge.lua"),
        runnerLua: path.join(runtimeDir, "runner.lua"),
        backend: "custom-cmd",
      },
    });
}

describe("Stage 2B Loopback HTTP 401 Zero-Leak & Full Daemon Lifecycle", () => {
  it("falls back to L0 with ZERO cookie leak across tablet inspect --price, item inspect --price, and trade search/price/recommend on HTTP 401", async () => {
    const secretToken = "UltraSecretCnToken999XYZ";
    let receivedRequests = 0;
    const server = http.createServer((req, res) => {
      receivedRequests += 1;
      const echoedCookie = String(req.headers.cookie ?? "");
      const body = JSON.stringify({
        error: {
          code: 8,
          message: `Session expired for cookie ${echoedCookie}`,
        },
      });
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(body);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr !== null && typeof addr === "object");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cn401-"));
    const tabletFile = path.join(tmpDir, "cn_tablet.txt");
    fs.writeFileSync(tabletFile, CN_RITUAL_TABLET_TEXT, "utf8");

    const cnEnv: NodeJS.ProcessEnv = {
      POB2_NO_CHANGELOG_NOTICE: "1",
      POB2_CACHE_DIR: path.join(tmpDir, "cache"),
      POB2_CN_POESESSID: secretToken,
      POB2_CN_TRADE_BASE_URL: `http://127.0.0.1:${addr.port}`,
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
    };

    try {
      // 1. tablet inspect --price --realm cn
      const tRes = await captureCli(
        ["tablet", "inspect", "--file", tabletFile, "--price", "--realm", "cn", "--json"],
        { env: cnEnv },
      );
      assert.equal(tRes.code, 0, tRes.stdout);
      assert.ok(!tRes.stdout.includes(secretToken), "tablet inspect leaked CN session token!");
      assert.ok(
        !tRes.stderr.includes(secretToken),
        "tablet inspect stderr leaked CN session token!",
      );
      const tObj = parseJsonObj(tRes.stdout);
      assert.ok(isRecord(tObj.price));
      assert.equal(tObj.price.tier, "L0");
      assert.equal(tObj.price.authFallback, true);
      assert.equal(tObj.price.httpStatus, 401);
      assert.equal(tObj.price.degradedReason, "cn_session_expired");

      // 2. item inspect --price --realm cn (auto-delegated to tablet inspect)
      const iRes = await captureCli(
        ["item", "inspect", "--file", tabletFile, "--price", "--realm", "cn", "--json"],
        { env: cnEnv },
      );
      assert.equal(iRes.code, 0, iRes.stdout);
      assert.ok(!iRes.stdout.includes(secretToken), "item inspect leaked CN session token!");
      const iObj = parseJsonObj(iRes.stdout);
      assert.equal(iObj.delegatedTo, "tablet inspect");
      assert.ok(isRecord(iObj.price));
      assert.equal(iObj.price.tier, "L0");
      assert.equal(iObj.price.authFallback, true);
      assert.equal(iObj.price.degradedReason, "cn_session_expired");

      // 3. trade search --realm cn
      const sRes = await captureCli(
        ["trade", "search", "--type", "Ritual Precursor Tablet", "--realm", "cn", "--json"],
        { env: cnEnv },
      );
      assert.equal(sRes.code, 0, sRes.stdout);
      assert.ok(!sRes.stdout.includes(secretToken), "trade search leaked CN session token!");
      const sObj = parseJsonObj(sRes.stdout);
      assert.equal(sObj.tier, "L0");
      assert.equal(sObj.authFallback, true);
      assert.equal(sObj.httpStatus, 401);
      assert.equal(sObj.degradedReason, "cn_session_expired");
      const sQuery =
        isRecord(sObj.queryPayload) && isRecord(sObj.queryPayload.query)
          ? sObj.queryPayload.query
          : {};
      const sStatus = isRecord(sQuery.status) ? sQuery.status : {};
      assert.equal(sStatus.option, "securable");

      // 4. trade price & trade recommend --realm cn
      const pRes = await captureCli(
        ["trade", "price", "--type", "Ritual Precursor Tablet", "--realm", "cn", "--json"],
        { env: cnEnv },
      );
      assert.equal(pRes.code, 0, pRes.stdout);
      assert.ok(!pRes.stdout.includes(secretToken), "trade price leaked CN session token!");
      const pObj = parseJsonObj(pRes.stdout);
      assert.equal(pObj.tier, "L0");
      assert.equal(pObj.degradedReason, "cn_session_expired");

      const rRes = await captureCli(
        ["trade", "recommend", "--slot", "Helmet", "--realm", "cn", "--json"],
        { env: cnEnv },
      );
      assert.equal(rRes.code, 0, rRes.stdout);
      assert.ok(!rRes.stdout.includes(secretToken), "trade recommend leaked CN session token!");
      const rObj = parseJsonObj(rRes.stdout);
      assert.equal(rObj.tier, "L0");
      assert.equal(rObj.degradedReason, "cn_session_expired");

      assert.ok(
        receivedRequests >= 5,
        `Expected >=5 loopback HTTP 401 hits, got ${receivedRequests}`,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs full mock-engine daemon lifecycle: load -> summary -> diagnose -> audit -> what-if -> undo/redo -> ablate -> fix-gaps -> spirit -> compare/diff -> stop", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-stage2b-daemon-"));
    const xmlA = path.join(runtimeDir, "buildA.xml");
    const xmlB = path.join(runtimeDir, "buildB.xml");
    const poe1File = path.join(runtimeDir, "poe1.xml");
    fs.writeFileSync(xmlA, POE2_XML_LV90, "utf8");
    fs.writeFileSync(xmlB, POE2_XML_LV94, "utf8");
    fs.writeFileSync(poe1File, POE1_XML, "utf8");

    const env: NodeJS.ProcessEnv = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    const running = await startDaemonServer({
      runtimeDir,
      disableGlobalIdle: true,
      offline: true,
      env,
      bridgeClientFactory: createMockClientFactory(runtimeDir),
    });

    try {
      // 1. Load valid PoE2 XML & reject PoE1 XML
      const loadRes = await captureCli(["load", xmlA, "--json"], { runtimeDir, env });
      assert.equal(loadRes.code, 0, loadRes.stdout);
      const loadValid = LoadOutputSchema.parse(parseJsonUnknown(loadRes.stdout));
      assert.equal(loadValid.buildInfo.level, 90);

      const badLoad = await captureCli(["load", poe1File, "--json"], { runtimeDir, env });
      assert.equal(badLoad.code, 1);
      const badEnv = CliErrorEnvelopeSchema.parse(parseJsonUnknown(badLoad.stdout));
      assert.equal(badEnv.errorKind, "CrossGameBlock");

      // 2. summary, diagnose (golden schema + resistance policy), audit
      const sumRes = await captureCli(["summary", "--json"], { runtimeDir, env });
      assert.equal(sumRes.code, 0, sumRes.stdout);
      const sumValid = SummaryOutputSchema.parse(parseJsonUnknown(sumRes.stdout));
      assert.equal(sumValid.build.level, 90);
      assert.ok(sumValid.primaryDps > 100000);

      const diagRes = await captureCli(["diagnose", "--json"], { runtimeDir, env });
      assert.equal(diagRes.code, 0, diagRes.stdout);
      const diagValid = DiagnoseOutputSchema.parse(parseJsonUnknown(diagRes.stdout));
      assert.equal(diagValid.audit.resistances.policy, "cap_plus_overcap_buffer_no_equalization");

      for (const readCmd of [
        ["audit", "--json"],
        ["items", "--json"],
        ["skills", "--json"],
        ["config", "--json"],
        ["tree", "--json"],
        ["notes", "--json"],
        ["export", "--format", "code", "--json"],
        ["export", "--format", "xml", "--json"],
      ]) {
        const res = await captureCli(readCmd, { runtimeDir, env });
        assert.equal(res.code, 0, `${readCmd.join(" ")} failed: ${res.stdout}`);
        const obj = parseJsonObj(res.stdout);
        assert.equal(obj.ok, true);
      }

      // 3. CoW what-if (rollback verified, zero Tribute drift)
      const wiPreview = await captureCli(["what-if", "config", "--level", "95", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(wiPreview.code, 0, wiPreview.stdout);
      const wiObj = parseJsonObj(wiPreview.stdout);
      assert.equal(wiObj.applied, false);

      // Confirm build rolled back to Lv90
      const afterPreview = SummaryOutputSchema.parse(
        parseJsonUnknown((await captureCli(["summary", "--json"], { runtimeDir, env })).stdout),
      );
      assert.equal(afterPreview.build.level, 90);

      // 4. what-if --apply -> undo -> redo
      const wiApply = await captureCli(
        ["what-if", "config", "--level", "95", "--apply", "--json"],
        { runtimeDir, env },
      );
      assert.equal(wiApply.code, 0, wiApply.stdout);
      const appliedSum = SummaryOutputSchema.parse(
        parseJsonUnknown((await captureCli(["summary", "--json"], { runtimeDir, env })).stdout),
      );
      assert.equal(appliedSum.build.level, 95);

      const undoRes = await captureCli(["undo", "--json"], { runtimeDir, env });
      assert.equal(undoRes.code, 0, undoRes.stdout);
      const undoneSum = SummaryOutputSchema.parse(
        parseJsonUnknown((await captureCli(["summary", "--json"], { runtimeDir, env })).stdout),
      );
      assert.equal(undoneSum.build.level, 90);

      const redoRes = await captureCli(["redo", "--json"], { runtimeDir, env });
      assert.equal(redoRes.code, 0, redoRes.stdout);
      const redoneSum = SummaryOutputSchema.parse(
        parseJsonUnknown((await captureCli(["summary", "--json"], { runtimeDir, env })).stdout),
      );
      assert.equal(redoneSum.build.level, 95);

      // 5. #TG-TS3 live no-op set_skill_weapon_set -> POE2-NO-OP exit 1
      const noOpSkill = await captureCli(
        ["what-if", "skill", "--gem-group", "1", "--set1", "true", "--json"],
        { runtimeDir, env },
      );
      assert.equal(noOpSkill.code, 1, noOpSkill.stdout);
      const noOpEnv = CliErrorEnvelopeSchema.parse(parseJsonUnknown(noOpSkill.stdout));
      assert.equal(noOpEnv.code, "POE2-NO-OP");

      // 6. #37 item inspect --ablate, item db, live fix-gaps, live spirit, trade shopping-list/appraise, compare & diff
      for (const liveCmd of [
        ["item", "inspect", "--slot", "Helmet", "--ablate", "--json"],
        ["item", "db", "--slot", "Helmet", "--json"],
        ["fix-gaps", "--json"],
        ["spirit", "--json"],
        ["trade", "shopping-list", "--offline", "--json"],
        ["trade", "appraise", "--offline", "--json"],
        ["compare", xmlB, "--json"],
        ["diff", xmlB, "--json"],
      ]) {
        const res = await captureCli(liveCmd, { runtimeDir, env });
        assert.equal(res.code, 0, `${liveCmd.join(" ")} failed: ${res.stdout}`);
        const obj = parseJsonObj(res.stdout);
        assert.equal(obj.ok, true);
      }

      // 7. Stop daemon via CLI
      const stopRes = await captureCli(["stop", "--json"], { runtimeDir, env });
      assert.equal(stopRes.code, 0, stopRes.stdout);
      const stopValid = StopOutputSchema.parse(parseJsonUnknown(stopRes.stdout));
      assert.equal(stopValid.stopped, true);
    } finally {
      await running.stop().catch(() => {});
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("emits a live snapshot timestamp hint in trade recommend Markdown without polluting --json output", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-trade-recommend-md-"));
    try {
      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: tmpDir,
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      const beforeMs = Date.now();
      const mdRes = await captureCli(["trade", "recommend", "--slot", "Helmet", "--offline"], {
        runtimeDir: tmpDir,
        env,
      });
      const afterMs = Date.now();
      assert.equal(mdRes.code, 0, mdRes.stderr || mdRes.stdout);
      assert.match(mdRes.stdout, /^### PoE2 Trade2 Upgrades — Helmet /m);
      const snapMatch = mdRes.stdout.match(
        /^- Snapshot: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) \(live point-in-time; do not cache or reuse\)$/m,
      );
      assert.ok(snapMatch !== null, `Missing snapshot hint line in Markdown:\n${mdRes.stdout}`);
      const parsedMs = Date.parse(snapMatch[1] ?? "");
      assert.ok(
        Number.isFinite(parsedMs) && parsedMs >= beforeMs - 1000 && parsedMs <= afterMs + 1000,
        `Unexpected snapshot timestamp: ${snapMatch[1]}`,
      );

      const jsonRes = await captureCli(
        ["trade", "recommend", "--slot", "Helmet", "--offline", "--json"],
        { runtimeDir: tmpDir, env },
      );
      assert.equal(jsonRes.code, 0, jsonRes.stderr || jsonRes.stdout);
      assert.ok(!jsonRes.stdout.includes("live point-in-time; do not cache or reuse"));
      const jsonObj = parseJsonObj(jsonRes.stdout);
      assert.equal(jsonObj.ok, true);
      assert.equal(jsonObj.game, "poe2");
      assert.equal(jsonObj.slot, "Helmet");
      assert.equal(Object.hasOwn(jsonObj, "snapshot"), false);
      assert.equal(Object.hasOwn(jsonObj, "queriedAt"), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
