// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  formatExtremeMarkdownReport,
  runExtremePipeline,
} from "@pob4agents/analyzer";
import { isRecord, readStringOr, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { ExtremeOutputSchema } from "@pob4agents/schema";
import { sha256Hex } from "../src/extreme/p0_hygiene.js";

const CALIBRATION_BASE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="94" className="Warrior" ascendClassName="Titan" mainSocketGroup="2"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="6" ascendClassId="1" nodes="100,200"/>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
乱世 保身
Slipstrike Vest
Sockets: S S
Implicits: 0
+120 to maximum Life
</Item>
    <ItemSet id="1">
      <Slot name="Body Armour" itemId="1"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="Thunderous Impact">
        <Gem nameSpec="Thunderous Impact" skillId="TriggeredThunderousImpactPlayer" enabled="true" level="20" quality="20"/>
      </Skill>
      <Skill enabled="true" label="Shroud">
        <Gem nameSpec="Shroud" skillId="ShroudPlayer" enabled="true" level="20" quality="0"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

const BOSS_CHAOS_BASE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="94" className="Warrior" ascendClassName="Titan" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="6" ascendClassId="1" nodes="100,200"/>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Great Club
Great Hammer
Sockets: S S
Implicits: 0
Adds 50 to 100 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Iron Helm
Elite Greathelm
Sockets: S
Implicits: 0
+80 to maximum Life
</Item>
    <Item id="3">Rarity: RARE
乱世 保身
Slipstrike Vest
Sockets: S S
Implicits: 0
+150 to maximum Life
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Helmet" itemId="2"/>
      <Slot name="Body Armour" itemId="3"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="Thunderous Impact">
        <Gem nameSpec="Thunderous Impact" skillId="TriggeredThunderousImpactPlayer" enabled="true" level="20" quality="20"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

function makeStatsPayload(dps: number, ehp: number, chaosRes: number): Record<string, unknown> {
  return {
    stats: {
      CombinedDPS: dps,
      TotalDPS: dps,
      AverageDamage: dps / 2,
      Speed: 2.0,
      TotalEHP: ehp,
      Life: 3200,
      EnergyShield: 500,
      Mana: 400,
      Spirit: 120,
      SpiritReserved: 90,
      SpiritUnreserved: 30,
      FireResist: 75,
      FireResistOverCap: 20,
      ColdResist: 75,
      ColdResistOverCap: 20,
      LightningResist: 75,
      LightningResistOverCap: 20,
      ChaosResist: chaosRes,
      Str: 350,
      ReqStr: 250,
      Dex: 150,
      ReqDex: 100,
      Int: 150,
      ReqInt: 100,
    },
  };
}

function createCalibratedSkillMockWorker(baseXml: string): {
  readonly worker: AnalyzerWorker;
  readonly getCurrentXml: () => string;
} {
  let currentXml = baseXml;
  let activeGroup = 2;
  let totalCalls = 0;

  const worker: AnalyzerWorker = {
    slotName: "main",
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => totalCalls,
    getCaps: () => ({}),
    lastGoodCode: xmlToShareCode(baseXml),
    async call(method, params) {
      totalCalls += 1;
      const m = String(method);
      const p: Readonly<Record<string, unknown>> = isRecord(params) ? params : {};
      if (m === "export_code") return { code: xmlToShareCode(currentXml), xml: currentXml };
      if (m === "save_xml") return { xml: currentXml };
      if (m === "import_code") {
        const code = readStringOr(p, "code");
        if (code.length > 0) {
          currentXml = shareCodeToXml(code);
          const mg = /mainSocketGroup="(\d+)"/i.exec(currentXml);
          activeGroup = mg?.[1] !== undefined ? Number.parseInt(mg[1], 10) : 2;
        }
        return { ok: true };
      }
      if (m === "set_build_field" && readStringOr(p, "field") === "mainSocketGroup") {
        activeGroup = Number(p.value ?? 2);
        currentXml = currentXml.replace(
          /mainSocketGroup="\d+"/i,
          `mainSocketGroup="${activeGroup}"`,
        );
        return { ok: true };
      }
      if (m === "get_build_info") {
        return {
          level: 94,
          classId: 6,
          className: "Warrior",
          ascendClassName: "Titan",
          treeVersion: "1_0",
          pob2Version: "0.27.0",
          points: { used: 95, total: 115 },
        };
      }
      if (m === "get_stats") {
        return makeStatsPayload(activeGroup === 1 ? 265_000 : 106.36, 80_000, 75);
      }
      if (m === "list_skills") {
        return {
          mainSocketGroup: activeGroup,
          groups: [
            {
              enabled: true,
              label: "Thunderous Impact",
              gems: [
                {
                  name: "Thunderous Impact",
                  nameSpec: "Thunderous Impact",
                  skillId: "TriggeredThunderousImpactPlayer",
                  enabled: true,
                  support: false,
                },
              ],
            },
            {
              enabled: true,
              label: "Shroud",
              gems: [
                {
                  name: "Shroud",
                  nameSpec: "Shroud",
                  skillId: "ShroudPlayer",
                  enabled: true,
                  support: false,
                },
              ],
            },
          ],
          skillWeaponSets: [],
          skillSets: [],
          activeSkillSetId: 1,
        };
      }
      if (m === "list_items") {
        return {
          slots: [{ name: "Body Armour", selItemId: 1, shown: true }],
          items: [
            {
              id: 1,
              slot: "Body Armour",
              name: "乱世 保身",
              baseName: "Slipstrike Vest",
              type: "Body Armour",
              rarity: "RARE",
              raw: "Rarity: RARE\n乱世 保身\nSlipstrike Vest\nSockets: S S\nImplicits: 0\n+120 to maximum Life",
            },
          ],
          itemSets: [],
          activeItemSetId: 1,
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
            Chaos: { total: 75, max: 75, overcap: 0 },
          },
        };
      }
      if (m === "eval_honest_dehydration") return { dpsInflationRatio: 1.0, scenarios: {} };
      if (m === "get_tree_state") {
        return { allocatedNodes: [100, 200], overrides: {}, points: { used: 95, total: 115 } };
      }
      if (m === "red_text_probe") return { items: [], passives: [], unsimulatedSkills: [] };
      return { ok: true };
    },
  };

  return { worker, getCurrentXml: () => currentXml };
}

