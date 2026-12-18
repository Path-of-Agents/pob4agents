// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveDefaultTrade2MetaDir } from "../src/assets/trade2_meta_dirs.js";
import {
  buildTriRealmTabletRelicDict,
  buildZhToBaseOverlay,
  formatBaseForRealm,
  getOneUseUniqueTablets,
  resolveTabletOrRelicBase,
  resolveTabletUnique,
  TRI_REALM_TABLET_RELIC_DICT,
} from "../src/common/tablet_relic_dict.js";
import { runRegenerateCli, runRegeneratePipeline } from "../src/regenerate.js";
import {
  parseWithSchema,
  SchemaValidationError,
  TriRealmTabletRelicDictSchema,
} from "../src/schemas.js";
import { loadSnapshotBundles } from "../src/trade2/fingerprint.js";
import {
  buildBilingualBaseIndex,
  buildCrossRealmStatMap,
  formatMissingTranslationReportMd,
} from "../src/trade2/localization.js";
import {
  buildSchemaFingerprintsFile,
  formatVersionDiffMarkdown,
  generateVersionDiffReport,
  readSchemaFingerprintsFile,
  verifySchemaFingerprints,
} from "../src/trade2/schema_fingerprints.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const TOOL_ROOT = path.resolve(TEST_DIR, "..");
const FIXTURES_ROOT = TOOL_ROOT.endsWith(`${path.sep}dist`)
  ? path.resolve(TOOL_ROOT, "../fixtures")
  : path.resolve(TOOL_ROOT, "fixtures");
const BASE_META_DIR = resolveDefaultTrade2MetaDir();
const BASELINE_FP_PATH = path.join(FIXTURES_ROOT, "schema_fingerprints.json");

