// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  BridgeClient,
  isValidEngineDir,
  loadTreeNodeCatalog,
  type SnapshotWorker,
  statDrift,
  withCowSnapshot,
} from "@pob4agents/lua-bridge";
import { type JewelRadiusTier, TreeTopologyPayloadSchema } from "@pob4agents/schema";
import { digestFromStats, verifyBuildRestored } from "../src/snapshot/index.js";
import { runLuajitHarness, verifyIsolatedLuaEdgeCases } from "./live_engine_lua_harness.js";

// Ranger start (50459) plus 4 connected normal passive nodes so points.used === 4 (> 0).
const LIVE_POE2_RANGER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

// Real PoE2 Spirit-reserving build: Herald of Thunder (30) + Clarity I (+10) and Wind Dancer (30),
// with +120 Spirit via Solar Amulet + custom mods so breakdown.SpiritReserved.reservations is non-empty.
const LIVE_POE2_SPIRIT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Herald of Thunder" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Clarity I" level="1" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Wind Dancer" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Spirit Charm
Solar Amulet
Implicits: 1
+15 to Spirit
+45 to Spirit
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Amulet" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="customMods" string="+100 to Spirit"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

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

function asSnapshotWorker(client: BridgeClient): SnapshotWorker {
  return {
    slotName: client.slotName,
    get lastGoodCode() {
      return client.lastGoodCode;
    },
    set lastGoodCode(v: string | null) {
      client.lastGoodCode = v;
    },
    get hasLoadedBuild() {
      return client.hasLoadedBuild;
    },
    set hasLoadedBuild(v: boolean) {
      client.hasLoadedBuild = v;
    },
    isAlive: () => client.isAlive(),
    getGeneration: () => client.getGeneration(),
    getRequestCount: () => client.getRequestCount(),
    getCaps: () => client.getCaps(),
    call: (method, params, timeoutMs) => client.call(method, params, timeoutMs),
    callBatch: (calls, timeoutMs) => client.callBatch(calls, timeoutMs),
  };
}

