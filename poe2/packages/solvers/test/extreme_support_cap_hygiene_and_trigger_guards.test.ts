// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  decodeXmlEntitiesLinear,
  evaluateTriggerModel,
  hasTriggerSkillAssociation,
  insertSupportGemIntoSkillGroupXml,
  inspectXmlHygiene,
  parseRuneInstillCatalog,
  replaceSupportGemInSkillGroupXml,
  type StatSnapshot,
  solveFixGaps,
  updateBuildMainSocketGroupXml,
} from "@pob4agents/solvers";
import {
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  evaluateCandidateSevenGates,
} from "../src/extreme/p4_veto.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_PATH = path.resolve(HERE, "../../../../assets/data/rune_instill_catalog.json.gz");

function loadCatalog() {
  const raw: unknown = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
  const parsed = parseRuneInstillCatalog(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    throw new Error("failed to parse rune instill catalog");
  }
  return parsed.value;
}

describe("extreme 5-support cap, in-place replacement, trigger association, crit lock, and Verisium hygiene", () => {
  it("blocks appending a 6th support to a full 5-support group and supports in-place replacement", () => {
    const sixLinkXml = `<PathOfBuilding2>
  <Build level="92" mainSocketGroup="1"/>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="Storm Caster Setup">
        <Gem nameSpec="Storm Caster" skillId="ByrnabasTornadoLightningPlayer" gemId="Metadata/Items/Gems/SkillGemByrnabasTornadoLightning" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Lundara&apos;s Gale" skillId="SupportLundarasGalePlayer" gemId="Metadata/Items/Gem/SupportGemLundarasGale" level="1" quality="0" enabled="true"/>
        <Gem nameSpec="Projectile Acceleration" skillId="SupportProjectileAccelerationPlayer" gemId="Metadata/Items/Gems/SupportGemAcceleration" level="1" quality="0" enabled="true"/>
        <Gem nameSpec="Execute III" skillId="SupportExecutePlayerThree" gemId="Metadata/Items/Gems/SupportGemExecuteThree" level="1" quality="0" enabled="true"/>
        <Gem nameSpec="Zenith II" skillId="SupportZenithPlayerTwo" gemId="Metadata/Items/Gem/SupportGemZenithTwo" level="1" quality="0" enabled="true"/>
        <Gem nameSpec="Sione&apos;s Temper" skillId="SupportWildshardsPlayerThree" gemId="Metadata/Items/Gem/SupportGemWildshardsThree" level="1" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

    // Must refuse to append a 6th support (7-link)
    const addAttempt = insertSupportGemIntoSkillGroupXml(sixLinkXml, 1, {
      nameSpec: "Lightning Mastery",
      skillId: "SupportLightningMasteryPlayer",
    });
    assert.equal(addAttempt.inserted, false);
    assert.equal(addAttempt.xml, sixLinkXml);

    // Must refuse to replace index #1 (the active skill)
    const badReplace = replaceSupportGemInSkillGroupXml(sixLinkXml, 1, 1, {
      nameSpec: "Lightning Mastery",
      skillId: "SupportLightningMasteryPlayer",
    });
    assert.equal(badReplace.replaced, false);

    // Must replace support #3 (Projectile Acceleration) in-place, preserving 6 total gems
    const okReplace = replaceSupportGemInSkillGroupXml(
      sixLinkXml,
      1,
      3,
      {
        nameSpec: "Lightning Mastery",
        skillId: "SupportLightningMasteryPlayer",
        gemId: "Metadata/Items/Gems/SupportGemLightningMastery",
        level: 1,
        quality: 0,
      },
      "Projectile Acceleration",
    );
    assert.equal(okReplace.replaced, true);
    assert.ok(okReplace.xml.includes('nameSpec="Lightning Mastery"'));
    assert.equal(okReplace.xml.includes('nameSpec="Projectile Acceleration"'), false);
    const gemCount = (okReplace.xml.match(/<Gem\b/g) ?? []).length;
    assert.equal(gemCount, 6);

    const updatedMain = updateBuildMainSocketGroupXml(okReplace.xml, 2);
    assert.ok(updatedMain.includes('mainSocketGroup="2"'));
  });

  it("only associates trigger skills with genuinely triggered primary skills (rejects Shroud + Leap Slam mismatch)", () => {
    assert.equal(
      hasTriggerSkillAssociation({
        primarySkillName: "Shroud",
        primarySkillId: "ShroudPlayer",
        primarySkillTypes: ["Attack", "Melee", "Area"],
        candidateTriggerSkill: "Leap Slam",
      }),
      false,
    );
    assert.equal(
      hasTriggerSkillAssociation({
        primarySkillName: "Thunderous Impact",
        primarySkillId: "TriggeredThunderousImpactPlayer",
        primarySkillSource: "Item:8:Thunderstep, Runemastered Studded Boots",
        candidateTriggerSkill: "Leap Slam",
      }),
      true,
    );
    assert.equal(
      hasTriggerSkillAssociation({
        primarySkillName: "Leap Slam",
        primarySkillId: "LeapSlamPlayer",
        candidateTriggerSkill: "Leap Slam",
      }),
      true,
    );
  });

  it("vetoes Controlled Destruction on Crit builds under G2_TAG_LOCK while permitting non-Crit builds", () => {
    const controlledDestruction: ExtremeCandidateInput = {
      id: "support:controlled_destruction",
      label: "Support: Controlled Destruction (replaces Projectile Acceleration)",
      kind: "support",
      tierHint: "budget",
      slot: "SkillGroup#6",
      gemName: "Controlled Destruction",
      disablesCrit: true,
      deltaDpsPct: 19.3,
      deltaEhpPct: 0,
    };
    const baseCtx: ExtremeVetoContext = {
      ascendancyName: "Infernalist",
      triggerModel: evaluateTriggerModel({
        skillName: "Storm Caster",
        avgHit: 2000,
        rawPanelDps: 2000,
        durationSec: 6,
        spawnIntervalSec: 0.2,
        activeLimit: 2,
      }),
      overcapTarget: 15,
      chaosFloor: 75,
      hasRakiataInversion: false,
      hasLuckyAlready: false,
      hasRunicWard: false,
      hasKalandrasTouch: false,
      isCritBuild: true,
    };

    const vetoRes = evaluateCandidateSevenGates(controlledDestruction, baseCtx);
    assert.equal(vetoRes.verdict, "VETOED");
    assert.ok(vetoRes.ledgerEntries.some((e) => e.gateId === "G2_TAG_LOCK"));

    const nonCritRes = evaluateCandidateSevenGates(controlledDestruction, {
      ...baseCtx,
      isCritBuild: false,
      hasCritTriggerOrDependency: false,
    });
    assert.equal(nonCritRes.verdict, "SURVIVED");
  });

  it("limits verisiumAnvilAlerts to forgeable armour/weapon slots and decodes XML entities like &apos;", () => {
    assert.equal(
      decodeXmlEntitiesLinear("Pale Sovereign&apos;s Demand &amp; &quot;Test&quot; &#65;"),
      'Pale Sovereign\'s Demand & "Test" A',
    );
    // Bounds check: surrogate & out-of-range numeric refs stay untouched
    assert.equal(decodeXmlEntitiesLinear("x&#99999999;y&#xD800;z"), "x&#99999999;y&#xD800;z");

    const xml = `<PathOfBuilding2>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: UNIQUE
Grip of Kulemak
Abyssal Signet
LevelReq: 0
Implicits: 0
    </Item>
    <Item id="2">
Rarity: UNIQUE
Surefooted Sigil
Jade Amulet
LevelReq: 8
Implicits: 0
    </Item>
    <Item id="3">
Rarity: UNIQUE
Byrnabas
Wide Belt
LevelReq: 14
Implicits: 0
    </Item>
    <Item id="4">
Rarity: UNIQUE
Pale Sovereign&apos;s Demand
Diamond
LevelReq: 0
Implicits: 0
    </Item>
    <Item id="5">
Rarity: UNIQUE
The Megalomaniac
Diamond
LevelReq: 0
Implicits: 0
    </Item>
    <Item id="6">
Rarity: UNIQUE
Heart of the Well
Diamond
LevelReq: 0
Implicits: 0
    </Item>
    <Item id="7">
Rarity: UNIQUE
Sovereign&apos;s Bracers
Goldcast Cuffs
LevelReq: 33
Implicits: 0
    </Item>
    <ItemSet id="1">
      <Slot name="Ring 2" itemId="1"/>
      <Slot name="Amulet" itemId="2"/>
      <Slot name="Belt" itemId="3"/>
      <Slot name="Gloves" itemId="7"/>
    </ItemSet>
  </Items>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="100,200,300">
      <Sockets>
        <Socket itemId="4" nodeId="100"/>
        <Socket itemId="5" nodeId="200"/>
        <Socket itemId="6" nodeId="300"/>
      </Sockets>
    </Spec>
  </Tree>
</PathOfBuilding2>`;

    const hygiene = inspectXmlHygiene(xml);
    assert.equal(hygiene.verisiumAnvilAlerts.length, 1);
    const alert = hygiene.verisiumAnvilAlerts[0] ?? "";
    assert.ok(alert.includes("Gloves (Sovereign's Bracers, LevelReq 33 <= 55)"), alert);
    assert.equal(alert.includes("&apos;"), false);
    assert.equal(hygiene.missingUniqueMetadata[0]?.slot, "Jewel 200");
  });

  it("defaults solveFixGaps chaosTarget to 75 when omitted", () => {
    const catalog = loadCatalog();
    const snap: StatSnapshot = {
      level: 94,
      ascendancy: "Titan",
      strVal: 200,
      reqStr: 150,
      dexVal: 100,
      reqDex: 90,
      intVal: 150,
      reqInt: 70,
      fireTotal: 95,
      fireMax: 75,
      coldTotal: 95,
      coldMax: 75,
      lightningTotal: 95,
      lightningMax: 75,
      chaosTotal: 50,
      chaosMax: 75,
      spiritTotal: 100,
      spiritReserved: 0,
      spiritUnreserved: 100,
      combinedDps: 100_000,
      totalEhp: 25_000,
      giantsBlood: false,
      ws2ReqStr: 0,
      ws2ReqDex: 0,
      ws2ReqInt: 0,
      ws2StrVal: null,
      ws2DexVal: null,
      ws2IntVal: null,
    };
    const report = solveFixGaps({
      current: snap,
      bareNet: snap,
      slots: [],
      attrNodes: [],
      catalog,
    });
    assert.equal(report.chaosTarget, 75);
    assert.equal(report.allHardFloorsMet, false);
    assert.equal(report.resistanceAuditAfter.chaosFloorPct, 75);
  });
});
