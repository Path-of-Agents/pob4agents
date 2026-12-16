// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { DiagnoseFinding } from "@pob4agents/schema";
import { appendCoreProbeFindings } from "../src/audit/deep_audit_findings.js";
import {
  createBridgeClientWorkerAdapter,
  probeAndTriageRedText,
  triageRedTextProbe,
} from "../src/index.js";

function resolveLiveEngineDir(): string {
  const candidates = [
    (process.env.POB2_ENGINE_DIR ?? "").trim(),
    path.join(process.env.LOCALAPPDATA ?? "", "pob4agents2", "engine"),
  ].filter((d) => d.length > 0);
  for (const dir of candidates) {
    if (isValidEngineDir(dir)) {
      return dir;
    }
  }
  return "";
}

function makeMasterAtArmsXml(options: {
  readonly nodes: readonly number[];
  readonly ws1Nodes?: readonly number[];
  readonly variantOverrides?: ReadonlyArray<{ readonly nodeId: number; readonly effectId: number }>;
  readonly skillsXml?: string;
  readonly itemsXml?: string;
  readonly itemSetSlotsXml?: string;
}): string {
  const ws1Xml =
    options.ws1Nodes !== undefined && options.ws1Nodes.length > 0
      ? `\n        <WeaponSet1 nodes="${options.ws1Nodes.join(",")}"/>`
      : "";
  const overridesXml =
    options.variantOverrides !== undefined && options.variantOverrides.length > 0
      ? `\n        <Overrides>${options.variantOverrides
          .map((ov) => `<VariantOverride nodeId="${ov.nodeId}" effectId="${ov.effectId}"/>`)
          .join("")}</Overrides>`
      : "";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    '  <Build level="92" targetVersion="0_1" mainSocketGroup="1" className="Duelist" ascendClassName="Master at Arms" characterLevelAutoMode="false"/>',
    '  <Tree activeSpec="1">',
    `    <Spec treeVersion="1_0" classId="3" ascendClassId="1" nodes="${options.nodes.join(",")}" masteryEffects="">${ws1Xml}${overridesXml}`,
    "    </Spec>",
    "  </Tree>",
    '  <Skills activeSkillSet="1" defaultGemLevel="normalMaximum" defaultGemQuality="0">',
    `    <SkillSet id="1">${options.skillsXml ?? ""}</SkillSet>`,
    "  </Skills>",
    '  <Items activeItemSet="1" useSecondWeaponSet="false">',
    options.itemsXml ?? "",
    `    <ItemSet id="1" useSecondWeaponSet="false">${options.itemSetSlotsXml ?? ""}</ItemSet>`,
    "  </Items>",
    '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
    "</PathOfBuilding2>",
  ].join("\n");
}

function collectEsFindings(esChaosCi: Readonly<Record<string, unknown>>): DiagnoseFinding[] {
  const findings: DiagnoseFinding[] = [];
  appendCoreProbeFindings({ esChaosCi }, {}, findings);
  return findings;
}

describe("@pob4agents/analyzer — negligible ES chaos warning filter", () => {
  it("suppresses chaos_2x_es_and_poison_bypass for negligible residual ES (<100 or <5% of Life)", () => {
    const lowResidual = collectEsFindings({
      life: 2800,
      energyShield: 47,
      isCI: false,
      chaosDoubleEsDamage: true,
    });
    assert.equal(
      lowResidual.some((f) => f.category === "chaos_2x_es_and_poison_bypass"),
      false,
    );

    const under100 = collectEsFindings({
      life: 500,
      energyShield: 99,
      isCI: false,
      chaosDoubleEsDamage: true,
    });
    assert.equal(
      under100.some((f) => f.category === "chaos_2x_es_and_poison_bypass"),
      false,
    );

    const under5Pct = collectEsFindings({
      life: 3000,
      energyShield: 120,
      isCI: false,
      chaosDoubleEsDamage: true,
    });
    assert.equal(
      under5Pct.some((f) => f.category === "chaos_2x_es_and_poison_bypass"),
      false,
    );
  });

  it("keeps chaos_2x_es_and_poison_bypass when ES >= 100 and >= 5% of Life, and preserves CI lock warning", () => {
    const exactBoundary = collectEsFindings({
      life: 2800,
      energyShield: 140,
      isCI: false,
      chaosDoubleEsDamage: true,
    });
    assert.equal(
      exactBoundary.some((f) => f.category === "chaos_2x_es_and_poison_bypass"),
      true,
    );

    const hybrid = collectEsFindings({
      life: 2800,
      energyShield: 500,
      isCI: false,
      chaosDoubleEsDamage: true,
    });
    assert.equal(
      hybrid.some((f) => f.category === "chaos_2x_es_and_poison_bypass"),
      true,
    );

    const zeroLifeNonCi = collectEsFindings({
      life: 0,
      energyShield: 150,
      isCI: false,
      chaosDoubleEsDamage: true,
    });
    assert.equal(
      zeroLifeNonCi.some((f) => f.category === "chaos_2x_es_and_poison_bypass"),
      true,
    );

    const ciRisk = collectEsFindings({
      life: 1,
      energyShield: 6000,
      isCI: true,
      ciStunFreezeLockRisk: true,
      chaosDoubleEsDamage: false,
    });
    assert.equal(
      ciRisk.some((f) => f.category === "ci_1life_stun_freeze_lock"),
      true,
    );
  });
});

