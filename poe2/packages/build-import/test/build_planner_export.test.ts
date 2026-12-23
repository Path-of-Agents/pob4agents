// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, xmlToShareCode } from "@pob4agents/core";
import {
  exportPob2CodeToBuildPlanner,
  exportPob2XmlToBuildPlanner,
} from "../src/build_export/build_planner.js";
import {
  resolvePoe2GameBuildsDir,
  sanitizeBuildPlannerFilename,
  WINDOWS_FOLDERID_DOCUMENTS_GUID,
  writeBuildPlannerFileToGameDir,
} from "../src/build_export/build_planner_gamedir.js";
import { assertValidInventorySlot } from "../src/build_export/build_planner_items.js";
import {
  assertValidWeaponSet,
  loadBundledTree10Index,
} from "../src/build_export/build_planner_tree.js";
import type {
  BuildPlannerPassiveEntry,
  KnownFolderExecRunner,
} from "../src/build_export/build_planner_types.js";

function passiveId(entry: BuildPlannerPassiveEntry): string {
  return typeof entry === "string" ? entry : entry.id;
}

function passiveWeaponSet(entry: BuildPlannerPassiveEntry): number | undefined {
  return typeof entry === "string" ? undefined : entry.weapon_set;
}

const FULL_DUELIST_WS3_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1" />
  <Tree activeSpec="1">
    <Spec title="Endgame" treeVersion="1_0" classId="3" ascendClassId="1" nodes="4,52,55,60,65,71,722,37">
      <WeaponSet1 nodes="55" />
      <WeaponSet2 nodes="60,65" />
      <WeaponSet3 nodes="71,65" />
      <Overrides>
        <AttributeOverride strNodes="722" dexNodes="" intNodes="" />
      </Overrides>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="Main Clear">
        <Gem enabled="true" nameSpec="Earthquake" gemId="Metadata/Items/Gems/SkillGemEarthquake" skillId="EarthquakePlayer" level="20" quality="20" />
        <Gem enabled="true" nameSpec="Fast Forward" gemId="Metadata/Items/Gems/SupportGemFastForward" skillId="SupportFastForwardPlayer" level="20" />
        <Gem enabled="true" nameSpec="Abiding Hex" skillId="SupportAbidingHexPlayer" level="20" />
        <Gem enabled="false" nameSpec="Disabled Support" gemId="Metadata/Items/Gems/SupportGemDisabled" />
      </Skill>
      <Skill enabled="true" label="Trigger">
        <Gem enabled="true" nameSpec="Cast on Critical" gemId="Metadata/Items/Gems/MetaGemCastOnCritical" />
        <Gem enabled="true" nameSpec="Boneshatter" gemId="Metadata/Items/Gems/SkillGemBoneshatter" />
        <Gem enabled="true" nameSpec="Aftershock" gemId="Metadata/Items/Gems/SupportGemAftershock" />
      </Skill>
      <Skill enabled="true" source="Item:1:Weapon 1">
        <Gem enabled="true" nameSpec="Granted Strike" skillId="ItemGrantedStrike" />
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: UNIQUE
Ingenuity
Utility Belt
--------
+2 Charm Slots
45% increased bonuses gained from Equipped Rings
    </Item>
    <Item id="2">
Rarity: RARE
Doom Cleaver
Expert Greathammer
--------
Adds 40 to 80 Physical Damage
18% increased Attack Speed
    </Item>
    <Item id="3">
Rarity: MAGIC
Ultimate Life Flask
--------
Recovers 920 Life over 3 Seconds
    </Item>
    <Item id="4">
Rarity: MAGIC
Ultimate Mana Flask
--------
Recovers 450 Mana over 3 Seconds
    </Item>
    <Item id="5">
Rarity: MAGIC
Thawing Charm
--------
Used when you become Frozen
    </Item>
    <Item id="6">
Rarity: MAGIC
Stone Charm
--------
Used when you become Stunned
    </Item>
    <Item id="7">
Rarity: MAGIC
Antidote Charm
--------
Used when you become Poisoned
    </Item>
    <Item id="8">
Rarity: MAGIC
Grounding Charm
--------
Used when you become Shocked
    </Item>
    <Item id="9">
Rarity: MAGIC
Dousing Charm
--------
Used when you become Ignited
    </Item>
    <Item id="10">
Rarity: UNIQUE
Golden Charm
Golden Charm
--------
20% increased Rarity of Items found
    </Item>
    <Item id="11">
