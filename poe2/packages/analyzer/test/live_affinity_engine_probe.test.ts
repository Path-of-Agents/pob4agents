// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createBridgeClientWorkerAdapter,
  probeAndTriageRedText,
  type RedTextGateSlotState,
  refreshSlotRedTextGate,
  runDeepAudit,
} from "@pob4agents/analyzer";
import { isRecord, isUnknownArray, xmlToShareCode } from "@pob4agents/core";
import {
  BridgeClient,
  isValidEngineDir,
  locatePoe2Assets,
  resolveGameDir,
} from "@pob4agents/lua-bridge";

function hasAffinitiesLua(engineDir: string): boolean {
  return fs.existsSync(path.join(resolveGameDir(engineDir), "Data", "Affinities.lua"));
}

function resolveV027EngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed) && hasAffinitiesLua(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const WITCH_SOCKET_32671_NODES =
  "32671,34300,31888,29408,11604,56045,61196,8975,53960,17248,55342,10364,44683";

function buildPaleSovereignBuildXml(taggedItems: boolean): string {
  const tagPrefix = taggedItems ? "{tags:lightning,resistance}" : "";
  const gearSpecs: readonly {
    readonly id: number;
    readonly slot: string;
    readonly name: string;
    readonly base: string;
  }[] = [
    { id: 2, slot: "Weapon 1", name: "Storm Wand", base: "Withered Wand" },
    { id: 3, slot: "Helmet", name: "Storm Crown", base: "Twig Circlet" },
    { id: 4, slot: "Body Armour", name: "Storm Robe", base: "Tattered Robe" },
    { id: 5, slot: "Gloves", name: "Storm Wraps", base: "Torn Gloves" },
    { id: 6, slot: "Boots", name: "Storm Slippers", base: "Straw Sandals" },
    { id: 7, slot: "Amulet", name: "Storm Amulet", base: "Lapis Amulet" },
    { id: 8, slot: "Ring 1", name: "Storm Ring", base: "Sapphire Ring" },
  ];

  const itemsXml = gearSpecs
    .map(
      (g) => `
    <Item id="${g.id}">
Rarity: RARE
${g.name}
${g.base}
Implicits: 0
${tagPrefix}+30% to Lightning Resistance
    </Item>`,
    )
    .join("");

  const slotsXml = gearSpecs
    .map((g) => `      <Slot name="${g.slot}" itemId="${g.id}"/>`)
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" mainSocketGroup="1" className="Witch" ascendClassName="None" characterLevelAutoMode="false"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" classInternalId="1" ascendClassId="0" nodes="${WITCH_SOCKET_32671_NODES}" masteryEffects="">
      <Sockets>
        <Socket nodeId="32671" itemId="1"/>
      </Sockets>
      <Overrides/>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1" defaultGemLevel="normalMaximum" defaultGemQuality="0">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" label="">
        <Gem count="1" skillId="SparkPlayer" gemId="Metadata/Items/Gems/SkillGemSpark" variantId="Spark" nameSpec="Spark" level="20" quality="0" enabled="true" enableGlobal1="true" enableGlobal2="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="Pinnacle"/>
      <Input name="conditionEnemyElectrocuted" boolean="true"/>
    </ConfigSet>
  </Config>
  <Items activeItemSet="1" useSecondWeaponSet="false" weaponSet="1" showStatDifferences="true">
    <Item id="1">
Rarity: UNIQUE
Pale Sovereign's Demand
Sapphire
Implicits: 0
Grants Greater Fulmination Affinity
Grants Lesser Fulmination Affinity
    </Item>${itemsXml}
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1" title="Default">
${slotsXml}
    </ItemSet>
  </Items>
  <Notes></Notes>
</PathOfBuilding2>`;
}

const LIVE_V027_ENGINE_DIR = resolveV027EngineDir();

describe("live PoB2 v0.27.0+ engine: affinity_engine_probe end-to-end settlement and gate", () => {
  it("retires natively settled tiers on tagged items and restores core alerts when tags are absent", {
    skip:
      LIVE_V027_ENGINE_DIR.length === 0
        ? "POB2_ENGINE_DIR not configured or engine lacks Data/Affinities.lua (requires PoB2 v0.27.0+)"
        : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-affinity-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir: LIVE_V027_ENGINE_DIR,
      runtimeDir,
      luaDir: assets.luaDir,
      slotName: "live_affinity_engine_probe",
      startupTimeoutMs: 45_000,
    });
    const started = await client.start();
    assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
    try {
      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_V027_ENGINE_DIR });

      // 1. Tagged build: real Lua probe sees AffinityItemlightning = 7, retires tiers 1-5 & 7, keeps ONLY tier 6 [CORE].
      await client.call("import_code", {
        code: xmlToShareCode(buildPaleSovereignBuildXml(true)),
        mode: "replace",
      });
      const taggedProbe = await probeAndTriageRedText(worker, {
        engineDir: LIVE_V027_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
        lang: "zh-CN",
      });
      assert.equal(taggedProbe.probeOk, true);
      const rawTaggedStatuses =
        taggedProbe.rawProbe !== undefined &&
        isUnknownArray(taggedProbe.rawProbe.affinityEngineStatus)
          ? taggedProbe.rawProbe.affinityEngineStatus.filter((r): r is Record<string, unknown> =>
              isRecord(r),
            )
          : [];
      const greaterStatus = rawTaggedStatuses.find(
        (r) => r.affinityKey === "greater fulmination affinity",
      );
      const lesserStatus = rawTaggedStatuses.find(
        (r) => r.affinityKey === "lesser fulmination affinity",
      );
      assert.ok(greaterStatus !== undefined, "expected greater fulmination affinity status");
      assert.ok(lesserStatus !== undefined, "expected lesser fulmination affinity status");
      assert.equal(greaterStatus.engineHasAffinities, true);
      assert.equal(greaterStatus.engineTag, "lightning");
      assert.equal(greaterStatus.engineTagCount, 7);
      assert.equal(lesserStatus.engineTagCount, 7);

      const taggedRec: RedTextGateSlotState = { rev: 1 };
      const taggedGate = await refreshSlotRedTextGate(taggedRec, worker, {
        engineDir: LIVE_V027_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
        lang: "zh-CN",
      });
      assert.equal(taggedGate.required, true);
      assert.equal(taggedProbe.audit.coreSuspects.length, 1);
      const taggedCoreLine = taggedProbe.audit.coreSuspects[0]?.line ?? "";
      assert.ok(taggedCoreLine.includes("[6/7]"), `expected tier 6 core alert: ${taggedCoreLine}`);
      assert.equal(taggedCoreLine.includes("[5/7]"), false, "tier 5 must self-retire");
      assert.equal(taggedCoreLine.includes("[7/7]"), false, "tier 7 must self-retire");
      assert.equal(
        taggedProbe.audit.impactful.some((e) => e.line.toLowerCase().includes("fulmination")),
        false,
        "fully settled lesser affinity must not leak into impactful",
      );

      const taggedAudit = await runDeepAudit(worker, {
        engineDir: LIVE_V027_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
        lang: "zh-CN",
      });
      const greaterAudit = taggedAudit.affinityAudit?.affinities.find(
        (a) => a.nameEn === "Greater Fulmination Affinity",
      );
      const lesserAudit = taggedAudit.affinityAudit?.affinities.find(
        (a) => a.nameEn === "Lesser Fulmination Affinity",
      );
      assert.deepEqual(greaterAudit?.engineSettlement?.settledThresholds, [1, 2, 3, 4, 5, 7]);
      assert.deepEqual(greaterAudit?.engineSettlement?.unsettledThresholds, [6]);
      assert.deepEqual(lesserAudit?.engineSettlement?.settledThresholds, [1, 2, 3]);
      assert.deepEqual(lesserAudit?.engineSettlement?.unsettledThresholds, []);

      // 2. Untagged build (e.g. WeGame text without {tags:...}): engineTagCount drops to 0, core tiers 4/5/6/7 all restore.
      await client.call("import_code", {
        code: xmlToShareCode(buildPaleSovereignBuildXml(false)),
        mode: "replace",
      });
      const untaggedProbe = await probeAndTriageRedText(worker, {
        engineDir: LIVE_V027_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
        lang: "zh-CN",
      });
      assert.equal(untaggedProbe.probeOk, true);
      const rawUntaggedStatuses =
        untaggedProbe.rawProbe !== undefined &&
        isUnknownArray(untaggedProbe.rawProbe.affinityEngineStatus)
          ? untaggedProbe.rawProbe.affinityEngineStatus.filter((r): r is Record<string, unknown> =>
              isRecord(r),
            )
          : [];
      const untaggedGreater = rawUntaggedStatuses.find(
        (r) => r.affinityKey === "greater fulmination affinity",
      );
      assert.equal(untaggedGreater?.engineHasAffinities, true);
      assert.equal(untaggedGreater?.engineTagCount, 0);

      const untaggedRec: RedTextGateSlotState = { rev: 2 };
      const untaggedGate = await refreshSlotRedTextGate(untaggedRec, worker, {
        engineDir: LIVE_V027_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
        lang: "zh-CN",
      });
      assert.equal(untaggedGate.required, true);
      const untaggedCore = untaggedProbe.audit.coreSuspects[0];
      assert.ok(untaggedCore !== undefined);
      assert.ok(untaggedCore.line.includes("[5/7]"));
      assert.ok(untaggedCore.line.includes("[6/7]"));
      assert.ok(untaggedCore.line.includes("[7/7]"));
      assert.ok(untaggedCore.impactSummary.includes("{tags:...}"));
      assert.ok(untaggedCore.impactSummary.includes("闪电/元素穿透归零"));
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
