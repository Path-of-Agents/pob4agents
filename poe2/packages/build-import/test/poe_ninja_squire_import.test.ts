// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { xmlToShareCode } from "@pob4agents/core";
import {
  hasSquireBuildSignal,
  parseSquireSignalsFromXml,
  SQUIRE_ASCENDANCY_NODE_ID,
} from "@pob4agents/game-data";
import { createNetHttpClient } from "@pob4agents/platform";
import { resolvePoeNinjaCharacterBuild } from "../src/build_import/poe_ninja.js";

const SQUIRE_FIVE_SLOT_2H_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="97" className="Duelist" ascendClassName="Knight" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="39383,15395,${SQUIRE_ASCENDANCY_NODE_ID}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true">
        <Gem skillId="SwordSlashPlayer" nameSpec="Sword Slash" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" label="Summon Squire">
        <Gem skillId="SquireCompanionPlayer" gemId="Metadata/Items/Gems/SkillGemAscendancySquireCompanion" nameSpec="Summon Squire" level="20" quality="0" enabled="true"/>
        <Gem skillId="ShatteringPalmPlayer" nameSpec="Shattering Palm" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1" useSecondWeaponSet="false" weaponSet="1">
    <Item id="1">
Rarity: RARE
Rally Vanguard Blade
Broadsword
Implicits: 0
+42 to Strength
Nearby Allies deal 28% increased Damage (Rally)
    </Item>
    <Item id="101">
Rarity: UNIQUE
Pillar of the Caged God
Long Quarterstaff
Sockets: S S
Implicits: 0
{rune}Adds 7 to 12 Physical Damage
{rune}Adds 7 to 12 Physical Damage
2% increased Weapon Damage per 5 Strength
    </Item>
    <Item id="102">
Rarity: UNIQUE
Crown of Eyes
Vermeil Circlet
Sockets: S
Implicits: 0
{rune}+12% to Fire Resistance
Increases and Reductions to Spell Damage also apply to Attacks
    </Item>
    <Item id="103">
Rarity: UNIQUE
Irongrasp
Iron Cuirass
Sockets: S S
Implicits: 0
{rune}+40 to maximum Life
+50 to Strength
    </Item>
    <Item id="104">
Rarity: RARE
Apocalypse Nails
Baroque Gloves
Sockets: S
Implicits: 0
{rune}+10% to Cold Resistance
+35 to Strength
    </Item>
    <Item id="105">
Rarity: UNIQUE
Wake of Destruction
Secured Boots
Sockets: S
Implicits: 0
{rune}+10% to Lightning Resistance
25% increased Movement Speed
    </Item>
    <ItemSet id="1" title="Default" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
    <ItemSet id="2" useSecondWeaponSet="false" weaponSet="1" title="[Squire] Equipment">
      <Slot name="Weapon 1" itemId="101"/>
      <Slot name="Helmet" itemId="102"/>
      <Slot name="Body Armour" itemId="103"/>
      <Slot name="Gloves" itemId="104"/>
      <Slot name="Boots" itemId="105"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

const SQUIRE_SIX_SLOT_1H_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" className="Duelist" ascendClassName="Knight" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="39383,15395,${SQUIRE_ASCENDANCY_NODE_ID}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true">
        <Gem skillId="SquireCompanionPlayer" nameSpec="Summon Squire" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Player Sword
Broadsword</Item>
    <Item id="201">Rarity: RARE
Squire Blade
Broadsword</Item>
    <Item id="202">Rarity: RARE
Squire Offhand
Broadsword</Item>
    <Item id="203">Rarity: RARE
Squire Helm
Soldier Greathelm</Item>
    <Item id="204">Rarity: RARE
Squire Chest
Maraketh Cuirass</Item>
    <Item id="205">Rarity: RARE
Squire Gloves
Baroque Gloves</Item>
    <Item id="206">Rarity: RARE
Squire Boots
Cinched Boots</Item>
    <ItemSet id="1" title="Default">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
    <ItemSet id="2" title="[Squire] Equipment">
      <Slot name="Weapon 1" itemId="201"/>
      <Slot name="Weapon 2" itemId="202"/>
      <Slot name="Helmet" itemId="203"/>
      <Slot name="Body Armour" itemId="204"/>
      <Slot name="Gloves" itemId="205"/>
      <Slot name="Boots" itemId="206"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

async function resolveMockPoeNinjaXml(xml: string) {
  const code = xmlToShareCode(xml);
  const client = createNetHttpClient({
    transport: async (req) => {
      if (req.url.includes("snapshot-versions")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(
            JSON.stringify([
              {
                url: "conquerorsofwraeclast",
                snapshotName: "conquerors-of-wraeclast",
                overviewType: 0,
              },
            ]),
          ),
          finalUrl: req.url,
        };
      }
      return {
        status: 200,
        headers: { "content-type": "text/plain" },
        body: Buffer.from(code),
        finalUrl: req.url,
      };
    },
  });
  return resolvePoeNinjaCharacterBuild(
    "https://poe.ninja/poe2/builds/conquerorsofwraeclast/character/Synth-1/SquireHero",
    {
      leagueSlug: "conquerorsofwraeclast",
      account: "Synth-1",
      characterName: "SquireHero",
      type: "exp",
    },
    { client, resolveHost: async () => ["93.184.216.34"] },
  );
}

