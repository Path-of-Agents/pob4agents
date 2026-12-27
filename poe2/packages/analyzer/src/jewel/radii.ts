// SPDX-License-Identifier: GPL-3.0-only
import {
  ownValue,
  POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE,
  readOptionalNumber,
} from "@pob4agents/core";
import { extractLuaTableBody, forEachLuaIdBlock, unescapeLuaString } from "@pob4agents/game-data";
import { type JewelRadiusTier, JewelRadiusTierSchema } from "@pob4agents/schema";

export interface ResolvedJewelRadius {
  readonly outer: number;
  readonly inner: number;
}

/**
 * PoE2 `Data/Misc.lua:36` (`PassiveTreeJewelDistanceMultiplier = 1.2`).
 * All raw `constants.jewelRadius` entries in `tree.lua` are scaled by this factor
 * to obtain tree-space effective radii.
 */
export const PASSIVE_TREE_JEWEL_DISTANCE_MULTIPLIER = 1.2;

/**
 * PoE2 1.0 calibrated offline fallback radii (`assets/data/tree_1_0.lua.gz`
 * `constants.jewelRadius` * `1.2`, post-1.0 `-30%` radius adjustment), with ring index
 * mapping from PoB2 `Modules/ModParser.lua`. Used only when neither live engine
 * `jewelRadii` nor parsed `tree.lua` `constants.jewelRadius` are present.
 */
export const JEWEL_RADIUS_SIZES: Readonly<Record<string, ResolvedJewelRadius>> = {
  small: { outer: 840, inner: 0 },
  medium: { outer: 966, inner: 0 },
  large: { outer: 1092, inner: 0 },
  very_large: { outer: POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE, inner: 0 },
  massive: { outer: 1764, inner: 0 },
  ring_very_small: { outer: 798, inner: 546 },
  ring_small: { outer: 924, inner: 672 },
  ring_medium_small: { outer: 1050, inner: 798 },
  ring_medium: { outer: 1176, inner: 924 },
  ring_medium_large: { outer: 1302, inner: 1050 },
  ring_large: { outer: 1428, inner: 1176 },
  ring_very_large: { outer: 1638, inner: 1386 },
  ring_massive: { outer: 1764, inner: 1512 },
} as const;

export const CONTROLLED_METAMORPHOSIS_RING_TIERS = [
  "ring_very_small",
  "ring_small",
  "ring_medium_small",
  "ring_medium",
  "ring_medium_large",
  "ring_large",
  "ring_very_large",
  "ring_massive",
] as const;

export type ControlledMetamorphosisRingTier = (typeof CONTROLLED_METAMORPHOSIS_RING_TIERS)[number];

const TIER_TO_POB_RADIUS_INDEX: Readonly<Record<string, number>> = {
  small: 1,
  medium: 2,
  large: 3,
  very_large: 4,
  ring_very_small: 5,
  ring_small: 6,
  ring_medium_small: 7,
  ring_medium: 8,
  ring_medium_large: 9,
  ring_large: 10,
  ring_very_large: 11,
  ring_massive: 12,
};

const RE_INNER = /(?:\[\s*"inner"\s*\]|\binner\b)\s*=\s*(-?\d+(?:\.\d+)?)/;
const RE_OUTER = /(?:\[\s*"outer"\s*\]|\bouter\b)\s*=\s*(-?\d+(?:\.\d+)?)/;
const RE_LABEL = /(?:\[\s*"label"\s*\]|\blabel\b)\s*=\s*"((?:\\[\s\S]|[^"\\])*)"/;

export interface ParsedLuaJewelRadii {
  readonly jewelRadii: readonly JewelRadiusTier[];
  readonly maxJewelRadius: number;
}

/**
 * Parse `constants.jewelRadius` from `TreeData/<ver>/tree.lua` (e.g. `tree_1_0.lua.gz`)
 * and apply `PassiveTreeJewelDistanceMultiplier` (`1.2`) to produce exact tree-space radii.
 */
export function parseJewelRadiiFromLua(
  treeLuaText: string,
  multiplier = PASSIVE_TREE_JEWEL_DISTANCE_MULTIPLIER,
): ParsedLuaJewelRadii | null {
  const constBody = extractLuaTableBody(treeLuaText, "constants", { topLevelReturn: true });
  if (constBody === null) return null;
  const radiiBody = extractLuaTableBody(constBody, "jewelRadius");
  if (radiiBody === null) return null;

  const mult = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
  const tiers: JewelRadiusTier[] = [];
  let maxEffective = 0;

  forEachLuaIdBlock(radiiBody, (index, block) => {
    const outerRaw = RE_OUTER.exec(block)?.[1];
    if (outerRaw === undefined) return;
    const outer = Number.parseFloat(outerRaw);
    if (!Number.isFinite(outer) || outer <= 0) return;

    const innerRaw = RE_INNER.exec(block)?.[1];
    const parsedInner = innerRaw !== undefined ? Number.parseFloat(innerRaw) : 0;
    const inner = Number.isFinite(parsedInner) && parsedInner >= 0 ? parsedInner : 0;

    const labelRaw = RE_LABEL.exec(block)?.[1];
    const label = labelRaw !== undefined ? unescapeLuaString(labelRaw).trim() : "";

    const effectiveInner = Math.round(inner * mult * 1000) / 1000;
    const effectiveOuter = Math.round(outer * mult * 1000) / 1000;
    if (effectiveOuter > maxEffective) {
      maxEffective = effectiveOuter;
    }

    tiers.push({
      index,
      label,
      inner,
      outer,
      effectiveInner,
      effectiveOuter,
    });
  });

  if (tiers.length === 0) return null;
  tiers.sort((a, b) => a.index - b.index);
  return { jewelRadii: tiers, maxJewelRadius: maxEffective };
}

