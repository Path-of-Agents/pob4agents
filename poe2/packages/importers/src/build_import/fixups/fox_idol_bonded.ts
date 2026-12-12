// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, ownValue } from "@pob4agents/core";

const BONDED_LINE_RE = /(?:^|\})Bonded:\s*/i;
const RUNE_HDR_RE = /^Rune:\s*(.+)$/i;
const IMPLICITS_HDR_RE = /^Implicits:\s*(\d+)\s*$/i;
const LEADING_BRACE_TAGS_RE = /^(?:\{[^}]*\}\s*)+/;

export const FOX_IDOL_ENABLER_PATTERNS: readonly RegExp[] = [
  /idols\s+socketed\s+in\s+this\s+item\s+gain\s+the\s+benefits\s+of\s+their\s+bonded\s+modifiers/i,
  /镶嵌在该物品上的(?:其他)?(?:雕像|魔偶)获得其(?:自身的)?(?:绑定|纽带|命定)词缀/,
  /鑲嵌在此物品中的(?:其他)?(?:魔偶|雕像)獲得其(?:自身的)?(?:命定|綁定|紐帶)詞綴/,
];

const FOX_IDOL_1_0_OTHER_ENABLER_PATTERNS: readonly RegExp[] = [
  /\bother\s+idols\s+socketed\s+in\s+this\s+item\s+gain\s+the\s+benefits\s+of\s+their\s+bonded\s+modifiers/i,
  /镶嵌在该物品上的其他(?:雕像|魔偶)获得其(?:自身的)?(?:绑定|纽带|命定)词缀/,
  /鑲嵌在此物品中的其他(?:魔偶|雕像)獲得其(?:自身的)?(?:命定|綁定|紐帶)詞綴/,
];

const FOX_IDOL_NAME_KEYS: ReadonlySet<string> = new Set(["fox idol", "狐狸魔偶", "狐狸雕像"]);

/**
 * All 35 PoE2 0.5.5 Idols (`type = "Idol"` in `ModRunes.lua`, EN + CN/TW folded).
 * Note: `Legacy of Foxshade` is `type = "Rune"`, NOT an Idol.
 */
const KNOWN_IDOL_NAME_KEYS: ReadonlySet<string> = new Set(
  [
    "Idol of Sirrius",
    "Idol of Thruldana",
    "Idol of Grold",
    "Idol of Eeshta",
    "Idol of Egrin",
    "Idol of Maxarius",
    "Idol of Ralakesh",
    "Snake Idol",
    "Primate Idol",
    "Owl Idol",
    "Cat Idol",
    "Wolf Idol",
    "Stag Idol",
    "Boar Idol",
    "Bear Idol",
    "Ox Idol",
    "Rabbit Idol",
    "Fox Idol",
    "Idol of Greust",
    "Idol of Yeena",
    "Idol of Eramir",
    "Idol of Oak",
    "Idol of Alira",
    "Idol of Kraityn",
    "Idol of Silk",
    "Idol of the Sycophant",
    "Idol of the Martyr",
    "Idol of the Pharisee",
    "Panther Idol",
    "Hawk Idol",
    "Stoat Idol",
    "Carved Cunning",
    "Carved Majesty",
    "Carved Mischief",
    "Carved Tenacity",
    "雕纹狡诘",
    "雕纹威严",
    "雕纹恶戏",
    "雕纹坚韧",
  ].map((n) => foldHan(n).toLowerCase()),
);

/**
 * Exact `Body Armour` Bonded modifier texts for all 10 PoE2 Body Armour Idols (`ModRunes.lua`).
 */
export const BODY_ARMOUR_IDOL_BONDED_LINES: Readonly<Record<string, readonly string[]>> = {
  "fox idol": ["bonded: +5% to quality of all skills"],
  "idol of maxarius": ["bonded: storm skills have +1 to limit"],
  "rabbit idol": ["bonded: 10% increased quantity of gold dropped by slain enemies"],
  "idol of eramir": ["bonded: 15% chance for charms you use to not consume charges"],
  "panther idol": ["bonded: +8% to chaos resistance"],
  "hawk idol": ["bonded: +12% to cold resistance"],
  "stoat idol": ["bonded: +12% to lightning resistance"],
  "carved cunning": ["bonded: 8% increased deflection rating"],
  "carved majesty": ["bonded: 5% increased spirit"],
  "carved mischief": ["bonded: 25% increased stun threshold"],
};

