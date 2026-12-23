// SPDX-License-Identifier: GPL-3.0-only
import type {
  Patch10SupportGuardState,
  SupportRejectionReason,
  SupportUnobtainableReason,
} from "@pob4agents/game-data";
import type { Trade2Realm } from "@pob4agents/schema";
import type { GameDataStore, GameDataStoreOptions } from "./store.js";

export interface SupportQueryPartSummary {
  readonly partIndex: number;
  readonly skillId: string;
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly localizedName: string;
  readonly isPrimary: boolean;
  readonly isGem: boolean;
  readonly fromItem: boolean;
  readonly cannotBeSupported: boolean;
  readonly skillTypes: readonly string[];
  readonly minionSkillTypes: readonly string[];
  readonly addedSkillTypes: readonly string[];
  readonly supportCount: number;
  readonly onlyThisPartCount: number;
}

export interface SupportForwardMatchItem {
  readonly gemId: string;
  readonly skillId: string;
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly localizedName: string;
  readonly tier?: number | undefined;
  readonly isLineage: boolean;
  readonly gemFamily?: string | undefined;
  readonly gemFamilies: readonly string[];
  readonly spiritReservation?: number | undefined;
  readonly reservationMultiplier?: number | undefined;
  readonly requireSkillTypes: readonly string[];
  readonly excludeSkillTypes: readonly string[];
  readonly addSkillTypes: readonly string[];
  readonly supportedPartIndices: readonly number[];
  readonly supportedPartNames: readonly string[];
  readonly supportsAllParts: boolean;
  readonly onlyPartIndex?: number | undefined;
  readonly unlockedBy?: readonly string[] | undefined;
  readonly unlockedPartIndices?: readonly number[] | undefined;
  readonly unlockedAddedSkillTypes?: readonly string[] | undefined;
  readonly obtainable: boolean;
  readonly unobtainableReasons: readonly SupportUnobtainableReason[];
  readonly patch10Note?: string | undefined;
}

export interface SupportWithSupportsSummary {
  readonly requested: readonly string[];
  readonly resolvedNames: readonly string[];
  readonly partStates: readonly {
    readonly partIndex: number;
    readonly skillId: string;
    readonly addedSkillTypes: readonly string[];
    readonly appliedSupports: readonly string[];
    readonly rejectedSupports: readonly string[];
    readonly passes: number;
  }[];
}

export interface SupportsForwardQueryResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly kind: "supports";
  readonly mode: "forward";
  readonly query: string;
  readonly realm: Trade2Realm;
  readonly skill: {
    readonly gemId?: string | undefined;
    readonly name: string;
    readonly zhCn: string;
    readonly zhTw: string;
    readonly localizedName: string;
    readonly isGem: boolean;
    readonly fromItem: boolean;
    readonly partCount: number;
    readonly parts: readonly SupportQueryPartSummary[];
  };
  readonly allPartsCount: number;
  readonly totalMatchedBeforeFilters: number;
  readonly totalCount: number;
  readonly count: number;
  readonly items: readonly SupportForwardMatchItem[];
  readonly withSupports?: SupportWithSupportsSummary | undefined;
  readonly alternativeMatches: readonly string[];
  readonly patch10Guard: Patch10SupportGuardState;
  readonly warnings: readonly string[];
}

export interface SupportReversePartDiagnosis {
  readonly partIndex: number;
  readonly skillId: string;
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly localizedName: string;
  readonly isPrimary: boolean;
  readonly skillTypes: readonly string[];
  readonly minionSkillTypes: readonly string[];
  readonly supported: boolean;
  readonly reason?: SupportRejectionReason | undefined;
  readonly matchedExcludeTypes?: readonly string[] | undefined;
  readonly expression?: string | undefined;
  readonly detail?: string | undefined;
}

export interface SupportReverseSkillEntry {
  readonly gemId?: string | undefined;
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly localizedName: string;
  readonly isGem: boolean;
  readonly supportedPartIndices: readonly number[];
  readonly supportedPartNames: readonly string[];
  readonly totalParts: number;
  readonly supportsAllParts: boolean;
}

export interface SupportsReverseQueryResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly kind: "supports";
  readonly mode: "reverse";
  readonly query: string;
  readonly skillQuery?: string | undefined;
  readonly realm: Trade2Realm;
  readonly support: {
    readonly gemId: string;
    readonly skillId: string;
    readonly name: string;
    readonly zhCn: string;
    readonly zhTw: string;
    readonly localizedName: string;
    readonly tier?: number | undefined;
    readonly isLineage: boolean;
    readonly gemFamily?: string | undefined;
    readonly requireSkillTypes: readonly string[];
    readonly excludeSkillTypes: readonly string[];
    readonly addSkillTypes: readonly string[];
    readonly ignoreMinionTypes: boolean;
    readonly supportGemsOnly: boolean;
    readonly obtainable: boolean;
    readonly unobtainableReasons: readonly SupportUnobtainableReason[];
    readonly patch10Note?: string | undefined;
  };
  readonly targetSkill?:
    | {
        readonly gemId?: string | undefined;
        readonly name: string;
        readonly zhCn: string;
        readonly zhTw: string;
        readonly localizedName: string;
        readonly overallSupported: boolean;
        readonly supportsAllParts: boolean;
        readonly supportedPartCount: number;
        readonly totalPartCount: number;
        readonly parts: readonly SupportReversePartDiagnosis[];
      }
    | undefined;
  readonly totalCount: number;
  readonly count: number;
  readonly items: readonly SupportReverseSkillEntry[];
  readonly alternativeMatches: readonly string[];
  readonly patch10Guard: Patch10SupportGuardState;
  readonly warnings: readonly string[];
}

export interface SupportsForwardQueryOptions extends GameDataStoreOptions {
  readonly part?: string | undefined;
  readonly onlyPart?: string | undefined;
  readonly allParts?: boolean | undefined;
  readonly excludePart?: string | undefined;
  readonly requireType?: string | undefined;
  readonly onlyRequire?: string | undefined;
  readonly lineage?: boolean | undefined;
  readonly tier?: number | undefined;
  readonly family?: string | undefined;
  readonly withSupports?: readonly string[] | undefined;
  readonly includeUnobtainable?: boolean | undefined;
  readonly realm?: Trade2Realm | undefined;
  readonly limit?: number | undefined;
  readonly runtimeDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly store?: GameDataStore | undefined;
}

export interface SupportsReverseQueryOptions extends GameDataStoreOptions {
  readonly skill?: string | undefined;
  readonly includeUnobtainable?: boolean | undefined;
  readonly realm?: Trade2Realm | undefined;
  readonly limit?: number | undefined;
  readonly runtimeDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly store?: GameDataStore | undefined;
}
