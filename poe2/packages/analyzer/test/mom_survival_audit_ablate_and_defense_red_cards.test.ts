// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { DiagnoseFinding, ExtremeOutput } from "@pob4agents/schema";
import { evaluatePoe2PruneGuardrails } from "@pob4agents/solvers";
import { appendCoreProbeFindings } from "../src/audit/deep_audit_findings.js";
import { buildMomStaticEhpBlindspotFinding } from "../src/audit/mom_defense_findings.js";
import { ablateItemAffixes } from "../src/eval/items_eval.js";
import { enrichItemAblationSacrifice } from "../src/eval/items_sacrifice.js";
import { formatExtremeMarkdownReport } from "../src/extreme/p6_report.js";
import {
  createBridgeClientWorkerAdapter,
  diagnoseBuild,
  triageRedTextProbe,
} from "../src/index.js";

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function makeSyntheticMomAndDefenseRedCardXml(): string {
  // Synthetic Witch (Infernalist) with real PoE2 1.0 keystones & notables:
  // Mind Over Matter (#45918) + Eldritch Battery (#57513) + Adverse Growth (#4295, 20% Mana Recoup)
  // + Enhanced Barrier (#44299, 5% Life->ES) + Wind Dancer + Morrigan's Insight + Mana Remnants
  // + high-ES/Mana Body Armour.
  const nodes = [
    1433, 3025, 3041, 4295, 4739, 6006, 6748, 11679, 14543, 15885, 17672, 18407, 19240, 22419,
    29148, 29240, 30979, 31238, 34840, 35896, 38105, 38732, 44299, 44495, 44733, 45918, 46358,
    47168, 47555, 48552, 48618, 49512, 50104, 53697, 54447, 55668, 57513, 62122,
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    '  <Build level="93" targetVersion="0_1" mainSocketGroup="1" className="Witch" ascendClassName="Infernalist" characterLevelAutoMode="false"/>',
    '  <Tree activeSpec="1">',
    `    <Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="${nodes.join(",")}" masteryEffects=""/>`,
    "  </Tree>",
    '  <Skills activeSkillSet="1" defaultGemLevel="normalMaximum" defaultGemQuality="0">',
    '    <SkillSet id="1">',
    '      <Skill enabled="true" mainActiveSkill="1" label="Main">',
    '        <Gem count="1" enabled="true" gemId="Metadata/Items/Gems/SkillGemSpark" level="20" nameSpec="Spark" quality="0" skillId="SparkPlayer"/>',
    "      </Skill>",
    '      <Skill enabled="true" mainActiveSkill="1" label="Guard">',
    '        <Gem count="1" corruptLevel="1" corrupted="true" enabled="true" gemId="Metadata/Items/Gem/SkillGemWindDancer" level="20" nameSpec="Wind Dancer" quality="20" skillId="WindDancerPlayer"/>',
    '        <Gem count="1" enabled="true" gemId="Metadata/Items/Gem/SupportGemMorrigansInsight" level="1" nameSpec="Morrigan&apos;s Insight" quality="0" skillId="SupportMorrigansInsight"/>',
    '        <Gem count="1" enabled="true" gemId="Metadata/Items/Gem/SupportGemDiallasDesire" level="1" nameSpec="Dialla&apos;s Desire" quality="0" skillId="SupportDiallasDesirePlayer"/>',
    '        <Gem count="1" enabled="true" gemId="Metadata/Items/Gem/SupportGemUhtredsAugury" level="1" nameSpec="Uhtred&apos;s Augury" quality="0" skillId="SupportUhtredAuguryPlayer"/>',
    "      </Skill>",
    '      <Skill enabled="true" mainActiveSkill="1" label="Remnants">',
    '        <Gem count="1" enabled="true" gemId="Metadata/Items/Gem/SkillGemManaRemnants" level="18" nameSpec="Mana Remnants" quality="18" skillId="ManaRemnantsPlayer"/>',
    "      </Skill>",
    "    </SkillSet>",
    "  </Skills>",
    '  <Items activeItemSet="1" useSecondWeaponSet="false">',
    '    <Item id="1">',
    "Rarity: RARE",
    "Mind Bastion",
    "Enlightened Robe",
    "Item Level: 82",
    "Implicits: 0",
    "+95 to maximum Energy Shield",
    "95% increased Energy Shield",
    "15% increased maximum Mana",
    "+35% to Fire Resistance",
    "+20% to Chaos Resistance",
    "    </Item>",
    '    <Item id="2">',
    "Rarity: RARE",
    "Arcane Loop",
    "Sapphire Ring",
    "Item Level: 82",
    "Implicits: 0",
    "+180 to maximum Mana",
    "60% increased Mana Regeneration Rate",
    "+40 to Spirit",
    "+40 to Intelligence",
    "    </Item>",
    '    <Item id="3">',
    "Rarity: RARE",
    "Focus Band",
    "Sapphire Ring",
    "Item Level: 82",
    "Implicits: 0",
    "+180 to maximum Mana",
    "60% increased Mana Regeneration Rate",
    "+40 to Spirit",
    "+40 to Dexterity",
    "    </Item>",
    '    <Item id="4">',
    "Rarity: RARE",
    "Sovereign Amulet",
    "Solar Amulet",
    "Item Level: 82",
    "Implicits: 0",
    "+3 to Level of all Skill Gems",
    "+200 to maximum Mana",
    "+45 to Spirit",
    "    </Item>",
    '    <ItemSet id="1" useSecondWeaponSet="false">',
    '      <Slot name="Body Armour" itemId="1"/>',
    '      <Slot name="Ring 1" itemId="2"/>',
    '      <Slot name="Ring 2" itemId="3"/>',
    '      <Slot name="Amulet" itemId="4"/>',
    "    </ItemSet>",
    "  </Items>",
    '  <Config activeConfigSet="1">',
    '    <ConfigSet id="1" title="Default"/>',
    "  </Config>",
    "</PathOfBuilding2>",
  ].join("\n");
}

