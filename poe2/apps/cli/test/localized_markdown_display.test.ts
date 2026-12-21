// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { formatAuditMarkdown } from "../src/cli/commands/builds/audit_format.js";
import { formatLoadMarkdown } from "../src/cli/commands/builds/build_io.js";
import {
  formatCompareMarkdown,
  formatDiffMarkdown,
} from "../src/cli/commands/builds/compare_diff.js";
import { localizeClassName } from "../src/cli/commands/builds/import_cmd.js";
import {
  formatItemsMarkdown,
  formatNodePowerMarkdown,
  formatSummaryMarkdown,
  resolveSkillGroupLabel,
} from "../src/cli/commands/builds/inspect_format.js";
import {
  formatTreeInspectMarkdown,
  formatTreePruneMarkdown,
  formatTreeRankWheelsMarkdown,
} from "../src/cli/commands/builds/tree_format.js";
import { formatParetoMarkdown } from "../src/cli/commands/craft/rune_instill_helpers.js";
import {
  pickLocalizedField,
  pickLocalizedNameList,
  resolveDisplayLang,
} from "../src/cli/display_lang.js";
import { captureCli } from "./support/cli.js";

const SAMPLE_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="95" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1" />',
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="1" ascendClassId="1" nodes="1,2" /></Tree>',
  '  <Items activeItemSet="1">',
  '    <Item id="1">',
  "Rarity: UNIQUE",
  "Mageblood",
  "Heavy Belt",
  "Implicits: 0",
  "+40 to Strength",
  "    </Item>",
  '    <ItemSet id="1"><Slot name="Belt" itemId="1" /></ItemSet>',
  "  </Items>",
  "</PathOfBuilding2>",
].join("\n");

const SAMPLE_SHARE_CODE = xmlToShareCode(SAMPLE_BUILD_XML);

const REF_BUILD_XML = SAMPLE_BUILD_XML.replace(
  'className="Witch" ascendClassName="Infernalist"',
  'className="Sorceress" ascendClassName="Stormweaver"',
);

