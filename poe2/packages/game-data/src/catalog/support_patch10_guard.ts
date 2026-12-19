// SPDX-License-Identifier: GPL-3.0-only
import { parsePatchMajorMinor } from "../knowledge/fact_card_probes.js";
import { getPatch10RemovedGemNote } from "./gem_obtainability.js";
import type { ParsedGemSupportEntry, ParsedSkillSupportEntry } from "./gem_support_parser.js";

/**
 * Known PoE2 1.0 support anchors probed at runtime in `Data/Gems.lua` to determine
 * whether the local engine snapshot has synced to 1.0.0+.
 *
 * - `Break Endurance` / `Break Posture`: 1.0 returning/reworked supports referenced in
 *   official 1.0 patch discussions (auto-retires guard immediately when present).
 * - `Decay`: 1.0.0 new support gem (`SupportDecayPlayer`, present in PoB2 v0.26.0 native 1.0).
 */
export const PATCH_1_0_SUPPORT_ANCHORS: readonly string[] = [
  "Break Endurance",
  "Break Posture",
  "Decay",
] as const;

export type SupportUnobtainableReason =
  | "hidden"
  | "tier_zero_non_lineage"
  | "no_longer_obtainable_text"
  | "patch_1_0_unobtainable"
  | "patch_1_0_removed_guard";

/**
 * Look up an active skill or support against the repo-wide PoE2 1.0 Patch Notes
 * `Can no longer be obtained` SSOT (`gem_obtainability.ts`).
 */
export function getPatch10UnobtainableActiveNote(name: string): string | undefined {
  return getPatch10RemovedGemNote(name);
}

export interface SupportObtainabilityStatus {
  readonly obtainable: boolean;
  readonly reasons: readonly SupportUnobtainableReason[];
  readonly patch10Note?: string | undefined;
}

export interface Patch10SupportGuardState {
  readonly active: boolean;
  readonly retiredReason: string | null;
  readonly detectedEnginePatch: string | null;
  readonly anchorsPresent: readonly string[];
  readonly anchorsMissing: readonly string[];
  readonly legacyTieredRemnants: readonly string[];
  readonly warnings: readonly string[];
}

function isPatchAtLeast10(patch: string | null | undefined): boolean {
  if (patch === undefined || patch === null || patch.trim().length === 0) {
    return false;
  }
  const tuple = parsePatchMajorMinor(patch);
  return tuple !== null && tuple[0] >= 1;
}

/**
 * Inspect parsed `Data/Gems.lua` at runtime and decide whether the transitional pre-1.0
 * support-filtering guard should activate or auto-retire.
 *
 * Auto-retires (`active = false`) whenever:
 * 1. `Data/Gems.lua` contains 1.0 returning anchors (`Break Endurance` / `Break Posture`), OR
 * 2. `Data/Gems.lua` contains `Decay` (PoB2 1.0 native), OR
 * 3. `detectedEnginePatch` is `>= 1.0` AND zero 1.0-removed supports retain `Tier > 0`.
 *
 * Even after the pre-1.0 lag guard auto-retires, gems explicitly marked
 * `Can no longer be obtained` in the repo-wide `gem_obtainability.ts` SSOT (e.g.
 * `Brutus' Brain`, `Catha's Brilliance`, `Alignment I/II`, `Refutation`, `Catharsis`)
 * remain filtered by default until upstream removes them (overridable via
 * `--include-unobtainable`).
 */
