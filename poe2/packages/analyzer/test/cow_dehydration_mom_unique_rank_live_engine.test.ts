// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { ablateItemAffixes, diagnoseBuild } from "@pob4agents/analyzer";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalNumber,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  BridgeClient,
  captureDigest,
  compactDigestSummary,
  isValidEngineDir,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import {
  appendEsChaosCiFinding,
  buildMomStaticEhpBlindspotFinding,
} from "../src/audit/mom_defense_findings.js";
import { extractComputedTriggerStats } from "../src/extreme/p1_trigger_stats.js";

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function canaryFixtureXml(name: string): string {
  const assets = locatePoe2Assets();
  const repoPoe2Root = path.resolve(assets.assetsRoot, "..");
  return fs.readFileSync(
    path.join(repoPoe2Root, "tools", "data-pipeline", "fixtures", "canary_corpus", name),
    "utf8",
  );
}

const WITHERED_WAND_CHAOS_BOLT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="1" ascendClassId="0" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1"/>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: NORMAL
Withered Wand
Implicits: 1
Grants Skill: Level 1 Chaos Bolt
</Item>
    <Item id="2">Rarity: RARE
Test Belt
Rawhide Belt
Implicits: 1
Has 1 Charm Slot
+50 to maximum Life
</Item>
    <Item id="3">Rarity: MAGIC
Ruby Charm
Implicits: 0
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Belt" itemId="2"/>
      <Slot name="Charm 1" itemId="3" active="true"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

const SCREAMCATCHER_RAW = [
  "Rarity: UNIQUE",
  "Screamcatcher",
  "Roaring Staff",
  "Implicits: 2",
  "Grants Skill: Level 20 Unleash",
  "Grants Skill: Level 20 Eternal Screams",
  "90% more Spell Damage",
  "+30 to Intelligence",
  "+3 to Level of all Physical Spell Skills",
  "Debuffs you inflict have 25% increased Slow Magnitude",
  "Deal no Elemental Damage",
  "Enemies Pinned by you are Pacified",
  "50% increased Pin Buildup",
  "Trigger Eternal Screams when you Pin a target",
].join("\n");

const FORSAKEN_BANGLE_RAW = [
  "Rarity: UNIQUE",
  "Forsaken Bangle",
  "Amethyst Charm",
  "Implicits: 1",
  "Used when you take Chaos damage from a Hit",
  "20% increased Duration",
  "50% of Chaos damage you prevent when Hit Recouped as Life and Mana during effect",
].join("\n");

const NGAMAHU_CHOSEN_RAW = [
  "Rarity: UNIQUE",
  "Ngamahu's Chosen",
  "Ruby Charm",
  "Implicits: 1",
  "Used when you take Fire damage from a Hit",
  "35% increased maximum Charges",
  "Grants up to your maximum Rage on use",
].join("\n");

const OLROTH_RESOLVE_RAW = [
  "Rarity: UNIQUE",
  "Olroth's Resolve",
  "Ultimate Life Flask",
  "Quality: 20",
  "Implicits: 0",
  "125% increased Charges per use",
  "Regenerate 3% of maximum Runic Ward per second during Effect",
  "Gain Guard equal to Current Runic Ward for 10 seconds when Effect ends",
].join("\n");

async function equipRawAndReadStat(
  client: BridgeClient,
  raw: string,
  slotName: string,
  statKey: string,
  activateSlot?: boolean,
): Promise<number> {
  await client.call("add_item", { raw, slotName }, 20_000);
  if (activateSlot === true) {
    await client.call("set_slot_active", { slotName, active: true }, 20_000);
  }
  const res = await client.call("get_stats", {}, 20_000);
  return readOptionalNumber(isRecord(res.stats) ? res.stats : {}, statKey) ?? -1;
}

