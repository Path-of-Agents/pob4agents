// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { type AnalyzerWorker, runExtremePipeline } from "@pob4agents/analyzer";
import { shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { getGameDataStore, querySupportsForward } from "@pob4agents/game-store";
import {
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  selectTierStackingCandidates,
} from "@pob4agents/solvers";
import {
  discoverEligiblePersistentBuffGroups,
  isPersistentSpiritBuffSkillMeta,
  mineZeroSpiritBuffSupportCandidatesLive,
  selectTopZeroSpiritBuffRows,
} from "../src/extreme/p3_buff_supports.js";
import { isZeroExtraSpiritSupportCandidate } from "../src/supports/rank_supports.js";
import type { RankedSupportCandidateRow } from "../src/supports/rank_supports_types.js";

function readParamField(params: unknown, key: string): unknown {
  if (typeof params !== "object" || params === null) {
    return undefined;
  }
  return Reflect.get(params, key);
}

function makeRankedRow(
  overrides: Partial<RankedSupportCandidateRow> & Pick<RankedSupportCandidateRow, "name">,
): RankedSupportCandidateRow {
  return {
    rank: 1,
    zhCn: "",
    zhTw: "",
    localizedName: overrides.name,
    gemId: `Metadata/Items/Gems/SupportGem${overrides.name.replace(/[^A-Za-z0-9]/g, "")}`,
    skillId: `Support${overrides.name.replace(/[^A-Za-z0-9]/g, "")}Player`,
    isLineage: false,
    level: 20,
    quality: 0,
    effective: true,
    dps: 105_000,
    dpsDelta: 5_000,
    dpsPct: 5,
    ehp: 50_000,
    ehpDelta: 0,
    ehpPct: 0,
    spiritDelta: 0,
    spiritUnreservedAfter: 30,
    spiritOverflow: false,
    manaCostAfter: 20,
    manaCostDelta: 0,
    supportedPartIndices: [1],
    supportsAllParts: true,
    obtainable: true,
    ...overrides,
  };
}

function createMinimalVetoContext(): Omit<ExtremeVetoContext, "targetTier"> {
  return {
    ascendancyName: "Stormweaver",
    triggerModel: {
      kind: "standard",
      skillName: "Arc",
      avgHit: 50_000,
      rawPanelDps: 100_000,
      modeledRealDps: 100_000,
      cappedByMinUseTime: false,
      notes: [],
    },
    overcapTarget: 15,
    chaosFloor: 75,
    hasRakiataInversion: false,
    hasLuckyAlready: false,
    hasRunicWard: false,
    hasKalandrasTouch: false,
  };
}

function createFakeLuaEngineFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-buff-sup-fixture-"));
  const dataDir = path.join(dir, "PoE2", "Data");
  const skillsDir = path.join(dataDir, "Skills");
  fs.mkdirSync(skillsDir, { recursive: true });

  const gemsLua = `return {
  ["Metadata/Items/Gems/SkillGemArc"] = {
    name = "Arc", grantedEffectId = "ArcPlayer", gemType = "Spell", naturalMaxLevel = 20,
    tags = { grants_active_skill = true, lightning = true, spell = true },
  },
  ["Metadata/Items/Gems/SkillGemArchmage"] = {
    name = "Archmage", grantedEffectId = "ArchmagePlayer", gemType = "Buff", naturalMaxLevel = 20,
    tags = { grants_active_skill = true, buff = true, persistent = true, lightning = true },
  },
  ["Metadata/Items/Gems/SkillGemElementalConflux"] = {
    name = "Elemental Conflux", grantedEffectId = "ElementalConfluxPlayer", gemType = "Buff", naturalMaxLevel = 20,
    tags = { grants_active_skill = true, buff = true, persistent = true, lightning = true, fire = true },
  },
  ["Metadata/Items/Gems/SupportGemLightningMastery"] = {
    name = "Lightning Mastery", grantedEffectId = "SupportLightningMasteryPlayer", gemType = "Support",
    gemFamily = "LightningMastery", Tier = 1, naturalMaxLevel = 1, tags = { support = true },
  },
  ["Metadata/Items/Gems/SupportGemDiallasDesire"] = {
    name = "Dialla's Desire", grantedEffectId = "SupportDiallasDesirePlayer", gemType = "Support",
    gemFamily = "DiallasDesire", isLineage = true, naturalMaxLevel = 1, tags = { support = true, lineage = true },
  },
  ["Metadata/Items/Gems/SupportGemFireMastery"] = {
    name = "Fire Mastery", grantedEffectId = "SupportFireMasteryPlayer", gemType = "Support",
    gemFamily = "FireMastery", Tier = 1, naturalMaxLevel = 1, tags = { support = true },
  },
  ["Metadata/Items/Gems/SupportGemClarity"] = {
    name = "Clarity I", grantedEffectId = "SupportClarityPlayer", gemType = "Support",
    gemFamily = "Clarity", Tier = 1, naturalMaxLevel = 1, tags = { support = true },
  },
  ["Metadata/Items/Gems/SupportGemMysticismTwo"] = {
    name = "Mysticism II", grantedEffectId = "SupportMysticismPlayerTwo", gemType = "Support",
    gemFamily = "Mysticism", Tier = 2, naturalMaxLevel = 1, tags = { support = true },
  },
  ["Metadata/Items/Gems/SupportGemHeightenedCurse"] = {
    name = "Heightened Curse", grantedEffectId = "SupportHeightenedCursePlayer", gemType = "Support",
    gemFamily = "HeightenedCurse", Tier = 2, naturalMaxLevel = 1, tags = { support = true },
  },
}
`;
  const skillsLua = `local skills = {}
skills["ArcPlayer"] = {
  name = "Arc",
  skillTypes = { [SkillType.Spell] = true, [SkillType.Lightning] = true, [SkillType.Hit] = true },
  levels = { [1] = { levelRequirement = 1 } },
}
skills["ArchmagePlayer"] = {
  name = "Archmage",
  skillTypes = { [SkillType.Persistent] = true, [SkillType.Buff] = true, [SkillType.HasReservation] = true, [SkillType.OngoingSkill] = true, [SkillType.Lightning] = true },
  levels = { [1] = { levelRequirement = 1, spiritReservationFlat = 100 } },
}
skills["ElementalConfluxPlayer"] = {
  name = "Elemental Conflux",
  skillTypes = { [SkillType.Persistent] = true, [SkillType.Buff] = true, [SkillType.HasReservation] = true, [SkillType.OngoingSkill] = true, [SkillType.Lightning] = true, [SkillType.Fire] = true },
  levels = { [1] = { levelRequirement = 1, spiritReservationFlat = 60 } },
}
skills["SupportLightningMasteryPlayer"] = {
  name = "Lightning Mastery", support = true,
  requireSkillTypes = { SkillType.Lightning }, excludeSkillTypes = {}, addSkillTypes = {},
  levels = { [1] = { levelRequirement = 0 } },
}
skills["SupportDiallasDesirePlayer"] = {
  name = "Dialla's Desire", support = true, isLineage = true,
  requireSkillTypes = {}, excludeSkillTypes = {}, addSkillTypes = {},
  levels = { [1] = { levelRequirement = 0, manaMultiplier = -10, reservationMultiplier = -10 } },
}
skills["SupportFireMasteryPlayer"] = {
  name = "Fire Mastery", support = true,
  requireSkillTypes = { SkillType.Fire }, excludeSkillTypes = {}, addSkillTypes = {},
  levels = { [1] = { levelRequirement = 0 } },
}
skills["SupportClarityPlayer"] = {
  name = "Clarity I", support = true,
  requireSkillTypes = { SkillType.Persistent, SkillType.Buff, SkillType.AND }, excludeSkillTypes = {}, addSkillTypes = {},
  levels = { [1] = { levelRequirement = 0, spiritReservationFlat = 10 } },
}
skills["SupportMysticismPlayerTwo"] = {
  name = "Mysticism II", support = true,
  requireSkillTypes = { SkillType.Persistent, SkillType.Buff, SkillType.AND }, excludeSkillTypes = {}, addSkillTypes = {},
  levels = { [1] = { levelRequirement = 0, spiritReservationFlat = 30 } },
}
skills["SupportHeightenedCursePlayer"] = {
  name = "Heightened Curse", support = true,
  requireSkillTypes = { SkillType.Persistent, SkillType.Buff, SkillType.AND }, excludeSkillTypes = {}, addSkillTypes = {},
  levels = { [1] = { levelRequirement = 0, reservationMultiplier = 40 } },
}
return skills
`;
  fs.writeFileSync(path.join(dataDir, "Gems.lua"), gemsLua, "utf8");
  fs.writeFileSync(path.join(skillsDir, "skills_fixture.lua"), skillsLua, "utf8");
  return dir;
}

