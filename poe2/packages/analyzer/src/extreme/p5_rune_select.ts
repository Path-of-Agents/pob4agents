// SPDX-License-Identifier: GPL-3.0-only
import {
  buildSingleSocketRunePlan,
  checkSocketableLimitConflict,
  effectiveAttrDeficits,
  getSocketableLimitInfo,
  inspectAugmentSideEffects,
  lookupRune,
  type RuneEntry,
  type RuneInstillCatalog,
  remainingRunesOnTargetItem,
  type resolveItemAugmentTypes,
  resolveRuneEffectsForItem,
  resolveRunePriceEx,
  type StatSnapshot,
  socketEffectMultiplier,
  spiritDeficit,
} from "@pob4agents/solvers";
import { roundTo } from "../worker_adapter.js";

const PLAIN_POSITIVE_RESIST_RE =
  /^\+\d+(?:\.\d+)?%\s+to\s+(?:fire|cold|lightning|chaos)\s+resistance$|^\+\d+(?:\.\d+)?%\s+to\s+all\s+elemental\s+resistances$/i;

const FUNCTIONAL_CORE_MOD_RE =
  /\b(?:cooldown\s+recovery|skill\s+effect\s+duration|reservation\s+efficiency|to\s+spirit\b|convert\s+\d+%\s+of\s+requirements|level\s+of\s+all|meta\s+skill|energy\s+gain|triggered|area\s+of\s+effect|projectile|curse\s+magnitude|magnitude\s+of\s+(?:bleeding|ignite|shock|ailments)|gain\s+\d+\s+rage|minions?\s+have)\b/i;

/**
 * Per-item hard-floor regression guard for remediation swaps: rejects any swap that introduces
 * or worsens an attribute (Str/Dex/Int incl. WS2) or Spirit deficit, even if resistances improved.
 */
export function detectRemediationHardRegression(
  before: StatSnapshot,
  after: StatSnapshot,
): string | null {
  const attrBefore = effectiveAttrDeficits(before);
  const attrAfter = effectiveAttrDeficits(after);
  const regressions: string[] = [];
  if (attrAfter.str > attrBefore.str) {
    regressions.push(`Str deficit ${attrBefore.str} -> ${attrAfter.str}`);
  }
  if (attrAfter.dex > attrBefore.dex) {
    regressions.push(`Dex deficit ${attrBefore.dex} -> ${attrAfter.dex}`);
  }
  if (attrAfter.int > attrBefore.int) {
    regressions.push(`Int deficit ${attrBefore.int} -> ${attrAfter.int}`);
  }
  const spiritBefore = spiritDeficit(before);
  const spiritAfter = spiritDeficit(after);
  if (spiritAfter > spiritBefore) {
    regressions.push(`Spirit deficit ${spiritBefore} -> ${spiritAfter}`);
  }
  return regressions.length > 0 ? regressions.join("; ") : null;
}

/**
 * Reject remediation swaps that drop net EHP when hard floors still remain unmet.
 */
export function detectRemediationUnmetEhpDrop(
  beforeEhp: number,
  afterEhp: number,
  nextHardMet: boolean,
): string | null {
  if (nextHardMet || beforeEhp <= 0 || afterEhp >= beforeEhp - 1e-6) {
    return null;
  }
  const dropPct = roundTo(((afterEhp - beforeEhp) / beforeEhp) * 100, 2);
  return `net EHP dropped ${dropPct}% (${Math.round(beforeEhp)} -> ${Math.round(afterEhp)}) while hard floors remain unmet`;
}

const ELEMENT_POSITIVE_RESIST_RES = new Map<string, RegExp>([
  ["fire", /^\+(\d+(?:\.\d+)?)%\s+to\s+(?:fire\s+resistance|all\s+elemental\s+resistances)$/i],
  ["cold", /^\+(\d+(?:\.\d+)?)%\s+to\s+(?:cold\s+resistance|all\s+elemental\s+resistances)$/i],
  [
    "lightning",
    /^\+(\d+(?:\.\d+)?)%\s+to\s+(?:lightning\s+resistance|all\s+elemental\s+resistances)$/i,
  ],
  ["chaos", /^\+(\d+(?:\.\d+)?)%\s+to\s+chaos\s+resistance$/i],
]);

const NEGATIVE_RESIST_PREFIX_RE = /^-\d+(?:\.\d+)?%\s+to\s+/i;

export function extractPositiveElementResistGain(
  mods: readonly string[],
  element: string,
  multiplier: number,
): number {
  const el = element.trim().toLowerCase();
  const exactRe = ELEMENT_POSITIVE_RESIST_RES.get(el);
  if (exactRe === undefined) {
    return 0;
  }
  let total = 0;
  for (const rawLine of mods) {
    const st = rawLine.trim();
    if (NEGATIVE_RESIST_PREFIX_RE.test(st) && /\bresistances?\b/i.test(st)) {
      return 0;
    }
    const m = exactRe.exec(st);
    if (m?.[1] !== undefined) {
      total += Math.floor(Number.parseFloat(m[1]) * multiplier);
    }
  }
  return total;
}

