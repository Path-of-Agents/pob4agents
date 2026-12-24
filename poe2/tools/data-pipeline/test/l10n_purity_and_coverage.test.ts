// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { absorbWegameRunesGems } from "../src/assets/zh_pack_merge.js";
import {
  buildHanScriptSets,
  findStrictSimplifiedChars,
  findStrictTraditionalChars,
  hasStrictSimplifiedHan,
  hasStrictTraditionalHan,
} from "../src/common/han_script.js";
import { loadHanFoldMap } from "../src/common/pobtools_zh.js";
import {
  CraftL10nDocSchema,
  EnBasesDocSchema,
  RuneInstillCatalogDocSchema,
  WegameCnStatPatchDocSchema,
  WegameRunesGemsDocSchema,
} from "../src/common/schemas.js";
import { syncPoe2dbL10n } from "../src/poe2db/fetch_l10n.js";
import {
  applyPoe2dbOverlayToReferenceBundle,
  applyPoe2dbOverlayToWegameRunesGems,
  Poe2ReferenceBundleDocSchema,
} from "../src/poe2db/l10n_overlay.js";
import { applyPoe2dbOverlayToCraftAndPatch } from "../src/poe2db/ssot_l10n_overlay.js";
import { loadTraditionalHanCharSet } from "../src/trade2/cn_patch_compact.js";

const POE2_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "..");
const DATA_DIR = path.join(POE2_ROOT, "assets", "data");

/**
 * High-risk Taiwanese-only terms that must never leak into zh-CN catalogs or non-TW zh-CN
 * user-facing source strings.
 */
const HIGH_RISK_TW_BLACKLIST: readonly string[] = [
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
] as const;

interface SourceBlacklistAllowlistEntry {
  readonly relPath: string;
  readonly token: string;
  readonly exactSubstring: string;
  readonly expectedCount: number;
  readonly reason: string;
}

/**
 * Strict exact-match, exact-count allowlist for source lines containing a blacklisted token.
 * Never exempt entire files: any new occurrence in the same file fails immediately, and any
 * stale allowlist entry whose actual count drops below `expectedCount` also fails so retired
 * transitional entries are deleted as soon as they are cleaned up.
 */
const SOURCE_BLACKLIST_ALLOWLIST: readonly SourceBlacklistAllowlistEntry[] = [
  // Transitional golden-bound craft outputs pending coordinated golden refresh
  {
    relPath: "packages/craft/src/pool/engine.ts",
    token: "削切预兆",
    exactSubstring: "削切预兆锁定最低需求等级 req_lvl=",
    expectedCount: 1,
    reason: "Transitional golden-bound whittling summary pending golden refresh",
  },
  {
    relPath: "packages/craft/src/ssp_v2/fractured_buyout.ts",
    token: "废亵渎",
    exactSubstring: "精确追踪任意破裂目标位、深渊领主之印与可剥离废亵渎位",
    expectedCount: 1,
    reason: "Transitional golden-bound ssp_v2 disclaimer pending golden refresh",
  },
  // Legitimate TW user-input alias tables and TW client text parsers (not CN outputs)
  {
    relPath: "packages/craft/src/pool/target_resolver.ts",
    token: "破裂石",
    exactSubstring: '破裂石: "fracturing_orb"',
    expectedCount: 1,
    reason: "TW input alias lookup in LEVER_ALIASES",
  },
  {
    relPath: "packages/craft/src/pool/target_resolver.ts",
    token: "削切预兆",
    exactSubstring: '削切预兆: "omen_of_whittling"',
    expectedCount: 1,
    reason: "TW input alias lookup in LEVER_ALIASES",
  },
  {
    relPath: "packages/game-data/src/knowledge/fact_cards.ts",
    token: "削切预兆",
    exactSubstring: '削切预兆: "whittling"',
    expectedCount: 1,
    reason: "TW query alias lookup in ZH_ALIAS_MAP",
  },
  {
    relPath: "packages/game-data/src/knowledge/fact_cards.ts",
    token: "削切预兆",
    exactSubstring: "能量护盾, 护甲破坏, 削切预兆)",
    expectedCount: 1,
    reason: "Doc comment explaining compound alias lookup in ZH_ALIAS_MAP",
  },
  {
    relPath: "packages/game-data/src/knowledge/fact_cards.ts",
    token: "破裂石",
    exactSubstring: '破裂石: "fracturing orb"',
    expectedCount: 1,
    reason: "TW query alias lookup in ZH_ALIAS_MAP",
  },
  {
    relPath: "packages/analyzer/src/audit/red_text_rules.ts",
    token: "曝曬",
    exactSubstring: '"曝曬"',
    expectedCount: 1,
    reason: "TW client exposure keyword parser pattern",
  },
] as const;

