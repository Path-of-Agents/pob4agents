// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  createBridgeClientWorkerAdapter,
  inspectSkillGroups,
} from "@pob4agents/analyzer";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { ActiveSkillDetail } from "@pob4agents/schema";
import { canonicalizePob2XmlForHash, sha256Hex } from "../src/extreme/p0_hygiene.js";
import {
  calibrateMainSocketGroupInShadow,
  isUtilitySkillMetadata,
} from "../src/extreme/p1_skill_calibrate.js";
import { attachVersionStamp } from "../src/version_stamp.js";

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR];
  for (const cand of candidates) {
    const trimmed = cand?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

function makeMockWorker(dpsByGroup: ReadonlyMap<number, number>): AnalyzerWorker {
  let currentGroup = 1;
  return {
    slotName: "main",
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => 1,
    getCaps: () => ({}),
    lastGoodCode: "",
    async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
      if (method === "set_build_field" && params.field === "mainSocketGroup") {
        currentGroup = Number(params.value ?? 1);
        return { ok: true };
      }
      if (method === "get_stats") {
        const dps = dpsByGroup.get(currentGroup) ?? 0;
        return { stats: { CombinedDPS: dps, TotalDPS: dps, Speed: 1.5 } };
      }
      return {};
    },
  };
}

function makeDetail(
  groupIndex: number,
  name: string,
  opts: {
    readonly skillId?: string;
    readonly skillTypes?: readonly string[];
    readonly spiritReservation?: number;
    readonly isMainGroup?: boolean;
  },
): ActiveSkillDetail {
  return {
    groupIndex,
    gemIndex: 1,
    isMainGroup: opts.isMainGroup ?? false,
    name,
    ...(opts.skillId !== undefined ? { skillId: opts.skillId } : {}),
    level: 20,
    gemQuality: 0,
    ...(opts.spiritReservation !== undefined ? { spiritReservation: opts.spiritReservation } : {}),
    ...(opts.skillTypes !== undefined ? { skillTypes: opts.skillTypes } : {}),
    inherentQualityStats: [],
    gemlingAltQualityStats: [],
    qualitySourceNote: "",
  };
}