const ALL_BODY_ARMOUR_IDOL_BONDED_SET: ReadonlySet<string> = new Set(
  Object.values(BODY_ARMOUR_IDOL_BONDED_LINES).flat(),
);

const FOX_IDOL_SELF_BONDED_LINES: ReadonlySet<string> = new Set(
  BODY_ARMOUR_IDOL_BONDED_LINES["fox idol"] ?? [],
);

const OTHER_BODY_ARMOUR_IDOL_BONDED_SET: ReadonlySet<string> = new Set(
  Object.entries(BODY_ARMOUR_IDOL_BONDED_LINES)
    .filter(([name]) => !FOX_IDOL_NAME_KEYS.has(name))
    .flatMap(([, lines]) => lines),
);

export function normalizeBondedModText(line: string): string {
  return line.trim().replace(LEADING_BRACE_TAGS_RE, "").replace(/\s+/g, " ").toLowerCase();
}

export function isBodyArmourSlotName(slotName: string): boolean {
  return slotName.trim().toLowerCase() === "body armour";
}

export function isFoxIdolName(runeName: string): boolean {
  const key = foldHan(runeName.trim()).toLowerCase();
  return FOX_IDOL_NAME_KEYS.has(key);
}

export function isIdolSocketableName(runeName: string): boolean {
  const key = foldHan(runeName.trim()).toLowerCase();
  if (key.length === 0) {
    return false;
  }
  if (KNOWN_IDOL_NAME_KEYS.has(key)) {
    return true;
  }
  return /\bidol\b/.test(key) || key.includes("魔偶") || key.includes("雕像");
}

export function hasFoxIdolEnablerInRaw(rawText: string): boolean {
  for (const re of FOX_IDOL_ENABLER_PATTERNS) {
    if (re.test(rawText)) {
      return true;
    }
  }
  return false;
}

export interface PartitionedBodyArmourBonded {
  readonly hasFoxIdolOnBodyArmour: boolean;
  readonly hasRuneHeader: boolean;
  readonly idolRunes: readonly string[];
  readonly nonIdolRunes: readonly string[];
  readonly localIdolBondedLines: readonly string[];
  readonly inactiveBondedLines: readonly string[];
  readonly cleanedWithoutInactive: string;
}

export interface PartitionItemBondedOptions {
  /**
   * PoE2 1.0 version gate: "Fox Idol no longer grants the benefits of its own Bonded Modifier
   * when socketed into Body Armour." (PoE2 1.0：狐狸魔偶镶嵌在胸甲时不再提供其自身的绑定词缀效果，
   * 仅激活同胸甲内其他已镶嵌魔偶的绑定词缀。)
   * Defaults to `false` so live PoE2 0.5.5 behavior stays 100% compatible.
   */
  readonly excludeFoxIdolSelfBonded?: boolean;
}

/**
 * Partition `Bonded:` lines on an equipped item into:
 * - `localIdolBondedLines`: Idol `Bonded:` lines activated in-game by `Fox Idol` on `Body Armour`
 *   (preserved on load; never stripped; flagged `[PoB2未模拟]`). Under the explicit 1.0 gate
 *   (`excludeFoxIdolSelfBonded: true`), Fox Idol's own `Bonded:` line is excluded.
 * - `inactiveBondedLines`: Truly inactive `Bonded:` lines (non-Idol Runes/Soul Cores on Body
 *   Armour, any `Bonded:` lines on non-Body-Armour slots, and under the 1.0 gate Fox Idol's own
 *   `Bonded:` line on Body Armour for non-Shaman builds).
 */
