// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type VetFacts, VetFactsSchema } from "@pob4agents/schema";
import { extractVetFacts, renderVetShortCard } from "../src/vet/index.js";
import { VET_MD_CARD_MAX_BYTES, VET_QQ_CARD_MAX_BYTES } from "../src/vet/render.js";
import { sanitizeVetCardText } from "../src/vet/sanitize.js";

function assertZeroDanglingEvidence(facts: VetFacts): void {
  const known = new Set(facts.evidence.map((e) => e.id));
  for (const b of facts.policy.blockedReasons) {
    for (const id of b.evidenceIds) assert.ok(known.has(id), `dangling blockedReason id: ${id}`);
  }
  for (const a of facts.policy.nextActions) {
    for (const id of a.evidenceIds) assert.ok(known.has(id), `dangling nextAction id: ${id}`);
  }
  if (facts.stepDecision !== undefined) {
    for (const id of facts.stepDecision.evidenceIds) {
      assert.ok(known.has(id), `dangling stepDecision id: ${id}`);
    }
  }
}

const MINIMAL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="10,20,30"/></Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Spark" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Grim Ring
Gold Ring
Implicits: 0
+42% to Fire Resistance
+40% to Cold Resistance
</Item>
    <ItemSet id="1"><Slot name="Ring 2" itemId="1"/></ItemSet>
  </Items>