describe("data-driven zero-spirit buff support filtering and discovery", () => {
  it("filters zero-extra-spirit supports strictly by spiritReservation and reservationMultiplier", () => {
    assert.equal(isZeroExtraSpiritSupportCandidate({}), true);
    assert.equal(
      isZeroExtraSpiritSupportCandidate({ spiritReservation: 0, reservationMultiplier: 0 }),
      true,
    );
    assert.equal(
      isZeroExtraSpiritSupportCandidate({ spiritReservation: 0, reservationMultiplier: -10 }),
      true,
    );
    assert.equal(isZeroExtraSpiritSupportCandidate({ spiritReservation: 10 }), false);
    assert.equal(isZeroExtraSpiritSupportCandidate({ spiritReservation: 30 }), false);
    assert.equal(isZeroExtraSpiritSupportCandidate({ reservationMultiplier: 10 }), false);
    assert.equal(isZeroExtraSpiritSupportCandidate({ reservationMultiplier: 40 }), false);
  });

  it("classifies persistent buff skills by metadata without a skill-name whitelist", () => {
    assert.equal(
      isPersistentSpiritBuffSkillMeta({
        skillTypes: ["Persistent", "Buff", "HasReservation", "OngoingSkill"],
        spiritReservation: 100,
      }),
      true,
    );
    assert.equal(isPersistentSpiritBuffSkillMeta({ skillTypes: ["Persistent", "Buff"] }), true);
    assert.equal(isPersistentSpiritBuffSkillMeta({ skillTypes: ["Spell", "Lightning"] }), false);
    assert.equal(
      isPersistentSpiritBuffSkillMeta({
        skillTypes: ["Persistent", "Buff"],
        spiritReservation: 30,
        cannotBeSupported: true,
      }),
      false,
    );
  });

  it("discovers open persistent buff groups while skipping main, disabled, clone, and full 6-link groups", () => {
    const groups = discoverEligiblePersistentBuffGroups({
      selectedMainSocketGroup: 1,
      skills: {
        groups: [
          {
            enabled: true,
            label: "Main Output",
            gems: [{ name: "Arc", enabled: true, support: false }],
          },
          {
            enabled: true,
            label: "Buff A",
            gems: [
              { name: "Archmage", enabled: true, support: false },
              { name: "Lightning Mastery", enabled: true, support: true },
            ],
          },
          {
            enabled: true,
            label: "Full 6-Link Buff",
            gems: [
              { name: "Arctic Armour", enabled: true, support: false },
              { name: "Support A", enabled: true, support: true },
              { name: "Support B", enabled: true, support: true },
              { name: "Support C", enabled: true, support: true },
              { name: "Support D", enabled: true, support: true },
              { name: "Support E", enabled: true, support: true },
            ],
          },
          {
            enabled: false,
            label: "Disabled Buff",
            gems: [{ name: "Elemental Conflux", enabled: true, support: false }],
          },
          {
            enabled: true,
            label: "Buff Clone (Supports)",
            gems: [{ name: "Mana Remnants", enabled: true, support: false }],
          },
          {
            enabled: true,
            label: "Custom Persistent Aura",
            gems: [
              {
                name: "Synthetic Unlisted Aura",
                enabled: true,
                support: false,
                skillTypes: ["Persistent", "Buff", "HasReservation"],
              },
            ],
          },
        ],
        activeSkillDetails: [
          {
            groupIndex: 1,
            gemIndex: 1,
            isMainGroup: true,
            name: "Arc",
            level: 20,
            gemQuality: 20,
            skillTypes: ["Spell", "Lightning"],
            inherentQualityStats: [],
            gemlingAltQualityStats: [],
            qualitySourceNote: "",
          },
          {
            groupIndex: 2,
            gemIndex: 1,
            isMainGroup: false,
            name: "Archmage",
            level: 20,
            gemQuality: 20,
            spiritReservation: 100,
            skillTypes: ["Persistent", "Buff", "HasReservation", "OngoingSkill"],
            inherentQualityStats: [],
            gemlingAltQualityStats: [],
            qualitySourceNote: "",
          },
          {
            groupIndex: 3,
            gemIndex: 1,
            isMainGroup: false,
            name: "Arctic Armour",
            level: 20,
            gemQuality: 20,
            spiritReservation: 30,
            skillTypes: ["Persistent", "Buff", "HasReservation"],
            inherentQualityStats: [],
            gemlingAltQualityStats: [],
            qualitySourceNote: "",
          },
        ],
      },
    });

    assert.deepEqual(
      groups.map((g) => ({
        groupIndex: g.groupIndex,
        skillName: g.skillName,
        open: g.openSupportSlots,
      })),
      [
        { groupIndex: 2, skillName: "Archmage", open: 4 },
        { groupIndex: 6, skillName: "Synthetic Unlisted Aura", open: 5 },
      ],
    );
  });

  it("selects Top 1-2 positive non-overflowing buff rows and preserves a normal option alongside Lineage", () => {
    const rows: RankedSupportCandidateRow[] = [
      makeRankedRow({ name: "Dialla's Desire", isLineage: true, dpsPct: 9.5, dpsDelta: 9500 }),
      makeRankedRow({ name: "Uhtred's Augury", isLineage: true, dpsPct: 8.0, dpsDelta: 8000 }),
      makeRankedRow({ name: "Lightning Mastery", isLineage: false, dpsPct: 4.5, dpsDelta: 4500 }),
      makeRankedRow({
        name: "Spirit Overflow Gem",
        dpsPct: 20,
        dpsDelta: 20_000,
        spiritDelta: -20,
        spiritUnreservedAfter: -5,
        spiritOverflow: true,
      }),
      makeRankedRow({
        name: "Hidden Spirit Cost Gem",
        dpsPct: 15,
        dpsDelta: 15_000,
        spiritDelta: -10,
        spiritUnreservedAfter: 10,
      }),
      makeRankedRow({ name: "Already Claimed", dpsPct: 12, dpsDelta: 12_000 }),
    ];
    const picked = selectTopZeroSpiritBuffRows(rows, new Set(["already claimed"]), 2);
    assert.deepEqual(
      picked.map((r) => r.name),
      ["Dialla's Desire", "Lightning Mastery"],
    );
  });
});