export function partitionItemBondedLines(
  slotName: string,
  rawText: string,
  options?: PartitionItemBondedOptions,
): PartitionedBodyArmourBonded {
  const excludeFoxSelf =
    options?.excludeFoxIdolSelfBonded !== undefined
      ? options.excludeFoxIdolSelfBonded
      : FOX_IDOL_1_0_OTHER_ENABLER_PATTERNS.some((re) => re.test(rawText));
  const lines = rawText.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const runeHeaders: string[] = [];
  for (const ln of lines) {
    const rm = RUNE_HDR_RE.exec(ln.trim());
    if (rm?.[1] !== undefined) {
      const rname = rm[1].trim();
      if (rname.length > 0) {
        runeHeaders.push(rname);
      }
    }
  }

  const hasRuneHeader = runeHeaders.length > 0;
  const idolRunes = runeHeaders.filter((r) => isIdolSocketableName(r));
  const activeIdolRunes = excludeFoxSelf ? idolRunes.filter((r) => !isFoxIdolName(r)) : idolRunes;
  const nonIdolRunes = runeHeaders.filter((r) => !isIdolSocketableName(r));
  const hasFoxIdolOnBodyArmour =
    isBodyArmourSlotName(slotName) &&
    (runeHeaders.some((r) => isFoxIdolName(r)) || hasFoxIdolEnablerInRaw(rawText));

  const socketedIdolBondedSet = new Set<string>();
  if (hasFoxIdolOnBodyArmour) {
    for (const r of activeIdolRunes) {
      const key = foldHan(r.trim()).toLowerCase();
      for (const bl of ownValue(BODY_ARMOUR_IDOL_BONDED_LINES, key) ?? []) {
        socketedIdolBondedSet.add(bl);
      }
    }
  }
  const fallbackIdolBondedSet = excludeFoxSelf
    ? OTHER_BODY_ARMOUR_IDOL_BONDED_SET
    : ALL_BODY_ARMOUR_IDOL_BONDED_SET;

  const localIdolBondedLines: string[] = [];
  const inactiveBondedLines: string[] = [];
  const outLines: string[] = [];
  let implIdx: number | null = null;
  let implCount: number | null = null;
  let implRemoved = 0;
  let seenAfterImpl = 0;

  for (const ln of lines) {
    const stripped = ln.trim();
    const impMatch = IMPLICITS_HDR_RE.exec(stripped);
    if (impMatch?.[1] !== undefined) {
      implIdx = outLines.length;
      implCount = Number.parseInt(impMatch[1], 10);
      outLines.push(ln);
      continue;
    }

    if (BONDED_LINE_RE.test(stripped)) {
      let isLocalIdolBonded = false;
      if (hasFoxIdolOnBodyArmour) {
        const norm = normalizeBondedModText(stripped);
        const blockedByFoxSelfRule = excludeFoxSelf && FOX_IDOL_SELF_BONDED_LINES.has(norm);
        if (!blockedByFoxSelfRule) {
          if (hasRuneHeader) {
            if (!excludeFoxSelf || activeIdolRunes.length > 0) {
              if (nonIdolRunes.length === 0) {
                isLocalIdolBonded = true;
              } else if (socketedIdolBondedSet.has(norm) || fallbackIdolBondedSet.has(norm)) {
                isLocalIdolBonded = true;
              }
            }
          } else {
            // Raw paste without `Rune:` headers where Fox Idol enabler line is present:
            // preserve eligible Idol Bonded lines (excluding Fox Idol self only under 1.0 gate).
            isLocalIdolBonded = true;
          }
        }
      }

      if (isLocalIdolBonded) {
        localIdolBondedLines.push(stripped);
        if (implCount !== null && seenAfterImpl < implCount) {
          seenAfterImpl += 1;
        }
        outLines.push(ln);
      } else {
        inactiveBondedLines.push(stripped);
        if (implCount !== null && seenAfterImpl < implCount) {
          implRemoved += 1;
          seenAfterImpl += 1;
        }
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

  return {
    hasFoxIdolOnBodyArmour,
    hasRuneHeader,
    idolRunes,
    nonIdolRunes,
    localIdolBondedLines,
    inactiveBondedLines,
    cleanedWithoutInactive: outLines.join("\n"),
  };
}

export function formatFoxIdolUnsimulatedWarning(
  ascendClassName: string,
  localIdolBondedCount: number,
  idolRunes: readonly string[],
  options?: PartitionItemBondedOptions,
): string {
  if (options?.excludeFoxIdolSelfBonded === true && localIdolBondedCount <= 0) {
    return "";
  }
  const ascLabel = ascendClassName.trim() || "None";
  const idolSummary = idolRunes.length > 0 ? ` (${idolRunes.join(", ")})` : "";
  const scopeText =
    options?.excludeFoxIdolSelfBonded === true
      ? "other Idols socketed in Body Armour (excluding Fox Idol's own Bonded modifier in PoE2 1.0+)"
      : "all Idols socketed in Body Armour";
  return (
    `[fox-idol-bonded-unsimulated] [PoB2未模拟] Non-Shaman build (${ascLabel}) sockets Fox Idol in Body Armour` +
    `${idolSummary}: in-game this activates Bonded modifiers of ${scopeText} ` +
    `(${localIdolBondedCount} line(s); preserved on load, not stripped), but upstream PoB2 does not yet ` +
    "simulate local Idol Bonded activation."
  );
}