Rarity: MAGIC
Overflow Charm
    </Item>
    <ItemSet id="1">
      <Slot name="Belt" itemId="1" />
      <Slot name="Weapon 1" itemId="2" />
      <Slot name="Flask 1" itemId="3" />
      <Slot name="Flask 2" itemId="4" />
      <Slot name="Charm 1" itemId="5" />
      <Slot name="Charm 2" itemId="6" />
      <Slot name="Charm 3" itemId="7" />
      <Slot name="Charm 4" itemId="8" />
      <Slot name="Charm 5" itemId="9" />
      <Slot name="Charm 6" itemId="10" />
      <Slot name="Charm 7" itemId="11" />
      <Slot name="Jewel 26725" itemId="2" />
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

const MULTI_STAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Warrior" ascendClassName="Titan" mainSocketGroup="1" />
  <Tree activeSpec="3">
    <Spec title="Act 1-2 (Lv 1-25)" treeVersion="1_0" classId="6" ascendClassId="0" nodes="4,52,55">
      <WeaponSet1 nodes="55" />
    </Spec>
    <Spec title="Act 3-6 (Lv 26-65)" treeVersion="1_0" classId="6" ascendClassId="1" nodes="4,52,60">
      <WeaponSet2 nodes="60" />
    </Spec>
    <Spec title="Endgame (Lv 66-100)" treeVersion="1_0" classId="6" ascendClassId="1" nodes="4,55,60,71">
      <WeaponSet1 nodes="55" />
      <WeaponSet2 nodes="60" />
      <WeaponSet3 nodes="71" />
    </Spec>
  </Tree>
  <Skills activeSkillSet="3">
    <SkillSet id="1" title="Early">
      <Skill enabled="true">
        <Gem enabled="true" nameSpec="Earthquake" gemId="Metadata/Items/Gems/SkillGemEarthquake" />
        <Gem enabled="true" nameSpec="Fast Forward" gemId="Metadata/Items/Gems/SupportGemFastForward" />
      </Skill>
    </SkillSet>
    <SkillSet id="2" title="Mid">
      <Skill enabled="true">
        <Gem enabled="true" nameSpec="Earthquake" gemId="Metadata/Items/Gems/SkillGemEarthquake" />
        <Gem enabled="true" nameSpec="Fast Forward" gemId="Metadata/Items/Gems/SupportGemFastForward" />
      </Skill>
    </SkillSet>
    <SkillSet id="3" title="Endgame">
      <Skill enabled="true">
        <Gem enabled="true" nameSpec="Earthquake" gemId="Metadata/Items/Gems/SkillGemEarthquake" />
        <Gem enabled="true" nameSpec="Fast Forward" gemId="Metadata/Items/Gems/SupportGemFastForward" />
        <Gem enabled="true" nameSpec="Aftershock" gemId="Metadata/Items/Gems/SupportGemAftershock" />
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="3">
    <Item id="1">
Rarity: UNIQUE
Ingenuity
Utility Belt
--------
+2 Charm Slots
    </Item>
    <Item id="2">
Rarity: RARE
Starter Belt
Rawhide Belt
--------
+30 to maximum Life
    </Item>
    <ItemSet id="1">
      <Slot name="Belt" itemId="2" />
    </ItemSet>
    <ItemSet id="2">
      <Slot name="Belt" itemId="2" />
    </ItemSet>
    <ItemSet id="3">
      <Slot name="Belt" itemId="1" />
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

