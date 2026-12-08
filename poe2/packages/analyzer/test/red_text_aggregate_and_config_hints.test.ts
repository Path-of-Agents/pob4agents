// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createTransportWorkerAdapter,
  loadConfigOptionsFromEngine,
  parseConfigOptionsLuaText,
  resolveActiveSkillDetails,
  resolveAllocatedTreeHighlights,
  runDeepAudit,
  triageRedTextProbe,
} from "@pob4agents/analyzer";
import { type BridgeTransport, ok } from "@pob4agents/core";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import {
  ActiveSkillDetailSchema,
  AllocatedTreeNotableEntrySchema,
  UnsupportedModsAuditSchema,
} from "@pob4agents/schema";
import { createStatefulMockBridge } from "./mock_bridge.js";

const REALISTIC_CONFIG_OPTIONS_LUA = [
  "return {",
  '\t{ section = "General" },',
  '\t{ var = "conditionFullLife", type = "check", label = "Are you always on Full ^xE05030Life?", ifCond = "FullLife", apply = function(val, modList, enemyModList)',
  '\t\tmodList:NewMod("Condition:FullLife", "FLAG", true, "Config")',
  "\tend },",
  '\t{ label = "Eldritch Empowerment:", ifFlag = "EldritchEmpowerment" },',
  '\t{ var = "eldritchEmpowermentSacrifice", type = "check", label = "Are you Sacrificing?", tooltip = "Sacrifice 5% ^x88FFFFEnergy Shield^7 when you cast a Spell.", ifFlag = "EldritchEmpowerment", apply = function(val, modList, enemyModList)',
  '\t\tmodList:NewMod("Condition:EldritchEmpowermentSacrifice", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionUnravelling", type = "list", label = "Acolyte\'s Unravelling:", ifFlag = "Unravelling", list = {{val=0,label="None"},{val="CHAOS",label="Chaos"}}, apply = function(val, modList, enemyModList)',
  '\t\tmodList:NewMod("Condition:Unravelling", "FLAG", true, "Config")',
  "\tend },",
  '\t{ var = "conditionEnemyHasOpenWeakness", type = "check", label = "Does enemy have Open Weakness?", ifCond = "EnemyHasOpenWeakness", apply = function(val, modList, enemyModList)',
  '\t\tmodList:NewMod("Condition:EnemyHasOpenWeakness", "FLAG", true, "Config", { type = "Condition", var = "Combat" })',
  "\tend },",
  '\t{ var = "conditionOpenWeaknessEnemyPresence", type = "check", label = "Enemy Open Weakness Presence?", ifCond = "OpenWeaknessEnemyPresence", apply = function(val, modList, enemyModList)',
  '\t\tmodList:NewMod("Condition:OpenWeaknessEnemyPresence", "FLAG", true, "Config", { type = "Condition", var = "Combat" })',
  "\tend },",
  '\t{ var = "conditionFutureAbyssalSurge", type = "check", label = "Is Abyssal Surge active?", ifCond = "AbyssalSurgeActive", apply = function(val, modList, enemyModList)',
  '\t\tmodList:NewMod("Condition:AbyssalSurgeActive", "FLAG", true, "Config")',
  "\tend },",
  "}",
].join("\r\n");

