// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  err,
  ok,
  ownValue,
  parseAllocatesLine,
  parseColonHeaderValue,
  type Result,
} from "@pob4agents/core";
import { classifyImmutableItemFlagLine, detectImmutableItemFlag } from "@pob4agents/game-data";
import {
  lookupRune,
  type RuneEntry,
  type RuneInstillCatalog,
  type RuneSlotEffect,
} from "./catalog.js";
import {
  ARMOUR_TYPES,
  CASTER_TYPES,
  inferItemTypeFromText,
  MARTIAL_WEAPON_TYPES,
  matchItemTypeInText,
} from "./item_types.js";

const OVERRIDE_RE = /^this item gains bonuses from socketed items as though it was a? ?(.+)$/i;
const IMPLICITS_RE = /^Implicits:\s*(\d+)$/i;

function isWordCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function matchesAsciiLowerAt(text: string, offset: number, lowerSuffix: string): boolean {
  if (offset + lowerSuffix.length > text.length) {
    return false;
  }
  for (let k = 0; k < lowerSuffix.length; k += 1) {
    const code = text.charCodeAt(offset + k);
    const lowered = code >= 65 && code <= 90 ? code + 32 : code;
    if (lowered !== lowerSuffix.charCodeAt(k)) {
      return false;
    }
  }
  return true;
}

function sumPrecedingIntegers(text: string, suffixLower: string): number {
  const firstCh = suffixLower.charAt(0);
  let sum = 0.0;
  let pos = 0;
  while (pos < text.length) {
    const idx = text.indexOf(firstCh, pos);
    if (idx === -1) {
      break;
    }
    if (!matchesAsciiLowerAt(text, idx, suffixLower)) {
      pos = idx + 1;
      continue;
    }
    const endIdx = idx + suffixLower.length;
    if (endIdx < text.length && isWordCharCode(text.charCodeAt(endIdx))) {
      pos = endIdx;
      continue;
    }
    let start = idx;
    while (start > 0) {
      const code = text.charCodeAt(start - 1);
      if (code >= 48 && code <= 57) {
        start -= 1;
      } else {
        break;
      }
    }
    if (start < idx) {
      sum += Number.parseFloat(text.slice(start, idx));
    }
    pos = endIdx;
  }
  return sum;
}

export interface SocketParityResult {
  readonly baseType: "weapon" | "armour" | "caster" | null;
  readonly specificType: string;
  readonly overrideType: string | null;
  readonly acceptedKeys: readonly string[];
  readonly runeSocketCount: number;
  readonly jewelSocketCount: number;
  readonly isMirrored: boolean;
  readonly isCorrupted: boolean;
  readonly isSanctified: boolean;
  readonly effectItemPct: number;
  readonly effectRunePct: number;
  readonly effectSoulCorePct: number;
  readonly existingRunes: readonly string[];
  readonly lockedSocketIndices: readonly number[];
}

export function socketEffectMultiplier(parity: SocketParityResult, kind: string): number {
  let bonus = parity.effectItemPct;
  const k = kind.toLowerCase();
  if (k === "soulcore") {
    bonus += parity.effectSoulCorePct;
  } else if (k === "rune") {
    bonus += parity.effectRunePct;
  }
  return 1.0 + bonus / 100.0;
}

export function parseSocketedAugmentOverride(rawText: string): string | null {
  for (const line of rawText.split(/\r?\n/)) {
    const cleaned = line
      .trim()
      .replace(/^\{[^}]+\}/, "")
      .trim()
      .toLowerCase();
    const m = OVERRIDE_RE.exec(cleaned);
    if (m !== null && m[1] !== undefined) {
      let val = m[1].trim().replace(/\.$/, "");
      if (val.startsWith("an ")) {
        val = val.slice(3).trim();
      } else if (val.startsWith("a ")) {
        val = val.slice(2).trim();
      }
      return val;
    }
  }
  return null;
}

