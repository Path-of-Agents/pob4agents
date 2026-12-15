// SPDX-License-Identifier: GPL-3.0-only
import {
  type RawTrade2RealmDocs,
  type TabletBudget,
  TabletBudgetSchema,
  type TabletStrategy,
  TabletStrategySchema,
  type TabletVerdict,
} from "@pob4agents/schema";
import type { Realm, SecurableTrade2Status } from "../shared/guards.js";

export type { RawTrade2RealmDocs, TabletBudget, TabletStrategy, TabletVerdict };

export const TABLET_STRATEGIES: readonly TabletStrategy[] = TabletStrategySchema.options;
export const TABLET_BUDGETS: readonly TabletBudget[] = TabletBudgetSchema.options;

export const CANONICAL_TABLET_BASES: readonly string[] = [
  "Irradiated Tablet",
  "Breach Tablet",
  "Ritual Tablet",
  "Delirium Tablet",
  "Expedition Tablet",
  "Abyss Tablet",
  "Overseer Tablet",
  "Temple Tablet",
] as const;

export const ONE_USE_TABLET_UNIQUES: ReadonlySet<string> = new Set([
  "Mastered Domain",
  "The Grand Project",
  "Visions of Paradise",
  "Unforeseen Consequences",
]);

export const TEN_USE_TABLET_UNIQUES: ReadonlySet<string> = new Set([
  "Clear Skies",
  "Cruel Hegemony",
  "Forgotten By Time",
  "Freedom of Faith",
  "Season of the Hunt",
  "Wraeclast Besieged",
]);

export const PSEUDO_USES_REMAINING_ID = "pseudo.pseudo_number_of_uses_remaining";

export const TABLET_R10_DISCLOSURE =
  "R-10 disclosure: PoE2 tablet mod pool DropChance=1 weights are undisclosed; exact crafting hit probabilities are intentionally not fabricated.";

export const TABLET_BASE_LOCALIZATION_HINTS: Readonly<Record<string, readonly string[]>> = {
  "Irradiated Tablet": ["Irradiated Tablet", "輻照碑牌", "能量辐照石板"],
  "Breach Tablet": ["Breach Tablet", "裂痕碑牌", "裂隙石板"],
  "Ritual Tablet": ["Ritual Tablet", "祭祀碑牌", "驱灵仪式石板"],
  "Delirium Tablet": ["Delirium Tablet", "譫妄碑牌", "惊悸迷雾石板"],
  "Expedition Tablet": ["Expedition Tablet", "探險碑牌", "先祖秘藏石板"],
  "Abyss Tablet": ["Abyss Tablet", "深淵碑牌", "深渊石板"],
  "Overseer Tablet": ["Overseer Tablet", "總督碑牌", "霸主石板"],
  "Temple Tablet": ["Temple Tablet", "神廟碑牌", "神庙石板"],
};

export const TABLET_UNIQUE_BASE_MAP: Readonly<Record<string, string>> = {
  "Clear Skies": "Delirium Tablet",
  "Cruel Hegemony": "Overseer Tablet",
  "Forgotten By Time": "Expedition Tablet",
  "Freedom of Faith": "Ritual Tablet",
  "Mastered Domain": "Irradiated Tablet",
  "Season of the Hunt": "Overseer Tablet",
  "The Grand Project": "Irradiated Tablet",
  "Unforeseen Consequences": "Abyss Tablet",
  "Visions of Paradise": "Irradiated Tablet",
  "Wraeclast Besieged": "Breach Tablet",
};

export const TABLET_UNIQUE_LOCALIZATION_HINTS: Readonly<Record<string, readonly string[]>> = {
  "Clear Skies": ["Clear Skies", "蒼空", "万里晴空"],
  "Cruel Hegemony": ["Cruel Hegemony", "殘暴霸權", "残酷霸权"],
  "Forgotten By Time": ["Forgotten By Time", "時間之遺", "时光的埋没"],
  "Freedom of Faith": ["Freedom of Faith", "信仰的自由", "信念的自由"],
  "Mastered Domain": ["Mastered Domain", "主宰領地", "疆域主宰"],
  "Season of the Hunt": ["Season of the Hunt", "狩獵季節", "狩猎时节"],
  "The Grand Project": ["The Grand Project", "偉大計劃", "宏伟计划"],
  "Unforeseen Consequences": ["Unforeseen Consequences", "始料未及的後果", "无常因果"],
  "Visions of Paradise": ["Visions of Paradise", "天堂異象", "乐园幻象"],
  "Wraeclast Besieged": ["Wraeclast Besieged", "被圍攻的瓦爾克拉斯", "围困瓦尔克拉斯"],
};

export interface StatEntry {
  readonly id: string;
  readonly text: string;
  readonly type: string;
}

export interface ResolvedStat {
  readonly intent: string;
  readonly id: string;
  readonly text: string;
}

export interface CandidateStat {
  readonly id: string;
  readonly text: string;
}

export interface RealmMeta {
  readonly realm: Realm;
  readonly league: string;
  readonly normalBases: readonly string[];
  readonly canonicalToLocal: ReadonlyMap<string, string>;
  readonly uniqueToLocal: ReadonlyMap<string, readonly [string, string]>;
  readonly explicitById: ReadonlyMap<string, string>;
  readonly explicitEntries: readonly StatEntry[];
  readonly hasPseudoUses: boolean;
}