describe("extreme data-driven skill calibration classification", () => {
  it("classifies persistent reservation buffs, guards, auras, heralds, and banners as utility while excluding active spells, minions, and meta triggers", () => {
    // Persistent reservation & defensive buffs
    assert.equal(
      isUtilitySkillMetadata(
        ["Spell", "Buff", "HasReservation", "Cold", "OngoingSkill", "Persistent", "Hit"],
        30,
      ),
      true,
    );
    assert.equal(
      isUtilitySkillMetadata(["Buff", "Duration", "Guard", "Physical", "Spell"], 0),
      true,
    );
    assert.equal(
      isUtilitySkillMetadata(["OngoingSkill", "HasReservation", "Buff", "Persistent", "Aura"], 30),
      true,
    );
    assert.equal(
      isUtilitySkillMetadata(
        ["Buff", "HasReservation", "Attack", "Hit", "Herald", "OngoingSkill", "Persistent"],
        30,
      ),
      true,
    );
    assert.equal(
      isUtilitySkillMetadata(
        ["OngoingSkill", "HasReservation", "Buff", "Persistent", "Area", "Banner"],
        30,
      ),
      true,
    );
    assert.equal(
      isUtilitySkillMetadata(
        ["OngoingSkill", "HasReservation", "Buff", "Persistent", "DodgeReplacement"],
        60,
      ),
      true,
    );

    // Real active output skills MUST NOT be classified as utility
    assert.equal(
      isUtilitySkillMetadata(["Spell", "Hit", "Area", "Storm", "Triggered", "InbuiltTrigger"], 0),
      false,
    );
    // Active skill with Buff tag but NO reservation/persistent/guard/aura
    assert.equal(
      isUtilitySkillMetadata(["Area", "Attack", "Buff", "Duration", "Hit", "Melee", "Strike"], 0),
      false,
    );
    // Active summonable minion with Spirit reservation
    assert.equal(
      isUtilitySkillMetadata(
        ["Minion", "CreatesMinion", "HasReservation", "Persistent", "MultipleReservation", "Fire"],
        90,
      ),
      false,
    );
    assert.equal(
      isUtilitySkillMetadata(
        ["Buff", "Minion", "CreatesMinion", "HasReservation", "OngoingSkill", "Persistent"],
        30,
      ),
      false,
    );
    // Meta trigger setup with Spirit reservation
    assert.equal(
      isUtilitySkillMetadata(
        ["HasReservation", "OngoingSkill", "Meta", "Persistent", "Buff", "TriggersOtherSkill"],
        100,
      ),
      false,
    );
    // Active banner attack without reservation/buff
    assert.equal(
      isUtilitySkillMetadata(["Area", "Attack", "Banner", "Channel", "Hit", "Melee", "Travel"], 0),
      false,
    );
  });

  it("calibrates away from Arctic Armour even when active skill DPS is below 2x or 10x retaliation DPS", async () => {
    const skills = attachVersionStamp(
      {
        ok: true as const,
        game: "poe2" as const,
        mainSocketGroup: 2,
        groups: [
          {
            enabled: true,
            source: true,
            gems: [
              {
                name: "Storm Caster",
                skillId: "ByrnabasTornadoColdPlayer",
                enabled: true,
                support: false,
              },
            ],
          },
          {
            enabled: true,
            source: false,
            gems: [
              {
                name: "Arctic Armour",
                skillId: "ArcticArmourPlayer",
                enabled: true,
                support: false,
              },
            ],
          },
          {
            enabled: true,
            source: true,
            gems: [{ name: "Bow Shot", skillId: "MeleeBowPlayer", enabled: true, support: false }],
          },
        ],
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [
          makeDetail(1, "Storm Caster", {
            skillId: "ByrnabasTornadoColdPlayer",
            skillTypes: ["Spell", "Duration", "Area", "Storm", "Triggered", "Hit", "Sustained"],
            spiritReservation: 0,
          }),
          makeDetail(2, "Arctic Armour", {
            skillId: "ArcticArmourPlayer",
            skillTypes: [
              "Spell",
              "Buff",
              "HasReservation",
              "Cold",
              "OngoingSkill",
              "Persistent",
              "Hit",
            ],
            spiritReservation: 30,
            isMainGroup: true,
          }),
          makeDetail(3, "Bow Shot", {
            skillId: "MeleeBowPlayer",
            skillTypes: ["Attack", "Hit", "Projectile", "Bow"],
            spiritReservation: 0,
          }),
        ],
      },
      { pob2Version: "0.27.0", treeVersion: "1_0" },
    );

    const worker = makeMockWorker(
      new Map<number, number>([
        [1, 5199.92],
        [2, 3186.79],
        [3, 99999],
      ]),
    );
    const res = await calibrateMainSocketGroupInShadow({
      worker,
      skills,
      currentStatsMap: { CombinedDPS: 3186.79 },
    });
    assert.equal(res.calibrated, true);
    assert.equal(res.originalGroup, 2);
    assert.equal(res.selectedGroup, 1);
    assert.equal(res.selectedSkillName, "Storm Caster");
    assert.equal(res.selectedDps, 5199.92);
  });

  it("calibrates away from Guard or persistent buffs on real slimSkillGroup payloads via skill catalog lookup without name hardcoding", async () => {
    const skills = attachVersionStamp(
      {
        ok: true as const,
        game: "poe2" as const,
        mainSocketGroup: 1,
        groups: [
          {
            enabled: true,
            source: false,
            gems: [
              {
                name: "Encase in Jade",
                nameSpec: "Encase in Jade",
                skillId: "EncaseInJadePlayer",
                gemId: "Metadata/Items/Gems/SkillGemEncaseInJade",
                level: 20,
                quality: 0,
                enabled: true,
                support: false,
                tags: { buff: true, guard: true },
              },
            ],
          },
          {
            enabled: true,
            source: false,
            gems: [
              {
                name: "Spark",
                nameSpec: "Spark",
                skillId: "SparkPlayer",
                gemId: "Metadata/Items/Gems/SkillGemSpark",
                level: 20,
                quality: 20,
                enabled: true,
                support: false,
                tags: { spell: true, lightning: true },
              },
            ],
          },
        ],
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [],
      },
      { pob2Version: "0.27.0", treeVersion: "1_0" },
    );

    const skillCatalogSource = {
      gems: [
        {
          gemId: "Metadata/Items/Gems/SkillGemEncaseInJade",
          name: "Encase in Jade",
          grantedEffectId: "EncaseInJadePlayer",
          isSupport: false,
          isLineage: false,
          gemType: "Skill",
          naturalMaxLevel: 20,
        },
        {
          gemId: "Metadata/Items/Gems/SkillGemSpark",
          name: "Spark",
          grantedEffectId: "SparkPlayer",
          isSupport: false,
          isLineage: false,
          gemType: "Skill",
          naturalMaxLevel: 20,
        },
      ],
      skills: [
        {
          skillId: "EncaseInJadePlayer",
          name: "Encase in Jade",
          support: false,
          hidden: false,
          qualityStats: [],
          altQualityStats: [],
          skillTypes: ["Buff", "Duration", "Guard", "Physical", "Spell"],
        },
        {
          skillId: "SparkPlayer",
          name: "Spark",
          support: false,
          hidden: false,
          qualityStats: [],
          altQualityStats: [],
          skillTypes: ["Spell", "Projectile", "Hit", "Lightning"],
        },
      ],
    };

    const worker = makeMockWorker(
      new Map<number, number>([
        [1, 2500],
        [2, 6200],
      ]),
    );
    const res = await calibrateMainSocketGroupInShadow({
      worker,
      skills,
      currentStatsMap: { CombinedDPS: 2500 },
      skillCatalogSource,
    });
    assert.equal(res.calibrated, true);
    assert.equal(res.selectedGroup, 2);
    assert.equal(res.selectedSkillName, "Spark");
  });

  it("handles partially populated activeSkillDetails by resolving missing group and multi-gem entries via skill catalog", async () => {
    const skillCatalogSource = {
      gems: [],
      skills: [
        {
          skillId: "EncaseInJadePlayer",
          name: "Encase in Jade",
          support: false,
          hidden: false,
          qualityStats: [],
          altQualityStats: [],
          skillTypes: ["Buff", "Duration", "Guard", "Physical", "Spell"],
        },
        {
          skillId: "ArcPlayer",
          name: "Arc",
          support: false,
          hidden: false,
          qualityStats: [],
          altQualityStats: [],
          skillTypes: ["Spell", "Projectile", "Hit", "Lightning"],
        },
      ],
    };

    // Case 1: Group #1 missing from activeSkillDetails (resolved via catalog -> Guard utility),
    // Group #2 present in activeSkillDetails (Spark -> active) => calibrates to Group #2.
    const partialGroupSkills = attachVersionStamp(
      {
        ok: true as const,
        game: "poe2" as const,
        mainSocketGroup: 1,
        groups: [
          {
            enabled: true,
            gems: [
              {
                name: "Encase in Jade",
                skillId: "EncaseInJadePlayer",
                enabled: true,
                support: false,
              },
            ],
          },
          {
            enabled: true,
            gems: [{ name: "Spark", skillId: "SparkPlayer", enabled: true, support: false }],
          },
        ],
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [
          makeDetail(2, "Spark", {
            skillId: "SparkPlayer",
            skillTypes: ["Spell", "Projectile", "Hit", "Lightning"],
            spiritReservation: 0,
          }),
        ],
      },
      { pob2Version: "0.27.0", treeVersion: "1_0" },
    );

    const cal1 = await calibrateMainSocketGroupInShadow({
      worker: makeMockWorker(
        new Map<number, number>([
          [1, 1800],
          [2, 4200],
        ]),
      ),
      skills: partialGroupSkills,
      currentStatsMap: { CombinedDPS: 1800 },
      skillCatalogSource,
    });
    assert.equal(cal1.calibrated, true);
    assert.equal(cal1.selectedGroup, 2);
    assert.equal(cal1.selectedSkillName, "Spark");

    // Case 2: Group #1 has 2 active gems where only the utility gem is in activeSkillDetails and
    // the socketed offensive gem (`Arc`) is resolved via catalog => group is NOT utility, stays on #1.
    const mixedGroupSkills = attachVersionStamp(
      {
        ok: true as const,
        game: "poe2" as const,
        mainSocketGroup: 1,
        groups: [
          {
            enabled: true,
            gems: [
              {
                name: "Arctic Armour",
                skillId: "ArcticArmourPlayer",
                enabled: true,
                support: false,
              },
              {
                name: "Arc",
                skillId: "ArcPlayer",
                enabled: true,
                support: false,
              },
            ],
          },
          {
            enabled: true,
            gems: [{ name: "Spark", skillId: "SparkPlayer", enabled: true, support: false }],
          },
        ],
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [
          makeDetail(1, "Arctic Armour", {
            skillId: "ArcticArmourPlayer",
            skillTypes: ["Spell", "Buff", "HasReservation", "OngoingSkill", "Persistent"],
            spiritReservation: 30,
            isMainGroup: true,
          }),
          makeDetail(2, "Spark", {
            skillId: "SparkPlayer",
            skillTypes: ["Spell", "Projectile", "Hit", "Lightning"],
            spiritReservation: 0,
          }),
        ],
      },
      { pob2Version: "0.27.0", treeVersion: "1_0" },
    );

    const cal2 = await calibrateMainSocketGroupInShadow({
      worker: makeMockWorker(
        new Map<number, number>([
          [1, 10_000],
          [2, 20_000],
        ]),
      ),
      skills: mixedGroupSkills,
      currentStatsMap: { CombinedDPS: 10_000 },
      skillCatalogSource,
    });
    assert.equal(cal2.calibrated, false);
    assert.equal(cal2.selectedGroup, 1);
  });

  it("does not misclassify real active skills, minions, or meta triggers as utility and refuses to switch onto a utility group", async () => {
    const skills = attachVersionStamp(
      {
        ok: true as const,
        game: "poe2" as const,
        mainSocketGroup: 1,
        groups: [
          {
            enabled: true,
            gems: [
              {
                name: "Skeletal Arsonist Minion",
                skillId: "SummonSkeletalArsonistsPlayer",
                enabled: true,
                support: false,
              },
            ],
          },
          {
            enabled: true,
            gems: [{ name: "Fireball", skillId: "FireballPlayer", enabled: true, support: false }],
          },
          {
            enabled: true,
            gems: [
              {
                name: "Herald of Ash",
                skillId: "HeraldOfAshPlayer",
                enabled: true,
                support: false,
              },
            ],
          },
        ],
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [
          makeDetail(1, "Skeletal Arsonist Minion", {
            skillId: "SummonSkeletalArsonistsPlayer",
            skillTypes: ["Minion", "CreatesMinion", "HasReservation", "Persistent", "Fire"],
            spiritReservation: 90,
            isMainGroup: true,
          }),
          makeDetail(2, "Fireball", {
            skillId: "FireballPlayer",
            skillTypes: ["Spell", "Projectile", "Hit", "Fire"],
            spiritReservation: 0,
          }),
          makeDetail(3, "Herald of Ash", {
            skillId: "HeraldOfAshPlayer",
            skillTypes: ["Buff", "HasReservation", "Herald", "OngoingSkill", "Persistent", "Fire"],
            spiritReservation: 30,
          }),
        ],
      },
      { pob2Version: "0.27.0", treeVersion: "1_0" },
    );

    const worker = makeMockWorker(
      new Map<number, number>([
        [1, 10_000],
        [2, 25_000],
        [3, 500_000],
      ]),
    );
    const res = await calibrateMainSocketGroupInShadow({
      worker,
      skills,
      currentStatsMap: { CombinedDPS: 10_000 },
    });
    assert.equal(res.calibrated, false);
    assert.equal(res.selectedGroup, 1);
    assert.equal(res.selectedSkillName, "Skeletal Arsonist Minion");
  });
});