export function parseSocketedEffectModifiers(rawText: string): readonly [number, number, number] {
  let itemPct = 0.0;
  let runePct = 0.0;
  let corePct = 0.0;
  for (const line of rawText.split(/\r?\n/)) {
    const cleaned = line.trim().replace(/^\{[^}]+\}/, "");
    itemPct += sumPrecedingIntegers(cleaned, "% increased effect of socketed items");
    runePct += sumPrecedingIntegers(cleaned, "% increased effect of socketed runes");
    corePct += sumPrecedingIntegers(cleaned, "% increased effect of socketed soul cores");
  }
  return [itemPct, runePct, corePct];
}

export interface ResolveAugmentTypesOptions {
  readonly itemType: string;
  readonly subType?: string | undefined;
  readonly rawText?: string | undefined;
  readonly baseName?: string | undefined;
  readonly socketBoundNames?: ReadonlySet<string> | undefined;
}

export function resolveItemAugmentTypes(opts: ResolveAugmentTypesOptions): SocketParityResult {
  const rawText = opts.rawText ?? "";
  let itLow = opts.itemType.trim().toLowerCase();
  const subLow = (opts.subType ?? "").trim().toLowerCase();
  const bnLow = (opts.baseName ?? "").trim().toLowerCase();

  if (itLow.length === 0) {
    itLow = inferItemTypeFromText(rawText, bnLow);
  } else if (itLow === "helm") {
    itLow = "helmet";
  } else if (itLow === "body" || itLow === "chest" || itLow === "bodyarmour") {
    itLow = "body armour";
  } else if (
    !CASTER_TYPES.has(itLow) &&
    !MARTIAL_WEAPON_TYPES.has(itLow) &&
    !ARMOUR_TYPES.has(itLow)
  ) {
    const normalized = matchItemTypeInText(itLow);
    if (normalized.length > 0) {
      itLow = normalized;
    }
  }

  const override = parseSocketedAugmentOverride(rawText);
  let baseType: "weapon" | "armour" | "caster" | null;
  let specificType: string;

  if (override !== null) {
    baseType = "armour";
    specificType = override;
  } else if (CASTER_TYPES.has(itLow)) {
    baseType = "caster";
    specificType = itLow;
  } else if (itLow === "quarterstaff" || itLow === "warstaff" || subLow === "warstaff") {
    baseType = "weapon";
    specificType = "quarterstaff";
  } else if (MARTIAL_WEAPON_TYPES.has(itLow)) {
    baseType = "weapon";
    specificType = itLow;
  } else if (
    itLow === "buckler" ||
    (itLow === "shield" && (subLow === "evasion" || bnLow.includes("buckler")))
  ) {
    baseType = "armour";
    specificType = "buckler";
  } else if (ARMOUR_TYPES.has(itLow)) {
    baseType = "armour";
    specificType = itLow;
  } else {
    baseType = null;
    specificType = itLow;
  }

  const keys: string[] = [];
  if (baseType !== null) {
    keys.push(baseType);
  }
  if (specificType.length > 0 && !keys.includes(specificType)) {
    keys.push(specificType);
  }
  if (
    (specificType === "one hand sword" || specificType === "two hand sword") &&
    !keys.includes("sword")
  ) {
    keys.push("sword");
  }
  if (baseType === "weapon" || specificType === "wand" || specificType === "staff") {
    keys.push("martial weapon wand or staff");
  }

  let runeSockets = 0;
  let jewelSockets = 0;
  let existingRunes: string[] = [];
  let isMirrored = false;
  let isCorrupted = false;
  let isSanctified = false;
  let inHeader = true;

  for (const line of rawText.split(/\r?\n/)) {
    const st = line.trim();
    const low = st.toLowerCase();
    if (low === "mirrored") {
      isMirrored = true;
    } else if (low === "corrupted") {
      isCorrupted = true;
    } else if (low === "sanctified") {
      isSanctified = true;
    }
    if (inHeader && IMPLICITS_RE.test(st)) {
      inHeader = false;
      continue;
    }
    if (inHeader) {
      const socketsVal = parseColonHeaderValue(st, "Sockets");
      if (socketsVal !== null) {
        const toks = socketsVal
          .split(/[\s-]+/)
          .map((t) => t.trim().toUpperCase())
          .filter((t) => t.length > 0);
        runeSockets += toks.filter((t) => t === "S").length;
        jewelSockets += toks.filter((t) => t === "J").length;
      }
      const rname = parseColonHeaderValue(st, "Rune");
      if (rname !== null && rname.toLowerCase() !== "none") {
        existingRunes.push(rname);
      }
    }
  }

  if (runeSockets > 0 && existingRunes.length > runeSockets) {
    existingRunes = existingRunes.slice(0, runeSockets);
  }

  const locked: number[] = [];
  const boundNames = opts.socketBoundNames;
  if (boundNames !== undefined && boundNames.size > 0) {
    const boundLower = new Set<string>();
    for (const bn of boundNames) {
      boundLower.add(bn.trim().toLowerCase());
    }
    for (let i = 0; i < existingRunes.length; i += 1) {
      const rn = existingRunes[i];
      if (rn !== undefined && boundLower.has(rn.trim().toLowerCase())) {
        locked.push(i);
      }
    }
  }

  const [effItem, effRune, effCore] = parseSocketedEffectModifiers(rawText);
  return {
    baseType,
    specificType,
    overrideType: override,
    acceptedKeys: keys,
    runeSocketCount: runeSockets > 0 ? runeSockets : existingRunes.length,
    jewelSocketCount: jewelSockets,
    isMirrored,
    isCorrupted,
    isSanctified,
    effectItemPct: effItem,
    effectRunePct: effRune,
    effectSoulCorePct: effCore,
    existingRunes,
    lockedSocketIndices: locked,
  };
}

