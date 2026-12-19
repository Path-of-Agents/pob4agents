// SPDX-License-Identifier: GPL-3.0-only
import { CrossGameError, ownValue } from "@pob4agents/core";
import { checkInputItemRaw, checkPoe1BaseHallucination } from "@pob4agents/game-data";
import { encodeTrade2SearchUrl, makeSecurableStatus, type Realm } from "../shared/guards.js";
import {
  classifyExplicitTabletMods,
  type ExplicitTabletLine,
  mergeHybridTabletLines,
  type TabletAffixSideResolver,
} from "./mod_classifier.js";
import { canonicalUniqueName } from "./plan.js";
import {
  type CnL1DegradedNotice,
  ONE_USE_TABLET_UNIQUES,
  PSEUDO_USES_REMAINING_ID,
  type RealmMeta,
  type ReverseRollAudit,
  type SecurableTabletQueryBody,
  type SecurableTabletQueryPayload,
  TABLET_BASE_LOCALIZATION_HINTS,
  TABLET_R10_DISCLOSURE,
  TABLET_UNIQUE_BASE_MAP,
  type TabletInspectResult,
  type TabletVerdict,
} from "./types.js";

const CTRL_ALT_MOD_HEADER_RE = /^\{\s*(Prefix|Suffix)\s+Modifier\b/i;

const CN_REALM_TOKENS: readonly string[] = [
  "石板",
  "物品类别",
  "物品种类",
  "物品等级",
  "剩余次数",
  "地图",
  "词缀",
  "精华",
  "宝箱",
];

const TW_REALM_TOKENS: readonly string[] = [
  "物品種類",
  "物品類別",
  "物品等級",
  "剩餘",
  "地圖",
  "詞綴",
  "精髓",
  "箱子",
  "碑牌",
];

const RARITY_MAP: Readonly<Record<string, string>> = {
  normal: "Normal",
  magic: "Magic",
  rare: "Rare",
  unique: "Unique",
  普通: "Normal",
  魔法: "Magic",
  稀有: "Rare",
  傳奇: "Unique",
  传奇: "Unique",
};

export function detectTabletRealm(text: string): Realm {
  const compact = text.replace(/\s+/g, "");
  for (const tok of CN_REALM_TOKENS) {
    if (compact.includes(tok)) {
      return "cn";
    }
  }
  for (const tok of TW_REALM_TOKENS) {
    if (compact.includes(tok)) {
      return "tw";
    }
  }
  if (text.includes("稀 有 度")) {
    return "cn";
  }
  if (text.includes("稀有度")) {
    return "tw";
  }
  return "intl";
}

function matchCanonicalBase(headerLines: readonly string[]): readonly [string, string] {
  const joined = headerLines.join("\n");
  const legacy =
    /\b(Irradiated|Breach|Ritual|Delirium|Expedition|Abyss|Overseer|Temple)\s+Precursor\s+Tablet\b/i.exec(
      joined,
    );
  if (legacy !== null && legacy[1] !== undefined) {
    const kind = legacy[1].charAt(0).toUpperCase() + legacy[1].slice(1).toLowerCase();
    return [legacy[0], `${kind} Tablet`];
  }

  const lowered = joined.toLowerCase();
  for (const [canonical, hints] of Object.entries(TABLET_BASE_LOCALIZATION_HINTS)) {
    for (const hint of hints) {
      if (lowered.includes(hint.toLowerCase())) {
        return [hint, canonical];
      }
    }
  }

  const rawBase = headerLines[headerLines.length - 1] ?? "Unknown Tablet";
  return [rawBase, rawBase];
}

const USES_REMAINING_EN_SUFFIX_RE = /uses?\s+remaining/gi;
const USES_REMAINING_ZH_PATTERNS: readonly RegExp[] = [
  /剩餘\s*(\d+)\s*次使用/,
  /剩余次数[：:]\s*(\d+)/,
  /使用剩余\s*(\d+)\s*次/,
];
const REDUCED_PACK_SIZE_SUFFIX_RE = /%\s*reduced\s+pack\s+size/gi;
const REDUCED_DELIRIOUSNESS_SUFFIX_RE = /%\s*reduced\s+deliriousness/gi;
const INCREASED_TRIBUTE_SUFFIX_RE = /%\s*increased\s+tribute/gi;
const LINE_BREAK_RE = /[\r\n\u2028\u2029]/;

function matchIntBeforeWhitespaceAndSuffix(text: string, suffixRe: RegExp): number | null {
  for (const m of text.matchAll(suffixRe)) {
    let end = m.index;
    const beforeWs = end;
    while (end > 0 && /\s/.test(text.charAt(end - 1))) {
      end -= 1;
    }
    if (end === beforeWs) {
      continue;
    }
    let start = end;
    while (start > 0) {
      const code = text.charCodeAt(start - 1);
      if (code >= 48 && code <= 57) {
        start -= 1;
      } else {
        break;
      }
    }
    if (start < end) {
      return Number.parseInt(text.slice(start, end), 10);
    }
  }
  return null;
}

function matchIntBeforePercentSuffix(
  text: string,
  suffixRe: RegExp,
  allowSignedParen: boolean,
): number | null {
  for (const m of text.matchAll(suffixRe)) {
    let end = m.index;
    if (allowSignedParen && end > 0 && text.charCodeAt(end - 1) === 41) {
      end -= 1;
    }
    let start = end;
    while (start > 0) {
      const code = text.charCodeAt(start - 1);
      if (code >= 48 && code <= 57) {
        start -= 1;
      } else {
        break;
      }
    }
    if (start === end) {
      continue;
    }
    if (allowSignedParen && start > 0 && text.charCodeAt(start - 1) === 45) {
      start -= 1;
    }
    return Number.parseInt(text.slice(start, end), 10);
  }
  return null;
}

function isItemClassHeaderLine(ln: string): boolean {
  const asciiColon = ln.indexOf(":");
  const fullColon = ln.indexOf("：");
  const sep =
    asciiColon >= 0 && fullColon >= 0
      ? Math.min(asciiColon, fullColon)
      : Math.max(asciiColon, fullColon);
  if (sep <= 0) {
    return false;
  }
  const keyComp = ln.slice(0, sep).replace(/\s+/g, "").toLowerCase();
  return (
    keyComp === "itemclass" ||
    keyComp === "物品类别" ||
    keyComp === "物品類別" ||
    keyComp === "物品种类" ||
    keyComp === "物品種類"
  );
}

function parseRarityHeaderLine(ln: string): string | null {
  const asciiColon = ln.indexOf(":");
  const fullColon = ln.indexOf("：");
  const sep =
    asciiColon >= 0 && fullColon >= 0
      ? Math.min(asciiColon, fullColon)
      : Math.max(asciiColon, fullColon);
  if (sep <= 0) {
    return null;
  }
  const rawKey = ln.slice(0, sep).trim();
  const isRarityKey =
    rawKey.toLowerCase() === "rarity" ||
    rawKey === "稀有度" ||
    rawKey.replace(/\s+/g, "") === "稀有度";
  if (!isRarityKey) {
    return null;
  }
  const val = ln.slice(sep + 1).trim();
  if (val.length === 0 || LINE_BREAK_RE.test(val)) {
    return null;
  }
  return val;
}

function parseUsesRemaining(text: string): number {
  const enVal = matchIntBeforeWhitespaceAndSuffix(text, USES_REMAINING_EN_SUFFIX_RE);
  if (enVal !== null) {
    return enVal;
  }
  for (const pat of USES_REMAINING_ZH_PATTERNS) {
    const m = pat.exec(text);
    if (m !== null && m[1] !== undefined) {
      return Number.parseInt(m[1], 10);
    }
  }
  return 10;
}

export function auditReverseRoll(
  uniqueName: string | null,
  modLines: readonly string[],
): ReverseRollAudit | null {
  if (uniqueName === null) {
    return null;
  }
  const joined = modLines.join("\n");

  if (uniqueName === "Wraeclast Besieged") {
    const val = matchIntBeforePercentSuffix(joined, REDUCED_PACK_SIZE_SUFFIX_RE, true);
    if (val !== null) {
      const assessment =
        val <= -5 ? "TOP_ROLL_GOOD" : val < 0 ? "GOOD" : val === 0 ? "NEUTRAL" : "WORSE_ROLL";
      return {
        applies: true,
        uniqueName,
        stat: "reduced Pack Size",
        value: val,
        direction: "lower_is_better",
        assessment,
        note: "Negative reduced Pack Size increases effective monster Pack Size.",
      };
    }
  }

  if (uniqueName === "Clear Skies") {
    const val = matchIntBeforePercentSuffix(joined, REDUCED_DELIRIOUSNESS_SUFFIX_RE, true);
    if (val !== null) {
      const assessment =
        val >= 5 ? "SAFER_TOP_ROLL" : val > 0 ? "SAFER" : val === 0 ? "NEUTRAL" : "RISKIER_ROLL";
      return {
        applies: true,
        uniqueName,
        stat: "reduced Deliriousness",
        value: val,
        direction: "higher_is_safer",
        assessment,
        note: "Positive reduced Deliriousness lowers incoming Delirium difficulty.",
      };
    }
  }

  if (uniqueName === "Freedom of Faith") {
    const val = matchIntBeforePercentSuffix(joined, INCREASED_TRIBUTE_SUFFIX_RE, false);
    if (val !== null) {
      const assessment =
        val <= 11
          ? "TOP_ROLL_BETTER"
          : val <= 12
            ? "BETTER"
            : val >= 14
              ? "WORSE_ROLL"
              : "MID_ROLL";
      return {
        applies: true,
        uniqueName,
        stat: "increased Tribute cost",
        value: val,
        direction: "lower_is_better",
        assessment,
        note: "Lower Tribute cost increase preserves Ritual purchasing power.",
      };
    }
  }

  return null;
}

function isImplicitSectionLine(ln: string): boolean {
  const low = ln.toLowerCase();
  return (
    low.includes("(implicit)") ||
    low.includes("(基底)") ||
    low.includes("(固定词缀)") ||
    low.includes("(固定詞綴)")
  );
}

function extractExplicitLines(sections: readonly string[]): readonly ExplicitTabletLine[] {
  const explicitLines: ExplicitTabletLine[] = [];
  for (let i = 1; i < sections.length; i += 1) {
    const sec = sections[i];
    if (sec === undefined) {
      continue;
    }
    const lines = sec
      .split(/\r?\n/)
      .map((ln) => ln.trim())
      .filter((ln) => ln.length > 0);
    if (lines.length === 0) {
      continue;
    }
    if (lines.every((ln) => /^(?:Item Level|物品等級|物品等级)\s*[:：]/i.test(ln))) {
      continue;
    }
    if (lines.every((ln) => /^(?:Corrupted|已汙染|已污染|已腐化)$/i.test(ln))) {
      continue;
    }
    if (lines.some((ln) => isImplicitSectionLine(ln))) {
      continue;
    }
    if (lines.every((ln) => /uses?\s+remaining|剩餘\d+次使用|剩余次数|使用剩余/i.test(ln))) {
      continue;
    }
    let pendingSide: "prefix" | "suffix" | null = null;
    for (const ln of lines) {
      const hdr = CTRL_ALT_MOD_HEADER_RE.exec(ln);
      if (hdr !== null) {
        pendingSide = (hdr[1] ?? "").toLowerCase() === "prefix" ? "prefix" : "suffix";
        continue;
      }
      if (ln.startsWith("{") && ln.endsWith("}")) {
        pendingSide = null;
        continue;
      }
      explicitLines.push({ text: ln, sideHint: pendingSide });
    }
  }
  return mergeHybridTabletLines(explicitLines);
}

export function buildCnL1DegradedNotice(
  tradeUrl: string,
  httpStatus: number | null,
  errorCode?: number | null,
): CnL1DegradedNotice {
  if (httpStatus === 401 || httpStatus === 403 || errorCode === 8) {
    return {
      tier: "L0",
      authFallback: true,
      httpStatus: httpStatus ?? 401,
      degradedReason: "cn_session_expired",
      tradeUrl,
      note: "CN Trade2 session rejected (401/403/code=8); degraded cleanly to securable L0 short-link.",
    };
  }
  if (httpStatus === null) {
    return {
      tier: "L0",
      authFallback: false,
      httpStatus: null,
      degradedReason: "offline",
      tradeUrl,
      note: "L0 zero-quota securable short-link generated.",
    };
  }
  return {
    tier: "L0",
    authFallback: false,
    httpStatus,
    degradedReason: "http_error",
    tradeUrl,
    note: `CN Trade2 HTTP ${httpStatus}; degraded cleanly to securable L0 short-link.`,
  };
}

export interface InspectTabletOptions {
  readonly text: string;
  readonly targetMeta: RealmMeta;
  readonly realm?: Realm | undefined;
  readonly resolveAffixSide?: TabletAffixSideResolver | undefined;
}

const POE1_TABLET_ITEM_CLASS_RE =
  /^(?:Item Class|物品类别|物品類別|物品种类|物品種類)\s*[:：]\s*(?:Maps|Utility Flasks|Abyss Jewels|Divination Cards|Scarabs|异界地图|異界地圖|地圖|功能药剂|功能藥劑|深渊珠宝|深淵珠寶|命运卡|命運卡)\s*$/i;
const POE1_MAP_TIER_RE = /^(?:Map Tier|地图阶级|地圖階級)\s*[:：]\s*\d+/im;
const POE1_SCARAB_NAME_RE = /\bScarab\b|圣甲虫|聖甲蟲/i;

function assertPoe2TabletInput(
  rawText: string,
  headerLines: readonly string[],
  rarity: string,
  nameLines: readonly string[],
): void {
  checkInputItemRaw(rawText, { expectedGame: "poe2" });
  for (const ln of headerLines) {
    if (POE1_TABLET_ITEM_CLASS_RE.test(ln)) {
      throw new CrossGameError({
        game: "poe2",
        detectedGame: "poe1",
        trigger: ln,
        error: `Input item header '${ln}' belongs to Path of Exile 1; 'tablet inspect' only accepts PoE2 Precursor Tablets.`,
        remediation: "Copy a PoE2 Precursor Tablet with Ctrl+C.",
        ruleId: "POE1_ITEM_CLASS_IN_TABLET_INSPECT",
      });
    }
  }
  const mapTierHit = POE1_MAP_TIER_RE.exec(rawText);
  if (mapTierHit !== null) {
    throw new CrossGameError({
      game: "poe2",
      detectedGame: "poe1",
      trigger: mapTierHit[0],
      error: "Input contains PoE1 'Map Tier' header; PoE2 uses Waystones and Precursor Tablets.",
      remediation: "Copy a PoE2 Precursor Tablet with Ctrl+C.",
      ruleId: "POE1_MAP_TIER_IN_TABLET_INSPECT",
    });
  }
  const candidates = rarity === "Rare" && nameLines.length >= 2 ? nameLines.slice(1) : nameLines;
  for (const ln of candidates) {
    checkPoe1BaseHallucination(ln);
    if (POE1_SCARAB_NAME_RE.test(ln)) {
      throw new CrossGameError({
        game: "poe2",
        detectedGame: "poe1",
        trigger: ln,
        error: `Input '${ln}' is a PoE1 Scarab; PoE2 Map Device uses Precursor Tablets.`,
        remediation: "Copy a PoE2 Precursor Tablet with Ctrl+C.",
        ruleId: "POE1_SCARAB_IN_TABLET_INSPECT",
      });
    }
  }
}

export function inspectTablet(opts: InspectTabletOptions): TabletInspectResult {
  const effectiveRealm = opts.realm ?? detectTabletRealm(opts.text);

  const rawSections = opts.text
    .trim()
    .split(/-{4,}/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const firstSection = rawSections[0] ?? "";
  const headerLines = firstSection
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0);

  let rarity = "Normal";
  const nameLines: string[] = [];
  for (const ln of headerLines) {
    const rawRar = parseRarityHeaderLine(ln);
    if (rawRar !== null) {
      rarity = ownValue(RARITY_MAP, rawRar.toLowerCase()) ?? rawRar;
      continue;
    }
    if (isItemClassHeaderLine(ln)) {
      continue;
    }
    nameLines.push(ln);
  }

  assertPoe2TabletInput(opts.text, headerLines, rarity, nameLines);

  let [baseType, canonicalBase] = matchCanonicalBase(nameLines);
  let uniqueName: string | null = null;
  if (rarity === "Unique" && nameLines[0] !== undefined) {
    uniqueName = canonicalUniqueName(nameLines[0]);
    const mappedBase =
      uniqueName !== null ? ownValue(TABLET_UNIQUE_BASE_MAP, uniqueName) : undefined;
    if (mappedBase !== undefined) {
      canonicalBase = mappedBase;
    }
  }

  const usesRemaining = parseUsesRemaining(opts.text);
  const maxUses: 1 | 10 = uniqueName !== null && ONE_USE_TABLET_UNIQUES.has(uniqueName) ? 1 : 10;
  const corrupted = /^(?:Corrupted|已汙染|已污染|已腐化)$/im.test(opts.text);
  const explicitEntries = extractExplicitLines(rawSections);
  const explicitLines = explicitEntries.map((entry) => entry.text);

  const {
    mods,
    prefixCount,
    suffixCount,
    openSlots,
    unclassifiedModCount,
    overflowModCount,
    warnings,
    hvTags,
  } = classifyExplicitTabletMods({
    explicitEntries,
    rarity,
    canonicalBase,
    resolveAffixSide: opts.resolveAffixSide,
  });
  const { openPrefix, openSuffix } = openSlots;

  const synergyTags: string[] = [];
  if (hvTags.has("effectiveness") && hvTags.has("random_mods")) {
    synergyTags.push("effectiveness_plus_random_mods");
  }
  if (hvTags.size >= 2) {
    synergyTags.push("double_core_synergy");
  }
  if (
    uniqueName === "Unforeseen Consequences" ||
    explicitLines.some((ln) => ln.toLowerCase().includes("overrun by the abyssal"))
  ) {
    synergyTags.push("high_risk_abyss_amplifier");
  }
  if (uniqueName === "Cruel Hegemony" || uniqueName === "Season of the Hunt") {
    synergyTags.push("high_risk_boss_amplifier");
  }

  const reverseRollAudit = auditReverseRoll(uniqueName, explicitLines);

  let verdict: TabletVerdict;
  if (
    rarity === "Unique" ||
    synergyTags.includes("effectiveness_plus_random_mods") ||
    synergyTags.includes("double_core_synergy")
  ) {
    verdict = "KEEP_OR_SELL";
  } else if (
    (rarity === "Magic" || rarity === "Rare") &&
    (openPrefix > 0 || openSuffix > 0) &&
    hvTags.size >= 1 &&
    !corrupted
  ) {
    verdict = "UPGRADE_CANDIDATE";
  } else if (corrupted) {
    verdict = "RUN_TO_DRAIN";
  } else if (rarity === "Normal") {
    verdict = usesRemaining >= 8 ? "UPGRADE_CANDIDATE" : "LOW_VALUE";
  } else if (usesRemaining <= 5) {
    verdict = "LOW_VALUE";
  } else {
    verdict = "RUN_TO_DRAIN";
  }

  const localBase = opts.targetMeta.canonicalToLocal.get(canonicalBase) ?? baseType;
  let queryName: string | undefined;
  if (uniqueName !== null) {
    const locU = opts.targetMeta.uniqueToLocal.get(uniqueName);
    queryName = locU !== undefined ? locU[0] : uniqueName;
  }

  const queryObj: SecurableTabletQueryBody = {
    status: makeSecurableStatus(),
    type: localBase,
    ...(queryName !== undefined ? { name: queryName } : {}),
    stats: [
      {
        type: "and",
        filters: [{ id: PSEUDO_USES_REMAINING_ID, value: { min: usesRemaining } }],
      },
    ],
    filters: { type_filters: { filters: { category: { option: "map.tablet" } } } },
  };
  const payload: SecurableTabletQueryPayload = {
    query: queryObj,
    sort: { price: "asc" },
  };
  const tradeUrl = encodeTrade2SearchUrl(effectiveRealm, opts.targetMeta.league, {
    query: payload.query,
    sort: payload.sort,
  });

  return {
    ok: true,
    game: "poe2",
    realm: effectiveRealm,
    baseType,
    canonicalBase,
    rarity,
    uniqueName,
    usesRemaining,
    maxUses,
    corrupted,
    cannotUseStandardVaalOrb: true,
    prefixCount,
    suffixCount,
    openSlots,
    unclassifiedModCount,
    overflowModCount,
    warnings,
    mods,
    synergyTags,
    reverseRollAudit,
    verdict,
    weightDisclosure: TABLET_R10_DISCLOSURE,
    queryPayload: payload,
    tradeUrl,
  };
}