describe("PoE2 1.0 in-game .build JSON exporter (C6 Phase A)", () => {
  it("Invariant (1): emits weapon_set strictly in 0..3 (omitted=shared, 1..3=WS1..WS3) and rejects out-of-range sets", () => {
    const res = exportPob2XmlToBuildPlanner(FULL_DUELIST_WS3_XML, { lang: "en" });
    const passives = res.build.passives ?? [];
    assert.ok(passives.length >= 9);

    for (const p of passives) {
      const ws = passiveWeaponSet(p);
      if (ws !== undefined) {
        assert.ok(ws === 0 || ws === 1 || ws === 2 || ws === 3, `Unexpected weapon_set=${ws}`);
      }
    }

    // Shared node 4 -> compact string (weapon_set omitted)
    assert.ok(passives.includes("lightning14"));
    // Shared attribute override node 722 -> object without weapon_set, with additional_text
    const attrNode = passives.find((p) => typeof p !== "string" && p.id === "dexterity46");
    assert.ok(attrNode !== undefined && typeof attrNode !== "string");
    assert.equal(attrNode.weapon_set, undefined);
    assert.ok(attrNode.additional_text?.includes("Strength +5"));

    // WS1=55 (ailments38), WS2=60 (blind2) & 65 (chill_and_freeze19_), WS3=71 (physical58) & 65
    const wsByKey = new Set(
      passives.map((p) => `${passiveId(p)}:${String(passiveWeaponSet(p) ?? 0)}`),
    );
    assert.ok(wsByKey.has("ailments38:1"));
    assert.ok(wsByKey.has("blind2:2"));
    assert.ok(wsByKey.has("chill_and_freeze19_:2"));
    assert.ok(wsByKey.has("chill_and_freeze19_:3"));
    assert.ok(wsByKey.has("physical58:3"));
    assert.equal(res.stats.weaponSet1Nodes, 1);
    assert.equal(res.stats.weaponSet2Nodes, 2);
    assert.equal(res.stats.weaponSet3Nodes, 2);

    // Runtime range guard rejects invalid weapon_set values
    assert.throws(() => assertValidWeaponSet(-1), AppError);
    assert.throws(() => assertValidWeaponSet(4), AppError);
    assert.throws(() => assertValidWeaponSet(99), AppError);

    const invalidWeaponSetCases = [
      { label: "WeaponSet4", tags: `<WeaponSet4 nodes="4" />` },
      { label: "WeaponSet0", tags: `<WeaponSet0 nodes="4" />` },
      { label: "WeaponSet-1", tags: `<WeaponSet-1 nodes="4" />` },
      {
        label: "WeaponSet0+WeaponSet4",
        tags: `<WeaponSet0 nodes="4" />\n      <WeaponSet4 nodes="4" />`,
      },
    ];
    for (const tc of invalidWeaponSetCases) {
      const invalidWsXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Duelist" ascendClassName="Master at Arms" />
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="3" ascendClassId="1" nodes="4">
      ${tc.tags}
    </Spec>
  </Tree>
</PathOfBuilding2>`;
      assert.throws(
        () => exportPob2XmlToBuildPlanner(invalidWsXml, { lang: "en" }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-SCHEMA-RANGE",
        `Expected POE2-SCHEMA-RANGE for ${tc.label}`,
      );
    }
  });

  it("Invariant (2): emits ALL flasks + up to 6 charms under Flask1 with slot_x 0..7 and NEVER Charm1/Trinket1", () => {
    const res = exportPob2XmlToBuildPlanner(FULL_DUELIST_WS3_XML, { lang: "en" });
    const slots = res.build.inventory_slots ?? [];
    assert.ok(slots.length > 0);

    for (const s of slots) {
      assert.notEqual(s.inventory_id.toLowerCase(), "charm1");
      assert.notEqual(s.inventory_id.toLowerCase(), "trinket1");
    }

    const flaskSlots = slots.filter((s) => s.inventory_id === "Flask1");
    assert.equal(flaskSlots.length, 8, "Expected 2 flasks + 6 charms under Flask1");
    assert.deepEqual(
      flaskSlots.map((s) => s.slot_x),
      [0, 1, 2, 3, 4, 5, 6, 7],
    );
    assert.equal(res.stats.flaskAndCharmSlotCount, 8);
    assert.ok(
      res.warnings.some((w) => w.includes("Charm 7")),
      "Overflow Charm 7 should warn and not emit invalid slot_x",
    );

    assert.throws(
      () => assertValidInventorySlot({ inventory_id: "Charm1", slot_x: 0 }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-SCHEMA-INVARIANT",
    );
    assert.throws(
      () => assertValidInventorySlot({ inventory_id: "Trinket1", slot_x: 0 }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-SCHEMA-INVARIANT",
    );
    assert.throws(
      () => assertValidInventorySlot({ inventory_id: "Flask1", slot_x: 8 }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-SCHEMA-RANGE",
    );
  });

  it("Invariant (3): resolves 100% of bundled tree_1_0.lua.gz stringIds (>=5,422 nodes) and fails closed on unknown IDs", () => {
    const treeIndex = loadBundledTree10Index();
    assert.ok(
      treeIndex.nodesById.size >= 5422,
      `Expected >= 5,422 indexed stringIds in tree_1_0.lua.gz, got ${treeIndex.nodesById.size}`,
    );
    assert.equal(treeIndex.ascendancies.length, 27);
    for (const [id, meta] of treeIndex.nodesById) {
      assert.equal(meta.id, id);
      assert.ok(meta.stringId.length > 0 && meta.stringId !== "?");
    }

    const unknownNodeXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Witch" ascendClassName="Infernalist" />
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="4,999999,888888" />
  </Tree>
</PathOfBuilding2>`;

    assert.throws(
      () => exportPob2XmlToBuildPlanner(unknownNodeXml, { lang: "en" }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.message.includes("999999") &&
        err.message.includes("888888") &&
        err.message.includes("'?'"),
    );

    // Share-code wrapper resolves identically to XML
    const code = xmlToShareCode(FULL_DUELIST_WS3_XML);
    const fromCode = exportPob2CodeToBuildPlanner(code, { lang: "en" });
    assert.equal(fromCode.build.ascendancy, "Duelist1");
    assert.ok((fromCode.build.passives ?? []).every((p) => passiveId(p) !== "?"));
  });

  it("Invariant (4): omits unique_name by default for zh-CN/zh-TW and includes unique_name for en", () => {
    const enRes = exportPob2XmlToBuildPlanner(FULL_DUELIST_WS3_XML, { lang: "en" });
    const enBelt = (enRes.build.inventory_slots ?? []).find((s) => s.inventory_id === "Belt1");
    const enCharm6 = (enRes.build.inventory_slots ?? []).find(
      (s) => s.inventory_id === "Flask1" && s.slot_x === 7,
    );
    const enWeapon = (enRes.build.inventory_slots ?? []).find((s) => s.inventory_id === "Weapon1");
    assert.equal(enBelt?.unique_name, "Ingenuity");
    assert.equal(enCharm6?.unique_name, "Golden Charm");
    assert.equal(enWeapon?.unique_name, undefined, "Rare items must never emit unique_name");
    assert.equal(enRes.stats.uniqueNamesEmitted, 2);
    assert.equal(enRes.stats.uniqueNamesOmittedForLocale, 0);

    for (const zhLang of ["zh-CN", "zh-TW"] as const) {
      const zhRes = exportPob2XmlToBuildPlanner(FULL_DUELIST_WS3_XML, { lang: zhLang });
      const zhSlots = zhRes.build.inventory_slots ?? [];
      for (const s of zhSlots) {
        assert.equal(
          s.unique_name,
          undefined,
          `unique_name must be omitted by default for ${zhLang}`,
        );
      }
      const zhBelt = zhSlots.find((s) => s.inventory_id === "Belt1");
      assert.ok(zhBelt?.additional_text?.includes("Ingenuity"));
      assert.equal(zhRes.stats.uniqueNamesEmitted, 0);
      assert.equal(zhRes.stats.uniqueNamesOmittedForLocale, 2);
    }
  });

  it("Invariant (5): --merge-stages merges multiple <Spec>/<SkillSet>/<ItemSet> stages with clean level_interval spans", () => {
    const single = exportPob2XmlToBuildPlanner(MULTI_STAGE_XML, {
      lang: "en",
      mergeStages: false,
    });
    assert.equal(single.stats.stageCount, 1);
    assert.equal(single.build.ascendancy, "Warrior1");
    // Active spec #3 has 4 nodes (4, 55, 60, 71) without stage level_interval
    assert.equal((single.build.passives ?? []).length, 4);

    const merged = exportPob2XmlToBuildPlanner(MULTI_STAGE_XML, {
      lang: "en",
      mergeStages: true,
    });
    assert.equal(merged.mergeStages, true);
    assert.equal(merged.stats.stageCount, 3);
    assert.equal(merged.build.ascendancy, "Warrior1");
    assert.ok(merged.build.description?.includes("Lv 1-25"));
    assert.ok(merged.build.description?.includes("Lv 66-100"));

    const passives = merged.build.passives ?? [];
    const findEntries = (id: string) =>
      passives.filter((p) => typeof p !== "string" && p.id === id);

    // Node 4 (lightning14) spans all 3 contiguous stages -> merged [1, 100]
    const n4 = findEntries("lightning14");
    assert.equal(n4.length, 1);
    assert.deepEqual(typeof n4[0] !== "string" ? n4[0]?.level_interval : undefined, [1, 100]);

    // Node 52 (Zealot's Oath) spans stages 1-2 -> [1, 65]
    const n52 = findEntries("passive_keystone_zealots_oath");
    assert.equal(n52.length, 1);
    assert.deepEqual(typeof n52[0] !== "string" ? n52[0]?.level_interval : undefined, [1, 65]);

    // Node 55 (ailments38, WS1) is in stage 1 and stage 3 (respecced out in stage 2) -> split [1, 25] & [66, 100]
    const n55 = findEntries("ailments38");
    assert.equal(n55.length, 2);
    assert.deepEqual(
      n55.map((e) => (typeof e !== "string" ? e.level_interval : undefined)),
      [
        [1, 25],
        [66, 100],
      ],
    );
    assert.deepEqual(
      n55.map((e) => (typeof e !== "string" ? e.weapon_set : undefined)),
      [1, 1],
    );

    // Node 60 (blind2, WS2) spans stages 2-3 -> [26, 100]
    const n60 = findEntries("blind2");
    assert.equal(n60.length, 1);
    assert.deepEqual(typeof n60[0] !== "string" ? n60[0]?.level_interval : undefined, [26, 100]);
    assert.equal(typeof n60[0] !== "string" ? n60[0]?.weapon_set : undefined, 2);

    // Node 71 (physical58, WS3) in stage 3 only -> [66, 100]
    const n71 = findEntries("physical58");
    assert.equal(n71.length, 1);
    assert.deepEqual(typeof n71[0] !== "string" ? n71[0]?.level_interval : undefined, [66, 100]);
    assert.equal(typeof n71[0] !== "string" ? n71[0]?.weapon_set : undefined, 3);

    // Matching SkillSets merged cleanly: stages 1-2 identical -> [1, 65], stage 3 adds Aftershock -> [66, 100]
    const skills = merged.build.skills ?? [];
    assert.equal(skills.length, 2);
    assert.deepEqual(skills[0]?.level_interval, [1, 65]);
    assert.deepEqual(skills[1]?.level_interval, [66, 100]);

    // Matching ItemSets merged cleanly: Starter Belt [1, 65], Ingenuity [66, 100]
    const slots = merged.build.inventory_slots ?? [];
    assert.equal(slots.length, 2);
    assert.deepEqual(slots[0]?.level_interval, [1, 65]);
    assert.deepEqual(slots[1]?.level_interval, [66, 100]);
    assert.equal(slots[1]?.unique_name, "Ingenuity");
  });

  it("Invariant (6): resolves Windows SHGetKnownFolderPath (FOLDERID_Documents, OneDrive-safe) via injectable seam, sanitizes filenames, and writes atomically", () => {
    let seenCommand = "";
    let seenArgs: readonly string[] = [];
    const winRunner: KnownFolderExecRunner = (cmd, args) => {
      seenCommand = cmd;
      seenArgs = args;
      return {
        status: 0,
        stdout: "C:\\Users\\Alice\\OneDrive\\Documents\r\n",
        stderr: "",
      };
    };

    const resolvedWin = resolvePoe2GameBuildsDir({
      platform: "win32",
      knownFolderRunner: winRunner,
      env: { USERPROFILE: "C:\\Users\\Alice" },
    });
    assert.equal(seenCommand, "powershell.exe");
    const psScript = seenArgs.join(" ");
    assert.ok(psScript.includes("SHGetKnownFolderPath"));
    assert.ok(psScript.includes(WINDOWS_FOLDERID_DOCUMENTS_GUID));
    assert.equal(resolvedWin.method, "win32_shgetknownfolderpath");
    assert.equal(
      resolvedWin.dir,
      "C:\\Users\\Alice\\OneDrive\\Documents\\My Games\\Path of Exile 2\\BuildPlanner",
    );

    // Fallback to OneDrive env when PowerShell fails
    const failingRunner: KnownFolderExecRunner = () => ({
      status: 1,
      stdout: "",
      stderr: "blocked",
    });
    const resolvedFallback = resolvePoe2GameBuildsDir({
      platform: "win32",
      knownFolderRunner: failingRunner,
      env: {
        USERPROFILE: "C:\\Users\\Alice",
        OneDrive: "C:\\Users\\Alice\\OneDrive",
      },
      existsSync: (p) => p === "C:\\Users\\Alice\\OneDrive\\Documents",
    });
    assert.equal(resolvedFallback.method, "win32_onedrive_env_fallback");
    assert.equal(
      resolvedFallback.dir,
      "C:\\Users\\Alice\\OneDrive\\Documents\\My Games\\Path of Exile 2\\BuildPlanner",
    );
    assert.ok(resolvedFallback.warnings.length > 0);

    // Filename sanitization: traversal, Windows illegal chars, reserved names, trailing dots/spaces, CJK
    assert.equal(
      sanitizeBuildPlannerFilename("../../evil/path:name*?.build"),
      "evil_path_name.build",
    );
    assert.equal(sanitizeBuildPlannerFilename("CON"), "build_CON.build");
    assert.equal(sanitizeBuildPlannerFilename("nul.txt"), "build_nul.txt.build");
    assert.equal(sanitizeBuildPlannerFilename("Titan Warrior...   "), "Titan Warrior.build");
    assert.equal(sanitizeBuildPlannerFilename("   "), "poe2_build.build");
    assert.equal(sanitizeBuildPlannerFilename("冰霜箭 锐眼 (Lv95)"), "冰霜箭 锐眼 (Lv95).build");

    // Cross-platform atomic write via injectable Windows seam pointing to a real temp dir
    const tmpDocs = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-win-docs-"));
    try {
      const exported = exportPob2XmlToBuildPlanner(FULL_DUELIST_WS3_XML, { lang: "en" });
      const written = writeBuildPlannerFileToGameDir(exported.json, "CON:bad/name", {
        platform: "win32",
        resolveWindowsDocumentsDir: () => tmpDocs,
      });
      assert.equal(written.method, "win32_known_folder_seam");
      assert.equal(written.filename, "CON_bad_name.build");
      assert.equal(written.dir, path.join(tmpDocs, "My Games", "Path of Exile 2", "BuildPlanner"));
      assert.ok(fs.existsSync(written.filePath));
      const diskParsed: unknown = JSON.parse(fs.readFileSync(written.filePath, "utf8"));
      assert.deepEqual(diskParsed, exported.build);
    } finally {
      fs.rmSync(tmpDocs, { recursive: true, force: true });
    }
  });

  it("maps skills/supports cleanly (skips Meta & item-granted skills) and rejects PoE1 XML", () => {
    const res = exportPob2XmlToBuildPlanner(FULL_DUELIST_WS3_XML, { lang: "en" });
    const skills = res.build.skills ?? [];
    assert.equal(skills.length, 2);
    assert.equal(skills[0]?.id, "Metadata/Items/Gems/SkillGemEarthquake");
    assert.deepEqual(skills[0]?.support_skills, [
      "Metadata/Items/Gems/SupportGemFastForward",
      "Metadata/Items/Gem/SupportGemAbidingHex",
    ]);
    assert.equal(skills[1]?.id, "Metadata/Items/Gems/SkillGemBoneshatter");
    assert.deepEqual(skills[1]?.support_skills, ["Metadata/Items/Gems/SupportGemAftershock"]);
    assert.ok(res.warnings.some((w) => w.includes("Meta gem")));

    const poe1Xml = "<PathOfBuilding><Build level='90' className='Marauder' /></PathOfBuilding>";
    assert.throws(
      () => exportPob2XmlToBuildPlanner(poe1Xml, { lang: "en" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-CROSS-GAME-BLOCK",
    );
  });

  it("probes Steam Proton AppID 2694490 alongside 2315204395 on Linux via existsSync", () => {
    const home = "/tmp/poe2-proton-home";
    const xdgData = "/tmp/poe2-proton-home/.local/share";
    const dir2694490 = path.join(
      xdgData,
      "Steam",
      "steamapps",
      "compatdata",
      "2694490",
      "pfx",
      "drive_c",
      "users",
      "steamuser",
      "Documents",
      "My Games",
      "Path of Exile 2",
      "BuildPlanner",
    );
    const pfx2694490 = path.join(xdgData, "Steam", "steamapps", "compatdata", "2694490", "pfx");
    const dir2315204395Alt = path.join(
      home,
      ".steam",
      "steam",
      "steamapps",
      "compatdata",
      "2315204395",
      "pfx",
      "drive_c",
      "users",
      "steamuser",
      "Documents",
      "My Games",
      "Path of Exile 2",
      "BuildPlanner",
    );

    const hit2694490 = resolvePoe2GameBuildsDir({
      platform: "linux",
      homeDir: home,
      env: { XDG_DATA_HOME: xdgData },
      existsSync: (p) => p === dir2694490,
    });
    assert.equal(hit2694490.method, "linux_steam_proton");
    assert.equal(hit2694490.dir, dir2694490);

    const hitPrefixOnly = resolvePoe2GameBuildsDir({
      platform: "linux",
      homeDir: home,
      env: { XDG_DATA_HOME: xdgData },
      existsSync: (p) => p === pfx2694490,
    });
    assert.equal(hitPrefixOnly.dir, dir2694490);

    const hit2315204395 = resolvePoe2GameBuildsDir({
      platform: "linux",
      homeDir: home,
      env: { XDG_DATA_HOME: xdgData },
      existsSync: (p) => p === dir2315204395Alt,
    });
    assert.equal(hit2315204395.method, "linux_steam_proton");
    assert.equal(hit2315204395.dir, dir2315204395Alt);

    const fallback = resolvePoe2GameBuildsDir({
      platform: "linux",
      homeDir: home,
      env: { XDG_DATA_HOME: xdgData },
      existsSync: () => false,
    });
    assert.equal(fallback.dir, dir2694490);
  });

  it("bounds echoed XML strings in warnings and sanitizes adversarial filenames in linear time", () => {
    const longSlot = `Slot_${"X".repeat(160)}`;
    const longSkill = `Skill_${"Y".repeat(160)}`;
    const longTitle = `Spec_${"Z".repeat(160)}`;
    const longVer = `0_${"9".repeat(60)}`;
    const boundedXml = `\ufeff<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Witch" ascendClassName="Infernalist" />
  <Tree activeSpec="1">
    <Spec title="${longTitle}" treeVersion="${longVer}" classId="1" ascendClassId="1" nodes="4" />
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true">
        <Gem enabled="true" nameSpec="${longSkill}" />
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Test Item
Expert Belt
    </Item>
    <ItemSet id="1">
      <Slot name="${longSlot}" itemId="1" />
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

    const res = exportPob2XmlToBuildPlanner(boundedXml, { lang: "en" });
    for (const w of res.warnings) {
      assert.ok(!w.includes(longSlot), "Long slot name must be bounded by echoText");
      assert.ok(!w.includes(longSkill), "Long unmapped skill must be bounded by echoText");
      assert.ok(!w.includes(longTitle), "Long spec title must be bounded by echoText");
      assert.ok(!w.includes(longVer), "Long treeVersion must be bounded by echoArg");
    }
    assert.ok(res.warnings.some((w) => w.includes("char argument") && w.includes("treeVersion")));
    assert.ok(
      res.warnings.some((w) => w.includes("char argument") && w.includes("unmapped skill")),
    );
    assert.ok(
      res.warnings.some((w) => w.includes("char argument") && w.includes("unsupported inventory")),
    );

    const adversarial = `\ufeff---__..a${" ".repeat(20_000)}${".".repeat(20_000)}!`;
    const started = performance.now();
    const clean = sanitizeBuildPlannerFilename(adversarial);
    const elapsedMs = performance.now() - started;
    assert.equal(clean, "a _!.build");
    assert.ok(elapsedMs < 500, `Expected linear-time sanitization, took ${elapsedMs}ms`);
    assert.equal(
      sanitizeBuildPlannerFilename(`\ufeffa${" ".repeat(5_000)}${".".repeat(5_000)}`),
      "a.build",
    );
  });

  it("avoids UTF-16 index drift when <Notes> contains expanding Unicode (U+0130) before <Tree>/<Skills>/<Items>", () => {
    const asciiControlXml = FULL_DUELIST_WS3_XML.replace(
      "  <Tree ",
      "  <Notes>I</Notes>\n  <Tree ",
    );
    const unicodeNotesXml = FULL_DUELIST_WS3_XML.replace(
      "  <Tree ",
      "  <Notes>\u0130</Notes>\n  <Tree ",
    );

    const asciiRes = exportPob2XmlToBuildPlanner(asciiControlXml, { lang: "en" });
    const unicodeRes = exportPob2XmlToBuildPlanner(unicodeNotesXml, { lang: "en" });

    assert.ok((unicodeRes.build.passives ?? []).length >= 9);
    assert.equal((unicodeRes.build.skills ?? []).length, 2);
    assert.ok((unicodeRes.build.inventory_slots ?? []).length >= 10);
    assert.deepEqual(unicodeRes, asciiRes);

    // Also verify multiple expanding U+0130 characters before <Build>/<Tree>/<Skills>/<Items>
    const asciiBeforeBuild = FULL_DUELIST_WS3_XML.replace(
      "  <Build ",
      "  <Notes>III</Notes>\n  <Build ",
    );
    const unicodeBeforeBuild = FULL_DUELIST_WS3_XML.replace(
      "  <Build ",
      "  <Notes>\u0130\u0130\u0130</Notes>\n  <Build ",
    );
    assert.deepEqual(
      exportPob2XmlToBuildPlanner(unicodeBeforeBuild, { lang: "en" }),
      exportPob2XmlToBuildPlanner(asciiBeforeBuild, { lang: "en" }),
    );
  });

  it("warns and bounds activeSkillSet/activeItemSet with echoArg on --merge-stages count mismatch", () => {
    const buildMismatchXml = (activeSkillSetAttr: string, activeItemSetAttr: string): string =>
      `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Warrior" ascendClassName="Titan" mainSocketGroup="1" />
  <Tree activeSpec="3">
    <Spec title="Act 1-2 (Lv 1-25)" treeVersion="1_0" classId="6" ascendClassId="0" nodes="4,52" />
    <Spec title="Act 3-6 (Lv 26-65)" treeVersion="1_0" classId="6" ascendClassId="1" nodes="4,52,60" />
    <Spec title="Endgame (Lv 66-100)" treeVersion="1_0" classId="6" ascendClassId="1" nodes="4,55,60" />
  </Tree>
  <Skills activeSkillSet="${activeSkillSetAttr}">
    <SkillSet id="1" title="Early">
      <Skill enabled="true">
        <Gem enabled="true" nameSpec="Earthquake" gemId="Metadata/Items/Gems/SkillGemEarthquake" />
      </Skill>
    </SkillSet>
    <SkillSet id="2" title="Endgame">
      <Skill enabled="true">
        <Gem enabled="true" nameSpec="Boneshatter" gemId="Metadata/Items/Gems/SkillGemBoneshatter" />
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="${activeItemSetAttr}">
    <Item id="1">
Rarity: RARE
Starter Belt
Rawhide Belt
    </Item>
    <Item id="2">
Rarity: UNIQUE
Ingenuity
Utility Belt
    </Item>
    <ItemSet id="1">
      <Slot name="Belt" itemId="1" />
    </ItemSet>
    <ItemSet id="2">
      <Slot name="Belt" itemId="2" />
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

    // Normal short active IDs -> echoed verbatim and exports selected active sets
    const normalRes = exportPob2XmlToBuildPlanner(buildMismatchXml("2", "2"), {
      lang: "en",
      mergeStages: true,
    });
    assert.ok(
      normalRes.warnings.includes(
        "SkillSet count (2) does not match Spec stage count (3); exported active SkillSet #2.",
      ),
    );
    assert.ok(
      normalRes.warnings.includes(
        "ItemSet count (2) does not match Spec stage count (3); exported active ItemSet #2.",
      ),
    );
    assert.equal(normalRes.build.skills?.[0]?.id, "Metadata/Items/Gems/SkillGemBoneshatter");
    assert.equal(normalRes.build.skills?.[0]?.level_interval, undefined);
    assert.equal(normalRes.build.inventory_slots?.[0]?.unique_name, "Ingenuity");
    assert.equal(normalRes.build.inventory_slots?.[0]?.level_interval, undefined);

    // Long single-line active IDs (>40 chars) -> bounded via echoArg
    const longSkillSetId = `SkillSet_${"S".repeat(55)}`;
    const longItemSetId = `ItemSet_${"I".repeat(55)}`;
    const longRes = exportPob2XmlToBuildPlanner(buildMismatchXml(longSkillSetId, longItemSetId), {
      lang: "en",
      mergeStages: true,
    });
    assert.ok(
      longRes.warnings.includes(
        `SkillSet count (2) does not match Spec stage count (3); exported active SkillSet #<${longSkillSetId.length}-char argument>.`,
      ),
    );
    assert.ok(
      longRes.warnings.includes(
        `ItemSet count (2) does not match Spec stage count (3); exported active ItemSet #<${longItemSetId.length}-char argument>.`,
      ),
    );
    for (const w of longRes.warnings) {
      assert.ok(!w.includes(longSkillSetId));
      assert.ok(!w.includes(longItemSetId));
    }

    // Multiline active IDs (raw newline + XML entity newline) -> bounded via echoArg
    const multilineRes = exportPob2XmlToBuildPlanner(
      buildMismatchXml("2\ninjected", "2&#10;injected"),
      {
        lang: "en",
        mergeStages: true,
      },
    );
    assert.ok(
      multilineRes.warnings.includes(
        "SkillSet count (2) does not match Spec stage count (3); exported active SkillSet #<10-char argument>.",
      ),
    );
    assert.ok(
      multilineRes.warnings.includes(
        "ItemSet count (2) does not match Spec stage count (3); exported active ItemSet #<10-char argument>.",
      ),
    );
    for (const w of multilineRes.warnings) {
      assert.ok(!w.includes("injected"));
      assert.ok(!/[\r\n]/.test(w));
    }
  });
});
