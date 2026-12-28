// SPDX-License-Identifier: GPL-3.0-only
import type { GameDataStore } from "@pob4agents/game-store";
import type { EmotionSupportConflictKind, Trade2Realm } from "@pob4agents/schema";
import type { VersionStampMeta } from "../version_stamp.js";
import type { ShadowConfigOverrides } from "../what_if/config_overrides.js";

export type RankSupportsMetric = "dps" | "ehp";

export type RankSupportsFullDpsScope =
  "global_multi_group" | "single_group" | "combined_single_group";

export type SupportConflictReason =
  "same_group_family_conflict" | "build_unique_support_conflict" | "emotion_resource_conflict";

export interface RankedSupportEmotionConflict {
  readonly kind: EmotionSupportConflictKind;
  readonly note: string;
}

export interface RankSupportsInlineShadowSpec {
  readonly name: string;
  readonly configOverrides: ShadowConfigOverrides;
}

export interface RankBuildSupportsOptions {
  readonly group?: number | undefined;
  readonly replace?: number | undefined;
  readonly part?: string | undefined;
  readonly onlyPart?: string | undefined;
  readonly allParts?: boolean | undefined;
  readonly excludePart?: string | undefined;
  readonly requireType?: string | undefined;
  readonly onlyRequire?: string | undefined;
  readonly lineage?: boolean | undefined;
  readonly tier?: number | undefined;
  readonly family?: string | undefined;
  readonly includeUnobtainable?: boolean | undefined;
  readonly includeRage?: boolean | undefined;
  readonly zeroExtraSpiritOnly?: boolean | undefined;
  readonly keepMainSocketGroup?: boolean | undefined;
  readonly excludeSupportNames?: ReadonlySet<string> | undefined;
  readonly rank?: RankSupportsMetric | undefined;
  readonly top?: number | undefined;
  readonly maxCandidates?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly gemLevel?: number | undefined;
  readonly gemQuality?: number | undefined;
  readonly realm?: Trade2Realm | undefined;
  readonly configOverrides?: ShadowConfigOverrides | undefined;
  readonly shadowConfigs?: readonly RankSupportsInlineShadowSpec[] | undefined;
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly store?: GameDataStore | undefined;
}

export interface RankSupportsBaselineSnapshot {
  readonly dpsKey: string;
  readonly dps: number;
  readonly ehp: number;
  readonly spiritUnreserved: number;
  readonly manaCost: number;
}

export interface RankedSupportCandidateRow {
  readonly rank: number;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly localizedName: string;
  readonly gemId: string;
  readonly skillId: string;
  readonly tier?: number | undefined;
  readonly isLineage: boolean;
  readonly gemFamily?: string | undefined;
  readonly level: number;
  readonly quality: number;
  readonly effective: boolean;
  readonly dps: number;
  readonly dpsDelta: number;
  readonly dpsPct: number;
  readonly ehp: number;
  readonly ehpDelta: number;
  readonly ehpPct: number;
  readonly spiritDelta: number;
  readonly spiritUnreservedAfter: number;
  readonly spiritOverflow: boolean;
  readonly manaCostAfter: number;
  readonly manaCostDelta: number;
  readonly supportedPartIndices: readonly number[];
  readonly supportsAllParts: boolean;
  readonly unlockedBy?: readonly string[] | undefined;
  readonly obtainable: boolean;
  readonly emotionConflict?: RankedSupportEmotionConflict | undefined;
}

export interface SkippedSupportConflict {
  readonly name: string;
  readonly skillId: string;
  readonly gemFamily?: string | undefined;
  readonly reason: SupportConflictReason;
  readonly conflictWith: string;
  readonly conflictGroupIndex: number;
}

export interface SkippedSupportEval {
  readonly name: string;
  readonly skillId: string;
  readonly reason: string;
}

export interface RankBuildSupportsResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly groupIndex: number;
  readonly mainSocketGroup: number;
  readonly replaceGemIndex?: number | undefined;
  readonly replacedGemName?: string | undefined;
  readonly skill: {
    readonly name: string;
    readonly zhCn: string;
    readonly zhTw: string;
    readonly localizedName: string;
    readonly partCount: number;
  };
  readonly existingSupports: readonly string[];
  readonly rank: RankSupportsMetric;
  readonly defaultGemLevel: number;
  readonly defaultGemQuality: number;
  readonly baseline: RankSupportsBaselineSnapshot;
  readonly postBaseline: RankSupportsBaselineSnapshot;
  readonly fullDpsGroupCount?: number | undefined;
  readonly fullDpsScope?: RankSupportsFullDpsScope | undefined;
  readonly verified: boolean;
  readonly drift: readonly string[];
  readonly totalOfflineCandidates: number;
  readonly eligibleCandidates: number;
  readonly totalEligibleCandidateCount: number;
  readonly evaluatedCount: number;
  readonly evaluatedCandidateCount: number;
  readonly truncated: boolean;
  readonly truncatedCandidates: number;
  readonly maxCandidates: number;
  readonly metricHasPositiveDelta: boolean;
  readonly allZeroTargetMetric: boolean;
  readonly top: number;
  readonly ranked: readonly RankedSupportCandidateRow[];
  readonly skippedConflicts: readonly SkippedSupportConflict[];
  readonly skippedEval: readonly SkippedSupportEval[];
  readonly shadowConfig?: ShadowConfigOverrides | undefined;
  readonly shadowResults?:
    | Readonly<
        Record<
          string,
          {
            readonly baseline: RankSupportsBaselineSnapshot;
            readonly ranked: readonly RankedSupportCandidateRow[];
          }
        >
      >
    | undefined;
  readonly warnings: readonly string[];
  readonly elapsedMs: number;
}
