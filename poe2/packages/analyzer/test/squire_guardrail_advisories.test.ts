// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  buildCompactIntakePayload,
  compareBuilds,
  createBridgeClientWorkerAdapter,
  createTransportWorkerAdapter,
  diagnoseBuild,
  inspectEquippedItems,
  runWhatIf,
  runWhatIfVariants,
} from "@pob4agents/analyzer";
import { type BridgeTransport, ok, xmlToShareCode } from "@pob4agents/core";
import {
  hasSquireSignalInPayloads,
  SQUIRE_ANTI_PRUNING_ADVISORY,
  SQUIRE_ASCENDANCY_NODE_ID,
} from "@pob4agents/game-data";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { DIAGNOSE_INCLUDE_SECTIONS } from "@pob4agents/schema";
import { itemsPayloadHasSquireSet, skillGroupsContainSquire } from "../src/squire.js";

const KNIGHT_SQUIRE_5SLOT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" targetVersion="0_1" mainSocketGroup="1" className="Duelist" ascendClassName="Knight" characterLevelAutoMode="false"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="3" classInternalId="3" ascendClassId="2" secondaryAscendClassId="nil" ascendancyInternalId="Duelist2" nodes="39383,15395,${SQUIRE_ASCENDANCY_NODE_ID}" masteryEffects="">
      <WeaponSet1 nodes=""/>
      <WeaponSet2 nodes=""/>
      <Sockets/>
      <Overrides/>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1" defaultGemLevel="normalMaximum" defaultGemQuality="0">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" includeInFullDPS="nil" label="">
        <Gem count="1" skillId="LeapSlamPlayer" gemId="Metadata/Items/Gems/SkillGemLeapSlam" variantId="LeapSlam" nameSpec="Leap Slam" level="20" quality="20" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="nil" includeInFullDPS="nil" label="Summon Squire">
        <Gem count="1" skillId="SquireCompanionPlayer" gemId="Metadata/Items/Gems/SkillGemAscendancySquireCompanion" variantId="SquireCompanion" nameSpec="Summon Squire" level="20" quality="0" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>
        <Gem count="1" skillId="ShatteringPalmPlayer" gemId="Metadata/Items/Gems/SkillGemShatteringPalm" variantId="ShatteringPalm" nameSpec="Shattering Palm" level="20" quality="20" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>
      </Skill>
      <Skill enabled="false" mainActiveSkill="nil" includeInFullDPS="nil" label="" source="Tree:${SQUIRE_ASCENDANCY_NODE_ID}">
        <Gem count="1" skillId="SquireCompanionPlayer" gemId="Metadata/Items/Gems/SkillGemAscendancySquireCompanion" variantId="SquireCompanion" nameSpec="Summon Squire" level="1" quality="0" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
  <Items activeItemSet="1" useSecondWeaponSet="false" weaponSet="1" showStatDifferences="true">
    <Item id="1">
Rarity: RARE
Player Baseline Sword
Broadsword
Implicits: 0
+35 to Strength
Adds 20 to 40 Physical Damage
    </Item>
    <Item id="101">
Rarity: UNIQUE
Pillar of the Caged God
Long Quarterstaff
Sockets: S S
Implicits: 0
{rune}Adds 7 to 12 Physical Damage
2% increased Weapon Damage per 5 Strength
    </Item>
    <Item id="102">
Rarity: UNIQUE
Crown of Eyes
Vermeil Circlet
Implicits: 0
+40 to maximum Energy Shield
    </Item>
    <Item id="103">
Rarity: UNIQUE
Irongrasp
Iron Cuirass
Implicits: 0
+50 to Strength
    </Item>
    <Item id="104">
Rarity: RARE
Apocalypse Nails
Baroque Gloves
Implicits: 0
+40 to maximum Life
    </Item>
    <Item id="105">
Rarity: UNIQUE
Wake of Destruction
Secured Boots
Implicits: 0
25% increased Movement Speed
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1" title="Default">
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
  <Notes></Notes>
</PathOfBuilding2>`;

const RANGER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" mainSocketGroup="1" className="Ranger" ascendClassName="Deadeye" characterLevelAutoMode="false"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="2" classInternalId="2" ascendClassId="1" nodes="1,2,3"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true"><Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
  <Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items>
  <Notes></Notes>
</PathOfBuilding2>`;

