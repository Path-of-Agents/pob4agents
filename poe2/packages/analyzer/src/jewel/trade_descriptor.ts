// SPDX-License-Identifier: GPL-3.0-only
import { OFFICIAL_TRADE2_STAT_ID_RE } from "@pob4agents/market/pure";
import { TRADE2_LOCKED_STATUS } from "@pob4agents/schema";

export const SPECIAL_JEWEL_FAMILIES = [
  "From Nothing",
  "Time-Lost",
  "Prism of Belief",
  "Heart of the Well",
  "Flesh Crucible",
  "Split Personality",
  "Voices",
  "Megalomaniac",
  "Against the Darkness",
  "Controlled Metamorphosis",
] as const;

export type SpecialJewelFamily = (typeof SPECIAL_JEWEL_FAMILIES)[number];

export type SpecialJewelTradeKind =
  | "megalomaniac"
  | "from_nothing"
  | "controlled_metamorphosis"
  | "time_lost"
  | "against_the_darkness"
  | "prism_of_belief"
  | "heart_of_the_well"
  | "flesh_crucible"
  | "split_personality"
  | "voices"
  | "timeless";

export interface JewelTradeStatFilter {
  readonly id: string;
  readonly label: string;
}

export interface JewelTradeQueryDescriptor {
  readonly status: { readonly option: typeof TRADE2_LOCKED_STATUS };
  readonly jewelFamily: SpecialJewelFamily;
  readonly jewelKind: SpecialJewelTradeKind;
  readonly uniqueName?: string | undefined;
  readonly baseType: string;
  readonly statDomain: "explicit";
  readonly statMatchMode: "and" | "count";
  readonly minMatch?: number | undefined;
  readonly socketNodeId: number | null;
  readonly anchorName?: string | undefined;
  readonly statFilters: readonly JewelTradeStatFilter[];
  readonly verifiedStatIds: readonly string[];
  readonly notableHashes?: readonly string[] | undefined;
  readonly keystoneHash?: string | undefined;
  readonly ringSizeOption?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | undefined;
  readonly radiusTierOption?: 1 | 2 | 3 | undefined;
  readonly queryMode: "special_builder" | "unique_base_only";
}

export interface BuildJewelTradeDescriptorInput {
  readonly jewelFamily: SpecialJewelFamily;
  readonly jewelKind: SpecialJewelTradeKind;
  readonly baseType: string;
  readonly uniqueName?: string | undefined;
  readonly socketNodeId: number | null;
  readonly anchorName?: string | undefined;
  readonly statMatchMode?: "and" | "count" | undefined;
  readonly minMatch?: number | undefined;
  readonly statFilters: readonly JewelTradeStatFilter[];
  readonly notableHashes?: readonly string[] | undefined;
  readonly keystoneHash?: string | undefined;
  readonly ringSizeOption?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | undefined;
  readonly radiusTierOption?: 1 | 2 | 3 | undefined;
  readonly queryMode: "special_builder" | "unique_base_only";
}

export function radiusTierToTradeOption(radiusTier: string): 1 | 2 | 3 {
  const low = radiusTier.trim().toLowerCase();
  if (low === "small") {
    return 1;
  }
  if (low === "medium") {
    return 2;
  }
  return 3;
}

export function buildSecurableJewelDescriptor(
  input: BuildJewelTradeDescriptorInput,
): JewelTradeQueryDescriptor {
  const verifiedStatIds = input.statFilters
    .map((f) => f.id)
    .filter((id) => OFFICIAL_TRADE2_STAT_ID_RE.test(id));

  return {
    status: { option: TRADE2_LOCKED_STATUS },
    jewelFamily: input.jewelFamily,
    jewelKind: input.jewelKind,
    ...(input.uniqueName !== undefined ? { uniqueName: input.uniqueName } : {}),
    baseType: input.baseType,
    statDomain: "explicit",
    statMatchMode: input.statMatchMode ?? "and",
    ...(input.minMatch !== undefined ? { minMatch: input.minMatch } : {}),
    socketNodeId: input.socketNodeId,
    ...(input.anchorName !== undefined ? { anchorName: input.anchorName } : {}),
    statFilters: input.statFilters,
    verifiedStatIds,
    ...(input.notableHashes !== undefined ? { notableHashes: input.notableHashes } : {}),
    ...(input.keystoneHash !== undefined ? { keystoneHash: input.keystoneHash } : {}),
    ...(input.ringSizeOption !== undefined ? { ringSizeOption: input.ringSizeOption } : {}),
    ...(input.radiusTierOption !== undefined ? { radiusTierOption: input.radiusTierOption } : {}),
    queryMode: input.queryMode,
  };
}