interface RecordedRankCall {
  readonly groupIndex: number;
  readonly keepMainSocketGroup: boolean;
  readonly candidateNames: readonly string[];
}

function createBuffMiningMockWorker(
  fixtureEngineDir: string,
  groupsPayload: readonly Readonly<Record<string, unknown>>[],
): { readonly worker: AnalyzerWorker; readonly rankCalls: RecordedRankCall[] } {
  const rankCalls: RecordedRankCall[] = [];
  const worker: AnalyzerWorker = {
    slotName: "main",
    engineDir: fixtureEngineDir,
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => rankCalls.length,
    getCaps: () => ({ supportRankKernel: true }),
    lastGoodCode: null,
    call: async (method, params) => {
      if (method === "list_skills") {
        return { mainSocketGroup: 1, groups: groupsPayload };
      }
      if (method === "get_build_info") {
        return { level: 92, className: "Sorceress", ascendClassName: "Stormweaver" };
      }
      if (method === "get_tree_state") {
        return { allocatedNodes: [] };
      }
      if (method === "list_items") {
        return { slots: [], items: [] };
      }
      if (method === "rank_supports") {
        const gIdx = Number(readParamField(params, "groupIndex") ?? 1);
        const keepMain = readParamField(params, "keepMainSocketGroup") === true;
        const rawCands = readParamField(params, "candidates");
        const cands = Array.isArray(rawCands) ? rawCands : [];
        const names = cands.map((c) => String(readParamField(c, "name") ?? ""));
        rankCalls.push({ groupIndex: gIdx, keepMainSocketGroup: keepMain, candidateNames: names });
        return {
          verified: true,
          drift: [],
          defaultGemLevel: 20,
          defaultGemQuality: 0,
          baseline: {
            dpsKey: "CombinedDPS",
            dps: 100_000,
            ehp: 50_000,
            spiritUnreserved: 40,
            manaCost: 20,
          },
          postBaseline: {
            dpsKey: "CombinedDPS",
            dps: 100_000,
            ehp: 50_000,
            spiritUnreserved: 40,
            manaCost: 20,
          },
          results: names.map((nm) => {
            const dpsPct =
              nm === "Dialla's Desire"
                ? 8
                : nm === "Lightning Mastery"
                  ? 5
                  : nm === "Fire Mastery"
                    ? 4
                    : 0;
            const spDelta = nm === "Dialla's Desire" ? 10 : 0;
            return {
              name: nm,
              effective: dpsPct > 0,
              dps: 100_000 * (1 + dpsPct / 100),
              dpsDelta: 100_000 * (dpsPct / 100),
              dpsPct,
              ehp: 50_000,
              ehpDelta: 0,
              ehpPct: 0,
              spiritDelta: spDelta,
              spiritUnreservedAfter: 40 + spDelta,
              manaCostAfter: 20,
              manaCostDelta: 0,
            };
          }),
        };
      }
      return { ok: true };
    },
  };
  return { worker, rankCalls };
}