async function verifyLiveSpiritReservationBreakdown(client: BridgeClient): Promise<void> {
  await client.call(
    "import_code",
    { code: xmlToShareCode(LIVE_POE2_SPIRIT_XML), mode: "replace" },
    30_000,
  );
  const statsRes = await client.call("get_stats", {}, 20_000);
  const stats = isRecord(statsRes.stats) ? statsRes.stats : {};
  const statSpirit = readOptionalNumber(stats, "Spirit") ?? 0;
  const statReserved = readOptionalNumber(stats, "SpiritReserved") ?? 0;
  const statUnreserved = readOptionalNumber(stats, "SpiritUnreserved") ?? 0;
  assert.ok(statSpirit >= 100, `expected >= 100 Spirit on spirit test build, got ${statSpirit}`);
  assert.ok(
    statReserved > 0,
    `expected positive SpiritReserved from real Herald of Thunder + Wind Dancer, got ${statReserved}`,
  );
  assert.equal(statUnreserved, statSpirit - statReserved);

  const spiritRes = await client.call("get_spirit_breakdown", {}, 20_000);
  assert.equal(readOptionalNumber(spiritRes, "spiritTotal"), statSpirit);
  assert.equal(readOptionalNumber(spiritRes, "spiritReserved"), statReserved);
  assert.equal(readOptionalNumber(spiritRes, "spiritDemanded"), statReserved);
  assert.equal(readOptionalNumber(spiritRes, "spiritUnreserved"), statUnreserved);
  assert.equal(readOptionalBoolean(spiritRes, "ws2Populated"), false);

  // Verify real PoB2 `player.breakdown.SpiritReserved.reservations` rows exist, are non-empty,
  // carry valid numeric base/total fields, and sum to total reserved Spirit.
  const rawBreakdown = ownValue(spiritRes, "breakdownReservations");
  assert.equal(
    isUnknownArray(rawBreakdown),
    true,
    "expected breakdownReservations array from real PoB2 breakdown.SpiritReserved.reservations",
  );
  const rows = isUnknownArray(rawBreakdown) ? rawBreakdown : [];
  assert.ok(
    rows.length >= 2,
    `expected >= 2 reservation rows in breakdown.SpiritReserved.reservations, got ${rows.length}`,
  );
  let breakdownTotalSum = 0;
  const breakdownNames = new Set<string>();
  for (const row of rows) {
    assert.equal(isRecord(row), true, "each breakdownReservations row must be an object");
    if (!isRecord(row)) continue;
    const skillName = readOptionalString(row, "skillName") ?? "";
    const base = readOptionalNumber(row, "base");
    const total = readOptionalNumber(row, "total");
    assert.ok(skillName.length > 0, "breakdown reservation row must include non-empty skillName");
    assert.ok(base !== undefined && base > 0, `expected positive base for ${skillName}`);
    assert.ok(total !== undefined && total > 0, `expected positive total for ${skillName}`);
    breakdownNames.add(skillName);
    breakdownTotalSum += total;
  }
  assert.equal(
    breakdownNames.has("Herald of Thunder"),
    true,
    `expected Herald of Thunder in breakdown.SpiritReserved.reservations, got ${[...breakdownNames].join(", ")}`,
  );
  assert.equal(
    breakdownNames.has("Wind Dancer"),
    true,
    `expected Wind Dancer in breakdown.SpiritReserved.reservations, got ${[...breakdownNames].join(", ")}`,
  );
  assert.equal(
    breakdownTotalSum,
    statReserved,
    `sum of breakdown.SpiritReserved.reservations (${breakdownTotalSum}) must equal SpiritReserved (${statReserved})`,
  );

  // Verify structured entries & Clarity I support attribution align with total reserved Spirit.
  const rawEntries = ownValue(spiritRes, "entries");
  assert.equal(isUnknownArray(rawEntries), true);
  const entries = isUnknownArray(rawEntries) ? rawEntries : [];
  assert.ok(entries.length >= 2);
  let entriesTotalSum = 0;
  let foundClaritySupport = false;
  for (const entry of entries) {
    assert.equal(isRecord(entry), true);
    if (!isRecord(entry)) continue;
    const groupFlat = readOptionalNumber(entry, "totalGroupReservedFlat") ?? 0;
    assert.ok(groupFlat > 0);
    entriesTotalSum += groupFlat;
    const sups = ownValue(entry, "supports");
    if (isUnknownArray(sups)) {
      for (const sup of sups) {
        if (
          isRecord(sup) &&
          readOptionalString(sup, "name") === "Clarity I" &&
          (readOptionalNumber(sup, "reservedFlat") ?? 0) > 0
        ) {
          foundClaritySupport = true;
        }
      }
    }
  }
  assert.equal(entriesTotalSum, statReserved);
  assert.equal(foundClaritySupport, true, "expected Clarity I support spirit reservation entry");

  // Also check deep_audit_probe reports real spirit reservations and WS2 unpopulated accurately.
  const auditRes = await client.call("deep_audit_probe", {}, 20_000);
  const auditSpirit = ownValue(auditRes, "spirit");
  assert.equal(isRecord(auditSpirit), true);
  if (isRecord(auditSpirit)) {
    assert.equal(readOptionalNumber(auditSpirit, "total"), statSpirit);
    assert.equal(readOptionalNumber(auditSpirit, "demanded"), statReserved);
    const auditResList = ownValue(auditSpirit, "reservations");
    assert.equal(isUnknownArray(auditResList) && auditResList.length >= 2, true);
  }
  const swapAudit = ownValue(auditRes, "weaponSetSwapAudit");
  assert.equal(isRecord(swapAudit), true);
  if (isRecord(swapAudit)) {
    assert.equal(readOptionalBoolean(swapAudit, "ws1Populated"), true);
    assert.equal(readOptionalBoolean(swapAudit, "ws2Populated"), false);
    const ws2 = ownValue(swapAudit, "ws2");
    assert.equal(isRecord(ws2) ? readOptionalBoolean(ws2, "populated") : undefined, false);
  }
}