function readShippedGzJson(fileName: string): unknown {
  const abs = path.join(DATA_DIR, fileName);
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(abs)).toString("utf8"));
}

function collectTsFiles(absDir: string, out: string[]): void {
  if (!fs.existsSync(absDir)) return;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const abs = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      collectTsFiles(abs, out);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(abs);
    }
  }
}

function parseTreeNodeSets(treeLuaText: string): {
  readonly ascendancyNotables: ReadonlySet<string>;
  readonly keystones: ReadonlySet<string>;
} {
  const nodesIdx = treeLuaText.indexOf("\nnodes={");
  assert.ok(nodesIdx >= 0, "Expected top-level nodes={ section in tree_1_0.lua.gz");
  const afterNodes = treeLuaText.slice(nodesIdx + 8);
  const endIdx = afterNodes.indexOf("\n},");
  const lines = (endIdx >= 0 ? afterNodes.slice(0, endIdx) : afterNodes).split("\n");

  const ascendancyNotables = new Set<string>();
  const keystones = new Set<string>();
  for (const line of lines) {
    if (!/^\[\d+\]=\{/.test(line)) continue;
    if (/\bisAscendancyStart=true\b/.test(line) || /\bisOnlyImage=true\b/.test(line)) continue;
    const nameMatch = /\bname="([^"]+)"/.exec(line);
    const name = nameMatch?.[1]?.trim();
    if (name === undefined || name.length === 0 || name.startsWith("[")) continue;
    const hasAsc = /\bascendancyName="([^"]+)"/.test(line);
    const isKs = /\bisKeystone=true\b/.test(line);
    const isNot = /\bisNotable=true\b/.test(line);
    if (hasAsc && isNot) {
      ascendancyNotables.add(name);
    } else if (!hasAsc && isKs) {
      keystones.add(name);
    }
  }
  return { ascendancyNotables, keystones };
}

function findBlacklistHits(text: string): string[] {
  const hits: string[] = [];
  for (const term of HIGH_RISK_TW_BLACKLIST) {
    if (text.includes(term)) {
      hits.push(term);
    }
  }
  return hits;
}

/**
 * Shrinking exact-match allowlists for brand-new PoE2 1.0.1 (PoB2 v0.28.0) entities
 * whose official Tencent CN translations are not yet published on poe2db.tw/cn.
 */
const PENDING_1_0_1_CN_RUNES: ReadonlySet<string> = new Set(["Bat Idol"]);
const PENDING_1_0_1_CN_INSTILLS: ReadonlySet<string> = new Set([
  "Explosives Expert",
  "Harmony of Elements",
  "Infinite Incantation",
]);
const PENDING_1_0_1_CN_BASES: ReadonlySet<string> = new Set([
  "Enriched Bloodstone Amulet",
  "Enriched Crimson Amulet",
  "Runeforged Bloodletting Dagger",
  "Runeforged Crone Knife",
  "Runeforged Glass Shank",
  "Runeforged Piercing Crossbow",
  "Runeforged Sanctuary Sword",
  "Runeforged Shortsword",
  "Runemastered Ascetic Garb",
  "Runemastered Bold Sabatons",
  "Runemastered Chieftain Cuirass",
  "Runemastered Closed Helm",
  "Runemastered Deified Crest Shield",
  "Runemastered Destroyer Mitts",
  "Runemastered Featherweight Boots",
  "Runemastered Frayed Shoes",
  "Runemastered Gladiator Armour",
  "Runemastered Goliath Greathelm",
  "Runemastered Lamellar Mail",
  "Runemastered Laminate Buckler",
  "Runemastered Lavish Crown",
  "Runemastered Monument Greaves",
  "Runemastered Reckoner Jacket",
  "Runemastered Reefsteel Greaves",
  "Runemastered Shaded Mask",
]);

