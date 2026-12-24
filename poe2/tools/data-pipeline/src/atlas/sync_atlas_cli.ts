// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { isRecord, isUnknownArray, readOptionalString } from "@pob4agents/core";
import { resolveDefaultSsotDataDir } from "../assets/emit_ssot.js";
import { deterministicGzip } from "../assets/gzip_io.js";
import { stageAndWriteSsotAssets } from "../assets/ssot_staging.js";
import { buildHanScriptSets } from "../common/han_script.js";
import { loadHanFoldMap } from "../common/pobtools_zh.js";
import { TOTAL_BUNDLE_BUDGET_BYTES } from "../guards.js";
import { fetchHtmlWithProxy } from "../poe2db/http_client.js";
import { buildCxCatalogAsset } from "./build_cx_catalog.js";
import {
  buildAtlasMastersAsset,
  buildAtlasTreeAsset,
  buildGenesisTreeAsset,
} from "./build_trees.js";
import { extractPoe2dbCnTitle, toPoe2dbSlug } from "./clean_text.js";

export const ATLAS_COMBINED_BUDGET_BYTES = 70 * 1024; // 71,680 B <= 70 KB

const POE2DB_ATLAS_US_URL = "https://poe2db.tw/data/atlas-skill-tree/1.0/data_us.json";
const POE2DB_ATLAS_CN_URL = "https://poe2db.tw/data/atlas-skill-tree/1.0/data_cn.json";
const POE2DB_GENESIS_US_URL = "https://poe2db.tw/data/the-genesis-tree/1.0/data_us.json";
const POE2DB_GENESIS_CN_URL = "https://poe2db.tw/data/the-genesis-tree/1.0/data_cn.json";
const POE2DB_MASTERS_US_URL = "https://poe2db.tw/us/Atlas_Masters";
const POE2DB_MASTERS_CN_URL = "https://poe2db.tw/cn/Atlas_Masters";
const REPOE_BASE_ITEMS_URL = "https://repoe-fork.github.io/poe2/base_items.min.json";
const REPOE_GEMS_URL = "https://repoe-fork.github.io/poe2/gems.min.json";
const TRADE2_INTL_STATIC_URL = "https://www.pathofexile.com/api/trade2/data/static";
const TRADE2_CN_STATIC_URL = "https://poe.game.qq.com/api/trade2/data/static";
const POECURRENCY_SUMMARY_URL = "https://poecurrency.top/api/summary?version=2";

async function fetchJsonStrict(url: string, label: string): Promise<unknown> {
  const res = await fetchHtmlWithProxy(url, {
    connectTimeoutMs: 15_000,
    bodyTimeoutMs: 45_000,
    maxBytes: 24 * 1024 * 1024,
  });
  if (res.status !== 200) {
    throw new Error(`Failed to fetch ${label} (${url}): HTTP ${res.status}`);
  }
  try {
    return JSON.parse(res.html);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON from ${label}: ${detail}`);
  }
}

async function fetchTextStrict(url: string, label: string): Promise<string> {
  const res = await fetchHtmlWithProxy(url, {
    connectTimeoutMs: 15_000,
    bodyTimeoutMs: 45_000,
    maxBytes: 12 * 1024 * 1024,
  });
  if (res.status !== 200) {
    throw new Error(`Failed to fetch ${label} (${url}): HTTP ${res.status}`);
  }
  return res.html;
}

async function fetchLatestGggCxSnapshot(): Promise<unknown> {
  const nowSec = Math.floor((Date.now() - 6_000) / 1000);
  const firstClosed = Math.floor(nowSec / 3600) * 3600 - 3600;
  for (let shift = 0; shift < 4; shift += 1) {
    const hourTs = firstClosed - shift * 3600;
    const url = `https://web.poecdn.com/api/currency-exchange/poe2/${hourTs}`;
    const res = await fetchHtmlWithProxy(url, {
      connectTimeoutMs: 15_000,
      bodyTimeoutMs: 45_000,
      maxBytes: 24 * 1024 * 1024,
    });
    if (res.status === 200) {
      const parsed: unknown = JSON.parse(res.html);
      if (isRecord(parsed) && isUnknownArray(parsed.markets) && parsed.markets.length > 0) {
        return parsed;
      }
    }
  }
  throw new Error("Unable to fetch latest sealed GGG CX snapshot from web.poecdn.com");
}

