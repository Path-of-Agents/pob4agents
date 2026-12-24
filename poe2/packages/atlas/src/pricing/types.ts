// SPDX-License-Identifier: GPL-3.0-only

export type AtlasPricingRealm = "global" | "cn";

export type AtlasPriceSource =
  | "ggg_cx_api"
  | "poe.ninja"
  | "poe2scout"
  | "baseline"
  | "poecurrency_cn"
  | "cn_trade2_live"
  | "override";

export interface AtlasPriceQuote {
  readonly key: string;
  readonly en?: string | undefined;
  readonly cn?: string | undefined;
  readonly exalted: number;
  readonly divine: number;
  readonly source: AtlasPriceSource;
  readonly volumeDiv?: number | undefined;
  readonly thinBookWarning: boolean;
  readonly lowConfidence: boolean;
  readonly lowConfidenceTag?: string | undefined;
  readonly warning?: string | undefined;
}

export interface AtlasPriceBook {
  readonly realm: AtlasPricingRealm;
  readonly league: string;
  readonly divineRateEx: number | null;
  readonly chaosRateEx: number | null;
  readonly quotesByKey: ReadonlyMap<string, AtlasPriceQuote>;
  readonly missingKeys: readonly string[];
  readonly sourceSummary: string;
  readonly stale: boolean;
  readonly cacheHit: boolean;
  readonly warnings: readonly string[];
}

export interface AtlasPriceOverrideInput {
  /** Override individual item prices in Exalted Orbs (keyed by canonical key, EN name, or CN name). */
  readonly pricesEx?: Readonly<Record<string, number>> | ReadonlyMap<string, number> | undefined;
  /** Override 1 Divine Orb = X Exalted Orbs. */
  readonly divineRateEx?: number | undefined;
}

export const CN_OCR_LOW_CONFIDENCE_TAG = "[国服OCR低置信]" as const;
export const CN_OCR_MAX_SPREAD_RATIO = 2.5;