function parseSlotItemId(xml: string, slotName: string): string {
  const re = new RegExp(`<Slot\\s+name="${slotName}"\\s+itemId="(\\d+)"`, "i");
  return re.exec(xml)?.[1] ?? "";
}

function extractItemById(xml: string, id: string): string {
  const marker = `<Item id="${id}">`;
  const idx = xml.indexOf(marker);
  if (idx < 0) return "";
  const end = xml.indexOf("</Item>", idx + marker.length);
  return end > idx ? xml.slice(idx + marker.length, end).trim() : "";
}

function countArmourTacati(xml: string): number {
  let total = 0;
  for (const slot of ["Helmet", "Body Armour"]) {
    const raw = extractItemById(xml, parseSlotItemId(xml, slot));
    for (const ln of raw.split(/\r?\n/)) {
      if (ln.trim().toLowerCase() === "rune: soul core of tacati") {
        total += 1;
      }
    }
  }
  return total;
}

function createBossChaosMockWorker(baseXml: string): {
  readonly worker: AnalyzerWorker;
  readonly addItemCalls: Array<{ readonly slot: string; readonly raw: string }>;
} {
  let currentXml = baseXml;
  let nextItemId = 20;
  let totalCalls = 0;
  const addItemCalls: Array<{ readonly slot: string; readonly raw: string }> = [];

  const worker: AnalyzerWorker = {
    slotName: "main",
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => totalCalls,
    getCaps: () => ({}),
    lastGoodCode: xmlToShareCode(baseXml),
    async call(method, params) {
      totalCalls += 1;
      const m = String(method);
      const p: Readonly<Record<string, unknown>> = isRecord(params) ? params : {};
      if (m === "export_code") return { code: xmlToShareCode(currentXml), xml: currentXml };
      if (m === "save_xml") return { xml: currentXml };
      if (m === "import_code") {
        const code = readStringOr(p, "code");
        if (code.length > 0) currentXml = shareCodeToXml(code);
        return { ok: true };
      }
      if (m === "add_item") {
        const raw = readStringOr(p, "raw");
        const slotName = readStringOr(p, "slotName");
        addItemCalls.push({ slot: slotName, raw });
        nextItemId += 1;
        const idStr = String(nextItemId);
        const withBonded = `${raw}\n{enchant}{rune}Bonded: +20 to maximum Life`;
        currentXml = currentXml.replace(
          '    <ItemSet id="1">',
          `    <Item id="${idStr}">\n${withBonded}\n    </Item>\n    <ItemSet id="1">`,
        );
        currentXml = currentXml.replace(
          new RegExp(`(<Slot\\s+name="${slotName}"\\s+itemId=")\\d+(")`, "i"),
          `$1${idStr}$2`,
        );
        return { ok: true, item: { id: nextItemId } };
      }
      if (m === "equip_item") return { ok: true };
      if (m === "get_build_info") {
        return {
          level: 94,
          classId: 6,
          className: "Warrior",
          ascendClassName: "Titan",
          treeVersion: "1_0",
          pob2Version: "0.27.0",
          points: { used: 95, total: 115 },
        };
      }
      if (m === "get_stats") {
        const tacatiCount = countArmourTacati(currentXml);
        return makeStatsPayload(
          300_000,
          80_000 + tacatiCount * 5_000,
          Math.min(75, 50 + tacatiCount * 13),
        );
      }
      if (m === "list_items") {
        const wId = parseSlotItemId(currentXml, "Weapon 1");
        const hId = parseSlotItemId(currentXml, "Helmet");
        const bId = parseSlotItemId(currentXml, "Body Armour");
        return {
          slots: [
            { name: "Weapon 1", selItemId: Number(wId), shown: true },
            { name: "Helmet", selItemId: Number(hId), shown: true },
            { name: "Body Armour", selItemId: Number(bId), shown: true },
          ],
          items: [
            {
              id: Number(wId),
              slot: "Weapon 1",
              name: "Great Club",
              baseName: "Great Hammer",
              type: "Two Handed Mace",
              rarity: "RARE",
              raw: extractItemById(currentXml, wId),
            },
            {
              id: Number(hId),
              slot: "Helmet",
              name: "Iron Helm",
              baseName: "Elite Greathelm",
              type: "Helmet",
              rarity: "RARE",
              raw: extractItemById(currentXml, hId),
            },
            {
              id: Number(bId),
              slot: "Body Armour",
              name: "乱世 保身",
              baseName: "Slipstrike Vest",
              type: "Body Armour",
              rarity: "RARE",
              raw: extractItemById(currentXml, bId),
            },
          ],
          itemSets: [],
          activeItemSetId: 1,
        };
      }
      if (m === "list_skills") {
        return {
          mainSocketGroup: 1,
          groups: [
            {
              enabled: true,
              label: "Thunderous Impact",
              gems: [{ name: "Thunderous Impact", enabled: true, support: false }],
            },
          ],
          skillWeaponSets: [],
          skillSets: [],
          activeSkillSetId: 1,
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
            Chaos: { total: 50, max: 75, overcap: 0 },
          },
        };
      }
      if (m === "item_tooltip") throw new Error("skip primary rune eval");
      if (m === "eval_honest_dehydration") return { dpsInflationRatio: 1.0, scenarios: {} };
      if (m === "get_tree_state") {
        return { allocatedNodes: [100, 200], overrides: {}, points: { used: 95, total: 115 } };
      }
      if (m === "red_text_probe") return { items: [], passives: [], unsimulatedSkills: [] };
      return { ok: true };
    },
  };

  return { worker, addItemCalls };
}