const SHIELD_SUBTYPE_COMPOSITE_FALLBACK: Readonly<Record<string, string>> = {
  targe: "buckler or targe",
  buckler: "buckler or targe",
  "tower shield": "non-parrying shields",
  "crest shield": "non-parrying shields",
};

export function resolveRuneEffectsForItem(
  rune: RuneEntry,
  parity: SocketParityResult,
  charLevel = 100,
  isShaman = false,
): { readonly mods: readonly string[]; readonly reasons: readonly string[] } {
  const matchedSlots: RuneSlotEffect[] = [];
  for (const key of parity.acceptedKeys) {
    const eff = ownValue(rune.slots, key);
    if (eff !== undefined && !matchedSlots.includes(eff)) {
      matchedSlots.push(eff);
    }
  }
  // Exact PoB2 v0.28.0 ItemsTab.lua:2426-2450 parity for split shield subtypes:
  // 1. Direct subtype slot (`targe`/`buckler`/`tower shield`/`crest shield`) already matched above.
  // 2. Legacy composite slot (`buckler or targe` / `non-parrying shields`) if an older catalog is supplied.
  // 3. Generic `"shield"` fallback applies ONLY to `SoulCore` when no direct subtype entry exists
  //    (mirrors `isSoulCoreMatch` in ItemsTab.lua:2439-2444).
  const compositeKey = ownValue(SHIELD_SUBTYPE_COMPOSITE_FALLBACK, parity.specificType);
  if (compositeKey !== undefined && ownValue(rune.slots, parity.specificType) === undefined) {
    const compositeEff = ownValue(rune.slots, compositeKey);
    if (compositeEff !== undefined) {
      if (!matchedSlots.includes(compositeEff)) {
        matchedSlots.push(compositeEff);
      }
    } else if (rune.kind === "SoulCore") {
      const genericEff = ownValue(rune.slots, "shield");
      if (genericEff !== undefined && !matchedSlots.includes(genericEff)) {
        matchedSlots.push(genericEff);
      }
    }
  }
  if (matchedSlots.length === 0) {
    return {
      mods: [],
      reasons: [
        `Rune '${rune.name}' has no legal effect for slot types [${parity.acceptedKeys.join(", ")}] (supports [${Object.keys(rune.slots).sort().join(", ")}]).`,
      ],
    };
  }
  let maxReq = 0;
  for (const eff of matchedSlots) {
    if (eff.reqLevel > maxReq) {
      maxReq = eff.reqLevel;
    }
  }
  if (maxReq > charLevel) {
    return {
      mods: [],
      reasons: [
        `Rune '${rune.name}' requires level ${maxReq} > character level ${charLevel} (would lock equipment).`,
      ],
    };
  }
  const mods: string[] = [];
  for (const eff of matchedSlots) {
    mods.push(...eff.stats);
    if (isShaman) {
      mods.push(...eff.bonded);
    }
  }
  return { mods, reasons: [] };
}

