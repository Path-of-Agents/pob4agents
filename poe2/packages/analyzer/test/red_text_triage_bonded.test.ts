// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createTransportWorkerAdapter,
  diagnoseBuild,
  runDeepAudit,
  triageRedTextProbe,
} from "@pob4agents/analyzer";
import { isRecord, isUnknownArray, ownValue, readStringOr, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { DiagnoseOutputSchema, UnsupportedModsAuditSchema } from "@pob4agents/schema";
import { createStatefulMockBridge } from "./mock_bridge.js";

const INACTIVE_NON_SHAMAN_BONDED_MSG =
  "非萨满构筑仅该槽位 Bonded: 附加行未生效（非胸甲 Fox Idol），符文主词条仍正常生效。";

const NON_SHAMAN_BONDED_AND_FOX_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Warrior" ascendClassName="Titan" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1">',
  '    <Spec treeVersion="0_5" classId="6" ascendClassId="1" nodes=""/>',
  "  </Tree>",
  '  <Items activeItemSet="1">',
  '    <Item id="1">',
  "Rarity: UNIQUE",
  "Morior Invictus",
  "Grand Regalia",
  "Sockets: S S",
  "Implicits: 0",
  "{rune}Idols socketed in this item gain the benefits of their Bonded modifiers",
  "{rune}Bonded: +5% to Quality of all Skills",
  "    </Item>",
  '    <Item id="2">',
  "Rarity: UNIQUE",
  "Hateforge",
  "Moulded Mitts",
  "Sockets: S",
  "Implicits: 0",
  "{rune}Bonded: Unmodeled Non-Shaman Glove Bonded Effect",
  "    </Item>",
  '    <ItemSet id="1" useSecondWeaponSet="false">',
  '      <Slot name="Body Armour" itemId="1"/>',
  '      <Slot name="Gloves" itemId="2"/>',
  "    </ItemSet>",
  "  </Items>",
  '  <Config activeConfigSet="1">',
  '    <ConfigSet id="1" title="Default"/>',
  "  </Config>",
  "</PathOfBuilding2>",
].join("\n");