describe("@pob4agents/analyzer — red-text source aggregation and ConfigOptions.lua switch hints", () => {
  it("aggregates multi-line ascendancy notables by source before RED_TEXT_CORE_CAP so other core notables are not crowded out", () => {
    const passives = [
      {
        nodeId: 40001,
        dn: "Runic Meridians",
        dnZh: "符文经脉",
        ascendancyName: "Martial Artist",
        ascendancyNameZh: "武圣",
        nodeType: "Notable",
        allocMode: 0,
        activeWeaponSet: 1,
        line: "1 Boots socket can hold a Martial Rune",
        extraFragment: "1 Boots socket",
      },
      {
        nodeId: 40001,
        dn: "Runic Meridians",
        dnZh: "符文经脉",
        ascendancyName: "Martial Artist",
        ascendancyNameZh: "武圣",
        nodeType: "Notable",
        allocMode: 0,
        activeWeaponSet: 1,
        line: "1 Gloves socket can hold a Martial Rune",
        extraFragment: "1 Gloves socket",
      },
      {
        nodeId: 40001,
        dn: "Runic Meridians",
        dnZh: "符文经脉",
        ascendancyName: "Martial Artist",
        ascendancyNameZh: "武圣",
        nodeType: "Notable",
        allocMode: 0,
        activeWeaponSet: 1,
        line: "1 Helmet socket can hold a Martial Rune",
        extraFragment: "1 Helmet socket",
      },
      {
        nodeId: 40002,
        dn: "Way of the Stonefist",
        dnZh: "石拳之道",
        ascendancyName: "Martial Artist",
        ascendancyNameZh: "武圣",
        nodeType: "Notable",
        allocMode: 0,
        activeWeaponSet: 1,
        line: "Unarmed Melee Attacks gain Added Physical Damage based on Armour instead of Weapon Damage",
        extraFragment: "instead of Weapon Damage",
      },
      {
        nodeId: 40003,
        dn: "Immaculate Adherence",
        dnZh: "无瑕坚守",
        ascendancyName: "Martial Artist",
        ascendancyNameZh: "武圣",
        nodeType: "Notable",
        allocMode: 0,
        activeWeaponSet: 1,
        line: "Socketed Martial Runes have 50% increased Effect while Unarmed",
        extraFragment: "Martial Runes",
      },
      {
        nodeId: 40004,
        dn: "Pure Remnant QoL",
        ascendancyName: "Martial Artist",
        nodeType: "Notable",
        allocMode: 0,
        activeWeaponSet: 1,
        line: "Remnants can be collected from 40% further away",
        extraFragment: "Remnants",
      },
    ];

    const forward = triageRedTextProbe({ activeWeaponSet: 1, passives });
    const reversed = triageRedTextProbe({ activeWeaponSet: 1, passives: [...passives].reverse() });
    UnsupportedModsAuditSchema.parse(forward);
    UnsupportedModsAuditSchema.parse(reversed);

    assert.equal(forward.coreSuspects.length, 3);
    assert.deepEqual(
      forward.coreSuspects.map((e) => e.sourceName),
      [
        "Martial Artist: Immaculate Adherence",
        "Martial Artist: Runic Meridians",
        "Martial Artist: Way of the Stonefist",
      ],
    );
    const runic = forward.coreSuspects.find(
      (e) => e.sourceName === "Martial Artist: Runic Meridians",
    );
    assert.ok(runic !== undefined);
    assert.deepEqual(runic.lines, [
      "1 Boots socket can hold a Martial Rune",
      "1 Gloves socket can hold a Martial Rune",
      "1 Helmet socket can hold a Martial Rune",
    ]);
    assert.equal(runic.sourceNameZh, "武圣: 符文经脉");
    assert.equal(forward.gate.gateKey, reversed.gate.gateKey);

    // Pure QoL ascendancy line stays demoted in impactful (item 275 regression guard).
    assert.equal(
      forward.coreSuspects.some((e) => e.sourceName.includes("Pure Remnant QoL")),
      false,
    );
    assert.equal(
      forward.impactful.some((e) => e.sourceName.includes("Pure Remnant QoL")),
      true,
    );
  });

  it("aggregates multi-line unique items by sourceKind + sourceName + slot without breaking CJK promotion or Fox Idol", () => {
    const triaged = triageRedTextProbe({
      activeWeaponSet: 1,
      canUseBonded: false,
      items: [
        {
          slot: "Body Armour",
          itemId: 10,
          itemName: "Chrono Mantle",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "Triggers Temporal Pulse instead of normal dodge roll",
          extraFragment: "Temporal Pulse",
          parseFailure: "extra",
        },
        {
          slot: "Body Armour",
          itemId: 10,
          itemName: "Chrono Mantle",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "Damage is taken from Mana before Life while Temporal Pulse is active",
          extraFragment: "Temporal Pulse is active",
          parseFailure: "extra",
        },
        {
          slot: "Ring 1",
          itemId: 11,
          itemName: "未翻译戒指",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "附加 20 至 40 火焰伤害",
          parseFailure: "extra",
        },
      ],
      foxIdolUnsimulated: [
        {
          slot: "Body Armour",
          itemId: 12,
          itemName: "Fox Vestment",
          rarity: "RARE",
          idolRunes: ["Fox Idol"],
          bondedLines: ["Bonded: +5% to Quality of all Skills"],
          enablerDetected: true,
        },
      ],
    });
    UnsupportedModsAuditSchema.parse(triaged);

    assert.equal(triaged.coreSuspects.length, 3);
    const mantle = triaged.coreSuspects.find((e) => e.sourceName === "Chrono Mantle");
    assert.ok(mantle !== undefined);
    assert.equal(mantle.lines?.length, 2);
    assert.ok(triaged.coreSuspects.some((e) => e.kind === "untranslated_item"));
    assert.ok(triaged.coreSuspects.some((e) => e.kind === "unsimulated_mechanic"));
  });

  it("parses real-style ConfigOptions.lua, attaches verified nativeConfigHints, discovers new switches dynamically, and never invents missing vars", () => {
    const parsed = parseConfigOptionsLuaText(REALISTIC_CONFIG_OPTIONS_LUA);
    assert.ok(parsed.length >= 6);
    const openWeakness = parsed.find((o) => o.var === "conditionEnemyHasOpenWeakness");
    assert.ok(openWeakness !== undefined);
    assert.equal(openWeakness.label, "Does enemy have Open Weakness?");
    assert.deepEqual(openWeakness.conditions, ["EnemyHasOpenWeakness"]);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cfgopts-"));
    try {
      const modulesDir = path.join(tmpRoot, "PoE2", "Modules");
      fs.mkdirSync(modulesDir, { recursive: true });
      fs.writeFileSync(
        path.join(modulesDir, "ConfigOptions.lua"),
        REALISTIC_CONFIG_OPTIONS_LUA,
        "utf8",
      );

      const loaded = loadConfigOptionsFromEngine({ engineDir: tmpRoot });
      assert.equal(loaded.length, parsed.length);

      const audit = triageRedTextProbe(
        {
          activeWeaponSet: 1,
          passives: [
            {
              nodeId: 55796,
              dn: "Predatory Instinct",
              ascendancyName: "Amazon",
              nodeType: "Notable",
              line: "Reveal Weaknesses against Rare and Unique enemies",
            },
            {
              nodeId: 60001,
              dn: "Eldritch Empowerment",
              ascendancyName: "Lich",
              nodeType: "Notable",
              line: "Eldritch Empowerment sacrifices Energy Shield to empower Spells",
            },
            {
              nodeId: 60002,
              dn: "Future 1.0 Node",
              ascendancyName: "Invoker",
              nodeType: "Notable",
              line: "Gain 20% more Damage while Abyssal Surge Active",
            },
          ],
          items: [
            {
              slot: "Helmet",
              itemId: 9,
              itemName: "Unmodeled Crown",
              rarity: "UNIQUE",
              isJewel: false,
              isFlaskOrCharm: false,
              weaponSet: null,
              inWeaponSetActive: true,
              line: "Enemies Covered in Ash take 20% increased Fire Damage",
              parseFailure: "extra",
            },
          ],
        },
        { engineDir: tmpRoot },
      );
      UnsupportedModsAuditSchema.parse(audit);

      const predatory = audit.coreSuspects.find(
        (e) => e.sourceName === "Amazon: Predatory Instinct",
      );
      assert.ok(predatory !== undefined);
      assert.equal(predatory.nativeConfigHints?.[0]?.var, "conditionEnemyHasOpenWeakness");
      assert.equal(predatory.nativeConfigHints?.[0]?.label, "Does enemy have Open Weakness?");

      const eldritch = audit.coreSuspects.find(
        (e) => e.sourceName === "Lich: Eldritch Empowerment",
      );
      assert.equal(eldritch?.nativeConfigHints?.[0]?.var, "eldritchEmpowermentSacrifice");

      const futureNode = audit.coreSuspects.find(
        (e) => e.sourceName === "Invoker: Future 1.0 Node",
      );
      assert.equal(futureNode?.nativeConfigHints?.[0]?.var, "conditionFutureAbyssalSurge");

      // Truth gate: `conditionEnemyCoveredInAsh` is NOT in this ConfigOptions.lua fixture -> MUST NOT be invented!
      const ashCrown = audit.impactful.find((e) => e.sourceName === "Unmodeled Crown");
      assert.ok(ashCrown !== undefined);
      assert.equal(ashCrown.nativeConfigHints, undefined);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    // Graceful degradation when engineDir does not exist: zero throw, zero hints.
    const degraded = triageRedTextProbe(
      {
        activeWeaponSet: 1,
        passives: [
          {
            nodeId: 55796,
            dn: "Predatory Instinct",
            ascendancyName: "Amazon",
            nodeType: "Notable",
            line: "Reveal Weaknesses against Rare and Unique enemies",
          },
        ],
      },
      { engineDir: path.join(os.tmpdir(), "nonexistent-pob2-engine-dir-99999"), env: {} },
    );
    assert.equal(degraded.coreSuspects[0]?.nativeConfigHints, undefined);
  });

  it("wires live list_config sections into runDeepAudit to annotate visible PoB2 native switches", async () => {
    const base = createStatefulMockBridge().transport;
    const transport: BridgeTransport = {
      start: () => base.start(),
      async request(req) {
        if (req.method === "red_text_probe") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 1,
            result: {
              game: "poe2",
              activeWeaponSet: 1,
              items: [],
              passives: [
                {
                  nodeId: 55796,
                  dn: "Predatory Instinct",
                  ascendancyName: "Amazon",
                  nodeType: "Notable",
                  line: "Reveal Weaknesses against Rare and Unique enemies",
                },
              ],
              customMods: [],
              unsimulatedSkills: [],
              foxIdolUnsimulated: [],
            },
          });
        }
        if (req.method === "list_config") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 1,
            result: {
              activeConfigSetId: 1,
              configSets: [{ id: 1, title: "Default" }],
              sections: [
                {
                  name: "Combat",
                  items: [
                    {
                      var: "conditionEnemyHasOpenWeakness",
                      type: "check",
                      label: "Does enemy have Open Weakness?",
                      visible: true,
                      value: false,
                    },
                  ],
                },
              ],
            },
          });
        }
        return base.request(req);
      },
      health: () => base.health(),
      close: () => base.close(),
    };

    const worker = createTransportWorkerAdapter(transport, { pobVersion: "0.23.1" });
    const audit = await runDeepAudit(worker);
    UnsupportedModsAuditSchema.parse(audit.unsupportedMods);
    const hit = audit.unsupportedMods.coreSuspects[0];
    assert.equal(hit?.nativeConfigHints?.[0]?.var, "conditionEnemyHasOpenWeakness");
    assert.match(hit?.nativeConfigHints?.[0]?.note ?? "", /已在 Configuration 中显示/);
  });

  it("parses ConfigOptions.lua entries regardless of field order and ignores nested NewMod var tags", () => {
    const reorderedLua = [
      "local configSettings = {",
      '\t{ section = "Combat" },',
      '\t{ label = "Enemy has Reordered Debuff?", list = {{ val = 0, label = "Wrong Nested Label" }}, type = "list", ifCond = { "EnemyReorderedDebuff" }, var = "conditionEnemyReorderedDebuff", apply = function(val, modList, enemyModList)',
      '\t\tmodList:NewMod("Condition:EnemyReorderedDebuff", "FLAG", true, "Config", { type = "Condition", var = "ShouldNeverBeExtracted" })',
      "\tend },",
      "\t{",
      '\t\ttype = "count",',
      '\t\ttooltip = "Stacks of ^x88FFFFAstral Charge^7.",',
      '\t\tlabel = "Astral Charge Stacks",',
      '\t\tifMult = "AstralCharge",',
      '\t\tvar = "multiplierAstralCharge",',
      "\t},",
      "}",
      "return configSettings",
    ].join("\r\n");

    const parsed = parseConfigOptionsLuaText(reorderedLua);
    assert.equal(parsed.length, 2);
    assert.equal(
      parsed.some((o) => o.var === "ShouldNeverBeExtracted"),
      false,
    );

    const debuff = parsed.find((o) => o.var === "conditionEnemyReorderedDebuff");
    assert.ok(debuff !== undefined);
    assert.equal(debuff.type, "list");
    assert.equal(debuff.label, "Enemy has Reordered Debuff?");
    assert.deepEqual(debuff.conditions, ["EnemyReorderedDebuff"]);

    const stacks = parsed.find((o) => o.var === "multiplierAstralCharge");
    assert.ok(stacks !== undefined);
    assert.equal(stacks.type, "count");
    assert.equal(stacks.label, "Astral Charge Stacks");
    assert.equal(stacks.tooltip, "Stacks of Astral Charge.");
    assert.deepEqual(stacks.mults, ["AstralCharge"]);
  });

  it("ignores commented ConfigOptions.lua lines, extracts fields placed after apply = function(...) end, and invalidates engine caches on in-place file updates", () => {
    const commentedAndPostApplyLua = [
      "return {",
      '\t-- { var = "commentedOutEntireEntry", type = "check", label = "Never Parse" },',
      "\t{",
      '\t\t-- var = "commentedVarShadow",',
      '\t\t--[[ label = "blockCommentLabel", ifCond = "BlockCommentCond" ]]',
      "\t\tapply = function(val, modList)",
      "\t\t\tif val then",
      "\t\t\t\tfor i = 1, 2 do",
      '\t\t\t\t\tmodList:NewMod("Condition:PostApply", "FLAG", true, "Config", { var = "NestedApplyVar" })',
      "\t\t\t\tend",
      "\t\t\tend",
      "\t\tend,",
      '\t\tvar = "conditionPostApplySwitch",',
      '\t\ttype = "check",',
      '\t\tlabel = "Label After Apply -- Literal",',
      '\t\ttooltip = "Tooltip After Apply",',
      '\t\tifCond = { "PostApplyCond" },',
      "\t},",
      "}",
    ].join("\r\n");

    const parsed = parseConfigOptionsLuaText(commentedAndPostApplyLua);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]?.var, "conditionPostApplySwitch");
    assert.equal(parsed[0]?.label, "Label After Apply -- Literal");
    assert.equal(parsed[0]?.tooltip, "Tooltip After Apply");
    assert.deepEqual(parsed[0]?.conditions, ["PostApplyCond"]);

    // Hot-update cache invalidation for ConfigOptions.lua, tree.lua, and passives.json
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-hot-cache-"));
    try {
      const modulesDir = path.join(tmpRoot, "PoE2", "Modules");
      const treeDir = path.join(tmpRoot, "PoE2", "TreeData", "0_5");
      const zhCnDir = path.join(tmpRoot, "PoE2", "Data", "poe2", "zh-rCN");
      fs.mkdirSync(modulesDir, { recursive: true });
      fs.mkdirSync(treeDir, { recursive: true });
      fs.mkdirSync(zhCnDir, { recursive: true });

      const cfgPath = path.join(modulesDir, "ConfigOptions.lua");
      fs.writeFileSync(
        cfgPath,
        'return { { var = "v1Switch", type = "check", label = "V1 Label" } }\n',
        "utf8",
      );
      const cfgV1 = loadConfigOptionsFromEngine({ engineDir: tmpRoot });
      assert.deepEqual(
        cfgV1.map((o) => o.var),
        ["v1Switch"],
      );

      fs.writeFileSync(
        cfgPath,
        'return { { var = "v2SwitchUpdated", type = "check", label = "V2 Label Updated" } }\n',
        "utf8",
      );
      const nextTime = new Date(Date.now() + 5_000);
      fs.utimesSync(cfgPath, nextTime, nextTime);
      const cfgV2 = loadConfigOptionsFromEngine({ engineDir: tmpRoot });
      assert.deepEqual(
        cfgV2.map((o) => o.var),
        ["v2SwitchUpdated"],
      );

      const treePath = path.join(treeDir, "tree.lua");
      const passivesZhPath = path.join(zhCnDir, "passives.json");
      fs.writeFileSync(
        treePath,
        'return { nodes = { [70001] = { skill = 70001, name = "Alpha Keystone", isKeystone = true, stats = { "V1 Stat" } } } }\n',
        "utf8",
      );
      fs.writeFileSync(
        passivesZhPath,
        JSON.stringify({ entries: { "Alpha Keystone": "旧译基石" } }),
        "utf8",
      );
      const treeV1 = resolveAllocatedTreeHighlights({
        allocatedNodes: [70001],
        overrides: {},
        engineDir: tmpRoot,
        dataDir: path.join(tmpRoot, "PoE2", "Data"),
        lang: "zh-CN",
      });
      assert.equal(treeV1.keystones[0]?.nameZh, "旧译基石");
      assert.deepEqual(treeV1.keystones[0]?.stats, ["V1 Stat"]);

      fs.writeFileSync(
        treePath,
        'return { nodes = { [70001] = { skill = 70001, name = "Alpha Keystone", isKeystone = true, stats = { "V2 Updated Stat Line" } } } }\n',
        "utf8",
      );
      fs.writeFileSync(
        passivesZhPath,
        JSON.stringify({ entries: { "Alpha Keystone": "新译基石已更新" } }),
        "utf8",
      );
      fs.utimesSync(treePath, nextTime, nextTime);
      fs.utimesSync(passivesZhPath, nextTime, nextTime);
      const treeV2 = resolveAllocatedTreeHighlights({
        allocatedNodes: [70001],
        overrides: {},
        engineDir: tmpRoot,
        dataDir: path.join(tmpRoot, "PoE2", "Data"),
        lang: "zh-CN",
      });
      assert.equal(treeV2.keystones[0]?.nameZh, "新译基石已更新");
      assert.deepEqual(treeV2.keystones[0]?.stats, ["V2 Updated Stat Line"]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  const envEngineDir = process.env.POB2_ENGINE_DIR?.trim() ?? "";
  const hasRealEngine = envEngineDir.length > 0 && isValidEngineDir(envEngineDir);

  it("validates real PoB2 Modules/ConfigOptions.lua, TreeData notables/keystones, and Data/Skills inherent quality when POB2_ENGINE_DIR is set", {
    skip: !hasRealEngine,
  }, () => {
    const realOptions = loadConfigOptionsFromEngine({ engineDir: envEngineDir });
    assert.ok(realOptions.length > 300, `Expected >300 ConfigOptions, got ${realOptions.length}`);
    assert.ok(realOptions.some((o) => o.var === "conditionEnemyHasOpenWeakness"));
    assert.ok(realOptions.some((o) => o.var === "eldritchEmpowermentSacrifice"));

    const liveAudit = triageRedTextProbe(
      {
        activeWeaponSet: 1,
        passives: [
          {
            nodeId: 55796,
            dn: "Predatory Instinct",
            ascendancyName: "Amazon",
            nodeType: "Notable",
            line: "Reveal Weaknesses against Rare and Unique enemies",
          },
        ],
      },
      { engineDir: envEngineDir },
    );
    UnsupportedModsAuditSchema.parse(liveAudit);
    assert.equal(
      liveAudit.coreSuspects[0]?.nativeConfigHints?.[0]?.var,
      "conditionEnemyHasOpenWeakness",
    );

    const treeHighlights = resolveAllocatedTreeHighlights({
      allocatedNodes: [55796],
      overrides: {},
      engineDir: envEngineDir,
    });
    assert.equal(treeHighlights.ascendancyNotables.length, 1);
    const predNode = AllocatedTreeNotableEntrySchema.parse(treeHighlights.ascendancyNotables[0]);
    assert.equal(predNode.name, "Predatory Instinct");
    assert.equal(predNode.nameZh, "掠食本能");
    assert.ok(predNode.stats.length >= 2);

    const skills = resolveActiveSkillDetails({
      groups: [
        {
          label: "Spark",
          enabled: true,
          gems: [
            {
              name: "Spark",
              nameSpec: "Spark",
              skillId: "SparkPlayer",
              level: 20,
              quality: 20,
              enabled: true,
            },
          ],
        },
      ],
      mainSocketGroup: 1,
      engineDir: envEngineDir,
    });
    assert.equal(skills.length, 1);
    const spark = ActiveSkillDetailSchema.parse(skills[0]);
    assert.equal(spark.name, "Spark");
    assert.equal(spark.manaCost, 56);
    assert.ok(spark.inherentQualityStats.length >= 1);
    assert.equal(spark.inherentQualityStats[0]?.source, "skill_inherent_quality");
  });
});
