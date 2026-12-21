// SPDX-License-Identifier: GPL-3.0-only

import { echoArg, foldHan, hasCjk } from "@pob4agents/core";
import {
  NON_VERISIUM_EN_ACTIVE_PREFIX_WORDS,
  NON_VERISIUM_ZH_ACTIVE_PREFIXES,
} from "./stale_base.js";
import {
  NOTABLE_RUNEMASTERED_CARRIERS,
  type RunemasteredCarrierMeta,
  UNIQUE_ONLY_RUNEFORGED_BASES,
  type UniqueOnlyRuneforgedBaseRecord,
} from "./unique_only_bases_data.js";

export interface UniqueOnlyBaseInfo {
  readonly canonicalEn: string;
  readonly rawBase: string;
  readonly tier: "runeforged" | "runemastered";
  readonly baseTypeIds: readonly string[];
  readonly uniqueCarriers: readonly string[];
  readonly reasonEn: string;
  readonly reasonZh: string;
}

const EXEMPT_ZH_CN = foldHan("符文师匠贪婪锁甲");
const EXEMPT_ZH_TW = foldHan("符煉貪婪鎧甲");

// `Runemastered Grasping Mail` (`FourBodyStrDexInt3Verisium5..8`) is the lone rare-craftable
// Runemastered base (Breach 60-ring rare armour upgraded with Exceptional Verisium).
const RARE_CRAFTABLE_RUNEMASTERED_EXEMPTIONS: ReadonlySet<string> = new Set<string>([
  "runemastered grasping mail",
  EXEMPT_ZH_CN,
  EXEMPT_ZH_TW,
]);

const RUNEFORGED_BY_EN_LOW = new Map<string, UniqueOnlyRuneforgedBaseRecord>();
const RUNEFORGED_BY_ZH_FOLDED = new Map<string, UniqueOnlyRuneforgedBaseRecord>();
for (const rec of UNIQUE_ONLY_RUNEFORGED_BASES) {
  RUNEFORGED_BY_EN_LOW.set(rec.canonicalEn.toLowerCase(), rec);
  for (const zh of rec.zhNames) {
    RUNEFORGED_BY_ZH_FOLDED.set(foldHan(zh).trim(), rec);
  }
}

const RUNEMASTERED_META_BY_EN_LOW = new Map<string, RunemasteredCarrierMeta>();
const RUNEMASTERED_META_BY_ZH_FOLDED = new Map<string, RunemasteredCarrierMeta>();
for (const meta of NOTABLE_RUNEMASTERED_CARRIERS) {
  RUNEMASTERED_META_BY_EN_LOW.set(meta.canonicalEn.toLowerCase(), meta);
  for (const zh of meta.zhNames) {
    RUNEMASTERED_META_BY_ZH_FOLDED.set(foldHan(zh).trim(), meta);
  }
}

const RUNEFORGED_ZH_BY_LEN: readonly (readonly [string, UniqueOnlyRuneforgedBaseRecord])[] = [
  ...RUNEFORGED_BY_ZH_FOLDED.entries(),
].sort((a, b) => b[0].length - a[0].length);

const RUNEMASTERED_ZH_BY_LEN: readonly (readonly [string, RunemasteredCarrierMeta])[] = [
  ...RUNEMASTERED_META_BY_ZH_FOLDED.entries(),
].sort((a, b) => b[0].length - a[0].length);

/** O(n) single-pass ASCII whitespace collapse (zero backtracking regex). */
function collapseSpaces(raw: string): string {
  let out = "";
  let prevSpace = false;
  const trimmed = raw.trim();
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed.charAt(i);
    const isSpace = ch === " " || ch === "\t" || ch === "\u3000";
    if (isSpace) {
      if (!prevSpace) {
        out += " ";
        prevSpace = true;
      }
    } else {
      out += ch;
      prevSpace = false;
    }
  }
  return out;
}

function peelNonVerisiumPrefixes(raw: string): string {
  let cur = collapseSpaces(raw);
  for (let depth = 0; depth < 6; depth += 1) {
    const low = cur.toLowerCase();
    let peeled = false;
    for (const pref of NON_VERISIUM_EN_ACTIVE_PREFIX_WORDS) {
      if (cur.length > pref.length && low.startsWith(pref)) {
        const after = cur.slice(pref.length);
        const rest = after.trimStart();
        if (rest.length < after.length && rest.length > 0) {
          cur = rest;
          peeled = true;
          break;
        }
      }
    }
    if (peeled) {
      continue;
    }
    const folded = foldHan(cur);
    for (const pref of NON_VERISIUM_ZH_ACTIVE_PREFIXES) {
      if (folded.length > pref.length && folded.startsWith(pref)) {
        const rest =
          folded.length === cur.length
            ? cur.slice(pref.length).trimStart()
            : folded.slice(pref.length).trimStart();
        if (rest.length > 0) {
          cur = rest;
          peeled = true;
          break;
        }
      }
    }
    if (!peeled) {
      break;
    }
  }
  return cur;
}