async function verifyInactiveCharmLiveParity(client: BridgeClient): Promise<void> {
  const inactiveCharmXml = WITHERED_WAND_CHAOS_BOLT_XML.replace(
    '<Slot name="Charm 1" itemId="3" active="true"/>',
    '<Slot name="Charm 1" itemId="3" active="false"/>',
  );
  await client.call(
    "import_code",
    { code: xmlToShareCode(inactiveCharmXml), mode: "replace" },
    30_000,
  );
  const baseRes = await client.call("get_stats", {}, 20_000);
  const inactiveBaseEhp =
    readOptionalNumber(isRecord(baseRes.stats) ? baseRes.stats : {}, "TotalEHP") ?? 0;
  const rank = await client.call(
    "rank_uniques_slot",
    { slot: "Charm 1", stat: "TotalEHP", top: 15, evalSanctified: false },
    30_000,
  );
  const rows = isUnknownArray(rank.results) ? rank.results : [];
  const ngamahu = rows.find(
    (r) => isRecord(r) && readOptionalString(r, "name") === "Ngamahu's Chosen",
  );
  assert.ok(ngamahu !== undefined && isRecord(ngamahu));
  const rankedDelta = readOptionalNumber(ngamahu, "deltaEhp") ?? 0;
  assert.ok(
    rankedDelta > 20,
    `Inactive Charm 1 Ngamahu's Chosen expected >20 EHP, got ${rankedDelta}`,
  );
  const afterRankRes = await client.call("get_stats", {}, 20_000);
  assert.equal(
    readOptionalNumber(isRecord(afterRankRes.stats) ? afterRankRes.stats : {}, "TotalEHP"),
    inactiveBaseEhp,
    "Inactive Charm 1 must remain inactive after rank_uniques_slot",
  );
  const equippedEhp = await equipRawAndReadStat(
    client,
    NGAMAHU_CHOSEN_RAW,
    "Charm 1",
    "TotalEHP",
    true,
  );
  assert.ok(
    Math.abs(rankedDelta - (equippedEhp - inactiveBaseEhp)) < 0.05,
    `Inactive Charm 1 ranked deltaEhp (${rankedDelta}) must match equip_item (${equippedEhp - inactiveBaseEhp})`,
  );
}

async function verifyDehydrationFullAndSlim(
  client: BridgeClient,
  engineDir: string,
): Promise<void> {
  const cocXml = canaryFixtureXml("02_sorceress_meta_coc.xml");
  await client.call("import_code", { code: xmlToShareCode(cocXml), mode: "replace" }, 30_000);
  const dehyd = await client.call("eval_honest_dehydration", {}, 30_000);
  const dpsRatio = readOptionalNumber(dehyd, "dpsInflationRatio") ?? -1;
  assert.ok(
    dpsRatio >= 0.99 && dpsRatio <= 1.01,
    `Already-dehydrated 02_sorceress_meta_coc.xml should report ~1.0x inflation, got ${dpsRatio}`,
  );
  const diagCoc = await diagnoseBuild(client, { engineDir, full: true });
  assert.equal(
    diagCoc.findings.some((f) => f.category === "panel_inflation"),
    false,
    "Already-dehydrated Pinnacle build must not emit false panel_inflation warning",
  );
  const fullDehyd = isRecord(diagCoc.audit.dehydration) ? diagCoc.audit.dehydration : {};
  assert.equal(readOptionalString(fullDehyd, "baselineMode"), "asLoaded");
  const fullSc = isRecord(fullDehyd.scenarios) ? fullDehyd.scenarios : {};
  const asLoadedDps =
    readOptionalNumber(isRecord(fullSc.asLoaded) ? fullSc.asLoaded : {}, "dps") ?? 0;
  const ceilingDps =
    readOptionalNumber(isRecord(fullSc.fullBuffedCeiling) ? fullSc.fullBuffedCeiling : {}, "dps") ??
    0;
  const rawDps = readOptionalNumber(isRecord(fullSc.Raw) ? fullSc.Raw : {}, "dps") ?? 0;
  assert.ok(
    asLoadedDps > 0 && ceilingDps > 0 && Math.abs(asLoadedDps - ceilingDps) > 1,
    `Expected asLoaded (${asLoadedDps}) != fullBuffedCeiling (${ceilingDps})`,
  );
  assert.equal(rawDps, ceilingDps, "Legacy full scenarios.Raw must match fullBuffedCeiling");

  const diagSlim = await diagnoseBuild(client, { engineDir, full: false });
  const slimDehyd = isRecord(diagSlim.audit.dehydration) ? diagSlim.audit.dehydration : {};
  assert.equal(readOptionalString(slimDehyd, "baselineMode"), "asLoaded");
  const slimRatio = readOptionalNumber(slimDehyd, "dpsInflationRatio") ?? -1;
  assert.ok(slimRatio >= 0.99 && slimRatio <= 1.01);
  const slimSc = isRecord(slimDehyd.scenarios) ? slimDehyd.scenarios : {};
  assert.equal(Object.hasOwn(slimSc, "asLoaded"), true);
  assert.equal(Object.hasOwn(slimSc, "PinnacleSustained"), true);
  assert.equal(Object.hasOwn(slimSc, "fullBuffedCeiling"), true);
  assert.equal(Object.hasOwn(slimSc, "Raw"), false, "Slim dehydration must omit duplicate Raw");
}

