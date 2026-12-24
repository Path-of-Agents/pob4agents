// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { isRecord } from "@pob4agents/core";
import { compileOfficialCnOverrideTable } from "../src/index.js";
import {
  formatUntranslatedCnDisplay,
  UNTRANSLATED_CN_MARKER,
} from "../src/l10n/cn_override_compiler.js";

const DATA_DIR = path.resolve(import.meta.dirname, "..", "..", "..", "..", "assets", "data");

function readGzJson(fileName: string): unknown {
  return JSON.parse(
    zlib.gunzipSync(fs.readFileSync(path.join(DATA_DIR, fileName))).toString("utf8"),
  );
}

function readHanFoldEntries(): Readonly<Record<string, string>> {
  const parsed: unknown = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "han_fold.json"), "utf8"));
  assert.ok(isRecord(parsed) && isRecord(parsed.entries));
  const out: Record<string, string> = Object.assign(Object.create(null), {});
  for (const [k, v] of Object.entries(parsed.entries)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

function buildStrictTradChars(hanFold: Readonly<Record<string, string>>): ReadonlySet<string> {
  const tradKeys = new Set<string>();
  const simpVals = new Set<string>();
  for (const [t, s] of Object.entries(hanFold)) {
    if (t.length === 1 && s.length === 1 && t !== s) {
      tradKeys.add(t);
      simpVals.add(s);
    }
  }
  const strict = new Set<string>();
  for (const ch of tradKeys) {
    if (!simpVals.has(ch) && ch !== "覆") {
      strict.add(ch);
    }
  }
  return strict;
}

describe("compileOfficialCnOverrideTable", () => {
  it("compiles deterministic, script-pure, prototype-safe CN overrides from the 4 shipped goldmines", () => {
    const hanFoldEntries = readHanFoldEntries();
    const sources = {
      wegameRunesGemsRaw: readGzJson("wegame_runes_gems.json.gz"),
      runeInstillRaw: readGzJson("rune_instill_catalog.json.gz"),
      wegameCnStatPatchRaw: readGzJson("wegame_cn_stat_patch.json.gz"),
      poe2dbReferenceRaw: readGzJson("poe2db_reference.json.gz"),
      hanFoldEntries,
    };

    const first = compileOfficialCnOverrideTable(sources);
    const second = compileOfficialCnOverrideTable(sources);
    assert.equal(JSON.stringify(first), JSON.stringify(second));

    // Null-prototype records prevent prototype chain collisions
    assert.equal(Object.getPrototypeOf(first.payload.gems), null);
    assert.equal(Object.getPrototypeOf(first.payload.passives), null);
    assert.equal(Object.getPrototypeOf(first.payload.items), null);
    assert.equal(Object.getPrototypeOf(first.payload.uniques), null);
    assert.equal(Object.getPrototypeOf(first.payload.merged), null);

    // Coverage sanity across domains
    assert.ok(first.stats.gems >= 1_228, `expected >=1228 gems, got ${first.stats.gems}`);
    assert.ok(
      first.stats.passives >= 1_250,
      `expected >=1250 passives, got ${first.stats.passives}`,
    );
    assert.ok(first.stats.items >= 800, `expected >=800 items, got ${first.stats.items}`);
    assert.ok(first.stats.uniques >= 30, `expected >=30 uniques, got ${first.stats.uniques}`);
    assert.ok(first.stats.merged >= 700, `expected >=700 keywords, got ${first.stats.merged}`);

    // Verified official 1.0 CN anchors
    assert.equal(first.payload.gems["Lundara's Gale"], "兰拉之飓风");
    assert.equal(first.payload.gems["Thunderous Impact"], "雷霆冲击");
    assert.equal(first.payload.gems["Mantra of Destruction"], "毁灭之兆");
    assert.equal(first.payload.passives["Master at Arms"], "武器大师");
    assert.equal(first.payload.passives.Infiltrator, "潜行者");
    assert.equal(first.payload.passives["Ancestral Bond"], "先祖魂约");
    assert.equal(first.payload.items["Omen of Whittling"], "消减预兆");
    assert.equal(first.payload.items["Omen of Putrefaction"], "腐烂预兆");
    assert.equal(first.payload.items["Fracturing Orb"], "破溃宝珠");
    assert.equal(first.payload.uniques.Mageblood, "法师之血");
    assert.equal(first.payload.uniques["Against the Darkness"], "抗衡黑暗");

    // Official CN keywords in poe2db_reference (Hollow Palm Technique & Crimson Assault are
    // deduplicated out of merged because they already exist in passives as keystones)
    assert.equal(first.payload.merged["Hollow Palm Technique"], undefined);
    assert.equal(first.payload.passives["Hollow Palm Technique"], "空明之掌");
    assert.equal(first.payload.merged["Spirit-Influenced"], "鬼灵影响");
    assert.equal(first.payload.merged["Crimson Assault"], undefined);
    assert.equal(first.payload.passives["Crimson Assault"], "猩红强袭");
    assert.equal(first.payload.merged["Spirit Of The Owl"], "枭之灵");

    // Zero strict-Traditional Han chars & zero TW blacklist leaks across all domains
    const strictTrad = buildStrictTradChars(hanFoldEntries);
    const twBlacklist = [
      "之兆",
      "破裂石",
      "裂痕精髓",
      "曝曬",
      "撲殺",
      "削切预兆",
      "削切預兆",
      "屍體爆破",
      "废亵渎",
      "廢褻瀆",
    ];
    const violations: string[] = [];
    const domainTables: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]> = [
      ["gems", first.payload.gems],
      ["gemIds", first.payload.gemIds],
      ["passives", first.payload.passives],
      ["items", first.payload.items],
      ["uniques", first.payload.uniques],
      ["merged", first.payload.merged],
    ];
    for (const [domName, rec] of domainTables) {
      for (const [k, v] of Object.entries(rec)) {
        for (const ch of v) {
          if (strictTrad.has(ch)) {
            violations.push(`${domName}[${k}]=${v} has strict-Traditional char '${ch}'`);
            break;
          }
        }
        for (const bad of twBlacklist) {
          if (v.includes(bad)) {
            const isLegitGem =
              (domName === "gems" || domName === "gemIds") &&
              v === "毁灭之兆" &&
              (k === "Mantra of Destruction" || k.includes("MantraOfDestruction"));
            if (!isLegitGem) {
              violations.push(`${domName}[${k}]=${v} hits TW blacklist '${bad}'`);
            }
          }
        }
      }
    }
    assert.deepEqual(violations, []);
  });

  it("enforces official CN precedence, rejects prototype keys, and filters TW/Traditional leaks", () => {
    const hanFoldEntries = { 體: "体", 術: "术", 預: "预" };
    const maliciousPatch = JSON.parse(
      '{"base_en_to_cn":{"__proto__":"污染","constructor":"污染","Safe Base":"安全底材","Bad TW Base":"削切预兆"},"static_en_to_cn":{"Omen of Whittling":"消减预兆","TW Omen":"腐敗之兆"}}',
    );
    const bundle = compileOfficialCnOverrideTable({
      wegameRunesGemsRaw: {
        gems: [
          ["Shared Skill", 1, "GemId1", "SkillId1", "Var1", 0, "国服宝石官译", "台服寶石"],
          ["Trad Gem", 1, "GemId2", "SkillId2", "Var2", 0, "繁體術語", "繁體術語"],
        ],
      },
      runeInstillRaw: {
        spirit_supports: [
          { name: "Shared Skill", skill_id: "SkillId1", spirit_cost: 30, zh_cn: "旧灵支持译名" },
        ],
        instills: [{ name: "Test Notable", node_id: 1, zh_cn: "测试大点", recipe: [], stats: [] }],
      },
      wegameCnStatPatchRaw: maliciousPatch,
      hanFoldEntries,
    });

    // wegame_runes_gems has highest gem authority over rune_instill_catalog
    assert.equal(bundle.payload.gems["Shared Skill"], "国服宝石官译");
    assert.equal(bundle.payload.gemIds.SkillId1, "国服宝石官译");
    // Traditional and TW blacklist entries are dropped
    assert.equal(bundle.payload.gems["Trad Gem"], undefined);
    assert.equal(bundle.payload.items["Bad TW Base"], undefined);
    assert.equal(bundle.payload.items["TW Omen"], undefined);
    // Clean entries survive
    assert.equal(bundle.payload.items["Safe Base"], "安全底材");
    assert.equal(bundle.payload.items["Omen of Whittling"], "消减预兆");
    assert.equal(bundle.payload.passives["Test Notable"], "测试大点");
    // Prototype-pollution keys are rejected
    assert.equal(Object.hasOwn(bundle.payload.items, "__proto__"), false);
    assert.equal(Object.hasOwn(bundle.payload.items, "constructor"), false);
  });

  it("falls back to built-in HAN_FOLD_MAP when hanFoldEntries is missing so Traditional leaks stay blocked", () => {
    const bundle = compileOfficialCnOverrideTable({
      poe2dbReferenceRaw: readGzJson("poe2db_reference.json.gz"),
      wegameRunesGemsRaw: {
        gems: [["Trad Only Gem", 1, "GemTrad", "SkillTrad", "VarTrad", 0, "繁體術語", "繁體術語"]],
      },
      // Simulate missing or corrupted han_fold.json on disk
      hanFoldEntries: undefined,
    });
    assert.equal(bundle.payload.merged["Hollow Palm Technique"], undefined);
    assert.equal(bundle.payload.merged["Spirit-Influenced"], "鬼灵影响");
    assert.equal(bundle.payload.merged["Crimson Assault"], undefined);
    assert.equal(bundle.payload.merged["Spirit Of The Owl"], "枭之灵");
    assert.equal(bundle.payload.gems["Trad Only Gem"], undefined);
    assert.equal(bundle.payload.passives["Ancestral Bond"], "先祖魂约");
  });

  it("formats untranslated zh-CN display labels idempotently", () => {
    assert.equal(
      formatUntranslatedCnDisplay("Future Keystone"),
      `Future Keystone ${UNTRANSLATED_CN_MARKER}`,
    );
    assert.equal(
      formatUntranslatedCnDisplay(`Future Keystone ${UNTRANSLATED_CN_MARKER}`),
      `Future Keystone ${UNTRANSLATED_CN_MARKER}`,
    );
    assert.equal(formatUntranslatedCnDisplay("   "), "");
  });
});