function stripEnMagicSuffix(text: string): string | null {
  const idx = text.toLowerCase().lastIndexOf(" of ");
  if (idx <= 0) {
    return null;
  }
  const head = text.slice(0, idx).trim();
  return head.length > 0 ? head : null;
}

function isExemptRunemasteredCandidate(low: string, folded: string): boolean {
  if (
    RARE_CRAFTABLE_RUNEMASTERED_EXEMPTIONS.has(low) ||
    RARE_CRAFTABLE_RUNEMASTERED_EXEMPTIONS.has(folded)
  ) {
    return true;
  }
  const padded = ` ${low} `;
  if (padded.includes(" runemastered grasping mail ")) {
    return true;
  }
  for (const ex of RARE_CRAFTABLE_RUNEMASTERED_EXEMPTIONS) {
    if (ex !== "runemastered grasping mail" && folded.includes(ex)) {
      return true;
    }
  }
  return false;
}

function buildInfo(
  canonicalEn: string,
  rawBase: string,
  tier: "runeforged" | "runemastered",
  baseTypeIds: readonly string[],
  uniqueCarriers: readonly string[],
): UniqueOnlyBaseInfo {
  const carrierEn =
    uniqueCarriers.length > 0
      ? ` Legal Unique carrier(s): ${uniqueCarriers.join(", ")}.`
      : " Legal only on its corresponding Runeforged/Runemastered Unique item(s).";
  const carrierZh =
    uniqueCarriers.length > 0
      ? `；合法暗金载体：${uniqueCarriers.join("、")}`
      : "；仅可作为对应符文重铸/师匠暗金载体存在";
  const tierEn = tier === "runemastered" ? "Runemastered" : "Runeforged";
  const tierZh = tier === "runemastered" ? "符文师匠（Runemastered）" : "符文重铸（Runeforged）";
  return {
    canonicalEn,
    rawBase,
    tier,
    baseTypeIds,
    uniqueCarriers,
    reasonEn: `'${echoArg(canonicalEn)}' is a PoE2 1.0 Verisium ${tierEn} unique-only upgrade base: it cannot drop or be crafted as Normal, Magic, or Rare.${carrierEn}`,
    reasonZh: `「${echoArg(canonicalEn)}」是 PoE2 1.0 维里西姆${tierZh}暗金专属升级底材，游戏内无法作为普通/魔法/稀有黄装掉落或制作${carrierZh}。`,
  };
}

type CandidateOutcome =
  | { readonly kind: "hit"; readonly info: UniqueOnlyBaseInfo }
  | { readonly kind: "exempt" }
  | { readonly kind: "none" };

function matchExactOrPrefix(peeled: string, rawBase: string): CandidateOutcome {
  const low = peeled.toLowerCase();
  const folded = foldHan(peeled).trim();

  if (isExemptRunemasteredCandidate(low, folded)) {
    return { kind: "exempt" };
  }

  // 1. Exact Runemastered ZH override (incl. TW `符鍛吸血長劍` -> `Runemastered Vampiric Longsword`)
  const rmZh = RUNEMASTERED_META_BY_ZH_FOLDED.get(folded);
  if (rmZh !== undefined) {
    return {
      kind: "hit",
      info: buildInfo(
        rmZh.canonicalEn,
        rawBase,
        "runemastered",
        rmZh.baseTypeIds,
        rmZh.uniqueCarriers,
      ),
    };
  }

  // 2. Exact A-class Runeforged base (50 bases: 46 weapons + 4 unique-only/ascendancy armours)
  const rfHit = RUNEFORGED_BY_EN_LOW.get(low) ?? RUNEFORGED_BY_ZH_FOLDED.get(folded);
  if (rfHit !== undefined) {
    return {
      kind: "hit",
      info: buildInfo(
        rfHit.canonicalEn,
        rawBase,
        "runeforged",
        rfHit.baseTypeIds,
        rfHit.uniqueCarriers,
      ),
    };
  }

  // 3. Any Runemastered base (all 226 Runemastered bases except Runemastered Grasping Mail)
  if (low.startsWith("runemastered ")) {
    const rest = peeled.slice("Runemastered ".length).trim();
    if (rest.length === 0) {
      return { kind: "none" };
    }
    const meta = RUNEMASTERED_META_BY_EN_LOW.get(low);
    if (meta !== undefined) {
      return {
        kind: "hit",
        info: buildInfo(
          meta.canonicalEn,
          rawBase,
          "runemastered",
          meta.baseTypeIds,
          meta.uniqueCarriers,
        ),
      };
    }
    const strippedHead = stripEnMagicSuffix(peeled);
    if (strippedHead !== null) {
      const headLow = strippedHead.toLowerCase();
      const headMeta = RUNEMASTERED_META_BY_EN_LOW.get(headLow);
      if (headMeta !== undefined) {
        return {
          kind: "hit",
          info: buildInfo(
            headMeta.canonicalEn,
            rawBase,
            "runemastered",
            headMeta.baseTypeIds,
            headMeta.uniqueCarriers,
          ),
        };
      }
      const headRest = strippedHead.slice("Runemastered ".length).trim();
      if (headRest.length > 0) {
        return {
          kind: "hit",
          info: buildInfo(`Runemastered ${headRest}`, rawBase, "runemastered", [], []),
        };
      }
      return { kind: "none" };
    }
    return {
      kind: "hit",
      info: buildInfo(`Runemastered ${rest}`, rawBase, "runemastered", [], []),
    };
  }
  if (folded.startsWith("符文师匠") && folded.length > "符文师匠".length) {
    return { kind: "hit", info: buildInfo(peeled, rawBase, "runemastered", [], []) };
  }
  if (folded.startsWith("符炼") && folded.length > "符炼".length) {
    return { kind: "hit", info: buildInfo(peeled, rawBase, "runemastered", [], []) };
  }

  return { kind: "none" };
}