describe("extreme base XML calibration alignment and boss-tier chaos remediation convergence", () => {
  it("aligns exported extreme-base.xml mainSocketGroup with auto-calibrated skill while keeping source slot unmodified", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-base-align-"));
    try {
      const mock = createCalibratedSkillMockWorker(CALIBRATION_BASE_XML);
      const out = await runExtremePipeline(mock.worker, {
        targetSlot: "main",
        profile: "budget",
        outDir: tmpDir,
        maxRounds: 1,
        maxSeconds: 60,
        offline: true,
        autonomous: true,
      });
      const parsed = ExtremeOutputSchema.parse(out);

      assert.equal(parsed.baseline.dps, 265_000);
      assert.equal(parsed.baseline.originalMainSocketGroup, 2);
      assert.equal(parsed.baseline.selectedMainSocketGroup, 1);
      assert.equal(parsed.baseline.mainSocketGroupCalibrated, true);
      assert.equal(parsed.baseline.originalMainSkillName, "Shroud");
      assert.equal(parsed.baseline.selectedMainSkillName, "Thunderous Impact");

      const baseDisk = fs.readFileSync(parsed.artifacts?.baseXmlPath ?? "", "utf8");
      const candDisk = fs.readFileSync(parsed.tiers[0]?.exportXmlPath ?? "", "utf8");
      assert.ok(baseDisk.includes('mainSocketGroup="1"'), baseDisk);
      assert.ok(candDisk.includes('mainSocketGroup="1"'), candDisk);

      const md = formatExtremeMarkdownReport(parsed);
      assert.ok(md.includes("SkillGroup#2 (Shroud) -> SkillGroup#1 (Thunderous Impact)"), md);

      assert.equal(parsed.hygiene.sourceUnmodified, true);
      assert.equal(sha256Hex(mock.getCurrentXml()), sha256Hex(CALIBRATION_BASE_XML));
      assert.ok(mock.getCurrentXml().includes('mainSocketGroup="2"'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("converges boss tier chaos resistance to 75% with 2x Soul Core of Tacati without wasting attempts on weapon/enemy-curse slots or 85% soft-cap bailout", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-boss-chaos-"));
    try {
      const assets = locatePoe2Assets({});
      const mock = createBossChaosMockWorker(BOSS_CHAOS_BASE_XML);
      let fakeNow = 1_000_000;
      let callIdx = 0;

      const out = await runExtremePipeline(mock.worker, {
        targetSlot: "main",
        profile: "all",
        chaosFloor: 75,
        overcap: 15,
        maxRounds: 3,
        maxSeconds: 100,
        outDir: tmpDir,
        offline: true,
        autonomous: true,
        assetsDir: assets.assetsRoot,
        nowMs: () => {
          callIdx += 1;
          if (callIdx > 80) {
            fakeNow = 1_090_000;
          }
          return fakeNow;
        },
      });
      const parsed = ExtremeOutputSchema.parse(out);
      assert.equal(parsed.tiers.length, 4);

      assert.equal(
        mock.addItemCalls.some(
          (c) => c.slot === "Weapon 1" && c.raw.includes("Soul Core of Tacati"),
        ),
        false,
        "Weapon 1 must not be tried for Soul Core of Tacati armour chaos resistance remediation",
      );
      assert.equal(
        mock.addItemCalls.some((c) => c.raw.includes("Tacati's Soul Core of Affliction")),
        false,
        "Enemy-curse chaos resist core must not be selected for player chaos resistance remediation",
      );

      for (const tier of parsed.tiers) {
        assert.equal(
          tier.hardFloorsMet,
          true,
          `Expected tier '${tier.tier}' to converge chaos resistance to 75%, notes=${JSON.stringify(tier.cliffRemediationNotes)}`,
        );
        assert.equal(tier.converged, true, `Expected tier '${tier.tier}' converged=true`);
        const tacatiSteps = tier.selectedCandidates.filter((c) =>
          c.label.includes("Soul Core of Tacati"),
        );
        assert.equal(
          tacatiSteps.length,
          2,
          `Expected 2x Soul Core of Tacati in tier '${tier.tier}'`,
        );

        const candXml = fs.readFileSync(tier.exportXmlPath ?? "", "utf8");
        assert.equal(candXml.includes("Bonded:"), false);
        assert.ok(candXml.includes("乱世 保身"));
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refunds reclaimed Round-1 primary rune cost into remainingBudgetCap before 7-Gate budget check", async () => {
    const assets = locatePoe2Assets({});
    const singleSocketXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="94" className="Warrior" ascendClassName="Titan" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="6" ascendClassId="1" nodes="100,200"/></Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Great Club
Great Hammer
Sockets: S
Implicits: 0
Adds 50 to 100 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Iron Helm
Elite Greathelm
Implicits: 0
+80 to maximum Life
</Item>
    <Item id="3">Rarity: RARE
乱世 保身
Slipstrike Vest
Sockets: S
Implicits: 0
+150 to maximum Life
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Helmet" itemId="2"/>
      <Slot name="Body Armour" itemId="3"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" label="Thunderous Impact"><Gem nameSpec="Thunderous Impact" skillId="TriggeredThunderousImpactPlayer" enabled="true" level="20" quality="20"/></Skill></SkillSet></Skills>
</PathOfBuilding2>`;

    // Single-socket Body Armour starts at 62% ChaosRes (needs 1x Soul Core of Tacati = +13% -> 75%).
    // Round 1 equips a 0.5 div primary DPS rune consuming 100% of budgetDiv=0.5 (remaining=0).
    // Round 2 reclaims that socket for Soul Core of Tacati (~0.15 div): refunding 0.5 div first
    // gives remainingBudgetCap=0.5 >= 0.15 so G6_COST_REALISM approves the net-cheaper swap!
    const mock = createBossChaosMockWorker(singleSocketXml);
    const wrappedWorker: AnalyzerWorker = {
      ...mock.worker,
      async call(method, params) {
        const res = await mock.worker.call(method, params);
        if (String(method) === "get_stats" && isRecord(res.stats)) {
          const curChaos = Number(res.stats.ChaosResist ?? 50);
          return { stats: { ...res.stats, ChaosResist: Math.min(75, curChaos + 12) } };
        }
        return res;
      },
    };
    const primaryRuneRaw = [
      "Rarity: RARE",
      "乱世 保身",
      "Slipstrike Vest",
      "Sockets: S",
      "Rune: Perfect Body Rune",
      "Implicits: 1",
      "{enchant}{rune}+90 to maximum Life",
      "+150 to maximum Life",
    ].join("\n");

    const out = await runExtremePipeline(wrappedWorker, {
      targetSlot: "main",
      profile: "budget",
      budgetDiv: 0.5,
      chaosFloor: 75,
      overcap: 15,
      maxRounds: 2,
      maxSeconds: 60,
      offline: true,
      autonomous: true,
      assetsDir: assets.assetsRoot,
      extraCandidates: [
        {
          id: "rune:body_armour:perfect_body_rune_tight_budget",
          label: "Socket #1 on Body Armour: Perfect Body Rune",
          kind: "rune",
          tierHint: "budget",
          slot: "Body Armour",
          baseName: "Slipstrike Vest",
          deltaDpsPct: 3,
          deltaEhpPct: 5,
          estimatedCostDiv: 0.5,
          mutation: { kind: "equip_item", slot: "Body Armour", rawItemText: primaryRuneRaw },
        },
      ],
    });
    const parsed = ExtremeOutputSchema.parse(out);
    const tier = parsed.tiers[0];
    assert.ok(tier !== undefined);
    assert.equal(tier.hardFloorsMet, true, JSON.stringify(tier.cliffRemediationNotes));
    assert.ok(
      tier.selectedCandidates.some((c) => c.label.includes("Soul Core of Tacati")),
      JSON.stringify(tier.selectedCandidates),
    );
    assert.equal(
      tier.selectedCandidates.some((c) => c.label.includes("Perfect Body Rune")),
      false,
      "Overwritten Round-1 rune should be removed after reclamation",
    );
    assert.ok(
      tier.cliffRemediationNotes.some((n) => n.includes("reclaimed")),
      JSON.stringify(tier.cliffRemediationNotes),
    );
  });
});
