// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import {
  BetterDirectionSchema,
  Pob2SkillQualityStatSchema,
  RealmTranslationStatusSchema,
  StatI18nTierSchema,
} from "./common/schemas.js";
import { TRADE2_REALMS } from "./types.js";

export const Trade2RealmSchema = z.enum(TRADE2_REALMS);

export const Trade2LeagueEntrySchema = z.object({
  id: z.string().min(1),
  realm: z.string().optional(),
  text: z.string().optional(),
});

export const Trade2LeaguesDocSchema = z.object({
  result: z.array(Trade2LeagueEntrySchema),
});

export const Trade2ItemFlagsSchema = z.object({
  unique: z.boolean().optional(),
});

export const Trade2ItemEntrySchema = z.object({
  type: z.string().min(1),
  text: z.string().optional(),
  name: z.string().optional(),
  flags: Trade2ItemFlagsSchema.optional(),
});

export const Trade2ItemGroupSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  entries: z.array(Trade2ItemEntrySchema),
});

export const Trade2ItemsDocSchema = z.object({
  result: z.array(Trade2ItemGroupSchema),
});

export const Trade2StatEntrySchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  type: z.string().min(1),
});

export const Trade2StatGroupSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  entries: z.array(Trade2StatEntrySchema),
});

export const Trade2StatsDocSchema = z.object({
  result: z.array(Trade2StatGroupSchema),
});

export const Pob2BaseReqSchema = z.object({
  level: z.number().int().nonnegative().optional(),
  str: z.number().int().nonnegative().optional(),
  dex: z.number().int().nonnegative().optional(),
  int: z.number().int().nonnegative().optional(),
});

export const Pob2BaseItemSchema = z.object({
  name: z.string().min(1),
  type: z.string().min(1),
  subType: z.string().optional(),
  baseSlug: z.string().min(1),
  implicit: z.string().optional(),
  tags: z.array(z.string().min(1)),
  socketLimit: z.number().int().nonnegative().optional(),
  req: Pob2BaseReqSchema.optional(),
});
export type Pob2BaseItem = z.infer<typeof Pob2BaseItemSchema>;

export const Pob2UniqueItemSchema = z.object({
  name: z.string().min(1),
  baseType: z.string().min(1),
  itemClass: z.string().min(1),
  league: z.string().optional(),
  source: z.string().optional(),
  variantCount: z.number().int().positive(),
  mods: z.array(z.string()),
});
export type Pob2UniqueItem = z.infer<typeof Pob2UniqueItemSchema>;

export const Pob2GemKindSchema = z.enum(["Active", "Support", "Meta", "Spirit"]);
export type Pob2GemKind = z.infer<typeof Pob2GemKindSchema>;

export const Pob2GemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  gameId: z.string().min(1),
  variantId: z.string().min(1),
  grantedEffectId: z.string().min(1),
  secondaryGrantedEffectId: z.string().min(1).optional(),
  additionalGrantedEffectIds: z.array(z.string().min(1)).optional(),
  gemKind: Pob2GemKindSchema,
  isSupport: z.boolean(),
  isLineage: z.boolean(),
  isItemGranted: z.boolean().optional(),
  supportTier: z.number().int().min(1).max(5).optional(),
  gemFamily: z.string().optional(),
  tags: z.array(z.string().min(1)),
  naturalMaxLevel: z.number().int().positive(),
  reqStr: z.number().int().nonnegative(),
  reqDex: z.number().int().nonnegative(),
  reqInt: z.number().int().nonnegative(),
  spiritCost: z.number().int().nonnegative().optional(),
  qualityStats: z.array(Pob2SkillQualityStatSchema).optional(),
  altQualityStats: z.array(Pob2SkillQualityStatSchema).optional(),
});
export type Pob2Gem = z.infer<typeof Pob2GemSchema>;