export function normalizeJewelRadiusTierKey(tier: string): string {
  return tier
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function lookupRuntimeJewelRadius(
  topology:
    | {
        readonly jewelRadii?: readonly JewelRadiusTier[] | undefined;
        readonly maxJewelRadius?: number | undefined;
      }
    | undefined,
  normKey: string,
): ResolvedJewelRadius | null {
  const radii = topology?.jewelRadii;
  if (radii !== undefined && radii.length > 0) {
    for (const entry of radii) {
      if (normalizeJewelRadiusTierKey(entry.label) === normKey) {
        return { outer: entry.effectiveOuter, inner: entry.effectiveInner };
      }
    }
    if (normKey === "massive") {
      const maxOuter =
        topology?.maxJewelRadius !== undefined &&
        Number.isFinite(topology.maxJewelRadius) &&
        topology.maxJewelRadius > 0
          ? topology.maxJewelRadius
          : Math.max(...radii.map((r) => r.effectiveOuter));
      return { outer: maxOuter, inner: 0 };
    }
    const idx = ownValue(TIER_TO_POB_RADIUS_INDEX, normKey);
    if (idx !== undefined) {
      const byIndex = radii.find((entry) => entry.index === idx);
      if (byIndex !== undefined) {
        return { outer: byIndex.effectiveOuter, inner: byIndex.effectiveInner };
      }
    }
  } else if (
    normKey === "massive" &&
    topology?.maxJewelRadius !== undefined &&
    Number.isFinite(topology.maxJewelRadius) &&
    topology.maxJewelRadius > 0
  ) {
    return { outer: topology.maxJewelRadius, inner: 0 };
  }
  return null;
}

/**
 * Resolve effective jewel outer/inner radius for `tier`, preferring live engine or parsed
 * `tree.lua` `topology.jewelRadii` and falling back to 1.0-calibrated `JEWEL_RADIUS_SIZES`.
 */
export function resolveJewelRadius(
  topology:
    | {
        readonly jewelRadii?: readonly JewelRadiusTier[] | undefined;
        readonly maxJewelRadius?: number | undefined;
      }
    | undefined,
  tier: string,
  fallbackTier: keyof typeof JEWEL_RADIUS_SIZES = "large",
): ResolvedJewelRadius {
  const normKey = normalizeJewelRadiusTierKey(tier);
  const live = lookupRuntimeJewelRadius(topology, normKey);
  if (live !== null) {
    return live;
  }
  const offline = ownValue(JEWEL_RADIUS_SIZES, normKey);
  if (offline !== undefined) {
    return offline;
  }
  const fallbackKey = normalizeJewelRadiusTierKey(String(fallbackTier));
  const liveFallback = lookupRuntimeJewelRadius(topology, fallbackKey);
  if (liveFallback !== null) {
    return liveFallback;
  }
  return (
    ownValue(JEWEL_RADIUS_SIZES, fallbackKey) ??
    ownValue(JEWEL_RADIUS_SIZES, "large") ?? { outer: 1092, inner: 0 }
  );
}

export function parseRuntimeJewelRadii(res: Readonly<Record<string, unknown>>): {
  readonly jewelRadii?: readonly JewelRadiusTier[];
  readonly maxJewelRadius?: number;
} {
  const rawRadii = ownValue(res, "jewelRadii");
  const parsed: JewelRadiusTier[] = [];
  if (Array.isArray(rawRadii)) {
    for (const item of rawRadii) {
      const checked = JewelRadiusTierSchema.safeParse(item);
      if (checked.success) {
        parsed.push(checked.data);
      }
    }
  }
  const rawMax = readOptionalNumber(res, "maxJewelRadius");
  const computedMax = parsed.length > 0 ? Math.max(...parsed.map((r) => r.effectiveOuter)) : 0;
  const maxJewelRadius =
    rawMax !== undefined && Number.isFinite(rawMax) && rawMax > 0
      ? Math.max(rawMax, computedMax)
      : computedMax > 0
        ? computedMax
        : undefined;
  return {
    ...(parsed.length > 0 ? { jewelRadii: parsed } : {}),
    ...(maxJewelRadius !== undefined ? { maxJewelRadius } : {}),
  };
}
