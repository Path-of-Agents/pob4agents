// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { parseJsonSafely, TOTAL_BUNDLE_BUDGET_BYTES } from "../guards.js";
import { parseWithSchema } from "../schemas.js";
import { isRecord } from "../types.js";
import { syncAssetsManifestForDataDir } from "./assets_manifest.js";
import { deterministicGzip, writeGzipAtomic } from "./gzip_io.js";
import { readGzJsonFile } from "./ssot_staging.js";

export const AFFINITY_CATALOG_FILE = "affinity_catalog.json.gz";
const AFFINITY_STAT_PREFIXES = [
  "explicit.stat_1867001943|",
  "explicit.stat_3850797892|",
  "explicit.stat_2541588780|",
] as const;

export const AFFINITY_STAT_ID_RE =
  /^explicit\.stat_(?:1867001943|3850797892|2541588780)\|[1-9]\d*$/;

const AffinityTierSchema = z.enum(["lesser", "moderate", "greater"]);
const AffinityTagSchema = z.enum([
  "Ailment",
  "Armour",
  "Attack",
  "Aura",
  "Caster",
  "Chaos",
  "Cold",
  "Critical",
  "Curse",
  "Energy Shield",
  "Evasion",
  "Fire",
  "Life",
  "Lightning",
  "Mana",
  "Minion",
  "Physical",
  "Resistance",
  "Speed",
]);
const AffinityConflictFlagSchema = z.enum([
  "ignore_fire_res_at_5",
  "ignore_cold_res_at_5",
  "ignore_lightning_res_at_5",
  "ignite_fire_res_reduction_at_5",
  "zero_chaos_res_at_6",
  "rage_generation_at_1",
  "spell_life_cost_at_1",
  "life_scaling_at_1",
  "low_life_trigger_at_5",
  "low_life_trigger_at_6",
  "chaos_res_scaling_at_1",
  "chaos_res_scaling_at_2",
]);

export type PipelineAffinityTier = z.infer<typeof AffinityTierSchema>;
export type PipelineAffinityTag = z.infer<typeof AffinityTagSchema>;
export type PipelineAffinityConflictFlag = z.infer<typeof AffinityConflictFlagSchema>;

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

export interface ParsedPoe2DbAffinityCard {
  readonly name: string;
  readonly tag: string;
  readonly thresholds: readonly { readonly minItems: number; readonly effect: string }[];
}

export interface ParsedPoe2DbAffinityPage {
  readonly ruleText: string;
  readonly cards: readonly ParsedPoe2DbAffinityCard[];
}

export interface RawTrade2AffinityEntry {
  readonly id: string;
  readonly text: string;
  readonly type: string;
}

const HTML_ENTITY_MAP: ReadonlyMap<string, string> = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&apos;", "'"],
  ["&nbsp;", " "],
]);

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (tok) => HTML_ENTITY_MAP.get(tok) ?? tok)
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

function stripHtmlTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

export function parsePoe2DbAffinityPage(htmlText: string): ParsedPoe2DbAffinityPage {
  const ruleMatch = /<div class="keyword-body">([\s\S]*?)<\/div>\s*<\/div>/i.exec(htmlText);
  const ruleText = ruleMatch?.[1] !== undefined ? stripHtmlTags(ruleMatch[1]) : "";
  const cards: ParsedPoe2DbAffinityCard[] = [];
  const parts = htmlText.split('<div class="d-flex border-top rounded">').slice(1);
  for (const part of parts) {
    const chunk = part.split('<div class="col">')[0] ?? "";
    const bodyMatch = /<div class="flex-grow-1 ms-2">([\s\S]*)/.exec(chunk);
    if (bodyMatch?.[1] === undefined) {
      continue;
    }
    const body = bodyMatch[1];
    const nameMatch = /^\s*([^<]+?)\s*<div/.exec(body);
    if (nameMatch?.[1] === undefined) {
      continue;
    }
    const name = decodeHtmlEntities(nameMatch[1]).trim();
    let tag = "";
    const thresholds: { minItems: number; effect: string }[] = [];
    const divRe = /<div>([\s\S]*?)<\/div>/g;
    let m = divRe.exec(body);
    while (m !== null) {
      const text = stripHtmlTags(m[1] ?? "");
      const tagMatch = /^(?:Tag|标签|標籤):\s*(.+)$/.exec(text);
      if (tagMatch?.[1] !== undefined) {
        tag = tagMatch[1].trim();
      } else {
        const thrMatch = /^(\d+):\s*(.+)$/.exec(text);
        if (thrMatch?.[1] !== undefined && thrMatch[2] !== undefined) {
          const minItems = Number.parseInt(thrMatch[1], 10);
          if (Number.isInteger(minItems) && minItems >= 1 && minItems <= 7) {
            thresholds.push({ minItems, effect: thrMatch[2].trim() });
          }
        }
      }
      m = divRe.exec(body);
    }
    if (name.length > 0 && tag.length > 0 && thresholds.length > 0) {
      cards.push({ name, tag, thresholds });
    }
  }
  return { ruleText, cards };
}