describe("extreme Invariant I1 XML canonicalization stability and tamper sensitivity", () => {
  const BASE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="93" className="Witch" ascendClassName="Infernalist" mainSocketGroup="6">
    <PlayerStat stat="CombinedDPS" value="5200.00"/>
    <PlayerStat stat="TotalEHP" value="48000"/>
  </Build>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="300,100,200">
      <Sockets>
        <Socket nodeId="200" itemId="2"/>
        <Socket nodeId="100" itemId="1"/>
      </Sockets>
    </Spec>
    <TimelessData searchList="" socketFilterDistance="0"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" includeInFullDPS="nil" mainActiveSkill="1" mainActiveSkillCalcs="nil">
        <Gem nameSpec="Storm Caster" level="20.0" quality="0" skillId="ByrnabasTornadoColdPlayer" statSetIndex="nil" statSetIndexCalcs="nil">
          <StatSetIndex grantedEffect="EffectB" index="2"/>
          <StatSetIndex grantedEffect="EffectA" index="1"/>
          <StatSetCalcsIndex grantedEffect="EffectB" index="2"/>
          <StatSetCalcsIndex grantedEffect="EffectA" index="1"/>
        </Gem>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Storm Wand
Attuned Wand
Implicits: 0
+50 to maximum Life
65% increased Spell Damage
    </Item>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet title="Default" id="1">
      <Input name="enemyIsBoss" string="Pinnacle"/>
      <Input name="enemyColdResist" number="-20.0"/>
      <Placeholder name="enemySpeed" number="700"/>
    </ConfigSet>
  </Config>
  <Notes>Safe note with out-of-range entity &#99999999; and &amp; ampersand</Notes>
</PathOfBuilding2>`;

  it("produces identical SHA-256 across equivalent attribute orders, quotes, CRLF whitespace, self-closing tags, Lua pairs order, node order, and float formats", () => {
    const equivalentVariant = [
      "<PathOfBuilding2>",
      '<Build mainSocketGroup="6" ascendClassName="Infernalist" className=\'Witch\' level="93">',
      '<PlayerStat value="48000" stat="TotalEHP"></PlayerStat>',
      '<PlayerStat value="5200" stat="CombinedDPS" />',
      "</Build>",
      '<Tree activeSpec="1">',
      '<Spec nodes="100,200,300" ascendClassId="1" classId="1" treeVersion="1_0">',
      "<Sockets>",
      '<Socket itemId="1" nodeId="100"></Socket>',
      '<Socket itemId="2" nodeId="200"/>',
      "</Sockets>",
      "</Spec>",
      '<TimelessData searchList=""></TimelessData>',
      "</Tree>",
      '<Skills activeSkillSet="1">',
      '<SkillSet id="1">',
      '<Skill mainActiveSkillCalcs="1" mainActiveSkill="1" includeInFullDPS="false" enabled="true">',
      '<Gem skillId="ByrnabasTornadoColdPlayer" quality="0" level="20" nameSpec="Storm Caster">',
      '<StatSetIndex index="1" grantedEffect="EffectA"/>',
      '<StatSetCalcsIndex index="1" grantedEffect="EffectA"></StatSetCalcsIndex>',
      '<StatSetIndex index="2" grantedEffect="EffectB" />',
      '<StatSetCalcsIndex index="2" grantedEffect="EffectB"/>',
      "</Gem>",
      "</Skill>",
      "</SkillSet>",
      "</Skills>",
      '<Items activeItemSet="1">',
      '<Item id="1">Rarity: RARE\r\nStorm Wand\r\nAttuned Wand\r\nImplicits: 0\r\n+50 to maximum Life\r\n65% increased Spell Damage</Item>',
      "</Items>",
      '<Config activeConfigSet="1">',
      '<ConfigSet id="1">',
      '<Placeholder number="700" name="enemySpeed"/>',
      '<Input number="-20" name="enemyColdResist"></Input>',
      '<Input string="Pinnacle" name="enemyIsBoss"/>',
      "</ConfigSet>",
      "</Config>",
      "<Notes>Safe note with out-of-range entity &#99999999; and &amp; ampersand</Notes>",
      "</PathOfBuilding2>",
    ].join("\r\n");

    assert.equal(
      sha256Hex(canonicalizePob2XmlForHash(BASE_XML)),
      sha256Hex(canonicalizePob2XmlForHash(equivalentVariant)),
    );
  });

  it("handles prototype-pollution attribute names safely without throwing", () => {
    const a = '<Root constructor="1" __proto__="2" toString="3"/>';
    const b = '<Root toString="3" __proto__="2" constructor="1"></Root>';
    assert.equal(
      sha256Hex(canonicalizePob2XmlForHash(a)),
      sha256Hex(canonicalizePob2XmlForHash(b)),
    );
    const c = '<Root constructor="9" __proto__="2" toString="3"/>';
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash(a)),
      sha256Hex(canonicalizePob2XmlForHash(c)),
    );
  });

  it("detects every real mutation to numeric values, item affixes, passive nodes, skill order, notes, or comments", () => {
    const baseHash = sha256Hex(canonicalizePob2XmlForHash(BASE_XML));

    const mutations: readonly [string, string][] = [
      ["gem level change", BASE_XML.replace('level="20.0"', 'level="21"')],
      ["non-nil statSetIndex", BASE_XML.replace('statSetIndex="nil"', 'statSetIndex="2"')],
      ["float value delta", BASE_XML.replace('value="5200.00"', 'value="5200.01"')],
      ["item affix edit", BASE_XML.replace("+50 to maximum Life", "+51 to maximum Life")],
      ["passive node change", BASE_XML.replace('nodes="300,100,200"', 'nodes="301,100,200"')],
      ["passive node removal", BASE_XML.replace('nodes="300,100,200"', 'nodes="100,200"')],
      ["config input value edit", BASE_XML.replace('number="-20.0"', 'number="-25"')],
      ["notes text edit", BASE_XML.replace("ampersand", "ampersand!")],
      ["comment drift", `${BASE_XML}\n<!-- drifted -->`],
    ];

    for (const [label, mutated] of mutations) {
      assert.notEqual(
        sha256Hex(canonicalizePob2XmlForHash(mutated)),
        baseHash,
        `Expected hash to change for mutation: ${label}`,
      );
    }

    // Skill / Gem ordering is semantically significant (mainSocketGroup indexes <Skill>)
    const skillOrderA =
      '<PathOfBuilding2><Skills><SkillSet id="1"><Skill enabled="true"><Gem nameSpec="Arc" level="20"/></Skill><Skill enabled="true"><Gem nameSpec="Spark" level="20"/></Skill></SkillSet></Skills></PathOfBuilding2>';
    const skillOrderB =
      '<PathOfBuilding2><Skills><SkillSet id="1"><Skill enabled="true"><Gem nameSpec="Spark" level="20"/></Skill><Skill enabled="true"><Gem nameSpec="Arc" level="20"/></Skill></SkillSet></Skills></PathOfBuilding2>';
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash(skillOrderA)),
      sha256Hex(canonicalizePob2XmlForHash(skillOrderB)),
    );
  });

  it("stays strictly linear on 20k malformed unclosed tags and nested quotes without stalling", () => {
    const malformedCases = [
      `<a x="${"<b x=".repeat(20_000)}`,
      `<a x="${"<b x=".repeat(20_000)}>`,
      `<a x="<b y='<c `.repeat(5_000),
      `${"<a x=\"<b y='<c ".repeat(5_000)}>`,
    ];
    for (const sample of malformedCases) {
      const t0 = performance.now();
      const canonical = canonicalizePob2XmlForHash(sample);
      const elapsedMs = performance.now() - t0;
      assert.ok(canonical.length > 0);
      assert.ok(
        elapsedMs < 250,
        `Expected malformed input (len=${sample.length}) to finish in linear time, took ${elapsedMs.toFixed(1)}ms`,
      );
    }
  });

  it("serializes 5,000-level deeply nested XML iteratively without stack overflow", () => {
    const depth = 5_000;
    const deepXml = `${"<a>".repeat(depth)}x${"</a>".repeat(depth)}`;
    const deepXmlVariant = `${"<a >".repeat(depth)}\n  x\n${"</a>".repeat(depth)}`;
    const deepXmlMutated = `${"<a>".repeat(depth)}y${"</a>".repeat(depth)}`;
    const canonical = canonicalizePob2XmlForHash(deepXml);
    assert.equal(canonical, deepXml);
    assert.equal(sha256Hex(canonical), sha256Hex(canonicalizePob2XmlForHash(deepXmlVariant)));
    assert.notEqual(sha256Hex(canonical), sha256Hex(canonicalizePob2XmlForHash(deepXmlMutated)));
  });

  it("preserves trailing content after unclosed processing instructions or closing tags so tail mutations still change SHA-256", () => {
    const unclosedPiA =
      '<PathOfBuilding2><?xml version="1.0"<Item id="1">+50 Life</Item></PathOfBuilding2>';
    const unclosedPiB =
      '<PathOfBuilding2><?xml version="1.0"<Item id="1">+51 Life</Item></PathOfBuilding2>';
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash(unclosedPiA)),
      sha256Hex(canonicalizePob2XmlForHash(unclosedPiB)),
    );

    const unclosedCloseA =
      '<PathOfBuilding2></Broken<Item id="1">+50 Life</Item></PathOfBuilding2>';
    const unclosedCloseB =
      '<PathOfBuilding2></Broken<Item id="1">+51 Life</Item></PathOfBuilding2>';
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash(unclosedCloseA)),
      sha256Hex(canonicalizePob2XmlForHash(unclosedCloseB)),
    );

    const eofUnclosedPiA = "<Root><?unclosed tailA";
    const eofUnclosedPiB = "<Root><?unclosed tailB";
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash(eofUnclosedPiA)),
      sha256Hex(canonicalizePob2XmlForHash(eofUnclosedPiB)),
    );

    const eofUnclosedCloseA = "<Root></unclosed tailA";
    const eofUnclosedCloseB = "<Root></unclosed tailB";
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash(eofUnclosedCloseA)),
      sha256Hex(canonicalizePob2XmlForHash(eofUnclosedCloseB)),
    );
  });

  it("rejects extra, mismatched, and missing closing tags so corrupted XML never hashes equal to valid XML", () => {
    // Extra closing tag (and stack underflow)
    const validBuild = "<Build><Skills/></Build>";
    const extraClose = "<Build><Skills/></Gem></Build>";
    const underflowClose = "</Gem><Build><Skills/></Build>";
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash(extraClose)),
      sha256Hex(canonicalizePob2XmlForHash(validBuild)),
    );
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash(underflowClose)),
      sha256Hex(canonicalizePob2XmlForHash(validBuild)),
    );

    // Mismatched closing tag
    const validNested = "<A><B/></A>";
    const mismatchedClose = "<A><B></A>";
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash(mismatchedClose)),
      sha256Hex(canonicalizePob2XmlForHash(validNested)),
    );

    // Missing closing tag at EOF
    const missingOuterClose = "<A><B></B>";
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash(missingOuterClose)),
      sha256Hex(canonicalizePob2XmlForHash(validNested)),
    );
  });

  it("decodes valid XML entities immediately following a bare ampersand within 12 chars", () => {
    const rawAttrA = '<Notes text="a & b &lt; c"/>';
    const rawAttrB = '<Notes text="a &amp; b &lt; c"></Notes>';
    assert.equal(canonicalizePob2XmlForHash(rawAttrA), '<Notes text="a &amp; b &lt; c"/>');
    assert.equal(
      sha256Hex(canonicalizePob2XmlForHash(rawAttrA)),
      sha256Hex(canonicalizePob2XmlForHash(rawAttrB)),
    );

    const rawTextA = "<Notes>a & b &lt; c</Notes>";
    const rawTextB = "<Notes>a &amp; b &lt; c</Notes>";
    assert.equal(canonicalizePob2XmlForHash(rawTextA), "<Notes>a &amp; b &lt; c</Notes>");
    assert.equal(
      sha256Hex(canonicalizePob2XmlForHash(rawTextA)),
      sha256Hex(canonicalizePob2XmlForHash(rawTextB)),
    );
  });
});