function mockTreeAndAuditPayload(
  method: string,
  lang: "zh-CN" | "zh-TW" | "en",
): Record<string, unknown> | null {
  const isTw = lang === "zh-TW";
  const isEn = lang === "en";
  switch (method) {
    case "get_tree_state":
      return { allocatedNodes: [1, 2], overrides: {} };
    case "get_tree_topology":
      return {
        game: "poe2",
        treeVersion: "0_5",
        nodes: [
          {
            id: 1,
            name: "Witch Start",
            type: "ClassStart",
            x: 0,
            y: 0,
            isClassStart: true,
            group: 1,
            stats: [],
            neighbors: [2],
          },
          {
            id: 2,
            name: "Spell Damage",
            ...(isEn ? {} : { nameZh: isTw ? "法術傷害" : "法术伤害" }),
            type: "Normal",
            x: 100,
            y: 0,
            group: 2,
            stats: ["10% increased Spell Damage"],
            neighbors: [1, 3],
          },
          {
            id: 3,
            name: "Heart of Thunder",
            ...(isEn ? {} : { nameZh: isTw ? "雷霆之心" : "雷霆之心" }),
            type: "Notable",
            x: 200,
            y: 0,
            isNotable: true,
            group: 10,
            stats: ["30% increased Lightning Damage"],
            neighbors: [2],
          },
        ],
      };
    case "node_power":
      return {
        game: "poe2",
        stat: "CombinedDPS",
        classId: 1,
        className: "Witch",
        ...(isEn ? {} : { classNameZh: "女巫" }),
        report: [
          {
            id: 3,
            name: "Heart of Thunder",
            ...(isEn ? {} : { nameZh: isTw ? "雷霆之心" : "雷霆之心" }),
            type: "Notable",
            allocated: false,
            power: 9500,
            powerStr: "+7.6%",
            pathPower: 9500,
            pathPowerStr: "+7.6%",
            pathDist: 1,
          },
          {
            id: 2,
            name: "Spell Damage",
            ...(isEn ? {} : { nameZh: isTw ? "法術傷害" : "法术伤害" }),
            type: "Normal",
            allocated: true,
            power: -1200,
            powerStr: "-1.0%",
            pathDist: 1,
          },
        ],
      };
    case "deep_audit_probe":
      return {
        game: "poe2",
        pob2Version: "0.14.0",
        treeVersion: "0_5",
        conversion: { table: {}, deadMods: [] },
        tabulateAttribution: [],
        armour: { armour: 0, physicalLadder: [], hasElementalArmour: false, elementalLadders: {} },
        deflection: { chance: 0, isIllusionRisk: false },
        block: { chance: 0, maxCap: 50, overcap: 0 },
        esChaosCi: { life: 3200, energyShield: 1800, isCI: false },
        pinnacleBuildup: {},
        crossbow: null,
        resists: {
          Fire: { final: 75, total: 95, cap: 75, overcapBuffer: 20, capped: true },
          Cold: { final: 75, total: 95, cap: 75, overcapBuffer: 20, capped: true },
          Lightning: { final: 75, total: 95, cap: 75, overcapBuffer: 20, capped: true },
          Chaos: { final: 40, total: 40, cap: 75, overcapBuffer: -35, capped: false },
        },
        spirit: { total: 180, unreserved: 90, demanded: 90, overloaded: false, reservations: [] },
        charmBloat: { conditionUsingCharm: false, hasForUtopia: false, charms: [] },
        bondedRunes: { ascendClassName: "Infernalist", isShaman: false, affectedItemCount: 0 },
        weaponSetSwapAudit: { checked: true, ws2Populated: false },
      };
    case "eval_honest_dehydration":
      return { scenarios: {}, dpsInflationRatio: 1, ehpInflationRatio: 1 };
    case "red_text_probe":
      return {
        game: "poe2",
        activeWeaponSet: 1,
        ascendClassName: "Infernalist",
        items: [
          {
            slot: "Belt",
            itemId: 1,
            itemName: "Mageblood, Heavy Belt",
            ...(isEn ? {} : { itemNameZh: isTw ? "魔血, 重革腰帶" : "魔血, 重革腰带" }),
            rarity: "UNIQUE",
            isJewel: false,
            isFlaskOrCharm: false,
            inWeaponSetActive: true,
            line: "Magic Utility Flasks cannot be Used",
            extraFragment: "Magic Utility Flasks cannot be Used",
            parseFailure: "extra",
          },
        ],
        passives: [
          {
            nodeId: 9001,
            dn: "Altered Flesh",
            ...(isEn ? {} : { dnZh: isTw ? "異變血肉" : "异变血肉" }),
            nodeType: "Notable",
            ascendancyName: "Infernalist",
            ...(isEn ? {} : { ascendancyNameZh: isTw ? "獄火師" : "驱炎使" }),
            allocMode: 0,
            activeWeaponSet: 1,
            line: "20% of Cold Damage from Hits taken as Fire Damage instead",
          },
        ],
        customMods: [],
        unsimulatedSkills: [],
        foxIdolUnsimulated: [],
      };
    default:
      return null;
  }
}

