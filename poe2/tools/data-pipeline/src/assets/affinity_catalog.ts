// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { parseJsonSafely, TOTAL_BUNDLE_BUDGET_BYTES } from "../guards.js";
import { parseWithSchema } from "../schemas.js";
import { isRecord } from "../types.js";
import {
  AFFINITY_STAT_ID_RE,
  AffinityConflictFlagSchema,
  AffinityTagSchema,
  AffinityTierSchema,
  deriveAffinityConflictFlags,
  extractAffinityTradeEntries,
  makeAffinityKey,
  parsePoe2DbAffinityPage,
  type RawTrade2AffinityEntry,
  tierFromStatId,
} from "./affinity_parser.js";
import {
  syncAssetsManifestForDataDir,
  syncAssetsManifestForDataSubdir,
} from "./assets_manifest.js";
import { resolveDefaultSsotDataDir } from "./emit_ssot.js";
import { deterministicGzip, writeGzipAtomic } from "./gzip_io.js";
import { computeTotalDataDirBytes, DATA_BUDGET_SCOPE, readGzJsonFile } from "./ssot_staging.js";

export { makeAffinityKey, parsePoe2DbAffinityPage };

export const AFFINITY_CATALOG_FILE = "affinity_catalog.json.gz";
const WEGAME_CN_STAT_PATCH_FILE = "wegame_cn_stat_patch.json.gz";
const HAS_CJK_RE = /[\u4e00-\u9fff]/;

function hasCjk(text: string | undefined): boolean {
  return text !== undefined && HAS_CJK_RE.test(text);
}

function buildReverseCnAffinityNames(
  templates: Readonly<Record<string, string>> | undefined,
  assetsDataDir?: string | undefined,
): ReadonlyMap<string, ReadonlySet<string>> {
  const reverse = new Map<string, Set<string>>();
  const addEntry = (cnTemplate: string, enTemplate: string): void => {
    const enKey = enTemplate.trim().toLowerCase();
    const cnName = cnTemplate.replace(/^获得\s*/, "").trim();
    if (enKey.length === 0 || cnName.length === 0 || !hasCjk(cnName)) {
      return;
    }
    let bucket = reverse.get(enKey);
    if (bucket === undefined) {
      bucket = new Set<string>();
      reverse.set(enKey, bucket);
    }
    bucket.add(cnName);
  };

  if (templates !== undefined) {
    for (const [cn, en] of Object.entries(templates)) {
      addEntry(cn, en);
    }
    return reverse;
  }

  const patchPath = path.join(
    assetsDataDir ?? resolveDefaultSsotDataDir(),
    WEGAME_CN_STAT_PATCH_FILE,
  );
  if (!fs.existsSync(patchPath)) {
    return reverse;
  }
  const raw = readGzJsonFile(patchPath, WEGAME_CN_STAT_PATCH_FILE);
  if (!isRecord(raw) || !isRecord(raw.templates)) {
    return reverse;
  }
  for (const [cn, en] of Object.entries(raw.templates)) {
    if (typeof en === "string") {
      addEntry(cn, en);
    }
  }
  return reverse;
}

export const PipelineAffinityCatalogSchema = z.strictObject({
  version: z.string().min(1),
  source: z.string().min(1),
  equippedRuleEn: z.string().min(1),
  equippedRuleCn: z.string().min(1),
  entries: z
    .array(
      z.strictObject({
        statId: z.string().regex(AFFINITY_STAT_ID_RE),
        tier: AffinityTierSchema,
        key: z.string().min(1),
        nameEn: z.string().min(1),
        nameCn: z.string().min(1),
        nameTw: z.string().min(1),
        grantTextEn: z.string().min(1),
        grantTextCn: z.string().min(1),
        grantTextTw: z.string().min(1),
        requiredTags: z.array(AffinityTagSchema).min(1),
        thresholds: z
          .array(
            z.strictObject({
              minItems: z.number().int().min(1).max(7),
              effectEn: z.string().min(1),
              effectCn: z.string().min(1),
            }),
          )
          .min(1),
        conflictFlags: z.array(AffinityConflictFlagSchema),
      }),
    )
    .min(1),
});

export type PipelineAffinityCatalog = z.infer<typeof PipelineAffinityCatalogSchema>;
export type PipelineAffinityEntry = PipelineAffinityCatalog["entries"][number];