describe("#34-B6 Native Tri-Realm Tablet & Relic Base Dictionary", () => {
  it("covers all 8 Map Device Tablet bases across INTL/TW/CN and matches Trade2 fixtures", () => {
    const dict = buildTriRealmTabletRelicDict();
    assert.equal(dict.buyoutStatusLock, "securable");
    assert.equal(dict.usesPseudoStat, "pseudo.pseudo_number_of_uses_remaining");
    assert.equal(dict.tabletBases.length, 8);

    const bundles = loadSnapshotBundles(BASE_META_DIR);
    const intlTypes = new Set(
      bundles.intl.items.result.flatMap((g) =>
        g.entries.filter((e) => !e.flags?.unique).map((e) => e.type),
      ),
    );
    const twTypes = new Set(
      bundles.tw.items.result.flatMap((g) =>
        g.entries.filter((e) => !e.flags?.unique).map((e) => e.type),
      ),
    );
    const cnTypes = new Set(
      bundles.cn.items.result.flatMap((g) =>
        g.entries.filter((e) => !e.flags?.unique).map((e) => e.type),
      ),
    );

    for (const base of dict.tabletBases) {
      assert.ok(intlTypes.has(base.realmNames.intl), `missing INTL base ${base.realmNames.intl}`);
      assert.ok(twTypes.has(base.realmNames.tw), `missing TW base ${base.realmNames.tw}`);
      assert.ok(cnTypes.has(base.realmNames.cn), `missing CN base ${base.realmNames.cn}`);
      assert.equal(formatBaseForRealm(base.canonicalEn, "intl"), base.realmNames.intl);
      assert.equal(formatBaseForRealm(base.canonicalEn, "tw"), base.realmNames.tw);
      assert.equal(formatBaseForRealm(base.canonicalEn, "cn"), base.realmNames.cn);
    }

    // #34-B6 regression: CN Ritual Tablet must resolve cleanly instead of POE2-UNKNOWN-BASE
    const cnRitual = resolveTabletOrRelicBase("驱灵仪式石板");
    assert.ok(cnRitual !== null);
    assert.equal(cnRitual.kind, "tablet");
    assert.equal(cnRitual.canonicalEn, "Ritual Tablet");
    assert.equal(cnRitual.slug, "Ritual_Tablet");
    assert.equal(cnRitual.matchedRealm, "cn");

    const legacyBreach = resolveTabletOrRelicBase("Breach Precursor Tablet");
    assert.equal(legacyBreach?.canonicalEn, "Breach Tablet");
    assert.equal(legacyBreach?.matchedRealm, "alias");
  });

  it("covers all 10 Tablet uniques and flags the exact 4 native 1-use full-charge uniques", () => {
    assert.equal(TRI_REALM_TABLET_RELIC_DICT.tabletUniques.length, 10);
    const oneUse = getOneUseUniqueTablets();
    assert.equal(oneUse.length, 4);
    assert.deepEqual(oneUse.map((u) => u.canonicalEn).sort(), [
      "Mastered Domain",
      "The Grand Project",
      "Unforeseen Consequences",
      "Visions of Paradise",
    ]);
    for (const u of oneUse) {
      assert.equal(u.usesMax, 1);
      assert.equal(u.minUsesTradeFilter, 1);
      assert.equal(u.isOneUseFullCharge, true);
    }

    const tenUse = TRI_REALM_TABLET_RELIC_DICT.tabletUniques.filter((u) => !u.isOneUseFullCharge);
    assert.equal(tenUse.length, 6);
    for (const u of tenUse) {
      assert.equal(u.usesMax, 10);
      assert.equal(u.minUsesTradeFilter, 10);
    }

    // Tri-realm unique lookup
    assert.equal(resolveTabletUnique("疆域主宰")?.canonicalEn, "Mastered Domain");
    assert.equal(resolveTabletUnique("偉大計劃")?.minUsesTradeFilter, 1);
    assert.equal(resolveTabletUnique("围困瓦尔克拉斯")?.reverseBetterRoll, true);
  });

  it("covers all 7 Sekhema Relic bases and emits complete zh_to_base overlay", () => {
    assert.equal(TRI_REALM_TABLET_RELIC_DICT.relicBases.length, 7);
    const urn = resolveTabletOrRelicBase("壶瓮遗物");
    assert.equal(urn?.kind, "relic");
    assert.equal(urn?.canonicalEn, "Urn Relic");
    assert.equal(urn?.slug, "Urn_Relic");

    const cofferTw = resolveTabletOrRelicBase("寶箱聖物");
    assert.equal(cofferTw?.canonicalEn, "Coffer Relic");
    assert.equal(cofferTw?.matchedRealm, "tw");

    const incenseAlias = resolveTabletOrRelicBase("香炉圣物");
    assert.equal(incenseAlias?.canonicalEn, "Incense Relic");

    const overlay = new Map(Object.entries(buildZhToBaseOverlay()));
    assert.equal(overlay.get("驱灵仪式石板"), "Ritual Tablet");
    assert.equal(overlay.get("裂痕碑牌"), "Breach Tablet");
    assert.equal(overlay.get("古甕聖物"), "Urn Relic");
    assert.equal(overlay.get("熏香遗物"), "Incense Relic");
  });

  it("accepts variable-length tablet/relic dictionaries for 1.0 evolution and still rejects empty lists", () => {
    const baseDict = buildTriRealmTabletRelicDict();
    const firstBase = baseDict.tabletBases[0];
    const firstUnique = baseDict.tabletUniques[0];
    const firstOneUse = baseDict.oneUseUniqueNames[0];
    const firstRelic = baseDict.relicBases[0];
    assert.ok(firstBase !== undefined);
    assert.ok(firstUnique !== undefined);
    assert.ok(firstOneUse !== undefined);
    assert.ok(firstRelic !== undefined);

    const shrunk = parseWithSchema(
      TriRealmTabletRelicDictSchema,
      {
        ...baseDict,
        tabletBases: [firstBase],
        tabletUniques: [firstUnique],
        oneUseUniqueNames: [firstOneUse],
        relicBases: [firstRelic],
      },
      "TriRealmTabletRelicDict.shrunk",
    );
    assert.equal(shrunk.tabletBases.length, 1);
    assert.equal(shrunk.tabletUniques.length, 1);
    assert.equal(shrunk.oneUseUniqueNames.length, 1);
    assert.equal(shrunk.relicBases.length, 1);

    const expanded = parseWithSchema(
      TriRealmTabletRelicDictSchema,
      {
        ...baseDict,
        tabletBases: [
          ...baseDict.tabletBases,
          {
            canonicalEn: "Incursion Tablet",
            slug: "Incursion_Tablet",
            itemClassId: "map.tablet",
            implicitStatId: "implicit.stat_9999999999",
            baseUsesMax: 10,
            realmNames: { intl: "Incursion Tablet", tw: "穿越碑牌", cn: "穿越石板" },
            legacyAliases: ["Incursion Precursor Tablet"],
          },
        ],
        tabletUniques: [
          ...baseDict.tabletUniques,
          {
            canonicalEn: "Chronicle of Vaal",
            canonicalBase: "Incursion Tablet",
            usesMax: 1,
            isOneUseFullCharge: true,
            minUsesTradeFilter: 1,
            reverseBetterRoll: false,
            realmNames: { intl: "Chronicle of Vaal", tw: "瓦爾編年史", cn: "瓦尔编年史" },
            riskNote: "Synthetic 1.0 one-use unique tablet sample.",
          },
        ],
        oneUseUniqueNames: [...baseDict.oneUseUniqueNames, "Chronicle of Vaal"],
        relicBases: [
          ...baseDict.relicBases,
          {
            canonicalEn: "Brazier Relic",
            slug: "Brazier_Relic",
            itemClassId: "sanctum.relic",
            width: 2,
            height: 2,
            sizeCategory: "large",
            realmNames: { intl: "Brazier Relic", tw: "火盆聖物", cn: "火盆遗物" },
            aliases: ["火盆圣物"],
          },
        ],
      },
      "TriRealmTabletRelicDict.expanded",
    );
    assert.equal(expanded.tabletBases.length, 9);
    assert.equal(expanded.tabletUniques.length, 11);
    assert.equal(expanded.oneUseUniqueNames.length, 5);
    assert.equal(expanded.relicBases.length, 8);

    assert.throws(
      () =>
        parseWithSchema(
          TriRealmTabletRelicDictSchema,
          { ...baseDict, tabletBases: [] },
          "TriRealmTabletRelicDict.empty",
        ),
      SchemaValidationError,
    );
    assert.throws(
      () =>
        parseWithSchema(
          TriRealmTabletRelicDictSchema,
          { ...baseDict, relicBases: [] },
          "TriRealmTabletRelicDict.emptyRelics",
        ),
      SchemaValidationError,
    );
  });
});