export function isProtectedExistingSocketable(
  catalog: RuneInstillCatalog,
  existingRune: string,
  parity: ReturnType<typeof resolveItemAugmentTypes>,
  charLevel: number,
  isShaman: boolean,
): boolean {
  const limitInfo = getSocketableLimitInfo(catalog, existingRune);
  if (limitInfo !== null && (limitInfo.limit === 1 || limitInfo.limitId !== undefined)) {
    return true;
  }
  const entry = lookupRune(catalog, existingRune);
  if (entry === null) {
    return false;
  }
  if (entry.isSocketBound) {
    return true;
  }
  const eff = resolveRuneEffectsForItem(entry, parity, charLevel, isShaman);
  if (entry.kind !== "Rune") {
    // Protect non-rune functional cores (SoulCore/Idol/AbyssalEye/CongealedMist) unless plain resist-only.
    return eff.mods.length === 0 || eff.mods.some((m) => !PLAIN_POSITIVE_RESIST_RE.test(m.trim()));
  }
  return eff.mods.some((m) => FUNCTIONAL_CORE_MOD_RE.test(m));
}

export interface RankedSlotRuneOption {
  readonly rune: RuneEntry;
  readonly effMods: readonly string[];
  readonly plan: NonNullable<ReturnType<typeof buildSingleSocketRunePlan>>;
  readonly netGain: number;
  readonly priceEx: number;
  readonly closesGap: boolean;
}

export function rankSlotRemediationRunes(params: {
  readonly candidates: readonly RuneEntry[];
  readonly catalog: RuneInstillCatalog;
  readonly parity: ReturnType<typeof resolveItemAugmentTypes>;
  readonly blockedSockets: ReadonlySet<number> | undefined;
  readonly equippedRunesElsewhere: readonly string[];
  readonly element: string;
  readonly neededGap: number;
  readonly charLevel: number;
  readonly isShaman: boolean;
}): readonly RankedSlotRuneOption[] {
  const options: RankedSlotRuneOption[] = [];
  for (const rune of params.candidates) {
    const eff = resolveRuneEffectsForItem(rune, params.parity, params.charLevel, params.isShaman);
    if (eff.reasons.length > 0) {
      continue;
    }
    const mult = socketEffectMultiplier(params.parity, rune.kind);
    if (inspectAugmentSideEffects(eff.mods, mult).reducesMaxRes) {
      continue;
    }
    const rawGain = extractPositiveElementResistGain(eff.mods, params.element, mult);
    if (rawGain <= 0) {
      continue;
    }
    const plan = buildSingleSocketRunePlan(params.parity, rune.name, params.blockedSockets);
    if (plan === null) {
      continue;
    }
    if (
      checkSocketableLimitConflict(params.catalog, rune, [
        ...params.equippedRunesElsewhere,
        ...remainingRunesOnTargetItem(params.parity, plan.targetSocketIndex),
      ]) !== null
    ) {
      continue;
    }
    let replacedGain = 0;
    const replacedName =
      plan.targetSocketIndex < params.parity.existingRunes.length
        ? params.parity.existingRunes[plan.targetSocketIndex]
        : undefined;
    if (replacedName !== undefined) {
      const replacedEntry = lookupRune(params.catalog, replacedName);
      if (replacedEntry !== null) {
        const repEff = resolveRuneEffectsForItem(
          replacedEntry,
          params.parity,
          params.charLevel,
          params.isShaman,
        );
        const repMult = socketEffectMultiplier(params.parity, replacedEntry.kind);
        replacedGain = extractPositiveElementResistGain(repEff.mods, params.element, repMult);
      }
    }
    const netGain = rawGain - replacedGain;
    if (netGain <= 0) {
      continue;
    }
    const [priceEx] = resolveRunePriceEx(rune);
    options.push({
      rune,
      effMods: eff.mods,
      plan,
      netGain,
      priceEx,
      closesGap: netGain >= params.neededGap,
    });
  }

  options.sort((a, b) => {
    if (a.closesGap !== b.closesGap) {
      return a.closesGap ? -1 : 1;
    }
    if (a.closesGap) {
      // Min-tier rune that closes the gap in 1 socket (cheapest tier, then smallest sufficient gain).
      return (
        a.priceEx - b.priceEx || a.netGain - b.netGain || a.rune.name.localeCompare(b.rune.name)
      );
    }
    // No single rune closes the gap: take highest resistance gain first, then lowest price.
    return b.netGain - a.netGain || a.priceEx - b.priceEx || a.rune.name.localeCompare(b.rune.name);
  });
  return options;
}