describe("PoE2 1.0 official zh-CN coverage ratchets and verified truth anchors", () => {
  it("meets 1.0 CN coverage ratchets across gems, runes, keystones, ascendancies, instills, keywords, bases, uniques, and core craft currencies", () => {
    const hanFoldMap = loadHanFoldMap(DATA_DIR);
    const scriptSets = buildHanScriptSets(hanFoldMap);

    const wegame = WegameRunesGemsDocSchema.parse(readShippedGzJson("wegame_runes_gems.json.gz"));
    const refBundle = Poe2ReferenceBundleDocSchema.parse(
      readShippedGzJson("poe2db_reference.json.gz"),
    );
    const catalog = RuneInstillCatalogDocSchema.parse(
      readShippedGzJson("rune_instill_catalog.json.gz"),
    );
    const enBases = EnBasesDocSchema.parse(readShippedGzJson("poe2_en_bases.json.gz"));
    const craft = CraftL10nDocSchema.parse(readShippedGzJson("poe2_craft_l10n.json.gz"));
    const patch = WegameCnStatPatchDocSchema.parse(
      readShippedGzJson("wegame_cn_stat_patch.json.gz"),
    );
    const treeLua = zlib
      .gunzipSync(fs.readFileSync(path.join(DATA_DIR, "tree_1_0.lua.gz")))
      .toString("utf8");
    const treeNodes = parseTreeNodeSets(treeLua);

    // 1. Gems & Runes CN coverage
    const cnGems = wegame.gems.filter((g) => g[6].trim().length > 0).length;
    assert.ok(
      cnGems === wegame.gems.length && cnGems >= 1_240,
      `Gem zh-CN coverage regressed: ${cnGems}/${wegame.gems.length}`,
    );
    const missingCnRunes = wegame.runes.filter((r) => r[1].trim().length === 0).map((r) => r[0]);
    assert.deepEqual(
      missingCnRunes.sort(),
      [...PENDING_1_0_1_CN_RUNES].sort(),
      `Rune zh-CN missing set drifted (remove translated entries from PENDING_1_0_1_CN_RUNES): ${missingCnRunes.join(", ")}`,
    );
    const cnRunes = wegame.runes.length - missingCnRunes.length;
    assert.ok(cnRunes >= 318, `Rune zh-CN coverage regressed: ${cnRunes}/${wegame.runes.length}`);

    // 2. Tree 1.0 Keystones & Ascendancy Notables covered in poe2db_reference
    const refAscNames = new Set(
      refBundle.entries
        .filter((e) => e.kind === "ascendancy" && (e.nameZh?.trim().length ?? 0) > 0)
        .map((e) => e.name),
    );
    const refKsNames = new Set(
      refBundle.entries
        .filter((e) => e.kind === "keystone" && (e.nameZh?.trim().length ?? 0) > 0)
        .map((e) => e.name),
    );
    const coveredKs = [...treeNodes.keystones].filter((n) => refKsNames.has(n)).length;
    assert.equal(
      coveredKs,
      treeNodes.keystones.size,
      `Keystone zh-CN coverage regressed: ${coveredKs}/${treeNodes.keystones.size}`,
    );
    const coveredAsc = [...treeNodes.ascendancyNotables].filter((n) => refAscNames.has(n)).length;
    assert.ok(
      coveredAsc >= 255 && coveredAsc / treeNodes.ascendancyNotables.size >= 0.98,
      `Ascendancy notable zh-CN coverage regressed: ${coveredAsc}/${treeNodes.ascendancyNotables.size}`,
    );

    // 3. Instill notables, emotions, spirit supports CN coverage
    const missingCnInstills = catalog.instills
      .filter((i) => i.zh_cn.trim().length === 0)
      .map((i) => i.name);
    assert.deepEqual(
      missingCnInstills.sort(),
      [...PENDING_1_0_1_CN_INSTILLS].sort(),
      `Instill zh-CN missing set drifted (remove translated entries from PENDING_1_0_1_CN_INSTILLS): ${missingCnInstills.join(", ")}`,
    );
    const cnInstills = catalog.instills.length - missingCnInstills.length;
    assert.ok(
      cnInstills >= 960,
      `Instill notable zh-CN coverage regressed: ${cnInstills}/${catalog.instills.length}`,
    );
    assert.equal(
      catalog.emotions.filter((e) => e.zh_cn.trim().length > 0).length,
      catalog.emotions.length,
    );
    assert.equal(
      catalog.spirit_supports.filter((s) => s.zh_cn.trim().length > 0).length,
      catalog.spirit_supports.length,
    );

    // 4. Keywords CN coverage
    const kwEntries = refBundle.entries.filter((e) => e.kind === "keyword");
    const cnKw = kwEntries.filter((e) => (e.nameZh?.trim().length ?? 0) > 0).length;
    assert.ok(
      cnKw === kwEntries.length && cnKw >= 899,
      `Keyword zh-CN coverage regressed: ${cnKw}/${kwEntries.length}`,
    );

    // 5. Item bases CN coverage (1,855/1,857 1.0.0 bases + 25 pending-CN 1.0.1 bases)
    const zhByBase = new Map<string, string[]>();
    for (const [zh, en] of Object.entries(craft.zh_to_base)) {
      const list = zhByBase.get(en);
      if (list === undefined) zhByBase.set(en, [zh]);
      else list.push(zh);
    }
    const allBases = Object.keys(enBases);
    let coveredCnBases = 0;
    const uncoveredPending101Bases: string[] = [];
    for (const base of allBases) {
      const patchCn =
        (patch.base_en_to_cn !== undefined && Object.hasOwn(patch.base_en_to_cn, base)
          ? patch.base_en_to_cn[base]
          : undefined) ??
        (patch.static_en_to_cn !== undefined && Object.hasOwn(patch.static_en_to_cn, base)
          ? patch.static_en_to_cn[base]
          : undefined);
      const zhs = zhByBase.get(base) ?? [];
      if (
        (patchCn !== undefined && patchCn.trim().length > 0) ||
        zhs.some((z) => z.trim().length > 0 && !hasStrictTraditionalHan(z, scriptSets))
      ) {
        coveredCnBases += 1;
      } else if (PENDING_1_0_1_CN_BASES.has(base)) {
        uncoveredPending101Bases.push(base);
      }
    }
    assert.deepEqual(
      uncoveredPending101Bases.sort(),
      [...PENDING_1_0_1_CN_BASES].sort(),
      "Pending 1.0.1 CN base allowlist drifted — remove translated entries once published",
    );
    const localizedBaseDenom = allBases.length - uncoveredPending101Bases.length;
    assert.ok(
      coveredCnBases >= 1_855 && coveredCnBases / localizedBaseDenom >= 0.995,
      `Item base zh-CN coverage regressed: ${coveredCnBases}/${localizedBaseDenom}`,
    );

    // 6. Uniques & Core Crafting Currencies/Omens CN coverage + verified anchors
    const cnUniqueEns = new Set<string>();
    for (const [zh, en] of Object.entries(patch.zh_to_unique)) {
      if (!hasStrictTraditionalHan(zh, scriptSets)) {
        cnUniqueEns.add(en);
      }
    }
    assert.ok(
      cnUniqueEns.size >= 420,
      `Unique zh-CN coverage regressed: ${cnUniqueEns.size} < 420`,
    );

    const staticCn = patch.static_en_to_cn ?? {};
    assert.ok(
      Object.keys(staticCn).length >= 380,
      `static_en_to_cn coverage regressed: ${Object.keys(staticCn).length} < 380`,
    );
    const coreCraftAnchors: ReadonlyArray<readonly [string, string]> = [
      ["Omen of Whittling", "消减预兆"],
      ["Omen of Putrefaction", "腐烂预兆"],
      ["Omen of Light", "光明预兆"],
      ["Fracturing Orb", "破溃宝珠"],
      ["Chaos Orb", "混沌石"],
      ["Exalted Orb", "崇高石"],
      ["Orb of Annulment", "剥离石"],
      ["Divine Orb", "神圣石"],
    ];
    for (const [en, expectedCn] of coreCraftAnchors) {
      assert.equal(staticCn[en], expectedCn, `Core craft anchor mismatch for '${en}'`);
    }

    // Verified tri-realm anchors
    assert.equal(patch.zh_to_unique.苍白王谕, "Pale Sovereign's Demand");
    assert.equal(patch.zh_to_unique.蒼白君主的號令, "Pale Sovereign's Demand");
    assert.equal(patch.zh_to_unique.翠绿獠牙, "Greentusk");
    assert.equal(patch.base_en_to_cn?.["Sanctuary Sword"], "庇护之剑");
    assert.equal(
      patch.templates.会跳跃的技能在落地时触发雷鸣冲击,
      "Skills which leap into the air Trigger Thunderous Impact when you land",
    );
    assert.equal(patch.zh_to_unique.狐毛铠, "Foxshade");
    assert.equal(patch.zh_to_unique.狐毛鎧, "Foxshade");
    assert.equal(patch.zh_to_unique.艾佐的诗篇, "Rondel de Ezo");
    assert.equal(patch.zh_to_unique.心脏之指引之掌, "Guiding Palm of the Heart");
    assert.equal(patch.zh_to_unique.眼目之指引之掌, "Guiding Palm of the Eye");
    assert.equal(patch.zh_to_unique.意念之指引之掌, "Guiding Palm of the Mind");
    // Preserve existing collision-safe CN/TW unique split (`阿兹里的蔑视` vs `阿茲里的蔑視`)
    assert.equal(patch.zh_to_unique.阿兹里的蔑视, "Atziri's Contempt");
    assert.equal(patch.zh_to_unique.阿茲里的蔑視, "Atziri's Disdain");
    assert.equal(patch.zh_to_unique.夜临, "Nightfall");

    const gemByEn = new Map(wegame.gems.map((g) => [g[0], g]));
    assert.equal(gemByEn.get("Lundara's Gale")?.[6], "兰拉之飓风");
    assert.equal(gemByEn.get("Lundara's Gale")?.[7], "倫達之風");
    assert.equal(gemByEn.get("Thunderous Impact")?.[6], "雷霆冲击");
    assert.equal(gemByEn.get("Thunderous Impact")?.[7], "雷霆衝擊");
  });
});

