// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { ensurePoe2XmlSkeletonSections } from "@pob4agents/game-data";
import { decodeBuildPayloadPure } from "../src/build_import/classify.js";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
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
  });
});
