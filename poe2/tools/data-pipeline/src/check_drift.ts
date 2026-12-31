#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  AFFINITY_CATALOG_FILE,
  PipelineAffinityCatalogSchema,
  type VerifyAffinityCatalogResult,
  verifyAffinityCatalogOffline,
} from "./assets/affinity_catalog.js";
import {
  type AffinityLuaCrossCheckResult,
  crossCheckAffinityCatalogWithLua,
  resolveAffinitiesLuaPath,
} from "./assets/affinity_lua.js";
import { resolveDefaultSsotDataDir } from "./assets/emit_ssot.js";
import {
  type VerifySoulCoreCatalogResult,
  verifySoulCoreMetadataCatalog,
} from "./assets/soul_cores_metadata.js";
import { readGzJsonFile } from "./assets/ssot_staging.js";
import { resolveDefaultTrade2MetaDir } from "./assets/trade2_meta_dirs.js";
import {
  type VerifyLiveCurrencyResult,
  verifyLiveCurrencyCatalogOffline,
} from "./audit_live_currencies.js";
import {
  type VerifyCnBaseOverridesResult,
  verifyCnBaseOverridesInSsot,
} from "./common/cn_base_overrides.js";
import { RuneInstillCatalogDocSchema } from "./common/schemas.js";
import { parseWithSchema } from "./schemas.js";
import { compareSnapshots, computeSnapshotFingerprint } from "./trade2/fingerprint.js";
import { TRADE2_REALMS } from "./types.js";

interface DriftCliArgs {
  readonly baselineDir: string;
  readonly candidateDir: string | null;
  readonly json: boolean;
  readonly expectDrift: boolean;
  readonly failOnDrift: boolean;
  readonly help: boolean;
}

function parseArgs(argv: readonly string[]): DriftCliArgs {
  let baselineDir = resolveDefaultTrade2MetaDir();
  let candidateDir: string | null = null;
  let json = false;
  let expectDrift = false;
  let failOnDrift = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--expect-drift") {
      expectDrift = true;
    } else if (arg === "--fail-on-drift") {
      failOnDrift = true;
    } else if (arg === "--baseline") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("Missing directory path after --baseline");
      }
      baselineDir = path.resolve(next);
      i += 1;
    } else if (arg === "--candidate") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("Missing directory path after --candidate");
      }
      candidateDir = path.resolve(next);
      i += 1;
    } else if (arg !== undefined) {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { baselineDir, candidateDir, json, expectDrift, failOnDrift, help };
}

function checkDefaultSoulCoreMetadata(): VerifySoulCoreCatalogResult | null {
  let dataDir: string;
  try {
    dataDir = resolveDefaultSsotDataDir();
  } catch {
    return null;
  }
  const catalogPath = path.join(dataDir, "rune_instill_catalog.json.gz");
  if (!fs.existsSync(catalogPath)) {
    return null;
  }
  const catalog = parseWithSchema(
    RuneInstillCatalogDocSchema,
    readGzJsonFile(catalogPath, "rune_instill_catalog.json.gz"),
    "rune_instill_catalog.json.gz",
  );
  return verifySoulCoreMetadataCatalog(catalog);
}

function checkDefaultAffinityCatalog(trade2MetaDir: string): VerifyAffinityCatalogResult | null {
  let dataDir: string;
  try {
    dataDir = resolveDefaultSsotDataDir();
  } catch {
    return null;
  }
  return verifyAffinityCatalogOffline(dataDir, trade2MetaDir);
}

function checkDefaultAffinityLuaCrossCheck(): AffinityLuaCrossCheckResult | null {
  const luaPath = resolveAffinitiesLuaPath();
  if (luaPath === null) {
    return null;
  }
  let dataDir: string;
  try {
    dataDir = resolveDefaultSsotDataDir();
  } catch {
    return null;
  }
  const catalogPath = path.join(dataDir, AFFINITY_CATALOG_FILE);
  if (!fs.existsSync(catalogPath)) {
    return null;
  }
  const catalog = parseWithSchema(
    PipelineAffinityCatalogSchema,
    readGzJsonFile(catalogPath, AFFINITY_CATALOG_FILE),
    AFFINITY_CATALOG_FILE,
  );
  return crossCheckAffinityCatalogWithLua(catalog, luaPath);
}

function checkDefaultLiveCurrencyCatalog(): VerifyLiveCurrencyResult | null {
  let dataDir: string;
  try {
    dataDir = resolveDefaultSsotDataDir();
  } catch {
    return null;
  }
  if (!fs.existsSync(path.join(dataDir, "live_currency_catalog.json"))) {
    return null;
  }
  return verifyLiveCurrencyCatalogOffline(dataDir);
}

function checkDefaultCnBaseOverrides(): VerifyCnBaseOverridesResult | null {
  let dataDir: string;
  try {
    dataDir = resolveDefaultSsotDataDir();
  } catch {
    return null;
  }
  if (
    !fs.existsSync(path.join(dataDir, "poe2_en_bases.json.gz")) ||
    !fs.existsSync(path.join(dataDir, "poe2_craft_l10n.json.gz")) ||
    !fs.existsSync(path.join(dataDir, "wegame_cn_stat_patch.json.gz"))
  ) {
    return null;
  }
  return verifyCnBaseOverridesInSsot(dataDir);
}

