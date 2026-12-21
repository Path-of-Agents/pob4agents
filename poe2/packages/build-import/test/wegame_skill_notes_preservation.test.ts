// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeXmlEntities } from "@pob4agents/build-import/pure";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";
import { stripIllegalXmlChars } from "../src/build_import/xml_text.js";

function extractNotesFromXml(xml: string): string {
  const m = /<Notes>([\s\S]*?)<\/Notes>/.exec(xml);
  assert.ok(m?.[1] !== undefined, "Expected <Notes>...</Notes> block in generated XML");
  return decodeXmlEntities(m[1]);
}

function makeBaseBundle(
  skills: readonly Record<string, unknown>[],
  overrides: {
    readonly equipments?: readonly Record<string, unknown>[] | undefined;
    readonly notes?: string | undefined;
  } = {},
): Record<string, unknown> {
  return {
    format: "wegame",
    version: 1,
    role: { level: 79, class_name: "Master at Arms" },
    equipments: overrides.equipments ?? [],
    talent_tree: {
      hashes: [],
      specialisations: {},
      skill_overrides: {},
      quest_stats: [],
    },
    jewel_data: "[]",
    skills,
    ...(overrides.notes !== undefined ? { notes: overrides.notes } : {}),
  };
}

function makeMinimalTranslator(): WeGameTranslator {
  return new WeGameTranslator({
    zhToBase: { 符文钉头巨锤: "Runeforged Pointed Maul" },
    zhToUnique: { 局势逆转者: "Tidebreaker" },
    gems: [
      {
        name: "Forge Hammer",
        zhCn: "锻造之锤",
        skillId: "ForgeHammerPlayer",
        gemId: "Metadata/Items/Gem/SkillGemForgeHammer",
        variantId: "ForgeHammer",
        isSupport: false,
        isItemGranted: false,
      },
      {
        name: "Anchor Drop",
        zhCn: "天降巨锚",
        skillId: "AnchorDropPlayer",
        gemId: "Metadata/Items/Gem/SkillGemAnchorDrop",
        variantId: "AnchorDrop",
        isSupport: false,
        isItemGranted: true,
      },
      {
        name: "Fist of War III",
        zhCn: "战争铁拳 III",
        skillId: "FistOfWarSupportPlayerThree",
        gemId: "Metadata/Items/Gems/SupportGemFistOfWarThree",
        variantId: "FistOfWarSupportThree",
        isSupport: true,
        isItemGranted: false,
      },
      {
        name: "Fire Attunement",
        zhCn: "火焰协调",
        skillId: "SupportAddedFireDamagePlayer",
        gemId: "Metadata/Items/Gems/SupportGemFireInfusion",
        variantId: "AddedFireDamageSupport",
        isSupport: true,
        isItemGranted: false,
      },
      {
        name: "Heavy Swing",
        zhCn: "沉重挥舞",
        skillId: "SupportMeleePhysicalDamagePlayer",
        gemId: "Metadata/Items/Gems/SupportGemHeavySwing",
        variantId: "MeleePhysicalDamageSupport",
        isSupport: true,
        isItemGranted: false,
      },
    ],
  });
}

