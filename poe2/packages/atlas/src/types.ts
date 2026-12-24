// SPDX-License-Identifier: GPL-3.0-only

export const ATLAS_SUBTREE_IDS = [
  "main",
  "ritual",
  "breach",
  "delirium",
  "abyss",
  "incursion",
  "expedition",
] as const;

export type AtlasSubtreeId = (typeof ATLAS_SUBTREE_IDS)[number];

export const GENESIS_BRANCH_IDS = ["currency", "amulet", "ring", "belt", "breachstone"] as const;

export type GenesisBranchId = (typeof GENESIS_BRANCH_IDS)[number];

export const ATLAS_MASTER_IDS = ["jado", "doryani", "hilda"] as const;
export type AtlasMasterId = (typeof ATLAS_MASTER_IDS)[number];

export type AtlasNodeKind = "root" | "small" | "notable" | "keystone";
export type AtlasTreeKind = "atlas" | "genesis" | "masters";

export interface AtlasVariantEffect {
  readonly effectId: number;
  readonly statsEn: readonly string[];
  readonly statsCn: readonly string[];
}

export interface AtlasSubtreeMeta {
  readonly id: AtlasSubtreeId;
  readonly rootNodeId: number;
  readonly rootKey: string;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly maxPoints: number;
}

export interface AtlasNode {
  readonly id: number;
  readonly key: string;
  readonly subtree: AtlasSubtreeId;
  readonly kind: AtlasNodeKind;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly statsEn: readonly string[];
  readonly statsCn: readonly string[];
  readonly adj: readonly number[];
  readonly variants?: readonly AtlasVariantEffect[] | undefined;
}

export interface AtlasTreeBundle {
  readonly schemaVersion: 1;
  readonly patch: string;
  readonly tree: "atlas";
  readonly totalPoints: number;
  readonly subtrees: readonly AtlasSubtreeMeta[];
  readonly nodes: readonly AtlasNode[];
}

export interface GenesisBranchMeta {
  readonly id: GenesisBranchId;
  readonly rootNodeId: number;
  readonly slotNodeId: number;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly baseMaxPoints: number;
}

export interface GenesisNode {
  readonly id: number;
  readonly key: string;
  readonly branch: GenesisBranchId;
  readonly kind: AtlasNodeKind;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly statsEn: readonly string[];
  readonly statsCn: readonly string[];
  readonly adj: readonly number[];
}

export interface GenesisTreeBundle {
  readonly schemaVersion: 1;
  readonly patch: string;
  readonly tree: "genesis";
  readonly branches: readonly GenesisBranchMeta[];
  readonly nodes: readonly GenesisNode[];
}

export interface AtlasMasterMeta {
  readonly id: AtlasMasterId;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly schoolEn: string;
  readonly schoolCn: string;
  readonly picksMax: number;
}

export interface AtlasMasterNode {
  readonly id: string;
  readonly master: AtlasMasterId;
  readonly tier: number;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly statsEn: readonly string[];
  readonly statsCn: readonly string[];
}

export interface AtlasMastersBundle {
  readonly schemaVersion: 1;
  readonly patch: string;
  readonly tree: "masters";
  readonly masters: readonly AtlasMasterMeta[];
  readonly nodes: readonly AtlasMasterNode[];
}

export interface CxCatalogItem {
  readonly key: string;
  readonly metadata: string;
  readonly en: string;
  readonly cn: string;
  readonly category: string;
}

export interface CxCatalogBundle {
  readonly schemaVersion: 1;
  readonly patch: string;
  readonly items: readonly CxCatalogItem[];
}

export interface AtlasQueryMatch {
  readonly tree: AtlasTreeKind;
  readonly id: string;
  readonly numericId?: number | undefined;
  readonly subtreeOrBranch: string;
  readonly kind: string;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly statsEn: readonly string[];
  readonly statsCn: readonly string[];
  readonly variantCount: number;
}

export interface AtlasStore {
  readonly atlas: AtlasTreeBundle;
  readonly genesis: GenesisTreeBundle;
  readonly masters: AtlasMastersBundle;
  readonly cxCatalog: CxCatalogBundle;
  readonly atlasById: ReadonlyMap<number, AtlasNode>;
  readonly genesisById: ReadonlyMap<number, GenesisNode>;
  readonly masterById: ReadonlyMap<string, AtlasMasterNode>;
  readonly cxByKey: ReadonlyMap<string, CxCatalogItem>;
  readonly cxByMetadata: ReadonlyMap<string, CxCatalogItem>;
  readonly cxByEnLower: ReadonlyMap<string, CxCatalogItem>;
  readonly cxByCn: ReadonlyMap<string, CxCatalogItem>;
  readonly totalNodeCount: number;
}
