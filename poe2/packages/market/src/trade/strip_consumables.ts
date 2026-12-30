// SPDX-License-Identifier: GPL-3.0-only
import { parseAllocatesLine, parseColonHeaderValue } from "@pob4agents/core";

export const SOCKET_BOUND_RUNE_NAMES: ReadonlySet<string> = new Set([
  "Soul Core of Atmohua",
  "Soul Core of Azcapa",
  "Soul Core of Cholotl",
  "Soul Core of Citaqualotl",
  "Soul Core of Jiquani",
  "Soul Core of Opiloti",
  "Soul Core of Puhuarte",
  "Soul Core of Quipolatl",
  "Soul Core of Tacati",
  "Soul Core of Ticaba",
  "Soul Core of Topotante",
  "Soul Core of Tzamoto",
  "Soul Core of Zantipi",
]);

const QUALITY_RE = /^Quality:\s*\+?(\d+)%?/i;
const IMPLICITS_RE = /^Implicits:\s*(\d+)$/i;
const RUNE_MOD_TAG_RE = /\{rune\}/i;

export type QualityCurrencyKind = "armourers_scrap" | "blacksmiths_whetstone" | "arcanists_etcher";

export interface ConsumablesBucket {
  readonly socketables: Readonly<Record<string, number>>;
  readonly anointEmotions: Readonly<Record<string, number>>;
  readonly currency: {
    readonly artificersOrb: number;
    readonly armourersScrap: number;
    readonly blacksmithsWhetstone: number;
    readonly arcanistsEtcher: number;
  };
}

export interface StrippedItemConsumables {
  readonly cleanedRawText: string;
  readonly isMirrored: boolean;
  readonly isAnointLocked: boolean;
  readonly strippedRunes: readonly string[];
  readonly preservedBoundRunes: readonly string[];
  readonly strippedAnointNotable: string | null;
  readonly lockedAnointNotable: string | null;
  readonly anointEmotions: readonly string[];
  readonly artificerSocketCount: number;
  readonly qualityCurrencyKind: QualityCurrencyKind | null;
  readonly qualityCurrencyCount: number;
}

export function extractAllocatesNotable(rawText: string): string | null {
  for (const ln of rawText.split(/\r?\n/)) {
    const notable = parseAllocatesLine(ln);
    if (notable !== null) {
      return notable;
    }
  }
  return null;
}

/**
 * Pure consumable stripper for `#22` L0 shopping-list:
 * - Protects `Mirrored` items (no runes or anoint stripped).
 * - Preserves `isSocketBound` runes on the main item; strips replaceable `{rune}` lines & `Rune:` headers.
 * - Preserves `Allocates <Notable>` on `Corrupted` / `Sanctified` / `Mirrored` amulets;
 *   strips unlocked `Allocates <Notable>` and expands it to 3 Distilled/Liquid Emotions via `instillRecipes`.
 */
function inferQualityCurrencyKind(
  rawText: string,
  slot?: string | undefined,
): QualityCurrencyKind | null {
  const lowRaw = rawText.toLowerCase();
  const lowSlot = (slot ?? "").trim().toLowerCase();
  if (
    lowSlot === "helmet" ||
    lowSlot === "body armour" ||
    lowSlot === "gloves" ||
    lowSlot === "boots" ||
    /\b(?:armour|evasion(?:\s+rating)?|energy\s+shield)\s*:/i.test(rawText)
  ) {
    return "armourers_scrap";
  }
  if (
    /\b(?:wand|sceptre|staff)\b/i.test(lowRaw) &&
    !/\bquarterstaff\b/i.test(lowRaw) &&
    !/\bphysical\s+damage\s*:/i.test(rawText)
  ) {
    return "arcanists_etcher";
  }
  if (
    lowSlot.includes("weapon") ||
    /\b(?:physical\s+damage|attacks\s+per\s+second)\s*:/i.test(rawText)
  ) {
    return "blacksmiths_whetstone";
  }
  return null;
}

