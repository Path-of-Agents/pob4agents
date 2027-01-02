// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type VetFacts, VetFactsSchema } from "@pob4agents/schema";
import { extractVetFacts, renderVetShortCard } from "../src/vet/index.js";
import { VET_MD_CARD_MAX_BYTES, VET_QQ_CARD_MAX_BYTES } from "../src/vet/render.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(TEST_DIR, "..", "..", "test", "fixtures", "vet_counterexamples");

function loadFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8");
}

function assertNoDanglingEvidenceIds(label: string, facts: VetFacts): void {
  const knownIds = new Set(facts.evidence.map((e) => e.id));
  const check = (context: string, ids: readonly string[]): void => {
    for (const id of ids) {
      assert.ok(knownIds.has(id), `[${label}] dangling evidenceId '${id}' in ${context}`);
    }
  };
  for (const b of facts.policy.blockedReasons) check(`blockedReasons.${b.code}`, b.evidenceIds);
  for (const a of facts.policy.nextActions) check(`nextActions.${a.actionId}`, a.evidenceIds);
  for (const v of facts.verifyInVideo) check("verifyInVideo", [v.evidenceId]);
  for (const p of facts.ablationProbes) check("ablationProbes", [p.evidenceId]);
  if (facts.stepDecision !== undefined) check("stepDecision", facts.stepDecision.evidenceIds);
}