async function verifyCowDerivedIsolation(
  client: BridgeClient,
  worker: SnapshotWorker,
): Promise<void> {
  const baseStatsRes = await client.call("get_stats", {}, 20_000);
  const baseStats = isRecord(baseStatsRes.stats) ? baseStatsRes.stats : {};
  const baseTribute = readOptionalNumber(baseStats, "Tribute") ?? 0;
  const baseDevotion = readOptionalNumber(baseStats, "Devotion") ?? 0;
  const baseLife = readOptionalNumber(baseStats, "Life") ?? 0;
  assert.ok(baseLife > 0, `expected positive baseline Life, got ${baseLife}`);

  const snapRes = await client.call(
    "cow_snapshot",
    { isolateDerivedStats: ["Tribute", "Devotion"] },
    15_000,
  );
  const snapId = readOptionalString(snapRes, "snapId");
  assert.ok(snapId && snapId.length > 0, "expected non-empty snapId");

  await client.call("set_build_field", { field: "level", value: 95 }, 15_000);
  await client.call(
    "set_custom_mods",
    { text: "+15 to Tribute\n+10 to Devotion", list: [] },
    15_000,
  );
  const mutatedStatsRes = await client.call("get_stats", {}, 20_000);
  const mutatedStats = isRecord(mutatedStatsRes.stats) ? mutatedStatsRes.stats : {};
  assert.equal(readOptionalNumber(mutatedStats, "Tribute"), baseTribute + 15);
  assert.equal(readOptionalNumber(mutatedStats, "Devotion"), baseDevotion + 10);

  const restoreRes = await client.call(
    "cow_restore",
    { snapId, clearDerivedStats: ["Tribute", "Devotion"], drop: true },
    20_000,
  );
  assert.equal(readOptionalBoolean(restoreRes, "ok"), true);

  const clearRes = await client.call(
    "clear_derived_cache",
    {
      stats: ["Tribute", "Devotion"],
      baseline: { Tribute: baseTribute, Devotion: baseDevotion },
    },
    20_000,
  );
  assert.equal(readOptionalBoolean(clearRes, "ok"), true);
  assert.equal(readOptionalBoolean(clearRes, "matchesBaseline"), true);
  const clearedValues = isRecord(clearRes.values) ? clearRes.values : {};
  assert.equal(readOptionalNumber(clearedValues, "Tribute"), baseTribute);
  assert.equal(readOptionalNumber(clearedValues, "Devotion"), baseDevotion);

  const cowTx = await withCowSnapshot(
    worker,
    async (w) => {
      await w.call("set_build_field", { field: "level", value: 94 });
      await w.call("set_custom_mods", { text: "+12 to Tribute", list: [] });
      return { mutated: true };
    },
    { apply: false },
  );
  assert.equal(cowTx.verified, true);
  assert.equal(cowTx.restoreFallback, undefined);
}

async function verifyDirectCalcParity(client: BridgeClient, worker: SnapshotWorker): Promise<void> {
  const freshStatsRes = await client.call("get_stats", {}, 20_000);
  const freshInfoRes = await client.call("get_build_info", {}, 20_000);
  const directRes = await client.call("direct_calc", {}, 20_000);

  const expectedStats = isRecord(freshStatsRes.stats) ? freshStatsRes.stats : {};
  const directStats = isRecord(directRes.stats) ? directRes.stats : {};
  assert.deepEqual(statDrift(expectedStats, directStats), []);
  assert.equal(readOptionalNumber(directRes, "count"), readOptionalNumber(freshStatsRes, "count"));

  const directPoints = isRecord(directRes.points) ? directRes.points : {};
  const infoPoints = isRecord(freshInfoRes.points) ? freshInfoRes.points : {};
  const directUsed = readOptionalNumber(directPoints, "used") ?? 0;
  const infoUsed = readOptionalNumber(infoPoints, "used") ?? 0;
  assert.ok(directUsed > 0, `expected non-zero allocated passive points, got ${directUsed}`);
  assert.equal(directUsed, infoUsed);

  const directSkillFlags = isRecord(directRes.skillFlags) ? directRes.skillFlags : undefined;
  assert.ok(directSkillFlags !== undefined, "expected skillFlags object from direct_calc");
  assert.ok(
    Object.keys(directSkillFlags).length > 0,
    "expected non-empty skillFlags from PoB2 statSet.skillFlags",
  );
  assert.equal(ownValue(directSkillFlags, "attack"), true);
  assert.equal(ownValue(directSkillFlags, "projectile"), true);
  assert.equal(ownValue(directSkillFlags, "hit"), true);

  const digestWithFlags = digestFromStats(expectedStats, {
    buildInfo: freshInfoRes,
    skillFlags: directSkillFlags,
  });
  const verifiedDirect = await verifyBuildRestored(worker, digestWithFlags);
  assert.equal(verifiedDirect.verified, true, verifiedDirect.detail);
}

