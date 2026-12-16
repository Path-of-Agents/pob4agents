// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import {
  appendRedTextGateWarningIfNeeded,
  RED_TEXT_PROBE_DEGRADED_WARNING,
  refreshSlotRedTextGate,
  updateSlotRedTextGate,
} from "@pob4agents/analyzer";
import {
  AppError,
  type BridgeTransport,
  err,
  isRecord,
  isUnknownArray,
  ok,
  shareCodeToXml,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { DiagnoseOutputSchema, WhatIfOutputSchema } from "@pob4agents/schema";
import type { DaemonSlotRecord } from "../src/daemon/types.js";
import { captureCli } from "./support/cli.js";

const BUILD_FOX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" />
  <Notes>Fox Idol test build</Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101,102" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>`;

const BUILD_ALT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="94" className="Monk" ascendClassName="Invoker" />
  <Notes>Alt core red-text build</Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101,102" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>`;

interface MockState {
  level: number;
  xml: string;
  customMods: string;
  mode: "fox" | "alt";
  snaps: Map<string, { level: number; xml: string; customMods: string; mode: "fox" | "alt" }>;
  snapSeq: number;
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function readWarnings(obj: Readonly<Record<string, unknown>>): readonly string[] {
  if (!isUnknownArray(obj.warnings)) {
    return [];
  }
  return obj.warnings.filter((w): w is string => typeof w === "string");
}

function makeRedTextProbePayload(mode: "fox" | "alt"): Record<string, unknown> {
  if (mode === "alt") {
    return {
      game: "poe2",
      activeWeaponSet: 1,
      items: [
        {
          slot: "Amulet",
          itemId: 50,
          itemName: "Alt Trigger Amulet",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "Triggers Unmodeled Nova instead of normal cast",
          extraFragment: "instead of normal cast",
          parseFailure: "extra",
        },
      ],
      passives: [],
      customMods: [],
      unsimulatedSkills: [],
      foxIdolUnsimulated: [],
    };
  }
  return {
    game: "poe2",
    activeWeaponSet: 1,
    items: [
      {
        slot: "Body Armour",
        itemId: 10,
        itemName: "Expert Plate",
        rarity: "RARE",
        isJewel: false,
        isFlaskOrCharm: false,
        weaponSet: null,
        inWeaponSetActive: true,
        line: "Idols socketed in this item gain the benefits of their Bonded modifiers",
        extraFragment: "Idols socketed in this item gain the benefits of their Bonded modifiers",
        parseFailure: "extra",
      },
      {
        slot: "Weapon 1 Swap",
        itemId: 11,
        itemName: "Swap Trigger Mace",
        rarity: "UNIQUE",
        isJewel: false,
        isFlaskOrCharm: false,
        weaponSet: 2,
        inWeaponSetActive: false,
        line: "Triggers Unmodeled Swap Slam on Hit",
        extraFragment: "Unmodeled Swap Slam",
        parseFailure: "extra",
      },
    ],
    passives: [],
    customMods: [],
    unsimulatedSkills: [],
    foxIdolUnsimulated: [
      {
        slot: "Body Armour",
        itemId: 10,
        itemName: "Expert Plate",
        rarity: "RARE",
        idolRunes: ["Fox Idol"],
        bondedLines: ["Bonded: +30 to Spirit"],
        enablerDetected: true,
      },
    ],
  };
}

function makeMockDeepAuditProbe(): Record<string, unknown> {
  return {
    pob2Version: "0.23.1",
    treeVersion: "0_5",
    conversion: { table: {}, deadMods: [] },
    tabulateAttribution: [],
    armour: { armour: 0, physicalLadder: [] },
    deflection: { isIllusionRisk: false },
    block: { overcap: 0 },
    esChaosCi: { isCI: false, chaosDoubleEsDamage: false },
    pinnacleBuildup: {},
    spirit: { total: 160, unreserved: 40, overloaded: false },
    charmBloat: { conditionUsingCharm: false, hasForUtopia: false },
    resists: {
      Fire: { final: 75, total: 95, cap: 75 },
      Cold: { final: 75, total: 95, cap: 75 },
      Lightning: { final: 75, total: 95, cap: 75 },
      Chaos: { final: 25, total: 25, cap: 75 },
    },
    bondedRunes: {
      ascendClassName: "Infernalist",
      isShaman: false,
      canUseBonded: false,
      affectedItemCount: 0,
      affectedItems: [],
    },
    weaponSetSwapAudit: { checked: false },
  };
}

function dispatchMockRpc(
  st: MockState,
  method: string,
  params: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (method === "version") {
    return {
      pobVersion: "0.23.1",
      bridge: "2.0.0",
      caps: { cowSnapshot: true, treeTopology: true },
    };
  }
  if (method === "import_code") {
    const code = typeof params.code === "string" ? params.code : "";
    const xml = shareCodeToXml(code);
    st.xml = xml;
    st.mode = xml.includes("Invoker") ? "alt" : "fox";
    const lvlM = /level="(\d+)"/.exec(xml);
    st.level = lvlM?.[1] !== undefined ? Number.parseInt(lvlM[1], 10) : 92;
    return { ok: true };
  }
  if (method === "export_code") {
    return { code: xmlToShareCode(st.xml.replace(/level="\d+"/, `level="${st.level}"`)) };
  }
  if (method === "get_build_info") {
    return {
      level: st.level,
      classId: st.mode === "alt" ? 5 : 7,
      className: st.mode === "alt" ? "Monk" : "Witch",
      ascendClassName: st.mode === "alt" ? "Invoker" : "Infernalist",
      treeVersion: "0_5",
      pointsUsed: 3,
      pointsTotal: 120,
      ascUsed: 8,
    };
  }
  if (method === "get_stats") {
    const customBonus = st.customMods.length > 0 ? 50_000 : 0;
    const lvlBonus = (st.level - 92) * 4000;
    return {
      stats: {
        CombinedDPS: 150_000 + lvlBonus + customBonus,
        TotalDPS: 150_000 + lvlBonus + customBonus,
        TotalEHP: 25_000 + (st.level - 92) * 500,
        Life: 2400,
        EnergyShield: 1200,
        Mana: 900,
        Spirit: 160,
        SpiritUnreserved: 40,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 25,
      },
    };
  }
  if (method === "get_notes") {
    return { notes: st.mode === "alt" ? "Alt notes" : "Fox build notes" };
  }
  if (method === "list_items") {
    return {
      slots: [
        { name: "Weapon 1", selItemId: 1 },
        { name: "Helmet", selItemId: 2 },
      ],
      items: [
        {
          id: 1,
          name: "Test Wand",
          baseName: "Withered Wand",
          type: "Wand",
          rarity: "RARE",
          raw: "Rarity: RARE\nTest Wand\nWithered Wand\nSockets: S\nImplicits: 0\n+50% increased Spell Damage",
        },
        {
          id: 2,
          name: "Test Crown",
          baseName: "Kamasan Tiara",
          type: "Helmet",
          rarity: "RARE",
          raw: "Rarity: RARE\nTest Crown\nKamasan Tiara\nImplicits: 0\n+80 to maximum Life",
        },
      ],
    };
  }
  if (method === "list_skills") {
    return { mainSocketGroup: 1, groups: [{ label: "Main", enabled: true, gems: [] }] };
  }
  if (method === "list_config") {
    return { sections: [], inputs: {}, customMods: st.customMods };
  }
  if (method === "list_tree" || method === "get_tree") {
    return {
      classId: 7,
      className: "Witch",
      ascendClassName: "Infernalist",
      treeVersion: "0_5",
      allocatedNodes: [100, 101, 102],
      allocatedCount: 3,
    };
  }
  if (method === "get_tree_topology") {
    return {
      treeVersion: "0_5",
      nodes: [
        { id: 100, name: "Start", type: "ClassStart", isClassStart: true, neighbors: [101] },
        {
          id: 101,
          name: "Small A",
          type: "Normal",
          neighbors: [100, 102],
          stats: ["+10 to Strength"],
        },
        {
          id: 102,
          name: "Leaf B",
          type: "Normal",
          neighbors: [101],
          stats: ["+5% increased Damage"],
        },
      ],
    };
  }
  if (method === "node_power") {
    return { report: [{ id: 102, dpsPct: 0.4 }] };
  }
  if (method === "deep_audit_probe") {
    return makeMockDeepAuditProbe();
  }
  if (method === "red_text_probe") {
    return makeRedTextProbePayload(st.mode);
  }
  if (method === "eval_honest_dehydration") {
    return { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0 };
  }
  if (method === "set_build_field" && params.field === "level") {
    st.level = typeof params.value === "number" ? params.value : st.level;
    return { ok: true };
  }
  if (method === "set_config" && params.key === "customMods") {
    st.customMods = typeof params.value === "string" ? params.value : "";
    return { ok: true };
  }
  if (method === "set_custom_mods") {
    st.customMods = typeof params.text === "string" ? params.text : "";
    return { ok: true };
  }
  if (method === "add_item" || method === "equip_item") {
    const txt = String(params.raw ?? params.rawText ?? params.text ?? "");
    if (txt.includes("Alt Trigger Amulet")) {
      st.mode = "alt";
      st.xml = BUILD_ALT_XML;
    }
    return { ok: true, id: 50 };
  }
  if (method === "cow_snapshot") {
    st.snapSeq += 1;
    const snapId = `snap-${st.snapSeq}`;
    st.snaps.set(snapId, {
      level: st.level,
      xml: st.xml,
      customMods: st.customMods,
      mode: st.mode,
    });
    return { snapId };
  }
  if (method === "cow_restore") {
    const snap = st.snaps.get(String(params.snapId ?? ""));
    if (snap !== undefined) {
      st.level = snap.level;
      st.xml = snap.xml;
      st.customMods = snap.customMods;
      st.mode = snap.mode;
    }
    return { ok: true };
  }
  if (method === "cow_drop") {
    st.snaps.delete(String(params.snapId ?? ""));
    return { ok: true };
  }
  if (method === "eval_item_tooltip_batch") {
    return { results: [{ dpsDelta: 2500, ehpDelta: 0 }] };
  }
  if (method === "trade_generate_query") {
    return {
      queryJson:
        '{"query":{"status":{"option":"securable"},"stats":[{"type":"weight","filters":[{"id":"explicit.stat_3299347043","value":{"weight":10}}]}]},"sort":{"statgroup.0":"desc"}}',
    };
  }
  if (method === "compute_grad_build") {
    return { gradients: [{ stat: "maximum_life", dDps: 0.1, dEhp: 25.0 }] };
  }
  return { ok: true };
}

function createMockSpawner(options?: {
  failRedTextProbeCount?: number;
  failProbeAtCalls?: ReadonlySet<number>;
}): BridgeChildSpawner {
  let remainingProbeFails = options?.failRedTextProbeCount ?? 0;
  let probeCallSeq = 0;
  const failAt = options?.failProbeAtCalls;
  return () => {
    const st: MockState = {
      level: 92,
      xml: BUILD_FOX_XML,
      customMods: "",
      mode: "fox",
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
            let shouldFailProbe = false;
            if (parsed.method === "red_text_probe") {
              probeCallSeq += 1;
              if (remainingProbeFails > 0) {
                remainingProbeFails -= 1;
                shouldFailProbe = true;
              } else if (failAt?.has(probeCallSeq) === true) {
                shouldFailProbe = true;
              }
            }
            if (shouldFailProbe) {
              stdout.write(
                `${JSON.stringify({ id: parsed.id, ok: false, error: "transient red_text_probe timeout" })}\n`,
              );
            } else {
              const p = isRecord(parsed.params) ? parsed.params : {};
              const result = dispatchMockRpc(st, parsed.method, p);
              stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
            }
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.23.1", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99998,
      get exitCode() {
        return exitCode;
      },
      get killed() {
        return killed;
      },
      kill: () => {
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

async function verifyDiagnoseAndProjection(
  cliOpts: { readonly runtimeDir: string; readonly cwd: string; readonly env: NodeJS.ProcessEnv },
  tmpDir: string,
): Promise<string> {
  // 0. Blank --red-text-ack fails fast.
  const badAck = await captureCli(["--red-text-ack=", "about", "--json"], cliOpts);
  assert.equal(badAck.code, 1);
  assert.equal(parseJsonObj(badAck.stdout).code, "POE2-INVALID-ARGS");

  // 1. Load Fox Idol build.
  const xmlFile = path.join(tmpDir, "fox.xml");
  fs.writeFileSync(xmlFile, BUILD_FOX_XML, "utf8");
  const loadRes = await captureCli(["load", xmlFile, "--json"], cliOpts);
  assert.equal(loadRes.code, 0, loadRes.stderr);

  // 2. diagnose --json: single-source Fox Idol (literally 1 occurrence), lowRelevance omitted by default.
  const diagJsonCap = await captureCli(["diagnose", "--json"], cliOpts);
  assert.equal(diagJsonCap.code, 0, diagJsonCap.stderr);
  const diagJson = parseJsonObj(diagJsonCap.stdout);
  const parsedDiag = DiagnoseOutputSchema.parse(diagJson);
  assert.equal(parsedDiag.redTextGate?.required, true);
  const gateKey = parsedDiag.redTextGate?.gateKey ?? "";
  assert.equal(gateKey.length, 12);
  assert.equal((diagJsonCap.stdout.match(/Fox Idol/g) ?? []).length, 1);
  const auditRec = isRecord(diagJson.audit) ? diagJson.audit : {};
  const unsup = isRecord(auditRec.unsupportedMods) ? auditRec.unsupportedMods : {};
  assert.equal(unsup.lowRelevanceCount, 1);
  assert.equal(unsup.lowRelevance, undefined);

  // 3. diagnose --all-red --json expands lowRelevance.
  const diagAllCap = await captureCli(["diagnose", "--all-red", "--json"], cliOpts);
  assert.equal(diagAllCap.code, 0);
  const diagAll = parseJsonObj(diagAllCap.stdout);
  const allAudit = isRecord(diagAll.audit) ? diagAll.audit : {};
  const allUnsup = isRecord(allAudit.unsupportedMods) ? allAudit.unsupportedMods : {};
  assert.ok(Array.isArray(allUnsup.lowRelevance) && allUnsup.lowRelevance.length === 1);

  // 4. diagnose Markdown: banner is line 1 BEFORE summary, and red-text section BEFORE findings.
  const diagMdCap = await captureCli(["diagnose"], cliOpts);
  assert.equal(diagMdCap.code, 0);
  const mdLines = diagMdCap.stdout.trim().split(/\r?\n/);
  assert.ok(mdLines[0]?.includes("[RED-TEXT-GATE]"), `Line 1 was: ${mdLines[0]}`);
  const summaryIdx = diagMdCap.stdout.indexOf("### PoE2 Build Summary");
  const redIdx = diagMdCap.stdout.indexOf("#### PoB2 红字 / 未模拟影响清单");
  const findingIdx = diagMdCap.stdout.indexOf("[WARNING red_text_summary]");
  assert.ok(summaryIdx > 0 && redIdx > summaryIdx && findingIdx > redIdx);

  // 5. Projection penetration: redTextGate survives --fields & --section on diagnose/audit, NOT on about!
  const projDiag = await captureCli(
    ["diagnose", "--fields", "summary.primaryDps", "--json"],
    cliOpts,
  );
  assert.equal(projDiag.code, 0);
  const projDiagObj = parseJsonObj(projDiag.stdout);
  assert.ok(isRecord(projDiagObj.redTextGate));
  assert.equal(projDiagObj.redTextGate.gateKey, gateKey);

  const projAudit = await captureCli(["audit", "--section", "resistances", "--json"], cliOpts);
  assert.equal(projAudit.code, 0);
  assert.ok(isRecord(parseJsonObj(projAudit.stdout).redTextGate));

  const projAbout = await captureCli(["about", "--fields", "version", "--json"], cliOpts);
  assert.equal(projAbout.code, 0, projAbout.stdout);
  assert.equal(Object.hasOwn(parseJsonObj(projAbout.stdout), "redTextGate"), false);

  return gateKey;
}

async function verifyDownstreamGateAndAck(
  cliOpts: { readonly runtimeDir: string; readonly cwd: string; readonly env: NodeJS.ProcessEnv },
  tmpDir: string,
  gateKey: string,
): Promise<void> {
  // 6. what-if config --custom-mods stamps hypothetical: true + label (JSON & Markdown),
  //    and passively appends [RED-TEXT-GATE] warning with exit 0!
  const hypCap = await captureCli(
    ["what-if", "config", "--custom-mods", "+50% more Damage", "--json"],
    cliOpts,
  );
  assert.equal(hypCap.code, 0, hypCap.stderr);
  const hypObj = parseJsonObj(hypCap.stdout);
  WhatIfOutputSchema.parse(hypObj);
  assert.equal(hypObj.hypothetical, true);
  assert.equal(hypObj.label, "[用户假设推演，非 PoB2 原生实算]");
  assert.ok(readWarnings(hypObj).some((w) => w.includes("[RED-TEXT-GATE]")));
  assert.ok(readWarnings(hypObj).some((w) => w.includes(`gateKey=${gateKey}`)));

  const hypMd = await captureCli(
    ["what-if", "config", "--custom-mods", "+50% more Damage"],
    cliOpts,
  );
  assert.equal(hypMd.code, 0);
  assert.ok(hypMd.stdout.includes("[用户假设推演，非 PoB2 原生实算]"));

  // 7. Passive [RED-TEXT-GATE] warning on all remaining 4 downstream optimization commands (all exit 0!).
  const pruneCap = await captureCli(["tree", "prune", "--json"], cliOpts);
  assert.equal(pruneCap.code, 0, pruneCap.stderr);
  assert.ok(readWarnings(parseJsonObj(pruneCap.stdout)).some((w) => w.includes("[RED-TEXT-GATE]")));

  const runeCap = await captureCli(["rune", "rank", "--slot", "Weapon 1", "--json"], cliOpts);
  assert.equal(runeCap.code, 0, runeCap.stderr);
  assert.ok(readWarnings(parseJsonObj(runeCap.stdout)).some((w) => w.includes("[RED-TEXT-GATE]")));

  const craftCap = await captureCli(
    [
      "craft",
      "for-slot",
      "--slot",
      "Helmet",
      "--budget",
      "100",
      "--base",
      "Kamasan Tiara",
      "--want",
      "+80 to maximum Life",
      "--json",
    ],
    cliOpts,
  );
  assert.equal(craftCap.code, 0, craftCap.stderr);
  assert.ok(readWarnings(parseJsonObj(craftCap.stdout)).some((w) => w.includes("[RED-TEXT-GATE]")));

  const tradeCap = await captureCli(
    ["trade", "recommend", "--slot", "Helmet", "--offline", "--json"],
    cliOpts,
  );
  assert.equal(tradeCap.code, 0, tradeCap.stderr);
  assert.ok(readWarnings(parseJsonObj(tradeCap.stdout)).some((w) => w.includes("[RED-TEXT-GATE]")));

  // 8. Wrong --red-text-ack does NOT silence warning; matching --red-text-ack silences it and persists on slot!
  const wrongAckCap = await captureCli(
    ["--red-text-ack", "wrongkey0000", "what-if", "config", "--level", "95", "--json"],
    cliOpts,
  );
  assert.equal(wrongAckCap.code, 0);
  assert.ok(
    readWarnings(parseJsonObj(wrongAckCap.stdout)).some((w) => w.includes("[RED-TEXT-GATE]")),
  );

  const goodAckCap = await captureCli(
    ["--red-text-ack", gateKey, "what-if", "config", "--level", "95", "--json"],
    cliOpts,
  );
  assert.equal(goodAckCap.code, 0);
  const goodAckObj = parseJsonObj(goodAckCap.stdout);
  assert.equal(goodAckObj.hypothetical, undefined);
  assert.ok(!readWarnings(goodAckObj).some((w) => w.includes("[RED-TEXT-GATE]")));

  // Subsequent commands stay silenced for the same gateKey.
  const pruneSilenced = await captureCli(["tree", "prune", "--json"], cliOpts);
  assert.equal(pruneSilenced.code, 0);
  assert.ok(
    !readWarnings(parseJsonObj(pruneSilenced.stdout)).some((w) => w.includes("[RED-TEXT-GATE]")),
  );

  const tradeSilenced = await captureCli(
    ["trade", "recommend", "--slot", "Helmet", "--offline", "--json"],
    cliOpts,
  );
  assert.equal(tradeSilenced.code, 0);
  assert.ok(
    !readWarnings(parseJsonObj(tradeSilenced.stdout)).some((w) => w.includes("[RED-TEXT-GATE]")),
  );

  // 9. Loading a different build changes gateKey and auto-invalidates ack!
  const altXmlFile = path.join(tmpDir, "alt.xml");
  fs.writeFileSync(altXmlFile, BUILD_ALT_XML, "utf8");
  const loadAlt = await captureCli(["load", altXmlFile, "--json"], cliOpts);
  assert.equal(loadAlt.code, 0);

  const pruneAfterChange = await captureCli(["tree", "prune", "--json"], cliOpts);
  assert.equal(pruneAfterChange.code, 0);
  const afterWarns = readWarnings(parseJsonObj(pruneAfterChange.stdout));
  assert.ok(afterWarns.some((w) => w.includes("[RED-TEXT-GATE]")));
  assert.ok(!afterWarns.some((w) => w.includes(`gateKey=${gateKey}`)));
}

async function verifyLifecycleVariantsAndQueryGate(
  cliOpts: { readonly runtimeDir: string; readonly cwd: string; readonly env: NodeJS.ProcessEnv },
  tmpDir: string,
  foxGateKey: string,
): Promise<void> {
  // 10. Reload Fox build so we start with unacked foxGateKey, then check:
  //     (a) non-applied what-if leaves rev & redTextGate immutable;
  //     (b) what-if apply --variants stamps top-level hypothetical: true & label;
  //     (c) trade recommend --query & offline craft/rune emit [RED-TEXT-GATE] and persist ack;
  //     (d) what-if --apply changing core red-text invalidates ack, and undo restores foxGateKey!
  const foxFile = path.join(tmpDir, "fox.xml");
  assert.equal((await captureCli(["load", foxFile, "--json"], cliOpts)).code, 0);

  const statusBefore = parseJsonObj((await captureCli(["status", "--json"], cliOpts)).stdout);
  const mainBefore = isRecord(statusBefore.main) ? statusBefore.main : {};
  const revBefore = mainBefore.rev;

  const dryRun = await captureCli(
    [
      "what-if",
      "equip",
      "--slot",
      "Amulet",
      "--item-text",
      "Rarity: UNIQUE\nAlt Trigger Amulet\nAmber Amulet\nImplicits: 0\n+10 to Strength",
      "--json",
    ],
    cliOpts,
  );
  assert.equal(dryRun.code, 0, dryRun.stderr);
  const statusAfterDry = parseJsonObj((await captureCli(["status", "--json"], cliOpts)).stdout);
  const mainAfterDry = isRecord(statusAfterDry.main) ? statusAfterDry.main : {};
  assert.equal(mainAfterDry.rev, revBefore);
  assert.equal(
    isRecord(mainAfterDry.redTextGate) ? mainAfterDry.redTextGate.gateKey : null,
    foxGateKey,
  );

  // Top-level hypothetical stamp on `what-if apply --variants` (JSON + Markdown).
  const varJson = JSON.stringify([{ level: 93 }, { customMods: "+25% more Damage" }]);
  const varCap = await captureCli(["what-if", "apply", "--variants", varJson, "--json"], cliOpts);
  assert.equal(varCap.code, 0, varCap.stderr);
  const varObj = parseJsonObj(varCap.stdout);
  assert.equal(varObj.hypothetical, true);
  assert.equal(varObj.label, "[用户假设推演，非 PoB2 原生实算]");
  const varMd = await captureCli(["what-if", "apply", "--variants", varJson], cliOpts);
  assert.equal(varMd.code, 0);
  assert.ok(varMd.stdout.includes("[用户假设推演，非 PoB2 原生实算]"));

  // trade recommend --query + offline craft/rune still report live daemon gate via slot_red_text_gate!
  const qFile = path.join(tmpDir, "query.json");
  fs.writeFileSync(
    qFile,
    JSON.stringify({ query: { status: { option: "securable" }, stats: [] } }),
    "utf8",
  );
  const queryTrade = await captureCli(
    ["trade", "recommend", "--slot", "Helmet", "--query", qFile, "--offline", "--json"],
    cliOpts,
  );
  assert.equal(queryTrade.code, 0, queryTrade.stderr);
  assert.ok(
    readWarnings(parseJsonObj(queryTrade.stdout)).some((w) => w.includes(`gateKey=${foxGateKey}`)),
  );

  const offlineRune = await captureCli(
    ["rune", "rank", "--type", "Wand", "--offline-heuristic", "--json"],
    cliOpts,
  );
  assert.equal(offlineRune.code, 0, offlineRune.stderr);
  assert.ok(
    readWarnings(parseJsonObj(offlineRune.stdout)).some((w) => w.includes(`gateKey=${foxGateKey}`)),
  );

  // --red-text-ack on trade recommend --query silences AND persists onto the slot.
  const queryAck = await captureCli(
    [
      "--red-text-ack",
      foxGateKey,
      "trade",
      "recommend",
      "--slot",
      "Helmet",
      "--query",
      qFile,
      "--offline",
      "--json",
    ],
    cliOpts,
  );
  assert.equal(queryAck.code, 0, queryAck.stderr);
  assert.ok(
    !readWarnings(parseJsonObj(queryAck.stdout)).some((w) => w.includes("[RED-TEXT-GATE]")),
  );

  // Confirm persisted ack silences subsequent offline craft for-slot on same gateKey.
  const offlineCraftSilenced = await captureCli(
    [
      "craft",
      "for-slot",
      "--slot",
      "Helmet",
      "--budget",
      "100",
      "--base",
      "Kamasan Tiara",
      "--want",
      "+80 to maximum Life",
      "--offline",
      "--json",
    ],
    cliOpts,
  );
  assert.equal(offlineCraftSilenced.code, 0, offlineCraftSilenced.stderr);
  assert.ok(
    !readWarnings(parseJsonObj(offlineCraftSilenced.stdout)).some((w) =>
      w.includes("[RED-TEXT-GATE]"),
    ),
  );

  // what-if --apply mutating core red-text auto-invalidates ack with new gateKey; undo restores foxGateKey!
  const applyMut = await captureCli(
    [
      "what-if",
      "equip",
      "--slot",
      "Amulet",
      "--item-text",
      "Rarity: UNIQUE\nAlt Trigger Amulet\nAmber Amulet\nImplicits: 0\n+10 to Strength",
      "--apply",
      "--json",
    ],
    cliOpts,
  );
  assert.equal(applyMut.code, 0, applyMut.stderr);
  const pruneAfterApply = await captureCli(["tree", "prune", "--json"], cliOpts);
  assert.equal(pruneAfterApply.code, 0);
  const applyWarns = readWarnings(parseJsonObj(pruneAfterApply.stdout));
  assert.ok(applyWarns.some((w) => w.includes("[RED-TEXT-GATE]")));
  assert.ok(!applyWarns.some((w) => w.includes(`gateKey=${foxGateKey}`)));

  const undoCap = await captureCli(["undo", "--json"], cliOpts);
  assert.equal(undoCap.code, 0, undoCap.stderr);
  const statusAfterUndo = parseJsonObj((await captureCli(["status", "--json"], cliOpts)).stdout);
  const mainAfterUndo = isRecord(statusAfterUndo.main) ? statusAfterUndo.main : {};
  assert.equal(
    isRecord(mainAfterUndo.redTextGate) ? mainAfterUndo.redTextGate.gateKey : null,
    foxGateKey,
  );
}

function startMockDaemon(tmpDir: string, spawner: BridgeChildSpawner) {
  const factory: BridgeClientFactory = (slotName) =>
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
  return startDaemonServer({
    runtimeDir: tmpDir,
    engineDir: tmpDir,
    bridgeClientFactory: factory,
    disableGlobalIdle: true,
    offline: true,
    announceStderr: () => {},
  });
}

describe("CLI & Daemon — PoE2 Red-Text Gate (Plan A), Projection, Hypothetical Stamp & 5 Downstream Commands", () => {
  it("enforces banner placement, --all-red, --fields penetration, Fox Idol single-source, hypothetical stamp, passive warnings & --red-text-ack", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-redtext-gate-"));
    const server = await startMockDaemon(tmpDir, createMockSpawner());
    try {
      const cliOpts = { runtimeDir: tmpDir, cwd: tmpDir, env: { POB2_RUNTIME_DIR: tmpDir } };
      const gateKey = await verifyDiagnoseAndProjection(cliOpts, tmpDir);
      await verifyDownstreamGateAndAck(cliOpts, tmpDir, gateKey);
      await verifyLifecycleVariantsAndQueryGate(cliOpts, tmpDir, gateKey);
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserves same-rev cached gate on transient probe failure and clears stale older-rev gate", async () => {
    // Unit-level proof: refreshSlotRedTextGate preserves same-rev gate & clears stale older-rev gate.
    const failingTransport: BridgeTransport = {
      start: async () => ok(undefined),
      request: async () =>
        err(new AppError("POE2-BRIDGE-ERROR", "BridgeError", "transient red_text_probe timeout")),
      health: async () => ok({ ready: true, backend: "mock" }),
      close: async () => {},
    };
    const rec: DaemonSlotRecord = {
      slotName: "main",
      committedCode: "code",
      sourceLabel: "fox.xml",
      buildInfo: null,
      rev: 2,
      undoStack: [],
      redoStack: [],
    };
    const verified = { required: true, coreCount: 1, gateKey: "abcdef012345" } as const;
    updateSlotRedTextGate(rec, verified);

    const sameRev = await refreshSlotRedTextGate(rec, failingTransport);
    assert.deepEqual(sameRev, verified);
    assert.deepEqual(rec.redTextGate, { rev: 2, summary: verified });
    assert.equal(rec.redTextProbeDegradedRev, undefined);
    const preservedWarn = readWarnings(
      appendRedTextGateWarningIfNeeded(rec, sameRev, undefined, {}),
    );
    assert.ok(
      preservedWarn.some((w) => w.includes("[RED-TEXT-GATE]") && w.includes("abcdef012345")),
    );

    // Older-rev cached gate is cleared on probe failure and replaced by in-memory degraded rev warning.
    rec.rev = 3;
    const staleRes = await refreshSlotRedTextGate(rec, failingTransport);
    assert.equal(staleRes.required, false);
    assert.equal(rec.redTextGate, undefined);
    assert.equal(rec.redTextProbeDegradedRev, 3);
    const degradedWarn = readWarnings(
      appendRedTextGateWarningIfNeeded(rec, staleRes, undefined, {}),
    );
    assert.ok(degradedWarn.includes(RED_TEXT_PROBE_DEGRADED_WARNING));

    // CLI-level proof: probe succeeds on load (#1), transiently fails on audit (#2), gate stays enforced.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-redtext-preserve-"));
    const server = await startMockDaemon(
      tmpDir,
      createMockSpawner({ failProbeAtCalls: new Set([2]) }),
    );
    try {
      const cliOpts = { runtimeDir: tmpDir, cwd: tmpDir, env: { POB2_RUNTIME_DIR: tmpDir } };
      const xmlFile = path.join(tmpDir, "fox.xml");
      fs.writeFileSync(xmlFile, BUILD_FOX_XML, "utf8");
      assert.equal((await captureCli(["load", xmlFile, "--json"], cliOpts)).code, 0);

      const auditFail = await captureCli(["audit", "--json"], cliOpts);
      assert.equal(auditFail.code, 0);
      assert.ok(
        readWarnings(parseJsonObj(auditFail.stdout)).some((w) =>
          w.startsWith("[red-text-probe-degraded]"),
        ),
      );

      const pruneCap = await captureCli(["tree", "prune", "--json"], cliOpts);
      assert.equal(pruneCap.code, 0);
      const pruneWarns = readWarnings(parseJsonObj(pruneCap.stdout));
      assert.ok(pruneWarns.some((w) => w.includes("[RED-TEXT-GATE]")));
      assert.ok(!pruneWarns.includes(RED_TEXT_PROBE_DEGRADED_WARNING));

      const tradeCap = await captureCli(
        ["trade", "recommend", "--slot", "Helmet", "--offline", "--json"],
        cliOpts,
      );
      assert.equal(tradeCap.code, 0);
      assert.ok(
        readWarnings(parseJsonObj(tradeCap.stdout)).some((w) => w.includes("[RED-TEXT-GATE]")),
      );
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("emits [red-text-probe-degraded] on downstream commands with no cached gate and clears after probe recovers", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-redtext-retry-"));
    // Fail probes #1 (load), #2 (audit), #3 (tree prune), #4 (trade_generate_query), #5 (slot_red_text_gate), then succeed on #6!
    const server = await startMockDaemon(tmpDir, createMockSpawner({ failRedTextProbeCount: 5 }));
    try {
      const cliOpts = { runtimeDir: tmpDir, cwd: tmpDir, env: { POB2_RUNTIME_DIR: tmpDir } };
      const xmlFile = path.join(tmpDir, "fox.xml");
      fs.writeFileSync(xmlFile, BUILD_FOX_XML, "utf8");
      assert.equal((await captureCli(["load", xmlFile, "--json"], cliOpts)).code, 0);

      const recoveryPath = path.join(tmpDir, "slots_recovery.json");
      if (fs.existsSync(recoveryPath)) {
        assert.ok(!fs.readFileSync(recoveryPath, "utf8").includes("redTextProbeDegradedRev"));
      }

      // #2 audit sees transient failure -> degraded warning, NOT cached on slot.
      const degradedAudit = await captureCli(["audit", "--json"], cliOpts);
      assert.equal(degradedAudit.code, 0);
      assert.ok(
        readWarnings(parseJsonObj(degradedAudit.stdout)).some((w) =>
          w.startsWith("[red-text-probe-degraded]"),
        ),
      );
      const stAfterFail = parseJsonObj((await captureCli(["status", "--json"], cliOpts)).stdout);
      const mainAfterFail = isRecord(stAfterFail.main) ? stAfterFail.main : {};
      assert.equal(mainAfterFail.redTextGate, undefined);

      // #3 tree prune & #4/#5 trade recommend fail probe with no cached gate -> emit degraded warning (never fail-open).
      const pruneDegraded = await captureCli(["tree", "prune", "--json"], cliOpts);
      assert.equal(pruneDegraded.code, 0);
      assert.ok(
        readWarnings(parseJsonObj(pruneDegraded.stdout)).includes(RED_TEXT_PROBE_DEGRADED_WARNING),
      );

      const tradeDegraded = await captureCli(
        ["trade", "recommend", "--slot", "Helmet", "--offline", "--json"],
        cliOpts,
      );
      assert.equal(tradeDegraded.code, 0);
      assert.ok(
        readWarnings(parseJsonObj(tradeDegraded.stdout)).includes(RED_TEXT_PROBE_DEGRADED_WARNING),
      );

      // #6 tree prune retries red_text_probe (now succeeding!) -> clears degraded warning and fires [RED-TEXT-GATE].
      const pruneRecovered = await captureCli(["tree", "prune", "--json"], cliOpts);
      assert.equal(pruneRecovered.code, 0);
      const recoveredWarns = readWarnings(parseJsonObj(pruneRecovered.stdout));
      assert.ok(recoveredWarns.some((w) => w.includes("[RED-TEXT-GATE]")));
      assert.ok(!recoveredWarns.includes(RED_TEXT_PROBE_DEGRADED_WARNING));

      const tradeRecovered = await captureCli(
        ["trade", "recommend", "--slot", "Helmet", "--offline", "--json"],
        cliOpts,
      );
      assert.equal(tradeRecovered.code, 0);
      const tradeRecWarns = readWarnings(parseJsonObj(tradeRecovered.stdout));
      assert.ok(tradeRecWarns.some((w) => w.includes("[RED-TEXT-GATE]")));
      assert.ok(!tradeRecWarns.includes(RED_TEXT_PROBE_DEGRADED_WARNING));
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