</PathOfBuilding2>`;

describe("Vet short card safety, epistemic four-state, URL scrubbing, and ordering invariants", () => {
  it("scrubs prefixed http(s)://, www.foo/bar, poe.ninja, wegame.com.cn, and custom.tld/path in QQ mode while keeping versions and decimals intact", () => {
    const dirty = [
      "PoE2 1.0 (v0.3.2) 条件依赖 1.25x，75%，对比 A/B，参考链接：",
      "https://www.wegame.com.cn/helper/poe2/#/share/abc123",
      "wegame.com.cn/helper/poe2/#/share/xyz999",
      "www.example.com/x?a=1",
      "example.org/foo",
      "poe2db.tw/cn/Item",
      "pobb.in/xyz123",
      "链接:https://poe.ninja/a",
      "url=https://wegame.com.cn/a",
      "“https://pobb.in/x”",
      "—https://poe2db.tw/x",
      "…https://example.org/x",
      "看poe.ninja/poe2/builds/abc",
      "直接查 poe.ninja 榜",
      "www.foo/bar",
      "custom.tld/path",
    ].join("\n");

    const cleaned = sanitizeVetCardText(dirty, { stripUrls: true });
    assert.ok(cleaned.includes("PoE2 1.0"), "1.0 version must stay intact");
    assert.ok(cleaned.includes("v0.3.2"), "v0.3.2 version must stay intact");
    assert.ok(cleaned.includes("1.25x"), "1.25x ratio must stay intact");
    assert.ok(cleaned.includes("75%"), "75% must stay intact");
    assert.ok(cleaned.includes("A/B"), "A/B must stay intact");
    assert.doesNotMatch(cleaned, /https?:\/\//i, `QQ scrubber leaked scheme: ${cleaned}`);
    assert.doesNotMatch(
      cleaned,
      /\b(?:wegame\.com\.cn|example\.com|example\.org|poe2db\.tw|pobb\.in|poe\.ninja|www\.foo|custom\.tld)\b/i,
      `QQ scrubber leaked external host: ${cleaned}`,
    );
  });

  it("preserves red-text gate and critical safety lines under extreme headline length within strict md/qq byte budgets", async () => {
    const longSkill = `超长主技能标题_${"寒冰弹暴击触发连锁".repeat(90)}`;
    const xml = MINIMAL_XML.replace('nameSpec="Spark"', `nameSpec="${longSkill}"`);
    const facts = await extractVetFacts({
      mode: "vet",
      sourceKind: "xml",
      sourceLabel: "long_headline.xml",
      rawXml: xml,
      tradeContext: { targetSlot: "Ring 2", budgetDivine: 1 },
      diagnoseRecord: {
        redTextGate: { required: true, coreCount: 2, gateKey: "deadbeef1234" },
        summary: {
          build: { level: 92, className: "Witch", ascendClassName: "Infernalist" },
          primaryDps: 200_000,
          totalEhp: 40_000,
          life: 2200,
          spirit: 100,
          defence: { EnergyShield: 500, Mana: 600 },
        },
        audit: {
          resistances: {
            elements: {
              Fire: { final: 75, cap: 75, overcapBuffer: 0 },
              Cold: { final: 75, cap: 75, overcapBuffer: 0 },
              Lightning: { final: 75, cap: 75, overcapBuffer: 0 },
              Chaos: { final: 0, cap: 75, overcapBuffer: 0 },
            },
          },
          unsupportedMods: {
            coreSuspects: [
              { sourceNameZh: "核心红字A", line: "Custom unsimulated trigger loop" },
              { sourceNameZh: "核心红字B", line: "Custom unsimulated guard gain" },
            ],
            impactful: [],
          },
        },
      },
    });
    VetFactsSchema.parse(facts);
    assertZeroDanglingEvidence(facts);

    const md = renderVetShortCard(facts, { projection: "md" });
    const qq = renderVetShortCard(facts, { projection: "qq" });
    assert.ok(md.utf8Bytes <= VET_MD_CARD_MAX_BYTES);
    assert.ok(qq.utf8Bytes <= VET_QQ_CARD_MAX_BYTES);
    assert.ok(md.text.includes("红字停闸"), "md must preserve red-text gate under long headline");
    assert.ok(qq.text.includes("红字停闸"), "qq must preserve red-text gate under long headline");
    assert.ok(md.text.includes("承重拦截"), "md must preserve load-bearing safety block");
    assert.ok(qq.text.includes("承重拦截"), "qq must preserve load-bearing safety block");
    assert.equal(md.text.includes("deadbeef1234"), false);
    assert.equal(qq.text.includes("deadbeef1234"), false);
    // Verify valid UTF-8 (no lone surrogates / replacement char introduced by slicing)
    assert.equal(md.text.includes("\uFFFD"), false);
    assert.equal(qq.text.includes("\uFFFD"), false);
  });

  it("never emits SAFE_NEXT on offline XML with unknown panel stats", async () => {
    const facts = await extractVetFacts({
      mode: "self_fix",
      sourceKind: "xml",
      sourceLabel: "offline_only.xml",
      rawXml: MINIMAL_XML,
    });
    VetFactsSchema.parse(facts);
    assertZeroDanglingEvidence(facts);

    assert.ok(facts.stepDecision !== undefined);
    assert.ok(facts.stepDecision.evidenceIds.includes("VERIFY-BASE"));
    assert.ok(facts.stepDecision.doNow.includes("核对当前抗性"));
    assert.equal(facts.stepDecision.doNow.includes("安全进入"), false);
    assert.equal(facts.policy.allowedActions.includes("safe_gear_swap"), false);
  });

  it("keeps absent panel fields as unknown while marking explicit numeric 0 as confirmed_zero", async () => {
    const absentFacts = await extractVetFacts({
      mode: "vet",
      sourceKind: "xml",
      sourceLabel: "partial_diag.xml",
      rawXml: MINIMAL_XML,
      diagnoseRecord: {
        summary: {
          build: { level: 92, className: "Witch", ascendClassName: "Infernalist" },
          primaryDps: 100_000,
          totalEhp: 25_000,
          // life, spirit, ES, mana, overcapBuffer, questRewards intentionally omitted
          defence: {},
          coreStats: {},
        },
        audit: {
          resistances: {
            elements: {
              Fire: { final: 75, cap: 75 },
              Cold: { final: 75, cap: 75 },
              Lightning: { final: 75, cap: 75 },
              Chaos: { cap: 75 },
            },
          },
          unsupportedMods: { coreSuspects: [], impactful: [] },
        },
      },
    });
    VetFactsSchema.parse(absentFacts);
    assert.equal(absentFacts.panel.energyShield.state, "unknown");
    assert.equal(absentFacts.panel.mana.state, "unknown");
    assert.equal(absentFacts.panel.spiritTotal.state, "unknown");
    assert.equal(absentFacts.panel.spiritUnreserved.state, "unknown");
    assert.equal(absentFacts.panel.resists.fire.overcap.state, "unknown");
    assert.equal(absentFacts.panel.missingCampaignSpirit.state, "unknown");
    assert.equal(absentFacts.buildIdentity.isChaosInoculation.state, "unknown");

    const explicitZeroFacts = await extractVetFacts({
      mode: "vet",
      sourceKind: "xml",
      sourceLabel: "explicit_zero.xml",
      rawXml: MINIMAL_XML,
      diagnoseRecord: {
        summary: {
          build: { level: 92, className: "Witch", ascendClassName: "Infernalist" },
          primaryDps: 100_000,
          totalEhp: 25_000,
          life: 2500,
          spirit: 0,
          defence: { EnergyShield: 0, Mana: 0 },
          coreStats: { Mana: 0 },
        },
        spirit: { unreserved: 0, duplicateFreeCount: 0 },
        audit: {
          resistances: {
            elements: {
              Fire: { final: 75, cap: 75, overcapBuffer: 0 },
              Cold: { final: 75, cap: 75, overcapBuffer: 0 },
              Lightning: { final: 75, cap: 75, overcapBuffer: 0 },
              Chaos: { final: 0, cap: 75, overcapBuffer: 0 },
            },
          },
          questRewards: { missingSpiritTotal: 0 },
          unsupportedMods: { coreSuspects: [], impactful: [] },
        },
      },
    });
    VetFactsSchema.parse(explicitZeroFacts);
    assert.deepEqual(explicitZeroFacts.panel.energyShield, { state: "confirmed_zero", value: 0 });
    assert.deepEqual(explicitZeroFacts.panel.mana, { state: "confirmed_zero", value: 0 });
    assert.deepEqual(explicitZeroFacts.panel.spiritTotal, { state: "confirmed_zero", value: 0 });
    assert.deepEqual(explicitZeroFacts.panel.spiritUnreserved, {
      state: "confirmed_zero",
      value: 0,
    });
    assert.deepEqual(explicitZeroFacts.panel.resists.fire.overcap, {
      state: "confirmed_zero",
      value: 0,
    });
    assert.deepEqual(explicitZeroFacts.panel.missingCampaignSpirit, {
      state: "confirmed_zero",
      value: 0,
    });
    assert.deepEqual(explicitZeroFacts.buildIdentity.isChaosInoculation, {
      state: "confirmed_zero",
      value: false,
    });
  });

  it("orders free Spirit/quest reward fixes before paid resist gaps while still surfacing resist warnings", async () => {
    const facts = await extractVetFacts({
      mode: "self_fix",
      sourceKind: "xml",
      sourceLabel: "free_before_res.xml",
      rawXml: MINIMAL_XML,
      diagnoseRecord: {
        summary: {
          build: { level: 92, className: "Witch", ascendClassName: "Infernalist" },
          primaryDps: 150_000,
          totalEhp: 30_000,
          life: 2400,
          spirit: 100,
          defence: { EnergyShield: 500, Mana: 600 },
        },
        spirit: { unreserved: -40, duplicateFreeCount: 1 },
        audit: {
          resistances: {
            elements: {
              Fire: { final: 60, cap: 75, overcapBuffer: 0 },
              Cold: { final: 75, cap: 75, overcapBuffer: 10 },
              Lightning: { final: 75, cap: 75, overcapBuffer: 10 },
              Chaos: { final: 10, cap: 75, overcapBuffer: 0 },
            },
          },
          questRewards: { missingSpiritTotal: 100 },
          unsupportedMods: { coreSuspects: [], impactful: [] },
        },
      },
    });
    VetFactsSchema.parse(facts);
    assertZeroDanglingEvidence(facts);

    assert.ok(facts.stepDecision !== undefined);
    assert.ok(facts.stepDecision.doNow.includes("先做免费排查"));
    assert.ok(facts.stepDecision.doNow.includes("火抗 60%/75%"));
    assert.deepEqual(facts.stepDecision.evidenceIds, ["FREE-SPIRIT", "RES-GAP"]);
  });

  it("blocks SAFE_NEXT and safe_gear_swap on partial panels missing cold/lightning resist or spiritUnreserved", async () => {
    const partialMissingCold = await extractVetFacts({
      mode: "self_fix",
      sourceKind: "xml",
      sourceLabel: "partial_missing_cold.xml",
      rawXml: MINIMAL_XML,
      diagnoseRecord: {
        summary: {
          build: { level: 92, className: "Witch", ascendClassName: "Infernalist" },
          primaryDps: 120_000,
          totalEhp: 30_000,
          life: 2400,
          spirit: 100,
          defence: { EnergyShield: 500, Mana: 600 },
        },
        spirit: { unreserved: 20, duplicateFreeCount: 0 },
        audit: {
          resistances: {
            elements: {
              Fire: { final: 75, cap: 75, overcapBuffer: 10 },
              // Cold intentionally omitted -> unknown
              Lightning: { final: 75, cap: 75, overcapBuffer: 10 },
              Chaos: { final: 0, cap: 75, overcapBuffer: 0 },
            },
          },
          unsupportedMods: { coreSuspects: [], impactful: [] },
        },
      },
    });
    VetFactsSchema.parse(partialMissingCold);
    assertZeroDanglingEvidence(partialMissingCold);
    assert.ok(partialMissingCold.stepDecision !== undefined);
    assert.ok(partialMissingCold.stepDecision.evidenceIds.includes("VERIFY-BASE"));
    assert.equal(partialMissingCold.policy.allowedActions.includes("safe_gear_swap"), false);

    const partialMissingSpirit = await extractVetFacts({
      mode: "self_fix",
      sourceKind: "xml",
      sourceLabel: "partial_missing_spirit.xml",
      rawXml: MINIMAL_XML,
      diagnoseRecord: {
        summary: {
          build: { level: 92, className: "Witch", ascendClassName: "Infernalist" },
          primaryDps: 120_000,
          totalEhp: 30_000,
          life: 2400,
          spirit: 100,
          defence: { EnergyShield: 500, Mana: 600 },
        },
        // spirit.unreserved intentionally omitted -> unknown
        audit: {
          resistances: {
            elements: {
              Fire: { final: 75, cap: 75, overcapBuffer: 10 },
              Cold: { final: 75, cap: 75, overcapBuffer: 10 },
              Lightning: { final: 75, cap: 75, overcapBuffer: 10 },
              Chaos: { final: 0, cap: 75, overcapBuffer: 0 },
            },
          },
          unsupportedMods: { coreSuspects: [], impactful: [] },
        },
      },
    });
    VetFactsSchema.parse(partialMissingSpirit);
    assertZeroDanglingEvidence(partialMissingSpirit);
    assert.ok(partialMissingSpirit.stepDecision !== undefined);
    assert.ok(partialMissingSpirit.stepDecision.evidenceIds.includes("VERIFY-BASE"));
    assert.equal(partialMissingSpirit.policy.allowedActions.includes("safe_gear_swap"), false);
  });

  it("keeps trailing priority-1 safety blocks intact under tight custom maxBytes <= 400", async () => {
    const facts = await extractVetFacts({
      mode: "vet",
      sourceKind: "xml",
      sourceLabel: "tight_budget.xml",
      rawXml: MINIMAL_XML,
      tradeContext: { targetSlot: "Ring 2", budgetDivine: 1 },
      diagnoseRecord: {
        redTextGate: { required: true, coreCount: 2, gateKey: "abcdef123456" },
        summary: {
          build: { level: 92, className: "Witch", ascendClassName: "Infernalist" },
          primaryDps: 200_000,
          totalEhp: 40_000,
          life: 2200,
          spirit: 100,
          defence: { EnergyShield: 500, Mana: 600 },
        },
        spirit: { unreserved: 20, duplicateFreeCount: 0 },
        audit: {
          resistances: {
            elements: {
              Fire: { final: 75, cap: 75, overcapBuffer: 0 },
              Cold: { final: 75, cap: 75, overcapBuffer: 0 },
              Lightning: { final: 75, cap: 75, overcapBuffer: 0 },
              Chaos: { final: 0, cap: 75, overcapBuffer: 0 },
            },
          },
          unsupportedMods: {
            coreSuspects: [
              { sourceNameZh: "核心红字A", line: "Custom unsimulated trigger loop" },
              { sourceNameZh: "核心红字B", line: "Custom unsimulated guard gain" },
            ],
            impactful: [],
          },
        },
      },
    });
    const tight = renderVetShortCard(facts, { projection: "qq", maxBytes: 340 });
    assert.ok(tight.utf8Bytes <= 340, `expected <= 340B, got ${tight.utf8Bytes}`);
    assert.ok(tight.text.includes("红字停闸"), `lost red-text block: ${tight.text}`);
    assert.ok(tight.text.includes("承重拦截"), `lost trailing load-bearing block: ${tight.text}`);
    assert.equal(tight.text.includes("abcdef123456"), false);
  });
});