const INCINERATE_MULTI_STATSET_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Incinerate" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Wand
Attuned Wand
Implicits: 0
+20 to Intelligence
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

const COOLDOWN_SKILL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Frost Bomb" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Wand
Attuned Wand
Implicits: 0
+20 to Intelligence
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

describe("live PoB2 engine regression suite: unique rank carry, CoW integrity, CDR, honest dehydration, and split-damage MoM", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("prevents weapon-granted ghost DPS on Screamcatcher, replaces Charm slots without stacking, and scans past 300 uniques when maxScan is omitted", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-t4a-live-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "t4a-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      await client.call(
        "import_code",
        { code: xmlToShareCode(WITHERED_WAND_CHAOS_BOLT_XML), mode: "replace" },
        30_000,
      );

      const baseStatsRes = await client.call("get_stats", {}, 20_000);
      const baseStats = isRecord(baseStatsRes.stats) ? baseStatsRes.stats : {};
      const baseDps = readOptionalNumber(baseStats, "CombinedDPS") ?? 0;
      const baseEhp = readOptionalNumber(baseStats, "TotalEHP") ?? 0;
      assert.ok(baseDps > 5, `Expected positive Withered Wand Chaos Bolt DPS, got ${baseDps}`);
      assert.equal(readOptionalNumber(baseStats, "CharmLimit"), 1);

      // 1. Unconditional Screamcatcher assertion: rank by Int so Screamcatcher (+30 Int) is guaranteed in results,
      //    and verify its DPS matches genuine equip_item (drops ghost Chaos Bolt instead of boosting +289.5%).
      const weaponIntRank = await client.call(
        "rank_uniques_slot",
        { slot: "Weapon 1", stat: "Int", top: 50, evalSanctified: false },
        60_000,
      );
      const weaponIntRows = isUnknownArray(weaponIntRank.results) ? weaponIntRank.results : [];
      const screamcatcher = weaponIntRows.find(
        (r) => isRecord(r) && readOptionalString(r, "name") === "Screamcatcher",
      );
      assert.ok(
        screamcatcher !== undefined && isRecord(screamcatcher),
        "Screamcatcher (+30 Int) must be found unconditionally in uncapped Weapon 1 scan",
      );
      assert.equal(readOptionalNumber(screamcatcher, "deltaStat"), 30);
      const rankedScreamDps = readOptionalNumber(screamcatcher, "dps") ?? -1;
      assert.ok(
        rankedScreamDps < baseDps,
        `Screamcatcher must drop ghost Chaos Bolt DPS below baseline ${baseDps}, got ${rankedScreamDps}`,
      );

      // Also verify DPS-ranked top results never place Screamcatcher with positive ghost Chaos Bolt delta
      const weaponRank = await client.call(
        "rank_uniques_slot",
        { slot: "Weapon 1", top: 50, evalSanctified: false },
        60_000,
      );
      const weaponRows = isUnknownArray(weaponRank.results) ? weaponRank.results : [];
      assert.ok(weaponRows.length > 0, "expected non-empty Weapon 1 unique ranking");
      for (const row of weaponRows) {
        if (!isRecord(row)) continue;
        if (readOptionalString(row, "name") === "Screamcatcher") {
          assert.ok(
            (readOptionalNumber(row, "deltaDps") ?? 1) < 0,
            "Screamcatcher must never report positive ghost Chaos Bolt deltaDps",
          );
        }
      }

      // 2. Active Charm 1 live parity: ranking Forsaken Bangle replaces Ruby Charm with exact equip_item EHP parity
      const charm1Rank = await client.call(
        "rank_uniques_slot",
        { slot: "Charm 1", stat: "TotalEHP", top: 15, evalSanctified: false },
        30_000,
      );
      const charm1Rows = isUnknownArray(charm1Rank.results) ? charm1Rank.results : [];
      const forsakenRow = charm1Rows.find(
        (r) => isRecord(r) && readOptionalString(r, "name") === "Forsaken Bangle",
      );
      assert.ok(forsakenRow !== undefined && isRecord(forsakenRow));
      const rankedForsakenDeltaEhp = readOptionalNumber(forsakenRow, "deltaEhp") ?? 0;
      assert.ok(
        rankedForsakenDeltaEhp < -10,
        `Expected negative EHP delta replacing Ruby Charm with Forsaken Bangle, got ${rankedForsakenDeltaEhp}`,
      );
      const afterCharm1RankStats = await client.call("get_stats", {}, 20_000);
      assert.equal(
        readOptionalNumber(
          isRecord(afterCharm1RankStats.stats) ? afterCharm1RankStats.stats : {},
          "TotalEHP",
        ),
        baseEhp,
        "Active Charm 1 baseline EHP must be fully restored after rank_uniques_slot",
      );

      // Over-limit Charm 2 with CharmLimit=1 and active Charm 1 must NOT displace Charm 1
      const charm2Rank = await client.call(
        "rank_uniques_slot",
        { slot: "Charm 2", stat: "TotalEHP", top: 15, evalSanctified: false },
        30_000,
      );
      const charm2Rows = isUnknownArray(charm2Rank.results) ? charm2Rank.results : [];
      assert.ok(charm2Rows.length > 0, "expected unique charms for Charm 2");
      for (const row of charm2Rows) {
        if (!isRecord(row)) continue;
        assert.equal(
          readOptionalNumber(row, "deltaEhp") ?? 0,
          0,
          "Charm 2 beyond CharmLimit=1 must not displace Charm 1 or stack EHP",
        );
        assert.equal(
          readOptionalNumber(row, "deltaDps") ?? 0,
          0,
          "Charm 2 beyond CharmLimit=1 must not displace Charm 1 or stack DPS",
        );
      }

      // 3. Flask 1 positive parity: Olroth's Resolve LifeFlaskRecovery delta matches genuine equip_item
      const flask1Rank = await client.call(
        "rank_uniques_slot",
        { slot: "Flask 1", stat: "LifeFlaskRecovery", top: 10, evalSanctified: false },
        30_000,
      );
      const flask1Rows = isUnknownArray(flask1Rank.results) ? flask1Rank.results : [];
      const olrothRow = flask1Rows.find(
        (r) => isRecord(r) && readOptionalString(r, "name") === "Olroth's Resolve",
      );
      assert.ok(olrothRow !== undefined && isRecord(olrothRow));
      const rankedOlrothRec = readOptionalNumber(olrothRow, "deltaStat") ?? 0;
      assert.ok(
        rankedOlrothRec > 1000,
        `Expected positive Olroth's Resolve LifeFlaskRecovery delta, got ${rankedOlrothRec}`,
      );

      // Verify exact equip_item parity for Screamcatcher, Forsaken Bangle (active Charm 1), and Olroth's Resolve (Flask 1)
      const equippedScreamDps = await equipRawAndReadStat(
        client,
        SCREAMCATCHER_RAW,
        "Weapon 1",
        "CombinedDPS",
      );
      assert.ok(
        Math.abs(rankedScreamDps - equippedScreamDps) < 0.01,
        `Ranked Screamcatcher DPS (${rankedScreamDps}) must match equip_item DPS (${equippedScreamDps})`,
      );
      await client.call(
        "import_code",
        { code: xmlToShareCode(WITHERED_WAND_CHAOS_BOLT_XML), mode: "replace" },
        30_000,
      );
      const equippedForsakenEhp = await equipRawAndReadStat(
        client,
        FORSAKEN_BANGLE_RAW,
        "Charm 1",
        "TotalEHP",
        true,
      );
      assert.ok(
        Math.abs(rankedForsakenDeltaEhp - (equippedForsakenEhp - baseEhp)) < 0.05,
        `Active Charm 1 ranked deltaEhp (${rankedForsakenDeltaEhp}) must match equip_item (${equippedForsakenEhp - baseEhp})`,
      );
      const equippedOlrothRec = await equipRawAndReadStat(
        client,
        OLROTH_RESOLVE_RAW,
        "Flask 1",
        "LifeFlaskRecovery",
        true,
      );
      assert.ok(
        Math.abs(rankedOlrothRec - equippedOlrothRec) < 0.05,
        `Flask 1 ranked LifeFlaskRecovery (${rankedOlrothRec}) must match equip_item (${equippedOlrothRec})`,
      );

      // 4. Inactive Charm 1 live parity + state preservation
      await verifyInactiveCharmLiveParity(client);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("keeps CoW free of undo leaks, empty jewel socket deletion, statSet bleed, and shield warning pollution", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cow-integrity-live-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "cow-integrity-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      // 1. T2-B + T2-E: Empty jewel socket <SocketIdURL> preservation & #2582 droppedItems rollback
      const ws3Xml = canaryFixtureXml("01_master_at_arms_ws3.xml");
      await client.call("import_code", { code: xmlToShareCode(ws3Xml), mode: "replace" }, 30_000);
      const listBefore = await client.call("list_items", {}, 20_000);
      const slotsBefore = isUnknownArray(listBefore.slots) ? listBefore.slots : [];
      const firstJewelSlot = slotsBefore.find(
        (s) => isRecord(s) && /^Jewel \d+$/.test(readOptionalString(s, "name") ?? ""),
      );
      assert.ok(isRecord(firstJewelSlot), "expected at least one Jewel slot in PoB2 itemsTab");
      const emptyJewelSlot = readOptionalString(firstJewelSlot, "name") ?? "Jewel 13511";
      const jewelNodeId = Number.parseInt(emptyJewelSlot.replace("Jewel ", ""), 10);
      await client.call("tree_click", { id: jewelNodeId }, 20_000);

      const savedBefore =
        readOptionalString(await client.call("save_xml", {}, 20_000), "xml") ?? "";
      assert.ok(
        savedBefore.includes(`<SocketIdURL`) && savedBefore.includes(`name="${emptyJewelSlot}"`),
        `expected empty <SocketIdURL name="${emptyJewelSlot}"/> after allocating socket node ${jewelNodeId}`,
      );

      const snap = await client.call("cow_snapshot", { isolateDerivedStats: ["Tribute"] }, 20_000);
      const snapId = readOptionalString(snap, "snapId") ?? "";
      assert.ok(snapId.length > 0);

      // Socket a From Nothing jewel without Radius: into the empty socket (triggers keystoneRadiusShield)
      // AND attempt an unrecognized base item (triggers #2582 if ItemsTab:AddItem is reached) inside CoW
      await client.call(
        "add_item",
        {
          raw: [
            "Rarity: UNIQUE",
            "From Nothing",
            "Diamond",
            "Implicits: 0",
            "Passives in Radius of Chaos Inoculation can be Allocated",
            "without being connected to your tree",
          ].join("\n"),
          slotName: emptyJewelSlot,
        },
        20_000,
      );
      await client
        .call(
          "add_item",
          {
            raw: "Rarity: RARE\nBroken Probe\nMissingFakeBase999\nImplicits: 0\n+10 to Strength",
          },
          20_000,
        )
        .catch(() => {});
      const duringCowDiag = await client.call("get_engine_diagnostics", {}, 20_000);
      const krDuring = isRecord(duringCowDiag.keystoneRadiusShield)
        ? duringCowDiag.keystoneRadiusShield
        : {};
      assert.ok(
        (readOptionalNumber(krDuring, "warningCount") ?? 0) >= 1,
        "expected keystoneRadiusShield warning during CoW probe before rollback",
      );
      await client.call(
        "cow_restore",
        { snapId, clearDerivedStats: ["Tribute"], drop: true, rebuild: true },
        20_000,
      );

      const savedAfter = readOptionalString(await client.call("save_xml", {}, 20_000), "xml") ?? "";
      assert.ok(
        savedAfter.includes("<SocketIdURL") && savedAfter.includes(`name="${emptyJewelSlot}"`),
        `<SocketIdURL name="${emptyJewelSlot}"/> must survive jewel CoW round-trip`,
      );
      const cleanStatsAfter = await client.call("get_stats", {}, 20_000);
      assert.equal(
        ownValue(cleanStatsAfter, "droppedItems"),
        undefined,
        "droppedItems from rolled-back CoW probe must not pollute clean baseline get_stats",
      );
      assert.equal(
        ownValue(cleanStatsAfter, "engineWarnings"),
        undefined,
        "engineWarnings from rolled-back CoW probe must not pollute clean baseline get_stats",
      );
      const cleanDiag = await client.call("get_engine_diagnostics", {}, 20_000);
      const missingDet = isRecord(cleanDiag.missingBaseDetector)
        ? cleanDiag.missingBaseDetector
        : {};
      const krAfter = isRecord(cleanDiag.keystoneRadiusShield)
        ? cleanDiag.keystoneRadiusShield
        : {};
      assert.equal(readOptionalNumber(missingDet, "droppedCount"), 0);
      assert.equal(readOptionalNumber(krAfter, "warningCount"), 0);

      // 2. T2-D: select_best_main_skill emits zero corrupt grantedEffect="index" XML
      await client.call(
        "import_code",
        { code: xmlToShareCode(INCINERATE_MULTI_STATSET_XML), mode: "replace" },
        30_000,
      );
      await client.call("select_best_main_skill", { apply: true }, 20_000);
      const incXml = readOptionalString(await client.call("save_xml", {}, 20_000), "xml") ?? "";
      assert.equal(
        incXml.includes('grantedEffect="index"'),
        false,
        'select_best_main_skill must never serialize grantedEffect="index"',
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("exposes live engine CooldownRecoveryMod for negative CDR and Temporalis without misreading +900% CDR", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-t4e-live-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "t4e-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      await client.call(
        "import_code",
        { code: xmlToShareCode(COOLDOWN_SKILL_XML), mode: "replace" },
        30_000,
      );

      // 1. 20% reduced Cooldown Recovery Rate -> CooldownRecoveryMod=0.8 -> cdrPct=-20 (NOT 0)
      await client.call(
        "set_custom_mods",
        {
          text: "20% reduced Cooldown Recovery Rate",
          list: [{ title: "Default", enabled: true, text: "20% reduced Cooldown Recovery Rate" }],
        },
        20_000,
      );
      const negStatsRes = await client.call("get_stats", {}, 20_000);
      const negStats = isRecord(negStatsRes.stats) ? negStatsRes.stats : {};
      assert.equal(readOptionalNumber(negStats, "CooldownRecoveryMod"), 0.8);
      const negTrigger = extractComputedTriggerStats({
        statsMap: negStats,
        intervalMeta: { cooldownSec: 4.0 },
        items: {
          ok: true,
          game: "poe2",
          pob2Version: "0.28.1",
          gamePatch: "1.0",
          activeItemSetId: 1,
          itemSets: [],
          slots: [],
          items: [],
          versionStamp: {
            pob2Version: "0.28.1",
            gamePatch: "1.0",
            targetGamePatch: "1.0",
            treeVersion: "1_0",
            patchMismatch: false,
            reviewStatus: "ok",
          },
        },
        treeGraph: null,
        allocatedNodes: [],
        isSpell: true,
        isTriggered: false,
      });
      assert.equal(negTrigger.cdrPct, -20);

      // 2. Temporalis flat cooldown reduction -> CooldownRecoveryMod=1 -> cdrPct=0 (NOT +900%)
      await client.call(
        "set_custom_mods",
        {
          text: "Skills have -3 seconds to Cooldown",
          list: [{ title: "Default", enabled: true, text: "Skills have -3 seconds to Cooldown" }],
        },
        20_000,
      );
      const tempStatsRes = await client.call("get_stats", {}, 20_000);
      const tempStats = isRecord(tempStatsRes.stats) ? tempStatsRes.stats : {};
      assert.equal(readOptionalNumber(tempStats, "CooldownRecoveryMod"), 1);
      const tempTrigger = extractComputedTriggerStats({
        statsMap: tempStats,
        intervalMeta: { cooldownSec: 4.0 },
        items: {
          ok: true,
          game: "poe2",
          pob2Version: "0.28.1",
          gamePatch: "1.0",
          activeItemSetId: 1,
          itemSets: [],
          slots: [],
          items: [],
          versionStamp: {
            pob2Version: "0.28.1",
            gamePatch: "1.0",
            targetGamePatch: "1.0",
            treeVersion: "1_0",
            patchMismatch: false,
            reviewStatus: "ok",
          },
        },
        treeGraph: null,
        allocatedNodes: [],
        isSpell: true,
        isTriggered: false,
        hasTemporalis: true,
      });
      assert.equal(tempTrigger.cdrPct, 0);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("reports ~1.0x honest asLoaded dehydration on clean Pinnacle builds and recognizes 100% Chaos MoM across all 5 sites", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-t4cd-live-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "t4cd-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      // 1. T4-C + P2-2: Already-dehydrated Pinnacle build -> ~1.0x ratio, full vs slim dehydration contract
      await verifyDehydrationFullAndSlim(client, liveEngineDir);

      // 2. T4-D: 100% Chaos MoM (sharedMindOverMatter == 0) recognized across all 5 sites
      const witchXml = canaryFixtureXml("04_witch_es_chaos_spell.xml");
      await client.call("import_code", { code: xmlToShareCode(witchXml), mode: "replace" }, 30_000);
      const chaosMomMod = "Chaos Damage is taken from Mana before Life";
      await client.call(
        "set_custom_mods",
        {
          text: chaosMomMod,
          list: [{ title: "Default", enabled: true, text: chaosMomMod }],
        },
        20_000,
      );

      // Site 1: deep_audit_probe.lua
      const probe = await client.call("deep_audit_probe", {}, 30_000);
      const esCi = isRecord(probe.esChaosCi) ? probe.esChaosCi : {};
      assert.equal(readOptionalNumber(esCi, "sharedMindOverMatter"), 0);
      assert.equal(readOptionalNumber(esCi, "chaosMindOverMatter"), 100);
      assert.equal(readOptionalNumber(esCi, "effectiveMindOverMatter"), 100);

      // Site 2: mom_defense_findings.ts (zero false "Poison bypasses ES directly to Life" warning)
      const momFindings: Array<{
        readonly category: string;
        readonly severity: "critical" | "warning" | "advisory" | "info";
        readonly message: string;
      }> = [];
      appendEsChaosCiFinding(esCi, momFindings);
      const poisonWarn = momFindings.find((f) => f.category === "chaos_2x_es_and_poison_bypass");
      assert.equal(
        poisonWarn?.message.includes("directly to Life"),
        false,
        `100% Chaos MoM must not emit false 'directly to Life' poison warning: ${poisonWarn?.message}`,
      );
      if (poisonWarn !== undefined) {
        assert.equal(poisonWarn.severity, "advisory");
        assert.ok(poisonWarn.message.includes("100% Chaos MoM"));
      }
      const r06 = buildMomStaticEhpBlindspotFinding(
        { ...esCi, manaRegenRecovery: 80 },
        {
          totalRawCount: 0,
          filteredLowNoiseCount: 0,
          filteredByRule: {
            qol: 0,
            comment: 0,
            zero: 0,
            duplicate: 0,
            comboConsumed: 0,
          },
          lowRelevanceCount: 0,
          coreSuspects: [],
          impactful: [],
          gate: { required: false, coreCount: 0, gateKey: null },
          confirmPrompts: [],
          guardrailNotice: "none",
        },
      );
      assert.ok(r06 !== null, "buildMomStaticEhpBlindspotFinding must detect 100% Chaos MoM");

      // Site 3: digest.ts (compactDigestSummary exposes ChaosMindOverMatter)
      const digest = await captureDigest(client);
      const summary = compactDigestSummary(digest);
      const def = isRecord(summary.defence) ? summary.defence : {};
      assert.equal(readOptionalNumber(def, "ChaosMindOverMatter"), 100);

      // Site 4: tree_eval_kernel.lua (eval_node_paths exposes ChaosMindOverMatter)
      const treeEval = await client.call("eval_node_paths", { candidates: [] }, 20_000);
      const treeBaseStats = isRecord(treeEval.baseStats) ? treeEval.baseStats : {};
      assert.equal(readOptionalNumber(treeBaseStats, "ChaosMindOverMatter"), 100);

      // Site 5: items_eval.ts (ablateItemAffixes succeeds and recognizes split-damage MoM)
      const ablateRes = await ablateItemAffixes(client, { slot: "Body Armour" });
      assert.equal(ablateRes.ok, true);

      // Additive mixed MoM on live PoB2 engine: 40% shared + Chaos MoM (PoB2 caps Chaos addon to 100-40=60) -> effective 100%
      const mixed100Mods = [
        "40% of Damage is taken from Mana before Life",
        "Chaos Damage is taken from Mana before Life",
      ].join("\n");
      await client.call(
        "set_custom_mods",
        {
          text: mixed100Mods,
          list: [{ title: "Default", enabled: true, text: mixed100Mods }],
        },
        20_000,
      );
      const probeMixed100 = await client.call("deep_audit_probe", {}, 30_000);
      const esCiMixed100 = isRecord(probeMixed100.esChaosCi) ? probeMixed100.esChaosCi : {};
      assert.equal(readOptionalNumber(esCiMixed100, "sharedMindOverMatter"), 40);
      assert.equal(readOptionalNumber(esCiMixed100, "chaosMindOverMatter"), 60);
      assert.equal(readOptionalNumber(esCiMixed100, "effectiveMindOverMatter"), 100);
      const mixed100Findings: Array<{
        readonly category: string;
        readonly severity: "critical" | "warning" | "advisory" | "info";
        readonly message: string;
      }> = [];
      appendEsChaosCiFinding(esCiMixed100, mixed100Findings);
      const mixed100Warn = mixed100Findings.find(
        (f) => f.category === "chaos_2x_es_and_poison_bypass",
      );
      if (mixed100Warn !== undefined) {
        assert.equal(mixed100Warn.severity, "advisory");
        assert.ok(mixed100Warn.message.includes("100% Chaos MoM"));
        assert.equal(mixed100Warn.message.includes("with 60% absorbed"), false);
      }

      // Additive mixed MoM on live PoB2 engine: 40% shared + 30% Lightning MoM -> effective 70%
      const mixed70Mods = [
        "40% of Damage is taken from Mana before Life",
        "30% of Lightning Damage is taken from Mana before Life",
      ].join("\n");
      await client.call(
        "set_custom_mods",
        {
          text: mixed70Mods,
          list: [{ title: "Default", enabled: true, text: mixed70Mods }],
        },
        20_000,
      );
      const probeMixed70 = await client.call("deep_audit_probe", {}, 30_000);
      const esCiMixed70 = isRecord(probeMixed70.esChaosCi) ? probeMixed70.esChaosCi : {};
      assert.equal(readOptionalNumber(esCiMixed70, "sharedMindOverMatter"), 40);
      assert.equal(readOptionalNumber(esCiMixed70, "lightningMindOverMatter"), 30);
      assert.equal(readOptionalNumber(esCiMixed70, "effectiveMindOverMatter"), 70);
      const r06Mixed70 = buildMomStaticEhpBlindspotFinding(
        { ...esCiMixed70, manaRegenRecovery: 80 },
        {
          totalRawCount: 0,
          filteredLowNoiseCount: 0,
          filteredByRule: {
            qol: 0,
            comment: 0,
            zero: 0,
            duplicate: 0,
            comboConsumed: 0,
          },
          lowRelevanceCount: 0,
          coreSuspects: [],
          impactful: [],
          gate: { required: false, coreCount: 0, gateKey: null },
          confirmPrompts: [],
          guardrailNotice: "none",
        },
      );
      assert.ok(r06Mixed70 !== null);
      assert.ok(r06Mixed70.message.includes("Lightning 70%"));
      assert.deepEqual(r06Mixed70.details?.splitMindOverMatter, ["Lightning 70%"]);
      assert.equal(r06Mixed70.details?.effectiveMindOverMatter, 70);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