export function runDriftCli(argv: readonly string[]): number {
  let args: DriftCliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`check-drift argument error: ${msg}`);
    return 1;
  }

  if (args.help) {
    console.log(
      [
        "Usage: check-drift [--baseline <dir>] [--candidate <dir>] [--json] [--fail-on-drift] [--expect-drift]",
        "",
        "Offline Trade2 metadata structural fingerprint & schema-drift detector.",
        "Without --candidate, prints the baseline fingerprint and verifies 0 broken semantic intents.",
        "With --candidate, compares baseline vs candidate across intl/tw/cn realms.",
      ].join("\n"),
    );
    return 0;
  }

  if (args.candidateDir === null) {
    const fp = computeSnapshotFingerprint(args.baselineDir);
    const soulCoreCheck = checkDefaultSoulCoreMetadata();
    const affinityCheck =
      path.resolve(args.baselineDir) === path.resolve(resolveDefaultTrade2MetaDir())
        ? checkDefaultAffinityCatalog(args.baselineDir)
        : null;
    const affinityLuaCheck =
      path.resolve(args.baselineDir) === path.resolve(resolveDefaultTrade2MetaDir())
        ? checkDefaultAffinityLuaCrossCheck()
        : null;
    const liveCurrencyCheck = checkDefaultLiveCurrencyCatalog();
    const cnBaseOverridesCheck = checkDefaultCnBaseOverrides();
    if (args.json) {
      console.log(
        JSON.stringify(
          {
            ...fp,
            ...(soulCoreCheck !== null ? { soulCoreMetadata: soulCoreCheck } : {}),
            ...(affinityCheck !== null ? { affinityCatalog: affinityCheck } : {}),
            ...(affinityLuaCheck !== null ? { affinityLuaCrossCheck: affinityLuaCheck } : {}),
            ...(liveCurrencyCheck !== null ? { liveCurrencyCatalog: liveCurrencyCheck } : {}),
            ...(cnBaseOverridesCheck !== null ? { cnBaseOverrides: cnBaseOverridesCheck } : {}),
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`TRADE2 SNAPSHOT FINGERPRINT: ${fp.overallSha256}`);
      for (const realm of TRADE2_REALMS) {
        const r = fp.realms[realm];
        console.log(
          `  ${realm}: sha=${r.sha256.slice(0, 12)} leagues=${r.leaguesCount} bases=${r.tabletBases.length} stats=${r.totalStats}`,
        );
      }
      console.log(`  brokenIntents: ${fp.brokenIntents.length}`);
      if (soulCoreCheck !== null) {
        console.log(
          `  soulCoreMetadata: ${soulCoreCheck.entryCount}/${soulCoreCheck.runeCount} ok=${soulCoreCheck.ok}`,
        );
      }
      if (affinityCheck !== null) {
        console.log(
          `  affinityCatalog: ${affinityCheck.entryCount} (intl=${affinityCheck.intlMatchedCount}/cn=${affinityCheck.cnMatchedCount}/tw=${affinityCheck.twMatchedCount}) ok=${affinityCheck.ok}`,
        );
      }
      if (affinityLuaCheck !== null) {
        console.log(
          `  affinityLuaCrossCheck: lua=${affinityLuaCheck.luaEntryCount} catalog=${affinityLuaCheck.catalogEntryCount} blankLua=${affinityLuaCheck.blankLuaSlotCount} drifts=${affinityLuaCheck.drifts.length} ok=${affinityLuaCheck.ok}`,
        );
      }
      if (liveCurrencyCheck !== null) {
        console.log(
          `  liveCurrencyCatalog: ${liveCurrencyCheck.liveCount} live / ${liveCurrencyCheck.retiredCount} retired (pending=${liveCurrencyCheck.pendingCleanupCount}) ok=${liveCurrencyCheck.ok}`,
        );
      }
      if (cnBaseOverridesCheck !== null) {
        console.log(
          `  cnBaseOverrides: ${cnBaseOverridesCheck.checkedCount}/${cnBaseOverridesCheck.totalCount} ok=${cnBaseOverridesCheck.ok}`,
        );
      }
    }
    if (soulCoreCheck !== null && !soulCoreCheck.ok) {
      for (const v of soulCoreCheck.violations) {
        console.error(`soulCoreMetadata drift violation: ${v}`);
      }
      return 1;
    }
    if (affinityCheck !== null && !affinityCheck.ok) {
      for (const v of affinityCheck.violations) {
        console.error(`affinityCatalog drift violation: ${v}`);
      }
      return 1;
    }
    if (affinityLuaCheck !== null && !affinityLuaCheck.ok) {
      for (const d of affinityLuaCheck.drifts) {
        const idxSuffix = d.thresholdIndex !== undefined ? `#${d.thresholdIndex}` : "";
        console.error(
          `affinityLuaCrossCheck drift [${d.kind}] ${d.nameEn}${idxSuffix}: catalog='${d.catalogValue}' vs lua='${d.luaValue}'`,
        );
      }
      return 1;
    }
    if (liveCurrencyCheck !== null && !liveCurrencyCheck.ok) {
      for (const v of liveCurrencyCheck.violations) {
        console.error(`liveCurrencyCatalog drift violation: ${v}`);
      }
      return 1;
    }
    if (cnBaseOverridesCheck !== null && !cnBaseOverridesCheck.ok) {
      for (const v of cnBaseOverridesCheck.violations) {
        console.error(`cnBaseOverrides drift violation: ${v}`);
      }
      return 1;
    }
    return fp.brokenIntents.length === 0 ? 0 : 1;
  }

  const report = compareSnapshots(args.baselineDir, args.candidateDir);
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `TRADE2 DRIFT CHECK: drifted=${report.drifted} newlyBrokenIntents=${report.newlyBrokenIntents.length}`,
    );
    for (const realm of TRADE2_REALMS) {
      const diff = report.realms[realm];
      console.log(
        `  ${realm}: changed=${diff.changed} removedBases=${diff.removedTabletBases.length} removedStats=${diff.removedStatIds.length}`,
      );
    }
  }

  if (args.expectDrift && !report.drifted) {
    return 1;
  }
  if (args.failOnDrift && report.drifted) {
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = runDriftCli(process.argv.slice(2));
}
