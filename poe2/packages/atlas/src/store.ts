// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  AppError,
  EXIT_CODES,
  foldSearchText,
  isRecord,
  isUnknownArray,
  readOptionalNumber,
  readOptionalString,
  readStringArray,
} from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  ATLAS_MASTER_IDS,
  ATLAS_SUBTREE_IDS,
  type AtlasMasterId,
  type AtlasMasterMeta,
  type AtlasMasterNode,
  type AtlasMastersBundle,
  type AtlasNode,
  type AtlasNodeKind,
  type AtlasQueryMatch,
  type AtlasStore,
  type AtlasSubtreeId,
  type AtlasSubtreeMeta,
  type AtlasTreeBundle,
  type AtlasTreeKind,
  type AtlasVariantEffect,
  type CxCatalogBundle,
  type CxCatalogItem,
  GENESIS_BRANCH_IDS,
  type GenesisBranchId,
  type GenesisBranchMeta,
  type GenesisNode,
  type GenesisTreeBundle,
} from "./types.js";

export const ATLAS_ASSET_FILENAMES = {
  atlas: "atlas_1_0.json.gz",
  genesis: "genesis_1_0.json.gz",
  masters: "atlas_masters_1_0.json.gz",
  cxCatalog: "cx_catalog_1_0.json.gz",
} as const;

const SUBTREE_SET: ReadonlySet<string> = new Set(ATLAS_SUBTREE_IDS);
const BRANCH_SET: ReadonlySet<string> = new Set(GENESIS_BRANCH_IDS);
const MASTER_SET: ReadonlySet<string> = new Set(ATLAS_MASTER_IDS);
const KIND_SET: ReadonlySet<string> = new Set(["root", "small", "notable", "keystone"]);

function assetError(message: string): AppError {
  return new AppError("POE2-ASSET-NOT-FOUND", "AssetMissing", message, {
    exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
  });
}

