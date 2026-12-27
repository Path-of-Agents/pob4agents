// SPDX-License-Identifier: GPL-3.0-only
export interface CatalogRuneEntry {
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly kind: string;
  readonly isSocketBound: boolean;
  readonly reqLevel: number;
  readonly limit?: number | undefined;
  readonly limitId?: string | undefined;
  readonly slots: Readonly<Record<string, readonly string[]>>;
}

export interface CatalogEmotionEntry {
  readonly short: string;
  readonly legacyName: string;
  readonly liveName: string;
  readonly metadataId: string;
  readonly tier: number;
  readonly zhCn: string;
  readonly zhTw: string;
}

export interface CatalogInstillEntry {
  readonly nodeId: number;
  readonly name: string;
  readonly zhCn: string;
  readonly recipe: readonly string[];
  readonly stats: readonly string[];
}

export interface CatalogSpiritSupportEntry {
  readonly name: string;
  readonly skillId: string;
  readonly spiritCost: number;
  readonly zhCn: string;
}

export interface RuneInstillData {
  readonly version: string;
  readonly runes: readonly CatalogRuneEntry[];
  readonly socketBoundNames: ReadonlySet<string>;
  readonly emotions: readonly CatalogEmotionEntry[];
  readonly instills: readonly CatalogInstillEntry[];
  readonly goldRespecPrices: readonly number[];
  readonly spiritSupports: readonly CatalogSpiritSupportEntry[];
  readonly soulCoreMetadataToEn: Readonly<Record<string, string>>;
}

export interface CatalogGemEntry {
  readonly name: string;
  readonly isSupport: boolean;
  readonly gemId: string;
  readonly skillId: string;
  readonly variantId: string;
  readonly isItemGranted: boolean;
  readonly zhCn: string;
  readonly zhTw: string;
}

export interface ModPoolSummaryEntry {
  readonly modId: string;
  readonly name: string;
  readonly nameCn?: string | undefined;
  readonly nameTw?: string | undefined;
  readonly affix: string;
  readonly group: string;
  readonly ilvl: number;
  readonly weight: number;
  readonly text: string;
  readonly textCn?: string | undefined;
  readonly itemClassSlug: string;
  readonly pool?: string | undefined;
  readonly statId?: string | undefined;
  readonly unlockNote?: string | undefined;
}

export interface CraftL10nCatalog {
  readonly version: string;
  readonly baseToSlug: Readonly<Record<string, string>>;
  readonly zhToBase: Readonly<Record<string, string>>;
  readonly zhToBases?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly zhStatTemplates: Readonly<Record<string, string>>;
}

export interface WegameCnStatPatchCatalog {
  readonly version: string;
  readonly maxPlaceholders: number;
  readonly templates: Readonly<Record<string, string>>;
  readonly zhToUnique: Readonly<Record<string, string>>;
  readonly staticEnToCn: Readonly<Record<string, string>>;
  readonly baseEnToCn: Readonly<Record<string, string>>;
  readonly cnLeagues: readonly string[];
}