export const Pob2EssenceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  rawTier: z.number().int().positive(),
  displayTier: z.number().int().positive(),
  essenceType: z.string().min(1),
  modsBySlot: z.record(z.string(), z.string()),
});
export type Pob2Essence = z.infer<typeof Pob2EssenceSchema>;

export const Pob2RuneKindSchema = z.enum([
  "Rune",
  "SoulCore",
  "Idol",
  "Talisman",
  "AbyssalEye",
  "CongealedMist",
]);
export type Pob2RuneKind = z.infer<typeof Pob2RuneKindSchema>;

export const Pob2RuneSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: Pob2RuneKindSchema,
  reqLevel: z.number().int().nonnegative(),
  isSocketBound: z.boolean(),
  limit: z.number().int().positive().optional(),
  limitId: z.string().min(1).optional(),
  slots: z.record(z.string(), z.array(z.string())),
  bondedSlots: z.record(z.string(), z.array(z.string())).optional(),
});
export type Pob2Rune = z.infer<typeof Pob2RuneSchema>;

export const Pob2QuestRewardFormatSchema = z.enum([
  "legacy",
  "act_type_area_1_0",
  "tree_nodes_1_0",
]);

export const Pob2QuestRewardSchema = z.object({
  id: z.string().min(1),
  act: z.number().int().min(1).max(6),
  description: z.string().min(1).optional(),
  rewardType: z.string().min(1),
  area: z.string().min(1),
  info: z.string().min(1).optional(),
  quest: z.string().min(1),
  reward: z.string().min(1),
  stat: z.string().optional(),
  amount: z.number().optional(),
  questPoints: z.number().int().nonnegative().optional(),
  options: z.array(z.string().min(1)).optional(),
  areaLevel: z.number().int().nonnegative().optional(),
  useConfig: z.boolean().optional(),
  isPermanent: z.boolean(),
  formatVersion: Pob2QuestRewardFormatSchema,
});
export type Pob2QuestReward = z.infer<typeof Pob2QuestRewardSchema>;

export const Pob2SpectreSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  monsterTypeId: z.string().min(1),
  spiritCost: z.number().nonnegative(),
  companionCost: z.number().nonnegative().optional(),
  monsterCategory: z.string().optional(),
  monsterTags: z.array(z.string().min(1)).optional(),
  lifeMultiplier: z.number().nonnegative(),
  damageMultiplier: z.number().nonnegative(),
  damageSpread: z.number().nonnegative(),
  attackTime: z.number().nonnegative(),
  areas: z.array(z.string().min(1)),
  skills: z.array(z.string().min(1)),
  tameable: z.boolean(),
  bindable: z.boolean(),
});
export type Pob2Spectre = z.infer<typeof Pob2SpectreSchema>;

export const RealmNamesSchema = z.object({
  intl: z.string().min(1),
  tw: z.string().min(1),
  cn: z.string().min(1),
});
export type RealmNames = z.infer<typeof RealmNamesSchema>;

export const TabletBaseDictEntrySchema = z.object({
  canonicalEn: z.string().min(1),
  slug: z.string().min(1),
  itemClassId: z.literal("map.tablet"),
  implicitStatId: z.string().min(1),
  baseUsesMax: z.number().int().positive(),
  realmNames: RealmNamesSchema,
  legacyAliases: z.array(z.string().min(1)),
});
export type TabletBaseDictEntry = z.infer<typeof TabletBaseDictEntrySchema>;

export const TabletUniqueDictEntrySchema = z.object({
  canonicalEn: z.string().min(1),
  canonicalBase: z.string().min(1),
  usesMax: z.union([z.literal(1), z.literal(10)]),
  isOneUseFullCharge: z.boolean(),
  minUsesTradeFilter: z.union([z.literal(1), z.literal(10)]),
  reverseBetterRoll: z.boolean(),
  realmNames: RealmNamesSchema,
  riskNote: z.string().min(1),
});
export type TabletUniqueDictEntry = z.infer<typeof TabletUniqueDictEntrySchema>;