describe("extreme live PoB2 engine Arctic Armour auto-calibration", {
  skip: LIVE_ENGINE_DIR.length === 0,
}, () => {
  it("skips Arctic Armour via live PoB2 skillTypes metadata and locks onto the real active output group", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-calibrate-live-"));
    const runtimeDir = path.join(tmpDir, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });
    const assets = locatePoe2Assets({});
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      assetsDir: assets.assetsRoot,
      luaDir: assets.luaDir,
      dataDir: assets.dataDir,
    });

    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true);

      const buildXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="91" targetVersion="0_1" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="2"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes=""/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" label="Active Main">
        <Gem nameSpec="Arc" skillId="ArcPlayer" enabled="true" level="20" quality="20"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Arctic Defensive">
        <Gem nameSpec="Arctic Armour" skillId="ArcticArmourPlayer" enabled="true" level="18" quality="0"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Storm Wand
Attuned Wand
Quality: 20
Implicits: 0
65% increased Spell Damage
+2 to Level of all Lightning Spell Skills
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

      await client.call("import_code", { code: xmlToShareCode(buildXml), mode: "replace" }, 30_000);
      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });
      const skills = await inspectSkillGroups(worker, {
        full: false,
        engineDir: LIVE_ENGINE_DIR,
      });
      const arcticDetail = skills.activeSkillDetails.find(
        (d) => d.skillId === "ArcticArmourPlayer",
      );
      assert.ok(arcticDetail !== undefined, "Expected live activeSkillDetails for Arctic Armour");
      assert.equal(
        isUtilitySkillMetadata(arcticDetail.skillTypes ?? [], arcticDetail.spiritReservation),
        true,
      );

      const statsPayload = await worker.call("get_stats", {}, 15_000);
      const rawStats = isRecord(statsPayload.stats) ? statsPayload.stats : statsPayload;
      const cal = await calibrateMainSocketGroupInShadow({
        worker,
        skills,
        currentStatsMap: rawStats,
      });
      assert.equal(cal.calibrated, true);
      assert.equal(cal.originalGroup, 2);
      assert.equal(cal.selectedGroup, 1);
      assert.equal(cal.originalSkillName, "Arctic Armour");
      assert.equal(cal.selectedSkillName, "Arc");
      assert.ok(cal.selectedDps > cal.originalDps);
    } finally {
      await client.close().catch(() => undefined);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
