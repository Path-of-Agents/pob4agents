// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveDefaultSsotDataDir } from "../src/assets/emit_ssot.js";
import { resolveDefaultTrade2MetaDir } from "../src/assets/trade2_meta_dirs.js";
import {
  type LiveCurrencyCatalog,
  verifyLiveCurrencyCatalog,
  verifyLiveCurrencyCatalogOffline,
} from "../src/audit_live_currencies.js";
import { loadSnapshotBundles } from "../src/trade2/fingerprint.js";
import {
  detectTrade2MetaDegradation,
  PENDING_REFRESH_STAT_IDS,
  validateSnapshotKeepIdsContract,
  validateTrade2MetaContracts,
} from "../src/trade2/meta_contracts.js";
import type { RealmMetadataBundle, Trade2Realm, Trade2StatsDoc } from "../src/types.js";

function withPendingStats(
  bundles: Readonly<Record<Trade2Realm, RealmMetadataBundle>>,
): Record<Trade2Realm, RealmMetadataBundle> {
  const localized: Readonly<Record<Trade2Realm, readonly [string, string]>> = {
    intl: ["# Unrevealed Modifiers", "Fires Trarthan Cannon"],
    tw: ["# 個未揭露的詞綴", "發射特拉贊加農砲"],
    cn: ["# 个未揭露的词缀", "发射特拉赞加农炮"],
  };
  const augment = (realm: Trade2Realm): RealmMetadataBundle => {
    const src = bundles[realm];
    const [unrevText, cannonText] = localized[realm];
    const stats: Trade2StatsDoc = {
      result: src.stats.result.map((g) => {
        if (g.id === "pseudo") {
          return {
            ...g,
            entries: [
              ...g.entries,
              { id: "pseudo.pseudo_number_of_unrevealed_mods", text: unrevText, type: "pseudo" },
            ],
          };
        }
        if (g.id === "implicit") {
          return {
            ...g,
            entries: [
              ...g.entries,
              { id: "implicit.stat_3663551379", text: cannonText, type: "implicit" },
            ],
          };
        }
        return g;
      }),
    };
    return { ...src, stats };
  };
  return { intl: augment("intl"), tw: augment("tw"), cn: augment("cn") };
}

function dropStatId(bundle: RealmMetadataBundle, dropId: string): RealmMetadataBundle {
  return {
    ...bundle,
    stats: {
      result: bundle.stats.result.map((g) => ({
        ...g,
        entries: g.entries.filter((e) => e.id !== dropId),
      })),
    },
  };
}