function mockPayloadForLang(
  method: string,
  lang: "zh-CN" | "zh-TW" | "en",
): Record<string, unknown> {
  const treeOrAudit = mockTreeAndAuditPayload(method, lang);
  if (treeOrAudit !== null) {
    return treeOrAudit;
  }
  const isTw = lang === "zh-TW";
  const isEn = lang === "en";
  switch (method) {
    case "version":
      return {
        pobVersion: "0.23.1",
        caps: { cowSnapshot: true, treeTopology: true, localeSwitch: true },
      };
    case "import_code":
    case "load_code":
      return { ok: true };
    case "export_code":
      return { code: SAMPLE_SHARE_CODE };
    case "save_xml":
      return { xml: SAMPLE_BUILD_XML };
    case "get_build_info":
      return {
        className: "Witch",
        ascendClassName: "Infernalist",
        ...(isEn ? {} : { classNameZh: "女巫", ascendClassNameZh: isTw ? "獄火師" : "驱炎使" }),
        level: 95,
        treeVersion: "0_5",
        mainSocketGroup: 1,
        points: { used: 96, usedMax: 122, ascUsed: 8, ascMax: 8 },
      };
    case "get_build_header":
    case "get_sidebar":
    case "get_notes":
    case "get_engine_diagnostics":
    case "list_config":
    case "get_weapon_set_state":
      return {};
    case "get_stats":
      return {
        stats: {
          CombinedDPS: 125000,
          TotalEHP: 42000,
          Life: 3200,
          EnergyShield: 1800,
          Spirit: 180,
          SpiritReserved: 90,
          SpiritUnreserved: 90,
          FireResist: 75,
          ColdResist: 75,
          LightningResist: 75,
          ChaosResist: 40,
        },
      };
    case "list_items":
      return {
        activeItemSetId: 1,
        slots: [{ name: "Belt", label: "Belt", selItemId: 1, shown: true }],
        items: [
          {
            id: 1,
            name: "Mageblood, Heavy Belt",
            baseName: "Heavy Belt",
            rarity: "UNIQUE",
            ...(isEn
              ? {}
              : {
                  nameZh: isTw ? "魔血, 重革腰帶" : "魔血, 重革腰带",
                  baseNameZh: isTw ? "重革腰帶" : "重革腰带",
                }),
          },
        ],
      };
    case "list_skills":
      return {
        mainSocketGroup: 1,
        groups: [
          {
            index: 1,
            label: "",
            displayLabel: "Spark",
            ...(isEn ? {} : { displayLabelZh: isTw ? "電球" : "电球" }),
            enabled: true,
            gems: [
              {
                name: "Spark",
                nameSpec: "Spark",
                ...(isEn ? {} : { nameZh: isTw ? "電球" : "电球" }),
                level: 20,
                quality: 20,
                enabled: true,
              },
              {
                name: "Arcane Tempo",
                nameSpec: "Arcane Tempo",
                ...(isEn ? {} : { nameZh: isTw ? "奧術節奏" : "奥术节奏" }),
                level: 20,
                quality: 0,
                enabled: true,
              },
            ],
          },
        ],
      };
    case "get_spirit_breakdown":
      return {
        game: "poe2",
        spiritTotal: 180,
        spiritReserved: 90,
        spiritUnreserved: 90,
        ws2Populated: false,
        ws2TreeConfigured: false,
        entries: [
          {
            groupIndex: 2,
            label: "Archmage",
            ...(isEn ? {} : { labelZh: isTw ? "大法師" : "大法师" }),
            name: "Archmage",
            ...(isEn ? {} : { nameZh: isTw ? "大法師" : "大法师" }),
            reservedFlat: 90,
            totalGroupReservedFlat: 90,
            supports: [],
          },
        ],
        breakdownReservations: [],
      };
    case "rank_uniques_slot":
      return {
        game: "poe2",
        slot: "Helmet",
        stat: "CombinedDPS",
        baseStat: 125000,
        baseDps: 125000,
        baseEhp: 42000,
        scannedCount: 1,
        results: [
          {
            name: "Crown of Eyes",
            baseName: "Hubris Circlet",
            ...(isEn
              ? {}
              : {
                  nameZh: "邪眼之冠",
                  baseNameZh: isTw ? "靈主之環" : "灵主之环",
                }),
            deltaStatPct: 12.4,
          },
        ],
        elapsedMs: 5,
      };
    default:
      return { ok: true };
  }
}

async function startLocalizedMockDaemon(runtimeDir: string, lang: "zh-CN" | "zh-TW" | "en") {
  const spawner: BridgeChildSpawner = () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const emitter = new EventEmitter();
    const decoder = new StringDecoder("utf8");
    let buf = "";

    let killed = false;
    let exitCode: number | null = null;
    const proc: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 9421,
      get killed() {
        return killed;
      },
      get exitCode() {
        return exitCode;
      },
      kill() {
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

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({
          event: "hello",
          data: {
            pobVersion: "0.23.1",
            bridge: "2.0.0",
            caps: { cowSnapshot: true, treeTopology: true },
          },
        })}\n`,
      );
    });

    stdin.on("data", (chunk: Buffer) => {
      buf += decoder.write(chunk);
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.length > 0) {
          const parsed: unknown = JSON.parse(line);
          if (isRecord(parsed) && typeof parsed.method === "string") {
            const res = mockPayloadForLang(parsed.method, lang);
            stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result: res })}\n`);
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    return proc;
  };

  const clientFactory: BridgeClientFactory = (slotName) =>
    new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      spawnChild: spawner,
      launchSpecOverride: {
        exe: "mock",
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

  return startDaemonServer({
    runtimeDir,
    engineDir: runtimeDir,
    bridgeClientFactory: clientFactory,
    disableGlobalIdle: true,
    offline: true,
    announceStderr: () => {},
  });
}