export function stripConsumablesFromItemRaw(
  rawText: string,
  options: {
    readonly slot?: string | undefined;
    readonly socketBoundNames?: ReadonlySet<string> | undefined;
    readonly instillRecipes?: ReadonlyMap<string, readonly string[]> | undefined;
  } = {},
): StrippedItemConsumables {
  const lines = rawText.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const boundSet = options.socketBoundNames ?? SOCKET_BOUND_RUNE_NAMES;

  let isMirrored = false;
  let isCorrupted = false;
  let isSanctified = false;
  let artificerSocketCount = 0;
  let qualityPct = 0;

  for (const ln of lines) {
    const trimmed = ln.trim();
    const low = trimmed.toLowerCase();
    if (low === "mirrored") {
      isMirrored = true;
    } else if (low === "corrupted" || low === "twice corrupted") {
      isCorrupted = true;
    } else if (low === "sanctified") {
      isSanctified = true;
    }
    const socketsVal = parseColonHeaderValue(trimmed, "Sockets");
    if (socketsVal !== null) {
      artificerSocketCount += socketsVal
        .split(/[\s-]+/)
        .filter((tok) => tok.toUpperCase() === "S").length;
    }
    const qm = QUALITY_RE.exec(trimmed);
    if (qm?.[1] !== undefined) {
      const parsedQ = Number.parseInt(qm[1], 10);
      if (Number.isFinite(parsedQ) && parsedQ > 0) {
        qualityPct = Math.min(20, parsedQ);
      }
    }
  }

  const isAnointLocked = isMirrored || isCorrupted || isSanctified;
  const existingAnoint = extractAllocatesNotable(rawText);

  const strippedRunes: string[] = [];
  const preservedBoundRunes: string[] = [];
  for (const ln of lines) {
    const rname = parseColonHeaderValue(ln, "Rune");
    if (rname !== null) {
      if (isMirrored || boundSet.has(rname)) {
        preservedBoundRunes.push(rname);
      } else {
        strippedRunes.push(rname);
      }
    }
  }

  const stripAnoint = existingAnoint !== null && !isAnointLocked;
  const stripReplaceableRuneLines = !isMirrored && preservedBoundRunes.length === 0;
  const outLines: string[] = [];
  let implIdx: number | null = null;
  let origImplCount: number | null = null;
  let seenImpl = 0;
  let removedImpl = 0;

  for (const ln of lines) {
    const trimmed = ln.trim();
    const im = IMPLICITS_RE.exec(trimmed);
    if (im?.[1] !== undefined) {
      implIdx = outLines.length;
      origImplCount = Number.parseInt(im[1], 10);
      outLines.push(ln);
      continue;
    }

    const runeName = parseColonHeaderValue(trimmed, "Rune");
    if (runeName !== null && !isMirrored && !boundSet.has(runeName)) {
      continue;
    }

    const isInImplicitBlock = origImplCount !== null && seenImpl < origImplCount;
    if (stripAnoint && parseAllocatesLine(trimmed) !== null) {
      if (isInImplicitBlock) {
        removedImpl += 1;
        seenImpl += 1;
      }
      continue;
    }
    if (stripReplaceableRuneLines && RUNE_MOD_TAG_RE.test(trimmed)) {
      if (isInImplicitBlock) {
        removedImpl += 1;
        seenImpl += 1;
      }
      continue;
    }

    if (isInImplicitBlock && trimmed.length > 0) {
      seenImpl += 1;
    }
    outLines.push(ln);
  }

  if (implIdx !== null && origImplCount !== null && removedImpl > 0) {
    outLines[implIdx] = `Implicits: ${Math.max(0, origImplCount - removedImpl)}`;
  }

  const strippedAnointNotable = stripAnoint ? existingAnoint : null;
  const lockedAnointNotable = !stripAnoint ? existingAnoint : null;
  let anointEmotions: readonly string[] = [];
  if (strippedAnointNotable !== null && options.instillRecipes !== undefined) {
    anointEmotions =
      options.instillRecipes.get(strippedAnointNotable.toLowerCase()) ??
      options.instillRecipes.get(strippedAnointNotable) ??
      [];
  }

  const qualityCurrencyKind =
    !isMirrored && !isCorrupted && qualityPct > 0
      ? inferQualityCurrencyKind(rawText, options.slot)
      : null;
  const qualityCurrencyCount = qualityCurrencyKind !== null ? qualityPct : 0;

  return {
    cleanedRawText: outLines.join("\n"),
    isMirrored,
    isAnointLocked,
    strippedRunes,
    preservedBoundRunes,
    strippedAnointNotable,
    lockedAnointNotable,
    anointEmotions,
    artificerSocketCount: isMirrored ? 0 : artificerSocketCount,
    qualityCurrencyKind,
    qualityCurrencyCount,
  };
}

export function aggregateConsumables(items: readonly StrippedItemConsumables[]): ConsumablesBucket {
  const socketables: Record<string, number> = {};
  const anointEmotions: Record<string, number> = {};
  let artificersOrb = 0;
  let armourersScrap = 0;
  let blacksmithsWhetstone = 0;
  let arcanistsEtcher = 0;

  for (const item of items) {
    for (const r of item.strippedRunes) {
      socketables[r] = (socketables[r] ?? 0) + 1;
    }
    for (const emo of item.anointEmotions) {
      anointEmotions[emo] = (anointEmotions[emo] ?? 0) + 1;
    }
    artificersOrb += item.artificerSocketCount;
    if (item.qualityCurrencyCount > 0) {
      if (item.qualityCurrencyKind === "armourers_scrap") {
        armourersScrap += item.qualityCurrencyCount;
      } else if (item.qualityCurrencyKind === "blacksmiths_whetstone") {
        blacksmithsWhetstone += item.qualityCurrencyCount;
      } else if (item.qualityCurrencyKind === "arcanists_etcher") {
        arcanistsEtcher += item.qualityCurrencyCount;
      }
    }
  }

  return {
    socketables,
    anointEmotions,
    currency: {
      artificersOrb,
      armourersScrap,
      blacksmithsWhetstone,
      arcanistsEtcher,
    },
  };
}