export interface BuildAffinityCatalogInput {
  readonly patch: string;
  readonly intlStatsDoc: unknown;
  readonly cnStatsDoc: unknown;
  readonly twStatsDoc: unknown;
  readonly poe2dbUsHtml: string;
  readonly poe2dbCnHtml: string;
  readonly poe2dbTwHtml: string;
  readonly cnStatPatchTemplates?: Readonly<Record<string, string>> | undefined;
  readonly assetsDataDir?: string | undefined;
}

export function buildAffinityCatalogFromSources(input: BuildAffinityCatalogInput): {
  readonly catalog: PipelineAffinityCatalog;
  readonly intlEntries: readonly RawTrade2AffinityEntry[];
  readonly cnEntries: readonly RawTrade2AffinityEntry[];
  readonly twEntries: readonly RawTrade2AffinityEntry[];
} {
  const intlEntries = extractAffinityTradeEntries(input.intlStatsDoc);
  const cnEntries = extractAffinityTradeEntries(input.cnStatsDoc);
  const twEntries = extractAffinityTradeEntries(input.twStatsDoc);
  const cnById = new Map(cnEntries.map((e) => [e.id, e.text]));
  const twById = new Map(twEntries.map((e) => [e.id, e.text]));

  const usPage = parsePoe2DbAffinityPage(input.poe2dbUsHtml);
  const cnPage = parsePoe2DbAffinityPage(input.poe2dbCnHtml);
  const twPage = parsePoe2DbAffinityPage(input.poe2dbTwHtml);

  const usByName = new Map(usPage.cards.map((c) => [c.name, c]));
  const cnByName = new Map(cnPage.cards.map((c) => [c.name, c]));
  const twByName = new Map(twPage.cards.map((c) => [c.name, c]));
  const reverseCnNamesByEnGrant = buildReverseCnAffinityNames(
    input.cnStatPatchTemplates,
    input.assetsDataDir,
  );

  if (intlEntries.length === 0) {
    throw new Error("No official Trade2 Affinity entries found in intl stats payload.");
  }

  const entries: PipelineAffinityEntry[] = [];
  for (const intlEnt of intlEntries) {
    const nameEn = intlEnt.text.replace(/^Grants\s+/i, "").trim();
    const grantTextCnRaw = cnById.get(intlEnt.id);
    const grantTextTwRaw = twById.get(intlEnt.id);
    const derivedCnName = grantTextCnRaw?.replace(/^获得\s*/, "").trim();
    const derivedTwName = grantTextTwRaw?.replace(/^賦予\s*/, "").trim();
    const usCard = usByName.get(nameEn);
    let cnCard =
      (derivedCnName !== undefined ? cnByName.get(derivedCnName) : undefined) ??
      cnByName.get(nameEn);
    if (cnCard === undefined) {
      const candidates = reverseCnNamesByEnGrant.get(intlEnt.text.trim().toLowerCase());
      if (candidates !== undefined) {
        const matched = [...candidates]
          .map((cnName) => cnByName.get(cnName))
          .filter((card): card is NonNullable<typeof card> => card !== undefined);
        if (matched.length > 1) {
          throw new Error(
            `Ambiguous poe2db CN cards (${matched.map((c) => c.name).join(", ")}) for official affinity '${nameEn}' (${intlEnt.id}).`,
          );
        }
        cnCard = matched[0];
      }
    }
    const twCard =
      (derivedTwName !== undefined ? twByName.get(derivedTwName) : undefined) ??
      twByName.get(nameEn);
    if (usCard === undefined || cnCard === undefined) {
      throw new Error(
        `Missing verifiable poe2db US/CN card for official affinity '${nameEn}' (${intlEnt.id}); refusing positional pairing.`,
      );
    }
    const cnThresholdMap = new Map(cnCard.thresholds.map((t) => [t.minItems, t.effect]));
    const parsedTag = parseWithSchema(AffinityTagSchema, usCard.tag, `affinity tag for ${nameEn}`);
    const thresholds = usCard.thresholds.map((t) => ({
      minItems: t.minItems,
      effectEn: t.effect,
      effectCn: cnThresholdMap.get(t.minItems) ?? t.effect,
    }));
    const tier = tierFromStatId(intlEnt.id);
    const expectedLen = tier === "lesser" ? 3 : tier === "moderate" ? 5 : 7;
    if (thresholds.length !== expectedLen) {
      throw new Error(
        `Affinity '${nameEn}' (${tier}) expected ${expectedLen} thresholds, got ${thresholds.length}.`,
      );
    }
    const nameCn =
      derivedCnName !== undefined && hasCjk(derivedCnName)
        ? derivedCnName
        : hasCjk(cnCard.name)
          ? cnCard.name
          : derivedCnName !== undefined && derivedCnName.length > 0
            ? derivedCnName
            : cnCard.name;
    const nameTw =
      derivedTwName !== undefined && hasCjk(derivedTwName)
        ? derivedTwName
        : twCard !== undefined && hasCjk(twCard.name)
          ? twCard.name
          : derivedTwName !== undefined && derivedTwName.length > 0
            ? derivedTwName
            : (twCard?.name ?? nameEn);
    const grantTextCn = `获得 ${nameCn}`;
    const grantTextTw =
      derivedTwName !== undefined && hasCjk(derivedTwName)
        ? (grantTextTwRaw ?? `賦予${nameTw}`)
        : hasCjk(nameTw)
          ? `賦予${nameTw}`
          : (grantTextTwRaw ?? `賦予${nameTw}`);
    entries.push({
      statId: intlEnt.id,
      tier,
      key: makeAffinityKey(nameEn),
      nameEn,
      nameCn,
      nameTw,
      grantTextEn: intlEnt.text,
      grantTextCn,
      grantTextTw,
      requiredTags: [parsedTag],
      thresholds,
      conflictFlags: deriveAffinityConflictFlags(parsedTag, thresholds),
    });
  }

  const catalog = parseWithSchema(
    PipelineAffinityCatalogSchema,
    {
      version: input.patch,
      source:
        "Official Trade2 /api/trade2/data/stats (intl/cn/tw) + poe2db.tw Pale_Sovereigns_Demand (us/cn/tw)",
      equippedRuleEn:
        usPage.ruleText ||
        "Affinities are modifiers which have a list of bonuses that they can grant based on the number of Equipped Items which have a matching modifier with the appropriate tag. Items are not counted more than once if they have multiple modifiers with a matching tag for any individual Affinity modifier.",
      equippedRuleCn:
        cnPage.ruleText ||
        "亲和是一种词缀，可赋予一系列加成，其赋予依据是拥有对应标签匹配词缀的已装备物品数量。若一件物品拥有多个带有匹配标签的词缀，则对于任意单个亲和词缀而言，该物品不会被重复计算。",
      entries,
    },
    AFFINITY_CATALOG_FILE,
  );
  return { catalog, intlEntries, cnEntries, twEntries };
}

