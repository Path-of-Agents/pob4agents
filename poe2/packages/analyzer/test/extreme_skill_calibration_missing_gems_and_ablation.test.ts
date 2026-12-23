// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ablateItemAffixes,
  createBridgeClientWorkerAdapter,
  diagnoseBuild,
  generateItemAblationVariants,
  inspectSkillGroups,
  runExtremePipeline,
  triageRedTextProbe,
} from "@pob4agents/analyzer";
import { xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { ExtremeOutputSchema } from "@pob4agents/schema";
import { calibrateMainSocketGroupInShadow } from "../src/extreme/p1_skill_calibrate.js";
import {
  detectEngineMissingGemsFull,
  extractSkillIntervalMetadataFromEngine,
} from "../src/extreme/p1_skill_probe.js";
import { mineSupportCandidatesWithCap } from "../src/extreme/p3_mining_helpers.js";
import { writeExtremeArtifacts } from "../src/extreme/p6_report.js";
import { attachVersionStamp } from "../src/version_stamp.js";

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function engineSkillStatSet1HasBaseFlag(
  engineDir: string,
  relSkillFile: string,
  skillId: string,
  flagName: string,
): boolean {
  const fullPath = path.join(engineDir, "PoE2", "Data", "Skills", relSkillFile);
  if (!fs.existsSync(fullPath)) {
    return false;
  }
  const src = fs.readFileSync(fullPath, "utf8");
  const marker = `skills["${skillId}"]`;
  const start = src.indexOf(marker);
  if (start < 0) {
    return false;
  }
  const nextSkillIdx = src.indexOf('\nskills["', start + marker.length);
  const skillBlock = nextSkillIdx > start ? src.slice(start, nextSkillIdx) : src.slice(start);
  const statSetsIdx = skillBlock.indexOf("statSets = {");
  if (statSetsIdx < 0) {
    return false;
  }
  const statSet1Idx = skillBlock.indexOf("[1] = {", statSetsIdx);
  if (statSet1Idx < 0) {
    return false;
  }
  const statSet2Idx = skillBlock.indexOf("\t\t[2] = {", statSet1Idx);
  const statSet1Block =
    statSet2Idx > statSet1Idx
      ? skillBlock.slice(statSet1Idx, statSet2Idx)
      : skillBlock.slice(statSet1Idx);
  const bfMatch = /baseFlags\s*=\s*\{([^}]*)\}/.exec(statSet1Block);
  if (bfMatch === null || bfMatch[1] === undefined) {
    return false;
  }
  return new RegExp(`\\b${flagName}\\s*=\\s*true\\b`).test(bfMatch[1]);
}