describe("Trade2 metadata auto-contracts", () => {
  it("keeps pseudo_number_of_unrevealed_mods and implicit.stat_3663551379 in snapshot.ts", () => {
    const violations = validateSnapshotKeepIdsContract();
    assert.deepEqual(violations, []);
  });

  it("validates committed offline Trade2 snapshots across pre-refresh and post-refresh states", () => {
    const committed = loadSnapshotBundles(resolveDefaultTrade2MetaDir());
    const base = validateTrade2MetaContracts(committed, { requirePendingRefreshIds: false });
    assert.equal(base.ok, true, `unexpected violations: ${base.violations.join("; ")}`);
    assert.ok(base.crossRealmCoverage.cn >= 0.9);
    assert.ok(base.crossRealmCoverage.tw >= 0.85);
    assert.ok(base.realms.cn.cjkRatio >= 0.95);
    assert.ok(base.realms.tw.cjkRatio >= 0.95);
    assert.equal(base.realms.intl.cjkRatio, 0);

    const allowedPending = new Set<string>(PENDING_REFRESH_STAT_IDS);
    for (const id of base.pendingRefreshMissingIds) {
      assert.ok(allowedPending.has(id), `unexpected pending-refresh id '${id}'`);
    }

    const strict = validateTrade2MetaContracts(committed, { requirePendingRefreshIds: true });
    if (base.pendingRefreshMissingIds.length > 0) {
      // Pre-refresh state: snapshot predates the refresh carrying PENDING_REFRESH_STAT_IDS.
      assert.equal(strict.ok, false);
      for (const missingId of base.pendingRefreshMissingIds) {
        assert.ok(
          strict.violations.some((v) => v.includes(missingId)),
          `expected strict violation mentioning '${missingId}'`,
        );
      }
    } else {
      // Post-refresh state: all pending IDs are present across intl/tw/cn snapshots.
      assert.deepEqual(base.pendingRefreshMissingIds, []);
      assert.equal(
        strict.ok,
        true,
        `unexpected strict violations: ${strict.violations.join("; ")}`,
      );
      assert.deepEqual(strict.violations, []);
    }
  });

  it("passes strict contract validation when both pending-refresh IDs are present across all realms", () => {
    const complete = withPendingStats(loadSnapshotBundles(resolveDefaultTrade2MetaDir()));
    const report = validateTrade2MetaContracts(complete, { requirePendingRefreshIds: true });
    assert.equal(report.ok, true, `unexpected violations: ${report.violations.join("; ")}`);
    assert.deepEqual(report.pendingRefreshMissingIds, []);
  });

  it("rejects missing required stats, empty/malformed IDs, duplicates, and broken groups", () => {
    const base = withPendingStats(loadSnapshotBundles(resolveDefaultTrade2MetaDir()));

    const missingUnrev = validateTrade2MetaContracts({
      ...base,
      cn: dropStatId(base.cn, "pseudo.pseudo_number_of_unrevealed_mods"),
    });
    assert.equal(missingUnrev.ok, false);
    assert.ok(missingUnrev.violations.some((v) => v.includes("pseudo_number_of_unrevealed_mods")));

    const missingCannon = validateTrade2MetaContracts({
      ...base,
      intl: dropStatId(base.intl, "implicit.stat_3663551379"),
    });
    assert.equal(missingCannon.ok, false);
    assert.ok(missingCannon.violations.some((v) => v.includes("implicit.stat_3663551379")));

    const malformed = validateTrade2MetaContracts({
      ...base,
      intl: {
        ...base.intl,
        stats: {
          result: base.intl.stats.result.map((g) =>
            g.id === "pseudo"
              ? {
                  ...g,
                  entries: [
                    ...g.entries,
                    { id: "", text: "", type: "" },
                    { id: "pseudo.pseudo_number_of_uses_remaining", text: "dup", type: "pseudo" },
                  ],
                }
              : g,
          ),
        },
      },
    });
    assert.equal(malformed.ok, false);
    assert.ok(malformed.violations.some((v) => v.includes("bad id")));
    assert.ok(malformed.violations.some((v) => v.includes("empty text")));
    assert.ok(malformed.violations.some((v) => v.includes("dup stat id")));

    const missingGroup = validateTrade2MetaContracts({
      ...base,
      tw: {
        ...base.tw,
        items: { result: [] },
        stats: { result: base.tw.stats.result.filter((g) => g.id !== "implicit") },
      },
    });
    assert.equal(missingGroup.ok, false);
    assert.ok(missingGroup.violations.some((v) => v.includes("missing item group 'map'")));
    assert.ok(missingGroup.violations.some((v) => v.includes("missing stat group 'implicit'")));
  });

  it("detects EN/CN/TW mapping coverage drops and localization degradation", () => {
    const base = withPendingStats(loadSnapshotBundles(resolveDefaultTrade2MetaDir()));

    const unlocalizedCn: RealmMetadataBundle = {
      ...base.cn,
      stats: {
        result: base.cn.stats.result.map((g) => ({
          ...g,
          entries: g.entries.map((e) => ({ ...e, text: "English fallback text" })),
        })),
      },
    };
    const locReport = validateTrade2MetaContracts({ ...base, cn: unlocalizedCn });
    assert.equal(locReport.ok, false);
    assert.ok(locReport.violations.some((v) => v.includes("cn CJK ratio")));

    const truncatedTw: RealmMetadataBundle = {
      ...base.tw,
      stats: {
        result: base.tw.stats.result.map((g) =>
          g.id === "explicit" ? { ...g, entries: g.entries.slice(0, 50) } : g,
        ),
      },
    };
    const covReport = validateTrade2MetaContracts({ ...base, tw: truncatedTw });
    assert.equal(covReport.ok, false);
    assert.ok(covReport.violations.some((v) => v.includes("tw coverage")));

    const deg = detectTrade2MetaDegradation(base, {
      ...base,
      tw: truncatedTw,
      cn: dropStatId(unlocalizedCn, "implicit.stat_3663551379"),
    });
    assert.equal(deg.degraded, true);
    assert.ok(deg.reasons.some((r) => r.includes("tw: stat count dropped")));
    assert.ok(deg.reasons.some((r) => r.includes("cn: CJK ratio dropped")));
    assert.ok(deg.reasons.some((r) => r.includes("cn: dropped protected stat")));
  });
});

describe("live currency catalog offline audit", () => {
  it("verifies committed live_currency_catalog.json with zero drift", () => {
    const res = verifyLiveCurrencyCatalogOffline(resolveDefaultSsotDataDir());
    assert.equal(res.ok, true, `unexpected violations: ${res.violations.join("; ")}`);
    assert.equal(res.pendingCleanupCount, 6);
    assert.ok(res.liveCount >= 180);
    assert.ok(res.retiredCount >= 14);
  });

  it("rejects duplicate IDs, live PoE1 currencies, retired metadata gaps, and budget overflow", () => {
    const bad: LiveCurrencyCatalog = {
      schema_version: 1,
      patch: "1.0.0",
      source: "synthetic",
      known_retired_pending_cleanup: ["orb_of_scouring", "missing_id"],
      entries: [
        {
          id: "orb_of_scouring",
          name: "Orb of Scouring",
          category: "basic_orb",
          status: "live",
          pricing_mode: "direct",
          removed_in_patch: "0.1.0",
        },
        {
          id: "orb_of_scouring",
          name: "Omen of Corruption",
          category: "omen",
          status: "retired",
          pricing_mode: "direct",
        },
      ],
    };
    const res = verifyLiveCurrencyCatalog(bad, {
      dormantPoe1Currencies: ["Orb of Scouring"],
      budgetedDataBytes: 3_000_000,
      budgetLimitBytes: 2_097_152,
    });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.includes("duplicate currency id")));
    assert.ok(res.violations.some((v) => v.includes("dormant PoE1 currency")));
    assert.ok(res.violations.some((v) => v.includes("must declare removed_in_patch")));
    assert.ok(res.violations.some((v) => v.includes("exceeds budget")));
  });
});