function buildStatefulMockWorker(
  initialXml: string,
  options: {
    readonly isKnight: boolean;
    readonly seedLastGoodCode?: boolean;
    readonly ascendClassNameOverride?: string;
    readonly initialAllocatedNodes?: readonly number[];
  },
): { readonly worker: AnalyzerWorker; readonly calledMethods: string[] } {
  const currentXml = initialXml;
  let currentLevel = options.isKnight ? 95 : 90;
  let currentDps = options.isKnight ? 12_000 : 85_000;
  let allocatedNodes = new Set<number>(
    options.initialAllocatedNodes ??
      (options.isKnight ? [39383, 15395, SQUIRE_ASCENDANCY_NODE_ID] : [1, 2, 3]),
  );
  const calledMethods: string[] = [];

  const transport: BridgeTransport = {
    start: async () => ok(undefined),
    request: async (req) => {
      calledMethods.push(req.method);
      const p = req.params ?? {};
      let result: Record<string, unknown> = { ok: true };
      if (req.method === "get_build_info") {
        result = {
          level: currentLevel,
          classId: options.isKnight ? 3 : 2,
          className: options.isKnight ? "Duelist" : "Ranger",
          ascendClassName:
            options.ascendClassNameOverride ?? (options.isKnight ? "Knight" : "Deadeye"),
          treeVersion: "1_0",
        };
      } else if (req.method === "get_stats") {
        result = {
          stats: {
            CombinedDPS: currentDps,
            TotalDPS: currentDps,
            TotalEHP: 30_000,
            Life: 3_200,
            EnergyShield: 0,
            Mana: 400,
            Spirit: 120,
            SpiritUnreserved: 60,
            FireResist: 75,
            ColdResist: 75,
            LightningResist: 75,
            ChaosResist: 40,
            Str: 420,
            Dex: 120,
            Int: 100,
          },
        };
      } else if (req.method === "get_sidebar") {
        result = { warnings: [] };
      } else if (req.method === "get_notes") {
        result = { text: "" };
      } else if (req.method === "get_engine_diagnostics") {
        result = { warnings: [], droppedItems: [] };
      } else if (req.method === "get_weapon_set_state") {
        result = { activeWeaponSet: 1, skillWeaponSets: [{ index: 1, set1: true }] };
      } else if (req.method === "list_config") {
        result = { inputs: {}, vars: {}, sections: [] };
      } else if (req.method === "list_items") {
        result = options.isKnight
          ? {
              activeItemSetId: 1,
              itemSets: [
                { id: 1, title: "Default" },
                { id: 2, title: "[Squire] Equipment" },
              ],
              squireItemSets: [
                {
                  id: 2,
                  title: "[Squire] Equipment",
                  slots: [
                    { name: "Weapon 1", selItemId: 101 },
                    { name: "Helmet", selItemId: 102 },
                    { name: "Body Armour", selItemId: 103 },
                    { name: "Gloves", selItemId: 104 },
                    { name: "Boots", selItemId: 105 },
                  ],
                },
              ],
              slots: [{ name: "Weapon 1", selItemId: 1, shown: true }],
              items: [
                { id: 1, name: "Player Sword", type: "One Hand Sword", baseName: "Broadsword" },
                {
                  id: 101,
                  name: "Pillar of the Caged God",
                  type: "Quarterstaff",
                  baseName: "Long Quarterstaff",
                },
                { id: 102, name: "Crown of Eyes", type: "Helmet", baseName: "Vermeil Circlet" },
                { id: 103, name: "Irongrasp", type: "Body Armour", baseName: "Iron Cuirass" },
                { id: 104, name: "Apocalypse Nails", type: "Gloves", baseName: "Baroque Gloves" },
                { id: 105, name: "Wake of Destruction", type: "Boots", baseName: "Secured Boots" },
              ],
            }
          : {
              activeItemSetId: 1,
              itemSets: [{ id: 1, title: "Default" }],
              slots: [],
              items: [],
            };
      } else if (req.method === "list_skills") {
        result = options.isKnight
          ? {
              mainSocketGroup: 1,
              groups: [
                {
                  index: 1,
                  enabled: true,
                  gems: [{ nameSpec: "Sword Slash", level: 20, quality: 0, isSupport: false }],
                },
                {
                  index: 2,
                  enabled: true,
                  gems: [
                    {
                      skillId: "SquireCompanionPlayer",
                      nameSpec: "Summon Squire",
                      level: 20,
                      quality: 0,
                      isSupport: false,
                    },
                    { nameSpec: "Shattering Palm", level: 20, quality: 20, isSupport: false },
                  ],
                },
              ],
            }
          : {
              mainSocketGroup: 1,
              groups: [
                {
                  index: 1,
                  enabled: true,
                  gems: [{ nameSpec: "Lightning Arrow", level: 20, quality: 20, isSupport: false }],
                },
              ],
            };
      } else if (req.method === "get_tree_state") {
        result = {
          treeVersion: "1_0",
          classId: options.isKnight ? 3 : 2,
          className: options.isKnight ? "Duelist" : "Ranger",
          ascendClassName:
            options.ascendClassNameOverride ?? (options.isKnight ? "Knight" : "Deadeye"),
          allocatedNodes: [...allocatedNodes],
          overrides: {},
        };
      } else if (req.method === "tree_click") {
        const nid = typeof p.id === "number" ? Math.trunc(p.id) : 0;
        if (nid > 0) {
          if (allocatedNodes.has(nid)) {
            allocatedNodes.delete(nid);
          } else {
            allocatedNodes.add(nid);
          }
          currentDps += 100;
        }
        result = { ok: true, changed: true };
      } else if (req.method === "save_xml") {
        result = { xml: currentXml };
      } else if (req.method === "export_code") {
        result = { code: xmlToShareCode(currentXml) };
      } else if (req.method === "import_code") {
        if (typeof p.code === "string" && p.code.length > 0) {
          currentDps = options.isKnight ? 12_000 : 85_000;
          allocatedNodes = new Set(
            options.initialAllocatedNodes ??
              (options.isKnight ? [39383, 15395, SQUIRE_ASCENDANCY_NODE_ID] : [1, 2, 3]),
          );
        }
        result = { ok: true };
      } else if (req.method === "set_level") {
        const lvl = typeof p.level === "number" ? p.level : currentLevel;
        currentLevel = lvl;
        currentDps += 500;
        result = { ok: true, level: lvl };
      } else if (req.method === "deep_audit_probe") {
        result = { pob2Version: "0.28.0", treeVersion: "1_0", dehydration: {} };
      } else if (req.method === "probe_unsupported_mods") {
        result = { items: [], tree: [], skills: [], config: [] };
      } else if (req.method === "item_raw") {
        result = { raw: "Rarity: UNIQUE\nPillar of the Caged God\nLong Quarterstaff" };
      }
      return ok({ id: req.id, result, durationMs: 1 });
    },
    health: async () => ok({ ready: true, backend: "mock", engineVersion: "0.28.0" }),
    close: async () => {},
  };

  const worker = createTransportWorkerAdapter(transport);
  if (options.seedLastGoodCode !== false) {
    worker.lastGoodCode = xmlToShareCode(initialXml);
  }
  return { worker, calledMethods };
}