export function mergeAffinityStatsIntoRealmDoc(
  statsDoc: unknown,
  affinityEntries: readonly RawTrade2AffinityEntry[],
): { readonly doc: unknown; readonly addedCount: number; readonly updatedCount: number } {
  if (!isRecord(statsDoc) || !Array.isArray(statsDoc.result)) {
    throw new Error("Invalid Trade2 stats JSON document: expected { result: [...] }.");
  }
  let addedCount = 0;
  let updatedCount = 0;
  const groups = statsDoc.result.map((grp) => {
    if (!isRecord(grp) || grp.id !== "explicit" || !Array.isArray(grp.entries)) {
      return grp;
    }
    const entries: unknown[] = [...grp.entries];
    const indexById = new Map<string, number>();
    for (let i = 0; i < entries.length; i += 1) {
      const row = entries[i];
      if (isRecord(row) && typeof row.id === "string") {
        indexById.set(row.id, i);
      }
    }
    for (const aff of affinityEntries) {
      const existingIdx = indexById.get(aff.id);
      if (existingIdx !== undefined) {
        const cur = entries[existingIdx];
        if (isRecord(cur) && cur.text !== aff.text) {
          entries[existingIdx] = { id: aff.id, text: aff.text, type: aff.type };
          updatedCount += 1;
        }
      } else {
        indexById.set(aff.id, entries.length);
        entries.push({ id: aff.id, text: aff.text, type: aff.type });
        addedCount += 1;
      }
    }
    return { ...grp, entries };
  });
  return { doc: { ...statsDoc, result: groups }, addedCount, updatedCount };
}