function loadLocalSsotCnMap(dataDir: string): Map<string, string> {
  const map = new Map<string, string>();
  const patchPath = path.join(dataDir, "wegame_cn_stat_patch.json.gz");
  if (fs.existsSync(patchPath)) {
    const parsed: unknown = JSON.parse(gunzipSync(fs.readFileSync(patchPath)).toString("utf8"));
    if (isRecord(parsed) && isRecord(parsed.static_en_to_cn)) {
      for (const [en, cn] of Object.entries(parsed.static_en_to_cn)) {
        if (typeof cn === "string" && cn.trim().length > 0) {
          map.set(en.trim(), cn.trim());
        }
      }
    }
  }
  const runesPath = path.join(dataDir, "wegame_runes_gems.json.gz");
  if (fs.existsSync(runesPath)) {
    const parsed: unknown = JSON.parse(gunzipSync(fs.readFileSync(runesPath)).toString("utf8"));
    if (isRecord(parsed) && isUnknownArray(parsed.runes)) {
      for (const row of parsed.runes) {
        if (isUnknownArray(row) && typeof row[0] === "string" && typeof row[1] === "string") {
          const en = row[0].trim();
          const cn = row[1].trim();
          if (en.length > 0 && cn.length > 0 && !map.has(en)) {
            map.set(en, cn);
          }
        }
      }
    }
    if (isRecord(parsed) && isUnknownArray(parsed.gems)) {
      for (const row of parsed.gems) {
        if (isUnknownArray(row) && typeof row[0] === "string" && typeof row[6] === "string") {
          const en = row[0].trim();
          const cn = row[6].trim();
          if (en.length > 0 && cn.length > 0 && !map.has(en)) {
            map.set(en, cn);
          }
        }
      }
    }
  }
  return map;
}

function collectUntranslatedEnNames(usRaw: unknown, cnRaw: unknown): string[] {
  if (!isRecord(usRaw) || !isRecord(usRaw.nodes) || !isRecord(cnRaw) || !isRecord(cnRaw.nodes)) {
    return [];
  }
  const missing = new Set<string>();
  for (const [k, raw] of Object.entries(usRaw.nodes)) {
    if (!/^\d+$/.test(k) || !isRecord(raw)) continue;
    const en = readOptionalString(raw, "name")?.trim() ?? "";
    if (en.length === 0 || /Start|Slot/i.test(readOptionalString(raw, "id") ?? "")) continue;
    const cnNode = cnRaw.nodes[k];
    const cn = isRecord(cnNode) ? (readOptionalString(cnNode, "name")?.trim() ?? "") : "";
    if (cn.length === 0 || cn.toLowerCase() === en.toLowerCase()) {
      missing.add(en);
    }
  }
  return [...missing].sort();
}

async function fetchMissingCnNamesFromPoe2db(
  enNames: readonly string[],
  scriptSets: ReturnType<typeof buildHanScriptSets>,
): Promise<Map<string, string>> {
  const filled = new Map<string, string>();
  const concurrency = 6;
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < enNames.length) {
      const idx = cursor;
      cursor += 1;
      const enName = enNames[idx];
      if (enName === undefined) continue;
      const slug = toPoe2dbSlug(enName);
      if (slug.length === 0) continue;
      try {
        const res = await fetchHtmlWithProxy(`https://poe2db.tw/cn/${encodeURIComponent(slug)}`, {
          connectTimeoutMs: 10_000,
          bodyTimeoutMs: 15_000,
          maxBytes: 2 * 1024 * 1024,
        });
        if (res.status === 200) {
          const title = extractPoe2dbCnTitle(res.html, enName, scriptSets);
          if (title.length > 0) {
            filled.set(enName, title);
          }
        }
      } catch {
        // Non-fatal: missing single-page lookups leave CN empty rather than contaminating.
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, enNames.length) }, () => worker()));
  return filled;
}