describe("@pob4agents/analyzer — ascendancy choice-box parent placeholder triage", () => {
  it("filters resolved multi-choice parent placeholders out of coreSuspects and frees all 3 core slots for genuine mechanics", () => {
    const audit = triageRedTextProbe({
      activeWeaponSet: 1,
      ascendClassName: "Master at Arms",
      passives: [
        {
          nodeId: 30726,
          dn: "Formative Years",
          nodeType: "Notable",
          ascendancyName: "Master at Arms",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Select a clever trick learned in your youth",
          isMultipleChoiceParent: true,
          hasSelectedOption: true,
        },
        {
          nodeId: 50042,
          dn: "Manifold Master",
          nodeType: "Notable",
          ascendancyName: "Master at Arms",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Gain an additional Weapon Set Select 1 free Weapon Mastery for each Weapon Set",
          isMultipleChoiceParent: true,
          hasSelectedOption: true,
        },
        {
          nodeId: 60001,
          dn: "Primal Hunger",
          nodeType: "Keystone",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Double your Maximum Rage; Rage grants no Inherent Effects",
        },
        {
          nodeId: 60002,
          dn: "Crushing Impacts",
          nodeType: "Notable",
          ascendancyName: "Titan",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Slam Skills you use yourself have 50% chance to cause an Aftershock",
        },
      ],
      items: [
        {
          slot: "Weapon 1",
          itemId: 1,
          itemName: "Rakiata's Flow",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          inWeaponSetActive: true,
          line: "Hits invert Enemy Elemental Resistances instead",
          parseFailure: "extra",
        },
      ],
    });

    assert.equal(audit.coreSuspects.length, 3);
    const coreNames = audit.coreSuspects.map((e) => e.sourceName);
    assert.equal(
      coreNames.some((n) => n.includes("Formative Years") || n.includes("Manifold Master")),
      false,
      `Expected placeholders excluded from coreSuspects, got: ${coreNames.join(", ")}`,
    );
    assert.ok(coreNames.some((n) => n.includes("Primal Hunger")));
    assert.ok(coreNames.some((n) => n.includes("Crushing Impacts")));
    assert.ok(coreNames.some((n) => n.includes("Rakiata's Flow")));
    assert.equal(
      audit.impactful.some((e) => e.demotedFromCore === true),
      false,
      "Genuine core mechanics must not overflow when placeholders are filtered",
    );
  });

  it("does not trigger red-text gate when only resolved choice-box parent placeholders are present", () => {
    const audit = triageRedTextProbe({
      activeWeaponSet: 1,
      ascendClassName: "Master at Arms",
      passives: [
        {
          nodeId: 30726,
          dn: "Formative Years",
          nodeType: "Notable",
          ascendancyName: "Master at Arms",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Select a clever trick learned in your youth",
          isMultipleChoiceParent: true,
          hasSelectedOption: true,
        },
        {
          nodeId: 50042,
          dn: "Manifold Master",
          nodeType: "Notable",
          ascendancyName: "Master at Arms",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Gain an additional Weapon Set Select 1 free Weapon Mastery for each Weapon Set",
          isMultipleChoiceParent: true,
          hasSelectedOption: true,
        },
      ],
    });

    assert.equal(audit.coreSuspects.length, 0);
    assert.equal(audit.gate.required, false);
    assert.equal(audit.gate.gateKey, null);
  });

  it("retains isolated choice parents without selected options, unparsed selected child options, and non-selector hubs", () => {
    const audit = triageRedTextProbe({
      activeWeaponSet: 1,
      ascendClassName: "Master at Arms",
      passives: [
        {
          nodeId: 50042,
          dn: "Manifold Master",
          nodeType: "Notable",
          ascendancyName: "Master at Arms",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Gain an additional Weapon Set Select 1 free Weapon Mastery for each Weapon Set",
          isMultipleChoiceParent: true,
          hasSelectedOption: false,
        },
        {
          nodeId: 8478,
          dn: "Weapon Mastery: Malice",
          nodeType: "Notable",
          ascendancyName: "Master at Arms",
          allocMode: 1,
          activeWeaponSet: 1,
          line: "Hits with Empowered Attacks Impale",
        },
        {
          nodeId: 9988,
          dn: "Smith's Masterwork",
          nodeType: "Notable",
          ascendancyName: "Smith of Kitava",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Can only use a Normal Body Armour",
          isMultipleChoiceParent: true,
          hasSelectedOption: true,
        },
      ],
    });

    const coreNames = audit.coreSuspects.map((e) => e.sourceName);
    assert.equal(audit.coreSuspects.length, 3);
    assert.ok(coreNames.some((n) => n.includes("Manifold Master")));
    assert.ok(coreNames.some((n) => n.includes("Weapon Mastery: Malice")));
    assert.ok(coreNames.some((n) => n.includes("Smith's Masterwork")));
  });

  const liveEngineDir = resolveLiveEngineDir();
  it("demotes Formative Years and Manifold Master on live PoB2 1.0 engine when child options are active while preserving child and keystone red text", {
    skip: liveEngineDir.length === 0,
  }, async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-choice-parent-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir: path.join(tmpDir, "rt"),
      assetsDir: assets.assetsRoot,
      slotName: "choice-parent-live",
      env: { ...process.env, POB2_ASSETS_DIR: assets.assetsRoot },
    });
    const worker = createBridgeClientWorkerAdapter(client, { engineDir: liveEngineDir });

    try {
      // Scenario A: Master at Arms with Formative Years (30726) + active Blades of the Blackguard skill,
      // Manifold Master (50042) + Weapon Mastery: Consideration (18262) child allocated,
      // Traditions of Combat (34566) + Vaal Artefacts (1718) child allocated.
      const xmlWithChildren = makeMasterAtArmsXml({
        nodes: [50986, 62386, 34463, 50042, 18262, 45394, 30726, 27144, 34566, 1718],
        skillsXml:
          '<Skill enabled="true" mainActiveSkill="1" label=""><Gem count="1" skillId="BladesOfTheBlackguardPlayer" nameSpec="Blades of the Blackguard" level="20" quality="0" enabled="true"/></Skill>',
      });
      await client.call("import_code", { code: xmlToShareCode(xmlWithChildren), mode: "replace" });
      const resA = await probeAndTriageRedText(worker, { engineDir: liveEngineDir });
      assert.equal(resA.probeOk, true);
      const coreNamesA = resA.audit.coreSuspects.map((e) => e.sourceName);
      assert.equal(
        coreNamesA.some(
          (n) =>
            n.includes("Formative Years") ||
            n.includes("Manifold Master") ||
            n.includes("Traditions of Combat"),
        ),
        false,
        `Choice-box parents must not occupy coreSuspects when children are active; got: ${coreNamesA.join(", ")}`,
      );
      assert.ok(
        coreNamesA.some((n) => n.includes("Vaal Artefacts")),
        `Expected allocated child Vaal Artefacts in coreSuspects; got: ${coreNamesA.join(", ")}`,
      );
      assert.ok(
        coreNamesA.some((n) => n.includes("Weapon Mastery: Consideration")),
        `Expected allocated child Weapon Mastery: Consideration in coreSuspects; got: ${coreNamesA.join(", ")}`,
      );

      // Scenario B: Formative Years with <VariantOverride> (Blackguard Training -> natively parsed)
      // + Manifold Master with Weapon Mastery: Pinpoint (49122) + unique red-text item.
      const xmlWithVariant = makeMasterAtArmsXml({
        nodes: [50986, 62386, 34463, 50042, 49122, 45394, 30726],
        variantOverrides: [{ nodeId: 30726, effectId: 19496 }],
        itemsXml: [
          '<Item id="1">',
          "Rarity: UNIQUE",
          "Test Relic",
          "Heavy Belt",
          "Implicits: 0",
          "Hits invert Enemy Elemental Resistances instead",
          "</Item>",
        ].join("\n"),
        itemSetSlotsXml: '<Slot name="Belt" itemId="1"/>',
      });
      await client.call("import_code", { code: xmlToShareCode(xmlWithVariant), mode: "replace" });
      const resB = await probeAndTriageRedText(worker, { engineDir: liveEngineDir });
      assert.equal(resB.probeOk, true);
      const coreNamesB = resB.audit.coreSuspects.map((e) => e.sourceName);
      assert.equal(
        coreNamesB.some((n) => n.includes("Formative Years") || n.includes("Manifold Master")),
        false,
        `Parent placeholders must stay out of coreSuspects; got: ${coreNamesB.join(", ")}`,
      );
      assert.ok(
        coreNamesB.some((n) => n.includes("Test Relic")),
        `Expected real unique red-text item in coreSuspects; got: ${coreNamesB.join(", ")}`,
      );
    } finally {
      await client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