export function eligibleRunesForItem(
  parity: SocketParityResult,
  catalog: RuneInstillCatalog,
  charLevel = 100,
  isShaman = false,
  includeSocketBound = false,
): ReadonlyArray<readonly [RuneEntry, readonly string[]]> {
  const out: Array<readonly [RuneEntry, readonly string[]]> = [];
  for (const rune of catalog.runes) {
    if (rune.isSocketBound && !includeSocketBound) {
      continue;
    }
    const res = resolveRuneEffectsForItem(rune, parity, charLevel, isShaman);
    if (res.reasons.length === 0 && res.mods.length > 0) {
      out.push([rune, res.mods]);
    }
  }
  return out;
}

export function applyRunesToItemRaw(
  rawText: string,
  runeNames: readonly string[],
  catalog: RuneInstillCatalog,
  opts: {
    readonly itemType?: string | undefined;
    readonly subType?: string | undefined;
    readonly baseName?: string | undefined;
    readonly charLevel?: number | undefined;
    readonly isShaman?: boolean | undefined;
    readonly allowOverwriteBound?: boolean | undefined;
  } = {},
): Result<string> {
  const parity = resolveItemAugmentTypes({
    itemType: opts.itemType ?? "",
    subType: opts.subType,
    rawText,
    baseName: opts.baseName,
    socketBoundNames: catalog.socketBoundNames,
  });
  if (parity.isMirrored) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot modify socketed runes on a Mirrored item.",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
        },
      ),
    );
  }
  if (opts.allowOverwriteBound !== true && parity.lockedSocketIndices.length > 0) {
    const boundList: string[] = [];
    const requiredCounts = new Map<string, number>();
    for (const idx of parity.lockedSocketIndices) {
      const bn = parity.existingRunes[idx];
      if (bn !== undefined) {
        boundList.push(bn);
        const key = bn.trim().toLowerCase();
        requiredCounts.set(key, (requiredCounts.get(key) ?? 0) + 1);
      }
    }
    const suppliedCounts = new Map<string, number>();
    for (const rn of runeNames) {
      const resolved = lookupRune(catalog, rn)?.name ?? rn;
      const key = resolved.trim().toLowerCase();
      suppliedCounts.set(key, (suppliedCounts.get(key) ?? 0) + 1);
    }
    let violatesBound = false;
    for (const [key, need] of requiredCounts) {
      if ((suppliedCounts.get(key) ?? 0) < need) {
        violatesBound = true;
        break;
      }
    }
    if (violatesBound) {
      return err(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Cannot overwrite isSocketBound augment(s): ${boundList.join(", ")}`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
    }
  }
  if (parity.runeSocketCount > 0 && runeNames.length > parity.runeSocketCount) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Requested ${runeNames.length} rune(s) but item only has ${parity.runeSocketCount} rune socket(s).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      ),
    );
  }

  const newRuneModLines: string[] = [];
  const canonicalNames: string[] = [];
  const charLevel = opts.charLevel ?? 100;
  const isShaman = opts.isShaman ?? false;

  for (const rname of runeNames) {
    const entry = lookupRune(catalog, rname);
    if (entry === null) {
      return err(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Unknown PoE2 rune/soul core/idol: ${rname}`,
          {
            exitCode: EXIT_CODES.INVALID_ARGS,
          },
        ),
      );
    }
    const eff = resolveRuneEffectsForItem(entry, parity, charLevel, isShaman);
    if (eff.reasons.length > 0) {
      return err(
        new AppError("POE2-INVALID-ARGS", "InvalidArgs", eff.reasons.join("; "), {
          exitCode: EXIT_CODES.INVALID_ARGS,
        }),
      );
    }
    canonicalNames.push(entry.name);
    for (const mline of eff.mods) {
      newRuneModLines.push(`{enchant}{rune}${mline}`);
    }
  }

  const outHeader: string[] = [];
  for (const ln of rawText.split(/\r?\n/)) {
    if (parseColonHeaderValue(ln, "Rune") === null) {
      outHeader.push(ln);
    }
  }

  let implicitCountIdx: number | null = null;
  let origImplicitCount = 0;
  for (let i = 0; i < outHeader.length; i += 1) {
    const ln = outHeader[i];
    if (ln === undefined) {
      continue;
    }
    const im = IMPLICITS_RE.exec(ln.trim());
    if (im !== null && im[1] !== undefined) {
      implicitCountIdx = i;
      origImplicitCount = Number.parseInt(im[1], 10);
      break;
    }
  }

  let insertHdrAt: number | null = null;
  for (let i = 0; i < outHeader.length; i += 1) {
    const ln = outHeader[i];
    if (ln !== undefined && parseColonHeaderValue(ln, "Sockets") !== null) {
      insertHdrAt = i + 1;
      break;
    }
  }
  const hdrPos = insertHdrAt ?? implicitCountIdx ?? outHeader.length;
  const runeHdrLines = canonicalNames.map((rn) => `Rune: ${rn}`);
  outHeader.splice(hdrPos, 0, ...runeHdrLines);
  if (implicitCountIdx !== null && hdrPos <= implicitCountIdx) {
    implicitCountIdx += runeHdrLines.length;
  }

  if (implicitCountIdx === null) {
    let tailIdx = outHeader.length;
    for (let i = 0; i < outHeader.length; i += 1) {
      if (classifyImmutableItemFlagLine(outHeader[i] ?? "") !== null) {
        tailIdx = i;
        break;
      }
    }
    outHeader.splice(tailIdx, 0, `Implicits: ${newRuneModLines.length}`, ...newRuneModLines);
    return ok(outHeader.join("\n"));
  }

  const impStart = implicitCountIdx + 1;
  const impEnd = Math.min(outHeader.length, impStart + origImplicitCount);
  const keepModLine = (ln: string): boolean => {
    const st = ln.trim();
    const low = st.toLowerCase();
    if (low.includes("{rune}") || parseColonHeaderValue(st, "Sockets") !== null) {
      return false;
    }
    if (!isShaman && /(?:^|\})bonded:\s*/i.test(st)) {
      return false;
    }
    return !IMPLICITS_RE.test(st);
  };
  const keptImplicits = outHeader.slice(impStart, impEnd).filter(keepModLine);
  const tailAfter = outHeader.slice(impEnd).filter(keepModLine);
  const combined = [...newRuneModLines, ...keptImplicits];
  outHeader[implicitCountIdx] = `Implicits: ${combined.length}`;
  outHeader.splice(impStart, outHeader.length - impStart, ...combined, ...tailAfter);
  return ok(outHeader.join("\n"));
}

