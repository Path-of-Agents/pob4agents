// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ok, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { decodeTrade2Shortlink } from "@pob4agents/market";
import { ExtremeOutputSchema } from "@pob4agents/schema";
import {
  type StatSnapshot,
  selectTierStackingCandidates,
  statSnapshotFromPobStats,
  type TreeGraph,
} from "@pob4agents/solvers";
import { runExtremePipeline } from "../src/extreme/orchestrator.js";
import { canonicalizePob2XmlForHash, sha256Hex } from "../src/extreme/p0_hygiene.js";
import { detectWeaponHandedness } from "../src/extreme/p1_diagnostics.js";
import { mineTreeReallocateCandidatesLive } from "../src/extreme/p3_tree_reallocate.js";
import {
  buildOfflineUniqueTradeLink,
  classifyProtectedEquipmentSlot,
  collectMainSkillItemSlots,
  detectWeaponHandednessFromRaw,
} from "../src/extreme/p3_unique_probe.js";
import { applyCatalystQualityToRaw } from "../src/extreme/p5_fix_gaps.js";
import { buildBuildTagFilteredSpiritRepackNote } from "../src/extreme/p5_spirit.js";
import { assertExportFormatsAllowed } from "../src/extreme/p6_export.js";
import { createTransportWorkerAdapter } from "../src/index.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      candidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    candidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function buildProtectedAndProbeableRangerXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec title="Default" treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143,46213,14354,55625"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" includeInFullDPS="true" mainActiveSkill="1" label="MainBow">
        <Gem nameSpec="Lightning Arrow" gemId="Metadata/Items/Gems/SkillGemLightningArrow" skillId="LightningArrowPlayer" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 30 to 60 Physical Damage
20% increased Attack Speed
+40% to Fire Resistance
+40% to Cold Resistance
+40% to Lightning Resistance
+40% to Chaos Resistance</Item>
    <Item id="2">Rarity: RARE
Protected Helm
Twig Circlet
Implicits: 1
{enchant}+15 to maximum Life
+50 to maximum Life
+40% to Fire Resistance
+40% to Cold Resistance
+40% to Lightning Resistance
+35% to Chaos Resistance</Item>
    <Item id="3">Rarity: RARE
Twice Corrupted Gloves
Suede Bracers
Twice Corrupted
Implicits: 0
+40 to maximum Life
+35% to Fire Resistance
+35% to Cold Resistance
+35% to Lightning Resistance
+25% to Chaos Resistance</Item>
    <Item id="4">Rarity: RARE
Bound Boots
Rawhide Boots
Implicits: 0
{rune}Cannot be removed
+40 to maximum Life
+35% to Fire Resistance
+35% to Cold Resistance
+35% to Lightning Resistance</Item>
    <Item id="5">Rarity: UNIQUE
Blueflame Bracers
Goldcast Cuffs
Implicits: 0
100% of Cold Damage Converted to Fire Damage</Item>
    <Item id="6">Rarity: RARE
Plain Ring
Iron Ring
Implicits: 1
Adds 1 to 4 Physical Damage to Attacks
+20 to maximum Life
+30% to Fire Resistance
+30% to Cold Resistance
+30% to Lightning Resistance
+25% to Chaos Resistance</Item>
    <Item id="7">Rarity: RARE
Plain Belt
Rawhide Belt
Implicits: 1
+20 to maximum Life
+25 to Strength
+25 to Intelligence
+30% to Fire Resistance
+30% to Cold Resistance
+30% to Lightning Resistance
+25% to Chaos Resistance</Item>
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Helmet" itemId="2"/>
      <Slot name="Gloves" itemId="3"/>
      <Slot name="Boots" itemId="4"/>
      <Slot name="Ring 1" itemId="6"/>
      <Slot name="Belt" itemId="7"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