describe("Cross-realm stat_id localization & 1.0 English fallback report", () => {
  it("maps tri-realm stat_ids with automatic English fallback and missing-translation report", () => {
    const bundles = loadSnapshotBundles(BASE_META_DIR);
    const statMap = buildCrossRealmStatMap(bundles, "1.0.0-rc1");

    assert.ok(statMap.totalStats > 0);
    assert.ok(statMap.twCoveragePct <= 100 && statMap.cnCoveragePct <= 100);

    // Every entry with fallback must strictly populate English fallback text
    for (const entry of statMap.entries) {
      if (entry.twFallback) {
        assert.equal(entry.tw, entry.intl);
      }
      if (entry.cnFallback) {
        assert.equal(entry.cn, entry.intl);
      }
    }

    const md = formatMissingTranslationReportMd(statMap);
    assert.ok(md.includes("# PoE2 1.0.0-rc1 Missing Translation Report"));

    // Synthetic partial-translation verification
    const partial = buildCrossRealmStatMap(
      {
        intl: {
          realm: "intl",
          leagues: { result: [{ id: "Standard" }] },
          items: { result: [] },
          stats: {
            result: [
              {
                id: "explicit",
                label: "Explicit",
                entries: [
                  { id: "explicit.stat_1", text: "#% increased Pack Size", type: "explicit" },
                  { id: "explicit.stat_2", text: "Area contains an Act 6 Boss", type: "explicit" },
                ],
              },
            ],
          },
        },
        tw: {
          realm: "tw",
          leagues: { result: [{ id: "Standard" }] },
          items: { result: [] },
          stats: {
            result: [
              {
                id: "explicit",
                label: "Explicit",
                entries: [{ id: "explicit.stat_1", text: "怪物群大小增加 #%", type: "explicit" }],
              },
            ],
          },
        },
        cn: {
          realm: "cn",
          leagues: { result: [{ id: "Standard" }] },
          items: { result: [] },
          stats: { result: [] },
        },
      },
      "1.0.0",
    );

    assert.equal(partial.totalStats, 2);
    assert.equal(partial.twTranslatedCount, 1);
    assert.equal(partial.cnTranslatedCount, 0);
    assert.equal(partial.missingTranslations.length, 2);
    const stat2 = partial.entries.find((e) => e.statId === "explicit.stat_2");
    assert.equal(stat2?.tw, "Area contains an Act 6 Boss");
    assert.equal(stat2?.twFallback, true);
    assert.equal(stat2?.cn, "Area contains an Act 6 Boss");
    assert.equal(stat2?.cnFallback, true);

    const baseIndex = buildBilingualBaseIndex(
      [{ name: "Warmonger Bow", type: "Bow", baseSlug: "Bows", tags: ["bow"] }],
      { "Warmonger Bow": "战争贩子弓" },
      {},
    );
    const zhMap = new Map(Object.entries(baseIndex.zhToBase));
    assert.equal(baseIndex.baseToSlug["Ritual Tablet"], "Ritual_Tablet");
    assert.equal(zhMap.get("驱灵仪式石板"), "Ritual Tablet");
    assert.equal(zhMap.get("战争贩子弓"), "Warmonger Bow");
    assert.deepEqual(baseIndex.missingBaseTranslations, [
      { canonicalEn: "Warmonger Bow", missingRealms: ["tw"] },
    ]);
  });
});