export function isAffinityStatId(statId: string): boolean {
  return AFFINITY_STAT_PREFIXES.some((prefix) => statId.startsWith(prefix));
}

export function extractAffinityTradeEntries(statsDoc: unknown): RawTrade2AffinityEntry[] {
  if (!isRecord(statsDoc) || !Array.isArray(statsDoc.result)) {
    return [];
  }
  const byId = new Map<string, RawTrade2AffinityEntry>();
  for (const grp of statsDoc.result) {
    if (!isRecord(grp) || !Array.isArray(grp.entries)) {
      continue;
    }
    for (const entry of grp.entries) {
      if (!isRecord(entry)) {
        continue;
      }
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      const text = typeof entry.text === "string" ? entry.text.trim() : "";
      const type = typeof entry.type === "string" ? entry.type.trim() : "explicit";
      if (isAffinityStatId(id) && text.length > 0 && !byId.has(id)) {
        byId.set(id, { id, text, type });
      }
    }
  }
  return [...byId.values()].sort(compareStatIds);
}

function compareStatIds(a: { readonly id: string }, b: { readonly id: string }): number {
  const [pa = "", ia = "0"] = a.id.split("|");
  const [pb = "", ib = "0"] = b.id.split("|");
  const tierOrder = (p: string): number =>
    p === "explicit.stat_1867001943" ? 0 : p === "explicit.stat_3850797892" ? 1 : 2;
  const dt = tierOrder(pa) - tierOrder(pb);
  if (dt !== 0) {
    return dt;
  }
  return Number.parseInt(ia, 10) - Number.parseInt(ib, 10);
}

function tierFromStatId(statId: string): PipelineAffinityTier {
  if (statId.startsWith("explicit.stat_1867001943|")) {
    return "lesser";
  }
  if (statId.startsWith("explicit.stat_3850797892|")) {
    return "moderate";
  }
  if (statId.startsWith("explicit.stat_2541588780|")) {
    return "greater";
  }
  throw new Error(`Unexpected affinity statId prefix: ${statId}`);
}

function deriveConflictFlags(
  tag: PipelineAffinityTag,
  thresholds: readonly { readonly minItems: number; readonly effectEn: string }[],
): PipelineAffinityConflictFlag[] {
  const flags = new Set<PipelineAffinityConflictFlag>();
  const hasPhysTakenAsChaos = thresholds.some((t) =>
    t.effectEn.toLowerCase().includes("taken as chaos damage"),
  );
  for (const t of thresholds) {
    const low = t.effectEn.toLowerCase();
    if (t.minItems === 5 && low.includes("ignore enemy fire resistance")) {
      flags.add("ignore_fire_res_at_5");
    }
    if (t.minItems === 5 && low.includes("ignore enemy cold resistance")) {
      flags.add("ignore_cold_res_at_5");
    }
    if (t.minItems === 5 && low.includes("ignore enemy lightning resistance")) {
      flags.add("ignore_lightning_res_at_5");
    }
    if (
      t.minItems === 5 &&
      low.includes("enemies ignited by you have") &&
      low.includes("fire resistance")
    ) {
      flags.add("ignite_fire_res_reduction_at_5");
    }
    if (t.minItems === 6 && low.includes("chaos resistance of enemies in your presence is 0")) {
      flags.add("zero_chaos_res_at_6");
    }
    if (t.minItems === 1 && /\bgain\s+\d+\s+rage\b/.test(low)) {
      flags.add("rage_generation_at_1");
    }
    if (t.minItems === 1 && low.includes("spell mana cost converted to life cost")) {
      flags.add("spell_life_cost_at_1");
    }
    if (t.minItems === 5 && low.includes("while you are on low life")) {
      flags.add("low_life_trigger_at_5");
    }
    if (t.minItems === 6 && low.includes("when you reach low life")) {
      flags.add("low_life_trigger_at_6");
    }
    if (!hasPhysTakenAsChaos && t.minItems === 1 && /\+\d+%\s+to\s+chaos\s+resistance/.test(low)) {
      flags.add("chaos_res_scaling_at_1");
    }
    if (!hasPhysTakenAsChaos && t.minItems === 2 && /\+\d+%\s+to\s+chaos\s+resistance/.test(low)) {
      flags.add("chaos_res_scaling_at_2");
    }
  }
  if (tag === "Life" && !flags.has("spell_life_cost_at_1")) {
    flags.add("life_scaling_at_1");
  }
  return [...flags].sort();
}

