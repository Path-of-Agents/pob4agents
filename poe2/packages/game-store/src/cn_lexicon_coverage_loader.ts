// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { type CnLexiconCoverageReport, computeCnLexiconCoverage } from "@pob4agents/game-data";
import { TRADE2_META_DATA_SUBDIR } from "@pob4agents/schema";

function readJsonIfPresent(filePath: string): unknown {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  const buf = fs.readFileSync(filePath);
  const text = filePath.endsWith(".gz")
    ? zlib.gunzipSync(buf).toString("utf8")
    : buf.toString("utf8");
  return JSON.parse(text);
}

/**
 * Measure the CN lexicon coverage from the SSOT data directory.
 *
 * The official CN list comes from the Trade2 snapshot (`trade2_meta/cn_*`),
 * and the shipped lexicon from `wegame_cn_stat_patch.json.gz`,
 * `poe2_craft_l10n.json.gz` and `poe2_en_bases.json.gz`.
 */
export function loadCnLexiconCoverage(dataDir: string): CnLexiconCoverageReport {
  const metaDir = path.join(dataDir, TRADE2_META_DATA_SUBDIR);
  return computeCnLexiconCoverage({
    cnStats: readJsonIfPresent(path.join(metaDir, "cn_stats.json")),
    cnItems: readJsonIfPresent(path.join(metaDir, "cn_items.json")),
    cnStatPatch: readJsonIfPresent(path.join(dataDir, "wegame_cn_stat_patch.json.gz")),
    craftL10n: readJsonIfPresent(path.join(dataDir, "poe2_craft_l10n.json.gz")),
    enBases: readJsonIfPresent(path.join(dataDir, "poe2_en_bases.json.gz")),
  });
}