describe("schema_fingerprints.json fail-closed verification & version diff report", () => {
  it("verifies committed baseline schema_fingerprints.json passes cleanly", () => {
    assert.ok(
      fs.existsSync(BASELINE_FP_PATH),
      "committed baseline schema_fingerprints.json exists",
    );
    const baseline = readSchemaFingerprintsFile(BASELINE_FP_PATH);
    const res = runRegeneratePipeline({
      metaDir: BASE_META_DIR,
      baselineFingerprintsPath: BASELINE_FP_PATH,
      poe2Patch: "1.0.0",
    });
    assert.equal(res.ok, true);
    assert.equal(res.fingerprintCheck?.ok, true);
    assert.equal(res.fingerprintCheck?.breakingViolations.length, 0);
    assert.equal(baseline.tables.tablet_bases?.rowCount, 8);
    assert.equal(baseline.tables.tablet_uniques?.rowCount, 10);
    assert.equal(baseline.tables.relic_bases?.rowCount, 7);

    assert.equal(
      runRegenerateCli(["--meta-dir", BASE_META_DIR, "--baseline-fp", BASELINE_FP_PATH]),
      0,
    );
  });

  it("fails closed on 1.0 structural breaks (missing table, column removal, type change, row drop)", () => {
    const baseline = buildSchemaFingerprintsFile(
      [
        {
          tableName: "quests",
          keyField: "id",
          minExpectedRows: 2,
          rows: [
            { id: "q1", act: 1, area: "Clearfell", reward: "+10 Cold" },
            { id: "q2", act: 5, area: "Spire", reward: "+30 Spirit" },
            { id: "q3", act: 6, area: "Citadel", reward: "+2 Passives" },
          ],
        },
        {
          tableName: "tablets",
          keyField: "id",
          minExpectedRows: 2,
          rows: [
            { id: "t1", usesMax: 10 },
            { id: "t2", usesMax: 1 },
          ],
        },
      ],
      "0.5.5",
    );

    const brokenCandidate = buildSchemaFingerprintsFile(
      [
        {
          tableName: "quests",
          keyField: "id",
          rows: [
            { id: "q1", act: "Act 1", extraField: true }, // type changed (number->string), area & reward removed, row drop 3->1
          ],
        },
        // tablets table missing!
      ],
      "1.0.0",
    );

    const check = verifySchemaFingerprints(baseline, brokenCandidate);
    assert.equal(check.ok, false);
    const kinds = new Set(check.breakingViolations.map((v) => v.kind));
    assert.ok(kinds.has("MISSING_TABLE"));
    assert.ok(kinds.has("ROW_COUNT_DROP"));
    assert.ok(kinds.has("REMOVED_COLUMN"));
    assert.ok(kinds.has("COLUMN_TYPE_CHANGED"));
    assert.ok(check.warnings.some((w) => w.kind === "ADDED_COLUMN"));

    // Non-breaking additive evolution passes with warnings only
    const additiveCandidate = buildSchemaFingerprintsFile(
      [
        {
          tableName: "quests",
          keyField: "id",
          rows: [
            { id: "q1", act: 1, area: "Clearfell", reward: "+10 Cold", seasonTag: "1.0" },
            { id: "q2", act: 5, area: "Spire", reward: "+30 Spirit", seasonTag: "1.0" },
            { id: "q3", act: 6, area: "Citadel", reward: "+2 Passives", seasonTag: "1.0" },
          ],
        },
        {
          tableName: "tablets",
          keyField: "id",
          rows: [
            { id: "t1", usesMax: 10 },
            { id: "t2", usesMax: 1 },
          ],
        },
      ],
      "1.0.0",
    );
    const addCheck = verifySchemaFingerprints(baseline, additiveCandidate);
    assert.equal(addCheck.ok, true);
    assert.equal(addCheck.breakingViolations.length, 0);
    assert.ok(addCheck.warnings.some((w) => w.kind === "ADDED_COLUMN"));
  });

  it("generates version diff reports (JSON + Markdown) and fails closed on malformed Trade2 JSON", () => {
    const diff = generateVersionDiffReport(
      [
        {
          tableName: "spectres",
          keyField: "id",
          minExpectedRows: 2,
          rows: [
            { id: "s1", name: "Quadrilla", spiritCost: 55 },
            { id: "s2", name: "Vaal Guard", spiritCost: 50 },
          ],
        },
      ],
      [
        {
          tableName: "spectres",
          keyField: "id",
          rows: [
            { id: "s1", name: "Quadrilla", spiritCost: 60 },
            { id: "s3", name: "Act 6 Hound", spiritCost: 45 },
          ],
        },
      ],
      "0.5.5",
      "1.0.0",
      4,
    );

    assert.equal(diff.hasBreakingChanges, false);
    assert.equal(diff.hasDrift, true);
    assert.equal(diff.missingTranslationsCount, 4);
    assert.deepEqual(diff.tables[0]?.addedKeys, ["s3"]);
    assert.deepEqual(diff.tables[0]?.removedKeys, ["s2"]);
    assert.deepEqual(diff.tables[0]?.modifiedKeys, ["s1"]);

    const md = formatVersionDiffMarkdown(diff);
    assert.ok(md.includes("# PoE2 Data Pipeline Diff (0.5.5 -> 1.0.0)"));
    assert.ok(md.includes("| `spectres` | 2 -> 2 | +1 | -1 | ~1 | 0 |"));

    const tmpBad = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-bad-meta-"));
    try {
      fs.writeFileSync(
        path.join(tmpBad, "intl_leagues.json"),
        `{"result": "not-an-array"}`,
        "utf8",
      );
      fs.writeFileSync(path.join(tmpBad, "intl_items.json"), `{"result": []}`, "utf8");
      fs.writeFileSync(path.join(tmpBad, "intl_stats.json"), `{"result": []}`, "utf8");
      assert.throws(() => loadSnapshotBundles(tmpBad), SchemaValidationError);
    } finally {
      fs.rmSync(tmpBad, { recursive: true, force: true });
    }
  });
});