describe("Knight Squire anti-pruning guardrail across diagnose, load --intake, compare, and what-if", () => {
  it("surfaces gentle anti-pruning advisory in diagnose and load --intake without truncation or fabricated DPS, and stays silent on non-Squire", async () => {
    const knight = buildStatefulMockWorker(KNIGHT_SQUIRE_5SLOT_XML, { isKnight: true });
    const diag = await diagnoseBuild(knight.worker, {
      include: DIAGNOSE_INCLUDE_SECTIONS,
      target: "main",
    });

    const guardrailFinding = diag.findings.find(
      (f) => f.category === "squire_player_dps_guardrail",
    );
    assert.ok(guardrailFinding !== undefined, "expected squire_player_dps_guardrail finding");
    assert.equal(guardrailFinding.severity, "advisory");
    assert.equal(guardrailFinding.message, SQUIRE_ANTI_PRUNING_ADVISORY);
    assert.match(guardrailFinding.message, /player-only/i);
    assert.match(guardrailFinding.message, /Strength \(Sturdy Ally\)/);
    assert.match(guardrailFinding.message, /Life/);
    assert.match(guardrailFinding.message, /Presence AoE/);
    assert.match(guardrailFinding.message, /Rally %/);
    assert.equal(Object.hasOwn(diag.audit.squire ?? {}, "estimatedDps"), false);

    const intake = buildCompactIntakePayload({
      loadResult: {
        ok: true,
        game: "poe2",
        loaded: true,
        target: "main",
        sourceKind: "poe_ninja_url",
        sourceLabel: "https://poe.ninja/poe2/builds/conquerorsofwraeclast/character/Synth-1/Hero",
        rev: 1,
      },
      diagnoseResult: diag,
      redTextGate: diag.redTextGate,
    });
    const intakeBytes = Buffer.byteLength(JSON.stringify(intake, null, 2), "utf8");
    assert.ok(intakeBytes <= 5_500, `intake exceeded 5500B budget: ${intakeBytes}B`);
    const intakeFindings = Array.isArray(intake.findings) ? intake.findings : [];
    const intakeGuardrail = intakeFindings.find(
      (f): f is { readonly category: string; readonly message: string } =>
        typeof f === "object" &&
        f !== null &&
        "category" in f &&
        f.category === "squire_player_dps_guardrail",
    );
    assert.equal(intakeGuardrail?.message, SQUIRE_ANTI_PRUNING_ADVISORY);

    const ranger = buildStatefulMockWorker(RANGER_XML, { isKnight: false });
    const rangerDiag = await diagnoseBuild(ranger.worker, { target: "main" });
    assert.equal(
      rangerDiag.findings.some((f) => f.category === "squire_player_dps_guardrail"),
      false,
    );
  });

  it("emits attributed anti-pruning advisory in compareBuilds (main, ref, both) and omits warnings on non-Squire", async () => {
    const knight = buildStatefulMockWorker(KNIGHT_SQUIRE_5SLOT_XML, { isKnight: true });
    const cmpMain = await compareBuilds(knight.worker, { refXml: RANGER_XML });
    assert.deepEqual(cmpMain.warnings, [`[main] ${SQUIRE_ANTI_PRUNING_ADVISORY}`]);

    const cmpBoth = await compareBuilds(knight.worker, { refXml: KNIGHT_SQUIRE_5SLOT_XML });
    assert.deepEqual(cmpBoth.warnings, [`[main & ref] ${SQUIRE_ANTI_PRUNING_ADVISORY}`]);

    const ranger = buildStatefulMockWorker(RANGER_XML, { isKnight: false });
    const cmpRef = await compareBuilds(ranger.worker, { refXml: KNIGHT_SQUIRE_5SLOT_XML });
    assert.deepEqual(cmpRef.warnings, [`[ref] ${SQUIRE_ANTI_PRUNING_ADVISORY}`]);

    const cmpNonSquire = await compareBuilds(ranger.worker, { refXml: RANGER_XML });
    assert.equal(cmpNonSquire.warnings, undefined);
  });

  it("handles what-if transitions (dry-run add 52006, apply remove 52006, asc=None parity, variant dedup & 0-RPC non-Squire fast path)", async () => {
    const knightFast = buildStatefulMockWorker(KNIGHT_SQUIRE_5SLOT_XML, {
      isKnight: true,
      seedLastGoodCode: true,
    });
    const wiFast = await runWhatIf(knightFast.worker, { level: 96 });
    assert.ok(wiFast.warnings?.includes(SQUIRE_ANTI_PRUNING_ADVISORY));
    assert.equal(
      knightFast.calledMethods.includes("get_tree_state"),
      false,
      "lastGoodCode fast path must not invoke get_tree_state RPC",
    );

    // Dry-run addNodes:[52006] on a non-Squire build detects afterSquire inside CoW before rollback.
    const rangerAdd52006 = buildStatefulMockWorker(RANGER_XML, {
      isKnight: false,
      seedLastGoodCode: true,
    });
    const wiAdd = await runWhatIf(rangerAdd52006.worker, { addNodes: [SQUIRE_ASCENDANCY_NODE_ID] });
    assert.ok(wiAdd.warnings?.includes(SQUIRE_ANTI_PRUNING_ADVISORY));

    // Apply removeNodes:[52006] on a Squire build preserves advisory via beforeSquire.
    const knightRemove52006 = buildStatefulMockWorker(KNIGHT_SQUIRE_5SLOT_XML, {
      isKnight: true,
      seedLastGoodCode: true,
    });
    const wiRemove = await runWhatIf(
      knightRemove52006.worker,
      { removeNodes: [SQUIRE_ASCENDANCY_NODE_ID] },
      { apply: true },
    );
    assert.ok(wiRemove.warnings?.includes(SQUIRE_ANTI_PRUNING_ADVISORY));

    // asc="None" with lastGoodCode=null carrying Summon Squire still detects Squire (parity with hasSquireBuildSignal).
    const ascNoneSquire = buildStatefulMockWorker(KNIGHT_SQUIRE_5SLOT_XML, {
      isKnight: true,
      seedLastGoodCode: false,
      ascendClassNameOverride: "None",
    });
    const wiAscNone = await runWhatIf(ascNoneSquire.worker, { level: 96 });
    assert.ok(wiAscNone.warnings?.includes(SQUIRE_ANTI_PRUNING_ADVISORY));

    // runWhatIfVariants hoists shared advisory ONCE at top-level warnings and probes base state ONCE (not 3N RPCs).
    const knightVariants = buildStatefulMockWorker(KNIGHT_SQUIRE_5SLOT_XML, {
      isKnight: true,
      seedLastGoodCode: false,
    });
    const variants = await runWhatIfVariants(
      knightVariants.worker,
      [{ level: 96 }, { level: 97 }, { level: 98 }],
      { full: false },
    );
    assert.deepEqual(variants.warnings, [SQUIRE_ANTI_PRUNING_ADVISORY]);
    for (const r of variants.results) {
      assert.equal(r.warnings?.includes(SQUIRE_ANTI_PRUNING_ADVISORY) ?? false, false);
    }
    const treeProbeCount = knightVariants.calledMethods.filter(
      (m) => m === "get_tree_state",
    ).length;
    assert.equal(treeProbeCount, 1, `expected single base tree probe, got ${treeProbeCount}`);

    // Non-Squire build with lastGoodCode seeded skips all extra Squire RPCs.
    const rangerFast = buildStatefulMockWorker(RANGER_XML, {
      isKnight: false,
      seedLastGoodCode: true,
    });
    const wiRanger = await runWhatIf(rangerFast.worker, { level: 91 });
    assert.equal(wiRanger.warnings?.includes(SQUIRE_ANTI_PRUNING_ADVISORY) ?? false, false);
    assert.equal(
      rangerFast.calledMethods.includes("get_tree_state"),
      false,
      "non-Squire lastGoodCode fast path must skip extra Squire RPCs",
    );
  });

  it("validates malformed squireItemSets and empty gems+gemList fallback consistently across game-data and analyzer", () => {
    assert.equal(
      hasSquireSignalInPayloads({
        squireItemSets: [null, {}, { title: "Default" }, "bad"],
      }),
      false,
    );
    assert.equal(
      itemsPayloadHasSquireSet({
        squireItemSets: [{ title: "Default" }],
        itemSets: [{ title: "Default" }],
      }),
      false,
    );
    assert.equal(
      hasSquireSignalInPayloads({
        squireItemSets: [{ title: "[Squire] Equipment" }],
      }),
      true,
    );
    assert.equal(
      hasSquireSignalInPayloads({
        skillGroups: [
          {
            gems: [],
            gemList: [{ skillId: "SquireCompanionPlayer", nameSpec: "Summon Squire" }],
          },
        ],
      }),
      true,
    );
    assert.equal(
      skillGroupsContainSquire([
        {
          gems: [],
          gemList: [{ skillId: "SquireCompanionPlayer", nameSpec: "Summon Squire" }],
        },
      ]),
      true,
    );
  });

  it("live PoB2 engine loads 5-slot 2H Pillar [Squire] XML with zero stat pollution and surfaces guardrail", {
    skip: (() => {
      for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
        const trimmed = raw?.trim() ?? "";
        if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
          return false;
        }
      }
      return "POB2_ENGINE_DIR not configured";
    })(),
  }, async () => {
    const engineDir = (process.env.POB2_ENGINE_DIR ?? process.env.POB2_ROOT ?? "").trim();
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-squire-5slot-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      luaDir: assets.luaDir,
      slotName: "live_squire_5slot",
      startupTimeoutMs: 45_000,
    });
    const started = await client.start();
    assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
    try {
      const worker = createBridgeClientWorkerAdapter(client, { engineDir });
      const baseXmlWithoutSquire = KNIGHT_SQUIRE_5SLOT_XML.replace(
        /<ItemSet id="2"[\s\S]*?<\/ItemSet>/,
        "",
      );
      await client.call("import_code", {
        code: xmlToShareCode(baseXmlWithoutSquire),
        mode: "replace",
      });
      const baseStats = await client.call("get_stats", {});

      await client.call("import_code", {
        code: xmlToShareCode(KNIGHT_SQUIRE_5SLOT_XML),
        mode: "replace",
      });
      const squireStats = await client.call("get_stats", {});
      for (const key of ["TotalDPS", "CombinedDPS", "TotalEHP", "Life", "Str"] as const) {
        assert.equal(
          squireStats[key],
          baseStats[key],
          `expected 0 player stat pollution on ${key}`,
        );
      }
      const itemsRes = await inspectEquippedItems(worker, { squire: true });
      assert.equal(itemsRes.squire?.equipmentStatus, "equipped");
      assert.equal(itemsRes.squire?.equippedSlotCount, 5);
      assert.deepEqual(itemsRes.squire?.missingSlots, ["Weapon 2"]);

      const diag = await diagnoseBuild(worker);
      assert.ok(
        diag.findings.some(
          (f) =>
            f.category === "squire_player_dps_guardrail" &&
            f.message === SQUIRE_ANTI_PRUNING_ADVISORY,
        ),
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