function budgetedDataDirBytes(dataDir: string): number {
  return computeTotalDataDirBytes(dataDir, new Map());
}

export interface VerifyAffinityCatalogResult {
  readonly ok: boolean;
  readonly entryCount: number;
  readonly lesserCount: number;
  readonly moderateCount: number;
  readonly greaterCount: number;
  readonly intlMatchedCount: number;
  readonly cnMatchedCount: number;
  readonly twMatchedCount: number;
  readonly totalAssetsDataBytes: number;
  readonly budgetBytes: number;
  readonly violations: readonly string[];
}

export function verifyAffinityCatalogOffline(
  assetsDataDir: string,
  trade2MetaDir: string,
  budgetBytes = TOTAL_BUNDLE_BUDGET_BYTES,
): VerifyAffinityCatalogResult {
  const violations: string[] = [];
  const catalogPath = path.join(assetsDataDir, AFFINITY_CATALOG_FILE);
  if (!fs.existsSync(catalogPath)) {
    return {
      ok: false,
      entryCount: 0,
      lesserCount: 0,
      moderateCount: 0,
      greaterCount: 0,
      intlMatchedCount: 0,
      cnMatchedCount: 0,
      twMatchedCount: 0,
      totalAssetsDataBytes: fs.existsSync(assetsDataDir) ? budgetedDataDirBytes(assetsDataDir) : 0,
      budgetBytes,
      violations: [`Missing ${AFFINITY_CATALOG_FILE} in ${assetsDataDir}`],
    };
  }
  const catalog = parseWithSchema(
    PipelineAffinityCatalogSchema,
    readGzJsonFile(catalogPath, AFFINITY_CATALOG_FILE),
    AFFINITY_CATALOG_FILE,
  );
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  let lesserCount = 0;
  let moderateCount = 0;
  let greaterCount = 0;
  for (const e of catalog.entries) {
    if (seenIds.has(e.statId)) {
      violations.push(`Duplicate statId '${e.statId}' in ${AFFINITY_CATALOG_FILE}`);
    }
    if (seenKeys.has(e.key)) {
      violations.push(`Duplicate key '${e.key}' in ${AFFINITY_CATALOG_FILE}`);
    }
    seenIds.add(e.statId);
    seenKeys.add(e.key);
    const expectedThr = e.tier === "lesser" ? 3 : e.tier === "moderate" ? 5 : 7;
    if (e.thresholds.length !== expectedThr) {
      violations.push(`Entry '${e.statId}' (${e.tier}) expected ${expectedThr} thresholds`);
    }
    if (e.tier === "lesser") lesserCount += 1;
    else if (e.tier === "moderate") moderateCount += 1;
    else greaterCount += 1;
  }

  const readRealmMap = (realm: "intl" | "cn" | "tw"): Map<string, string> => {
    const fp = path.join(trade2MetaDir, `${realm}_stats.json`);
    const doc = parseJsonSafely(fs.readFileSync(fp, "utf8"), fp);
    return new Map(extractAffinityTradeEntries(doc).map((row) => [row.id, row.text]));
  };
  const intlMap = readRealmMap("intl");
  const cnMap = readRealmMap("cn");
  const twMap = readRealmMap("tw");

  let intlMatchedCount = 0;
  let cnMatchedCount = 0;
  let twMatchedCount = 0;
  for (const e of catalog.entries) {
    const expectedGrantCn = `获得 ${e.nameCn}`;
    if (e.grantTextCn !== expectedGrantCn) {
      violations.push(
        `Entry '${e.statId}' grantTextCn '${e.grantTextCn}' disagrees with nameCn '${e.nameCn}' (expected '${expectedGrantCn}')`,
      );
    }
    if (intlMap.get(e.statId) === e.grantTextEn) {
      intlMatchedCount += 1;
    } else {
      violations.push(`intl_stats.json missing or mismatched '${e.statId}' (${e.grantTextEn})`);
    }
    const cnText = cnMap.get(e.statId);
    const legacyMixedCn = `获得 ${e.nameEn}`;
    if (cnText === e.grantTextCn || cnText === legacyMixedCn) {
      cnMatchedCount += 1;
    } else {
      violations.push(
        `cn_stats.json missing or mismatched '${e.statId}' (expected '${e.grantTextCn}' or '${legacyMixedCn}')`,
      );
    }
    const twText = twMap.get(e.statId);
    if (twText !== undefined) {
      if (twText === e.grantTextTw) {
        twMatchedCount += 1;
      } else {
        violations.push(`tw_stats.json mismatched '${e.statId}': got '${twText}'`);
      }
    }
  }
  if (twMatchedCount === 0) {
    violations.push("tw_stats.json contains 0 affinity stat entries");
  }

  const totalAssetsDataBytes = budgetedDataDirBytes(assetsDataDir);
  if (totalAssetsDataBytes > budgetBytes) {
    violations.push(
      `assets/data size ${totalAssetsDataBytes} B exceeds budget ${budgetBytes} B (counting ${DATA_BUDGET_SCOPE})`,
    );
  }
  return {
    ok: violations.length === 0,
    entryCount: catalog.entries.length,
    lesserCount,
    moderateCount,
    greaterCount,
    intlMatchedCount,
    cnMatchedCount,
    twMatchedCount,
    totalAssetsDataBytes,
    budgetBytes,
    violations,
  };
}