function readEngineExpectedJewelRadii(liveEngineDir: string): {
  readonly multiplier: number;
  readonly entries: readonly {
    readonly index: number;
    readonly label: string;
    readonly inner: number;
    readonly outer: number;
    readonly effectiveInner: number;
    readonly effectiveOuter: number;
  }[];
  readonly maxEffectiveOuter: number;
} {
  const engineRoot = fs.existsSync(path.join(liveEngineDir, "PoE2", "Modules", "Data.lua"))
    ? path.join(liveEngineDir, "PoE2")
    : liveEngineDir;
  const dataLuaPath = path.join(engineRoot, "Modules", "Data.lua");
  const miscLuaPath = path.join(engineRoot, "Data", "Misc.lua");
  const dataText = fs.readFileSync(dataLuaPath, "utf8");
  const miscText = fs.readFileSync(miscLuaPath, "utf8");
  const multMatch = /\["PassiveTreeJewelDistanceMultiplier"\]\s*=\s*([0-9.]+)/.exec(miscText);
  assert.ok(
    multMatch?.[1] !== undefined,
    "expected PassiveTreeJewelDistanceMultiplier in Misc.lua",
  );
  const multiplier = Number.parseFloat(multMatch[1]);
  assert.ok(Number.isFinite(multiplier) && multiplier > 0);

  const blockStart = dataText.indexOf("data.jewelRadii");
  assert.ok(blockStart >= 0, "expected data.jewelRadii in Data.lua");
  const blockEnd = dataText.indexOf("data.setJewelRadiiGlobally(latestTreeVersion)", blockStart);
  assert.ok(blockEnd > blockStart, "expected end of data.jewelRadii block in Data.lua");
  const block = dataText.slice(blockStart, blockEnd);

  const entryRe =
    /\{\s*inner\s*=\s*([0-9.]+)\s*,\s*outer\s*=\s*([0-9.]+)\s*,[^}]*label\s*=\s*"([^"]+)"[^}]*\}/g;
  const entries: {
    readonly index: number;
    readonly label: string;
    readonly inner: number;
    readonly outer: number;
    readonly effectiveInner: number;
    readonly effectiveOuter: number;
  }[] = [];
  let maxEffectiveOuter = 0;
  let match: RegExpExecArray | null = entryRe.exec(block);
  while (match !== null) {
    const inner = Number.parseFloat(match[1] ?? "0");
    const outer = Number.parseFloat(match[2] ?? "0");
    const label = match[3] ?? "";
    const effectiveInner = inner * multiplier;
    const effectiveOuter = outer * multiplier;
    if (effectiveOuter > maxEffectiveOuter) {
      maxEffectiveOuter = effectiveOuter;
    }
    entries.push({
      index: entries.length + 1,
      label,
      inner,
      outer,
      effectiveInner,
      effectiveOuter,
    });
    match = entryRe.exec(block);
  }
  assert.ok(entries.length >= 4, `expected jewelRadii entries in Data.lua, got ${entries.length}`);
  return { multiplier, entries, maxEffectiveOuter };
}