export const RelicSizeCategorySchema = z.enum(["small", "medium", "large"]);

export const RelicBaseDictEntrySchema = z.object({
  canonicalEn: z.string().min(1),
  slug: z.string().min(1),
  itemClassId: z.literal("sanctum.relic"),
  width: z.number().int().min(1).max(4),
  height: z.number().int().min(1).max(4),
  sizeCategory: RelicSizeCategorySchema,
  realmNames: RealmNamesSchema,
  aliases: z.array(z.string().min(1)),
});
export type RelicBaseDictEntry = z.infer<typeof RelicBaseDictEntrySchema>;

export const TriRealmTabletRelicDictSchema = z.object({
  schemaVersion: z.string().min(1),
  usesPseudoStat: z.literal("pseudo.pseudo_number_of_uses_remaining"),
  usesLabels: RealmNamesSchema,
  buyoutStatusLock: z.literal("securable"),
  tabletBases: z.array(TabletBaseDictEntrySchema).min(1),
  tabletUniques: z.array(TabletUniqueDictEntrySchema).min(1),
  oneUseUniqueNames: z.array(z.string().min(1)).min(1),
  relicBases: z.array(RelicBaseDictEntrySchema).min(1),
});
export type TriRealmTabletRelicDict = z.infer<typeof TriRealmTabletRelicDictSchema>;

export const CrossRealmStatEntrySchema = z.object({
  statId: z.string().min(1),
  group: z.string().min(1),
  intl: z.string().min(1),
  tw: z.string().min(1),
  cn: z.string().min(1),
  intlTexts: z.array(z.string().min(1)).min(1),
  twTexts: z.array(z.string().min(1)).min(1),
  cnTexts: z.array(z.string().min(1)).min(1),
  twFallback: z.boolean(),
  cnFallback: z.boolean(),
  twStatus: RealmTranslationStatusSchema,
  cnStatus: RealmTranslationStatusSchema,
  tier: StatI18nTierSchema,
  better: BetterDirectionSchema.optional(),
});
export type CrossRealmStatEntry = z.infer<typeof CrossRealmStatEntrySchema>;

export const MissingTranslationEntrySchema = z.object({
  statId: z.string().min(1),
  group: z.string().min(1),
  tier: StatI18nTierSchema,
  intlText: z.string().min(1),
  missingRealms: z.array(z.enum(["tw", "cn"])).min(1),
  twStatus: RealmTranslationStatusSchema,
  cnStatus: RealmTranslationStatusSchema,
  suggestedPobtoolsZh: z.string().min(1).optional(),
  suggestedEe2Tw: z.string().min(1).optional(),
});
export type MissingTranslationEntry = z.infer<typeof MissingTranslationEntrySchema>;

export const CrossRealmStatMapSchema = z.object({
  poe2Patch: z.string().min(1),
  totalStats: z.number().int().nonnegative(),
  duplicateStatIdCount: z.number().int().nonnegative(),
  twTranslatedCount: z.number().int().nonnegative(),
  cnTranslatedCount: z.number().int().nonnegative(),
  twVerbatimCount: z.number().int().nonnegative(),
  cnVerbatimCount: z.number().int().nonnegative(),
  twCoveragePct: z.number().min(0).max(100),
  cnCoveragePct: z.number().min(0).max(100),
  entries: z.array(CrossRealmStatEntrySchema),
  missingTranslations: z.array(MissingTranslationEntrySchema),
  realmOnlyStats: z.object({
    tw: z.record(z.string().min(1), z.array(z.string().min(1))),
    cn: z.record(z.string().min(1), z.array(z.string().min(1))),
  }),
});
export type CrossRealmStatMap = z.infer<typeof CrossRealmStatMapSchema>;