function extractEnVerisiumMagicTail(
  peeled: string,
  keyword: "Runemastered" | "Runeforged",
): string | null {
  const low = peeled.toLowerCase();
  const padded = ` ${low} `;
  const token = ` ${keyword.toLowerCase()} `;
  const idx = padded.indexOf(token);
  if (idx < 0) {
    return null;
  }
  const tail = peeled.slice(idx).trim();
  const tailLow = tail.toLowerCase();
  if (keyword === "Runemastered") {
    const exactMeta = RUNEMASTERED_META_BY_EN_LOW.get(tailLow);
    if (exactMeta !== undefined) {
      return exactMeta.canonicalEn;
    }
  } else {
    const exactRf = RUNEFORGED_BY_EN_LOW.get(tailLow);
    if (exactRf !== undefined) {
      return exactRf.canonicalEn;
    }
  }

  const prefixLen = keyword.length + 1;
  const stripped = stripEnMagicSuffix(tail);
  const candidate = stripped ?? tail;
  const candLow = candidate.toLowerCase();
  if (keyword === "Runemastered") {
    if (candLow === "runemastered grasping mail") {
      return "Runemastered Grasping Mail";
    }
    const meta = RUNEMASTERED_META_BY_EN_LOW.get(candLow);
    if (meta !== undefined) {
      return meta.canonicalEn;
    }
  } else {
    const rf = RUNEFORGED_BY_EN_LOW.get(candLow);
    if (rf !== undefined) {
      return rf.canonicalEn;
    }
  }
  if (candidate.length <= prefixLen) {
    return null;
  }
  const rest = candidate.slice(prefixLen).trim();
  return rest.length > 0 ? `${keyword} ${rest}` : null;
}

/**
 * Pure O(n) Verisium base extractor for Magic-affixed item lines (e.g.
 * `Flaming Runemastered Grasping Mail of the Fox` -> `Runemastered Grasping Mail`,
 * `Flaming Runeforged Wooden Club of the Fox` -> `Runeforged Wooden Club`).
 * Returns `null` when the line does not contain a Verisium `Runemastered`/`Runeforged` base.
 */
