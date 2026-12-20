// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  auditCampaignQuestRewards,
  createTransportWorkerAdapter,
  diagnoseBuild,
  evaluateInstillsLive,
  evaluateManaSustainabilityCurve,
  evaluateRunesLive,
  inspectBuildConfig,
  JEWEL_RADIUS_SIZES,
  triageRedTextWithCookbook,
} from "@pob4agents/analyzer";
import { type BridgeTransport, ok } from "@pob4agents/core";
import { loadQuestKeysFromLua } from "@pob4agents/lua-bridge";
import { parseRuneInstillCatalog } from "@pob4agents/solvers";
import { parseXmlAttributes } from "../src/xml_utils.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

const SAMPLE_CONFIG_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="94" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="12" />',
  '  <Config activeConfigSet="1">',
  '    <ConfigSet id="1" title="Default">',
  '      <Input name="multiplierRage" number="66"/>',
  '      <Input name="conditionReloadedRecently" boolean="true"/>',
  '      <Input name="questAct 4Eye of HinekoraSilent Hall" boolean="false"/>',
  '      <Input name="enemyIsBoss" string="Pinnacle"/>',
  "    </ConfigSet>",
  '    <ConfigSet id="2" title="Inactive">',
  '      <Input name="inactiveOnlyFlag" boolean="true"/>',
  "    </ConfigSet>",
  "  </Config>",
  "</PathOfBuilding2>",
].join("\n");

const SAMPLE_QUEST_REWARDS_LUA = `return {
  { Description = "Act 1", Area = "Clearfell", Info = "Beira", Type = "check", useConfig = true, defaultState = true, Stat = "+10% to Cold Resistance" },
  { Description = "Act 1", Area = "Freythorn", Info = "The King in the Mists", Type = "check", useConfig = true, defaultState = true, Stat = "+30 to Spirit" },
  { Description = "Act 4", Area = "Eye of Hinekora", Info = "Silent Hall", Type = "check", useConfig = true, defaultState = true, Stat = "+5% to Maximum Mana" },
  { Description = "Interlude 2", Area = "Qimah", Info = "Seven Pillars", Type = "list", useConfig = true, Options = { "None", "Elemental" }, Stat = "+5% to all Elemental Resistances" },
}`;

function makeBoundCatalog() {
  const parsed = parseRuneInstillCatalog({
    runes: [
      {
        name: "Kolr's Hunt",
        kind: "rune",
        is_socket_bound: true,
        slots: { gloves: { stats: ["6% increased Attack Speed"], is_socket_bound: true } },
      },
      {
        name: "Serle's Triumph",
        kind: "rune",
        is_socket_bound: true,
        slots: { gloves: { stats: ["+15 to Dexterity"], is_socket_bound: true } },
      },
      {
        name: "Idol of Sirrius",
        kind: "idol",
        is_socket_bound: false,
        slots: { gloves: { stats: ["+10% increased Attack Speed"] } },
      },
    ],
    emotions: [],
    instills: [],
    spirit_supports: [],
  });
  assert.equal(parsed.ok, true);
  return parsed.value;
}

function makeOverrideTransport(
  overrides: Readonly<Record<string, Record<string, unknown>>>,
  base?: BridgeTransport,
): BridgeTransport {
  const fallback = base ?? createStatefulMockBridge().transport;
  return {
    async start() {
      return fallback.start();
    },
    async request(req) {
      const hit = Object.hasOwn(overrides, req.method) ? overrides[req.method] : undefined;
      if (hit !== undefined) {
        return ok({ id: req.id, ok: true, result: hit, durationMs: 1 });
      }
      return fallback.request(req);
    },
    async health() {
      return fallback.health();
    },
    async close() {
      await fallback.close();
    },
  };
}

