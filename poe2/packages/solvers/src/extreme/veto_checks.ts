// SPDX-License-Identifier: GPL-3.0-only
import type {
  ExtremeCandidateKind,
  ExtremeFeelTradeoffAdvisory,
  ExtremeTierName,
} from "@pob4agents/schema";

export interface StructuralModCheckInput {
  readonly label: string;
  readonly kind: ExtremeCandidateKind;
  readonly gemName?: string | undefined;
  readonly replaceSupportName?: string | undefined;
  readonly modLines?: readonly string[] | undefined;
}

const INVERT_RES_RE =
  /\b(?:treat\s+enemy\s+(?:monster\s+)?(?:(?:elemental|fire|cold|lightning)\s+)?resistance(?:s|\s+values)?\s+as\s+inverted|invert(?:s|ed)?\s+enemy\s+(?:monster\s+)?(?:(?:elemental|fire|cold|lightning)\s+)?resistances?)\b/i;

const IGNORE_RES_RE =
  /\bignores?\s+(?:non-negative\s+)?(?:enemy\s+(?:monster\s+)?)?(?:(?:elemental|fire|cold|lightning|chaos)\s+)?resistances?\b/i;

const PENETRATES_RES_RE =
  /\bpenetrates?\s+\d+(?:\.\d+)?%?\s+(?:of\s+)?(?:enemy\s+)?(?:elemental|fire|cold|lightning|chaos)\s+resistances?\b/i;

const ELE_PENETRATION_NAME_RE =
  /\b(?:elemental|fire|cold|lightning)\s+penetration\b|\bpenetration\s+(?:support|rune)\b/i;

const ATTACK_ONLY_LINE_RE =
  /\b(?:attack\s+damage|for\s+attacks|with\s+attacks|with\s+attack\s+skills|attack\s+hits?|melee\s+damage|for\s+melee|with\s+melee|area\s+of\s+effect\s+for\s+attacks|critical\s+damage\s+bonus\s+for\s+attack|critical\s+hit\s+chance\s+for\s+attacks|attack\s+critical|damage\s+with\s+(?:bows?|crossbows?|spears?|maces?|axes?|swords?|quarterstaves?|flails?|weapons?))\b/i;

const HYBRID_SPELL_OR_CAST_RE = /\b(?:spell|spells|cast|casting)\b/i;

const AOE_PENALTY_SUPPORT_RE =
  /\b(?:concentrated\s+effect|concentrated\s+area|less\s+area\s+of\s+effect|reduced\s+area\s+of\s+effect)\b/i;

const AOE_FEEL_SUPPORT_RE =
  /\b(?:magnified\s+effect|magnified\s+area|expanse|increased\s+area(?:\s+of\s+effect)?|area\s+of\s+effect|astral\s+projection)\b/i;

const PROJ_SPEED_PENALTY_SUPPORT_RE =
  /\b(?:deceleration|slower\s+projectiles|less\s+projectile\s+speed|reduced\s+projectile\s+speed)\b/i;

const PROJ_SPEED_FEEL_SUPPORT_RE =
  /\b(?:projectile\s+acceleration|acceleration|faster\s+projectiles|projectile\s+speed|fork|chain|ricochet|pierce|scattershot|multishot|wildshards|split)\b/i;

/**
 * Structurally veto enemy resistance inversion, ignore-resistance, or elemental resistance
 * penetration anoints/mods/supports when enemy resistance is already negative (< 0%).
 */
export function detectNegativeResistAntiSynergyMod(
  cand: StructuralModCheckInput,
  options: { readonly preInversionNegative?: boolean | undefined } = {},
): string | null {
  const lines = cand.modLines ?? [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    if (INVERT_RES_RE.test(line)) {
      return `Negative-resistance inversion anti-synergy: '${cand.label}' carries resistance-inversion mod ("${line}"), which flips negative enemy resistance positive into a net DPS loss.`;
    }
    if (IGNORE_RES_RE.test(line)) {
      return `Negative-resistance ignore anti-synergy: '${cand.label}' ignores enemy resistance ("${line}"), discarding negative resistance shredding (0% effective res instead of sub-zero).`;
    }
    if (PENETRATES_RES_RE.test(line)) {
      return `Sub-zero penetration floor illusion: '${cand.label}' relies on resistance penetration ("${line}"), which yields 0% damage once enemy resistance is <= 0% (PoE2 0% penetration floor).`;
    }
  }
  const nameAndLabel = `${cand.gemName ?? ""} ${cand.label}`;
  if (ELE_PENETRATION_NAME_RE.test(nameAndLabel)) {
    const negDesc =
      options.preInversionNegative === true
        ? "enemy resistance is negative"
        : "effective enemy resistance is <= 0%";
    return `Sub-zero penetration floor illusion: '${cand.gemName ?? cand.label}' penetrates resistance, which yields 0% damage when ${negDesc} (PoE2 0% penetration floor).`;
  }
  return null;
}