describe("PoE2 zh-CN and zh-TW script purity and high-risk Taiwanese blacklist gates", () => {
  it("enforces zero strict-Traditional Han chars and zero high-risk TW blacklist terms across all zh-CN catalogs", () => {
    const scriptSets = buildHanScriptSets(loadHanFoldMap(DATA_DIR));
    const violations: string[] = [];
    // Exact-entry exception for legitimate CN skill gem name (not a TW Omen `之兆`)
    const legitimateCnBlacklistKeys = new Map<string, string>([
      ["wegame_runes_gems:gem.cn::Mantra of Destruction", "毁灭之兆"],
    ]);
    const matchedCnExceptions = new Set<string>();
    // Shrinking exact-match allowlist for 4 reference keywords pinned in SEA E2E `ground-*`
    // goldens or locked `game-store` tests; must be removed once goldens/locked tests refresh.
    const goldenLockedTradRefKeys = new Map<string, string>([
      ["poe2db_reference:keyword::kw_spirit-influenced", "魂靈掌控"],
      ["poe2db_reference:keyword::kw_spirit_of_the_owl", "貓頭鷹之魂"],
      ["poe2db_reference:keyword::kw_crimson_assault", "緋紅突擊"],
      ["poe2db_reference:keyword::kw_hollow_palm_technique", "空掌之術"],
    ]);
    const matchedGoldenLockedTradRefs = new Set<string>();

    const checkCnValue = (source: string, key: string, value: string): void => {
      const exKey = `${source}::${key}`;
      const tradHits = findStrictTraditionalChars(value, scriptSets);
      if (tradHits.length > 0) {
        if (goldenLockedTradRefKeys.get(exKey) === value) {
          matchedGoldenLockedTradRefs.add(exKey);
        } else {
          violations.push(
            `${source}['${key}']=${value} contains strict-Traditional: ${tradHits.join("")}`,
          );
        }
      }
      const blHits = findBlacklistHits(value);
      if (blHits.length > 0) {
        if (legitimateCnBlacklistKeys.get(exKey) === value) {
          matchedCnExceptions.add(exKey);
          return;
        }
        violations.push(`${source}['${key}']=${value} hits TW blacklist: ${blHits.join(",")}`);
      }
    };

    const refBundle = Poe2ReferenceBundleDocSchema.parse(
      readShippedGzJson("poe2db_reference.json.gz"),
    );
    for (const entry of refBundle.entries) {
      if (entry.nameZh !== undefined) {
        checkCnValue(`poe2db_reference:${entry.kind}`, entry.slug, entry.nameZh);
      }
    }

    const wegame = WegameRunesGemsDocSchema.parse(readShippedGzJson("wegame_runes_gems.json.gz"));
    for (const row of wegame.gems) {
      checkCnValue("wegame_runes_gems:gem.cn", row[0], row[6]);
    }
    for (const row of wegame.runes) {
      checkCnValue("wegame_runes_gems:rune.cn", row[0], row[1]);
    }

    const catalog = RuneInstillCatalogDocSchema.parse(
      readShippedGzJson("rune_instill_catalog.json.gz"),
    );
    for (const r of catalog.runes) checkCnValue("rune_instill_catalog:rune.cn", r.name, r.zh_cn);
    for (const e of catalog.emotions) {
      checkCnValue("rune_instill_catalog:emotion.cn", e.live_name, e.zh_cn);
    }
    for (const i of catalog.instills) {
      checkCnValue("rune_instill_catalog:instill.cn", i.name, i.zh_cn);
    }
    for (const s of catalog.spirit_supports) {
      checkCnValue("rune_instill_catalog:spirit_support.cn", s.name, s.zh_cn);
    }

    const patch = WegameCnStatPatchDocSchema.parse(
      readShippedGzJson("wegame_cn_stat_patch.json.gz"),
    );
    for (const [en, cn] of Object.entries(patch.static_en_to_cn ?? {})) {
      checkCnValue("wegame_cn_stat_patch:static_en_to_cn", en, cn);
    }
    for (const [en, cn] of Object.entries(patch.base_en_to_cn ?? {})) {
      checkCnValue("wegame_cn_stat_patch:base_en_to_cn", en, cn);
    }

    assert.deepEqual(
      violations.slice(0, 20),
      [],
      `Found ${violations.length} zh-CN purity/blacklist violations:\n${violations.slice(0, 20).join("\n")}`,
    );
    assert.equal(
      matchedCnExceptions.size,
      legitimateCnBlacklistKeys.size,
      "Stale legitimateCnBlacklistKeys entry detected",
    );
    assert.equal(
      matchedGoldenLockedTradRefs.size,
      goldenLockedTradRefKeys.size,
      "Stale goldenLockedTradRefKeys entry detected — remove retired transitional entry",
    );
  });

  it("enforces zero strict-Simplified Han contamination across all zh-TW fields in wegame_runes_gems and rune_instill_catalog", () => {
    const scriptSets = buildHanScriptSets(loadHanFoldMap(DATA_DIR));
    const violations: string[] = [];

    const checkTwValue = (source: string, key: string, value: string): void => {
      const simpHits = findStrictSimplifiedChars(value, scriptSets);
      if (simpHits.length > 0) {
        violations.push(
          `${source}['${key}']=${value} contains strict-Simplified: ${simpHits.join("")}`,
        );
      }
    };

    const wegame = WegameRunesGemsDocSchema.parse(readShippedGzJson("wegame_runes_gems.json.gz"));
    for (const row of wegame.gems) {
      checkTwValue("wegame_runes_gems:gem.tw", row[0], row[7]);
    }
    for (const row of wegame.runes) {
      checkTwValue("wegame_runes_gems:rune.tw", row[0], row[2]);
    }

    const catalog = RuneInstillCatalogDocSchema.parse(
      readShippedGzJson("rune_instill_catalog.json.gz"),
    );
    for (const r of catalog.runes) checkTwValue("rune_instill_catalog:rune.tw", r.name, r.zh_tw);
    for (const e of catalog.emotions) {
      checkTwValue("rune_instill_catalog:emotion.tw", e.live_name, e.zh_tw);
    }

    assert.deepEqual(
      violations.slice(0, 20),
      [],
      `Found ${violations.length} zh-TW simplified-char contamination violations:\n${violations.slice(0, 20).join("\n")}`,
    );
  });

  it("blocks high-risk Taiwanese blacklist leaks in non-TW source code with a strict shrinking exact-match allowlist", () => {
    const srcFiles: string[] = [];
    for (const topDir of ["packages", "apps"]) {
      const absTop = path.join(POE2_ROOT, topDir);
      if (!fs.existsSync(absTop)) continue;
      for (const pkgEntry of fs.readdirSync(absTop, { withFileTypes: true })) {
        if (!pkgEntry.isDirectory()) continue;
        collectTsFiles(path.join(absTop, pkgEntry.name, "src"), srcFiles);
      }
    }
    assert.ok(
      srcFiles.length >= 50,
      `Expected >=50 workspace source files, got ${srcFiles.length}`,
    );

    const allowlistHits = new Map<number, number>();
    const unexpectedHits: string[] = [];

    for (const absFile of srcFiles.sort()) {
      const relPath = path.relative(POE2_ROOT, absFile).split(path.sep).join("/");
      const lines = fs.readFileSync(absFile, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? "";
        const matchedTokens = findBlacklistHits(line);
        for (const token of matchedTokens) {
          let matchedIdx = -1;
          for (let a = 0; a < SOURCE_BLACKLIST_ALLOWLIST.length; a += 1) {
            const rule = SOURCE_BLACKLIST_ALLOWLIST[a];
            if (
              rule !== undefined &&
              rule.relPath === relPath &&
              rule.token === token &&
              line.includes(rule.exactSubstring)
            ) {
              matchedIdx = a;
              break;
            }
          }
          if (matchedIdx >= 0) {
            allowlistHits.set(matchedIdx, (allowlistHits.get(matchedIdx) ?? 0) + 1);
          } else {
            unexpectedHits.push(`${relPath}:${i + 1} [${token}] ${line.trim()}`);
          }
        }
      }
    }

    assert.deepEqual(
      unexpectedHits,
      [],
      `Found ${unexpectedHits.length} unallowlisted high-risk TW blacklist leak(s) in source:\n${unexpectedHits.join("\n")}`,
    );

    // Enforce shrinking ratchet: every allowlist entry must match its exact expected count.
    const countMismatches: string[] = [];
    for (let a = 0; a < SOURCE_BLACKLIST_ALLOWLIST.length; a += 1) {
      const rule = SOURCE_BLACKLIST_ALLOWLIST[a];
      if (rule === undefined) continue;
      const actual = allowlistHits.get(a) ?? 0;
      if (actual !== rule.expectedCount) {
        countMismatches.push(
          `${rule.relPath} [${rule.token}] expected=${rule.expectedCount} actual=${actual} (${rule.reason})`,
        );
      }
    }
    assert.deepEqual(
      countMismatches,
      [],
      `Shrinking allowlist mismatch (remove retired entries or investigate unexpected duplication):\n${countMismatches.join("\n")}`,
    );
  });

  it("keeps Han script detector prototype-safe and accurate on dual-script edge cases", () => {
    const scriptSets = buildHanScriptSets(loadHanFoldMap(DATA_DIR));
    // Strict Traditional detected in CN
    assert.equal(hasStrictTraditionalHan("物理傷害", scriptSets), true);
    assert.equal(hasStrictTraditionalHan("撲殺", scriptSets), true);
    assert.equal(hasStrictTraditionalHan("蒼白君主的號令", scriptSets), true);
    // Authentic CN with dual-script `覆` is NOT falsely flagged
    assert.equal(hasStrictTraditionalHan("冰屑覆盖", scriptSets), false);
    assert.equal(hasStrictTraditionalHan("覆颜面具", scriptSets), false);
    assert.equal(hasStrictTraditionalHan("苍白王谕", scriptSets), false);
    // Strict Simplified detected in TW
    assert.equal(hasStrictSimplifiedHan("雷霆衝击", scriptSets), true);
    assert.equal(hasStrictSimplifiedHan("倫達之风", scriptSets), true);
    assert.equal(hasStrictSimplifiedHan("艾特瑪哈的撤退灵魂核心", scriptSets), true);
    // Authentic TW with dual-script chars (`制`/`里`/`冬`/`旋`/`兹`) is NOT falsely flagged
    assert.equal(hasStrictSimplifiedHan("遠古控制符文", scriptSets), false);
    assert.equal(hasStrictSimplifiedHan("阿茲里的奉獻靈魂核心", scriptSets), false);
    assert.equal(hasStrictSimplifiedHan("赤炎利劍．魯兹安", scriptSets), false);
    assert.equal(hasStrictSimplifiedHan("雷霆衝擊", scriptSets), false);
    assert.equal(hasStrictSimplifiedHan("倫達之風", scriptSets), false);
    // Prototype keys never crash or pollute
    assert.equal(hasStrictTraditionalHan("constructor __proto__ toString", scriptSets), false);
    assert.equal(hasStrictSimplifiedHan("constructor __proto__ toString", scriptSets), false);

    // Compact CN patch traditional-char set reuses han_script.ts and excludes dual-script `覆`
    const compactTradChars = loadTraditionalHanCharSet(DATA_DIR);
    assert.equal(compactTradChars.has("覆"), false);
    assert.equal(compactTradChars.has("鎧"), true);
  });

  it("rejects cross-script candidates unconditionally even when target CN/TW slots are empty", () => {
    const hanFoldMap = loadHanFoldMap(DATA_DIR);
    const emptySlotWegame = WegameRunesGemsDocSchema.parse({
      version: "1.0.0",
      source: "test",
      bases: ["Heavy Belt"],
      runes: [["Storm Rune", "", ""]],
      gems: [["Spark", 0, "Metadata/Items/Gems/Spark", "SparkPlayer", "", 0, "", ""]],
    });

    const overlayRes = applyPoe2dbOverlayToWegameRunesGems(emptySlotWegame, {
      gemsCn: new Map([["spark", "電球"]]),
      gemsTw: new Map([["spark", "电球"]]),
      runesCn: new Map([["storm_rune", "風暴符文"]]),
      runesTw: new Map([["storm_rune", "风暴符文"]]),
      hanFoldMap,
    });
    assert.equal(overlayRes.doc.gems[0]?.[6], "");
    assert.equal(overlayRes.doc.gems[0]?.[7], "");
    assert.equal(overlayRes.doc.runes[0]?.[1], "");
    assert.equal(overlayRes.doc.runes[0]?.[2], "");
    assert.equal(overlayRes.stats.gemsAfterEmptyCn, 1);
    assert.equal(overlayRes.stats.gemsAfterEmptyTw, 1);
    assert.equal(overlayRes.stats.runesAfterEmptyCn, 1);
    assert.equal(overlayRes.stats.runesAfterEmptyTw, 1);

    const absorbRes = absorbWegameRunesGems(
      emptySlotWegame,
      ["Heavy Belt"],
      {
        cnGems: { Spark: "電球" },
        twGems: { Spark: "电球" },
        cnItems: { "Storm Rune": "風暴符文" },
        twItems: { "Storm Rune": "风暴符文" },
        cnPassives: {},
        twPassives: {},
        cnStats: {},
        twStats: {},
        twStatsById: {},
      },
      hanFoldMap,
      "1.0.0",
    );
    assert.equal(absorbRes.doc.gems[0]?.[6], "");
    assert.equal(absorbRes.doc.gems[0]?.[7], "");
    assert.equal(absorbRes.doc.runes[0]?.[1], "");
    assert.equal(absorbRes.doc.runes[0]?.[2], "");
    assert.equal(absorbRes.stats.gemsEmptyCnAfter, 1);
    assert.equal(absorbRes.stats.gemsEmptyTwAfter, 1);

    const emptyRefBundle = Poe2ReferenceBundleDocSchema.parse({
      schemaVersion: 1,
      patch: "1.0.0",
      entries: [
        {
          kind: "keyword",
          slug: "kw_culling_strike",
          name: "Culling Strike",
          summary: "Kills low life enemies.",
          source: "poe2db_1_0",
        },
      ],
    });
    const refRes = applyPoe2dbOverlayToReferenceBundle(emptyRefBundle, {
      keywordCn: new Map([["culling_strike", "撲殺"]]),
      ascendancyCn: new Map(),
      keystoneCn: new Map(),
      uniqueCn: new Map(),
      hanFoldMap,
    });
    assert.equal(refRes.bundle.entries[0]?.nameZh, undefined);
    assert.equal(refRes.stats.afterMissingZh, 1);
  });

  it("drops stale base_en_to_cn when minimal overlay becomes empty and strips prototype keys", () => {
    const hanFoldMap = loadHanFoldMap(DATA_DIR);
    const craft = CraftL10nDocSchema.parse({
      version: "1.0.0",
      source: "test",
      base_to_slug: { "Heavy Belt": "Belts" },
      zh_to_base: { 重革腰带: "Heavy Belt" },
      zh_stat_templates: {},
    });
    const patch = WegameCnStatPatchDocSchema.parse({
      schema_version: 1,
      source: "test",
      patch: "1.0.0",
      max_placeholders: 1,
      stat_count: 0,
      multiline_count: 0,
      rejected_multi_hash_count: 0,
      templates: {},
      zh_to_unique: { 猎首: "Headhunter" },
      base_en_to_cn: { "Heavy Belt": "重革腰带" },
    });
    const res = applyPoe2dbOverlayToCraftAndPatch({
      enBases: { "Heavy Belt": "Belts" },
      craft,
      patch,
      baseCnBySlugKey: new Map([["__proto__", "污染"]]),
      uniqueCnBySlugKey: new Map(),
      hanFoldMap,
      absDataDir: DATA_DIR,
    });
    assert.equal(res.patch.base_en_to_cn, undefined);
    assert.equal(Object.hasOwn(res.craft.zh_to_base, "__proto__"), false);
  });

  it("fails closed when a required PoE2DB index page silently redirects to another locale", async () => {
    await assert.rejects(async () => {
      await syncPoe2dbL10n({
        dataDir: DATA_DIR,
        dryRun: true,
        fetchHtml: async (url) => {
          const html = '<a href="Skill_Gems">測試</a>';
          return {
            url,
            finalUrl: url.replace("/cn/", "/tw/"),
            status: 200,
            html,
            bytes: Buffer.byteLength(html, "utf8"),
          };
        },
      });
    }, /redirected outside \/cn\//i);
  });
});
