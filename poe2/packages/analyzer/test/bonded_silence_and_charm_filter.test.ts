// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type BridgeTransport, ok } from "@pob4agents/core";
import { diagnoseBuild, triageRedTextProbe } from "../src/index.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

function makeBondedDiagnoseTransport(opts: {
  readonly ascendClassName: string;
  readonly canUseBonded: boolean;
  readonly hasFoxIdol: boolean;
}): BridgeTransport {
  const base = createStatefulMockBridge();
  return {
    start: base.transport.start,
    health: base.transport.health,
    close: base.transport.close,
    async request(req) {
      if (req.method === "deep_audit_probe") {
        return ok({
          id: req.id,
          ok: true,
          durationMs: 0,
          result: {
            pob2Version: "0.23.1",
            treeVersion: "0_5",
            resists: { Fire: { final: 75, cap: 75, total: 95 } },
            bondedRunes: {
              ascendClassName: opts.ascendClassName,
              isShaman: opts.ascendClassName.toLowerCase() === "shaman",
              canUseBonded: opts.canUseBonded,
              hasFoxIdol: opts.hasFoxIdol,
              affectedItemCount: opts.canUseBonded ? 0 : 1,
              affectedItems: opts.canUseBonded
                ? []
                : [{ slot: "Gloves", itemName: "Plague Grip", bondedLines: ["Bonded: +10% Fire"] }],
            },
          },
        });
      }
      if (req.method === "red_text_probe") {
        return ok({
          id: req.id,
          ok: true,
          durationMs: 0,
          result: {
            activeWeaponSet: 1,
            ascendClassName: opts.ascendClassName,
            canUseBonded: opts.canUseBonded,
            items: [
              {
                slot: "Gloves",
                itemId: 2,
                itemName: "Hateforge",
                rarity: "UNIQUE",
                line: "{rune}Bonded: +10% to Fire Resistance",
                extraFragment: "Bonded: +10% to Fire Resistance",
                parseFailure: "extra",
              },
            ],
            foxIdolUnsimulated: opts.hasFoxIdol
              ? [
                  {
                    slot: "Body Armour",
                    itemId: 1,
                    itemName: "Expert Plate",
                    rarity: "RARE",
                    idolRunes: ["Fox Idol"],
                    bondedLines: ["Bonded: +5% to Quality of all Skills"],
                    enablerDetected: true,
                  },
                ]
              : [],
          },
        });
      }
      if (req.method === "eval_honest_dehydration") {
        return ok({
          id: req.id,
          ok: true,
          durationMs: 0,
          result: { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0, scenarios: {} },
        });
      }
      return base.transport.request(req);
    },
  };
}