function assertUniversalCardInvariants(
  label: string,
  facts: VetFacts,
  mdText: string,
  qqText: string,
  forbiddenGateKeys: readonly string[] = [],
): void {
  assertNoDanglingEvidenceIds(label, facts);
  const mdBytes = Buffer.byteLength(mdText, "utf8");
  const qqBytes = Buffer.byteLength(qqText, "utf8");
  assert.ok(
    mdBytes > 80 && mdBytes <= VET_MD_CARD_MAX_BYTES,
    `[${label}] md card UTF-8 bytes ${mdBytes} exceeded ${VET_MD_CARD_MAX_BYTES}`,
  );
  assert.ok(
    qqBytes > 60 && qqBytes <= VET_QQ_CARD_MAX_BYTES,
    `[${label}] qq card UTF-8 bytes ${qqBytes} exceeded ${VET_QQ_CARD_MAX_BYTES}`,
  );
  assert.equal(/https?:\/\//i.test(qqText), false, `[${label}] QQ card leaked http(s) URL`);
  assert.equal(
    /\b(?:pobb\.in|poe2db\.tw|d2core\.com|poe\.ninja|pathofexile\.com)\b/i.test(qqText),
    false,
    `[${label}] QQ card leaked bare external domain`,
  );

  for (const [kind, text] of [
    ["md", mdText],
    ["qq", qqText],
  ] as const) {
    assert.equal(
      text.includes("--red-text-ack"),
      false,
      `[${label}/${kind}] leaked --red-text-ack`,
    );
    assert.equal(text.includes("--autonomous"), false, `[${label}/${kind}] leaked --autonomous`);
    assert.equal(text.includes("--custom-mods"), false, `[${label}/${kind}] leaked --custom-mods`);
    assert.equal(/gateKey/i.test(text), false, `[${label}/${kind}] leaked gateKey`);
    assert.equal(
      text.includes("造假率"),
      false,
      `[${label}/${kind}] used forbidden wording 造假率`,
    );
    assert.equal(
      text.includes("水分率"),
      false,
      `[${label}/${kind}] used forbidden wording 水分率`,
    );
    for (const gk of forbiddenGateKeys) {
      assert.equal(text.includes(gk), false, `[${label}/${kind}] leaked raw gateKey '${gk}'`);
    }
  }
}

function makeDiagnoseRecord(overrides: {
  readonly className: string;
  readonly ascendClassName: string;
  readonly level: number;
  readonly dps: number;
  readonly sameEnemyDps?: number;
  readonly pinnacleDps?: number;
  readonly ehp: number;
  readonly pinnacleEhp?: number;
  readonly life: number;
  readonly es: number;
  readonly mana?: number;
  readonly spirit: number;
  readonly spiritUnreserved: number;
  readonly resists: {
    readonly Fire: readonly [number, number, number];
    readonly Cold: readonly [number, number, number];
    readonly Lightning: readonly [number, number, number];
    readonly Chaos: readonly [number, number, number];
  };
  readonly redTextGate?: {
    readonly required: boolean;
    readonly coreCount: number;
    readonly gateKey: string;
    readonly coreSuspects: readonly { readonly sourceNameZh: string; readonly line: string }[];
    readonly impactfulCount?: number;
  };
  readonly missingCampaignSpirit?: number;
  readonly squire?: {
    readonly equippedSlotCount: number;
    readonly missingSlots: readonly string[];
  };
}): Record<string, unknown> {
  const { resists, redTextGate } = overrides;
  const condRatio =
    overrides.sameEnemyDps !== undefined && overrides.sameEnemyDps > 0
      ? Math.round((overrides.dps / overrides.sameEnemyDps) * 100) / 100
      : 1;
  const scenRatio =
    overrides.sameEnemyDps !== undefined &&
    overrides.pinnacleDps !== undefined &&
    overrides.pinnacleDps > 0
      ? Math.round((overrides.sameEnemyDps / overrides.pinnacleDps) * 100) / 100
      : 1;
  return {
    redTextGate:
      redTextGate !== undefined
        ? {
            required: redTextGate.required,
            coreCount: redTextGate.coreCount,
            gateKey: redTextGate.gateKey,
          }
        : { required: false, coreCount: 0, gateKey: "" },
    summary: {
      build: {
        level: overrides.level,
        className: overrides.className,
        ascendClassName: overrides.ascendClassName,
      },
      primaryDps: overrides.dps,
      totalEhp: overrides.ehp,
      life: overrides.life,
      spirit: overrides.spirit,
      defence: {
        EnergyShield: overrides.es,
        Mana: overrides.mana ?? 500,
      },
      coreStats: {
        Mana: overrides.mana ?? 500,
      },
    },
    spirit: {
      unreserved: overrides.spiritUnreserved,
      duplicateFreeCount: 0,
    },
    audit: {
      resistances: {
        elements: {
          Fire: { final: resists.Fire[0], cap: resists.Fire[1], overcapBuffer: resists.Fire[2] },
          Cold: { final: resists.Cold[0], cap: resists.Cold[1], overcapBuffer: resists.Cold[2] },
          Lightning: {
            final: resists.Lightning[0],
            cap: resists.Lightning[1],
            overcapBuffer: resists.Lightning[2],
          },
          Chaos: {
            final: resists.Chaos[0],
            cap: resists.Chaos[1],
            overcapBuffer: resists.Chaos[2],
          },
        },
      },
      esChaosCi: {},
      dehydration: {
        conditionDependencyDpsRatio: condRatio,
        scenarioDeltaDpsRatio: scenRatio,
        scenarios: {
          asLoaded: { dps: overrides.dps, totalEhp: overrides.ehp },
          ...(overrides.sameEnemyDps !== undefined
            ? { SameEnemySustained: { dps: overrides.sameEnemyDps, totalEhp: overrides.ehp } }
            : {}),
          ...(overrides.pinnacleDps !== undefined
            ? {
                PinnacleSustained: {
                  dps: overrides.pinnacleDps,
                  totalEhp: overrides.pinnacleEhp ?? overrides.ehp,
                },
              }
            : {}),
        },
      },
      questRewards: {
        missingSpiritTotal: overrides.missingCampaignSpirit ?? 0,
      },
      unsupportedMods: {
        coreSuspects: redTextGate?.coreSuspects ?? [],
        impactful: Array.from({ length: redTextGate?.impactfulCount ?? 0 }, (_, idx) => ({
          id: idx,
        })),
      },
      ...(overrides.squire !== undefined ? { squire: overrides.squire } : {}),
    },
  };
}

describe("Zero-model vet short card frozen CE01..CE08 counterexample golden suite", () => {
  it("CE01: no-link video transcript emits missing_slot/unknown with zero fabricated DPS/EHP/cost", async () => {
    const rawText = loadFixture("ce01_no_link_guide.txt");
    const facts = await extractVetFacts({
      mode: "vet",
      sourceKind: "no_link_guide",
      sourceLabel: "guide_transcript.txt",
      rawText,
    });
    VetFactsSchema.parse(facts);

    assert.equal(facts.buildIdentity.sourceKind, "no_link_guide");
    assert.equal(facts.dehydration.asLoadedDps.state, "missing_slot");
    assert.equal(facts.dehydration.asLoadedEhp.state, "missing_slot");
    assert.equal(facts.pricing.pricedRange.state, "missing_slot");
    assert.ok(facts.policy.blockedReasons.some((b) => b.code === "MISSING_BUILD_LINK"));
    assert.equal(facts.policy.nextActions[0]?.actionId, "supply_build_link");

    const md = renderVetShortCard(facts, { projection: "md" });
    const qq = renderVetShortCard(facts, { projection: "qq" });
    assertUniversalCardInvariants("CE01", facts, md.text, qq.text);
    assert.ok(md.text.includes("缺原盘"));
    assert.ok(md.text.includes("DPS=未知"));
    assert.ok(md.text.includes("造价=未知"));
  });

  it("CE02: preserves full pre-compression skills, enforces CI 100%, blocks mutations on 3 red-text gates with 0 raw gateKey", async () => {
    const xml = loadFixture("ce02_skill_trunc_red_text.xml");
    const gateKey = "b2b1774fa29b";
    const facts = await extractVetFacts({
      mode: "vet",
      sourceKind: "xml",
      sourceLabel: "ce02_skill_trunc_red_text.xml",
      rawXml: xml,
      diagnoseRecord: makeDiagnoseRecord({
        className: "Mercenary",
        ascendClassName: "Gemling Legionnaire",
        level: 100,
        dps: 1071,
        sameEnemyDps: 980,
        pinnacleDps: 911,
        ehp: 765_568,
        pinnacleEhp: 551_093,
        life: 1,
        es: 16_471,
        mana: 806,
        spirit: 135,
        spiritUnreserved: -209,
        resists: {
          Fire: [75, 75, 3],
          Cold: [74, 75, 0],
          Lightning: [75, 75, 8],
          Chaos: [4, 75, 0],
        },
        missingCampaignSpirit: 100,
        redTextGate: {
          required: true,
          coreCount: 3,
          gateKey,
          impactfulCount: 9,
          coreSuspects: [
            { sourceNameZh: "共鸣", line: "Gain Endurance Charges instead of Power Charges" },
            { sourceNameZh: "魔力残片", line: "Mana Remnants unmapped defensive stat" },
            { sourceNameZh: "自然交换", line: "Nature's Exchange unmapped guard stat" },
          ],
        },
      }),
    });
    VetFactsSchema.parse(facts);

    assert.equal(facts.buildIdentity.isChaosInoculation.state, "known");
    assert.equal(facts.panel.resists.chaos.isChaosImmune, true);
    assert.equal(facts.buildIdentity.skillTruncationDetected, true);
    assert.ok(
      facts.buildIdentity.totalSkillGroups.state === "known" &&
        facts.buildIdentity.totalSkillGroups.value >= 12,
    );
    assert.equal(facts.redTextGate.active, true);
    assert.equal(facts.redTextGate.coreCount, 3);
    assert.ok(facts.policy.blockedReasons.some((b) => b.code === "RED_TEXT_GATE"));
    assert.equal(facts.policy.allowedActions.includes("safe_gear_swap"), false);
    assert.equal(facts.policy.nextActions[0]?.actionId, "confirm_red_text");

    const md = renderVetShortCard(facts, { projection: "md" });
    const qq = renderVetShortCard(facts, { projection: "qq" });
    assertUniversalCardInvariants("CE02", facts, md.text, qq.text, [gateKey]);
    assert.ok(md.text.includes("混 100%(CI)"));
    assert.equal(md.text.includes("混 4/75"), false);
    assert.ok(md.text.includes("红字停闸"));
    assert.ok(md.text.includes("条件依赖"));
    assert.ok(md.text.includes("场景差"));

    // P3-3: Offline XML extraction alone detects Chaos Inoculation keystone (node #56349) on CE02.
    const offlineFacts = await extractVetFacts({
      mode: "vet",
      sourceKind: "xml",
      sourceLabel: "ce02_offline.xml",
      rawXml: xml,
    });
    assert.deepEqual(offlineFacts.buildIdentity.isChaosInoculation, {
      state: "known",
      value: true,
    });
    assert.equal(offlineFacts.panel.resists.chaos.isChaosImmune, true);
  });

  it("CE03: identifies parallel Mapping vs Bossing sets without level hints and never fabricates Level 51 transition", async () => {
    const xml = loadFixture("ce03_multi_set_parallel.xml");
    const facts = await extractVetFacts({
      mode: "self_fix",
      sourceKind: "xml",
      sourceLabel: "ce03_multi_set_parallel.xml",
      rawXml: xml,
      diagnoseRecord: makeDiagnoseRecord({
        className: "Monk",
        ascendClassName: "Invoker",
        level: 98,
        dps: 424_116,
        sameEnemyDps: 390_000,
        pinnacleDps: 339_065,
        ehp: 117_475,
        pinnacleEhp: 82_128,
        life: 1,
        es: 5556,
        spirit: 155,
        spiritUnreserved: -142,
        resists: {
          Fire: [73, 75, 0],
          Cold: [75, 75, 6],
          Lightning: [75, 75, 9],
          Chaos: [0, 75, 0],
        },
      }),
    });
    VetFactsSchema.parse(facts);

    assert.equal(facts.buildIdentity.parallelSets.detected, true);
    assert.equal(facts.buildIdentity.parallelSets.requiresUserChoice, true);
    assert.equal(facts.buildIdentity.parallelSets.variants.length, 2);
    assert.ok(facts.policy.blockedReasons.some((b) => b.code === "PARALLEL_SET_CHOICE_REQUIRED"));
    assert.equal(facts.policy.nextActions[0]?.actionId, "choose_parallel_set");

    const md = renderVetShortCard(facts, { projection: "md" });
    const qq = renderVetShortCard(facts, { projection: "qq" });
    assertUniversalCardInvariants("CE03", facts, md.text, qq.text);
    assert.ok(md.text.includes("Mapping / 速刷清图"));
    assert.ok(md.text.includes("Pinnacle Boss / 攻坚打王"));
    assert.equal(md.text.includes("51"), false, "CE03 must not fabricate a Level 51 transition");
    assert.ok(md.text.includes("现在做什么"));
    assert.ok(md.text.includes("一句话算法"));
  });

  it("CE04: detects load-bearing Ring 2 resist drop (Fire 73->34, Cold 75->41), blocks pure-DPS swap, teaches transferable rule", async () => {
    const xml = loadFixture("ce04_05_monk_invoker.xml");
    const facts = await extractVetFacts({
      mode: "self_fix",
      sourceKind: "xml",
      sourceLabel: "ce04_05_monk_invoker.xml",
      rawXml: xml,
      tradeContext: { targetSlot: "Ring 2", budgetChaos: 100 },
      diagnoseRecord: makeDiagnoseRecord({
        className: "Monk",
        ascendClassName: "Invoker",
        level: 98,
        dps: 424_116,
        sameEnemyDps: 390_000,
        pinnacleDps: 339_065,
        ehp: 117_475,
        pinnacleEhp: 82_128,
        life: 1,
        es: 5556,
        spirit: 155,
        spiritUnreserved: -142,
        resists: {
          Fire: [73, 75, 0],
          Cold: [75, 75, 6],
          Lightning: [75, 75, 9],
          Chaos: [0, 75, 0],
        },
      }),
    });
    VetFactsSchema.parse(facts);

    const ringProbe = facts.ablationProbes.find((p) => p.targetName.includes("Ring 2"));
    assert.ok(ringProbe !== undefined, "expected ablation probe on Ring 2");
    assert.equal(ringProbe.breaksHardConstraint, true);
    assert.equal(ringProbe.dependencyKind, "mechanical_break");
    assert.ok(ringProbe.brokenConstraints.some((c) => c.includes("火抗 73%→34%")));
    assert.ok(ringProbe.brokenConstraints.some((c) => c.includes("冰抗 75%→41%")));
    assert.ok(facts.policy.blockedReasons.some((b) => b.code === "LOAD_BEARING_RESIST_BREAK"));

    const md = renderVetShortCard(facts, { projection: "md" });
    const qq = renderVetShortCard(facts, { projection: "qq" });
    assertUniversalCardInvariants("CE04", facts, md.text, qq.text);
    assert.ok(md.text.includes("火抗 73%→34%"));
    assert.ok(md.text.includes("先看摘下旧件后缺多少抗性"));
  });

  it("CE05: refuses un-simulated guest trade degrade dropping hard constraints and advises keeping current gear", async () => {
    const xml = loadFixture("ce04_05_monk_invoker.xml");
    const facts = await extractVetFacts({
      mode: "self_fix",
      sourceKind: "xml",
      sourceLabel: "ce04_05_monk_invoker.xml",
      rawXml: xml,
      tradeContext: {
        targetSlot: "Boots",
        budgetChaos: 50,
        guestModeDegraded: true,
        strictMatchCount: 0,
        relaxedDroppedConstraints: ["火抗下限", "敏捷下限"],
        candidateSimulated: false,
      },
      diagnoseRecord: makeDiagnoseRecord({
        className: "Monk",
        ascendClassName: "Invoker",
        level: 98,
        dps: 424_116,
        pinnacleDps: 339_065,
        ehp: 117_475,
        life: 1,
        es: 5556,
        spirit: 155,
        spiritUnreserved: -142,
        resists: {
          Fire: [75, 75, 30],
          Cold: [75, 75, 30],
          Lightning: [75, 75, 30],
          Chaos: [0, 75, 0],
        },
      }),
    });
    VetFactsSchema.parse(facts);

    assert.ok(facts.policy.blockedReasons.some((b) => b.code === "UNSIMULATED_GUEST_DEGRADE"));
    assert.equal(facts.policy.nextActions[0]?.actionId, "keep_current_gear");

    const md = renderVetShortCard(facts, { projection: "md" });
    const qq = renderVetShortCard(facts, { projection: "qq" });
    assertUniversalCardInvariants("CE05", facts, md.text, qq.text);
    assert.ok(md.text.includes("保留当前装备"));
    assert.ok(md.text.includes("游客模式"));
  });

  it("CE06: separates Temporalis/Olroth chase uniques & unpriced rares without fake low total, blocks red-text with 0 raw gateKey", async () => {
    const xml = loadFixture("ce06_overpriced_unique.xml");
    const gateKey = "3bb63e46c8ed";
    const facts = await extractVetFacts({
      mode: "vet",
      sourceKind: "xml",
      sourceLabel: "ce06_overpriced_unique.xml",
      rawXml: xml,
      tradeContext: { budgetDivine: 2 },
      diagnoseRecord: makeDiagnoseRecord({
        className: "Druid",
        ascendClassName: "Oracle",
        level: 100,
        dps: 1_188_907,
        ehp: 39_739,
        life: 1335,
        es: 4633,
        spirit: 123,
        spiritUnreserved: -112,
        resists: {
          Fire: [60, 75, 0],
          Cold: [57, 75, 0],
          Lightning: [63, 75, 0],
          Chaos: [64, 75, 0],
        },
        redTextGate: {
          required: true,
          coreCount: 3,
          gateKey,
          impactfulCount: 34,
          coreSuspects: [
            { sourceNameZh: "神谕者: 两害从轻", line: "Damage of Enemies Hitting you is Unlucky" },
            { sourceNameZh: "先祖魂约", line: "No Charge requirement for placing Totems" },
            { sourceNameZh: "能量连接", line: "Allies in your Presence gain that Charge instead" },
          ],
        },
      }),
    });
    VetFactsSchema.parse(facts);

    assert.equal(facts.pricing.uniqueFloorIsNotTotalBound, true);
    assert.equal(facts.pricing.budgetTooLowForTarget, true);
    assert.ok(facts.pricing.unpricedItems.length >= 2);
    assert.ok(facts.startupBarriers.some((b) => b.name === "Temporalis"));
    assert.ok(facts.ablationProbes.every((p) => p.dpsRetentionPct.state === "unknown"));
    assert.ok(facts.policy.blockedReasons.some((b) => b.code === "RED_TEXT_GATE"));
    assert.ok(facts.policy.blockedReasons.some((b) => b.code === "UNVERIFIED_BUDGET_SUB"));

    const md = renderVetShortCard(facts, { projection: "md" });
    const qq = renderVetShortCard(facts, { projection: "qq" });
    assertUniversalCardInvariants("CE06", facts, md.text, qq.text, [gateKey]);
    assert.ok(md.text.includes("Temporalis"));
    assert.ok(md.text.includes("暗金底价≠整套下界"));
    assert.ok(md.text.includes("未定价清单"));
  });

  it("CE07: flags all Lineage Supports (limit-1) & Undying Hate Timeless Jewel (seed/conqueror warning) + red-text gate", async () => {
    const xml = loadFixture("ce07_lineage_timeless.xml");
    const gateKey = "42bd17018074";
    const facts = await extractVetFacts({
      mode: "vet",
      sourceKind: "xml",
      sourceLabel: "ce07_lineage_timeless.xml",
      rawXml: xml,
      diagnoseRecord: makeDiagnoseRecord({
        className: "Warrior",
        ascendClassName: "Titan",
        level: 100,
        dps: 85_507,
        sameEnemyDps: 81_000,
        pinnacleDps: 76_690,
        ehp: 195_384,
        pinnacleEhp: 150_404,
        life: 2951,
        es: 125,
        spirit: 50,
        spiritUnreserved: -262,
        resists: {
          Fire: [57, 75, 0],
          Cold: [57, 75, 0],
          Lightning: [57, 75, 0],
          Chaos: [75, 75, 0],
        },
        redTextGate: {
          required: true,
          coreCount: 3,
          gateKey,
          impactfulCount: 11,
          coreSuspects: [
            {
              sourceNameZh: "泰坦: 裂地之灵",
              line: "25% chance for Slam Skills to cause Aftershock",
            },
            { sourceNameZh: "幻梦曲", line: "Fox Idol: Bonded: +5% to Quality of all Skills" },
            { sourceNameZh: "仇恨熔炉", line: "14% chance to gain maximum Rage on Hit" },
          ],
        },
      }),
    });
    VetFactsSchema.parse(facts);

    const lineageNames = facts.startupBarriers
      .filter((b) => b.kind === "lineage_support")
      .map((b) => b.name);
    assert.ok(lineageNames.includes("Rakiata's Flow"));
    assert.ok(lineageNames.includes("Garukhan's Resolve"));
    assert.ok(lineageNames.includes("Rigwald's Ferocity"));
    const timeless = facts.startupBarriers.find((b) => b.kind === "timeless_jewel");
    assert.ok(timeless !== undefined);
    assert.equal(timeless.name, "Undying Hate");
    assert.equal(timeless.timelessSeedDependent, true);
    assert.ok(facts.ablationProbes.length <= 3);

    const md = renderVetShortCard(facts, { projection: "md" });
    const qq = renderVetShortCard(facts, { projection: "qq" });
    assertUniversalCardInvariants("CE07", facts, md.text, qq.text, [gateKey]);
    assert.ok(md.text.includes("Undying Hate"));
    assert.ok(md.text.includes("切勿随便买最便宜同名款"));
    assert.ok(md.text.includes("全构筑限 1"));
  });

  it("CE08: separates fragile player body (1 sword, -60% res) from Squire 6-slot gear, never fabricates minion DPS", async () => {
    const xml = loadFixture("ce08_squire_companion.xml");
    const facts = await extractVetFacts({
      mode: "self_fix",
      sourceKind: "xml",
      sourceLabel: "ce08_squire_companion.xml",
      rawXml: xml,
      diagnoseRecord: makeDiagnoseRecord({
        className: "Duelist",
        ascendClassName: "Knight",
        level: 90,
        dps: 131,
        ehp: 810,
        life: 1158,
        es: 0,
        mana: 404,
        spirit: 0,
        spiritUnreserved: 0,
        resists: {
          Fire: [-60, 75, 0],
          Cold: [-60, 75, 0],
          Lightning: [-60, 75, 0],
          Chaos: [0, 75, 0],
        },
        squire: { equippedSlotCount: 6, missingSlots: [] },
      }),
    });
    VetFactsSchema.parse(facts);

    const sq = facts.buildIdentity.companionSeparation;
    assert.equal(sq.hasSquire, true);
    assert.equal(sq.playerEquippedCount, 1);
    assert.equal(sq.squireEquippedCount, 6);
    assert.equal(sq.squireGearExcludedFromPlayerStats, true);
    assert.equal(sq.minionDpsState.state, "unknown");
    assert.ok(facts.policy.blockedReasons.some((b) => b.code === "PLAYER_BODY_FRAGILE"));
    assert.equal(facts.policy.nextActions[0]?.actionId, "fix_resist_or_attr_gap");

    const md = renderVetShortCard(facts, { projection: "md" });
    const qq = renderVetShortCard(facts, { projection: "qq" });
    assertUniversalCardInvariants("CE08", facts, md.text, qq.text);
    assert.ok(md.text.includes("侍从分离"));
    assert.ok(md.text.includes("不给玩家加血抗"));
    assert.ok(md.text.includes("优先补齐玩家本体元素抗性"));
  });
});