describe("WeGame skill notes preservation & 1.0 gem resolution", () => {
  it("preserves unrecognized active skill groups with full raw CN supports (with/without L/Q and 0-support groups)", () => {
    const tr = makeMinimalTranslator();
    const bundle = makeBaseBundle([
      {
        baseType: "未知星陨斩",
        typeLine: "未知星陨斩",
        frameType: 4,
        inventoryId: "AscendancySkills",
        support: false,
        properties: [
          { displayMode: 0, name: "等级", type: 5, values: [["20", 0]] },
          { displayMode: 0, name: "[Quality|品质]", type: 6, values: [["+20%", 1]] },
        ],
        socketedItems: [
          {
            baseType: "远射 I",
            support: true,
            frameType: 4,
            properties: [{ displayMode: 0, name: "等级", type: 5, values: [["1", 0]] }],
          },
          {
            baseType: "范围扩大 II",
            support: true,
            frameType: 4,
            properties: [],
          },
          {
            baseType: "野性残暴",
            support: true,
            frameType: 4,
            properties: [
              { displayMode: 0, name: "[Quality|品质]", type: 6, values: [["+15%", 1]] },
            ],
          },
        ],
      },
      {
        baseType: "未知零辅助技能",
        frameType: 4,
        inventoryId: null,
        support: false,
        properties: [{ displayMode: 0, name: "等级", type: 5, values: [["15", 0]] }],
        socketedItems: [],
      },
    ]);

    const res = convertWeGameBundleToPob2Xml(bundle, { translator: tr });
    const notes = extractNotesFromXml(res.xml);
    const noteLines = notes.split("\n");

    assert.ok(
      noteLines.includes(
        "[import] Unrecognized skill group preserved: 未知星陨斩 (L20 Q20) — 远射 I (L1), 范围扩大 II, 野性残暴 (Q15)",
      ),
      `Expected preserved skill group line in Notes, got:\n${notes}`,
    );
    assert.ok(
      noteLines.includes("[import] Unrecognized skill group preserved: 未知零辅助技能 (L15)"),
      `Expected 0-support preserved skill group line in Notes, got:\n${notes}`,
    );
  });

  it("preserves unrecognized support gems on both regular and item-granted recognized active skills", () => {
    const tr = makeMinimalTranslator();
    const bundle = makeBaseBundle(
      [
        {
          baseType: "锻造之锤",
          frameType: 4,
          inventoryId: "SkillSlots",
          support: false,
          properties: [
            { name: "等级", type: 5, values: [["14", 0]] },
            { name: "[Quality|品质]", type: 6, values: [["+20%", 1]] },
          ],
          socketedItems: [
            { baseType: "战争铁拳 III", support: true, frameType: 4, properties: [] },
            { baseType: "未知穿透辅助", support: true, frameType: 4, properties: [] },
            { baseType: "火焰协调", support: true, frameType: 4, properties: [] },
          ],
        },
        {
          baseType: "天降巨锚",
          frameType: 4,
          inventoryId: null,
          support: false,
          properties: [{ name: "等级", type: 5, values: [["13", 0]] }],
          socketedItems: [
            { baseType: "沉重挥舞", support: true, frameType: 4, properties: [] },
            {
              baseType: "未知巨锤辅助",
              support: true,
              frameType: 4,
              properties: [{ name: "等级", type: 5, values: [["1", 0]] }],
            },
          ],
        },
      ],
      {
        equipments: [
          {
            inventoryId: "Weapon",
            name: "局势逆转者",
            baseType: "符文钉头巨锤",
            frameType: 14,
            grantedSkills: [{ name: "获得技能", values: [["等级 13 天降巨锚", 25]] }],
            explicitMods: [],
          },
        ],
      },
    );

    const res = convertWeGameBundleToPob2Xml(bundle, { translator: tr });
    const notes = extractNotesFromXml(res.xml);
    const noteLines = notes.split("\n");

    assert.ok(res.xml.includes('nameSpec="Forge Hammer"'));
    assert.ok(res.xml.includes('nameSpec="Fist of War III"'));
    assert.ok(res.xml.includes('nameSpec="Fire Attunement"'));
    assert.ok(res.xml.includes('nameSpec="Anchor Drop"'));
    assert.ok(res.xml.includes('nameSpec="Heavy Swing"'));

    assert.ok(
      noteLines.includes(
        "[import] Unrecognized support(s) preserved for 锻造之锤 (L14 Q20) [Forge Hammer]: 未知穿透辅助 (all supports: 战争铁拳 III, 未知穿透辅助, 火焰协调)",
      ),
      `Expected preserved support line for Forge Hammer, got:\n${notes}`,
    );
    assert.ok(
      noteLines.includes(
        "[import] Unrecognized support(s) preserved for 天降巨锚 (L13) [Anchor Drop]: 未知巨锤辅助 (L1) (all supports: 沉重挥舞, 未知巨锤辅助 (L1))",
      ),
      `Expected preserved support line for item-granted Anchor Drop, got:\n${notes}`,
    );
  });

  it("preserves pre-existing <Notes> content without clobbering, deduplicates lines, sanitizes controls/XML, and bounds output", () => {
    const tr = makeMinimalTranslator();
    const hostileSkills: Record<string, unknown>[] = [
      // Duplicate unrecognized groups with control chars, newlines, lone surrogates, and XML chars
      {
        baseType: "恶意\x00\x1b\r\n<技能>\t&\"'名称\ud800",
        frameType: 4,
        inventoryId: "SkillSlots",
        support: false,
        properties: [{ name: "等级", type: 5, values: [["19", 0]] }],
        socketedItems: [
          { baseType: "[Fire|火焰]\u2028穿透<辅>", support: true, frameType: 4, properties: [] },
        ],
      },
      {
        baseType: "恶意\x00\x1b\r\n<技能>\t&\"'名称\ud800",
        frameType: 4,
        inventoryId: "SkillSlots",
        support: false,
        properties: [{ name: "等级", type: 5, values: [["19", 0]] }],
        socketedItems: [
          { baseType: "[Fire|火焰]\u2028穿透<辅>", support: true, frameType: 4, properties: [] },
        ],
      },
    ];
    // Add 35 more distinct unrecognized groups + 20 supports on one group to verify hard bounds
    for (let i = 1; i <= 35; i += 1) {
      const manySupports =
        i === 1
          ? Array.from({ length: 20 }, (_, k) => ({
              baseType: `辅助宝石_${k + 1}`,
              support: true,
              frameType: 4,
              properties: [],
            }))
          : [];
      hostileSkills.push({
        baseType: `未识别技能_${i}`,
        frameType: 4,
        inventoryId: "SkillSlots",
        support: false,
        properties: [],
        socketedItems: manySupports,
      });
    }

    const existingNotes = "Author Guide:\nKeep Boss preset enabled.\n[import] Existing custom note";
    const res = convertWeGameBundleToPob2Xml(makeBaseBundle(hostileSkills), {
      translator: tr,
      existingNotes,
    });

    // No illegal XML chars or lone surrogates anywhere in XML
    assert.equal(stripIllegalXmlChars(res.xml), res.xml);

    const notes = extractNotesFromXml(res.xml);
    const lines = notes.split("\n");

    // Pre-existing notes preserved verbatim at top
    assert.equal(lines[0], "Author Guide:");
    assert.equal(lines[1], "Keep Boss preset enabled.");
    assert.equal(lines[2], "[import] Existing custom note");
    assert.equal(lines[3], "WeGame PoE2 CN Import");

    // Sanitized, single-line, and deduplicated (appears exactly once!)
    const sanitizedTarget =
      "[import] Unrecognized skill group preserved: 恶意 <技能> &\"'名称 (L19) — 火焰 穿透<辅>";
    assert.equal(
      lines.filter((ln) => ln === sanitizedTarget).length,
      1,
      `Expected deduplicated sanitized line once, got:\n${lines.join("\n")}`,
    );

    // Supports capped at 16 with `(+4 more)` suffix
    const boundedSupLine = lines.find((ln) => ln.includes("未识别技能_1 —"));
    assert.ok(boundedSupLine !== undefined);
    assert.ok(
      boundedSupLine.includes("(+4 more)"),
      `Expected (+4 more) cap, got: ${boundedSupLine}`,
    );

    // Total preserved lines capped at 32 with summary omission line
    const preservedLines = lines.filter((ln) =>
      ln.startsWith("[import] Unrecognized skill group preserved:"),
    );
    assert.equal(preservedLines.length, 32);
    assert.ok(
      lines.some((ln) => ln === "[import] Additional unrecognized skill notes omitted (4 more)"),
      `Expected omitted summary line, got tail:\n${lines.slice(-5).join("\n")}`,
    );
  });

  it("resolves all live PoE2 1.0 CN gems (Sand of the Dunes, Anchor Drop, Mountain's Wake, Relentless Stun, Elemental Penetration) and avoids Decay/Corrosion collision", () => {
    const tr = createWeGameTranslatorFromStore();

    const activeExpectations: ReadonlyArray<readonly [string, string]> = [
      ["大漠之沙", "Sand of the Dunes"],
      ["天降巨锚", "Anchor Drop"],
      ["山岳之醒", "Mountain's Wake"],
      ["黑暗之蚀", "Eclipse"],
    ];
    for (const [cn, expectedEn] of activeExpectations) {
      const res = tr.translateGem(cn, false);
      assert.equal(res.warning, null, `Unexpected warning for active '${cn}': ${res.warning}`);
      assert.equal(res.candidate?.name, expectedEn, `Expected '${cn}' -> '${expectedEn}'`);
    }

    const supportExpectations: ReadonlyArray<readonly [string, string]> = [
      ["元素穿透", "Elemental Penetration"],
      ["无休晕眩", "Relentless Stun"],
      ["燃烧", "Combustion"],
      ["燃燒", "Combustion"],
      ["朽坏", "Decay"],
      // Decay's poe2db.tw TW label (`衰敗`) collides with Corrosion (`衰败`) under same-isSupport
      // Han folding, so the overlay skips it and retains the legacy TW alias `腐化辅助`.
      ["腐化辅助", "Decay"],
      ["腐蚀", "Corrosion"],
      ["腐蝕", "Corrosion"],
      ["衰敗", "Corrosion"],
      ["衰败", "Corrosion"],
    ];
    for (const [cn, expectedEn] of supportExpectations) {
      const res = tr.translateGem(cn, true);
      assert.equal(res.warning, null, `Unexpected warning for support '${cn}': ${res.warning}`);
      assert.equal(res.ambiguous, false, `Expected unambiguous resolution for '${cn}'`);
      assert.equal(res.candidate?.name, expectedEn, `Expected '${cn}' -> '${expectedEn}'`);
    }
  });

  it("truncates long tokens and note lines on Unicode codepoint boundaries without creating lone surrogates", () => {
    const tr = makeMinimalTranslator();
    // 76 ASCII chars + astral pairs straddling the 80-codepoint token cap (and 512-codepoint line cap)
    const astralToken = `${"技".repeat(76)}${"\u{1F525}\u{20BB7}".repeat(4)}`;
    const astralSupports = Array.from({ length: 12 }, (_, idx) => ({
      baseType: `辅${idx}_${"\u{1F525}\u{20BB7}".repeat(28)}`,
      support: true,
      frameType: 4,
      properties: [],
    }));
    const res = convertWeGameBundleToPob2Xml(
      makeBaseBundle([
        {
          baseType: astralToken,
          frameType: 4,
          inventoryId: "SkillSlots",
          support: false,
          properties: [{ name: "等级", type: 5, values: [["20", 0]] }],
          socketedItems: astralSupports,
        },
      ]),
      { translator: tr },
    );

    assert.equal(stripIllegalXmlChars(res.xml), res.xml);
    const notes = extractNotesFromXml(res.xml);
    const preserved = notes
      .split("\n")
      .find((ln) => ln.startsWith("[import] Unrecognized skill group preserved:"));
    assert.ok(preserved !== undefined, "Expected truncated preserved skill group line");
    assert.ok(preserved.endsWith("..."), `Expected codepoint-clamped line ending with '...'`);
    assert.equal(
      stripIllegalXmlChars(preserved),
      preserved,
      "Truncated astral skill note line must not contain dangling lone surrogates",
    );
    // Explicitly check for unpaired UTF-16 surrogates across the entire truncated line
    for (let i = 0; i < preserved.length; i += 1) {
      const code = preserved.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = preserved.charCodeAt(i + 1);
        assert.ok(next >= 0xdc00 && next <= 0xdfff, `Unpaired high surrogate at index ${i}`);
        i += 1;
      } else {
        assert.ok(code < 0xdc00 || code > 0xdfff, `Unpaired low surrogate at index ${i}`);
      }
    }
    assert.ok(preserved.includes(`${"技".repeat(76)}\u{1F525}... (L20)`));
  });
});