export function writeAffinityCatalogAndTradeMeta(params: {
  readonly assetsDataDir: string;
  readonly trade2MetaDir: string;
  readonly catalog: PipelineAffinityCatalog;
  readonly intlEntries: readonly RawTrade2AffinityEntry[];
  readonly cnEntries: readonly RawTrade2AffinityEntry[];
  readonly twEntries: readonly RawTrade2AffinityEntry[];
  readonly budgetBytes?: number | undefined;
}): {
  readonly diskBytes: number;
  readonly totalAssetsDataBytes: number;
  readonly addedByRealm: Readonly<Record<"intl" | "cn" | "tw", number>>;
} {
  const budgetBytes = params.budgetBytes ?? TOTAL_BUNDLE_BUDGET_BYTES;
  const gz = deterministicGzip(params.catalog);
  const existingPath = path.join(params.assetsDataDir, AFFINITY_CATALOG_FILE);
  const existingBytes = fs.existsSync(existingPath) ? fs.statSync(existingPath).size : 0;
  const projectedTotal =
    budgetedDataDirBytes(params.assetsDataDir) - existingBytes + gz.gzBuffer.byteLength;
  if (projectedTotal > budgetBytes) {
    throw new Error(
      `BLOCK_FATAL: Projected assets/data size ${projectedTotal} B exceeds ${budgetBytes} B (counting ${DATA_BUDGET_SCOPE}).`,
    );
  }
  const meta = writeGzipAtomic(existingPath, params.catalog);

  const realmInputs: readonly {
    readonly realm: "intl" | "cn" | "tw";
    readonly entries: readonly RawTrade2AffinityEntry[];
  }[] = [
    { realm: "intl", entries: params.intlEntries },
    { realm: "cn", entries: params.cnEntries },
    { realm: "tw", entries: params.twEntries },
  ];
  const addedByRealm: Record<"intl" | "cn" | "tw", number> = { intl: 0, cn: 0, tw: 0 };
  for (const item of realmInputs) {
    const fp = path.join(params.trade2MetaDir, `${item.realm}_stats.json`);
    const raw = parseJsonSafely(fs.readFileSync(fp, "utf8"), fp);
    const merged = mergeAffinityStatsIntoRealmDoc(raw, item.entries);
    addedByRealm[item.realm] = merged.addedCount;
    const tmp = `${fp}.tmp.${process.pid}`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(merged.doc, null, 2)}\n`, "utf8");
      fs.renameSync(tmp, fp);
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) {
          fs.unlinkSync(tmp);
        }
      } catch {
        // Best-effort cleanup of failed atomic temp file.
      }
      throw err;
    }
  }

  syncAssetsManifestForDataDir(params.assetsDataDir);
  // The snapshots are indexed too, and may sit in another assets tree than `assetsDataDir`.
  syncAssetsManifestForDataSubdir(params.trade2MetaDir);
  return {
    diskBytes: meta.diskBytes,
    totalAssetsDataBytes: budgetedDataDirBytes(params.assetsDataDir),
    addedByRealm,
  };
}