export interface BuildStatsSnapshot {
  readonly FireResist?: number | undefined;
  readonly ColdResist?: number | undefined;
  readonly LightningResist?: number | undefined;
  readonly FireMaxResist?: number | undefined;
  readonly ColdMaxResist?: number | undefined;
  readonly LightningMaxResist?: number | undefined;
  readonly FireOvercap?: number | undefined;
  readonly ColdOvercap?: number | undefined;
  readonly LightningOvercap?: number | undefined;
  readonly ChaosResist?: number | undefined;
  readonly PhysicalMaximumHitTaken?: number | undefined;
  readonly EleMaxHit?: number | undefined;
  readonly Life?: number | undefined;
  readonly EnergyShield?: number | undefined;
  readonly combinedDps?: number | undefined;
  readonly chaosInoculation?: boolean | undefined;
  readonly usesLifeCost?: boolean | undefined;
  readonly hasEsStunThreshold?: boolean | undefined;
  readonly primaryDamageType?: string | undefined;
  readonly cannotRunNoRegen?: boolean | undefined;
  readonly isHardcore?: boolean | undefined;
}

export type BuildWarningCode =
  | "RANDOM_MODS_BRICK_RISK"
  | "CI_MECHANICAL_CONFLICT"
  | "EXPEDITION_IMMUNITY_RISK"
  | "BOSS_DOUBLE_MOD_COMBO"
  | "XP_UNSAFE_AMPLIFIERS";

export interface BuildWarning {
  readonly severity: "critical" | "warning";
  readonly code: BuildWarningCode;
  readonly message: string;
}

export interface Trade2StatFilter {
  readonly id: string;
  readonly value?: { readonly min?: number; readonly max?: number };
}

export interface Trade2StatGroup {
  readonly type: "and" | "count";
  readonly value?: { readonly min: number };
  readonly filters: readonly Trade2StatFilter[];
}

export interface SecurableTabletQueryBody {
  readonly status: SecurableTrade2Status;
  readonly type?: string;
  readonly name?: string;
  readonly stats: readonly Trade2StatGroup[];
  readonly filters: {
    readonly type_filters: {
      readonly filters: {
        readonly category: { readonly option: "map.tablet" };
        readonly rarity?: { readonly option: "rare" };
      };
    };
  };
}

export interface SecurableTabletQueryPayload {
  readonly query: SecurableTabletQueryBody;
  readonly sort: { readonly price: "asc" };
}

export interface TabletPlanResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly realm: Realm;
  readonly league: string;
  readonly strategy: TabletStrategy;
  readonly budget: TabletBudget;
  readonly waystoneMods: number;
  readonly unlockedSlots: number;
  readonly recommendedBases: readonly string[];
  readonly uniqueOverride: string | null;
  readonly minUsesApplied: number;
  readonly queryPayload: SecurableTabletQueryPayload;
  readonly tradeUrl: string;
  readonly resolvedStats: readonly ResolvedStat[];
  readonly driftWarnings: readonly string[];
  readonly candidateStats: readonly CandidateStat[];
  readonly buildWarnings: readonly BuildWarning[];
  readonly mapHints: readonly string[];
  readonly fallbackApplied: boolean;
}

export interface OpenSlots {
  readonly maxPrefix: number;
  readonly maxSuffix: number;
  readonly openPrefix: number;
  readonly openSuffix: number;
  readonly summary: string;
}

export type TabletModSideConfidence = "authoritative" | "heuristic" | "unclassified";

export interface ParsedTabletMod {
  readonly text: string;
  readonly slot: "prefix" | "suffix" | "unique" | "unclassified";
  readonly sideConfidence: TabletModSideConfidence;
  readonly highValue: boolean;
  readonly tag: string | null;
}

export interface ReverseRollAudit {
  readonly applies: true;
  readonly uniqueName: "Wraeclast Besieged" | "Clear Skies" | "Freedom of Faith";
  readonly stat: string;
  readonly value: number;
  readonly direction: "lower_is_better" | "higher_is_safer";
  readonly assessment: string;
  readonly note: string;
}

export interface CnL1DegradedNotice {
  readonly tier: "L0";
  readonly authFallback: boolean;
  readonly httpStatus: number | null;
  readonly degradedReason: "cn_session_expired" | "cn_cookie_missing" | "offline" | "http_error";
  readonly tradeUrl: string;
  readonly note: string;
}

export interface TabletInspectResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly realm: Realm;
  readonly baseType: string;
  readonly canonicalBase: string;
  readonly rarity: string;
  readonly uniqueName: string | null;
  readonly usesRemaining: number;
  readonly maxUses: 1 | 10;
  readonly corrupted: boolean;
  readonly cannotUseStandardVaalOrb: true;
  readonly prefixCount: number;
  readonly suffixCount: number;
  readonly openSlots: OpenSlots;
  readonly unclassifiedModCount: number;
  readonly overflowModCount: number;
  readonly warnings: readonly string[];
  readonly mods: readonly ParsedTabletMod[];
  readonly synergyTags: readonly string[];
  readonly reverseRollAudit: ReverseRollAudit | null;
  readonly verdict: TabletVerdict;
  readonly weightDisclosure: string;
  readonly queryPayload: SecurableTabletQueryPayload;
  readonly tradeUrl: string;
}
