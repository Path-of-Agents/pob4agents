// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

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

export const AtlasNodeKindSchema = z.enum(["root", "small", "notable", "keystone"]);
export type AtlasNodeKind = z.infer<typeof AtlasNodeKindSchema>;

export const AtlasVariantEffectSchema = z
  .object({
    effectId: z.number().int().nonnegative(),
    statsEn: z.array(z.string()),
    statsCn: z.array(z.string()),
  })
  .strict();

export type AtlasVariantEffect = z.infer<typeof AtlasVariantEffectSchema>;

export const AtlasSubtreeSchema = z
  .object({
    id: z.enum(ATLAS_SUBTREE_IDS),
    rootNodeId: z.number().int().positive(),
    rootKey: z.string().min(1),
    nameEn: z.string().min(1),
    nameCn: z.string().min(1),
    maxPoints: z.number().int().positive(),
  })
  .strict();

export const AtlasNodeSchema = z
  .object({
    id: z.number().int().positive(),
    key: z.string().min(1),
    subtree: z.enum(ATLAS_SUBTREE_IDS),
    kind: AtlasNodeKindSchema,
    nameEn: z.string(),
    nameCn: z.string(),
    statsEn: z.array(z.string()),
    statsCn: z.array(z.string()),
    adj: z.array(z.number().int().positive()),
    variants: z.array(AtlasVariantEffectSchema).exactOptional(),
  })
  .strict();

export const AtlasTreeAssetDocSchema = z
  .object({
    schemaVersion: z.literal(1),
    patch: z.string().min(1),
    tree: z.literal("atlas"),
    totalPoints: z.number().int().positive(),
    subtrees: z.array(AtlasSubtreeSchema),
    nodes: z.array(AtlasNodeSchema),
  })
  .strict();

export type AtlasTreeAssetDoc = z.infer<typeof AtlasTreeAssetDocSchema>;

export const GenesisBranchSchema = z
  .object({
    id: z.enum(GENESIS_BRANCH_IDS),
    rootNodeId: z.number().int().positive(),
    slotNodeId: z.number().int().positive(),
    nameEn: z.string().min(1),
    nameCn: z.string().min(1),
    baseMaxPoints: z.number().int().positive(),
  })
  .strict();

export const GenesisNodeSchema = z
  .object({
    id: z.number().int().positive(),
    key: z.string().min(1),
    branch: z.enum(GENESIS_BRANCH_IDS),
    kind: AtlasNodeKindSchema,
    nameEn: z.string(),
    nameCn: z.string(),
    statsEn: z.array(z.string()),
    statsCn: z.array(z.string()),
    adj: z.array(z.number().int().positive()),
  })
  .strict();

export const GenesisTreeAssetDocSchema = z
  .object({
    schemaVersion: z.literal(1),
    patch: z.string().min(1),
    tree: z.literal("genesis"),
    branches: z.array(GenesisBranchSchema),
    nodes: z.array(GenesisNodeSchema),
  })
  .strict();

export type GenesisTreeAssetDoc = z.infer<typeof GenesisTreeAssetDocSchema>;

export const AtlasMasterMetaSchema = z
  .object({
    id: z.enum(ATLAS_MASTER_IDS),
    nameEn: z.string().min(1),
    nameCn: z.string().min(1),
    schoolEn: z.string().min(1),
    schoolCn: z.string().min(1),
    picksMax: z.number().int().positive(),
  })
  .strict();

export const AtlasMasterNodeSchema = z
  .object({
    id: z.string().min(1),
    master: z.enum(ATLAS_MASTER_IDS),
    tier: z.number().int().min(1).max(4),
    nameEn: z.string().min(1),
    nameCn: z.string(),
    statsEn: z.array(z.string()),
    statsCn: z.array(z.string()),
  })
  .strict();

export const AtlasMastersAssetDocSchema = z
  .object({
    schemaVersion: z.literal(1),
    patch: z.string().min(1),
    tree: z.literal("masters"),
    masters: z.array(AtlasMasterMetaSchema),
    nodes: z.array(AtlasMasterNodeSchema),
  })
  .strict();

export type AtlasMastersAssetDoc = z.infer<typeof AtlasMastersAssetDocSchema>;

export const CxCatalogItemSchema = z
  .object({
    key: z.string().min(1),
    metadata: z.string().min(1),
    en: z.string().min(1),
    cn: z.string(),
    category: z.string().min(1),
  })
  .strict();

export const CxCatalogAssetDocSchema = z
  .object({
    schemaVersion: z.literal(1),
    patch: z.string().min(1),
    items: z.array(CxCatalogItemSchema),
  })
  .strict();

export type CxCatalogAssetDoc = z.infer<typeof CxCatalogAssetDocSchema>;