function readGzJson(absPath: string): unknown {
  if (!fs.existsSync(absPath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Atlas asset not found: ${absPath}`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      },
    );
  }
  const raw = zlib.gunzipSync(fs.readFileSync(absPath)).toString("utf8");
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

function parseNodeKind(raw: unknown, label: string): AtlasNodeKind {
  if (typeof raw === "string" && KIND_SET.has(raw)) {
    if (raw === "root" || raw === "small" || raw === "notable" || raw === "keystone") {
      return raw;
    }
  }
  throw assetError(`Invalid node kind in ${label}`);
}

function parseSubtreeId(raw: unknown, label: string): AtlasSubtreeId {
  if (typeof raw === "string" && SUBTREE_SET.has(raw)) {
    for (const id of ATLAS_SUBTREE_IDS) {
      if (id === raw) return id;
    }
  }
  throw assetError(`Invalid subtree id in ${label}`);
}

function parseBranchId(raw: unknown, label: string): GenesisBranchId {
  if (typeof raw === "string" && BRANCH_SET.has(raw)) {
    for (const id of GENESIS_BRANCH_IDS) {
      if (id === raw) return id;
    }
  }
  throw assetError(`Invalid genesis branch id in ${label}`);
}

function parseMasterId(raw: unknown, label: string): AtlasMasterId {
  if (typeof raw === "string" && MASTER_SET.has(raw)) {
    for (const id of ATLAS_MASTER_IDS) {
      if (id === raw) return id;
    }
  }
  throw assetError(`Invalid atlas master id in ${label}`);
}

function parseNumberArray(raw: unknown): number[] {
  if (!isUnknownArray(raw)) return [];
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item === "number" && Number.isInteger(item) && item > 0) {
      out.push(item);
    }
  }
  return out;
}

function parseVariantEffects(raw: unknown): AtlasVariantEffect[] | undefined {
  if (!isUnknownArray(raw) || raw.length === 0) {
    return undefined;
  }
  const out: AtlasVariantEffect[] = [];
  for (const row of raw) {
    if (!isRecord(row)) continue;
    const effectId = readOptionalNumber(row, "effectId");
    if (effectId === undefined || !Number.isInteger(effectId)) continue;
    out.push({
      effectId,
      statsEn: readStringArray(row, "statsEn"),
      statsCn: readStringArray(row, "statsCn"),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function parseAtlasTreeBundle(raw: unknown): AtlasTreeBundle {
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== 1 ||
    raw.tree !== "atlas" ||
    !isUnknownArray(raw.subtrees) ||
    !isUnknownArray(raw.nodes)
  ) {
    throw assetError("Malformed atlas_1_0.json.gz payload");
  }
  const patch = readOptionalString(raw, "patch") ?? "1.0.0";
  const totalPoints = readOptionalNumber(raw, "totalPoints") ?? 123;
  const subtrees: AtlasSubtreeMeta[] = [];
  for (const s of raw.subtrees) {
    if (!isRecord(s)) continue;
    const id = parseSubtreeId(s.id, "atlas.subtrees");
    const rootNodeId = readOptionalNumber(s, "rootNodeId");
    const rootKey = readOptionalString(s, "rootKey");
    const nameEn = readOptionalString(s, "nameEn");
    const nameCn = readOptionalString(s, "nameCn");
    const maxPoints = readOptionalNumber(s, "maxPoints");
    if (
      rootNodeId === undefined ||
      rootKey === undefined ||
      nameEn === undefined ||
      nameCn === undefined ||
      maxPoints === undefined
    ) {
      throw assetError(`Incomplete subtree metadata for '${id}'`);
    }
    subtrees.push({ id, rootNodeId, rootKey, nameEn, nameCn, maxPoints });
  }

  const nodes: AtlasNode[] = [];
  for (const n of raw.nodes) {
    if (!isRecord(n)) continue;
    const id = readOptionalNumber(n, "id");
    const key = readOptionalString(n, "key");
    if (id === undefined || !Number.isInteger(id) || key === undefined) {
      throw assetError("Malformed node entry in atlas_1_0.json.gz");
    }
    const variants = parseVariantEffects(n.variants);
    nodes.push({
      id,
      key,
      subtree: parseSubtreeId(n.subtree, `atlas.nodes[${id}]`),
      kind: parseNodeKind(n.kind, `atlas.nodes[${id}]`),
      nameEn: readOptionalString(n, "nameEn") ?? "",
      nameCn: readOptionalString(n, "nameCn") ?? "",
      statsEn: readStringArray(n, "statsEn"),
      statsCn: readStringArray(n, "statsCn"),
      adj: parseNumberArray(n.adj),
      ...(variants !== undefined ? { variants } : {}),
    });
  }
  return { schemaVersion: 1, patch, tree: "atlas", totalPoints, subtrees, nodes };
}

export function parseGenesisTreeBundle(raw: unknown): GenesisTreeBundle {
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== 1 ||
    raw.tree !== "genesis" ||
    !isUnknownArray(raw.branches) ||
    !isUnknownArray(raw.nodes)
  ) {
    throw assetError("Malformed genesis_1_0.json.gz payload");
  }
  const patch = readOptionalString(raw, "patch") ?? "1.0.0";
  const branches: GenesisBranchMeta[] = [];
  for (const b of raw.branches) {
    if (!isRecord(b)) continue;
    const id = parseBranchId(b.id, "genesis.branches");
    const rootNodeId = readOptionalNumber(b, "rootNodeId");
    const slotNodeId = readOptionalNumber(b, "slotNodeId");
    const nameEn = readOptionalString(b, "nameEn");
    const nameCn = readOptionalString(b, "nameCn");
    const baseMaxPoints = readOptionalNumber(b, "baseMaxPoints");
    if (
      rootNodeId === undefined ||
      slotNodeId === undefined ||
      nameEn === undefined ||
      nameCn === undefined ||
      baseMaxPoints === undefined
    ) {
      throw assetError(`Incomplete genesis branch metadata for '${id}'`);
    }
    branches.push({ id, rootNodeId, slotNodeId, nameEn, nameCn, baseMaxPoints });
  }
  const nodes: GenesisNode[] = [];
  for (const n of raw.nodes) {
    if (!isRecord(n)) continue;
    const id = readOptionalNumber(n, "id");
    const key = readOptionalString(n, "key");
    if (id === undefined || !Number.isInteger(id) || key === undefined) {
      throw assetError("Malformed node entry in genesis_1_0.json.gz");
    }
    nodes.push({
      id,
      key,
      branch: parseBranchId(n.branch, `genesis.nodes[${id}]`),
      kind: parseNodeKind(n.kind, `genesis.nodes[${id}]`),
      nameEn: readOptionalString(n, "nameEn") ?? "",
      nameCn: readOptionalString(n, "nameCn") ?? "",
      statsEn: readStringArray(n, "statsEn"),
      statsCn: readStringArray(n, "statsCn"),
      adj: parseNumberArray(n.adj),
    });
  }
  return { schemaVersion: 1, patch, tree: "genesis", branches, nodes };
}

export function parseAtlasMastersBundle(raw: unknown): AtlasMastersBundle {
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== 1 ||
    raw.tree !== "masters" ||
    !isUnknownArray(raw.masters) ||
    !isUnknownArray(raw.nodes)
  ) {
    throw assetError("Malformed atlas_masters_1_0.json.gz payload");
  }
  const patch = readOptionalString(raw, "patch") ?? "1.0.0";
  const masters: AtlasMasterMeta[] = [];
  for (const m of raw.masters) {
    if (!isRecord(m)) continue;
    const id = parseMasterId(m.id, "masters.masters");
    const nameEn = readOptionalString(m, "nameEn");
    const nameCn = readOptionalString(m, "nameCn");
    const schoolEn = readOptionalString(m, "schoolEn");
    const schoolCn = readOptionalString(m, "schoolCn");
    const picksMax = readOptionalNumber(m, "picksMax") ?? 4;
    if (
      nameEn === undefined ||
      nameCn === undefined ||
      schoolEn === undefined ||
      schoolCn === undefined
    ) {
      throw assetError(`Incomplete master metadata for '${id}'`);
    }
    masters.push({ id, nameEn, nameCn, schoolEn, schoolCn, picksMax });
  }
  const nodes: AtlasMasterNode[] = [];
  for (const n of raw.nodes) {
    if (!isRecord(n)) continue;
    const id = readOptionalString(n, "id");
    const nameEn = readOptionalString(n, "nameEn");
    const tier = readOptionalNumber(n, "tier");
    if (id === undefined || nameEn === undefined || tier === undefined) {
      throw assetError("Malformed master node in atlas_masters_1_0.json.gz");
    }
    nodes.push({
      id,
      master: parseMasterId(n.master, `masters.nodes[${id}]`),
      tier,
      nameEn,
      nameCn: readOptionalString(n, "nameCn") ?? "",
      statsEn: readStringArray(n, "statsEn"),
      statsCn: readStringArray(n, "statsCn"),
    });
  }
  return { schemaVersion: 1, patch, tree: "masters", masters, nodes };
}

export function parseCxCatalogBundle(raw: unknown): CxCatalogBundle {
  if (!isRecord(raw) || raw.schemaVersion !== 1 || !isUnknownArray(raw.items)) {
    throw assetError("Malformed cx_catalog_1_0.json.gz payload");
  }
  const patch = readOptionalString(raw, "patch") ?? "1.0.0";
  const items: CxCatalogItem[] = [];
  for (const row of raw.items) {
    if (!isRecord(row)) continue;
    const key = readOptionalString(row, "key");
    const metadata = readOptionalString(row, "metadata");
    const en = readOptionalString(row, "en");
    const category = readOptionalString(row, "category");
    if (key === undefined || metadata === undefined || en === undefined || category === undefined) {
      continue;
    }
    items.push({
      key,
      metadata,
      en,
      cn: readOptionalString(row, "cn") ?? "",
      category,
    });
  }
  return { schemaVersion: 1, patch, items };
}

export function createAtlasStoreFromBundles(params: {
  readonly atlas: AtlasTreeBundle;
  readonly genesis: GenesisTreeBundle;
  readonly masters: AtlasMastersBundle;
  readonly cxCatalog: CxCatalogBundle;
}): AtlasStore {
  const atlasById = new Map<number, AtlasNode>();
  for (const n of params.atlas.nodes) {
    atlasById.set(n.id, n);
  }
  const genesisById = new Map<number, GenesisNode>();
  for (const n of params.genesis.nodes) {
    genesisById.set(n.id, n);
  }
  const masterById = new Map<string, AtlasMasterNode>();
  for (const n of params.masters.nodes) {
    masterById.set(n.id, n);
  }
  const cxByKey = new Map<string, CxCatalogItem>();
  const cxByMetadata = new Map<string, CxCatalogItem>();
  const cxByEnLower = new Map<string, CxCatalogItem>();
  const cxByCn = new Map<string, CxCatalogItem>();
  for (const item of params.cxCatalog.items) {
    cxByKey.set(item.key, item);
    cxByMetadata.set(item.metadata, item);
    cxByEnLower.set(item.en.toLowerCase(), item);
    if (item.cn.length > 0 && !cxByCn.has(item.cn)) {
      cxByCn.set(item.cn, item);
    }
  }
  return {
    atlas: params.atlas,
    genesis: params.genesis,
    masters: params.masters,
    cxCatalog: params.cxCatalog,
    atlasById,
    genesisById,
    masterById,
    cxByKey,
    cxByMetadata,
    cxByEnLower,
    cxByCn,
    totalNodeCount:
      params.atlas.nodes.length + params.genesis.nodes.length + params.masters.nodes.length,
  };
}

export interface LoadAtlasStoreOptions {
  readonly assetsDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly useCache?: boolean | undefined;
}

const storeCache = new Map<string, AtlasStore>();

export function clearAtlasStoreCache(): void {
  storeCache.clear();
}

/**
 * Load all three PoE2 1.0 endgame trees (565 nodes) and the CX item catalog from SSOT `assets/data/`.
 */
export function loadAtlasStore(options: LoadAtlasStoreOptions = {}): AtlasStore {
  const env = options.env ?? process.env;
  const resolvedDataDir =
    options.dataDir !== undefined && options.dataDir.trim().length > 0
      ? path.resolve(options.dataDir)
      : locatePoe2Assets({
          assetsDir: options.assetsDir,
          env,
        }).dataDir;

  if (options.useCache !== false) {
    const cached = storeCache.get(resolvedDataDir);
    if (cached !== undefined) {
      return cached;
    }
  }

  const atlas = parseAtlasTreeBundle(
    readGzJson(path.join(resolvedDataDir, ATLAS_ASSET_FILENAMES.atlas)),
  );
  const genesis = parseGenesisTreeBundle(
    readGzJson(path.join(resolvedDataDir, ATLAS_ASSET_FILENAMES.genesis)),
  );
  const masters = parseAtlasMastersBundle(
    readGzJson(path.join(resolvedDataDir, ATLAS_ASSET_FILENAMES.masters)),
  );
  const cxCatalog = parseCxCatalogBundle(
    readGzJson(path.join(resolvedDataDir, ATLAS_ASSET_FILENAMES.cxCatalog)),
  );
  const store = createAtlasStoreFromBundles({ atlas, genesis, masters, cxCatalog });
  if (options.useCache !== false) {
    storeCache.set(resolvedDataDir, store);
  }
  return store;
}

export interface QueryAtlasNodesOptions {
  readonly tree?: AtlasTreeKind | "all" | undefined;
  readonly subtree?: string | undefined;
  readonly limit?: number | undefined;
}

/**
 * Search across all 565 Atlas / Genesis / Master nodes by numeric ID, key, EN/CN name,
 * subtree/branch, or stat text.
 */
export function queryAtlasNodes(
  store: AtlasStore,
  query: string,
  options: QueryAtlasNodesOptions = {},
): AtlasQueryMatch[] {
  const trimmed = query.trim();
  const folded = foldSearchText(trimmed);
  const treeFilter = options.tree ?? "all";
  const subFilter = options.subtree?.trim().toLowerCase();
  const limit = Math.max(1, Math.min(565, options.limit ?? 50));

  const exactMatches: AtlasQueryMatch[] = [];
  const partialMatches: AtlasQueryMatch[] = [];

  const pushMatch = (match: AtlasQueryMatch, isExact: boolean): void => {
    if (isExact) exactMatches.push(match);
    else partialMatches.push(match);
  };

  const isNumericQuery = /^\d+$/.test(trimmed);
  const numericTarget = isNumericQuery ? Number.parseInt(trimmed, 10) : null;

  if (treeFilter === "all" || treeFilter === "atlas") {
    for (const n of store.atlas.nodes) {
      if (subFilter !== undefined && subFilter.length > 0 && n.subtree !== subFilter) continue;
      const hitExact =
        (numericTarget !== null && n.id === numericTarget) ||
        foldSearchText(n.nameEn) === folded ||
        (n.nameCn.length > 0 && foldSearchText(n.nameCn) === folded) ||
        n.key.toLowerCase() === trimmed.toLowerCase();
      const hitPartial =
        folded.length === 0 ||
        foldSearchText(n.nameEn).includes(folded) ||
        foldSearchText(n.nameCn).includes(folded) ||
        n.key.toLowerCase().includes(trimmed.toLowerCase()) ||
        n.subtree === folded ||
        n.statsEn.some((s) => foldSearchText(s).includes(folded)) ||
        n.statsCn.some((s) => foldSearchText(s).includes(folded));
      if (hitExact || hitPartial) {
        pushMatch(
          {
            tree: "atlas",
            id: String(n.id),
            numericId: n.id,
            subtreeOrBranch: n.subtree,
            kind: n.kind,
            nameEn: n.nameEn,
            nameCn: n.nameCn,
            statsEn: n.statsEn,
            statsCn: n.statsCn,
            variantCount: n.variants?.length ?? 0,
          },
          hitExact,
        );
      }
    }
  }

  if (treeFilter === "all" || treeFilter === "genesis") {
    for (const n of store.genesis.nodes) {
      if (subFilter !== undefined && subFilter.length > 0 && n.branch !== subFilter) continue;
      const hitExact =
        (numericTarget !== null && n.id === numericTarget) ||
        foldSearchText(n.nameEn) === folded ||
        (n.nameCn.length > 0 && foldSearchText(n.nameCn) === folded) ||
        n.key.toLowerCase() === trimmed.toLowerCase();
      const hitPartial =
        folded.length === 0 ||
        foldSearchText(n.nameEn).includes(folded) ||
        foldSearchText(n.nameCn).includes(folded) ||
        n.key.toLowerCase().includes(trimmed.toLowerCase()) ||
        n.branch === folded ||
        n.statsEn.some((s) => foldSearchText(s).includes(folded)) ||
        n.statsCn.some((s) => foldSearchText(s).includes(folded));
      if (hitExact || hitPartial) {
        pushMatch(
          {
            tree: "genesis",
            id: String(n.id),
            numericId: n.id,
            subtreeOrBranch: n.branch,
            kind: n.kind,
            nameEn: n.nameEn,
            nameCn: n.nameCn,
            statsEn: n.statsEn,
            statsCn: n.statsCn,
            variantCount: 0,
          },
          hitExact,
        );
      }
    }
  }

  if (treeFilter === "all" || treeFilter === "masters") {
    for (const n of store.masters.nodes) {
      if (subFilter !== undefined && subFilter.length > 0 && n.master !== subFilter) continue;
      const hitExact =
        n.id.toLowerCase() === trimmed.toLowerCase() ||
        foldSearchText(n.nameEn) === folded ||
        (n.nameCn.length > 0 && foldSearchText(n.nameCn) === folded);
      const hitPartial =
        folded.length === 0 ||
        foldSearchText(n.nameEn).includes(folded) ||
        foldSearchText(n.nameCn).includes(folded) ||
        n.master === folded ||
        n.statsEn.some((s) => foldSearchText(s).includes(folded)) ||
        n.statsCn.some((s) => foldSearchText(s).includes(folded));
      if (hitExact || hitPartial) {
        pushMatch(
          {
            tree: "masters",
            id: n.id,
            subtreeOrBranch: n.master,
            kind: `T${n.tier}`,
            nameEn: n.nameEn,
            nameCn: n.nameCn,
            statsEn: n.statsEn,
            statsCn: n.statsCn,
            variantCount: 0,
          },
          hitExact,
        );
      }
    }
  }

  return [...exactMatches, ...partialMatches].slice(0, limit);
}

/**
 * Build an `extraMetaMap` (`Metadata/Items/...` -> canonical key) from `cxCatalog` so
 * `@pob4agents/market`'s `resolveCxPriceBook` prices all 671+ GGG CX items instead of only 36.
 */
export function buildCxMetadataKeyMap(catalog: CxCatalogBundle): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of catalog.items) {
    out[item.metadata] = item.key;
  }
  return out;
}