describe("zero-spirit buff support P3 mining, P4 spirit veto, and P5 stacking guards", () => {
  it("mines zero-spirit buff supports via rank_supports with keepMainSocketGroup, excludes +Spirit/multiplier supports, and deduplicates across groups", async () => {
    const fixtureEngineDir = createFakeLuaEngineFixture();
    try {
      const store = getGameDataStore({ engineDir: fixtureEngineDir });
      const archmageForward = querySupportsForward("Archmage", {
        store,
        engineDir: fixtureEngineDir,
      });
      assert.equal(
        archmageForward.items.find((i) => i.name === "Heightened Curse")?.reservationMultiplier,
        40,
      );
      assert.equal(
        archmageForward.items.find((i) => i.name === "Dialla's Desire")?.reservationMultiplier,
        -10,
      );

      const groupsPayload = [
        {
          enabled: true,
          label: "Main Arc",
          gems: [{ name: "Arc", skillId: "ArcPlayer", enabled: true, support: false }],
        },
        {
          enabled: true,
          label: "Archmage Buff",
          gems: [{ name: "Archmage", skillId: "ArchmagePlayer", enabled: true, support: false }],
        },
        {
          enabled: true,
          label: "Conflux Buff",
          gems: [
            {
              name: "Elemental Conflux",
              skillId: "ElementalConfluxPlayer",
              enabled: true,
              support: false,
            },
          ],
        },
      ];

      const { worker, rankCalls } = createBuffMiningMockWorker(fixtureEngineDir, groupsPayload);

      const warnings: string[] = [];
      const appliedShadows = new Set<string>();
      const candidates = await mineZeroSpiritBuffSupportCandidatesLive(
        worker,
        {
          selectedMainSocketGroup: 1,
          skills: {
            groups: groupsPayload,
            activeSkillDetails: [],
          },
          baseline: {
            dps: 100_000,
            ehp: 50_000,
            life: 2000,
            energyShield: 3000,
            mana: 4000,
            spiritUnreserved: 40,
            hardFloorsMet: true,
            className: "Sorceress",
            ascendClassName: "Stormweaver",
            level: 92,
            maxWeaponSets: 2,
            lockedBridgeNodeIds: [],
            buildProfileTags: ["Spell", "Lightning"],
            verisiumAnvilAlerts: [],
          },
        },
        [],
        { engineDir: fixtureEngineDir, maxSeconds: 60, elapsedSecondsFn: () => 0 },
        appliedShadows,
        warnings,
      );

      assert.equal(rankCalls.length, 2);
      assert.equal(rankCalls[0]?.groupIndex, 2);
      assert.equal(rankCalls[0]?.keepMainSocketGroup, true);
      assert.equal(rankCalls[1]?.groupIndex, 3);
      assert.equal(rankCalls[1]?.keepMainSocketGroup, true);

      for (const call of rankCalls) {
        assert.ok(!call.candidateNames.includes("Clarity I"));
        assert.ok(!call.candidateNames.includes("Mysticism II"));
        assert.ok(!call.candidateNames.includes("Heightened Curse"));
      }
      // Group 2 claimed its primary #1 (Dialla's Desire); Group 3 must not re-evaluate it
      assert.ok(!rankCalls[1]?.candidateNames.includes("Dialla's Desire"));

      // Stacking across both budget and endgame tiers never recommends duplicate support gem names
      const baseCtx = createMinimalVetoContext();
      const budgetSel = selectTierStackingCandidates({
        tier: "budget",
        candidates,
        baseContext: baseCtx,
      });
      const endgameSel = selectTierStackingCandidates({
        tier: "endgame",
        candidates,
        baseContext: baseCtx,
      });
      assert.deepEqual(
        budgetSel.selected.map((s) => ({ slot: s.raw.slot, gemName: s.raw.gemName })),
        [
          { slot: "SkillGroup#2", gemName: "Lightning Mastery" },
          { slot: "SkillGroup#3", gemName: "Fire Mastery" },
        ],
      );
      assert.deepEqual(
        endgameSel.selected.map((s) => ({ slot: s.raw.slot, gemName: s.raw.gemName })),
        [
          { slot: "SkillGroup#2", gemName: "Dialla's Desire" },
          { slot: "SkillGroup#3", gemName: "Lightning Mastery" },
        ],
      );
    } finally {
      fs.rmSync(fixtureEngineDir, { recursive: true, force: true });
    }
  });

  it("vetoes negative spiritUnreservedAfter in P4 G4_CLIFF and deduplicates support names across groups in P5 stacking", () => {
    const baseCtx = createMinimalVetoContext();
    const negSpiritCand: ExtremeCandidateInput = {
      id: "buff_support:g2:bad_spirit",
      label: "Buff Support (Archmage): Costly Gem",
      kind: "support",
      tierHint: "budget",
      slot: "SkillGroup#2",
      gemName: "Costly Gem",
      deltaDpsPct: 6,
      deltaEhpPct: 0,
      spiritUnreservedAfter: -10,
    };
    const vetoSel = selectTierStackingCandidates({
      tier: "budget",
      candidates: [negSpiritCand],
      baseContext: baseCtx,
    });
    assert.equal(vetoSel.selected.length, 0);
    assert.ok(
      vetoSel.vetoLedgerEntries.some((e) => e.gateId === "G4_CLIFF" && e.verdict === "VETOED"),
    );

    const dupMain: ExtremeCandidateInput = {
      id: "support:lightning_mastery",
      label: "Support: Lightning Mastery",
      kind: "support",
      tierHint: "budget",
      slot: "SkillGroup#1",
      gemName: "Lightning Mastery",
      deltaDpsPct: 10,
      deltaEhpPct: 0,
      spiritUnreservedAfter: 20,
    };
    const dupBuff: ExtremeCandidateInput = {
      id: "buff_support:g2:lightning_mastery",
      label: "Buff Support (Archmage): Lightning Mastery",
      kind: "support",
      tierHint: "budget",
      slot: "SkillGroup#2",
      gemName: "Lightning Mastery",
      deltaDpsPct: 6,
      deltaEhpPct: 0,
      spiritUnreservedAfter: 20,
    };
    const fallbackBuff: ExtremeCandidateInput = {
      id: "buff_support:g2:cold_mastery",
      label: "Buff Support (Archmage): Cold Mastery",
      kind: "support",
      tierHint: "budget",
      slot: "SkillGroup#2",
      gemName: "Cold Mastery",
      deltaDpsPct: 4,
      deltaEhpPct: 0,
      spiritUnreservedAfter: 20,
    };
    const sel = selectTierStackingCandidates({
      tier: "budget",
      candidates: [dupMain, dupBuff, fallbackBuff],
      baseContext: baseCtx,
    });
    assert.deepEqual(
      sel.selected.map((s) => ({ slot: s.raw.slot, gemName: s.raw.gemName })),
      [
        { slot: "SkillGroup#1", gemName: "Lightning Mastery" },
        { slot: "SkillGroup#2", gemName: "Cold Mastery" },
      ],
    );
  });

  it("reverts a buff support mutation in live P5 CoW stacking if it causes negative SpiritUnreserved even when baseline chaos floor is unmet", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="91" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes=""/></Tree>
  <Items/>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="Arc"><Gem nameSpec="Arc" skillId="ArcPlayer" enabled="true" level="20" quality="20"/></Skill>
      <Skill enabled="true" label="Archmage"><Gem nameSpec="Archmage" skillId="ArchmagePlayer" enabled="true" level="20" quality="20"/></Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;
    let currentXml = xml;
    const worker: AnalyzerWorker = {
      slotName: "main",
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 1,
      getCaps: () => ({}),
      lastGoodCode: xmlToShareCode(xml),
      call: async (method, params) => {
        const m = String(method);
        if (m === "export_code") return { code: xmlToShareCode(currentXml), xml: currentXml };
        if (m === "save_xml") return { xml: currentXml };
        if (m === "import_code") {
          const code = readParamField(params, "code");
          if (typeof code === "string" && code.length > 0) {
            currentXml = shareCodeToXml(code);
          }
          return { ok: true };
        }
        if (m === "get_build_info") {
          return {
            level: 91,
            classId: 7,
            className: "Sorceress",
            ascendClassName: "Stormweaver",
            treeVersion: "1_0",
            pob2Version: "0.27.0",
          };
        }
        if (m === "get_stats") {
          const hasBadGem = currentXml.includes("Sneaky Spirit Drain");
          return {
            stats: {
              CombinedDPS: hasBadGem ? 120_000 : 100_000,
              TotalDPS: hasBadGem ? 120_000 : 100_000,
              TotalEHP: 50_000,
              Life: 2000,
              EnergyShield: 2500,
              Mana: 3500,
              Spirit: 100,
              SpiritReserved: hasBadGem ? 115 : 100,
              SpiritUnreserved: hasBadGem ? -15 : 0,
              FireResist: 75,
              FireResistOverCap: 20,
              ColdResist: 75,
              ColdResistOverCap: 20,
              LightningResist: 75,
              LightningResistOverCap: 20,
              ChaosResist: 0,
              Str: 100,
              ReqStr: 50,
              Dex: 100,
              ReqDex: 50,
              Int: 300,
              ReqInt: 150,
            },
          };
        }
        if (m === "deep_audit_probe") {
          return {
            pob2Version: "0.27.0",
            treeVersion: "1_0",
            resists: {
              Fire: { total: 95, max: 75, overcap: 20 },
              Cold: { total: 95, max: 75, overcap: 20 },
              Lightning: { total: 95, max: 75, overcap: 20 },
              Chaos: { total: 0, max: 75, overcap: 0 },
            },
          };
        }
        if (m === "eval_honest_dehydration") return { dpsInflationRatio: 1, scenarios: {} };
        if (m === "list_items") return { slots: [], items: [], itemSets: [], activeItemSetId: 1 };
        if (m === "list_skills") {
          return {
            mainSocketGroup: 1,
            groups: [
              {
                enabled: true,
                label: "Arc",
                gems: [{ name: "Arc", skillId: "ArcPlayer", enabled: true, support: false }],
              },
              {
                enabled: true,
                label: "Archmage",
                gems: [
                  { name: "Archmage", skillId: "ArchmagePlayer", enabled: true, support: false },
                ],
              },
            ],
            skillWeaponSets: [],
            skillSets: [],
            activeSkillSetId: 1,
          };
        }
        if (m === "list_config") return { inputs: {}, sections: [] };
        if (m === "get_tree_state") {
          return {
            classId: 7,
            className: "Sorceress",
            ascendClassName: "Stormweaver",
            allocatedNodes: [],
            ascendancyNotables: [],
            keystones: [],
            overrides: {},
            weaponSetState: {},
            specs: [],
            activeSpecId: 1,
          };
        }
        if (m === "get_notes") return { notes: "" };
        if (m === "red_text_probe") return { items: [], passives: [], unsimulatedSkills: [] };
        return { ok: true };
      },
    };

    const output = await runExtremePipeline(worker, {
      targetSlot: "main",
      profile: "budget",
      chaosFloor: 75,
      maxRounds: 1,
      maxSeconds: 30,
      offline: true,
      autonomous: true,
      extraCandidates: [
        {
          id: "buff_support:g2:sneaky_spirit_drain",
          label: "Buff Support (Archmage): Sneaky Spirit Drain",
          kind: "support",
          tierHint: "budget",
          slot: "SkillGroup#2",
          gemName: "Sneaky Spirit Drain",
          deltaDpsPct: 20,
          deltaEhpPct: 0,
          spiritUnreservedAfter: 0,
          mutation: {
            kind: "support_add",
            groupIndex: 2,
            gemName: "Sneaky Spirit Drain",
            level: 20,
            quality: 0,
          },
        },
      ],
    });

    assert.equal(output.hygiene.sourceUnmodified, true);
    assert.equal(output.baseline.hardFloorsMet, false);
    const budgetTier = output.tiers[0];
    assert.ok(budgetTier !== undefined);
    assert.equal(budgetTier.selectedCandidates.length, 0);
    assert.ok(
      budgetTier.cliffRemediationNotes.some((n) => n.includes("SpiritUnreserved -15 < 0")),
      `Expected SpiritUnreserved revert note, got: ${budgetTier.cliffRemediationNotes.join(" | ")}`,
    );
  });
});