export function evaluatePatch10SupportGuard(
  gems: readonly ParsedGemSupportEntry[],
  detectedEnginePatch: string | null,
): Patch10SupportGuardState {
  const supportNamesLower = new Set<string>();
  const legacyTieredRemnants: string[] = [];

  for (const gem of gems) {
    if (!gem.isSupport) {
      continue;
    }
    supportNamesLower.add(gem.name.trim().toLowerCase());
    if (
      !gem.isLineage &&
      gem.tier !== undefined &&
      gem.tier > 0 &&
      getPatch10RemovedGemNote(gem.name) !== undefined
    ) {
      legacyTieredRemnants.push(gem.name);
    }
  }

  const anchorsPresent: string[] = [];
  const anchorsMissing: string[] = [];
  for (const anchor of PATCH_1_0_SUPPORT_ANCHORS) {
    if (supportNamesLower.has(anchor.toLowerCase())) {
      anchorsPresent.push(anchor);
    } else {
      anchorsMissing.push(anchor);
    }
  }

  const hasReturningAnchor =
    supportNamesLower.has("break endurance") || supportNamesLower.has("break posture");
  const hasDecayAnchor = supportNamesLower.has("decay");
  const hasNoLegacyRemnants = legacyTieredRemnants.length === 0;
  const patchIs10 = isPatchAtLeast10(detectedEnginePatch);

  if (gems.length === 0) {
    return {
      active: false,
      retiredReason: "no_gems_lua_loaded",
      detectedEnginePatch,
      anchorsPresent,
      anchorsMissing,
      legacyTieredRemnants,
      warnings: [],
    };
  }

  if (hasReturningAnchor) {
    return {
      active: false,
      retiredReason: `1.0_returning_anchor_present(${anchorsPresent.join(",")})`,
      detectedEnginePatch,
      anchorsPresent,
      anchorsMissing,
      legacyTieredRemnants,
      warnings: [],
    };
  }

  if (hasDecayAnchor) {
    return {
      active: false,
      retiredReason: "1.0_native_gems_lua_verified(Decay_present)",
      detectedEnginePatch,
      anchorsPresent,
      anchorsMissing,
      legacyTieredRemnants,
      warnings: [],
    };
  }

  if (patchIs10 && hasNoLegacyRemnants) {
    return {
      active: false,
      retiredReason: `engine_patch_${detectedEnginePatch}_and_no_legacy_tiered_remnants`,
      detectedEnginePatch,
      anchorsPresent,
      anchorsMissing,
      legacyTieredRemnants,
      warnings: [],
    };
  }

  const warnings: string[] = [];
  if (legacyTieredRemnants.length > 0) {
    warnings.push(
      `Local Data/Gems.lua appears pre-1.0 (detectedPatch=${detectedEnginePatch ?? "unknown"}): auto-retiring 1.0 guard filtered ${legacyTieredRemnants.length} legacy 1.0-removed support(s) (${legacyTieredRemnants.join(", ")}). Pass --include-unobtainable to show them.`,
    );
  } else {
    warnings.push(
      `Local Data/Gems.lua appears pre-1.0 (detectedPatch=${detectedEnginePatch ?? "unknown"}): 1.0 support guard is active until upstream Gems.lua updates.`,
    );
  }
  if (anchorsMissing.length > 0) {
    warnings.push(
      `Local Data/Gems.lua does not yet include 1.0 support anchor(s): ${anchorsMissing.join(", ")}. SkillType rules are never fabricated for absent upstream gems.`,
    );
  }

  return {
    active: true,
    retiredReason: null,
    detectedEnginePatch,
    anchorsPresent,
    anchorsMissing,
    legacyTieredRemnants,
    warnings,
  };
}

/**
 * Classify a support gem's obtainability via:
 * 1. Permanent engine-native rules: `hidden === true`, non-lineage `tier === 0` (or missing Tier),
 *    or `Can no longer be obtained` text.
 * 2. Authoritative PoE2 1.0 Patch Notes SSOT (`gem_obtainability.ts`): tagged as
 *    `patch_1_0_removed_guard` while pre-1.0 lag guard is active, or `patch_1_0_unobtainable`
 *    on 1.0+ engines when upstream `Data/Gems.lua` still retains the removed gem.
 */
export function classifySupportObtainability(
  gem: ParsedGemSupportEntry,
  skill: ParsedSkillSupportEntry | undefined,
  guard: Patch10SupportGuardState,
): SupportObtainabilityStatus {
  const reasons: SupportUnobtainableReason[] = [];
  let patch10Note: string | undefined;

  if (skill?.hidden === true) {
    reasons.push("hidden");
  }
  const isLineage = gem.isLineage || skill?.isLineage === true;
  if (!isLineage && (gem.tier === undefined || gem.tier === 0)) {
    reasons.push("tier_zero_non_lineage");
  }
  if (gem.hasNoLongerObtainableText || skill?.hasNoLongerObtainableText === true) {
    reasons.push("no_longer_obtainable_text");
  }

  const ssotNote = getPatch10RemovedGemNote(gem.name);
  if (ssotNote !== undefined) {
    reasons.push(guard.active ? "patch_1_0_removed_guard" : "patch_1_0_unobtainable");
    patch10Note = ssotNote;
  }

  return {
    obtainable: reasons.length === 0,
    reasons,
    ...(patch10Note !== undefined ? { patch10Note } : {}),
  };
}