describe("3-state Bonded silence matrix and Charm 1..3 red-text noise filtering", () => {
  it("completely silences inactive_bonded_runes and Bonded red-text for non-Shaman without Fox Idol", async () => {
    const diag = await diagnoseBuild(
      makeBondedDiagnoseTransport({
        ascendClassName: "Amazon",
        canUseBonded: false,
        hasFoxIdol: false,
      }),
    );
    assert.equal(
      diag.findings.some((f) => f.category === "inactive_bonded_runes"),
      false,
    );
    assert.equal(diag.audit.unsupportedMods.coreSuspects.length, 0);
    assert.equal(diag.audit.unsupportedMods.impactful.length, 0);
    assert.equal(diag.audit.unsupportedMods.lowRelevanceCount, 0);
    assert.equal(diag.audit.unsupportedMods.filteredByRule.qol, 1);
  });

  it("preserves Fox Idol chest coreSuspect and other-slot inactive_bonded_runes when Fox Idol is worn", async () => {
    const diag = await diagnoseBuild(
      makeBondedDiagnoseTransport({
        ascendClassName: "Amazon",
        canUseBonded: false,
        hasFoxIdol: true,
      }),
    );
    assert.equal(
      diag.findings.some((f) => f.category === "inactive_bonded_runes"),
      true,
    );
    assert.equal(diag.audit.unsupportedMods.coreSuspects.length, 1);
    assert.match(diag.audit.unsupportedMods.coreSuspects[0]?.line ?? "", /Fox Idol/);
    assert.equal(diag.audit.unsupportedMods.impactful.length, 1);
    assert.equal(diag.audit.unsupportedMods.impactful[0]?.slot, "Gloves");
  });

  it("keeps Shaman active Bonded modifiers without inactive_bonded_runes warnings", async () => {
    const diag = await diagnoseBuild(
      makeBondedDiagnoseTransport({
        ascendClassName: "Shaman",
        canUseBonded: true,
        hasFoxIdol: false,
      }),
    );
    assert.equal(
      diag.findings.some((f) => f.category === "inactive_bonded_runes"),
      false,
    );
    assert.equal(diag.audit.unsupportedMods.coreSuspects.length, 1);
    assert.equal(diag.audit.unsupportedMods.coreSuspects[0]?.slot, "Gloves");
  });

  it("still reports inactive_bonded_runes and keeps Bonded red-text for Shaman without Wisdom of the Maji and without Fox Idol", async () => {
    const diag = await diagnoseBuild(
      makeBondedDiagnoseTransport({
        ascendClassName: "Shaman",
        canUseBonded: false,
        hasFoxIdol: false,
      }),
    );
    const finding = diag.findings.find((f) => f.category === "inactive_bonded_runes");
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, "warning");
    assert.match(finding.message, /Build \(Shaman\) lacks Shaman's 'Wisdom of the Maji'/);
    assert.equal(diag.audit.unsupportedMods.impactful.length, 1);
    assert.equal(diag.audit.unsupportedMods.impactful[0]?.slot, "Gloves");
    assert.equal(diag.audit.unsupportedMods.filteredByRule.qol, 0);
  });

  it("silences ordinary Charm 1..3 defense/cleansing/Guard lines on non-Charm builds while passing unique charms, charge-generating charms, Ritualist, and For Utopia/Charm-core builds", () => {
    const ordinaryCharms = [
      {
        slot: "Charm 1",
        itemId: 30,
        itemName: "Thawing Charm of Warding",
        rarity: "MAGIC",
        isFlaskOrCharm: true,
        line: "Used when you become Frozen",
        extraFragment: "Used when you become Frozen",
        parseFailure: "extra",
      },
      {
        slot: "Charm 2",
        itemId: 31,
        itemName: "Antidote Charm of the Shield",
        rarity: "MAGIC",
        isFlaskOrCharm: true,
        line: "Also grants 140 Guard",
        extraFragment: "Also grants 140 Guard",
        parseFailure: "extra",
      },
      {
        slot: "Charm 3",
        itemId: 32,
        itemName: "Topaz Charm",
        rarity: "NORMAL",
        isFlaskOrCharm: true,
        line: "Used when you take Lightning damage from a Hit",
        extraFragment: "Used when you take Lightning damage from a Hit",
        parseFailure: "extra",
      },
    ];

    // 1. Default non-Charm build: all 3 ordinary defense/Guard charm lines silenced
    const silenced = triageRedTextProbe({
      ascendClassName: "Amazon",
      items: ordinaryCharms,
    });
    assert.equal(silenced.coreSuspects.length, 0);
    assert.equal(silenced.impactful.length, 0);
    assert.equal(silenced.lowRelevanceCount, 0);
    assert.equal(silenced.filteredByRule.qol, 3);

    // 2. Unique charm (e.g. Rite of Passage / The Fall of the Axe) passes through
    const withUniqueCharm = triageRedTextProbe({
      ascendClassName: "Amazon",
      items: [
        ...ordinaryCharms,
        {
          slot: "Charm 1",
          itemId: 33,
          itemName: "Rite of Passage",
          rarity: "UNIQUE",
          isFlaskOrCharm: true,
          line: "Possessed by Spirit Of The Cat for 15 seconds on use",
          extraFragment: "Possessed by Spirit Of The Cat for 15 seconds on use",
          parseFailure: "extra",
        },
        {
          slot: "Charm 2",
          itemId: 34,
          itemName: "The Fall of the Axe",
          rarity: "UNIQUE",
          isFlaskOrCharm: true,
          line: "Grants Onslaught during effect",
          extraFragment: "Grants Onslaught during effect",
          parseFailure: "extra",
        },
      ],
    });
    assert.equal(withUniqueCharm.impactful.length, 2);
    assert.equal(withUniqueCharm.filteredByRule.qol, 3);

    // 3. Non-unique Charm with explicit Charge generation passes through
    const withChargeCharm = triageRedTextProbe({
      ascendClassName: "Amazon",
      items: [
        ...ordinaryCharms,
        {
          slot: "Charm 2",
          itemId: 35,
          itemName: "Charged Silver Charm",
          rarity: "MAGIC",
          isFlaskOrCharm: true,
          line: "Grants a Frenzy Charge on use",
          extraFragment: "Grants a Frenzy Charge on use",
          parseFailure: "extra",
        },
        {
          slot: "Charm 3",
          itemId: 36,
          itemName: "Furious Ruby Charm",
          rarity: "MAGIC",
          isFlaskOrCharm: true,
          line: "Gains 10 Rage on use",
          extraFragment: "Gains 10 Rage on use",
          parseFailure: "extra",
        },
      ],
    });
    assert.equal(withChargeCharm.impactful.length, 2);
    assert.ok(withChargeCharm.impactful.some((e) => e.line.includes("Frenzy Charge")));
    assert.ok(withChargeCharm.impactful.some((e) => e.line.includes("Gains 10 Rage")));
    assert.equal(withChargeCharm.filteredByRule.qol, 3);

    // 4. Ritualist ascendancy passes ordinary charms through
    const ritualist = triageRedTextProbe({
      ascendClassName: "Ritualist",
      items: ordinaryCharms,
    });
    assert.equal(ritualist.impactful.length, 3);
    assert.equal(ritualist.filteredByRule.qol, 0);

    // 5. Charm-core passive (For Utopia / Hunter's Talisman) passes ordinary charms through
    const withUtopia = triageRedTextProbe({
      ascendClassName: "Amazon",
      charmCorePassives: ["For Utopia"],
      items: ordinaryCharms,
    });
    assert.equal(withUtopia.impactful.length, 3);
    assert.equal(withUtopia.filteredByRule.qol, 0);

    const withHuntersTalisman = triageRedTextProbe({
      ascendClassName: "Amazon",
      charmCorePassives: ["Hunter's Talisman"],
      items: ordinaryCharms,
    });
    assert.equal(withHuntersTalisman.impactful.length, 3);
    assert.equal(withHuntersTalisman.filteredByRule.qol, 0);
  });

  it("silences CJK ordinary Charm 1..3 / 护符 1 and non-Shaman non-Fox CJK Bonded lines before cjkBuckets while keeping untranslated normal gear and CJK charge charms", () => {
    const triaged = triageRedTextProbe({
      ascendClassName: "Amazon",
      canUseBonded: false,
      items: [
        {
          slot: "Charm 1",
          itemId: 40,
          itemName: "解冻护符",
          rarity: "MAGIC",
          isFlaskOrCharm: true,
          line: "当你被冰冻时使用",
          extraFragment: "当你被冰冻时使用",
          parseFailure: "extra",
        },
        {
          slot: "护符 2",
          itemId: 41,
          itemName: "护卫护符",
          rarity: "MAGIC",
          isFlaskOrCharm: true,
          line: "同时获得 140 护卫",
          extraFragment: "同时获得 140 护卫",
          parseFailure: "extra",
        },
        {
          slot: "Gloves",
          itemId: 42,
          itemName: "毒牙护手",
          rarity: "RARE",
          line: "{rune}羁绊：+10% 火焰抗性",
          extraFragment: "羁绊：+10% 火焰抗性",
          parseFailure: "extra",
        },
        {
          slot: "Boots",
          itemId: 43,
          itemName: "疾风长靴",
          rarity: "RARE",
          line: "{rune}Bonded: +10% 闪电抗性",
          extraFragment: "Bonded: +10% 闪电抗性",
          parseFailure: "extra",
        },
        {
          slot: "Charm 3",
          itemId: 44,
          itemName: "充能护符",
          rarity: "MAGIC",
          isFlaskOrCharm: true,
          line: "使用时获得 1 个狂怒球",
          extraFragment: "使用时获得 1 个狂怒球",
          parseFailure: "extra",
        },
        {
          slot: "Helmet",
          itemId: 45,
          itemName: "未翻译头盔",
          rarity: "RARE",
          line: "击中时附加额外元素伤害",
          extraFragment: "击中时附加额外元素伤害",
          parseFailure: "extra",
        },
      ],
    });

    assert.equal(triaged.coreSuspects.length, 2);
    assert.equal(triaged.filteredByRule.qol, 4);
    assert.equal(triaged.impactful.length, 0);
    const slots = triaged.coreSuspects.map((e) => e.slot).sort();
    assert.deepEqual(slots, ["Charm 3", "Helmet"]);
    assert.ok(triaged.coreSuspects.every((e) => e.kind === "untranslated_item"));
    assert.ok(triaged.coreSuspects.every((e) => e.directionHint === "likely_understated"));
    const helmet = triaged.coreSuspects.find((e) => e.slot === "Helmet");
    assert.deepEqual(helmet?.suspectedAffectedStats, ["伤害"]);
  });

  it("falls back to affectedItems.length when bondedRunes omits affectedItemCount on Fox Idol builds", async () => {
    const base = createStatefulMockBridge();
    const transport: BridgeTransport = {
      start: base.transport.start,
      health: base.transport.health,
      close: base.transport.close,
      async request(req) {
        if (req.method === "deep_audit_probe") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: {
              pob2Version: "0.23.1",
              treeVersion: "0_5",
              resists: { Fire: { final: 75, cap: 75, total: 95 } },
              bondedRunes: {
                ascendClassName: "Amazon",
                canUseBonded: false,
                hasFoxIdol: true,
                affectedItems: [{ slot: "Gloves", itemName: "Plague Grip" }],
              },
            },
          });
        }
        if (req.method === "eval_honest_dehydration") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0, scenarios: {} },
          });
        }
        return base.transport.request(req);
      },
    };
    const diag = await diagnoseBuild(transport);
    const finding = diag.findings.find((f) => f.category === "inactive_bonded_runes");
    assert.ok(finding !== undefined);
    assert.match(finding.message, /1 item\(s\) \(Gloves\)/);
  });

  it("omits inactive_bonded_runes when bondedRunes.canUseBonded is omitted (nil modDB)", async () => {
    const base = createStatefulMockBridge();
    const transport: BridgeTransport = {
      start: base.transport.start,
      health: base.transport.health,
      close: base.transport.close,
      async request(req) {
        if (req.method === "deep_audit_probe") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: {
              pob2Version: "0.23.1",
              treeVersion: "0_5",
              resists: { Fire: { final: 75, cap: 75, total: 95 } },
              bondedRunes: {
                ascendClassName: "Shaman",
                isShaman: true,
                hasFoxIdol: true,
                affectedItemCount: 1,
                affectedItems: [{ slot: "Gloves", itemName: "Plague Grip" }],
              },
            },
          });
        }
        if (req.method === "eval_honest_dehydration") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0, scenarios: {} },
          });
        }
        return base.transport.request(req);
      },
    };
    const diag = await diagnoseBuild(transport);
    assert.equal(
      diag.findings.some((f) => f.category === "inactive_bonded_runes"),
      false,
    );
  });
});