describe("@pob4agents/analyzer — redTextGate key order, prompt hygiene, Fox Idol bonded dedup & non-Shaman Bonded triage", () => {
  it("places redTextGate as the 3rd key after ok/game in both runDeepAudit and diagnoseBuild and strips --red-text-ack from confirmPrompts", async () => {
    const { transport } = createStatefulMockBridge();
    const worker = createTransportWorkerAdapter(transport, { pobVersion: "0.23.1" });

    const audit = await runDeepAudit(worker);
    assert.deepEqual(Object.keys(audit).slice(0, 3), ["ok", "game", "redTextGate"]);
    const auditLines = JSON.stringify(audit, null, 2).split("\n");
    assert.ok(
      auditLines.slice(0, 8).some((ln) => ln.includes('"redTextGate"')),
      `Expected redTextGate in top 8 lines of audit JSON:\n${auditLines.slice(0, 10).join("\n")}`,
    );

    const diag = await diagnoseBuild(worker);
    DiagnoseOutputSchema.parse(diag);
    assert.deepEqual(Object.keys(diag).slice(0, 3), ["ok", "game", "redTextGate"]);
    const diagLines = JSON.stringify(diag, null, 2).split("\n");
    assert.ok(
      diagLines.slice(0, 8).some((ln) => ln.includes('"redTextGate"')),
      `Expected redTextGate in top 8 lines of diagnose JSON:\n${diagLines.slice(0, 10).join("\n")}`,
    );

    assert.equal(audit.unsupportedMods.gate.required, true);
    assert.ok(audit.unsupportedMods.confirmPrompts.length === 2);
    for (const prompt of audit.unsupportedMods.confirmPrompts) {
      assert.ok(
        !prompt.includes("--red-text-ack"),
        `confirmPrompts must never embed --red-text-ack: ${prompt}`,
      );
    }
  });

  it("deduplicates Fox Idol chest bondedLines against items (stripping leading tags and folding whitespace)", () => {
    const triaged = triageRedTextProbe({
      activeWeaponSet: 1,
      canUseBonded: false,
      items: [
        {
          slot: "Body Armour",
          itemId: 1,
          itemName: "Morior Invictus",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "Idols socketed in this item gain the benefits of their Bonded modifiers",
          extraFragment: "Idols socketed in this item gain the benefits of their Bonded modifiers",
          parseFailure: "extra",
        },
        {
          slot: "Body Armour",
          itemId: 1,
          itemName: "Morior Invictus",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "{rune}Bonded:   +5% to Quality of all Skills",
          extraFragment: "Bonded: +5% to Quality of all Skills",
          parseFailure: "extra",
        },
      ],
      foxIdolUnsimulated: [
        {
          slot: "Body Armour",
          itemId: 1,
          itemName: "Morior Invictus",
          rarity: "UNIQUE",
          idolRunes: ["Fox Idol", "Rabbit Idol"],
          bondedLines: ["Bonded: +5% to Quality of all Skills"],
          enablerDetected: true,
        },
      ],
    });

    UnsupportedModsAuditSchema.parse(triaged);
    assert.equal(triaged.coreSuspects.length, 1);
    assert.equal(triaged.coreSuspects[0]?.kind, "unsimulated_mechanic");
    assert.ok(triaged.coreSuspects[0]?.line.startsWith("Fox Idol:"));
    assert.equal(triaged.impactful.length, 0);
    assert.equal(triaged.filteredByRule.duplicate, 2);
  });

  it("silences non-Shaman (canUseBonded: false) Bonded: without Fox Idol, keeps Fox Idol + other-slot audit when Fox Idol is worn, and keeps Shaman Bonded: as core_suspect", () => {
    const gloveItem = {
      slot: "Gloves",
      itemId: 2,
      itemName: "Hateforge",
      rarity: "UNIQUE",
      isJewel: false,
      isFlaskOrCharm: false,
      weaponSet: null,
      inWeaponSetActive: true,
      line: "{rune}Bonded: 20% reduced Slowing Potency of Debuffs on You",
      extraFragment: "20% reduced Slowing Potency of Debuffs on You",
      parseFailure: "extra",
    };

    const nonShamanNoFox = triageRedTextProbe({
      activeWeaponSet: 1,
      canUseBonded: false,
      items: [gloveItem],
    });
    UnsupportedModsAuditSchema.parse(nonShamanNoFox);
    assert.equal(nonShamanNoFox.coreSuspects.length, 0);
    assert.equal(nonShamanNoFox.gate.required, false);
    assert.equal(nonShamanNoFox.impactful.length, 0);
    assert.equal(nonShamanNoFox.lowRelevanceCount, 0);
    assert.equal(nonShamanNoFox.filteredByRule.qol, 1);

    // Non-Idol Bonded: rune inside a Fox Idol UNIQUE chest is NOT activated by Fox Idol either.
    const nonIdolOnFoxChest = triageRedTextProbe({
      activeWeaponSet: 1,
      canUseBonded: false,
      items: [
        {
          slot: "Body Armour",
          itemId: 1,
          itemName: "Morior Invictus",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "{rune}Bonded: +5% to Quality of all Skills",
          extraFragment: "Bonded: +5% to Quality of all Skills",
          parseFailure: "extra",
        },
        {
          slot: "Body Armour",
          itemId: 1,
          itemName: "Morior Invictus",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "{rune}Bonded: Non-Idol Rune Effect on Chest",
          extraFragment: "Non-Idol Rune Effect on Chest",
          parseFailure: "extra",
        },
      ],
      foxIdolUnsimulated: [
        {
          slot: "Body Armour",
          itemId: 1,
          itemName: "Morior Invictus",
          rarity: "UNIQUE",
          idolRunes: ["Fox Idol"],
          bondedLines: ["Bonded: +5% to Quality of all Skills"],
          enablerDetected: true,
        },
      ],
    });
    UnsupportedModsAuditSchema.parse(nonIdolOnFoxChest);
    assert.equal(nonIdolOnFoxChest.coreSuspects.length, 1);
    assert.equal(nonIdolOnFoxChest.coreSuspects[0]?.kind, "unsimulated_mechanic");
    assert.equal(nonIdolOnFoxChest.impactful.length, 1);
    assert.equal(nonIdolOnFoxChest.impactful[0]?.directionHint, "uncertain");
    assert.equal(nonIdolOnFoxChest.impactful[0]?.impactSummary, INACTIVE_NON_SHAMAN_BONDED_MSG);

    // When canUseBonded is true (Shaman), active unique Bonded: remains core_suspect.
    const shaman = triageRedTextProbe({
      activeWeaponSet: 1,
      canUseBonded: true,
      items: [gloveItem],
    });
    UnsupportedModsAuditSchema.parse(shaman);
    assert.equal(shaman.coreSuspects.length, 1);
    assert.equal(shaman.gate.required, true);
    assert.equal(shaman.coreSuspects[0]?.sourceName, "Hateforge");
  });

  const envEngineDir = process.env.POB2_ENGINE_DIR?.trim() ?? "";
  const hasRealEngine = envEngineDir.length > 0 && isValidEngineDir(envEngineDir);

  it("emits canUseBonded: false from real PoB2 engine, deduplicates Fox Idol chest Bonded lines, and prevents non-Shaman glove Bonded from becoming core_suspect", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-bonded-live-"));
    const client = new BridgeClient({
      engineDir: envEngineDir,
      runtimeDir,
      slotName: "bonded-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      await client.call(
        "import_code",
        { code: xmlToShareCode(NON_SHAMAN_BONDED_AND_FOX_XML), mode: "replace" },
        30_000,
      );
      const probe = await client.call("red_text_probe", {}, 30_000);
      assert.equal(ownValue(probe, "canUseBonded"), false);

      const foxRaw = ownValue(probe, "foxIdolUnsimulated");
      assert.ok(isUnknownArray(foxRaw) && foxRaw.length === 1);

      const triaged = triageRedTextProbe(probe);
      UnsupportedModsAuditSchema.parse(triaged);

      // Only Body Armour Fox Idol enters coreSuspects; zero duplicate chest Bonded entries.
      const bodyCore = triaged.coreSuspects.filter((e) => e.slot === "Body Armour");
      assert.equal(bodyCore.length, 1);
      assert.equal(bodyCore[0]?.kind, "unsimulated_mechanic");
      assert.ok(
        !triaged.impactful.some(
          (e) =>
            e.slot === "Body Armour" &&
            e.line.toLowerCase().includes("+5% to quality of all skills"),
        ),
      );
      const rawItems = ownValue(probe, "items");
      const hasBodyRedText =
        isUnknownArray(rawItems) &&
        rawItems.some(
          (r) =>
            isRecord(r) &&
            readStringOr(r, "slot") === "Body Armour" &&
            (readStringOr(r, "line").toLowerCase().includes("idols socketed in this item") ||
              readStringOr(r, "line").toLowerCase().includes("bonded:")),
        );
      if (hasBodyRedText) {
        assert.ok(triaged.filteredByRule.duplicate >= 1);
      }

      // Gloves Bonded line must NOT be promoted to coreSuspects; on pre-1.0 engines where raw
      // `{rune}Bonded:` enters probe.items it lands in impactful with non-Shaman summary, while
      // native 1.0 Item.lua strips raw `{rune}Bonded:` display lines cleanly.
      assert.ok(!triaged.coreSuspects.some((e) => e.slot === "Gloves"));
      const hasRawGloveBonded =
        isUnknownArray(rawItems) &&
        rawItems.some(
          (r) =>
            isRecord(r) &&
            readStringOr(r, "slot") === "Gloves" &&
            readStringOr(r, "line").includes("Unmodeled Non-Shaman Glove Bonded Effect"),
        );
      if (hasRawGloveBonded) {
        const gloveEntry = triaged.impactful.find((e) => e.slot === "Gloves");
        assert.ok(gloveEntry !== undefined, "expected Gloves Bonded entry in impactful");
        assert.equal(gloveEntry.directionHint, "uncertain");
        assert.equal(gloveEntry.impactSummary, INACTIVE_NON_SHAMAN_BONDED_MSG);
      }
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("keeps mixed ascendancy QoL lines with DPS or EHP stats in coreSuspects", () => {
    const triaged = triageRedTextProbe({
      activeWeaponSet: 1,
      canUseBonded: false,
      passives: [
        {
          nodeId: 101,
          dn: "Mixed Remnant Power",
          ascendancyName: "Gemling Legionnaire",
          nodeType: "Notable",
          line: "Remnants can be collected from 50% further away and grant 20% increased Damage",
        },
        {
          nodeId: 102,
          dn: "Mixed Remnant Vitality",
          ascendancyName: "Gemling Legionnaire",
          nodeType: "Notable",
          line: "Remnants can be collected from 50% further away and grant +100 to Maximum Life",
        },
        {
          nodeId: 103,
          dn: "Pure Remnant Reach",
          ascendancyName: "Gemling Legionnaire",
          nodeType: "Notable",
          line: "Remnants can be collected from 50% further away",
        },
      ],
    });
    assert.equal(
      triaged.coreSuspects.some((e) => e.sourceName === "Gemling Legionnaire: Mixed Remnant Power"),
      true,
    );
    assert.equal(
      triaged.coreSuspects.some(
        (e) => e.sourceName === "Gemling Legionnaire: Mixed Remnant Vitality",
      ),
      true,
    );
    assert.equal(
      triaged.coreSuspects.some((e) => e.sourceName === "Gemling Legionnaire: Pure Remnant Reach"),
      false,
    );
    assert.equal(
      triaged.impactful.some((e) => e.sourceName === "Gemling Legionnaire: Pure Remnant Reach"),
      true,
    );
  });
});
