// SPDX-License-Identifier: GPL-3.0-only
import { POB_COLOR_CODE_RE } from "@pob4agents/core";

const LEADING_BRACE_TAGS_RE = /^(?:\{[^}]*\}\s*)+/;
const VARIANT_TAG_RE = /\{variant:([0-9,\s]+)\}/i;
const SELECTED_VARIANT_RE = /^Selected\s+(?:Alt\s+)?Variant:\s*(\d+)\s*$/i;
const RES_IS_LINE_RE = /\b(Fire|Cold|Lightning|Chaos)\s+Resistance\s+is\s+([+-]?\d+)%/i;
const BONDED_LINE_RE = /(?:^|\})Bonded:\s*/i;
const IMPLICITS_HDR_RE = /^Implicits:\s*(\d+)\s*$/;

const ITEM_HEADER_PREFIXES: readonly string[] = [
  "Rarity:",
  "Unique ID:",
  "Item Level:",
  "Quality:",
  "Sockets:",
  "Rune:",
  "LevelReq:",
  "Implicits:",
  "Variant:",
  "Selected Variant:",
  "Has Alt Variant:",
  "Selected Alt Variant:",
  "League:",
  "Radius:",
  "Limited to:",
];

export interface EquippedItemRawTuple {
  readonly slotName: string;
  readonly itemName: string;
  readonly rawText: string;
}

export type ResistanceElement = "Fire" | "Cold" | "Lightning" | "Chaos";

const RESISTANCE_ELEMENTS: Readonly<Record<string, ResistanceElement>> = {
  fire: "Fire",
  cold: "Cold",
  lightning: "Lightning",
  chaos: "Chaos",
};

export interface ResOverrideMatch {
  readonly slot: string;
  readonly itemName: string;
  readonly element: ResistanceElement;
  readonly value: number;
  readonly rawValue: string;
  readonly line: string;
  readonly cleanLine: string;
  readonly poB2Effect: "ignored" | "override";
}

export interface ResOverrideScanResult {
  readonly matches: readonly ResOverrideMatch[];
  readonly affectedElements: readonly string[];
  readonly affectedSlots: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * Pure scanner for asymmetric PoB2 `X Resistance is ±N%` item lines.
 */
export function scanResOverrideLinesInItems(
  equippedItems: readonly EquippedItemRawTuple[],
): ResOverrideScanResult {
  const matches: ResOverrideMatch[] = [];
  const seenElems: ResistanceElement[] = [];
  const seenSlots: string[] = [];

  for (const { slotName, itemName, rawText } of equippedItems) {
    if (rawText.length === 0 || !rawText.toLowerCase().includes("resistance is")) {
      continue;
    }
    const lines = rawText.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
    const selectedVariants = new Set<number>();
    for (const ln of lines) {
      const mv = SELECTED_VARIANT_RE.exec(ln.trim());
      if (mv?.[1] !== undefined) {
        selectedVariants.add(Number.parseInt(mv[1], 10));
      }
    }

    for (const ln of lines) {
      const stripped = ln.replace(POB_COLOR_CODE_RE, "").trim();
      if (
        stripped.length === 0 ||
        stripped.startsWith("<") ||
        ITEM_HEADER_PREFIXES.some((p) => stripped.startsWith(p))
      ) {
        continue;
      }
      const vt = VARIANT_TAG_RE.exec(stripped);
      if (vt?.[1] !== undefined && selectedVariants.size > 0) {
        const vNums = vt[1]
          .split(",")
          .map((x) => x.trim())
          .filter((x) => /^\d+$/.test(x))
          .map((x) => Number.parseInt(x, 10));
        if (vNums.length > 0 && !vNums.some((n) => selectedVariants.has(n))) {
          continue;
        }
      }
      const cleanLine = stripped.replace(LEADING_BRACE_TAGS_RE, "").trim();
      const mRes = RES_IS_LINE_RE.exec(cleanLine);
      if (mRes?.[1] === undefined || mRes[2] === undefined) {
        continue;
      }
      const elem = RESISTANCE_ELEMENTS[mRes[1].toLowerCase()];
      if (elem === undefined) {
        continue;
      }
      const rawNum = mRes[2];
      const val = Number.parseInt(rawNum, 10);
      const poB2Effect: "ignored" | "override" = rawNum.startsWith("+") ? "ignored" : "override";
      matches.push({
        slot: slotName,
        itemName,
        element: elem,
        value: val,
        rawValue: `${rawNum}%`,
        line: stripped,
        cleanLine,
        poB2Effect,
      });
      if (!seenElems.includes(elem)) {
        seenElems.push(elem);
      }
      if (slotName.length > 0 && !seenSlots.includes(slotName)) {
        seenSlots.push(slotName);
      }
    }
  }

  if (matches.length === 0) {
    return { matches: [], affectedElements: [], affectedSlots: [], warnings: [] };
  }

  const details = matches
    .map(
      (m) =>
        `${m.slot}: \`${m.line}\` (${m.poB2Effect === "override" ? `overrides total to ${m.rawValue}` : "ignored by PoB2 (+0%)"})`,
    )
    .join("; ");
  const elemsStr = seenElems.join("/");
  const slotsStr = seenSlots.join(", ");
  const warn =
    `[res-override-line] Equipped item(s) in ${slotsStr} contain asymmetric PoB2 resistance line(s) ` +
    `affecting ${elemsStr} (${details}). PoB2 treats \`X Resistance is -N%\` as a total-resistance override ` +
    `and ignores positive \`X Resistance is +N%\` lines; verify ${elemsStr} Resistance against the in-game character sheet.`;

  return {
    matches,
    affectedElements: seenElems,
    affectedSlots: seenSlots,
    warnings: [warn],
  };
}

/**
 * Pure helper to strip explicit `Bonded:` lines from raw item text while keeping `Implicits: N` accurate.
 */
export function stripBondedLinesFromItemRaw(raw: string): {
  readonly cleaned: string;
  readonly removed: readonly string[];
} {
  const lines = raw.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const removed: string[] = [];
  const outLines: string[] = [];
  let implIdx: number | null = null;
  let implCount: number | null = null;
  let implRemoved = 0;
  let seenAfterImpl = 0;

  for (const ln of lines) {
    const stripped = ln.trim();
    const mImp = IMPLICITS_HDR_RE.exec(stripped);
    if (mImp?.[1] !== undefined) {
      implIdx = outLines.length;
      implCount = Number.parseInt(mImp[1], 10);
      outLines.push(ln);
      continue;
    }
    if (BONDED_LINE_RE.test(stripped)) {
      removed.push(stripped);
      if (implCount !== null && seenAfterImpl < implCount) {
        implRemoved += 1;
        seenAfterImpl += 1;
      }
      continue;
    }
    if (implCount !== null && seenAfterImpl < implCount && stripped.length > 0) {
      seenAfterImpl += 1;
    }
    outLines.push(ln);
  }

  if (implIdx !== null && implCount !== null && implRemoved > 0) {
    outLines[implIdx] = `Implicits: ${Math.max(0, implCount - implRemoved)}`;
  }
  return { cleaned: outLines.join("\n"), removed };
}