function makeAffinityKey(nameEn: string): string {
  return nameEn
    .toLowerCase()
    .replace(/\s+affinity$/i, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export interface BuildAffinityCatalogInput {
  readonly patch: string;
  readonly intlStatsDoc: unknown;
  readonly cnStatsDoc: unknown;
  readonly twStatsDoc: unknown;
  readonly poe2dbUsHtml: string;
  readonly poe2dbCnHtml: string;
  readonly poe2dbTwHtml: string;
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

  if (intlEntries.length === 0) {
    throw new Error("No official Trade2 Affinity entries found in intl stats payload.");
  }

  const entries: PipelineAffinityEntry[] = [];
  for (const intlEnt of intlEntries) {
    const nameEn = intlEnt.text.replace(/^Grants\s+/i, "").trim();
    const usCard = usByName.get(nameEn);
    const cnCard = cnByName.get(nameEn);
    const twCard = twByName.get(nameEn);
    if (usCard === undefined || cnCard === undefined) {
      throw new Error(
        `Missing poe2db US/CN card for official affinity '${nameEn}' (${intlEnt.id}).`,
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
    const grantTextCn = cnById.get(intlEnt.id) ?? `获得 ${nameEn}`;
    const grantTextTw = twById.get(intlEnt.id) ?? `賦予${nameEn}`;
    entries.push({
      statId: intlEnt.id,
      tier,
      key: makeAffinityKey(nameEn),
      nameEn,
      nameCn: cnCard.name,
      nameTw: twCard?.name ?? nameEn,
      grantTextEn: intlEnt.text,
      grantTextCn,
      grantTextTw,
      requiredTags: [parsedTag],
      thresholds,
      conflictFlags: deriveConflictFlags(parsedTag, thresholds),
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

export function sumDirectoryBytes(dirPath: string): number {
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += sumDirectoryBytes(full);
    } else if (entry.isFile()) {
      total += fs.statSync(full).size;
    }
  }
  return total;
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
      totalAssetsDataBytes: fs.existsSync(assetsDataDir) ? sumDirectoryBytes(assetsDataDir) : 0,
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
    if (intlMap.get(e.statId) === e.grantTextEn) {
      intlMatchedCount += 1;
    } else {
      violations.push(`intl_stats.json missing or mismatched '${e.statId}' (${e.grantTextEn})`);
    }
    if (cnMap.get(e.statId) === e.grantTextCn) {
      cnMatchedCount += 1;
    } else {
      violations.push(`cn_stats.json missing or mismatched '${e.statId}' (${e.grantTextCn})`);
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

  const totalAssetsDataBytes = sumDirectoryBytes(assetsDataDir);
  if (totalAssetsDataBytes > budgetBytes) {
    violations.push(`assets/data size ${totalAssetsDataBytes} B exceeds budget ${budgetBytes} B`);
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
    sumDirectoryBytes(params.assetsDataDir) - existingBytes + gz.gzBuffer.byteLength;
  if (projectedTotal > budgetBytes) {
    throw new Error(
      `BLOCK_FATAL: Projected assets/data size ${projectedTotal} B exceeds ${budgetBytes} B.`,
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
    fs.writeFileSync(tmp, `${JSON.stringify(merged.doc, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, fp);
  }

  syncAssetsManifestForDataDir(params.assetsDataDir);
  return {
    diskBytes: meta.diskBytes,
    totalAssetsDataBytes: sumDirectoryBytes(params.assetsDataDir),
    addedByRealm,
  };
}