describe("localized Markdown display helper and formatters (zh-CN / zh-TW / en)", () => {
  it("picks *Zh in zh-CN/zh-TW, falls back cleanly on blank/missing *Zh, and preserves English in en", () => {
    const rec = { name: "Spark", nameZh: "电球", baseName: "Wand", baseNameZh: "   " };
    assert.equal(pickLocalizedField(rec, ["nameZh"], ["name"], "zh-CN"), "电球");
    assert.equal(pickLocalizedField(rec, ["nameZh"], ["name"], "zh-TW"), "电球");
    assert.equal(pickLocalizedField(rec, ["nameZh"], ["name"], "en"), "Spark");
    assert.equal(pickLocalizedField(rec, ["baseNameZh"], ["baseName"], "zh-CN"), "Wand");
    assert.equal(pickLocalizedField({}, ["nameZh"], ["name"], "zh-CN", "Fallback"), "Fallback");

    assert.deepEqual(
      pickLocalizedNameList(["Heart of Thunder", "Lightning Quick"], ["雷霆之心", "   "], "zh-CN"),
      ["雷霆之心", "Lightning Quick"],
    );
    assert.deepEqual(
      pickLocalizedNameList(
        ["Heart of Thunder", "Lightning Quick"],
        ["雷霆之心", "閃電迅捷"],
        "en",
      ),
      ["Heart of Thunder", "Lightning Quick"],
    );

    // Default lang on pure helpers/formatters is strictly "en" (immune to POB2_LANG env).
    assert.equal(pickLocalizedField(rec, ["nameZh"], ["name"]), "Spark");
    assert.deepEqual(pickLocalizedNameList(["Heart of Thunder"], ["雷霆之心"]), [
      "Heart of Thunder",
    ]);

    // import_cmd localizeClassName prefers engine/payload *Zh over static table, falling back on blank.
    assert.equal(localizeClassName("Infernalist", "zh-CN", "引擎译名"), "引擎译名");
    assert.equal(localizeClassName("Infernalist", "zh-CN", "   "), "驱炎使");
    assert.equal(localizeClassName("Infernalist", "zh-TW"), "獄火師");
    assert.equal(localizeClassName("Infernalist", "en", "引擎译名"), "Infernalist");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-lang-cfg-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "config.json"), JSON.stringify({ lang: "zh-TW" }), "utf8");
      assert.equal(resolveDisplayLang({ runtimeDir: tmpDir, env: {} }), "zh-TW");
      assert.equal(resolveDisplayLang({ runtimeDir: tmpDir, env: { POB2_LANG: "en" } }), "en");
      assert.equal(
        resolveDisplayLang({ runtimeDir: tmpDir, env: { POB2_LANG: "zh-CN" } }),
        "zh-CN",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("localizes summary, audit red-text, node-power, items, skills, tree, rank-wheels, prune, compare/diff, load, and pareto", () => {
    const summaryPayload = {
      build: {
        className: "Witch",
        classNameZh: "女巫",
        ascendClassName: "Infernalist",
        ascendClassNameZh: "驱炎使",
        level: 95,
      },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 100000,
      totalEhp: 30000,
      life: 2800,
      spirit: 150,
      defence: { FireResist: 75, ColdResist: 75, LightningResist: 75, ChaosResist: 20 },
    };
    assert.ok(formatSummaryMarkdown(summaryPayload, undefined, "zh-CN").includes("女巫 (驱炎使)"));
    assert.ok(
      formatSummaryMarkdown(summaryPayload, undefined, "en").includes("Witch (Infernalist)"),
    );
    assert.ok(
      formatSummaryMarkdown(
        {
          ...summaryPayload,
          build: { ...summaryPayload.build, classNameZh: "  ", ascendClassNameZh: "" },
        },
        undefined,
        "zh-CN",
      ).includes("女巫 (驱炎使)"),
    );
    assert.ok(
      formatSummaryMarkdown(
        {
          ...summaryPayload,
          build: {
            ...summaryPayload.build,
            className: "FutureClass",
            classNameZh: "  ",
            ascendClassName: "FutureAsc",
            ascendClassNameZh: "",
          },
        },
        undefined,
        "zh-CN",
      ).includes("FutureClass (FutureAsc)"),
    );

    const auditPayload = {
      findings: [],
      unsupportedMods: {
        lowRelevanceCount: 0,
        filteredLowNoiseCount: 0,
        coreSuspects: [
          {
            slot: "Belt",
            sourceName: "Mageblood, Heavy Belt",
            sourceNameZh: "魔血, 重革腰带",
            line: "Magic Utility Flasks cannot be Used",
            impactSummary: "影响机制联动",
          },
        ],
        impactful: [
          {
            sourceName: "Infernalist: Altered Flesh",
            sourceNameZh: "   ",
            line: "Unparsed mod",
            impactSummary: "影响生存",
          },
        ],
      },
    };
    const auditZh = formatAuditMarkdown(auditPayload, { includeBanner: false, lang: "zh-CN" });
    const auditEn = formatAuditMarkdown(auditPayload, { includeBanner: false, lang: "en" });
    assert.ok(auditZh.includes("Belt / 魔血, 重革腰带"));
    assert.ok(auditZh.includes("Infernalist: Altered Flesh"));
    assert.ok(auditEn.includes("Belt / Mageblood, Heavy Belt"));
    assert.equal(auditEn.includes("魔血"), false);

    const npPayload = {
      stat: "CombinedDPS",
      className: "Witch",
      classNameZh: "女巫",
      topNodes: [
        {
          id: 3,
          name: "Heart of Thunder",
          nameZh: "雷霆之心",
          powerStr: "+7.6%",
          pathDist: 2,
          pathPowerStr: "+3.8%",
        },
      ],
    };
    assert.ok(formatNodePowerMarkdown(npPayload, "zh-CN").includes("女巫"));
    assert.ok(formatNodePowerMarkdown(npPayload, "zh-CN").includes("雷霆之心 (#3)"));
    assert.ok(formatNodePowerMarkdown(npPayload, "en").includes("Witch"));
    assert.ok(formatNodePowerMarkdown(npPayload, "en").includes("Heart of Thunder (#3)"));

    const itemsPayload = {
      slots: [
        { name: "Belt", selItemId: 1, shown: true },
        { name: "Helmet", selItemId: 2, shown: true },
      ],
      items: [
        { id: 1, name: "Mageblood, Heavy Belt", nameZh: "魔血, 重革腰带", baseName: "Heavy Belt" },
        {
          id: 2,
          name: "Hubris Circlet",
          nameZh: " ",
          baseName: "Hubris Circlet",
          baseNameZh: "灵主之环",
        },
      ],
    };
    const itemsZh = formatItemsMarkdown(itemsPayload, undefined, "zh-CN");
    const itemsEn = formatItemsMarkdown(itemsPayload, undefined, "en");
    assert.ok(itemsZh.includes("[Belt] #1 魔血, 重革腰带"));
    assert.ok(itemsZh.includes("[Helmet] #2 灵主之环"));
    assert.ok(itemsEn.includes("[Belt] #1 Mageblood, Heavy Belt"));
    assert.ok(itemsEn.includes("[Helmet] #2 Hubris Circlet"));

    const skillGroup = {
      label: "",
      displayLabel: "Spark",
      displayLabelZh: "电球",
      gems: [
        { name: "Spark", nameSpec: "Spark", nameZh: "电球", level: 20, quality: 20, enabled: true },
        { name: "Arcane Tempo", nameSpec: "Arcane Tempo", nameZh: "奥术节奏", enabled: true },
      ],
    };
    assert.deepEqual(resolveSkillGroupLabel(skillGroup, "zh-CN"), {
      title: "电球",
      gemSummary: "电球 (L20/Q20), 奥术节奏",
    });
    assert.deepEqual(resolveSkillGroupLabel(skillGroup, "en"), {
      title: "Spark",
      gemSummary: "Spark (L20/Q20), Arcane Tempo",
    });
    // Missing displayLabelZh falls back to matching gem's nameZh in zh-CN.
    assert.equal(
      resolveSkillGroupLabel({ ...skillGroup, displayLabelZh: "" }, "zh-CN").title,
      "电球",
    );
  });

  it("localizes tree, rank-wheels, prune, compare/diff, load, and pareto across zh-CN/zh-TW/en", () => {
    const treePayload = {
      className: "Witch",
      classNameZh: "女巫",
      ascendClassName: "Infernalist",
      ascendClassNameZh: "獄火師",
      allocatedCount: 96,
    };
    assert.ok(formatTreeInspectMarkdown(treePayload, "zh-TW").includes("女巫 / 獄火師"));
    assert.ok(formatTreeInspectMarkdown(treePayload, "en").includes("Witch / Infernalist"));

    const wheelsPayload = {
      metric: "CombinedDPS",
      wheels: [
        {
          wheelId: "group_10",
          notableNames: ["Heart of Thunder", "Lightning Quick"],
          notableNamesZh: ["雷霆之心", ""],
          pointsNeeded: 3,
          totalMetricGain: 900,
          gainPerPoint: 300,
        },
      ],
    };
    assert.ok(
      formatTreeRankWheelsMarkdown(wheelsPayload, "CombinedDPS", "zh-CN").includes(
        "雷霆之心 + Lightning Quick (group_10)",
      ),
    );
    assert.ok(
      formatTreeRankWheelsMarkdown(wheelsPayload, "CombinedDPS", "en").includes(
        "Heart of Thunder + Lightning Quick (group_10)",
      ),
    );

    const prunePayload = {
      metric: "CombinedDPS",
      candidates: [
        {
          nodeId: 2,
          name: "Spell Damage",
          nameZh: "法术伤害",
          pointsFreed: 1,
          metricLoss: 120,
          lossPerPoint: 120,
          goldRespecCost: 1000,
        },
      ],
    };
    assert.ok(
      formatTreePruneMarkdown(prunePayload, "CombinedDPS", "zh-CN").includes("#2 法术伤害"),
    );
    assert.ok(
      formatTreePruneMarkdown(prunePayload, "CombinedDPS", "en").includes("#2 Spell Damage"),
    );

    const comparePayload = {
      reference: "ref",
      main: {
        className: "Witch",
        classNameZh: "女巫",
        level: 95,
        primaryDps: 100000,
        totalEhp: 30000,
      },
      ref: {
        className: "Sorceress",
        classNameZh: "女術者",
        level: 96,
        primaryDps: 140000,
        totalEhp: 35000,
      },
      gap: { deltaDpsPct: 40, deltaEhpPct: 16.7 },
      topBottleneck: "items",
      dimensions: [
        {
          rank: 1,
          dimension: "items",
          label: "Items",
          labelZh: "装备",
          deltaDpsPct: 30,
          deltaEhpPct: 10,
          impactScore: 35,
        },
      ],
    };
    const cmpTw = formatCompareMarkdown(comparePayload, "zh-TW");
    const cmpEn = formatCompareMarkdown(comparePayload, "en");
    assert.ok(cmpTw.includes("Main: 女巫 Lv95"));
    assert.ok(cmpTw.includes("Ref:  女術者 Lv96"));
    assert.ok(cmpTw.includes("| 1 | 装备 |"));
    assert.ok(cmpTw.includes("Top bottleneck: `装备`"));
    assert.ok(cmpEn.includes("Main: Witch Lv95"));
    assert.ok(cmpEn.includes("Ref:  Sorceress Lv96"));
    assert.ok(cmpEn.includes("| 1 | Items |"));
    assert.ok(cmpEn.includes("Top bottleneck: `items`"));

    const diffMdEn = formatDiffMarkdown(
      {
        targetSource: "ref.xml",
        before: { primaryDps: 100 },
        after: { primaryDps: 120 },
        treeDiff: {},
      },
      "en",
    );
    assert.ok(diffMdEn.includes("target=`ref.xml`"));

    const loadPayload = {
      sourceKind: "pob_code",
      buildInfo: {
        className: "Witch",
        classNameZh: "女巫",
        ascendClassName: "Infernalist",
        ascendClassNameZh: "驱炎使",
        level: 95,
      },
      engineWarnings: [
        {
          code: "missing_tree_version_fallback",
          severity: "warning",
          message:
            "TreeData/0_3/tree.lua is missing in this slim PoB2 engine; fell back to tree version '0_5'. Run `pob2 update` to install all passive tree versions.",
        },
        {
          code: "missing_tree_version_fallback",
          severity: "warning",
          message:
            "TreeData/0_3/tree.lua is missing in this slim PoB2 engine; fell back to tree version '0_5'. Run `pob2 update` to install all passive tree versions.",
        },
      ],
    };
    const loadMdZh = formatLoadMarkdown(loadPayload, "main", "zh-CN");
    const loadMdEn = formatLoadMarkdown(loadPayload, "main", "en");
    assert.ok(loadMdZh.includes("女巫 / 驱炎使 Lv95"));
    assert.ok(loadMdEn.includes("Witch / Infernalist Lv95"));
    assert.ok(loadMdEn.includes("[engine] TreeData/0_3/tree.lua is missing"));
    assert.ok(loadMdEn.includes("pob2 update"));
    assert.equal(loadMdEn.split("[engine]").length - 1, 1);

    const paretoPayload = {
      kind: "instill",
      evalMode: "live_cow",
      metric: "CombinedDPS",
      evaluatedCount: 1,
      bisAnchor: {
        name: "Pure Power",
        zhCn: "纯粹力量",
        gain: 100,
        gainPct: 5,
        costEx: 10,
        pctOfBis: 100,
      },
      paretoFrontier: [
        {
          name: "Pure Power",
          nameZh: "純粹力量",
          zhCn: "纯粹力量",
          gain: 100,
          gainPct: 5,
          costEx: 10,
          pctOfBis: 100,
        },
      ],
    };
    assert.ok(formatParetoMarkdown(paretoPayload, "zh-CN").includes("[BiS Anchor] 纯粹力量"));
    assert.ok(formatParetoMarkdown(paretoPayload, "zh-TW").includes("- 純粹力量:"));
    assert.ok(formatParetoMarkdown(paretoPayload, "en").includes("- Pure Power:"));
    assert.ok(formatParetoMarkdown(paretoPayload).includes("- Pure Power:"));
  });

  it("renders Chinese default Markdown in zh-CN/zh-TW, English in en, and keeps --json backward-compatible end-to-end", async () => {
    for (const lang of ["zh-CN", "zh-TW", "en"] as const) {
      const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), `pob2-md-${lang}-`));
      const server = await startLocalizedMockDaemon(runtimeDir, lang);
      try {
        const env = {
          POB2_RUNTIME_DIR: runtimeDir,
          POB2_LANG: lang,
          POB2_NO_CHANGELOG_NOTICE: "1",
        };
        const loadRes = await captureCli(["load", SAMPLE_SHARE_CODE], { runtimeDir, env });
        assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

        const summaryRes = await captureCli(["summary"], { runtimeDir, env });
        assert.equal(summaryRes.code, 0, summaryRes.stdout + summaryRes.stderr);

        const diagRes = await captureCli(["diagnose", "--node-power"], { runtimeDir, env });
        assert.equal(diagRes.code, 0, diagRes.stdout + diagRes.stderr);

        const itemsRes = await captureCli(["items"], { runtimeDir, env });
        assert.equal(itemsRes.code, 0, itemsRes.stdout + itemsRes.stderr);

        const skillsRes = await captureCli(["skills"], { runtimeDir, env });
        assert.equal(skillsRes.code, 0, skillsRes.stdout + skillsRes.stderr);

        const treeRes = await captureCli(["tree"], { runtimeDir, env });
        assert.equal(treeRes.code, 0, treeRes.stdout + treeRes.stderr);

        const wheelsRes = await captureCli(["tree", "rank-wheels", "--autonomous"], {
          runtimeDir,
          env,
        });
        assert.equal(wheelsRes.code, 0, wheelsRes.stdout + wheelsRes.stderr);

        const pruneRes = await captureCli(["tree", "prune", "--autonomous"], { runtimeDir, env });
        assert.equal(pruneRes.code, 0, pruneRes.stdout + pruneRes.stderr);

        const spiritRes = await captureCli(["spirit"], { runtimeDir, env });
        assert.equal(spiritRes.code, 0, spiritRes.stdout + spiritRes.stderr);

        const uniqueRes = await captureCli(["item", "db", "--slot", "Helmet"], { runtimeDir, env });
        assert.equal(uniqueRes.code, 0, uniqueRes.stdout + uniqueRes.stderr);

        const compareRes = await captureCli(["compare", xmlToShareCode(REF_BUILD_XML)], {
          runtimeDir,
          env,
        });
        assert.equal(compareRes.code, 0, compareRes.stdout + compareRes.stderr);

        const summaryJsonRes = await captureCli(["summary", "--json"], { runtimeDir, env });
        assert.equal(summaryJsonRes.code, 0);
        const summaryJson: unknown = JSON.parse(summaryJsonRes.stdout);
        assert.ok(isRecord(summaryJson) && isRecord(summaryJson.build));
        assert.equal(summaryJson.build.className, "Witch");
        assert.equal(summaryJson.build.ascendClassName, "Infernalist");

        if (lang === "en") {
          assert.ok(loadRes.stdout.includes("Witch / Infernalist"));
          assert.ok(summaryRes.stdout.includes("Witch (Infernalist)"));
          assert.ok(diagRes.stdout.includes("Heart of Thunder (#3)"));
          assert.ok(diagRes.stdout.includes("Belt / Mageblood, Heavy Belt"));
          assert.ok(diagRes.stdout.includes("Infernalist: Altered Flesh"));
          assert.ok(itemsRes.stdout.includes("[Belt] #1 Mageblood, Heavy Belt"));
          assert.ok(skillsRes.stdout.includes("Spark (L20/Q20), Arcane Tempo"));
          assert.ok(treeRes.stdout.includes("Witch / Infernalist"));
          assert.ok(wheelsRes.stdout.includes("Heart of Thunder (group_10)"));
          assert.ok(pruneRes.stdout.includes("#2 Spell Damage"));
          assert.ok(spiritRes.stdout.includes("#2 Archmage (90 Spirit)"));
          assert.ok(uniqueRes.stdout.includes("Crown of Eyes (Hubris Circlet)"));
          assert.ok(compareRes.stdout.includes("| 1 | Items |"));
        } else if (lang === "zh-CN") {
          assert.ok(loadRes.stdout.includes("女巫 / 驱炎使"));
          assert.ok(summaryRes.stdout.includes("女巫 (驱炎使)"));
          assert.ok(diagRes.stdout.includes("雷霆之心 (#3)"));
          assert.ok(diagRes.stdout.includes("Belt / 魔血, 重革腰带"));
          assert.ok(diagRes.stdout.includes("驱炎使: 异变血肉"));
          assert.ok(itemsRes.stdout.includes("[Belt] #1 魔血, 重革腰带"));
          assert.ok(skillsRes.stdout.includes("电球 (L20/Q20), 奥术节奏"));
          assert.ok(treeRes.stdout.includes("女巫 / 驱炎使"));
          assert.ok(wheelsRes.stdout.includes("雷霆之心 (group_10)"));
          assert.ok(pruneRes.stdout.includes("#2 法术伤害"));
          assert.ok(spiritRes.stdout.includes("#2 大法师 (90 Spirit)"));
          assert.ok(uniqueRes.stdout.includes("邪眼之冠 (灵主之环)"));
          assert.ok(compareRes.stdout.includes("| 1 | 装备 |"));
        } else {
          assert.ok(loadRes.stdout.includes("女巫 / 獄火師"));
          assert.ok(summaryRes.stdout.includes("女巫 (獄火師)"));
          assert.ok(diagRes.stdout.includes("雷霆之心 (#3)"));
          assert.ok(diagRes.stdout.includes("Belt / 魔血, 重革腰帶"));
          assert.ok(diagRes.stdout.includes("獄火師: 異變血肉"));
          assert.ok(itemsRes.stdout.includes("[Belt] #1 魔血, 重革腰帶"));
          assert.ok(skillsRes.stdout.includes("電球 (L20/Q20), 奧術節奏"));
          assert.ok(treeRes.stdout.includes("女巫 / 獄火師"));
          assert.ok(wheelsRes.stdout.includes("雷霆之心 (group_10)"));
          assert.ok(pruneRes.stdout.includes("#2 法術傷害"));
          assert.ok(spiritRes.stdout.includes("#2 大法師 (90 Spirit)"));
          assert.ok(uniqueRes.stdout.includes("邪眼之冠 (靈主之環)"));
          assert.ok(compareRes.stdout.includes("| 1 | 装备 |"));
        }
      } finally {
        await server.stop();
        fs.rmSync(runtimeDir, { recursive: true, force: true });
      }
    }
  });

  it("includes the single-line official CN terminology guardrail in poe2/skill/SKILL.md within budget", () => {
    const skillPath = path.resolve(
      import.meta.dirname,
      "..",
      "..",
      "..",
      "..",
      "skill",
      "SKILL.md",
    );
    const raw = fs.readFileSync(skillPath, "utf8");
    const lf = raw.replace(/\r\n/g, "\n");
    const crlf = lf.replace(/\n/g, "\r\n");
    const lines = lf.replace(/\n$/, "").split("\n");
    assert.ok(Buffer.byteLength(lf, "utf8") <= 6_250);
    assert.ok(Buffer.byteLength(crlf, "utf8") <= 6_500);
    assert.ok(lines.length <= 160);
    for (const line of lines) {
      assert.ok(Array.from(line).length <= 220);
    }
    assert.ok(raw.includes("官译零篡改"));
    assert.ok(raw.includes("pob2 data translate"));
    assert.ok(raw.includes("严禁意译或混用台服词"));
    assert.equal(raw.includes("直接通顺意译"), false);
    assert.equal(raw.includes("禁为译名跑命令"), false);
  });
});