function engineCalcActiveSkillDerivesFlag(engineDir: string, flagName: string): boolean {
  const calcPath = path.join(engineDir, "PoE2", "Modules", "CalcActiveSkill.lua");
  if (!fs.existsSync(calcPath)) {
    return false;
  }
  const src = fs.readFileSync(calcPath, "utf8");
  const cap = flagName.charAt(0).toUpperCase() + flagName.slice(1);
  return (
    new RegExp(`skillFlags\\.${flagName}\\s*=[^\\n]*SkillType\\.${cap}\\b`).test(src) ||
    new RegExp(`SkillType\\.${cap}\\b[\\s\\S]{0,160}skillFlags\\.${flagName}\\s*=\\s*true`).test(
      src,
    )
  );
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

describe("extreme other.lua skill scanner, Storm Caster gate priority, interval metadata, and homogeneous rune ablation", () => {
  it("indexes Data/Skills/other.lua and exempts default attacks so engineMissingGems has zero false positives and base XML stays untouched", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skills-scan-"));
    try {
      const skillsDir = path.join(tmpRoot, "PoE2", "Data", "Skills");
      fs.mkdirSync(skillsDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillsDir, "other.lua"),
        [
          'skills["ByrnabasTornadoLightningPlayer"] = {',
          '  name = "Storm Caster",',
          "  statSets = { [1] = { constantStats = {",
          '    { "base_skill_effect_duration", 6000 },',
          '    { "archon_of_chayula_tornado_attack_interval_ms", 200 },',
          "  } } }",
          "}",
          'skills["ByrnabasLightningPlayer"] = {',
          '  name = "Storm Caster",',
          "  statSets = { [1] = { constantStats = {",
          '    { "skill_desired_amount_override", 1 },',
          "  } } }",
          "}",
          'skills["TriggeredThunderousImpactPlayer"] = { name = "Thunderous Impact" }',
          'skills["FrostflameReservationPlayer"] = { name = "Frostflame" }',
          'skills["PyromanticPactPlayer"] = { name = "Pyromantic Pact" }',
          'skills["ShieldBlockPlayer"] = { name = "Raise Shield" }',
        ].join("\n"),
        "utf8",
      );

      const skillsResult = attachVersionStamp(
        {
          ok: true as const,
          game: "poe2" as const,
          mainSocketGroup: 1,
          groups: [
            {
              enabled: true,
              source: "Item:11:Byrnabas",
              gems: [
                {
                  name: "Storm Caster",
                  nameSpec: "Storm Caster",
                  skillId: "ByrnabasTornadoLightningPlayer",
                  enabled: true,
                  support: false,
                },
              ],
            },
            {
              enabled: true,
              source: "Item:8:Thunderstep",
              gems: [
                {
                  name: "Thunderous Impact",
                  nameSpec: "Thunderous Impact",
                  skillId: "TriggeredThunderousImpactPlayer",
                  enabled: true,
                  support: false,
                },
                {
                  name: "Frostflame",
                  nameSpec: "Frostflame",
                  skillId: "FrostflameReservationPlayer",
                  enabled: true,
                  support: false,
                },
                {
                  name: "Pyromantic Pact",
                  nameSpec: "Pyromantic Pact",
                  skillId: "PyromanticPactPlayer",
                  enabled: true,
                  support: false,
                },
                {
                  name: "Raise Shield",
                  nameSpec: "Raise Shield",
                  skillId: "ShieldBlockPlayer",
                  enabled: true,
                  support: false,
                },
              ],
            },
            {
              enabled: true,
              source: "Default Attack",
              gems: [
                {
                  name: "Mace Strike",
                  nameSpec: "Mace Strike",
                  skillId: "MeleeMaceMacePlayer",
                  gemId: "Metadata/Items/Gem/SkillGemPlayerDefaultMaceMace",
                  enabled: true,
                  support: false,
                },
                {
                  name: "Dagger Stab",
                  nameSpec: "Dagger Stab",
                  skillId: "MeleeDaggerPlayer",
                  gemId: "Metadata/Items/Gem/SkillGemPlayerDefaultDagger",
                  enabled: true,
                  support: false,
                },
              ],
            },
          ],
          skillWeaponSets: [],
          activeSkillSetId: 1,
          skillSets: [],
          activeSkillDetails: [],
        },
        { pob2Version: "0.26.0", treeVersion: "1_0" },
      );

      const missing = detectEngineMissingGemsFull(skillsResult, tmpRoot);
      assert.deepEqual(missing, []);

      const intervalMeta = extractSkillIntervalMetadataFromEngine({
        engineDir: tmpRoot,
        skillId: "ByrnabasTornadoLightningPlayer",
        skillName: "Storm Caster",
        equippedItems: [
          {
            slot: "Belt",
            item: {},
            raw: "Rarity: UNIQUE\nByrnabas\nWide Belt\nStorm Skills have +1 to Limit",
            baseName: "Wide Belt",
            itemType: "Belt",
          },
        ],
      });
      assert.deepEqual(intervalMeta, {
        durationSec: 6,
        spawnIntervalSec: 0.2,
        activeLimit: 2,
      });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("keeps extreme-base.xml and every extreme-cand-*.xml lossless when a missing gem shares its name with a valid gem", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-export-lossless-"));
    try {
      const outDir = path.join(tmpRoot, "out");
      const baseXml = [
        '<PathOfBuilding2><Skills><SkillSet id="1">',
        '<Skill enabled="true"><Gem nameSpec="Storm Caster" skillId="MissingCustomStormPlayer"/></Skill>',
        '<Skill enabled="true"><Gem nameSpec="Storm Caster" skillId="ByrnabasTornadoLightningPlayer"/></Skill>',
        "</SkillSet></Skills><Notes></Notes></PathOfBuilding2>",
      ].join("");
      const written = writeExtremeArtifacts({
        outDir,
        baseXml,
        shadowXml: baseXml,
        tiers: [
          {
            tier: "budget",
            selectedCandidates: [],
            stackedDeltaDpsPct: 0,
            stackedDeltaEhpPct: 0,
            hardFloorsMet: true,
            cliffRemediationNotes: [],
            roundCount: 1,
            converged: true,
          },
          {
            tier: "balanced",
            selectedCandidates: [],
            stackedDeltaDpsPct: 0,
            stackedDeltaEhpPct: 0,
            hardFloorsMet: true,
            cliffRemediationNotes: [],
            roundCount: 1,
            converged: true,
          },
        ],
        tierXmlByTier: new Map([
          ["budget", baseXml],
          ["balanced", baseXml],
        ]),
        vetoLedger: [],
        replayLines: ["# replay"],
        missingGems: [
          {
            gemName: "Storm Caster",
            groupIndex: 1,
            role: "active",
            fallbackPlaceholder: "Arc",
            reason: "synthetic test missing gem",
          },
        ],
      });
      const baseDisk = fs.readFileSync(written.artifacts.baseXmlPath, "utf8");
      assert.ok(baseDisk.includes('nameSpec="Storm Caster"'));
      assert.equal(baseDisk.includes('nameSpec="Arc"'), false);
      assert.equal(written.exportPlaceholders.length, 1);
      assert.equal(written.exportPlaceholders[0]?.originalGemName, "Storm Caster");
      for (const tier of written.tiersWithPaths) {
        const candDisk = fs.readFileSync(tier.exportXmlPath ?? "", "utf8");
        assert.equal(candDisk.includes('nameSpec="Arc"'), false);
        assert.equal((candDisk.match(/nameSpec="Storm Caster"/g) ?? []).length, 2);
        assert.ok(candDisk.includes('skillId="ByrnabasTornadoLightningPlayer"'));
        assert.ok(candDisk.includes("[pob2 extreme missing-gem]"));
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("prioritizes main-group unsimulated skills like Storm Caster ahead of secondary skills in RED_TEXT_CORE_CAP", () => {
    const audit = triageRedTextProbe({
      activeWeaponSet: 1,
      passives: [
        {
          nodeId: 16498,
          dn: "Indomitable Will",
          nodeType: "Keystone",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Modifiers which add a percentage of maximum Energy Shield to your Stun or Ailment Threshold add a percentage of maximum Mana instead",
        },
      ],
      unsimulatedSkills: [
        {
          severity: "core",
          issue: "missing_base_flags",
          skillName: "Ice Fragments",
          isMainGroup: false,
          reason: "Ice Fragments statSet.baseFlags missing: spell, area.",
        },
        {
          severity: "core",
          issue: "missing_base_flags",
          skillName: "Shard of Winter",
          isMainGroup: false,
          reason: "Shard of Winter [Impact] statSet.baseFlags missing: spell, area.",
        },
        {
          severity: "core",
          issue: "missing_base_flags",
          skillName: "Storm Caster",
          isMainGroup: true,
          reason: "Storm Caster statSet.baseFlags missing: spell, area.",
        },
      ],
    });
    assert.equal(audit.coreSuspects.length, 3);
    assert.equal(audit.coreSuspects[0]?.sourceName, "Storm Caster");
    assert.ok(audit.coreSuspects.some((s) => s.sourceName === "Indomitable Will"));
  });

  it("strips all 4 identical Greater Iron Rune headers when ablating merged Body Armour {enchant}{rune} line", () => {
    const chestRaw = [
      "Rarity: RARE",
      "Evasion Vest",
      "Slipstrike Vest",
      "Evasion: 2483",
      "Quality: 20",
      "Sockets: S S S S",
      "Rune: Greater Iron Rune",
      "Rune: Greater Iron Rune",
      "Rune: Greater Iron Rune",
      "Rune: Greater Iron Rune",
      "LevelReq: 70",
      "Implicits: 3",
      "{enchant}{rune}72% increased Armour, Evasion and Energy Shield",
      "{enchant}{rune}Bonded: +80 to maximum Life",
      "{enchant}{rune}Bonded: +80 to maximum Mana",
      "105% increased Evasion Rating",
      "+177 to maximum Life",
    ].join("\n");

    const variants = generateItemAblationVariants(chestRaw, true);
    const primaryRuneVar = variants.find((v) =>
      v.lineText.includes("72% increased Armour, Evasion and Energy Shield"),
    );
    assert.ok(primaryRuneVar !== undefined);
    assert.equal(primaryRuneVar.warning, undefined);
    assert.equal(primaryRuneVar.ablatedRaw.includes("Rune: Greater Iron Rune"), false);
    assert.ok(primaryRuneVar.ablatedRaw.includes("Implicits: 2"));
    assert.ok(primaryRuneVar.ablatedRaw.includes("{enchant}{rune}Bonded: +80 to maximum Life"));

    // Homogeneous 2x headers + 2 {enchant}{rune} lines (primary + Bonded) must ALSO strip BOTH
    // identical headers rather than falling into the 1:1 distinct-rune branch and leaving 1 behind.
    const twoHeaderTwoModRaw = [
      "Rarity: RARE",
      "Twin Rune Vest",
      "Slipstrike Vest",
      "Sockets: S S",
      "Rune: Greater Iron Rune",
      "Rune: Greater Iron Rune",
      "Implicits: 2",
      "{enchant}{rune}36% increased Armour, Evasion and Energy Shield",
      "{enchant}{rune}Bonded: +40 to maximum Life",
      "+120 to maximum Life",
    ].join("\n");
    const twoVars = generateItemAblationVariants(twoHeaderTwoModRaw, true);
    const twoPrimary = twoVars.find((v) =>
      v.lineText.includes("36% increased Armour, Evasion and Energy Shield"),
    );
    assert.ok(twoPrimary !== undefined);
    assert.equal(twoPrimary.warning, undefined);
    assert.equal(twoPrimary.ablatedRaw.includes("Rune: Greater Iron Rune"), false);
  });

  it("auto-calibrates low-DPS Shroud mainSocketGroup to Thunderous Impact and records Leap Slam APS", async () => {
    let activeGroup = 2;
    const mockWorker = {
      slotName: "main",
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 1,
      getCaps: () => ({}),
      lastGoodCode: "",
      async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
        if (method === "set_build_field" && params.field === "mainSocketGroup") {
          activeGroup = Number(params.value ?? 1);
          return { ok: true };
        }
        if (method === "get_stats") {
          if (activeGroup === 1) {
            return { stats: { CombinedDPS: 265_000, AverageDamage: 96_000, Speed: 2.73 } };
          }
          if (activeGroup === 2) {
            return { stats: { CombinedDPS: 74, AverageDamage: 270, Speed: 0.27 } };
          }
          return { stats: { CombinedDPS: 1337, AverageDamage: 1337, Speed: 1.542 } };
        }
        return {};
      },
    };
    const skills = attachVersionStamp(
      {
        ok: true as const,
        game: "poe2" as const,
        mainSocketGroup: 2,
        groups: [
          {
            enabled: true,
            source: "Item:8:Thunderstep",
            gems: [{ name: "Thunderous Impact", enabled: true, support: false }],
          },
          {
            enabled: true,
            gems: [{ name: "Shroud", enabled: true, support: false }],
          },
          {
            enabled: true,
            gems: [{ name: "Leap Slam", enabled: true, support: false }],
          },
        ],
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [],
      },
      { pob2Version: "0.26.0", treeVersion: "1_0" },
    );

    const cal = await calibrateMainSocketGroupInShadow({
      worker: mockWorker,
      skills,
      currentStatsMap: { CombinedDPS: 74 },
    });
    assert.equal(cal.calibrated, true);
    assert.equal(cal.selectedGroup, 1);
    assert.equal(cal.selectedSkillName, "Thunderous Impact");
    assert.equal(cal.groupSpeedByName.get("leap slam"), 1.542);
    assert.ok(cal.warning?.includes("Auto-calibrated target main skill"));
  });

  it("restores mainSocketGroup in finally when get_stats fails and throws BridgeError if restore fails", async () => {
    const skills = attachVersionStamp(
      {
        ok: true as const,
        game: "poe2" as const,
        mainSocketGroup: 2,
        groups: [
          { enabled: true, gems: [{ name: "Thunderous Impact", enabled: true, support: false }] },
          { enabled: true, gems: [{ name: "Shroud", enabled: true, support: false }] },
        ],
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [],
      },
      { pob2Version: "0.26.0", treeVersion: "1_0" },
    );

    // Case 1: get_stats throws after switching to group 1 -> finally restores group 2 cleanly
    const calls1: number[] = [];
    const worker1 = {
      slotName: "main",
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 1,
      getCaps: () => ({}),
      lastGoodCode: "",
      async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
        if (method === "set_build_field" && params.field === "mainSocketGroup") {
          calls1.push(Number(params.value ?? 0));
          return { ok: true };
        }
        if (method === "get_stats") {
          throw new Error("simulated get_stats failure");
        }
        return {};
      },
    };
    const res1 = await calibrateMainSocketGroupInShadow({
      worker: worker1,
      skills,
      currentStatsMap: { CombinedDPS: 74 },
    });
    assert.equal(res1.selectedGroup, 2);
    assert.deepEqual(calls1, [1, 2]);

    // Case 2: restore set_build_field fails -> must reject loudly instead of leaving dirty daemon
    let setCount = 0;
    const worker2 = {
      ...worker1,
      async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
        if (method === "set_build_field" && params.field === "mainSocketGroup") {
          setCount += 1;
          if (setCount >= 2) {
            throw new Error("simulated restore failure");
          }
          return { ok: true };
        }
        if (method === "get_stats") {
          throw new Error("simulated get_stats failure");
        }
        return {};
      },
    };
    await assert.rejects(
      () =>
        calibrateMainSocketGroupInShadow({
          worker: worker2,
          skills,
          currentStatsMap: { CombinedDPS: 74 },
        }),
      /Failed to set mainSocketGroup=2/,
    );
  });

  it("throws BridgeError and skips rank_supports when support probe fails to re-enable a gem", async () => {
    let rankSupportsCalled = false;
    const worker = {
      slotName: "main",
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 1,
      getCaps: () => ({ supportRankKernel: true }),
      lastGoodCode: "",
      async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
        if (method === "set_gem") {
          if (params.enabled === true) {
            throw new Error("simulated set_gem restore error");
          }
          return { ok: true };
        }
        if (method === "get_stats") {
          return { stats: { CombinedDPS: 1000, TotalEHP: 10000 } };
        }
        if (method === "rank_supports") {
          rankSupportsCalled = true;
          return { results: [] };
        }
        return {};
      },
    };
    const fakeP1: Parameters<typeof mineSupportCandidatesWithCap>[1] = {
      selectedMainSocketGroup: 1,
      skills: attachVersionStamp(
        {
          ok: true as const,
          game: "poe2" as const,
          mainSocketGroup: 1,
          groups: [
            {
              enabled: true,
              gems: [
                { name: "Storm Caster", enabled: true, support: false },
                { name: "Support A", enabled: true, support: true },
                { name: "Support B", enabled: true, support: true },
                { name: "Support C", enabled: true, support: true },
                { name: "Support D", enabled: true, support: true },
                { name: "Support E", enabled: true, support: true },
              ],
            },
          ],
          skillWeaponSets: [],
          activeSkillSetId: 1,
          skillSets: [],
          activeSkillDetails: [],
        },
        { pob2Version: "0.26.0", treeVersion: "1_0" },
      ),
      baseline: {
        level: 90,
        className: "Witch",
        ascendClassName: "Infernalist",
        selectedMainSocketGroup: 1,
        dps: 2000,
        ehp: 10000,
        life: 2000,
        energyShield: 2000,
        mana: 1000,
        spiritUnreserved: 50,
        hardFloorsMet: true,
        maxWeaponSets: 2,
        lockedBridgeNodeIds: [],
        buildProfileTags: ["Spell"],
        verisiumAnvilAlerts: [],
      },
    };
    await assert.rejects(
      () =>
        mineSupportCandidatesWithCap(
          worker,
          fakeP1,
          [],
          { maxSeconds: 30, elapsedSecondsFn: () => 0 },
          new Set<string>(),
          [],
        ),
      /Failed to re-enable support gem/,
    );
    assert.equal(rankSupportsCalled, false);
  });
});

describe("extreme live PoB2 engine regression for Storm Caster, 5-support replace mode, and Body Armour rune ablation", {
  skip: LIVE_ENGINE_DIR.length === 0,
}, () => {
  it("catches Storm Caster missing baseFlags, aligns triggerModel to other.lua, replaces 5-support cap in-place, vetoes Controlled Destruction on Crit, and computes non-zero Body Armour rune ablation", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-live-reg-"));
    const runtimeDir = path.join(tmpDir, "runtime");
    const outDir = path.join(tmpDir, "out");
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
      await client.start();
      const stormBuildXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="91" targetVersion="0_1" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes=""/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" slot="Belt" source="Item:1:Byrnabas, Wide Belt">
        <Gem nameSpec="Storm Caster" skillId="ByrnabasTornadoLightningPlayer" gemId="Metadata/Items/Gems/SkillGemByrnabasTornadoLightning" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Lundara&apos;s Gale" skillId="SupportLundarasGalePlayer" gemId="Metadata/Items/Gem/SupportGemLundarasGale" level="1" quality="0" enabled="true"/>
        <Gem nameSpec="Projectile Acceleration" skillId="SupportProjectileAccelerationPlayer" gemId="Metadata/Items/Gems/SupportGemAcceleration" level="1" quality="0" enabled="true"/>
        <Gem nameSpec="Execute III" skillId="SupportExecutePlayerThree" gemId="Metadata/Items/Gems/SupportGemExecuteThree" level="1" quality="0" enabled="true"/>
        <Gem nameSpec="Zenith II" skillId="SupportZenithPlayerTwo" gemId="Metadata/Items/Gem/SupportGemZenithTwo" level="1" quality="0" enabled="true"/>
        <Gem nameSpec="Sione&apos;s Temper" skillId="SupportWildshardsPlayerThree" gemId="Metadata/Items/Gem/SupportGemWildshardsThree" level="1" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: UNIQUE
Byrnabas
Wide Belt
LevelReq: 14
Implicits: 1
Grants Skill: Level 20 Storm Caster
Storm Skills have +1 to Limit
Cannot be Shocked
</Item>
    <Item id="2">Rarity: RARE
Slipstrike Vest
Slipstrike Vest
Evasion: 2000
Quality: 20
Sockets: S S S S
Rune: Greater Iron Rune
Rune: Greater Iron Rune
Rune: Greater Iron Rune
Rune: Greater Iron Rune
LevelReq: 70
Implicits: 3
{enchant}{rune}72% increased Armour, Evasion and Energy Shield
{enchant}{rune}Bonded: +80 to maximum Life
{enchant}{rune}Bonded: +80 to maximum Mana
100% increased Evasion Rating
+150 to maximum Life
</Item>
    <ItemSet id="1">
      <Slot name="Belt" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input boolean="true" name="conditionCritRecently"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

      const code = xmlToShareCode(stormBuildXml);
      await client.call("import_code", { code, mode: "replace" }, 30_000);
      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });
      worker.lastGoodCode = code;

      // Guard fixture fidelity across PoB2 versions: Byrnabas must stay on Lightning Storm Caster
      // with all 5 supports intact (not replaced by an empty Cold variant group).
      const loadedSkills = await inspectSkillGroups(worker);
      const firstGroupGems = Array.isArray(loadedSkills.groups[0]?.gems)
        ? loadedSkills.groups[0].gems
        : [];
      assert.equal(
        firstGroupGems.length,
        6,
        `Expected 1 active + 5 supports in SkillGroup#1, got ${JSON.stringify(loadedSkills.groups)}`,
      );

      // 1. Red-text probe: match installed engine's actual baseFlags status (catches missing flags on
      //    v0.26.0 with Storm Caster ranked #1, and cleanly self-retires on v0.27.0+ once upstream fills baseFlags).
      const stormHasSpellFlag =
        engineSkillStatSet1HasBaseFlag(
          LIVE_ENGINE_DIR,
          "other.lua",
          "ByrnabasTornadoLightningPlayer",
          "spell",
        ) || engineCalcActiveSkillDerivesFlag(LIVE_ENGINE_DIR, "spell");
      const stormHasAreaFlag =
        engineSkillStatSet1HasBaseFlag(
          LIVE_ENGINE_DIR,
          "other.lua",
          "ByrnabasTornadoLightningPlayer",
          "area",
        ) || engineCalcActiveSkillDerivesFlag(LIVE_ENGINE_DIR, "area");
      const diag = await diagnoseBuild(worker, {
        engineDir: LIVE_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
      });
      const stormMissingSuspect = diag.audit.unsupportedMods.coreSuspects.find(
        (s) => s.sourceName === "Storm Caster" && s.line.includes("missing_base_flags"),
      );
      if (!stormHasSpellFlag || !stormHasAreaFlag) {
        assert.ok(
          stormMissingSuspect !== undefined,
          JSON.stringify(diag.audit.unsupportedMods.coreSuspects),
        );
        assert.equal(diag.audit.unsupportedMods.coreSuspects[0]?.sourceName, "Storm Caster");
      } else {
        assert.equal(
          stormMissingSuspect,
          undefined,
          `Expected self-retirement when upstream fills baseFlags, got: ${JSON.stringify(stormMissingSuspect)}`,
        );
      }

      // 2. Body Armour 4x Greater Iron Rune ablation yields real non-zero EHP delta
      const abl = await ablateItemAffixes(worker, { slot: "Body Armour" });
      const runeRow = abl.ablations.find((r) =>
        r.affixLine.includes("72% increased Armour, Evasion and Energy Shield"),
      );
      assert.ok(runeRow !== undefined);
      assert.ok(
        runeRow.marginalEhpPct > 1,
        `Expected non-zero EHP ablation on 4x Greater Iron Rune, got ${runeRow.marginalEhpPct}%`,
      );

      // 3. Extreme pipeline aligns triggerModel, zero false missing gems, replaces in-place (<= 6 gems), vetoes Controlled Destruction
      const out = await runExtremePipeline(worker, {
        targetSlot: "main",
        profile: "budget",
        chaosFloor: 75,
        maxRounds: 1,
        maxSeconds: 90,
        outDir,
        offline: true,
        autonomous: true,
        engineDir: LIVE_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
      });
      const parsed = ExtremeOutputSchema.parse(out);
      assert.equal(parsed.engineMissingGems.length, 0);
      assert.equal(parsed.exportPlaceholders.length, 0);
      assert.equal(parsed.triggerModel.kind, "interval_duration_cap");
      assert.ok(
        parsed.triggerModel.durationSec !== undefined &&
          Math.abs(parsed.triggerModel.durationSec - 6) <= 0.033,
        `Expected computed duration within 1 server tick (33ms) of 6s, got ${String(parsed.triggerModel.durationSec)}`,
      );
      assert.equal(parsed.triggerModel.spawnIntervalSec, 0.2);
      assert.equal(parsed.triggerModel.activeLimit, 2);
      assert.equal(parsed.baseline.verisiumAnvilAlerts.length, 0);

      // Controlled Destruction must be vetoed on Crit build
      assert.ok(
        parsed.vetoLedger.some(
          (v) =>
            v.gateId === "G2_TAG_LOCK" &&
            v.candidateLabel.toLowerCase().includes("controlled destruction"),
        ),
        JSON.stringify(parsed.vetoLedger),
      );

      // Exported XML must have ZERO nameSpec="Arc" and <= 6 gems in SkillGroup#1
      const budgetTier = parsed.tiers[0];
      assert.ok(budgetTier !== undefined);
      const supCand = budgetTier.selectedCandidates.find((c) => c.kind === "support");
      assert.ok(supCand !== undefined);
      assert.ok(
        supCand.replaceSupportName !== undefined && supCand.targetSupportIndex !== undefined,
        "Full 5-support group must use replace mode with replaceSupportName/targetSupportIndex",
      );
      const candXml = fs.readFileSync(budgetTier.exportXmlPath ?? "", "utf8");
      assert.equal(candXml.includes('nameSpec="Arc"'), false);
      const skillMatch = /<Skill\b[^>]*>([\s\S]*?)<\/Skill>/i.exec(candXml);
      const gemTags = skillMatch?.[1]?.match(/<Gem\b/gi) ?? [];
      assert.ok(gemTags.length <= 6, `Expected <= 6 gems (no 7-link), got ${gemTags.length}`);
    } finally {
      await client.close().catch(() => undefined);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