async function main(): Promise<void> {
  const write = process.argv.includes("--write-ssot");
  const dataDir = resolveDefaultSsotDataDir();
  const scriptSets = buildHanScriptSets(loadHanFoldMap(dataDir));
  const localEnToCn = loadLocalSsotCnMap(dataDir);

  const [
    atlasUs,
    atlasCn,
    genesisUs,
    genesisCn,
    mastersUsHtml,
    mastersCnHtml,
    cxSnapshot,
    repoeBaseItems,
    repoeGems,
    intlStatic,
    cnStatic,
    poeCurrencySummary,
  ] = await Promise.all([
    fetchJsonStrict(POE2DB_ATLAS_US_URL, "atlas_us"),
    fetchJsonStrict(POE2DB_ATLAS_CN_URL, "atlas_cn"),
    fetchJsonStrict(POE2DB_GENESIS_US_URL, "genesis_us"),
    fetchJsonStrict(POE2DB_GENESIS_CN_URL, "genesis_cn"),
    fetchTextStrict(POE2DB_MASTERS_US_URL, "masters_us"),
    fetchTextStrict(POE2DB_MASTERS_CN_URL, "masters_cn"),
    fetchLatestGggCxSnapshot(),
    fetchJsonStrict(REPOE_BASE_ITEMS_URL, "repoe_base_items"),
    fetchJsonStrict(REPOE_GEMS_URL, "repoe_gems").catch(() => null),
    fetchJsonStrict(TRADE2_INTL_STATIC_URL, "trade2_intl_static"),
    fetchJsonStrict(TRADE2_CN_STATIC_URL, "trade2_cn_static"),
    fetchJsonStrict(POECURRENCY_SUMMARY_URL, "poecurrency_summary").catch(() => null),
  ]);

  const missingAtlasNames = collectUntranslatedEnNames(atlasUs, atlasCn);
  const missingGenesisNames = collectUntranslatedEnNames(genesisUs, genesisCn);
  const allMissingNames = [...new Set([...missingAtlasNames, ...missingGenesisNames])];
  const extraCnNames =
    allMissingNames.length > 0
      ? await fetchMissingCnNamesFromPoe2db(allMissingNames, scriptSets)
      : new Map<string, string>();

  const atlasDoc = buildAtlasTreeAsset({
    usRaw: atlasUs,
    cnRaw: atlasCn,
    scriptSets,
    extraCnNamesByEn: extraCnNames,
  });
  const genesisDoc = buildGenesisTreeAsset({
    usRaw: genesisUs,
    cnRaw: genesisCn,
    scriptSets,
    extraCnNamesByEn: extraCnNames,
  });
  const mastersDoc = buildAtlasMastersAsset({
    usHtml: mastersUsHtml,
    cnHtml: mastersCnHtml,
    scriptSets,
  });
  const cxCatalogDoc = buildCxCatalogAsset({
    cxSnapshot,
    repoeBaseItems,
    repoeGems,
    intlStatic,
    cnStatic,
    poeCurrencySummary,
    localEnToCn,
    scriptSets,
  });

  const payloads = [
    { fileName: "atlas_1_0.json.gz", payload: atlasDoc },
    { fileName: "genesis_1_0.json.gz", payload: genesisDoc },
    { fileName: "atlas_masters_1_0.json.gz", payload: mastersDoc },
    { fileName: "cx_catalog_1_0.json.gz", payload: cxCatalogDoc },
  ] as const;

  let combinedBytes = 0;
  for (const item of payloads) {
    const gz = deterministicGzip(item.payload);
    combinedBytes += gz.gzBuffer.byteLength;
    console.log(
      `  ${item.fileName}: ${gz.gzBuffer.byteLength} B gz (${gz.uncompressedBytes} B raw)`,
    );
  }
  console.log(
    `Combined 4 atlas assets: ${combinedBytes} B (budget <= ${ATLAS_COMBINED_BUDGET_BYTES} B)`,
  );
  if (combinedBytes > ATLAS_COMBINED_BUDGET_BYTES) {
    throw new Error(
      `Combined 4 atlas assets (${combinedBytes} B) exceed hard 70 KB budget (${ATLAS_COMBINED_BUDGET_BYTES} B).`,
    );
  }

  const staged = stageAndWriteSsotAssets({
    absDataDir: dataDir,
    stagedPayloads: payloads.map((p) => ({
      fileName: p.fileName,
      destPath: path.join(dataDir, p.fileName),
      payload: p.payload,
    })),
    budgetBytes: TOTAL_BUNDLE_BUDGET_BYTES,
    write,
    budgetLabel: "atlas_1_0",
  });

  const atlasVariants = atlasDoc.nodes.filter((n) => (n.variants?.length ?? 0) > 0).length;
  console.log(
    `Summary: atlas=${atlasDoc.nodes.length} (${atlasVariants} variants), genesis=${genesisDoc.nodes.length}, masters=${mastersDoc.nodes.length}, cx_items=${cxCatalogDoc.items.length}, poe2db_cn_filled=${extraCnNames.size}/${allMissingNames.length}, assets/data_budget=${staged.totalAssetsDataBytes}/${TOTAL_BUNDLE_BUDGET_BYTES} B, written=${staged.writtenFiles.length}`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