export function extractVerisiumMagicBase(raw: string): string | null {
  const peeled = peelNonVerisiumPrefixes(raw);
  if (peeled.length === 0) {
    return null;
  }
  if (hasCjk(peeled)) {
    const folded = foldHan(peeled).trim();
    const cnIdx = folded.indexOf(EXEMPT_ZH_CN);
    if (cnIdx >= 0) {
      return folded.length === peeled.length
        ? peeled.slice(cnIdx, cnIdx + EXEMPT_ZH_CN.length)
        : "符文师匠贪婪锁甲";
    }
    const twIdx = folded.indexOf(EXEMPT_ZH_TW);
    if (twIdx >= 0) {
      return folded.length === peeled.length
        ? peeled.slice(twIdx, twIdx + EXEMPT_ZH_TW.length)
        : "符煉貪婪鎧甲";
    }
    for (const [zhKey, meta] of RUNEMASTERED_ZH_BY_LEN) {
      if (folded.includes(zhKey)) {
        return meta.canonicalEn;
      }
    }
    for (const [zhKey, rec] of RUNEFORGED_ZH_BY_LEN) {
      if (folded.includes(zhKey)) {
        return rec.canonicalEn;
      }
    }
    for (const marker of ["符文师匠", "符炼"] as const) {
      const idx = folded.indexOf(marker);
      if (idx >= 0 && idx + marker.length < folded.length) {
        const tail = folded.length === peeled.length ? peeled.slice(idx) : folded.slice(idx);
        const cut = tail.indexOf("之");
        const basePart = (cut > marker.length ? tail.slice(0, cut) : tail).trim();
        if (basePart.length > marker.length) {
          return basePart;
        }
      }
    }
    return null;
  }

  const low = peeled.toLowerCase();
  if (` ${low} `.includes(" runemastered grasping mail ")) {
    return "Runemastered Grasping Mail";
  }
  return (
    extractEnVerisiumMagicTail(peeled, "Runemastered") ??
    extractEnVerisiumMagicTail(peeled, "Runeforged")
  );
}

function classifySingleCandidate(candidate: string, rawBase: string): CandidateOutcome {
  const peeled = peelNonVerisiumPrefixes(candidate);
  if (peeled.length === 0) {
    return { kind: "none" };
  }
  const direct = matchExactOrPrefix(peeled, rawBase);
  if (direct.kind !== "none") {
    return direct;
  }
  // Fallback for EN Magic items carrying a suffix (e.g. `Runeforged Wooden Club of the Fox`)
  const strippedHead = stripEnMagicSuffix(peeled);
  if (strippedHead !== null) {
    const headMatch = matchExactOrPrefix(strippedHead, rawBase);
    if (headMatch.kind !== "none") {
      return headMatch;
    }
  }
  // Fallback for Magic items carrying a prefix (and optional suffix), e.g.
  // `Flaming Runemastered Wooden Club of the Fox` or `Flaming Runeforged Wooden Club of the Fox`
  const embedded = extractVerisiumMagicBase(peeled);
  if (embedded !== null && embedded !== peeled) {
    return matchExactOrPrefix(embedded, rawBase);
  }
  return { kind: "none" };
}

/**
 * Detect whether `rawBase` (or an already-resolved `canonicalBaseHint`) is a PoE2 1.0
 * Verisium unique-only Runeforged/Runemastered upgrade base that cannot exist as Normal/Magic/Rare.
 *
 * Returns `null` for all 467 regular rare-craftable Runeforged armours/shields/foci (e.g.
 * `Runeforged Steelmail Gauntlets`, `Runeforged Fur Plate`) and the rare Grasping Mail chain
 * (`Runeforged/Runemastered/Runefather's Grasping Mail`), including Magic-affixed forms.
 */
export function detectUniqueOnlyVerisiumBase(
  rawBase: string | null | undefined,
  canonicalBaseHint?: string | null | undefined,
): UniqueOnlyBaseInfo | null {
  const raw = rawBase?.trim() ?? "";
  const hint = canonicalBaseHint?.trim() ?? "";
  if (hint.length > 0) {
    const fromHint = classifySingleCandidate(hint, raw.length > 0 ? raw : hint);
    if (fromHint.kind === "hit") {
      return fromHint.info;
    }
    if (fromHint.kind === "exempt") {
      return null;
    }
  }
  if (raw.length > 0) {
    const fromRaw = classifySingleCandidate(raw, raw);
    if (fromRaw.kind === "hit") {
      return fromRaw.info;
    }
  }
  return null;
}

export function isUniqueOnlyVerisiumBase(
  rawBase: string | null | undefined,
  canonicalBaseHint?: string | null | undefined,
): boolean {
  return detectUniqueOnlyVerisiumBase(rawBase, canonicalBaseHint) !== null;
}

export function formatUniqueOnlyBaseMessage(
  info: UniqueOnlyBaseInfo,
  opts?: { readonly rarity?: string | undefined; readonly lang?: "zh" | "en" | undefined },
): string {
  const lang = opts?.lang ?? "zh";
  const rarity = opts?.rarity?.trim();
  if (lang === "en") {
    const rarPrefix = rarity ? `[unique-only-base] ${rarity} item on ` : "[unique-only-base] ";
    return `${rarPrefix}${info.reasonEn}`;
  }
  const rarPrefix = rarity ? `[暗金专属底材告警] 当前为 ${rarity} 品质，` : "[暗金专属底材告警] ";
  return `${rarPrefix}${info.reasonZh}`;
}