async function verifyRuntimeTreeTopology(
  client: BridgeClient,
  liveEngineDir: string,
): Promise<void> {
  const topoRes = await client.call("get_tree_topology", {}, 30_000);
  const schemaRes = TreeTopologyPayloadSchema.safeParse(topoRes);
  assert.equal(
    schemaRes.success,
    true,
    schemaRes.success ? "" : `TreeTopologyPayloadSchema failed: ${schemaRes.error.message}`,
  );
  if (schemaRes.success) {
    const expected = readEngineExpectedJewelRadii(liveEngineDir);
    const actualRadii: readonly JewelRadiusTier[] | undefined = schemaRes.data.jewelRadii;
    if (actualRadii === undefined || actualRadii.length !== expected.entries.length) {
      assert.fail(
        `expected ${expected.entries.length} jewelRadii entries, got ${actualRadii?.length ?? 0}`,
      );
    }
    for (let i = 0; i < expected.entries.length; i += 1) {
      const actual: JewelRadiusTier | undefined = actualRadii[i];
      const exp = expected.entries[i];
      if (actual === undefined || exp === undefined) {
        assert.fail(`missing jewelRadii entry at index ${i}`);
      }
      assert.equal(actual.index, exp.index);
      assert.equal(actual.label, exp.label);
      assert.equal(actual.inner, exp.inner);
      assert.equal(actual.outer, exp.outer);
      assert.ok(Math.abs(actual.effectiveInner - exp.effectiveInner) < 1e-6);
      assert.ok(Math.abs(actual.effectiveOuter - exp.effectiveOuter) < 1e-6);
    }
    const maxRadius: number | undefined = schemaRes.data.maxJewelRadius;
    if (maxRadius === undefined) {
      assert.fail("expected maxJewelRadius in get_tree_topology payload");
    }
    assert.ok(
      Math.abs(maxRadius - expected.maxEffectiveOuter) < 1e-6,
      `expected maxJewelRadius=${expected.maxEffectiveOuter}, got ${maxRadius}`,
    );
  }
  const treeVer = readOptionalString(topoRes, "treeVersion");
  assert.ok(treeVer && treeVer.length > 0, "expected non-empty treeVersion");
  const rawNodes = ownValue(topoRes, "nodes");
  assert.equal(isUnknownArray(rawNodes), true, "expected nodes array");
  const nodeList = isUnknownArray(rawNodes) ? rawNodes : [];
  assert.ok(nodeList.length > 1000, `expected >1000 tree nodes, got ${nodeList.length}`);
  assert.equal(readOptionalNumber(topoRes, "nodeCount"), nodeList.length);

  const nodeMap = new Map<number, Readonly<Record<string, unknown>>>();
  const jewelSocketIds: number[] = [];
  let keystoneCount = 0;
  let classStartCount = 0;
  for (const item of nodeList) {
    assert.equal(isRecord(item), true);
    if (!isRecord(item)) continue;
    const id = readOptionalNumber(item, "id");
    assert.ok(id !== undefined && Number.isInteger(id) && id > 0);
    const x = readOptionalNumber(item, "x");
    const y = readOptionalNumber(item, "y");
    assert.ok(x !== undefined && Number.isFinite(x));
    assert.ok(y !== undefined && Number.isFinite(y));
    assert.equal(typeof ownValue(item, "name"), "string");
    assert.notEqual(readOptionalString(item, "type"), "OnlyImage");
    assert.equal(typeof ownValue(item, "isJewelSocket"), "boolean");
    assert.equal(typeof ownValue(item, "isKeystone"), "boolean");
    assert.equal(typeof ownValue(item, "isNotable"), "boolean");
    assert.equal(typeof ownValue(item, "isClassStart"), "boolean");
    assert.equal(typeof ownValue(item, "isAscendancyStart"), "boolean");
    assert.equal(typeof ownValue(item, "isAscendancy"), "boolean");
    assert.equal(typeof ownValue(item, "group"), "number");
    assert.equal(isUnknownArray(ownValue(item, "stats")), true);
    assert.equal(isUnknownArray(ownValue(item, "neighbors")), true);
    nodeMap.set(id, item);
    if (readOptionalBoolean(item, "isJewelSocket") === true) jewelSocketIds.push(id);
    if (readOptionalBoolean(item, "isKeystone") === true) keystoneCount += 1;
    if (readOptionalBoolean(item, "isClassStart") === true) classStartCount += 1;
  }
  assert.ok(jewelSocketIds.length > 0, "expected jewel sockets in runtime topology");
  assert.ok(keystoneCount > 0, "expected keystones in runtime topology");
  assert.ok(classStartCount >= 6, `expected class start nodes, got ${classStartCount}`);

  for (const [id, rec] of nodeMap) {
    const nbs = ownValue(rec, "neighbors");
    if (!isUnknownArray(nbs)) continue;
    for (const nb of nbs) {
      assert.equal(typeof nb === "number" && nodeMap.has(nb) && nb !== id, true);
    }
  }

  const diskCatalog = loadTreeNodeCatalog(liveEngineDir, treeVer);
  if (diskCatalog !== null) {
    const diskJewelSockets: number[] = [];
    for (const meta of diskCatalog.values()) {
      if (meta.isJewelSocket && !meta.isAscendancy && meta.name.toLowerCase() !== "charm socket") {
        diskJewelSockets.push(meta.nodeId);
      }
    }
    assert.deepEqual(
      [...jewelSocketIds].sort((a, b) => a - b),
      diskJewelSockets.sort((a, b) => a - b),
    );
  }

  const topoRepeat = await client.call("get_tree_topology", {}, 20_000);
  assert.equal(readOptionalNumber(topoRepeat, "nodeCount"), nodeList.length);

  // Explicit nonexistent tree version must reject rather than silently falling back to spec.tree.
  await assert.rejects(
    () => client.call("get_tree_topology", { version: "nonexistent_99_9" }, 20_000),
    /PoB2 passive tree unavailable for version nonexistent_99_9/,
  );
}