/**
 * Structurally veto attack-only modifier riders on pure Spell builds (while preserving hybrid
 * "Attack and Cast Speed" / "Attack and Spell" lines).
 */
export function detectAttackOnlyRiderOnSpell(cand: StructuralModCheckInput): string | null {
  const lines = cand.modLines ?? [];
  const matched: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || HYBRID_SPELL_OR_CAST_RE.test(line)) {
      continue;
    }
    if (ATTACK_ONLY_LINE_RE.test(line)) {
      matched.push(line);
    }
  }
  if (matched.length > 0) {
    return `Spell-build tag lock: '${cand.label}' carries attack-only modifier rider(s) (${matched.slice(0, 2).join("; ")}) that do not scale Spell hits.`;
  }
  return null;
}

/**
 * Emit a structured AoE / projectile-speed feel tradeoff advisory on support swaps so
 * `balanced` (clear/mapping) and `boss` (single-target burst) profiles surface the exact
 * mechanical feel tradeoff rather than hiding it behind raw panel DPS.
 */
export function detectSupportFeelTradeoffAdvisory(
  cand: StructuralModCheckInput,
  tier: ExtremeTierName,
): ExtremeFeelTradeoffAdvisory | null {
  if (cand.kind !== "support") {
    return null;
  }
  const incomingName = (cand.gemName ?? cand.label.replace(/^Support:\s*/i, "")).trim();
  const replacedName = cand.replaceSupportName?.trim();
  const incomingText = `${incomingName} ${(cand.modLines ?? []).join(" ")}`;

  const incomingLosesAoe = AOE_PENALTY_SUPPORT_RE.test(incomingText);
  const incomingGrantsAoe = !incomingLosesAoe && AOE_FEEL_SUPPORT_RE.test(incomingText);
  const replacedWasAoe =
    replacedName !== undefined && replacedName.length > 0 && AOE_FEEL_SUPPORT_RE.test(replacedName);
  const losesAoe = incomingLosesAoe || (replacedWasAoe && !incomingGrantsAoe);

  const incomingLosesProjSpeed = PROJ_SPEED_PENALTY_SUPPORT_RE.test(incomingText);
  const incomingGrantsProjSpeed =
    !incomingLosesProjSpeed && PROJ_SPEED_FEEL_SUPPORT_RE.test(incomingText);
  const replacedWasProjSpeed =
    replacedName !== undefined &&
    replacedName.length > 0 &&
    PROJ_SPEED_FEEL_SUPPORT_RE.test(replacedName);
  const losesProjSpeed =
    incomingLosesProjSpeed || (replacedWasProjSpeed && !incomingGrantsProjSpeed);

  if (!losesAoe && !losesProjSpeed) {
    return null;
  }

  const dimension: ExtremeFeelTradeoffAdvisory["dimension"] =
    losesAoe && losesProjSpeed ? "aoe_and_projectile_speed" : losesAoe ? "aoe" : "projectile_speed";
  const feelLabel =
    dimension === "aoe_and_projectile_speed"
      ? "AoE and projectile speed/coverage"
      : dimension === "aoe"
        ? "Area of Effect (AoE)"
        : "projectile speed/coverage";
  const swapDesc =
    replacedName !== undefined && replacedName.length > 0
      ? `Swapping '${replacedName}' -> '${incomingName}'`
      : `Adding '${incomingName}'`;
  const profileHint =
    tier === "boss"
      ? "aligned with 'boss' single-target burst profile; consider keeping the feel support for 'balanced' mapping."
      : "recommended primarily for 'boss' single-target encounters; in 'balanced' mapping keep clear/feel support if coverage feels noticeably worse.";

  return {
    dimension,
    direction: "loss",
    recommendedProfile: "boss",
    incomingSupport: incomingName,
    ...(replacedName !== undefined && replacedName.length > 0
      ? { replacedSupport: replacedName }
      : {}),
    summary: `${swapDesc} trades away ${feelLabel} for single-target DPS (${profileHint})`,
  };
}