function buildPrunableTreeAndRemediationXml(): string {
  // Ranger with a dead-branch twig (nodes 50459 -> ... -> extra low-value nodes) + slight fire deficit
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec title="Default" treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143,19044,32710,46213,14354,55625"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" includeInFullDPS="true" mainActiveSkill="1" label="MainBow">
        <Gem nameSpec="Lightning Arrow" gemId="Metadata/Items/Gems/SkillGemLightningArrow" skillId="LightningArrowPlayer" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Storm Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 35 to 70 Physical Damage
18% increased Attack Speed</Item>
    <Item id="2">Rarity: RARE
Resist Ring
Ruby Ring
Implicits: 1
+25% to Fire Resistance
+40% to Fire Resistance
+40% to Cold Resistance
+40% to Lightning Resistance
+40% to Chaos Resistance</Item>
    <Item id="3">Rarity: RARE
Socket Armour
Leather Vest
Sockets: S S
Implicits: 0
+60 to maximum Life
+50% to Cold Resistance
+50% to Lightning Resistance
+50% to Chaos Resistance</Item>
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Ring 1" itemId="2"/>
      <Slot name="Body Armour" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

async function withOutboundNetworkForbidden<T>(fn: () => Promise<T>): Promise<T> {
  const origFetch = globalThis.fetch;
  const origHttpReq = http.request;
  const origHttpsReq = https.request;
  const origHttpGet = http.get;
  const origHttpsGet = https.get;

  const fail = (label: string): never => {
    throw new Error(
      `Forbidden outbound network call detected during offline extreme test: ${label}`,
    );
  };

  Object.defineProperty(globalThis, "fetch", {
    value: () => fail("globalThis.fetch"),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(http, "request", {
    value: () => fail("http.request"),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(https, "request", {
    value: () => fail("https.request"),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(http, "get", {
    value: () => fail("http.get"),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(https, "get", {
    value: () => fail("https.get"),
    configurable: true,
    writable: true,
  });

  try {
    return await fn();
  } finally {
    Object.defineProperty(globalThis, "fetch", {
      value: origFetch,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(http, "request", {
      value: origHttpReq,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(https, "request", {
      value: origHttpsReq,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(http, "get", {
      value: origHttpGet,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(https, "get", {
      value: origHttpsGet,
      configurable: true,
      writable: true,
    });
  }
}

describe("extreme closed-loop unit guards: 0-API tradeLink, slot protection, catalyst, Darkness-safe spirit", () => {
  it("builds 0-API offline tradeLink locked strictly to status.option='securable' with zero HTTP calls", async () => {
    await withOutboundNetworkForbidden(async () => {
      const link = buildOfflineUniqueTradeLink({
        uniqueName: "Headhunter",
        baseName: "Heavy Belt",
        slot: "Belt",
        realm: "intl",
      });
      assert.equal(link.securableLocked, true);
      assert.equal(link.offline, true);
      assert.equal(link.realm, "intl");
      assert.ok(link.url.startsWith("https://www.pathofexile.com/trade2/search/poe2/"));
      const decoded = decodeTrade2Shortlink(link.url);
      assert.equal(decoded.query.status?.option, "securable");
      assert.equal(decoded.query.name, "Headhunter");
    });
  });

  it("rejects poe2db export format under offline mode with POE2-INVALID-ARGS", () => {
    assert.throws(
      () => assertExportFormatsAllowed(["code", "poe2db"], true),
      (err: unknown) => isRecord(err) && err.code === "POE2-INVALID-ARGS",
    );
    assert.doesNotThrow(() => assertExportFormatsAllowed(["code", "build"], true));
  });

  it("skips protected slots ({enchant}, Twice Corrupted, isSocketBound, core uniques) and vetoes cliff-breaking uniques", () => {
    const mockP0 = {
      parsed: { hasKalandrasTouch: false, hasUhtredsChalice: false },
    };
    const mockP1 = {
      affinityAudit: null,
    };
    const checkSlot = (slot: string, name: string, raw: string, rarity = "RARE") =>
      classifyProtectedEquipmentSlot({
        eq: { slot, item: { name, rarity, raw }, raw, baseName: "Base", itemType: slot },
        p0: mockP0,
        p1: mockP1,
        mainSkillItemSlots: new Set<string>(),
        socketBoundNames: new Set<string>(),
      });

    assert.ok(
      checkSlot("Helmet", "H", "Rarity: RARE\nH\n{enchant}+15 Life").includes("protected_enchant"),
    );
    assert.ok(
      checkSlot("Gloves", "G", "Rarity: RARE\nG\nTwice Corrupted").includes("twice_corrupted"),
    );
    assert.ok(
      checkSlot("Boots", "B", "Rarity: RARE\nB\n{rune}Cannot be removed").includes("isSocketBound"),
    );
    assert.ok(
      checkSlot(
        "Gloves",
        "Blueflame Bracers",
        "Rarity: UNIQUE\nBlueflame Bracers",
        "UNIQUE",
      ).includes("core_build_defining_unique"),
    );
    assert.ok(
      checkSlot("Weapon 1", "Byrnabas", "Rarity: UNIQUE\nByrnabas", "UNIQUE").includes(
        "core_build_defining_unique",
      ),
    );
    assert.deepEqual(checkSlot("Ring 1", "Plain Ring", "Rarity: RARE\nPlain Ring\n+30 Life"), []);

    // Verify 7-gate G4_CLIFF vetoes a unique swap that breaks resistance or spirit floors
    const cliffSnap: StatSnapshot = statSnapshotFromPobStats(
      {
        FireResist: 50,
        FireResistOverCap: 0,
        FireResistMax: 75,
        ColdResist: 75,
        ColdResistOverCap: 20,
        ColdResistMax: 75,
        LightningResist: 75,
        LightningResistOverCap: 20,
        LightningResistMax: 75,
        ChaosResist: 75,
        ChaosResistMax: 75,
        Spirit: 100,
        SpiritReserved: 120,
        SpiritUnreserved: -20,
      },
      { level: 90, ascendancy: "Deadeye" },
    );
    const vetoRes = selectTierStackingCandidates({
      tier: "balanced",
      candidates: [
        {
          id: "unique:belt:glass_cannon",
          label: "Unique Swap (Belt): Glass Cannon",
          kind: "item",
          tierHint: "balanced",
          slot: "Belt",
          rarity: "UNIQUE",
          deltaDpsPct: 18,
          deltaEhpPct: -22,
          spiritUnreservedAfter: -20,
          afterStatSnapshot: cliffSnap,
        },
      ],
      baseContext: {
        ascendancyName: "Deadeye",
        triggerModel: {
          kind: "standard",
          skillName: "Lightning Arrow",
          avgHit: 1000,
          rawPanelDps: 5000,
          modeledRealDps: 5000,
          cappedByMinUseTime: false,
          notes: [],
        },
        overcapTarget: 15,
        chaosFloor: 75,
        hasRakiataInversion: false,
        hasLuckyAlready: false,
        hasRunicWard: false,
        hasKalandrasTouch: false,
      },
    });
    assert.equal(vetoRes.selected.length, 0);
    assert.ok(vetoRes.vetoLedgerEntries.some((e) => e.gateId === "G4_CLIFF"));
  });

  it("applies deterministic Catalyst quality line cleanly and filters Spirit repack by buildTags + Darkness safety", () => {
    const rawRing = "Rarity: RARE\nTest Ring\nRuby Ring\nImplicits: 1\n+25% to Fire Resistance";
    const catalyzed = applyCatalystQualityToRaw(rawRing, "Fire", 20);
    assert.ok(catalyzed.includes("Quality (Fire Modifiers): +20%"));

    const martialSnap = statSnapshotFromPobStats(
      { Spirit: 160, SpiritReserved: 60, SpiritUnreserved: 100, Mana: 300, Life: 2500 },
      { level: 90, ascendancy: "Deadeye" },
    );
    const martialP1 = {
      tree: { keystones: [] },
      skills: { groups: [] },
      buildProfile: { isAttack: true, isSpell: false },
      selectedMainSkillName: "Lightning Arrow",
      baseline: {
        life: 2500,
        energyShield: 0,
        mana: 300,
        className: "Ranger",
        ascendClassName: "Deadeye",
        buildProfileTags: ["Attack", "Bow", "Lightning"],
      },
      diagnose: { audit: { darknessRageAudit: { active: true } } },
    };
    const repack = buildBuildTagFilteredSpiritRepackNote({
      p1: martialP1,
      snap: martialSnap,
    });
    assert.ok(repack.note !== null);
    assert.ok(repack.note.includes("Darkness-safe"));
    assert.ok(
      !repack.selectedLabels.some((l) => l.toLowerCase().includes("archmage")),
      "buildTags filter must exclude Spell-only Archmage on martial Attack Deadeye",
    );
  });

  it("classifies PoE2 Spear + Buckler/Shield as 1H (not 2H) and protects triggerSkillName item slots", () => {
    const spearItems = {
      ok: true as const,
      game: "poe2" as const,
      activeItemSetId: 1,
      slots: [
        { name: "Weapon 1", selItemId: 1 },
        { name: "Weapon 2", selItemId: 2 },
      ],
      items: [
        {
          id: 1,
          name: "Lightning Pike",
          baseName: "Forked Spear",
          type: "Spear",
          raw: "Rarity: RARE\nLightning Pike\nForked Spear\nImplicits: 0\n+20% increased Attack Speed",
        },
        {
          id: 2,
          name: "Iron Buckler",
          baseName: "Painted Buckler",
          type: "Buckler",
          raw: "Rarity: RARE\nIron Buckler\nPainted Buckler\nImplicits: 0\n+40 to maximum Life",
        },
      ],
    };
    assert.equal(detectWeaponHandedness(spearItems), "1h");
    assert.equal(
      detectWeaponHandednessFromRaw(
        "Rarity: UNIQUE\nTangletongue\nForked Spear\nImplicits: 0",
        "Forked Spear",
      ),
      "1h",
    );
    assert.equal(
      detectWeaponHandednessFromRaw(
        "Rarity: UNIQUE\nWidowhail\nCrude Bow\nImplicits: 0",
        "Crude Bow",
      ),
      "2h",
    );

    const protectedTriggerSlots = collectMainSkillItemSlots({
      selectedMainSocketGroup: 1,
      triggerModel: {
        kind: "trigger",
        skillName: "Spark",
        triggerSkillName: "Blink",
        avgHit: 5000,
        rawPanelDps: 20_000,
        modeledRealDps: 20_000,
        cappedByMinUseTime: false,
        notes: [],
      },
      skills: {
        groups: [
          {
            enabled: true,
            includeInFullDPS: true,
            label: "Spark",
            gems: [{ name: "Spark", enabled: true }],
          },
          {
            enabled: true,
            includeInFullDPS: false,
            slot: "Weapon 2",
            source: "Item:9:Guiding Focus",
            label: "Blink",
            gems: [{ nameSpec: "Blink", enabled: true }],
          },
        ],
      },
    });
    assert.equal(protectedTriggerSlots.has("weapon 2"), true);
  });

  it("measures tree reallocation deltaDpsPct against CombinedDPS even when eval_node_paths reports a higher FullDPS", async () => {
    const graph: TreeGraph = {
      nodes: new Map([
        [
          1,
          {
            id: 1,
            name: "Start",
            kind: "start",
            isAscendancy: false,
            isClassStart: true,
            isAscendancyStart: false,
            isJewelSocket: false,
            groupId: 1,
            stats: [],
            neighbors: [2, 3],
          },
        ],
        [
          2,
          {
            id: 2,
            name: "Dead Twig",
            kind: "small",
            isAscendancy: false,
            isClassStart: false,
            isAscendancyStart: false,
            isJewelSocket: false,
            groupId: 2,
            stats: ["+5 to Light Radius"],
            neighbors: [1],
          },
        ],
        [
          3,
          {
            id: 3,
            name: "Storm Notable",
            kind: "notable",
            isAscendancy: false,
            isClassStart: false,
            isAscendancyStart: false,
            isJewelSocket: false,
            groupId: 3,
            stats: ["20% increased Lightning Damage"],
            neighbors: [1],
          },
        ],
      ]),
      classStartIds: new Set([1]),
      ascendancyStartIds: new Set(),
      goldRespecPrices: [100],
    };

    let sawUseFullDpsParam: unknown;
    const baseBridge = createStatefulMockBridge({ allocatedNodes: [1, 2] });
    const transport = {
      ...baseBridge.transport,
      async request(req: Parameters<typeof baseBridge.transport.request>[0]) {
        const reqParams = isRecord(req.params) ? req.params : {};
        if (req.method === "get_node_power") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: { nodes: [{ id: 3, dps: 5000, ehp: 0 }] },
          });
        }
        if (req.method === "eval_node_paths") {
          sawUseFullDpsParam = reqParams.useFullDPS;
          const rawCands = Array.isArray(reqParams.candidates) ? reqParams.candidates : [];
          const results = rawCands.filter(isRecord).map((c) => ({
            key: String(c.key ?? ""),
            mode: "add",
            nodeCount: 1,
            outputStats: {
              CombinedDPS: 105_000,
              FullDPS: 525_000,
              TotalEHP: 40_000,
            },
          }));
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: {
              useFullDPS: true,
              baseStats: { CombinedDPS: 100_000, FullDPS: 500_000, TotalEHP: 40_000 },
              results,
              evaluatedCount: results.length,
              elapsedMs: 1,
            },
          });
        }
        return baseBridge.transport.request(req);
      },
    };
    const mockWorker = createTransportWorkerAdapter(transport);

    const p1Stub = {
      treeGraph: graph,
      allocatedSet: new Set([1, 2]),
      baseline: {
        dps: 100_000,
        ehp: 40_000,
        level: 90,
        ascendClassName: "Deadeye",
      },
    };
    const warnings: string[] = [];
    const results = await mineTreeReallocateCandidatesLive(
      mockWorker,
      p1Stub,
      [
        {
          key: "leaf:2",
          anchorNodeId: 2,
          nodeIds: [2],
          pointsFreed: 1,
          kind: "leaf",
          label: "Dead Twig",
          notableNames: [],
          includesEmptySocketIds: [],
          includesOccupiedSocketIds: [],
          goldRespecCost: 100,
          dpsKey: "CombinedDPS",
          dpsDelta: 0,
          dpsPct: 0,
          dpsPctPerPt: 0,
          ehpDelta: 0,
          ehpPct: 0,
          ehpPctPerPt: 0,
          spiritUnreservedDelta: 0,
          priorityTier: "dead_twig",
          guardrails: {
            safe: true,
            violations: [],
            protectionReasons: [],
          },
        },
      ],
      { maxSeconds: 60, elapsedSecondsFn: () => 1 },
      warnings,
    );
    assert.equal(sawUseFullDpsParam, false);
    assert.equal(results.length, 1);
    assert.equal(results[0]?.deltaDpsPct, 5);
  });
});

describe("extreme live PoB2 v0.28.1 closed-loop, unique probe, tree reallocate & remediation", () => {
  const engineDir = resolveLiveEngineDir();

  it("runs offline with zero HTTP calls, skips protected slots, attaches 0-API securable tradeLink, exports code+build, preserves I1, and applies+reverts cleanly", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-p2-live-"));
    const outDir = path.join(runtimeDir, "artifacts");
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      slotName: "extreme-p2-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      const baseXml = buildProtectedAndProbeableRangerXml();
      const baseCode = xmlToShareCode(baseXml);
      await client.call("import_code", { code: baseCode, mode: "replace" }, 30_000);

      const commits: Array<{ readonly before: string | null; readonly after: string | null }> = [];
      const worker = createTransportWorkerAdapter(client, {
        engineDir,
        caps: client.getCaps(),
        slotHistory: {
          slotName: "main",
          recordCommit(beforeCode, afterCode) {
            commits.push({ before: beforeCode, after: afterCode });
          },
          getDepths() {
            return { undoDepth: commits.length, redoDepth: 0 };
          },
          getRevision() {
            return 1 + commits.length;
          },
        },
      });

      const preExport = await client.call("save_xml", {}, 20_000);
      const preSha = sha256Hex(canonicalizePob2XmlForHash(String(preExport.xml ?? "")));

      const readOnlyOut = await withOutboundNetworkForbidden(() =>
        runExtremePipeline(worker, {
          targetSlot: "main",
          profile: "balanced",
          autonomous: true,
          offline: true,
          maxRounds: 2,
          maxSeconds: 90,
          outDir,
          exportFormats: ["code", "build"],
          realm: "intl",
          engineDir,
        }),
      );

      ExtremeOutputSchema.parse(readOnlyOut);
      assert.equal(readOnlyOut.priceSnapshot.enabled, false);
      assert.equal(readOnlyOut.hygiene.sourceUnmodified, true);
      assert.equal(readOnlyOut.applied, undefined);

      const postExport = await client.call("save_xml", {}, 20_000);
      const postSha = sha256Hex(canonicalizePob2XmlForHash(String(postExport.xml ?? "")));
      assert.equal(
        postSha,
        preSha,
        "Invariant I1: source slot SHA-256 must stay unchanged without --apply",
      );

      // Protected slots ({enchant}, Twice Corrupted, isSocketBound) must be skipped transparently.
      const skippedSlots = new Set((readOnlyOut.protectedSlotsSkipped ?? []).map((s) => s.slot));
      assert.ok(skippedSlots.has("Helmet"), "expected {enchant} Helmet in protectedSlotsSkipped");
      assert.ok(
        skippedSlots.has("Gloves"),
        "expected Twice Corrupted Gloves in protectedSlotsSkipped",
      );
      assert.ok(skippedSlots.has("Boots"), "expected isSocketBound Boots in protectedSlotsSkipped");

      // Check offline exports (code + .build JSON): compact metadata by default, full files on disk.
      assert.ok(readOnlyOut.tierExports !== undefined && readOnlyOut.tierExports.length > 0);
      const balancedExp = readOnlyOut.tierExports[0];
      assert.ok(balancedExp !== undefined);
      assert.equal(balancedExp.code, undefined);
      assert.equal(balancedExp.buildJson, undefined);
      assert.equal(balancedExp.truncated, true);
      assert.ok(typeof balancedExp.hint === "string" && balancedExp.hint.includes("--full"));
      assert.ok(typeof balancedExp.codeBytes === "number" && balancedExp.codeBytes > 20);
      assert.ok(typeof balancedExp.buildBytes === "number" && balancedExp.buildBytes > 20);
      assert.ok(typeof balancedExp.sha256 === "string" && balancedExp.sha256.length === 64);
      assert.ok(typeof balancedExp.codePath === "string" && fs.existsSync(balancedExp.codePath));
      const diskCode = fs.readFileSync(balancedExp.codePath, "utf8").trim();
      assert.ok(shareCodeToXml(diskCode).includes("<PathOfBuilding2"));
      assert.ok(typeof balancedExp.buildPath === "string" && fs.existsSync(balancedExp.buildPath));
      const parsedBuildJson: unknown = JSON.parse(fs.readFileSync(balancedExp.buildPath, "utf8"));
      assert.ok(isRecord(parsedBuildJson));

      // Any surviving unique swap candidate MUST carry a 0-API securable-locked tradeLink.
      let sawSurvivingUnique = false;
      for (const tier of readOnlyOut.tiers) {
        for (const cand of tier.selectedCandidates) {
          if (cand.kind === "item" && cand.id.startsWith("unique:")) {
            sawSurvivingUnique = true;
            assert.ok(
              cand.tradeLink !== undefined,
              `missing tradeLink on surviving unique '${cand.label}'`,
            );
            assert.equal(cand.tradeLink.securableLocked, true);
            assert.equal(cand.tradeLink.offline, true);
            const decoded = decodeTrade2Shortlink(cand.tradeLink.url);
            assert.equal(decoded.query.status?.option, "securable");
          }
        }
      }
      assert.ok(
        sawSurvivingUnique ||
          readOnlyOut.vetoLedger.some((v) => v.candidateId.startsWith("unique:")),
        "expected offline unique probe to evaluate and either survive with 0-API tradeLink or veto unique candidates",
      );

      // Explicit --apply commits chosen surviving tier and records undo history.
      const appliedOut = await withOutboundNetworkForbidden(() =>
        runExtremePipeline(worker, {
          targetSlot: "main",
          profile: "balanced",
          autonomous: true,
          offline: true,
          apply: true,
          maxRounds: 1,
          maxSeconds: 90,
          engineDir,
        }),
      );
      ExtremeOutputSchema.parse(appliedOut);
      assert.ok(appliedOut.applied !== undefined);
      assert.ok(
        appliedOut.applied !== null,
        "expected --apply to commit a surviving balanced tier",
      );
      assert.equal(appliedOut.applied.slot, "main");
      assert.equal(commits.length, 1);
      assert.ok(commits[0]?.before !== null);
      assert.notEqual(appliedOut.applied.sha256, preSha);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("runs P3 tree prune->reallocate and P5 deterministic gap closure / spirit remediation cleanly on live PoB2 v0.28.1", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-tree-rem-"));
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      slotName: "extreme-tree-rem-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      const xml = buildPrunableTreeAndRemediationXml();
      await client.call("import_code", { code: xmlToShareCode(xml), mode: "replace" }, 30_000);
      const worker = createTransportWorkerAdapter(client, {
        engineDir,
        caps: client.getCaps(),
      });

      const out = await withOutboundNetworkForbidden(() =>
        runExtremePipeline(worker, {
          targetSlot: "main",
          profile: "budget",
          autonomous: true,
          offline: true,
          overcap: 15,
          chaosFloor: 75,
          maxRounds: 3,
          maxSeconds: 90,
          engineDir,
        }),
      );

      ExtremeOutputSchema.parse(out);
      assert.equal(out.hygiene.sourceUnmodified, true);
      assert.equal(out.priceSnapshot.enabled, false);
      assert.ok(out.tiers.length === 1);
      const tier = out.tiers[0];
      assert.ok(tier !== undefined);
      // Either hard floors met via P5 fix-gaps remediation or Spirit repack note emitted on surplus Spirit.
      assert.ok(
        tier.hardFloorsMet ||
          tier.cliffRemediationNotes.length > 0 ||
          tier.selectedCandidates.length > 0,
        "expected remediation, spirit repack, or surviving candidates on prunable/remediable build",
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