describe("Config XML inputs, quest rewards alignment, mainSocketGroup mana, bound runes & red-text", () => {
  it("extracts active ConfigSet XML inputs into inspectBuildConfig.inputs without leaking inactive sets", async () => {
    const transport = makeOverrideTransport({
      save_xml: { xml: SAMPLE_CONFIG_XML },
      list_config: {
        sections: [
          {
            title: "Quest Rewards",
            items: [
              { var: "questAct 1ClearfellBeira", label: "Beira", value: true, type: "check" },
              {
                var: "questAct 4Eye of HinekoraSilent Hall",
                label: "Silent Hall",
                value: false,
                type: "check",
              },
            ],
          },
        ],
      },
    });
    const cfg = await inspectBuildConfig(transport);

    assert.equal(cfg.inputs.multiplierRage, 66);
    assert.equal(cfg.inputs.conditionReloadedRecently, true);
    assert.equal(cfg.inputs["questAct 4Eye of HinekoraSilent Hall"], false);
    assert.equal(cfg.inputs.enemyIsBoss, "Pinnacle");
    assert.equal(Object.hasOwn(cfg.inputs, "inactiveOnlyFlag"), false);
    assert.equal(cfg.vars["questAct 1ClearfellBeira"], true);
  });

  it("aligns loadQuestKeysFromLua and auditCampaignQuestRewards with PoB2 sections values", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-quest-lua-"));
    try {
      const dataDir = path.join(tmpDir, "Data");
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "Launch.lua"), "", "utf8");
      fs.writeFileSync(path.join(tmpDir, "GameVersions.lua"), "", "utf8");
      fs.writeFileSync(path.join(dataDir, "QuestRewards.lua"), SAMPLE_QUEST_REWARDS_LUA, "utf8");
      const parsed = loadQuestKeysFromLua(tmpDir);
      assert.ok(parsed !== null);
      assert.ok(parsed.booleanKeys.includes("questAct 1ClearfellBeira"));
      assert.ok(parsed.booleanKeys.includes("questAct 1FreythornThe King in the Mists"));
      assert.ok(parsed.booleanKeys.includes("questAct 4Eye of HinekoraSilent Hall"));
      assert.ok(parsed.optionKeys.includes("questInterlude 2QimahSeven Pillars"));

      const audit = auditCampaignQuestRewards(
        {
          sections: [
            {
              title: "Quest Rewards",
              items: [
                { var: "questAct 1ClearfellBeira", value: true },
                { var: "questAct 1FreythornThe King in the Mists", value: true },
                { var: "questAct 4Eye of HinekoraSilent Hall", value: false },
                { var: "questInterlude 2QimahSeven Pillars", value: "Elemental" },
              ],
            },
          ],
        },
        {
          questKeysOverride: parsed,
          questMetadata: [
            {
              key: "questAct 1ClearfellBeira",
              act: "Act 1",
              area: "Clearfell",
              info: "Beira",
              stat: "+10% to Cold Resistance",
            },
            {
              key: "questAct 1FreythornThe King in the Mists",
              act: "Act 1",
              area: "Freythorn",
              info: "The King in the Mists",
              stat: "+30 to Spirit",
            },
            {
              key: "questAct 4Eye of HinekoraSilent Hall",
              act: "Act 4",
              area: "Eye of Hinekora",
              info: "Silent Hall",
              stat: "+5% to Maximum Mana",
            },
            {
              key: "questInterlude 2QimahSeven Pillars",
              act: "Interlude 2",
              area: "Qimah",
              info: "Seven Pillars",
              hasOptions: true,
              stat: "+5% to all Elemental Resistances",
            },
          ],
        },
      );

      assert.equal(audit.missedRewards.length, 1);
      assert.equal(audit.missedRewards[0]?.key, "questAct 4Eye of HinekoraSilent Hall");
      assert.equal(audit.missingSpiritTotal, 0);

      // Array-format customMods from bridge.lua list_config with aggregated WeGame stats (+100 Spirit, +15% Cold Res)
      const aggregatedAudit = auditCampaignQuestRewards(
        {
          sections: [
            {
              title: "Quest Rewards",
              items: [
                { var: "questAct 1ClearfellBeira", value: false },
                { var: "questAct 1FreythornKing In The Mists", value: false },
                { var: "questAct 3Azak BogIgnagduk", value: false },
                { var: "questInterlude 3Kriar VillageLythara", value: false },
                { var: "questAct 4Eye of HinekoraSilent Hall", value: false },
                { var: "questAct 4Halls Of The DeadTasalio's Test", value: "" },
              ],
            },
          ],
          customMods: [
            {
              title: "Default",
              enabled: true,
              text: "+100 to Spirit\n+15% to Cold Resistance",
            },
            {
              title: "Disabled",
              enabled: false,
              text: "5% increased Maximum Mana",
            },
          ],
        },
        {
          questMetadata: [
            {
              key: "questAct 1ClearfellBeira",
              act: "Act 1",
              area: "Clearfell",
              info: "Beira",
              stat: "+10% to Cold Resistance",
            },
            {
              key: "questAct 1FreythornKing In The Mists",
              act: "Act 1",
              area: "Freythorn",
              info: "King In The Mists",
              stat: "+30 to Spirit",
            },
            {
              key: "questAct 3Azak BogIgnagduk",
              act: "Act 3",
              area: "Azak Bog",
              info: "Ignagduk",
              stat: "+30 to Spirit",
            },
            {
              key: "questInterlude 3Kriar VillageLythara",
              act: "Interlude 3",
              area: "Kriar Village",
              info: "Lythara",
              stat: "+40 to Spirit",
            },
            {
              key: "questAct 4Eye of HinekoraSilent Hall",
              act: "Act 4",
              area: "Eye of Hinekora",
              info: "Silent Hall",
              stat: "5% increased Maximum Mana",
            },
            {
              key: "questAct 4Halls Of The DeadTasalio's Test",
              act: "Act 4",
              area: "Halls Of The Dead",
              info: "Tasalio's Test",
              options: ["+5 to Intelligence", "+5% to Cold Resistance"],
              hasOptions: true,
            },
          ],
        },
      );
      assert.equal(aggregatedAudit.missingSpiritTotal, 0);
      assert.deepEqual(aggregatedAudit.missingResists, {});
      assert.deepEqual(
        aggregatedAudit.missedRewards.map((r) => r.key),
        ["questAct 4Eye of HinekoraSilent Hall"],
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("targets active mainSocketGroup (e.g. #12 Glacial Bolt L19) in evaluateManaSustainabilityCurve", async () => {
    const mock = createStatefulMockBridge();
    const worker = createTransportWorkerAdapter(mock.transport);
    const groups = Array.from({ length: 12 }, (_, idx) => {
      if (idx === 0) {
        return {
          index: 1,
          enabled: true,
          label: "",
          gems: [{ name: "Crossbow Shot", level: 20, enabled: true, isSupport: false }],
        };
      }
      if (idx === 11) {
        return {
          index: 12,
          enabled: true,
          label: "",
          gems: [
            { name: "Verglas", level: 20, enabled: true, isSupport: true },
            { name: "Glacial Bolt", level: 19, enabled: true, isSupport: false },
          ],
        };
      }
      return { index: idx + 1, enabled: false, label: "", gems: [] };
    });

    const res = await evaluateManaSustainabilityCurve(
      worker,
      { Mana: 925, ManaCost: 133, Speed: 1.33, ManaRegenRecovery: 30 },
      groups,
      { mainSocketGroup: 12, liveProbe: false },
    );
    assert.equal(res.skillName, "Glacial Bolt");
    assert.equal(res.baseLevel, 19);
  });

  it("skips all-locked isSocketBound sockets in evaluateRunesLive and returns 0 replaceable sockets", async () => {
    const mock = createStatefulMockBridge();
    const catalog = makeBoundCatalog();
    const glovesRaw = [
      "Rarity: RARE",
      "Empyrean Touch",
      "War Wraps",
      "Sockets: S S",
      "Rune: Kolr's Hunt",
      "Rune: Serle's Triumph",
      "Implicits: 0",
      "+50 to maximum Life",
    ].join("\n");

    const rep = await evaluateRunesLive(mock.transport, {
      slot: "Gloves",
      catalog,
      rawItemText: glovesRaw,
      itemType: "Gloves",
      baseName: "War Wraps",
    });

    assert.equal(rep.evaluatedCount, 0);
    assert.equal(rep.replaceableSocketCount, 0);
    assert.deepEqual(rep.lockedSockets, ["Kolr's Hunt", "Serle's Triumph"]);
    assert.equal(rep.topCandidates.length, 0);
    assert.ok(rep.warnings.some((w) => w.includes("[socket-bound-locked]")));
  });

  it("demotes pure QoL ascendancy red-text lines out of coreSuspects while routing Cookbook gate vs advisory skills", () => {
    const { audit, cookbookNotes } = triageRedTextWithCookbook(
      {
        activeWeaponSet: 1,
        canUseBonded: false,
        passives: [
          {
            nodeId: 101,
            dn: "Storm's Recollection",
            ascendancyName: "Stormweaver",
            nodeType: "Notable",
            line: "Remnants can be collected from 50% further away",
          },
          {
            nodeId: 102,
            dn: "Azmeri Brew",
            ascendancyName: "Amazon",
            nodeType: "Notable",
            line: "Life Flasks also recover Mana",
          },
          {
            nodeId: 103,
            dn: "Tempest Caller",
            ascendancyName: "Stormweaver",
            nodeType: "Notable",
            line: "Trigger Elemental Storm on Critical Hit",
          },
          {
            nodeId: 104,
            dn: "Resonance",
            ascendancyName: "",
            nodeType: "Keystone",
            line: "Gain Endurance Charges instead of Frenzy Charges",
          },
        ],
      },
      {
        skillGroups: [
          {
            index: 12,
            enabled: true,
            gems: [
              { name: "Glacial Bolt", enabled: true, isSupport: false },
              { name: "Verglas", enabled: true, isSupport: true },
            ],
          },
          {
            index: 13,
            enabled: true,
            gems: [{ name: "Verisium Manifestations", enabled: true, isSupport: false }],
          },
        ],
        enginePatch: "0.5.5",
      },
    );

    const coreNames = audit.coreSuspects.map((e) => e.sourceName);
    assert.ok(coreNames.some((n) => n.includes("Tempest Caller")));
    assert.ok(coreNames.some((n) => n.includes("Resonance")));
    assert.ok(
      audit.coreSuspects.some(
        (e) =>
          e.kind === "cookbook_gate" && e.cookbookSlug === "glacial-bolt-crystal-overlap-500ms",
      ),
    );
    assert.equal(
      coreNames.some((n) => n.includes("Storm's Recollection")),
      false,
    );
    assert.equal(
      coreNames.some((n) => n.includes("Azmeri Brew")),
      false,
    );

    const impactfulNames = audit.impactful.map((e) => e.sourceName);
    assert.ok(impactfulNames.some((n) => n.includes("Storm's Recollection")));
    assert.ok(impactfulNames.some((n) => n.includes("Azmeri Brew")));

    const noteSlugs = cookbookNotes.map((n) => n.slug);
    assert.ok(noteSlugs.includes("verglas-ice-crystal-extra-cold"));
    assert.ok(noteSlugs.includes("verisium-manifestations-unsimulated"));
    assert.equal(noteSlugs.includes("glacial-bolt-crystal-overlap-500ms"), false);
  });

  it("clarifies dehydration/reload/bonded copy and annotates WS2-satisfied attribute warnings in diagnoseBuild", async () => {
    const base = createStatefulMockBridge({
      stats: {
        CombinedDPS: 53829,
        TotalEHP: 27491,
        Life: 2668,
        Spirit: 122,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 75,
        Mana: 925,
        ManaCost: 133,
        Speed: 1.33,
        ManaRegenRecovery: 30,
      },
    });
    const transport = makeOverrideTransport(
      {
        get_stats: {
          stats: {
            CombinedDPS: 53829,
            TotalEHP: 27491,
            Life: 2668,
            Spirit: 122,
            FireResist: 75,
            ColdResist: 75,
            LightningResist: 75,
            ChaosResist: 75,
            Mana: 925,
            ManaCost: 133,
            Speed: 1.33,
            ManaRegenRecovery: 30,
          },
          warnings: ["You do not meet the Intelligence requirement of Frost Wall"],
        },
        get_sidebar: {
          warnings: ["You do not meet the Intelligence requirement of Frost Wall"],
        },
        deep_audit_probe: {
          pob2Version: "0.23.1",
          treeVersion: "0_5",
          resists: { Fire: { final: 75, cap: 75, total: 106 } },
          crossbow: {
            reloadTime: 0.73,
            effectiveReloadTime: 0.73,
            firingRate: 1.76,
            effectiveCycleRate: 1.33,
            reloadDpsLossPct: 24.3,
          },
          bondedRunes: {
            affectedItemCount: 2,
            canUseBonded: false,
            hasFoxIdol: true,
            ascendClassName: "Gemling Legionnaire",
            affectedItems: [{ slot: "Gloves" }, { slot: "Boots" }],
          },
          weaponSetSwapAudit: {
            ws2Populated: true,
            ws1: { hasAttrDeficit: true },
            ws2: { hasAttrDeficit: false },
          },
        },
        eval_honest_dehydration: {
          dpsInflationRatio: 1.71,
          ehpInflationRatio: 1.02,
          scenarios: {
            Raw: { dps: 91843, totalEhp: 28000 },
            PinnacleSustained: { dps: 53829, totalEhp: 27491 },
          },
        },
      },
      base.transport,
    );

    const diag = await diagnoseBuild(transport);
    const panel = diag.findings.find((f) => f.category === "panel_inflation");
    const reload = diag.findings.find((f) => f.category === "crossbow_reload_cycle");
    const bonded = diag.findings.find((f) => f.category === "inactive_bonded_runes");

    assert.ok(panel?.message.includes("91843 -> PinnacleSustained 53829"));
    assert.ok(panel?.message.includes("ALREADY PinnacleSustained"));
    assert.ok(reload?.message.includes("firingRate=1.76/s -> effectiveCycleRate=1.33/s"));
    assert.ok(reload?.message.includes("already includes reload cycle"));
    assert.ok(bonded?.message.includes("primary modifiers still apply"));
    assert.ok(diag.summary.warnings[0]?.includes("副手 WS2 达标"));
  });

  it("attributes deflection_ehp_illusion jointly to Evade + Deflection when EvadeChance > 0 and purely to Deflection when EvadeChance === 0", async () => {
    const deflProbe = {
      isIllusionRisk: true,
      chance: 62,
      chanceCap: 95,
      totalEhp: 27491,
      rawPhysMaxHit: 3029,
      rawEleMinMaxHit: 10739,
    };
    const withEvade = await diagnoseBuild(
      makeOverrideTransport({
        get_stats: {
          stats: { CombinedDPS: 53829, TotalEHP: 27491, Life: 2668, EvadeChance: 65 },
        },
        deep_audit_probe: {
          pob2Version: "0.23.1",
          treeVersion: "0_5",
          deflection: deflProbe,
        },
        eval_honest_dehydration: { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0, scenarios: {} },
      }),
    );
    const joint = withEvade.findings.find((f) => f.category === "deflection_ehp_illusion");
    assert.ok(
      joint?.message.includes("Avoidance/Deflection (Evade 65%, Deflection 62% / 95% cap)"),
    );
    assert.ok(joint?.message.includes("un-evaded/un-deflected MaxHit is 3029 Phys / 10739 Ele"));
    assert.equal(joint?.details?.evadeChance, 65);

    const noEvade = await diagnoseBuild(
      makeOverrideTransport({
        get_stats: {
          stats: { CombinedDPS: 53829, TotalEHP: 27491, Life: 2668, EvadeChance: 0 },
        },
        deep_audit_probe: {
          pob2Version: "0.23.1",
          treeVersion: "0_5",
          deflection: deflProbe,
        },
        eval_honest_dehydration: { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0, scenarios: {} },
      }),
    );
    const pureDefl = noEvade.findings.find((f) => f.category === "deflection_ehp_illusion");
    assert.ok(pureDefl?.message.startsWith("Deflection (62% / 95% cap) inflates"));
  });

  it("ranks evaluateInstillsLive by net gainVsEquipped with deltaEhp exposure across anointed, optimal, and unanointed amulets", async () => {
    const parsedCat = parseRuneInstillCatalog({
      runes: [],
      emotions: [
        { short: "Ire", live_name: "Distilled Ire", legacy_name: "Distilled Ire", tier_level: 1 },
        {
          short: "Guilt",
          live_name: "Distilled Guilt",
          legacy_name: "Distilled Guilt",
          tier_level: 2,
        },
        {
          short: "Greed",
          live_name: "Distilled Greed",
          legacy_name: "Distilled Greed",
          tier_level: 3,
        },
      ],
      instills: [
        {
          node_id: 1001,
          name: "Reusable Ammunition",
          zh_cn: "复用弹药",
          recipe: ["Ire", "Guilt", "Greed"],
          stats: ["30% chance to not consume Bolts if you have Reloaded Recently"],
        },
        {
          node_id: 1002,
          name: "Coming Calamity",
          zh_cn: "灾难使者",
          recipe: ["Greed", "Greed", "Greed"],
          stats: ["50% increased Cold Damage while affected by Herald of Ice"],
        },
      ],
      spirit_supports: [],
    });
    assert.equal(parsedCat.ok, true);
    const catalog = parsedCat.value;

    const makeInstillTransport = (
      amuletRaw: string,
      deltasByName: Readonly<Record<string, { dps: number; ehp: number }>>,
      unanointedDelta: { dps: number; ehp: number },
    ): BridgeTransport => {
      const base = createStatefulMockBridge().transport;
      return {
        async start() {
          return base.start();
        },
        async health() {
          return base.health();
        },
        async close() {
          await base.close();
        },
        async request(req) {
          if (req.method === "list_items") {
            return ok({
              id: req.id,
              ok: true,
              durationMs: 1,
              result: {
                slots: [{ name: "Amulet", selItemId: 17 }],
                items: [
                  { id: 17, name: "Doom Beads", baseName: "Bloodstone Amulet", raw: amuletRaw },
                ],
              },
            });
          }
          if (req.method === "get_tree_state") {
            return ok({ id: req.id, ok: true, durationMs: 1, result: { allocatedNodes: [] } });
          }
          if (req.method === "get_stats") {
            return ok({
              id: req.id,
              ok: true,
              durationMs: 1,
              result: { stats: { CombinedDPS: 53829, TotalEHP: 27491 } },
            });
          }
          if (req.method === "item_tooltip") {
            const raw = typeof req.params?.raw === "string" ? req.params.raw : "";
            let chosen = unanointedDelta;
            for (const [k, v] of Object.entries(deltasByName)) {
              if (raw.includes(`Allocates ${k}`)) {
                chosen = v;
                break;
              }
            }
            return ok({
              id: req.id,
              ok: true,
              durationMs: 1,
              result: {
                lines: [
                  "Equipping this item will give you:",
                  `${chosen.dps >= 0 ? "+" : ""}${chosen.dps.toFixed(1)} Combined DPS`,
                  `${chosen.ehp >= 0 ? "+" : ""}${chosen.ehp.toFixed(1)} Effective Hit Pool`,
                ],
              },
            });
          }
          return base.request(req);
        },
      };
    };

    const anointedAmulet = [
      "Rarity: RARE",
      "Doom Beads",
      "Bloodstone Amulet",
      "Implicits: 1",
      "{crafted}Allocates Grace of the Ancestors",
      "+5% to Quality of all Skills",
    ].join("\n");

    // Case 1: Already anointed — Reusable Ammunition gives only +10.8 DPS (+0.02%) net while losing -4764 EHP (-17.33%).
    const repAnointed = await evaluateInstillsLive(
      makeInstillTransport(
        anointedAmulet,
        {
          "Reusable Ammunition": { dps: 10.8, ehp: -4764 },
          "Coming Calamity": { dps: -1200, ehp: -4764 },
        },
        { dps: -4226, ehp: -4764 },
      ),
      { catalog, metric: "CombinedDPS" },
    );
    assert.equal(repAnointed.currentAnoint, "Grace of the Ancestors");
    assert.equal(repAnointed.topCandidates[0]?.name, "Reusable Ammunition");
    assert.equal(repAnointed.topCandidates[0]?.gain, 10.8);
    assert.equal(repAnointed.topCandidates[0]?.deltaEhp, -4764);
    assert.equal(repAnointed.topCandidates[0]?.deltaEhpPct, -17.33);
    assert.equal(repAnointed.topCandidates[0]?.details.gainVsUnanointed, 4236.8);
    assert.ok(repAnointed.warnings.some((w) => w.includes("[instill-ehp-tradeoff]")));

    // Case 2: Current anoint beats all candidates (all net gains <= 0) -> currentAnointStatus = optimal.
    const repOptimal = await evaluateInstillsLive(
      makeInstillTransport(
        anointedAmulet,
        {
          "Reusable Ammunition": { dps: -500, ehp: -4764 },
          "Coming Calamity": { dps: -1200, ehp: -4764 },
        },
        { dps: -4226, ehp: -4764 },
      ),
      { catalog, metric: "CombinedDPS" },
    );
    assert.equal(repOptimal.currentAnoint, "Grace of the Ancestors");
    assert.equal(repOptimal.currentAnointStatus, "optimal");
    assert.equal(repOptimal.bisAnchor, null);
    assert.ok(repOptimal.warnings.some((w) => w.includes("[current-anoint-optimal]")));

    // Case 3: Unanointed bare amulet -> gainVsEquipped === gainVsUnanointed.
    const bareAmulet = [
      "Rarity: RARE",
      "Bare Amulet",
      "Bloodstone Amulet",
      "Implicits: 0",
      "+50 to maximum Life",
    ].join("\n");
    const repBare = await evaluateInstillsLive(
      makeInstillTransport(
        bareAmulet,
        {
          "Reusable Ammunition": { dps: 4200, ehp: 0 },
          "Coming Calamity": { dps: 2800, ehp: 150 },
        },
        { dps: 0, ehp: 0 },
      ),
      { catalog, metric: "CombinedDPS" },
    );
    assert.equal(repBare.currentAnoint, null);
    assert.equal(repBare.currentAnointStatus, "unanointed");
    assert.equal(repBare.topCandidates[0]?.name, "Reusable Ammunition");
    assert.equal(repBare.topCandidates[0]?.gain, 4200);
    assert.equal(repBare.topCandidates[0]?.details.gainVsUnanointed, 4200);

    // Case 4: Budget filters out all candidates (0 evaluated) -> must NOT falsely claim [current-anoint-optimal].
    const repZeroBudget = await evaluateInstillsLive(
      makeInstillTransport(anointedAmulet, {}, { dps: -4226, ehp: -4764 }),
      { catalog, metric: "CombinedDPS", maxBudgetEx: 0.001 },
    );
    assert.equal(repZeroBudget.evaluatedCount, 0);
    assert.equal(repZeroBudget.currentAnointStatus, undefined);
    assert.equal(
      repZeroBudget.warnings.some((w) => w.includes("[current-anoint-optimal]")),
      false,
    );
  });

  it("preserves locked + other replaceable runes on 3-socket partial-locked evaluateRunesLive and calibrates PoE2 jewel radii + XML edge guards", async () => {
    // 1. PoE2 1.0 calibrated jewel radii (`tree_1_0.lua.gz` constants.jewelRadius * 1.2)
    assert.equal(JEWEL_RADIUS_SIZES.small?.outer, 840);
    assert.equal(JEWEL_RADIUS_SIZES.medium?.outer, 966);
    assert.equal(JEWEL_RADIUS_SIZES.large?.outer, 1092);
    assert.equal(JEWEL_RADIUS_SIZES.very_large?.outer, 1260);

    // 2. Null-prototype parseXmlAttributes + empty number="" ignored (not coerced to 0)
    const attrs = parseXmlAttributes(' name="x" constructor="bad" __proto__="bad" number=""');
    assert.equal(Object.getPrototypeOf(attrs), null);
    assert.equal(attrs.name, "x");
    assert.equal(Object.hasOwn(attrs, "constructor"), false);
    const emptyNumCfg = await inspectBuildConfig(
      makeOverrideTransport({
        save_xml: {
          xml: '<PathOfBuilding2><Config activeConfigSet="1"><ConfigSet id="1"><Input name="emptyNum" number=""/><Input name="realNum" number="12"/></ConfigSet></Config></PathOfBuilding2>',
        },
        list_config: { sections: [] },
      }),
    );
    assert.equal(Object.hasOwn(emptyNumCfg.inputs, "emptyNum"), false);
    assert.equal(emptyNumCfg.inputs.realNum, 12);

    // 3. 3-socket partial-locked item (1 bound + 2 replaceable): evaluating a new rune preserves bound + 2nd replaceable rune.
    const parsedCat = parseRuneInstillCatalog({
      runes: [
        {
          name: "Kolr's Hunt",
          kind: "rune",
          is_socket_bound: true,
          slots: { gloves: { stats: ["6% increased Attack Speed"], is_socket_bound: true } },
        },
        {
          name: "Greater Iron Rune",
          kind: "rune",
          is_socket_bound: false,
          slots: { gloves: { stats: ["+20 to Armour"] } },
        },
        {
          name: "Soul Core of Topotante",
          kind: "soul_core",
          is_socket_bound: false,
          slots: { gloves: { stats: ["+15% to Fire Resistance"] } },
        },
        {
          name: "Idol of Sirrius",
          kind: "idol",
          is_socket_bound: false,
          slots: { gloves: { stats: ["+10% increased Attack Speed"] } },
        },
      ],
      emotions: [],
      instills: [],
      spirit_supports: [],
    });
    assert.equal(parsedCat.ok, true);

    const threeSocketGloves = [
      "Rarity: RARE",
      "Three Socket Grip",
      "War Wraps",
      "Sockets: S S S",
      "Rune: Kolr's Hunt",
      "Rune: Greater Iron Rune",
      "Rune: Soul Core of Topotante",
      "Implicits: 3",
      "{enchant}{rune}6% increased Attack Speed",
      "{enchant}{rune}+20 to Armour",
      "{enchant}{rune}+15% to Fire Resistance",
      "+50 to maximum Life",
    ].join("\n");

    const seenRaws: string[] = [];
    const base = createStatefulMockBridge().transport;
    const captureTransport: BridgeTransport = {
      start: () => base.start(),
      health: () => base.health(),
      close: () => base.close(),
      async request(req) {
        if (req.method === "get_stats") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 1,
            result: { stats: { CombinedDPS: 50000 } },
          });
        }
        if (req.method === "item_tooltip") {
          const raw = typeof req.params?.raw === "string" ? req.params.raw : "";
          seenRaws.push(raw);
          return ok({
            id: req.id,
            ok: true,
            durationMs: 1,
            result: { lines: ["Equipping this item will give you:", "+1000 Combined DPS"] },
          });
        }
        return base.request(req);
      },
    };

    const rep = await evaluateRunesLive(captureTransport, {
      slot: "Gloves",
      catalog: parsedCat.value,
      rawItemText: threeSocketGloves,
      itemType: "Gloves",
      baseName: "War Wraps",
      metric: "CombinedDPS",
    });
    assert.equal(rep.replaceableSocketCount, 2);
    assert.deepEqual(rep.lockedSockets, ["Kolr's Hunt"]);
    assert.ok(seenRaws.length > 0);
    const sirriusRaw = seenRaws.find((r) => r.includes("Rune: Idol of Sirrius"));
    assert.ok(sirriusRaw !== undefined, "expected candidate Idol of Sirrius to be evaluated");
    assert.ok(sirriusRaw.includes("Rune: Kolr's Hunt"), "must preserve locked bound rune");
    assert.ok(
      sirriusRaw.includes("Rune: Soul Core of Topotante"),
      "must preserve the remaining replaceable rune in 3-socket item",
    );
  });
});
