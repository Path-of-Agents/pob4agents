// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { ensurePoe2XmlSkeletonSections } from "@pob4agents/game-data";
import { decodeBuildPayloadPure } from "../src/build_import/classify.js";
import { scanXmlUnparsedCnFloorModWarnings } from "../src/build_import/unparsed_floor_mod_guard.js";
import { AMBIGUOUS_CN_BASE_TAG } from "../src/build_import/wegame/base_disambig.js";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";
import {
  parseFixedUniqueTagsFromLuaTexts,
  restoreDeterministicFixedUniqueTags,
} from "../src/build_import/wegame/fixed_unique_tags.js";
import { resolvePoe2BuildSource } from "../src/index.js";

describe("Import HTML error split, minimal XML skeleton completion, and WeGame checklist + fixed-unique tags", () => {
  it("returns POE2-INVALID-XML (rc=1) for local/inline HTML while reserving POE2-FETCH-BLOCKED for HTTP sources", async () => {
    const html = "<!DOCTYPE html><html><head><title>Login</title></head><body>Hi</body></html>";

    assert.throws(
      () => decodeBuildPayloadPure(html, "inline_xml"),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-XML" &&
        err.exitCode === EXIT_CODES.INVALID_ARGS &&
        !err.message.includes("POE2-FETCH-BLOCKED"),
    );

    for (const remoteKind of ["pobb_in", "pob_codes", "pastebin", "rentry", "solvedexile"]) {
      assert.throws(
        () => decodeBuildPayloadPure(html, remoteKind),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.message.includes("[POE2-FETCH-BLOCKED]"),
        `expected POE2-FETCH-BLOCKED for remote HTTP kind '${remoteKind}'`,
      );
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-html-import-"));
    try {
      const badFile = path.join(tmp, "bad.xml");
      fs.writeFileSync(badFile, html, "utf8");
      await assert.rejects(
        () => resolvePoe2BuildSource(badFile),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-XML" &&
          err.exitCode === EXIT_CODES.INVALID_ARGS,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("auto-completes missing <Tree>, <Skills>, and <Items> on minimal <PathOfBuilding2> XML without disturbing existing sections", async () => {
    const minimal = '<PathOfBuilding2><Build level="90" className="Witch"/></PathOfBuilding2>';
    const completed = ensurePoe2XmlSkeletonSections(minimal);
    assert.equal(completed.changed, true);
    assert.deepEqual(completed.addedSections, ["Tree", "Skills", "Items"]);
    assert.ok(completed.xml.includes('targetVersion="0_1"'));
    assert.ok(completed.xml.includes('classId="1"'));
    assert.ok(completed.xml.includes("<Tree "));
    assert.ok(completed.xml.includes("<Skills "));
    assert.ok(completed.xml.includes("<Items "));

    // Idempotent second pass
    const second = ensurePoe2XmlSkeletonSections(completed.xml);
    assert.equal(second.changed, false);
    assert.deepEqual(second.addedSections, []);

    // Does not get fooled by `<Skills/>` mentioned inside `<Notes>` or comments
    const tricky =
      '<PathOfBuilding2><Build level="90" className="Witch"/><Notes>&lt;Skills/&gt;<Skills/></Notes><!-- <Items/> --></PathOfBuilding2>';
    const trickyDone = ensurePoe2XmlSkeletonSections(tricky);
    assert.deepEqual(trickyDone.addedSections, ["Tree", "Skills", "Items"]);

    // Pure resolvePoe2BuildSource keeps raw XML lossless while ensurePoe2XmlSkeletonSections normalizes on load
    const resolved = await resolvePoe2BuildSource(minimal);
    assert.equal(resolved.xml, minimal);
    assert.ok(ensurePoe2XmlSkeletonSections(resolved.xml).xml.includes("<Items "));

    // Single-quoted attributes on <Build> must not receive a duplicate targetVersion
    const singleQuoted =
      "<PathOfBuilding2><Build level='90' className='Witch' targetVersion='0_1'/></PathOfBuilding2>";
    const sqDone = ensurePoe2XmlSkeletonSections(singleQuoted);
    assert.equal(sqDone.xml.match(/targetVersion=/gi)?.length ?? 0, 1);
    assert.ok(sqDone.xml.includes('classId="1"'));

    // CDATA sections mentioning <Tree/>/<Skills/>/<Items/> must be ignored when checking sections
    const withCdata =
      '<PathOfBuilding2><Build level="90" className="Witch"/><Notes><![CDATA[<Tree/><Skills/><Items/>]]></Notes></PathOfBuilding2>';
    const cdataDone = ensurePoe2XmlSkeletonSections(withCdata);
    assert.deepEqual(cdataDone.addedSections, ["Tree", "Skills", "Items"]);

    // Commented-out <Build/> before the live <Build/> must not be mutated
    const commentedBuild =
      '<PathOfBuilding2><!-- <Build level="1"/> --><Build level="90" className="Witch"/></PathOfBuilding2>';
    const commentDone = ensurePoe2XmlSkeletonSections(commentedBuild);
    assert.ok(commentDone.xml.includes('<!-- <Build level="1"/> -->'));
    assert.ok(
      commentDone.xml.includes('<Build level="90" className="Witch" targetVersion="0_1"/>'),
    );
    assert.ok(commentDone.xml.includes('classId="1"'));

    // Minimal XML with ascendClassName resolves exact classId/ascendClassId/ascendancyInternalId
    const withAsc =
      '<PathOfBuilding2><Build level="90" className="Witch" ascendClassName="Blood Mage"/></PathOfBuilding2>';
    const ascDone = ensurePoe2XmlSkeletonSections(withAsc);
    assert.ok(ascDone.xml.includes('classId="1"'));
    assert.ok(ascDone.xml.includes('classInternalId="1"'));
    assert.ok(ascDone.xml.includes('ascendClassId="2"'));
    assert.ok(ascDone.xml.includes('ascendancyInternalId="Witch2"'));

    // Unrecognised or cross-class ascendClassName must fail with POE2-INVALID-XML (never silent 0)
    assert.throws(
      () =>
        ensurePoe2XmlSkeletonSections(
          '<PathOfBuilding2><Build level="90" className="Witch" ascendClassName="NotAnAscendancy"/></PathOfBuilding2>',
        ),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-XML" &&
        err.exitCode === EXIT_CODES.INVALID_ARGS,
    );
    assert.throws(
      () =>
        ensurePoe2XmlSkeletonSections(
          '<PathOfBuilding2><Build level="90" className="Witch" ascendClassName="Deadeye"/></PathOfBuilding2>',
        ),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-XML" &&
        err.exitCode === EXIT_CODES.INVALID_ARGS,
    );

    // Turkish dotted İ (U+0130) must NOT drift XML string offsets in skeleton or floor-mod scanner
    const turkishXml =
      '<PathOfBuilding2><Notes>İİİİ</Notes><Build level="90" className="Witch" ascendClassName="Blood Mage"/></PathOfBuilding2>';
    const turkishDone = ensurePoe2XmlSkeletonSections(turkishXml);
    assert.ok(
      turkishDone.xml.includes(
        '<Build level="90" className="Witch" ascendClassName="Blood Mage" targetVersion="0_1"/>',
      ),
    );
    assert.ok(turkishDone.xml.includes('ascendClassId="2"'));
    const turkishItemXml = `<PathOfBuilding2><Notes>İİİİ</Notes><Items><Item id="1">Rarity: RARE\nİTest\nRuby Ring\nImplicits: 0\n额外提高 8% 精魂保留效率\n</Item></Items></PathOfBuilding2>`;
    const floorWarns = scanXmlUnparsedCnFloorModWarnings(turkishItemXml);
    assert.equal(floorWarns.length, 1);
    assert.ok(floorWarns[0]?.includes("精魂保留效率"));
  });

  it("emits structured WeGame completion checklist and deterministically restores fixed-unique {tags:...} without guessing rare rolls", () => {
    const engineTagMap = parseFixedUniqueTagsFromLuaTexts([
      `[[
Blueflame Bracers
Goldcast Cuffs
{version:3}{tags:defences,armour,energy_shield}(120-160)% increased Armour and Energy Shield
{version:3}{tags:elemental_resistance,fire_resistance,elemental,fire,resistance}+(15-25)% to Fire Resistance
]]`,
    ]);

    const restored = restoreDeterministicFixedUniqueTags(
      "Blueflame Bracers",
      "+22% to Fire Resistance",
      engineTagMap,
    );
    assert.equal(restored.restored, true);
    assert.equal(
      restored.line,
      "{tags:elemental_resistance,fire_resistance,elemental,fire,resistance}+22% to Fire Resistance",
    );

    // Non-builtin unique with `+(20-30)` range in Data/Uniques/*.lua must match `+25` rendered line
    const customLuaTagMap = parseFixedUniqueTagsFromLuaTexts([
      `[[
Synthetic Unlisted Band
Ruby Ring
{tags:resource,life}+(20-30) to maximum Life
]]`,
    ]);
    const customRestored = restoreDeterministicFixedUniqueTags(
      "Synthetic Unlisted Band",
      "+25 to maximum Life",
      customLuaTagMap,
    );
    assert.equal(customRestored.restored, true);
    assert.equal(customRestored.line, "{tags:resource,life}+25 to maximum Life");

    const bundle = {
      format: "wegame",
      version: 1,
      role: { level: 92, class_name: "女巫" },
      talent_tree: { tree_version: "1_0", hashes: [] },
      equipments: [
        {
          inventoryId: "Gloves",
          frameType: 3,
          name: "Blueflame Bracers",
          baseType: "Goldcast Cuffs",
          ilvl: 82,
          explicitMods: ["+22% to Fire Resistance", "100% of Fire Damage Converted to Cold Damage"],
        },
        {
          inventoryId: "Ring",
          frameType: 2,
          name: "Random Rare Band",
          baseType: "Ruby Ring",
          ilvl: 82,
          explicitMods: ["+22% to Fire Resistance"],
        },
      ],
      jewel_data: JSON.stringify([
        {
          socket_id: "0",
          jewel: {
            display_name: "苍白王谕",
            base_type: "Diamond",
            frame_type: 3,
            mod_descriptions: ["Grants Greater Molten Affinity"],
          },
        },
      ]),
      skills: [],
    };

    const res = convertWeGameBundleToPob2Xml(bundle, { fixedUniqueTags: engineTagMap });
    const ids = res.checklist.map((c) => c.id);
    assert.deepEqual(ids, [
      "campaign_spirit_100",
      "weapon_set_skill_bindings",
      "persistent_spirit_toggles",
      "pale_sovereign_affinity_tags",
    ]);
    assert.ok(res.xml.includes("WeGame Import Completion Checklist:"));
    assert.ok(
      res.xml.includes(
        "{tags:elemental_resistance,fire_resistance,elemental,fire,resistance}+22% to Fire Resistance",
      ),
    );
    // Rare ring line must NOT have guessed `{tags:...}` added
    const ringBlock = res.xml.split("Random Rare Band")[1]?.split("</Item>")[0] ?? "";
    assert.equal(ringBlock.includes("{tags:"), false);
    assert.ok((res.stats.fixedUniqueTagsRestored ?? 0) >= 1);

    // Engine conflict on a mod that ALSO exists in BUILTIN_FIXED_UNIQUE_TAGS must NOT fall back to builtin
    const conflictedLuaMap = parseFixedUniqueTagsFromLuaTexts([
      `[[
Blueflame Bracers
Goldcast Cuffs
{tags:fire,resistance}+(15-25)% to Fire Resistance
{tags:cold,resistance}+(15-25)% to Fire Resistance
]]`,
    ]);
    const conflictedRes = restoreDeterministicFixedUniqueTags(
      "Blueflame Bracers",
      "+22% to Fire Resistance",
      conflictedLuaMap,
    );
    assert.equal(conflictedRes.restored, false);
    assert.equal(conflictedRes.line, "+22% to Fire Resistance");

    // Genuine missing entry in engine map still falls back cleanly to builtin table
    const emptyEngineMap = parseFixedUniqueTagsFromLuaTexts([]);
    const builtinFallbackRes = restoreDeterministicFixedUniqueTags(
      "Blueflame Bracers",
      "+22% to Fire Resistance",
      emptyEngineMap,
    );
    assert.equal(builtinFallbackRes.restored, true);
    assert.equal(
      builtinFallbackRes.line,
      "{tags:elemental_resistance,fire_resistance,elemental,fire,resistance}+22% to Fire Resistance",
    );
  });

  it("disambiguates colliding CN base names (华饰手套, 隐士束衣) via base signals and warns explicitly when ambiguous", () => {
    const translator = createWeGameTranslatorFromStore();

    // 1. 华饰手套: Embellished Gloves (reqLevel 51, ES 37, Int 64) vs Adorned Gloves (reqLevel 61, ES 43, Int 76)
    const glovesBundle = {
      format: "wegame",
      version: 1,
      role: { level: 90, class_name: "女巫" },
      talent_tree: { tree_version: "1_0", hashes: [] },
      equipments: [
        {
          inventoryId: "Gloves",
          frameType: 2,
          name: "Low Tier Gloves",
          baseType: "华饰手套",
          ilvl: 80,
          requirements: [
            { name: "等级", values: [["51"]] },
            { name: "智慧", values: [["64"]] },
          ],
          properties: [{ type: 18, name: "能量护盾", values: [["37"]] }],
          explicitMods: ["+20% 火焰抗性"],
        },
      ],
      skills: [],
    };
    const embellishedRes = convertWeGameBundleToPob2Xml(glovesBundle, { translator });
    assert.ok(embellishedRes.xml.includes("\nEmbellished Gloves\n"), embellishedRes.xml);
    assert.equal(
      embellishedRes.warnings.some((w) => w.includes(AMBIGUOUS_CN_BASE_TAG)),
      false,
    );

    const adornedBundle = {
      ...glovesBundle,
      equipments: [
        {
          inventoryId: "Gloves",
          frameType: 2,
          name: "High Tier Gloves",
          baseType: "华饰手套",
          ilvl: 82,
          requirements: [
            { name: "等级", values: [["61"]] },
            { name: "智慧", values: [["76"]] },
          ],
          properties: [{ type: 18, name: "能量护盾", values: [["43"]] }],
          explicitMods: ["+20% 火焰抗性"],
        },
      ],
    };
    const adornedRes = convertWeGameBundleToPob2Xml(adornedBundle, { translator });
    assert.ok(adornedRes.xml.includes("\nAdorned Gloves\n"), adornedRes.xml);
    assert.equal(
      adornedRes.warnings.some((w) => w.includes(AMBIGUOUS_CN_BASE_TAG)),
      false,
    );

    // 2. 隐士束衣: Hermit Garb (Evasion 16, ES 16) vs Anchorite Garb (reqLevel 33, Dex 31, Int 31, Evasion 132, ES 46)
    const hermitBundle = {
      ...glovesBundle,
      equipments: [
        {
          inventoryId: "BodyArmour",
          frameType: 2,
          name: "Starter Garb",
          baseType: "隐士束衣",
          ilvl: 20,
          properties: [
            { type: 17, name: "闪避值", values: [["16"]] },
            { type: 18, name: "能量护盾", values: [["16"]] },
          ],
          explicitMods: ["+15 最大生命"],
        },
      ],
    };
    const hermitRes = convertWeGameBundleToPob2Xml(hermitBundle, { translator });
    assert.ok(hermitRes.xml.includes("\nHermit Garb\n"), hermitRes.xml);
    assert.equal(
      hermitRes.warnings.some((w) => w.includes(AMBIGUOUS_CN_BASE_TAG)),
      false,
    );

    const anchoriteBundle = {
      ...glovesBundle,
      equipments: [
        {
          inventoryId: "BodyArmour",
          frameType: 2,
          name: "Mid Tier Garb",
          baseType: "隐士束衣",
          ilvl: 50,
          requirements: [
            { name: "等级", values: [["33"]] },
            { name: "敏捷", values: [["31"]] },
            { name: "智慧", values: [["31"]] },
          ],
          properties: [
            { type: 17, name: "闪避值", values: [["132"]] },
            { type: 18, name: "能量护盾", values: [["46"]] },
          ],
          explicitMods: ["+15 最大生命"],
        },
      ],
    };
    const anchoriteRes = convertWeGameBundleToPob2Xml(anchoriteBundle, { translator });
    assert.ok(anchoriteRes.xml.includes("\nAnchorite Garb\n"), anchoriteRes.xml);
    assert.equal(
      anchoriteRes.warnings.some((w) => w.includes(AMBIGUOUS_CN_BASE_TAG)),
      false,
    );

    // 3. Ambiguous 华饰手套 & 隐士束衣 lacking distinguishing signals -> explicit [AMBIGUOUS-CN-BASE] warning + checklist entry
    const ambiguousBundle = {
      ...glovesBundle,
      equipments: [
        {
          inventoryId: "Gloves",
          frameType: 2,
          name: "Mystery Gloves",
          baseType: "华饰手套",
          ilvl: 82,
          requirements: [{ name: "等级", values: [["72"]] }],
          properties: [{ type: 18, name: "能量护盾", values: [["120"]] }],
          explicitMods: ["该装备的能量护盾提高 100%"],
        },
        {
          inventoryId: "BodyArmour",
          frameType: 2,
          name: "Mystery Garb",
          baseType: "隐士束衣",
          ilvl: 82,
          requirements: [{ name: "等级", values: [["72"]] }],
          properties: [
            { type: 17, name: "闪避值", values: [["300"]] },
            { type: 18, name: "能量护盾", values: [["150"]] },
          ],
          explicitMods: ["该装备的闪避和能量护盾提高 100%"],
        },
      ],
    };
    const ambiguousRes = convertWeGameBundleToPob2Xml(ambiguousBundle, { translator });
    const ambWarns = ambiguousRes.warnings.filter((w) => w.includes(AMBIGUOUS_CN_BASE_TAG));
    assert.equal(ambWarns.length, 2, JSON.stringify(ambiguousRes.warnings));
    assert.ok(
      ambWarns.some((w) => w.includes("Adorned Gloves") && w.includes("Embellished Gloves")),
    );
    assert.ok(ambWarns.some((w) => w.includes("Anchorite Garb") && w.includes("Hermit Garb")));
    assert.ok(ambiguousRes.checklist.some((c) => c.id === "ambiguous_cn_base_names"));
  });
});