export const ColumnValueTypeSchema = z.enum([
  "string",
  "number",
  "boolean",
  "array",
  "object",
  "null",
]);
export type ColumnValueType = z.infer<typeof ColumnValueTypeSchema>;

export const TableColumnShapeSchema = z.object({
  field: z.string().min(1),
  types: z.array(ColumnValueTypeSchema).min(1),
  nullable: z.boolean(),
  optional: z.boolean(),
  presenceRatio: z.number().min(0).max(1),
});
export type TableColumnShape = z.infer<typeof TableColumnShapeSchema>;

export const TableSchemaFingerprintSchema = z.object({
  tableName: z.string().min(1),
  keyField: z.string().min(1),
  rowCount: z.number().int().nonnegative(),
  minExpectedRows: z.number().int().nonnegative(),
  columnCount: z.number().int().nonnegative(),
  keyShapeHash: z.string().regex(/^[a-f0-9]{64}$/),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  requiredKeys: z.array(z.string().min(1)),
  columns: z.array(TableColumnShapeSchema),
});
export type TableSchemaFingerprint = z.infer<typeof TableSchemaFingerprintSchema>;

export const SchemaFingerprintsFileSchema = z.object({
  schemaVersion: z.string().min(1),
  poe2Patch: z.string().min(1),
  generatedAt: z.string().min(1),
  overallHash: z.string().regex(/^[a-f0-9]{64}$/),
  tables: z.record(z.string(), TableSchemaFingerprintSchema),
});
export type SchemaFingerprintsFile = z.infer<typeof SchemaFingerprintsFileSchema>;

export const FingerprintViolationKindSchema = z.enum([
  "MISSING_TABLE",
  "ROW_COUNT_DROP",
  "REMOVED_COLUMN",
  "COLUMN_TYPE_CHANGED",
  "REQUIRED_FIELD_BROKE",
  "ADDED_TABLE",
  "ADDED_COLUMN",
]);
export type FingerprintViolationKind = z.infer<typeof FingerprintViolationKindSchema>;

export const FingerprintViolationSchema = z.object({
  tableName: z.string().min(1),
  field: z.string().optional(),
  kind: FingerprintViolationKindSchema,
  severity: z.enum(["breaking", "warning"]),
  message: z.string().min(1),
});
export type FingerprintViolation = z.infer<typeof FingerprintViolationSchema>;

export const TableVersionDiffSchema = z.object({
  tableName: z.string().min(1),
  baselineRows: z.number().int().nonnegative(),
  candidateRows: z.number().int().nonnegative(),
  addedKeys: z.array(z.string()),
  removedKeys: z.array(z.string()),
  modifiedKeys: z.array(z.string()),
  structuralBreaks: z.array(FingerprintViolationSchema),
});
export type TableVersionDiff = z.infer<typeof TableVersionDiffSchema>;

export const PipelineVersionDiffReportSchema = z.object({
  fromVersion: z.string().min(1),
  toVersion: z.string().min(1),
  hasBreakingChanges: z.boolean(),
  hasDrift: z.boolean(),
  missingTranslationsCount: z.number().int().nonnegative(),
  tables: z.array(TableVersionDiffSchema),
  summaryLines: z.array(z.string()),
});
export type PipelineVersionDiffReport = z.infer<typeof PipelineVersionDiffReportSchema>;

export class SchemaValidationError extends Error {
  readonly label: string;
  readonly issues: readonly string[];

  constructor(label: string, issues: readonly string[]) {
    super(`Zod validation failed for ${label}: ${issues.join("; ")}`);
    this.name = "SchemaValidationError";
    this.label = label;
    this.issues = issues;
  }
}

export function parseWithSchema<T>(schema: z.ZodType<T>, raw: unknown, label: string): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const pathStr = issue.path.length > 0 ? issue.path.join(".") : "<root>";
      return `${pathStr}: ${issue.message}`;
    });
    throw new SchemaValidationError(label, issues);
  }
  return result.data;
}
