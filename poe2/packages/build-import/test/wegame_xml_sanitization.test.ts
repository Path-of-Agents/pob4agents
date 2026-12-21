// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";
import {
  decodeXmlEntities,
  escapeXmlText,
  pob2XmlAttr,
  stripIllegalXmlChars,
} from "../src/build_import/xml_text.js";

describe("WeGame XML 1.0 control-character and surrogate sanitization", () => {
  it("strips illegal XML 1.0 control chars and unpaired UTF-16 surrogates while keeping valid astral pairs and escaping all 5 XML entities", () => {
    const illegalCtrls = "\x00\x01\x07\x08\x0b\x0c\x0e\x1b\x1f\ufffe\uffff";
    const loneHigh = "\ud800";
    const loneLow = "\udc00";
    const validAstral = "\ud83d\udd25";
    const raw = `A${illegalCtrls}B${loneHigh}C${loneLow}D${validAstral}E\tF\nG\rH<&>"'`;

    const stripped = stripIllegalXmlChars(raw);
    assert.equal(stripped, `ABCD${validAstral}E\tF\nG\rH<&>"'`);

    const escaped = escapeXmlText(raw);
    assert.equal(escaped, `ABCD${validAstral}E\tF\nG\rH&lt;&amp;&gt;&quot;&apos;`);
    assert.equal(pob2XmlAttr(raw), `"${escaped}"`);
    assert.equal(decodeXmlEntities(escaped), stripped);
  });

  it("sanitizes illegal control chars, lone surrogates, and XML entities across <Item>, <Notes>, and XML attributes in convertWeGameBundleToPob2Xml", () => {
    const tr = new WeGameTranslator({
      zhToBase: {
        测试基底: "Grand Regalia",
      },
      gems: [
        {
          skillId: "TestSkill",
          gemId: "Metadata/Items/Gems/TestSkill",
          variantId: "TestSkill",
          name: 'Test <Skill> & "Quote" \x00\x1b\ud800',
          zhCn: "测试技能",
          isSupport: false,
          isItemGranted: false,
        },
      ],
    });

    const bundle = {
      format: "wegame",
      version: 1,
      role: { level: 90, class_name: "Witch" },
      equipments: [
        {
          inventoryId: "BodyArmour",
          frameType: 2,
          name: "Corrupt\x00Name<>&\"'\ud800\udc00",
          baseType: "测试基底",
          ilvl: 82,
          explicitMods: [
            "Untranslated\x07\x0b\x0c\x1f\ufffe\uffff mod with <tag> & \"q\" 'a' \ud83d\udd25\ud800",
          ],
        },
      ],
      talent_tree: {
        hashes: [],
        specialisations: {},
        skill_overrides: {},
        quest_stats: ["QuestMod\x00\x1b & <ok> '1' \"2\"\udc00"],
      },
      jewel_data: "[]",
      skills: [
        {
          inventoryId: "SkillSlots",
          baseType: "测试技能",
          properties: [{ type: 5, values: [["20", 0]] }],
          socketedItems: [],
        },
      ],
    };

    const res = convertWeGameBundleToPob2Xml(bundle, { translator: tr });

    // No illegal XML 1.0 control characters or lone surrogates anywhere in emitted XML.
    assert.equal(stripIllegalXmlChars(res.xml), res.xml);
    // Valid astral pair preserved; entities escaped in <Item>, <Notes>, and attributes.
    assert.ok(res.xml.includes("\ud83d\udd25"));
    assert.ok(res.xml.includes("CorruptName&lt;&gt;&amp;&quot;&apos;"));
    assert.ok(
      res.xml.includes(
        "Untranslated mod with &lt;tag&gt; &amp; &quot;q&quot; &apos;a&apos; \ud83d\udd25",
      ),
    );
    assert.ok(res.xml.includes('nameSpec="Test &lt;Skill&gt; &amp; &quot;Quote&quot; "'));
    assert.ok(
      res.xml.includes(
        'name="customMods" string="# [import:wegame-quest]\nQuestMod &amp; &lt;ok&gt; &apos;1&apos; &quot;2&quot;"',
      ),
    );
    assert.ok(res.xml.includes("<Notes>WeGame PoE2 CN Import"));
  });
});