describe("poe.ninja Knight Squire XML preservation and upstream-gap warning", () => {
  it("preserves 5-slot 2H (Pillar of the Caged God + runes) and 6-slot [Squire] ItemSets verbatim with zero player contamination", async () => {
    const fiveSlot = await resolveMockPoeNinjaXml(SQUIRE_FIVE_SLOT_2H_XML);
    assert.deepEqual(fiveSlot.warnings, []);
    assert.equal(hasSquireBuildSignal(fiveSlot.xml), true);

    const sig5 = parseSquireSignalsFromXml(fiveSlot.xml);
    assert.equal(sig5.hasAscendancyNode, true);
    assert.equal(sig5.hasSquireSkill, true);
    assert.equal(sig5.hasSquireItemSet, true);
    assert.equal(sig5.activeItemSetId, 1);
    const squireSet5 = sig5.itemSets.find((s) => s.title === "[Squire] Equipment");
    assert.ok(squireSet5 !== undefined);
    assert.deepEqual(
      squireSet5.slots.map((s) => [s.name, s.itemId]),
      [
        ["Weapon 1", 101],
        ["Helmet", 102],
        ["Body Armour", 103],
        ["Gloves", 104],
        ["Boots", 105],
      ],
    );
    assert.match(fiveSlot.xml, /Pillar of the Caged God/);
    assert.match(fiveSlot.xml, /\{rune\}Adds 7 to 12 Physical Damage/);
    assert.match(fiveSlot.xml, /<Items activeItemSet="1"/);

    const sixSlot = await resolveMockPoeNinjaXml(SQUIRE_SIX_SLOT_1H_XML);
    assert.deepEqual(sixSlot.warnings, []);
    const sig6 = parseSquireSignalsFromXml(sixSlot.xml);
    const squireSet6 = sig6.itemSets.find((s) => s.title === "[Squire] Equipment");
    assert.equal(squireSet6?.slots.length, 6);
    assert.equal(sig6.activeItemSetId, 1);
  });

  it("emits concise upstream-accurate missing-gear warning within 260B intake pin budget when [Squire] ItemSet is absent", async () => {
    const missingGearXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="97" className="Duelist" ascendClassName="Knight"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="39383,${SQUIRE_ASCENDANCY_NODE_ID}"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true"><Gem skillId="SquireCompanionPlayer" nameSpec="Summon Squire" level="20" quality="0" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items>
</PathOfBuilding2>`;

    const res = await resolveMockPoeNinjaXml(missingGearXml);
    assert.equal(res.warnings.length, 1);
    const warn = res.warnings[0] ?? "";
    assert.match(warn, /poe\.ninja PoB2 export does not include Knight Squire's 6-slot equipment/);
    assert.match(warn, /Cloudflare-gated/);
    assert.match(warn, /PoB2 XML\/pobb\.in/);
    assert.match(warn, /d2core/);
    assert.ok(
      Buffer.byteLength(`[squire-6slot-missing] ${warn}`, "utf8") <= 260,
      `Pinned warning must stay <= 260B to avoid intake tail truncation, got ${Buffer.byteLength(`[squire-6slot-missing] ${warn}`, "utf8")}B`,
    );
  });

  it("ignores prototype-polluting and non-Squire slot names safely and keeps non-Squire builds silent", async () => {
    const hostileSlotsXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" className="Duelist" ascendClassName="Knight"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="${SQUIRE_ASCENDANCY_NODE_ID}"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Player Sword
Broadsword</Item>
    <Item id="301">Rarity: RARE
Squire Helm
Soldier Greathelm</Item>
    <ItemSet id="1" title="Default"><Slot name="Weapon 1" itemId="1"/></ItemSet>
    <ItemSet id="2" title="[Squire] Equipment">
      <Slot name="__proto__" itemId="301"/>
      <Slot name="constructor" itemId="301"/>
      <Slot name="toString" itemId="301"/>
      <Slot name="Ring 1" itemId="301"/>
      <Slot name="Helmet" itemId="301"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;
    const hostileRes = await resolveMockPoeNinjaXml(hostileSlotsXml);
    const hostileSig = parseSquireSignalsFromXml(hostileRes.xml);
    const set = hostileSig.itemSets.find((s) => s.title === "[Squire] Equipment");
    assert.deepEqual(set?.slots, [{ name: "Helmet", itemId: 301 }]);
    assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);

    const nonSquireXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" className="Ranger" ascendClassName="Deadeye"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="1,2,3"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items>
</PathOfBuilding2>`;
    const nonSquireRes = await resolveMockPoeNinjaXml(nonSquireXml);
    assert.deepEqual(nonSquireRes.warnings, []);
    assert.equal(hasSquireBuildSignal(nonSquireRes.xml), false);
  });
});