describe("@pob4agents/lua-bridge Live LuaJIT Engine RPCs", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("classifies Runic Ward hit models via fast-path probe and CalcDefence.lua fingerprint", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ward-probe-"));
    try {
      const currentCalcDef = path.join(runtimeDir, "current", "CalcDefence.lua");
      const legacyCalcDef = path.join(runtimeDir, "legacy", "CalcDefence.lua");
      fs.mkdirSync(path.dirname(currentCalcDef), { recursive: true });
      fs.mkdirSync(path.dirname(legacyCalcDef), { recursive: true });
      fs.writeFileSync(
        currentCalcDef,
        [
          "local calcs = {}",
          "function calcs.reducePoolsByDamage(changedSignature)",
          '  error("changed signature")',
          "  damageRemaindersBeforeES[damageType] = damageRemainder",
          "  if life > 0 then",
          "    local tempDamage = m_min(damageRemainder, life - 1)",
          "    if ward > 0 and wardApplies then",
          "      resourcesLostToTypeDamage[damageType].runicWard = tempDamage",
          "    end",
          "  end",
          "  return { Ward = ward }",
          "end",
          "return calcs.reducePoolsByDamage",
          "",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        legacyCalcDef,
        [
          "local calcs = {}",
          "function calcs.reducePoolsByDamage(changedSignature)",
          '  error("changed signature")',
          "  if ward > 0 then",
          "    ward = ward - tempDamage",
          "  end",
          "  damageRemaindersBeforeES[damageType] = damageRemainder",
          "  if life > 0 then",
          "    life = life - tempDamage",
          "  end",
          "  return { Ward = restoreWard }",
          "end",
          "function calcs.unrelatedGlobalAfterReducer()",
          "  if life > 0 then local x = life - 1; if ward > 0 then resourcesLostToTypeDamage.Physical.runicWard = x end end",
          "end",
          "local function laterLocalHelper() end",
          "return calcs.reducePoolsByDamage",
          "",
        ].join("\n"),
        "utf8",
      );
      const relRoot = path.join(runtimeDir, "relroot");
      const relCalcDef = path.join(relRoot, "RelOnlySubdir", "CalcDefence.lua");
      fs.mkdirSync(path.dirname(relCalcDef), { recursive: true });
      fs.copyFileSync(currentCalcDef, relCalcDef);
      const body = `
local output = { Life = 500, Ward = 0 }
local calls = 0
local tab = { mainOutput = output, calcs = {} }
package.loaded.pob_host = { get_build = function() return { calcsTab = tab } end }
local shields = require("poe2_shields")
local function find_warn(diag, code)
  for _, w in ipairs(diag.engineWarnings) do
    if w.code == code then return w end
  end
  return nil
end
tab.calcs.reducePoolsByDamage = function(_, damage, actor)
  calls = calls + 1
  assert(actor.output ~= output and actor.output.Life == 3 and actor.output.Ward == 2)
  assert(damage.Physical == 1)
  return { Life = 3, Ward = 0 }
end
local d0 = shields.get_diagnostics()
assert(d0.runicWardModel.active == false and d0.runicWardModel.method == "inactive" and d0.runicWardModel.status == nil)
assert(not find_warn(d0, "legacy_runic_ward") and calls == 0)

output.Ward = 100
local d1 = shields.get_diagnostics()
local d2 = shields.get_diagnostics()
assert(d1.runicWardModel.status == "legacy" and d1.runicWardModel.method == "probe")
assert(find_warn(d1, "legacy_runic_ward") and find_warn(d2, "legacy_runic_ward") and calls == 1)

output.Ward = 0
assert(not find_warn(shields.get_diagnostics(), "legacy_runic_ward"))

output.Ward = 100
tab.calcs.reducePoolsByDamage = function() return { Life = 2, Ward = 2 } end
local dCur = shields.get_diagnostics()
assert(dCur.runicWardModel.status == "current" and dCur.runicWardModel.method == "probe")
assert(#dCur.engineWarnings == 0)

-- Fallback to CalcDefence.lua source fingerprint when fast-path signature fails.
tab.calcs.reducePoolsByDamage = dofile(${JSON.stringify(currentCalcDef.replaceAll("\\", "/"))})
local dFpCur = shields.get_diagnostics()
assert(dFpCur.runicWardModel.status == "current" and dFpCur.runicWardModel.method == "source_fingerprint")
assert(#dFpCur.engineWarnings == 0)

-- Global function appearing before a later local function must terminate the slice cleanly.
tab.calcs.reducePoolsByDamage = dofile(${JSON.stringify(legacyCalcDef.replaceAll("\\", "/"))})
local dFpLeg = shields.get_diagnostics()
assert(dFpLeg.runicWardModel.status == "legacy" and dFpLeg.runicWardModel.method == "source_fingerprint")
assert(find_warn(dFpLeg, "legacy_runic_ward") ~= nil)

-- Relative @RelOnlySubdir/CalcDefence.lua resolves via GetScriptPath() fallback when cwd and arg[1] have no match.
local orig_arg1 = arg and arg[1]
if type(arg) == "table" then arg[1] = ${JSON.stringify(path.join(runtimeDir, "empty-arg1").replaceAll("\\", "/"))} end
_G.GetScriptPath = function() return ${JSON.stringify(relRoot.replaceAll("\\", "/"))} end
local rel_chunk = assert(loadstring(io.open(${JSON.stringify(relCalcDef.replaceAll("\\", "/"))}, "rb"):read("*a"), "@RelOnlySubdir/CalcDefence.lua"))
tab.calcs.reducePoolsByDamage = rel_chunk()
local dFpRel = shields.get_diagnostics()
assert(dFpRel.runicWardModel.status == "current" and dFpRel.runicWardModel.method == "source_fingerprint")
assert(#dFpRel.engineWarnings == 0)
_G.GetScriptPath = nil
if type(arg) == "table" then arg[1] = orig_arg1 end

io.write(dkjson.encode({ ok = true }))
`;
      assert.equal(runLuajitHarness(liveEngineDir, runtimeDir, "ward", body).ok, true);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("emits unknown Runic Ward diagnostic instead of failing open when reducer signature and source fingerprint do not match", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ward-unknown-"));
    try {
      const body = `
local output = { Life = 500, Ward = 150 }
local tab = { mainOutput = output, calcs = {} }
local throw_host = false
package.loaded.pob_host = {
  get_build = function()
    if throw_host then error("simulated host fault") end
    return { calcsTab = tab }
  end,
}
local shields = require("poe2_shields")
local function assert_unknown(diag)
  assert(diag.ok == true)
  assert(type(diag.runicWardModel) == "table")
  assert(diag.runicWardModel.status == "unknown")
  assert(diag.runicWardModel.method == "inconclusive")
  local found = nil
  for _, w in ipairs(diag.engineWarnings) do
    if w.code == "runic_ward_model_unknown" then found = w end
  end
  assert(found ~= nil and found.status == "unknown" and found.severity == "warning")
end

-- 1. Reducer with incompatible signature throwing an error (not in CalcDefence.lua).
tab.calcs.reducePoolsByDamage = function(newSignature) error("incompatible reducer signature") end
assert_unknown(shields.get_diagnostics())

-- 2. Reducer mutating in-place and returning nil.
tab.calcs.reducePoolsByDamage = function() return nil end
assert_unknown(shields.get_diagnostics())

-- 3. Reducer returning unrecognized pool values.
tab.calcs.reducePoolsByDamage = function() return { Life = 1, Ward = 1 } end
assert_unknown(shields.get_diagnostics())

-- 4. Missing reducer function with active Ward.
tab.calcs.reducePoolsByDamage = nil
assert_unknown(shields.get_diagnostics())

-- 5. Unexpected error inside Ward probe is caught by pcall without breaking get_diagnostics().
throw_host = true
assert_unknown(shields.get_diagnostics())

io.write(dkjson.encode({ ok = true }))
`;
      assert.equal(runLuajitHarness(liveEngineDir, runtimeDir, "ward-unknown", body).ok, true);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("verifies clear_derived_cache, direct_calc, get_tree_topology, and red_text_probe on real LuaJIT", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-rpcs-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "live-rpcs",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      const caps = client.getCaps();
      assert.equal(caps.cowSnapshot, true);
      assert.equal(caps.clearDerivedCache, true);
      assert.equal(caps.directCalc, true);
      assert.equal(caps.treeTopology, true);

      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_POE2_RANGER_XML), mode: "replace" },
        30_000,
      );

      const worker = asSnapshotWorker(client);
      await verifyCowDerivedIsolation(client, worker);
      await verifyDirectCalcParity(client, worker);
      await verifyRuntimeTreeTopology(client, liveEngineDir);

      const liveProbe = await client.call("red_text_probe", {}, 20_000);
      assert.equal(ownValue(liveProbe, "canUseBonded"), false);

      await verifyLiveSpiritReservationBreakdown(client);

      verifyIsolatedLuaEdgeCases(liveEngineDir, runtimeDir);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("applies Charged Staff Quarterstaff added lightning damage and resolves Queen's Procession on real LuaJIT", {
    skip: !hasRealEngine,
  }, async () => {
    const buildXml = (chargedEnabled: boolean): string => `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Monk" ascendClassName="Invoker" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="10" ascendClassId="1" nodes="53118"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Tempest Flurry" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="${chargedEnabled ? "true" : "false"}" mainActiveSkill="1">
        <Gem nameSpec="Charged Staff" level="20" quality="0" enabled="${chargedEnabled ? "true" : "false"}"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Storm Pillar
Barrier Quarterstaff
Quality: 20
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Queen Band
Gold Ring
Implicits: 1
Grants Skill: Queen's Procession
+30 to maximum Life
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Ring 1" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="usePowerCharges" boolean="true"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-0281-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "live-0281",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      await client.call(
        "import_code",
        { code: xmlToShareCode(buildXml(true)), mode: "replace" },
        30_000,
      );
      const statsOn = await client.call("get_stats", {}, 20_000);
      const skillsOn = await client.call("list_skills", {}, 20_000);
      const groups = ownValue(skillsOn, "groups");
      assert.equal(isUnknownArray(groups), true);
      const hasQueensProcession =
        isUnknownArray(groups) &&
        groups.some((group) => {
          if (!isRecord(group)) return false;
          const gems = ownValue(group, "gems");
          return (
            isUnknownArray(gems) &&
            gems.some(
              (gem) =>
                isRecord(gem) &&
                readOptionalString(gem, "skillId") === "QueensProcessionReservationPlayer" &&
                readOptionalBoolean(gem, "fromItem") === true,
            )
          );
        });
      assert.equal(hasQueensProcession, true, "expected item-granted Queen's Procession group");

      await client.call(
        "import_code",
        { code: xmlToShareCode(buildXml(false)), mode: "replace" },
        30_000,
      );
      const statsOff = await client.call("get_stats", {}, 20_000);
      const onRecord = ownValue(statsOn, "stats");
      const offRecord = ownValue(statsOff, "stats");
      const dpsOn = isRecord(onRecord) ? (readOptionalNumber(onRecord, "CombinedDPS") ?? 0) : 0;
      const dpsOff = isRecord(offRecord) ? (readOptionalNumber(offRecord, "CombinedDPS") ?? 0) : 0;
      assert.ok(
        dpsOn > dpsOff && dpsOff > 0,
        `expected Charged Staff Quarterstaff buff to increase Tempest Flurry DPS (${dpsOn} > ${dpsOff})`,
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