export function extractExistingAnoint(rawText: string): string | null {
  for (const ln of rawText.split(/\r?\n/)) {
    const notable = parseAllocatesLine(ln);
    if (notable !== null) {
      return notable;
    }
  }
  return null;
}

export function applyAnointToAmuletRaw(rawText: string, notableName: string): Result<string> {
  const lines = rawText.split(/\r?\n/);
  const immutableFlag = detectImmutableItemFlag(rawText);
  if (immutableFlag !== null) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Cannot instill amulet: item is ${immutableFlag}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      ),
    );
  }
  const allocLine = `{enchant}Allocates ${notableName.trim()}`;
  const impIdx = lines.findIndex((ln) => IMPLICITS_RE.test(ln.trim()));
  if (impIdx < 0) {
    const cleaned = lines.filter((ln) => parseAllocatesLine(ln) === null);
    cleaned.push("Implicits: 1", allocLine);
    return ok(cleaned.join("\n"));
  }
  const m = IMPLICITS_RE.exec((lines[impIdx] ?? "").trim());
  const origCount = m !== null && m[1] !== undefined ? Number.parseInt(m[1], 10) : 0;
  const impStart = impIdx + 1;
  const impEnd = Math.min(lines.length, impStart + origCount);
  const kept = lines.slice(impStart, impEnd).filter((ln) => parseAllocatesLine(ln) === null);
  const tail = lines.slice(impEnd).filter((ln) => parseAllocatesLine(ln) === null);
  const newImps = [allocLine, ...kept];
  lines[impIdx] = `Implicits: ${newImps.length}`;
  lines.splice(impStart, lines.length - impStart, ...newImps, ...tail);
  return ok(lines.join("\n"));
}