describe("@pob4agents/analyzer — MoM chaos_2x_es exemption, blindspot notice, sacrifice scoring, and report", () => {
  it("exempts 100% MoM with negligible residual ES from chaos_2x_es_and_poison_bypass and rewords substantial ES", () => {
    const residualFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        esChaosCi: {
          life: 1_661,
          lifeUnreserved: 235,
          energyShield: 142,
          mana: 4_848,
          manaUnreserved: 4_848,
          sharedMindOverMatter: 100,
          isCI: false,
          chaosDoubleEsDamage: true,
          poisonBypassesEs: true,
        },
      },
      {},
      residualFindings,
    );
    assert.equal(
      residualFindings.some((f) => f.category === "chaos_2x_es_and_poison_bypass"),
      false,
    );

    const substantialFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        esChaosCi: {
          life: 1_661,
          lifeUnreserved: 235,
          energyShield: 1_800,
          mana: 4_848,
          manaUnreserved: 4_848,
          sharedMindOverMatter: 100,
          isCI: false,
          chaosDoubleEsDamage: true,
          poisonBypassesEs: true,
        },
      },
      {},
      substantialFindings,
    );
    const finding = substantialFindings.find((f) => f.category === "chaos_2x_es_and_poison_bypass");
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, "advisory");
    assert.ok(finding.message.includes("into Mana first before Life"));
    assert.equal(finding.message.includes("directly to Life"), false);
  });

  it("emits mom_static_ehp_blindspot only for MoM builds with significant sustain or unmapped defensive skills", () => {
    const auditWithGuard = triageRedTextProbe({
      unsimulatedSkills: [
        {
          skillName: "Nature's Exchange",
          severity: "core",
          issue: "unmapped_defensive_stat",
          reason:
            "Nature's Exchange (via Morrigan's Insight, Lv27) declares unmapped defensive stat(s): morrigan_ward_gain_X_guard=1403",
        },
      ],
    });
    const momFinding = buildMomStaticEhpBlindspotFinding(
      {
        life: 1_661,
        lifeUnreserved: 235,
        manaUnreserved: 4_848,
        manaRegenRecovery: 308.3,
        manaRecoup: 24,
        sharedMindOverMatter: 100,
      },
      auditWithGuard,
    );
    assert.ok(momFinding !== null);
    assert.equal(momFinding.category, "mom_static_ehp_blindspot");
    assert.ok(momFinding.message.includes("Nature's Exchange"));
    assert.ok(momFinding.message.includes("严禁仅凭面板 EHP 建议砍掉护卫或拆胸甲平盾换未保留血"));

    const nonMomFinding = buildMomStaticEhpBlindspotFinding(
      {
        life: 3_000,
        lifeUnreserved: 3_000,
        manaUnreserved: 400,
        manaRegenRecovery: 60,
        sharedMindOverMatter: 0,
      },
      auditWithGuard,
    );
    assert.equal(nonMomFinding, null);
  });

  it("values marginalMana and marginalManaRegen in MoM affix sacrifice ranking (M-05)", () => {
    const rawBodyArmour = [
      "Rarity: RARE",
      "Mind Bastion",
      "Enlightened Robe",
      "Implicits: 0",
      "{prefix}+95 to maximum Energy Shield",
      "{suffix}+20% to Chaos Resistance",
    ].join("\n");
    const enriched = enrichItemAblationSacrifice(
      rawBodyArmour,
      [
        {
          lineIndex: 4,
          section: "explicit",
          affixLine: "{prefix}+95 to maximum Energy Shield",
          marginalDps: 0,
          marginalDpsPct: 2,
          marginalEhp: 250,
          marginalEhpPct: 2,
          marginalLife: 0,
          marginalSpirit: 0,
          marginalMana: 475,
          marginalManaRegen: 30,
          isLoadBearing: true,
        },
        {
          lineIndex: 5,
          section: "explicit",
          affixLine: "{suffix}+20% to Chaos Resistance",
          marginalDps: 0,
          marginalDpsPct: 0,
          marginalEhp: 500,
          marginalEhpPct: 5,
          marginalLife: 0,
          marginalSpirit: 0,
          marginalMana: 0,
          marginalManaRegen: 0,
          isLoadBearing: false,
        },
      ],
      {
        isMomOrManaPrimary: true,
        baselineMana: 4_848,
        baselineManaRegen: 308.3,
      },
    );
    const flatEsRow = enriched.rows.find((r) => r.affixLine.includes("maximum Energy Shield"));
    const chaosRow = enriched.rows.find((r) => r.affixLine.includes("Chaos Resistance"));
    assert.ok(flatEsRow !== undefined && chaosRow !== undefined);
    // Higher sacrificeRank = more expensive to sacrifice (protected).
    assert.ok((flatEsRow.sacrificeRank ?? 0) > (chaosRow.sacrificeRank ?? 0));
    assert.equal(
      enriched.analysis.sideRisk.forgemarkCandidate,
      "{prefix}+95 to maximum Energy Shield",
    );
  });

  it("renders MoM survival dimensions on Extreme Markdown Baseline (M-01)", () => {
    const sample: ExtremeOutput = {
      ok: true,
      game: "poe2",
      schemaVersion: "1.0",
      mode: "extreme",
      experimental: true,
      experimentalWarning: "Beta warning",
      experimentalWarningZh: "公测提示",
      targetSlot: "main",
      profile: "balanced",
      gate: { required: false, coreCount: 0, gateKey: null },
      hygiene: {
        sourceSlot: "main",
        sourceSha256Before: "abcdef1234567890",
        sourceSha256After: "abcdef1234567890",
        sourceUnmodified: true,
        cloneGroupsDetected: 0,
        cloneGroupsRemoved: 0,
        cloneRemovalDeltas: [],
        customModifierBlocks: [],
        missingUniqueMetadata: [],
        injectedAllocates: [],
        preservedRawTags: [],
        ascendancyLocks: [],
        poolExclusions: [],
        warnings: [],
      },
      triggerModel: {
        kind: "standard",
        skillName: "Frostflame",
        avgHit: 10_000,
        rawPanelDps: 50_000,
        modeledRealDps: 50_000,
        cappedByMinUseTime: false,
        notes: [],
      },
      engineMissingGems: [],
      shadowConfigs: [],
      baseline: {
        dps: 50_000,
        ehp: 12_467.7,
        life: 1_661,
        lifeUnreserved: 235,
        energyShield: 142,
        mana: 4_848,
        manaUnreserved: 4_848,
        manaRegenRecovery: 308.3,
        manaRecoup: 24,
        mindOverMatterPct: 100,
        spiritUnreserved: 1,
        hardFloorsMet: true,
        className: "Witch",
        ascendClassName: "Infernalist",
        level: 93,
        maxWeaponSets: 2,
        lockedBridgeNodeIds: [],
        buildProfileTags: ["Mana", "MindOverMatter"],
        verisiumAnvilAlerts: [],
      },
      tiers: [],
      vetoLedger: [],
      nonLinearOverlays: [],
      exportPlaceholders: [],
      inGameChecks: [],
      convergence: {
        roundsExecuted: 1,
        maxRounds: 3,
        elapsedSeconds: 1,
        maxSeconds: 60,
        stoppedReason: "converged",
        finalMarginalGainPct: 0,
      },
      priceSnapshot: {
        enabled: false,
        statusOption: "securable",
        priceSnapshotAt: "2026-12-23T00:00:00.000Z",
      },
      warnings: [],
    };
    const md = formatExtremeMarkdownReport(sample);
    assert.ok(md.includes("Life `1661` (unres `235`)"));
    assert.ok(md.includes("MoM `100%`"));
    assert.ok(md.includes("ManaRegen `308.3/s`"));
    assert.ok(md.includes("ManaRecoup `24%`"));
  });

  const liveEngineDir = resolveLiveEngineDir();
  it("captures Morrigan's Insight Guard + Mana Remnants unmapped defense red cards, MoM EHP blindspot, prune protection, and marginalMana ablation on live PoB2 engine", {
    skip: liveEngineDir.length === 0,
    timeout: 120_000,
  }, async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mom-live-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      luaDir: assets.luaDir,
      runtimeDir: path.join(tmpDir, "rt"),
      slotName: "mom_live_suite",
      startupTimeoutMs: 45_000,
    });
    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true, startRes.ok ? undefined : startRes.error.message);
      const xml = makeSyntheticMomAndDefenseRedCardXml();
      await client.call("import_code", { code: xmlToShareCode(xml), mode: "replace" }, 30_000);
      const worker = createBridgeClientWorkerAdapter(client, { engineDir: liveEngineDir });

      // 1. Diagnose verifies M-01, M-02, self-retiring defense red cards, and MoM EHP blindspot.
      const diag = await diagnoseBuild(worker, { engineDir: liveEngineDir, allRed: true });
      assert.equal(diag.summary.defence.sharedMindOverMatter, 100);
      assert.ok((diag.summary.defence.ManaUnreserved ?? 0) >= 1_500);
      assert.equal(
        diag.findings.some((f) => f.category === "chaos_2x_es_and_poison_bypass"),
        false,
        "100% MoM with tiny residual ES must not trigger chaos_2x_es_and_poison_bypass",
      );
      const allRed = [
        ...diag.audit.unsupportedMods.coreSuspects,
        ...diag.audit.unsupportedMods.impactful,
      ];
      const morriganHit = allRed.find(
        (e) =>
          e.line.includes("morrigan_ward_gain_X_guard") &&
          e.line.includes("unmapped_defensive_stat"),
      );
      assert.ok(
        morriganHit !== undefined,
        `Expected unmapped_defensive_stat for Morrigan's Insight / Nature's Exchange, got: ${allRed.map((e) => e.line).join(" | ")}`,
      );
      const manaRemnantsHit = allRed.find(
        (e) => e.sourceName === "Mana Remnants" && e.line.includes("unmapped_defensive_stat"),
      );
      assert.ok(
        manaRemnantsHit !== undefined,
        `Expected unmapped_defensive_stat for Mana Remnants, got: ${allRed.map((e) => e.line).join(" | ")}`,
      );
      // Self-retiring check: normal mapped active skill Spark must NOT be flagged as unmapped_defensive_stat.
      assert.equal(
        allRed.some((e) => e.sourceName === "Spark" && e.line.includes("unmapped_defensive_stat")),
        false,
      );
      assert.ok(
        diag.findings.some((f) => f.category === "mom_static_ehp_blindspot"),
        "Expected mom_static_ehp_blindspot warning on MoM build",
      );

      // 2. eval_node_paths + evaluatePoe2PruneGuardrails protects ManaRecoup (#4295) & ES wipeout (#44299).
      const evalRes = await worker.call(
        "eval_node_paths",
        {
          candidates: [
            { key: "drop_4295", mode: "remove", nodeIds: [4295] },
            { key: "drop_44299", mode: "remove", nodeIds: [44299] },
          ],
        },
        30_000,
      );
      const toNumMap = (raw: unknown): Record<string, number> => {
        const out: Record<string, number> = {};
        if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
          for (const [k, v] of Object.entries(raw)) {
            if (typeof v === "number" && Number.isFinite(v)) {
              out[k] = v;
            }
          }
        }
        return out;
      };
      const baseStats = toNumMap(evalRes.baseStats);
      assert.equal(baseStats.sharedMindOverMatter, 100);
      assert.ok((baseStats.ManaRecoup ?? 0) > 0);
      const evalRows = Array.isArray(evalRes.results) ? evalRes.results : [];
      const findEvalStats = (targetKey: string): Record<string, number> => {
        for (const row of evalRows) {
          if (
            typeof row === "object" &&
            row !== null &&
            !Array.isArray(row) &&
            Object.hasOwn(row, "key") &&
            row.key === targetKey &&
            Object.hasOwn(row, "outputStats")
          ) {
            return toNumMap(row.outputStats);
          }
        }
        return {};
      };
      const stats4295 = findEvalStats("drop_4295");
      const stats44299 = findEvalStats("drop_44299");
      assert.ok(Object.keys(stats4295).length > 0);
      assert.ok(Object.keys(stats44299).length > 0);
      const guard4295 = evaluatePoe2PruneGuardrails(baseStats, stats4295, 1);
      assert.equal(guard4295.safe, false);
      assert.ok(guard4295.violations.some((v) => v.includes("ManaRecoup")));
      const guard44299 = evaluatePoe2PruneGuardrails(baseStats, stats44299, 1);
      assert.equal(guard44299.safe, false);
      assert.ok(guard44299.violations.some((v) => v.includes("EnergyShield eliminated")));

      // 3. ablateItemAffixes via live trade_eval_batch captures marginalMana & marginalManaRegen.
      const ablateRes = await ablateItemAffixes(worker, { slot: "Body Armour" });
      assert.equal(ablateRes.evaluationMode, "trade_eval_batch");
      const flatEs = ablateRes.ablations.find((a) =>
        a.affixLine.includes("to maximum Energy Shield"),
      );
      assert.ok(flatEs !== undefined, "expected flat ES prefix on Body Armour");
      assert.ok(
        flatEs.marginalMana > 100,
        `expected EB flat ES prefix marginalMana > 100, got ${flatEs.marginalMana}`,
      );
      assert.ok(
        flatEs.marginalManaRegen > 0,
        `expected EB flat ES prefix marginalManaRegen > 0, got ${flatEs.marginalManaRegen}`,
      );
    } finally {
      await client.close().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
