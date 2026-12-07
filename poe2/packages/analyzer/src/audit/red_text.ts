// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import {
  type BridgeTransport,
  hasCjk,
  readBooleanOr,
  readOptionalBoolean,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import type {
  RedTextModEntry,
  RedTextParseFailure,
  RedTextSourceKind,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readInteger,
  readRecordArray,
  readStringArray,
} from "../worker_adapter.js";
import {
  buildConfirmPrompts,
  EXTRA_UNSIMULATED_SKILL_RULES,
  INACTIVE_NON_SHAMAN_BONDED_SUMMARY,
  isBondedPrefixedLine,
  isCoreMechanicLine,
  isFoxIdolEnablerLine,
  isNonCoreAscendancyQolLine,
  isQolNoiseLine,
  isZeroValueRedLine,
  makeRedTextEntry as makeEntry,
  normalizeBondedLine,
  normalizeRedTextLine,
  RED_TEXT_CORE_CAP,
  RED_TEXT_GUARDRAIL_NOTICE,
} from "./red_text_rules.js";
import {
  buildItemSemanticComboIndex,
  isCharmBuildFocused,
  shouldKeepCharmRedTextLine,
} from "./red_text_semantics.js";

export interface RedTextTriageOptions {
  readonly allRed?: boolean | undefined;
  readonly skillGroups?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly mainSocketGroup?: number | undefined;
  readonly ascendClassName?: string | undefined;
  readonly hasCharmCorePassive?: boolean | undefined;
}

interface CandidateEntry {
  readonly entry: RedTextModEntry;
  readonly corePriority: number;
}

interface CjkItemBucket {
  readonly sourceKind: RedTextSourceKind;
  readonly slot: string;
  readonly sourceName: string;
  readonly sourceNameZh?: string | undefined;
  readonly weaponSet: 1 | 2 | null;
  readonly inWeaponSetActive: boolean;
  readonly lines: string[];
  count: number;
}

interface SeenEntryRecord {
  readonly active: boolean;
  readonly entry: RedTextModEntry;
}

interface TriageBuckets {
  totalRawCount: number;
  qol: number;
  comment: number;
  zero: number;
  duplicate: number;
  comboConsumed: number;
  readonly seenEntries: Map<string, SeenEntryRecord>;
  readonly coreCandidates: CandidateEntry[];
  readonly impactful: RedTextModEntry[];
  readonly lowRelevance: RedTextModEntry[];
}

function pushIntoTierBucket(
  buckets: TriageBuckets,
  entry: RedTextModEntry,
  corePriority: number,
): void {
  if (entry.tier === "core_suspect") {
    buckets.coreCandidates.push({ entry, corePriority });
  } else if (entry.tier === "impactful") {
    buckets.impactful.push(entry);
  } else {
    buckets.lowRelevance.push(entry);
  }
}

function recordEntry(
  buckets: TriageBuckets,
  entry: RedTextModEntry,
  corePriority: number,
  dedupKeyOverride?: string,
): void {
  const key =
    dedupKeyOverride ??
    `${entry.sourceKind}\0${entry.sourceName.toLowerCase()}\0${normalizeRedTextLine(entry.line)}`;
  const isActive = entry.tier !== "low_relevance";
  const prev = buckets.seenEntries.get(key);
  if (prev !== undefined) {
    buckets.duplicate += 1;
    // Active weapon-set entry must never be shadowed by an earlier inactive twin (e.g. WS2 active).
    if (!prev.active && isActive) {
      const idx = buckets.lowRelevance.indexOf(prev.entry);
      if (idx >= 0) {
        buckets.lowRelevance.splice(idx, 1);
      }
      buckets.seenEntries.set(key, { active: true, entry });
      pushIntoTierBucket(buckets, entry, corePriority);
    }
    return;
  }
  buckets.seenEntries.set(key, { active: isActive, entry });
  pushIntoTierBucket(buckets, entry, corePriority);
}

function resolveItemSourceKind(item: Readonly<Record<string, unknown>>): RedTextSourceKind {
  if (readBooleanOr(item, "isJewel", false)) {
    return "jewel";
  }
  if (readBooleanOr(item, "isFlaskOrCharm", false)) {
    return "flask_or_charm";
  }
  const rarity = readStringOr(item, "rarity").toUpperCase();
  return rarity === "UNIQUE" ? "unique_item" : "rare_or_magic_item";
}

function readWeaponSet(rec: Readonly<Record<string, unknown>>, key: string): 1 | 2 | null {
  const v = readOptionalNumber(rec, key);
  return v === 1 || v === 2 ? v : null;
}

interface FoxIdolDedupIndex {
  readonly foxSlots: ReadonlySet<string>;
  readonly bondedLinesBySlot: ReadonlyMap<string, ReadonlySet<string>>;
}

function ingestFoxIdol(
  probe: Readonly<Record<string, unknown>>,
  buckets: TriageBuckets,
): FoxIdolDedupIndex {
  const foxSlots = new Set<string>();
  const bondedLinesBySlot = new Map<string, Set<string>>();
  for (const fox of readRecordArray(probe, "foxIdolUnsimulated")) {
    buckets.totalRawCount += 1;
    const slot = readStringOr(fox, "slot") || "Body Armour";
    const slotLow = slot.toLowerCase();
    foxSlots.add(slotLow);
    let slotBonded = bondedLinesBySlot.get(slotLow);
    if (slotBonded === undefined) {
      slotBonded = new Set<string>();
      bondedLinesBySlot.set(slotLow, slotBonded);
    }
    const itemName = readStringOr(fox, "itemName") || slot;
    const itemNameZh = readStringOr(fox, "itemNameZh").trim() || undefined;
    const rarity = readStringOr(fox, "rarity").toUpperCase();
    const sourceKind: RedTextSourceKind =
      rarity === "UNIQUE" ? "unique_item" : "rare_or_magic_item";
    const bondedLines = readStringArray(fox, "bondedLines").map((s) => s.trim());
    for (const bl of bondedLines) {
      const norm = normalizeBondedLine(bl);
      if (norm.length > 0) {
        slotBonded.add(norm);
      }
    }
    const line =
      bondedLines.length > 0
        ? `Fox Idol: ${bondedLines.join("; ")}`
        : "Fox Idol: Idols socketed in this item gain the benefits of their Bonded modifiers";
    const entry = makeEntry({
      kind: "unsimulated_mechanic",
      tier: "core_suspect",
      sourceKind,
      slot,
      sourceName: itemName,
      ...(itemNameZh !== undefined ? { sourceNameZh: itemNameZh } : {}),
      weaponSet: null,
      inWeaponSetActive: true,
      line,
      parseFailure: "unsimulated",
    });
    recordEntry(buckets, entry, 2, `fox_idol\0${slotLow}`);
  }
  return { foxSlots, bondedLinesBySlot };
}

function ingestItems(
  probe: Readonly<Record<string, unknown>>,
  foxIndex: FoxIdolDedupIndex,
  options: RedTextTriageOptions,
  buckets: TriageBuckets,
): void {
  const canUseBonded = readOptionalBoolean(probe, "canUseBonded");
  const hasFoxIdol = foxIndex.foxSlots.size > 0;
  const isShaman =
    (readStringOr(probe, "ascendClassName") || options.ascendClassName || "")
      .trim()
      .toLowerCase() === "shaman";
  const charmBuildFocused = isCharmBuildFocused(probe, {
    ascendClassName: options.ascendClassName,
    hasCharmCorePassive: options.hasCharmCorePassive,
  });
  const cjkBuckets = new Map<string, CjkItemBucket>();
  const rawItems = readRecordArray(probe, "items");
  const comboIndex = buildItemSemanticComboIndex(rawItems);
  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i];
    if (item === undefined) {
      continue;
    }
    const rawLine = readStringOr(item, "line").trim();
    if (rawLine.length === 0) {
      continue;
    }
    buckets.totalRawCount += 1;
    if (comboIndex.skipIndices.has(i)) {
      buckets.comboConsumed += 1;
      continue;
    }
    const comboMatch = comboIndex.primaryByIndex.get(i);
    const line = comboMatch !== undefined ? comboMatch.combinedLine : rawLine;
    const slot = readStringOr(item, "slot");
    const slotLow = slot.toLowerCase();
    const isFoxSlot = foxIndex.foxSlots.has(slotLow);
    if (
      isFoxSlot &&
      (isFoxIdolEnablerLine(line) ||
        (foxIndex.bondedLinesBySlot.get(slotLow)?.has(normalizeBondedLine(line)) ?? false))
    ) {
      buckets.duplicate += 1;
      continue;
    }
    const isBondedLine = isBondedPrefixedLine(line);
    if (canUseBonded === false && !isShaman && !hasFoxIdol && isBondedLine) {
      buckets.qol += 1;
      continue;
    }
    if (!shouldKeepCharmRedTextLine(item, line, charmBuildFocused)) {
      buckets.qol += 1;
      continue;
    }
    const sourceKind = resolveItemSourceKind(item);
    const sourceName = readStringOr(item, "itemName") || slot || "Unknown Item";
    const sourceNameZh = readStringOr(item, "itemNameZh").trim() || undefined;
    const weaponSet = readWeaponSet(item, "weaponSet");
    const inWeaponSetActive = readOptionalBoolean(item, "inWeaponSetActive") ?? true;
    if (hasCjk(line)) {
      const itemId = readInteger(item, "itemId", 0);
      const bKey = `${slot}\0${itemId}\0${sourceName}\0${String(inWeaponSetActive)}`;
      const existing = cjkBuckets.get(bKey);
      if (existing) {
        existing.count += 1;
        existing.lines.push(line);
      } else {
        cjkBuckets.set(bKey, {
          sourceKind,
          slot,
          sourceName,
          ...(sourceNameZh !== undefined ? { sourceNameZh } : {}),
          weaponSet,
          inWeaponSetActive,
          lines: [line],
          count: 1,
        });
      }
      continue;
    }
    if (isZeroValueRedLine(line)) {
      buckets.zero += 1;
      continue;
    }
    if (isQolNoiseLine(line)) {
      buckets.qol += 1;
      continue;
    }
    const rawFailure = readStringOr(item, "parseFailure");
    const parseFailure: RedTextParseFailure =
      rawFailure === "radius_inner_dropped" ? "radius_inner_dropped" : "extra";
    const extraFragment = readStringOr(item, "extraFragment").trim();
    const isUnique = readStringOr(item, "rarity").toUpperCase() === "UNIQUE";
    const isInactiveNonShamanBonded = canUseBonded === false && isBondedLine;
    const isCore =
      inWeaponSetActive &&
      !isInactiveNonShamanBonded &&
      (sourceKind === "unique_item" || (sourceKind === "jewel" && isUnique)) &&
      isCoreMechanicLine(line);
    const tier: RedTextModEntry["tier"] = !inWeaponSetActive
      ? "low_relevance"
      : isCore
        ? "core_suspect"
        : "impactful";
    const entry = makeEntry({
      kind: "unparsed_red_text",
      tier,
      sourceKind,
      ...(slot ? { slot } : {}),
      sourceName,
      ...(sourceNameZh !== undefined ? { sourceNameZh } : {}),
      weaponSet,
      inWeaponSetActive,
      line,
      parseFailure,
      ...(extraFragment && comboMatch === undefined ? { extraFragment } : {}),
      ...(comboMatch !== undefined
        ? {
            directionHintOverride: comboMatch.directionHint,
            impactSummaryOverride: comboMatch.impactSummary,
          }
        : isInactiveNonShamanBonded
          ? {
              directionHintOverride: "uncertain",
              impactSummaryOverride: INACTIVE_NON_SHAMAN_BONDED_SUMMARY,
            }
          : {}),
    });
    recordEntry(buckets, entry, 3);
  }
  for (const b of cjkBuckets.values()) {
    const sortedLines = [...b.lines].sort((a, c) => (a < c ? -1 : a > c ? 1 : 0));
    const entry = makeEntry({
      kind: "untranslated_item",
      tier: b.inWeaponSetActive ? "core_suspect" : "low_relevance",
      sourceKind: b.sourceKind,
      ...(b.slot ? { slot: b.slot } : {}),
      sourceName: b.sourceName,
      ...(b.sourceNameZh !== undefined ? { sourceNameZh: b.sourceNameZh } : {}),
      weaponSet: b.weaponSet,
      inWeaponSetActive: b.inWeaponSetActive,
      line: sortedLines[0] ?? "",
      untranslatedLineCount: b.count,
      untranslatedLines: sortedLines,
      parseFailure: "extra",
    });
    const untranslatedPriority = b.sourceKind === "unique_item" ? 4 : 5;
    const dedupLines = sortedLines.map(normalizeRedTextLine).join("\n");
    const cjkDedupKey = `untranslated\0${b.slot.toLowerCase()}\0${b.sourceName.toLowerCase()}\0${dedupLines}`;
    recordEntry(buckets, entry, untranslatedPriority, cjkDedupKey);
  }
}

function ingestPassives(probe: Readonly<Record<string, unknown>>, buckets: TriageBuckets): void {
  const defaultActiveWs = readInteger(probe, "activeWeaponSet", 1);
  for (const node of readRecordArray(probe, "passives")) {
    const line = readStringOr(node, "line").trim();
    if (line.length === 0) {
      continue;
    }
    buckets.totalRawCount += 1;
    if (isZeroValueRedLine(line)) {
      buckets.zero += 1;
      continue;
    }
    if (isQolNoiseLine(line)) {
      buckets.qol += 1;
      continue;
    }
    const ascendancyName = readStringOr(node, "ascendancyName").trim();
    const ascendancyNameZh = readStringOr(node, "ascendancyNameZh").trim();
    const nodeType = readStringOr(node, "nodeType");
    const dn = readStringOr(node, "dn") || `Node #${readInteger(node, "nodeId", 0)}`;
    const dnZh = readStringOr(node, "dnZh").trim();
    const allocMode = readInteger(node, "allocMode", 0);
    const activeWs = readInteger(node, "activeWeaponSet", defaultActiveWs);
    const weaponSet: 1 | 2 | null = allocMode === 1 || allocMode === 2 ? allocMode : null;
    const inWeaponSetActive = weaponSet === null || weaponSet === activeWs;
    const sourceKind: RedTextSourceKind =
      ascendancyName.length > 0
        ? "ascendancy"
        : nodeType === "Keystone"
          ? "keystone"
          : nodeType === "Notable"
            ? "passive_notable"
            : "passive_small";
    const isCore =
      inWeaponSetActive &&
      ((sourceKind === "ascendancy" &&
        nodeType === "Notable" &&
        !isNonCoreAscendancyQolLine(line)) ||
        sourceKind === "keystone");
    const corePriority = 1;
    const tier: RedTextModEntry["tier"] = !inWeaponSetActive
      ? "low_relevance"
      : isCore
        ? "core_suspect"
        : "impactful";
    const extraFragment = readStringOr(node, "extraFragment").trim();
    const passiveNameZh =
      dnZh.length > 0 || ascendancyNameZh.length > 0
        ? ascendancyName
          ? `${ascendancyNameZh || ascendancyName}: ${dnZh || dn}`
          : dnZh
        : undefined;
    const entry = makeEntry({
      kind: "unparsed_red_text",
      tier,
      sourceKind,
      sourceName: ascendancyName ? `${ascendancyName}: ${dn}` : dn,
      ...(passiveNameZh !== undefined ? { sourceNameZh: passiveNameZh } : {}),
      weaponSet,
      inWeaponSetActive,
      line,
      parseFailure: "extra",
      ...(extraFragment ? { extraFragment } : {}),
    });
    recordEntry(buckets, entry, corePriority);
  }
}

function ingestCustomModsAndSkills(
  probe: Readonly<Record<string, unknown>>,
  buckets: TriageBuckets,
): void {
  for (const cm of readRecordArray(probe, "customMods")) {
    const line = readStringOr(cm, "line").trim();
    if (line.length === 0) {
      continue;
    }
    buckets.totalRawCount += 1;
    if (readBooleanOr(cm, "isComment", false) || line.startsWith("#") || line.startsWith("//")) {
      buckets.comment += 1;
      continue;
    }
    const extraFragment = readStringOr(cm, "extraFragment").trim();
    const entry = makeEntry({
      kind: "invalid_custom_mod",
      tier: "impactful",
      sourceKind: "custom_mods",
      sourceName: "Configuration Custom Modifiers",
      line,
      parseFailure: "invalid_custom_mod",
      ...(extraFragment ? { extraFragment } : {}),
    });
    recordEntry(buckets, entry, 4);
  }

  for (const sk of readRecordArray(probe, "unsimulatedSkills")) {
    const skillName = readStringOr(sk, "skillName") || readStringOr(sk, "label");
    if (skillName.length === 0) {
      continue;
    }
    const skillNameZh = readStringOr(sk, "skillNameZh").trim() || undefined;
    buckets.totalRawCount += 1;
    const isMain = readBooleanOr(sk, "isMainGroup", false);
    const reason = readStringOr(sk, "reason") || `${skillName} mechanic is not simulated by PoB2.`;
    const issue = readStringOr(sk, "issue");
    const line = issue ? `${reason} (PoB2 ${issue})` : reason;
    const entry = makeEntry({
      kind: "unsimulated_mechanic",
      tier: isMain ? "core_suspect" : "impactful",
      sourceKind: "skill_loop",
      sourceName: skillName,
      ...(skillNameZh !== undefined ? { sourceNameZh: skillNameZh } : {}),
      line,
      parseFailure: "unsimulated",
    });
    recordEntry(buckets, entry, 2);
  }
}

function ingestExtraUnsimulatedSkillRules(
  options: RedTextTriageOptions,
  buckets: TriageBuckets,
): void {
  const groups = options.skillGroups;
  if (groups === undefined || groups.length === 0) {
    return;
  }
  const seenMatches = new Set<string>();
  for (const grp of groups) {
    if (grp.enabled === false) {
      continue;
    }
    const g1 = readRecordArray(grp, "gems");
    const gems = g1.length > 0 ? g1 : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const name = (readStringOr(gem, "nameSpec") || readStringOr(gem, "name")).trim();
      const nameZh = readStringOr(gem, "nameZh").trim() || undefined;
      const low = name.toLowerCase();
      if (low.length === 0) {
        continue;
      }
      for (const rule of EXTRA_UNSIMULATED_SKILL_RULES) {
        if (low.includes(rule.match) && !seenMatches.has(rule.match)) {
          seenMatches.add(rule.match);
          buckets.totalRawCount += 1;
          const entry = makeEntry({
            kind: "unsimulated_mechanic",
            tier: "impactful",
            sourceKind: "skill_loop",
            sourceName: name,
            ...(nameZh !== undefined ? { sourceNameZh: nameZh } : {}),
            line: rule.reason,
            parseFailure: "unsimulated",
          });
          recordEntry(buckets, entry, 3, `extra_unsim\0${rule.match}`);
        }
      }
    }
  }
}

function compareEntries(a: RedTextModEntry, b: RedTextModEntry): number {
  const demotedDiff = (b.demotedFromCore ? 1 : 0) - (a.demotedFromCore ? 1 : 0);
  if (demotedDiff !== 0) {
    return demotedDiff;
  }
  return (
    a.sourceKind.localeCompare(b.sourceKind) ||
    a.sourceName.localeCompare(b.sourceName) ||
    a.line.localeCompare(b.line)
  );
}

export function triageRedTextProbe(
  probe: Readonly<Record<string, unknown>>,
  options: RedTextTriageOptions = {},
): UnsupportedModsAudit {
  const buckets: TriageBuckets = {
    totalRawCount: 0,
    qol: 0,
    comment: 0,
    zero: 0,
    duplicate: 0,
    comboConsumed: 0,
    seenEntries: new Map<string, SeenEntryRecord>(),
    coreCandidates: [],
    impactful: [],
    lowRelevance: [],
  };

  const foxIndex = ingestFoxIdol(probe, buckets);
  ingestItems(probe, foxIndex, options, buckets);
  ingestPassives(probe, buckets);
  ingestCustomModsAndSkills(probe, buckets);
  ingestExtraUnsimulatedSkillRules(options, buckets);

  buckets.coreCandidates.sort(
    (a, b) => a.corePriority - b.corePriority || compareEntries(a.entry, b.entry),
  );

  const coreSuspects: RedTextModEntry[] = [];
  for (let i = 0; i < buckets.coreCandidates.length; i += 1) {
    const cand = buckets.coreCandidates[i];
    if (!cand) {
      continue;
    }
    if (i < RED_TEXT_CORE_CAP) {
      coreSuspects.push(cand.entry);
    } else {
      buckets.impactful.push({
        ...cand.entry,
        tier: "impactful",
        demotedFromCore: true,
      });
    }
  }

  buckets.impactful.sort(compareEntries);
  buckets.lowRelevance.sort(compareEntries);

  const gateKey =
    coreSuspects.length > 0
      ? createHash("sha256")
          .update(
            coreSuspects
              .map(
                (e) =>
                  `${e.sourceKind}|${e.slot ?? ""}|${e.weaponSet ?? ""}|${e.sourceName}|${normalizeRedTextLine(e.line)}`,
              )
              .sort()
              .join("\n"),
          )
          .digest("hex")
          .slice(0, 12)
      : null;

  const gate = {
    required: coreSuspects.length > 0,
    coreCount: coreSuspects.length,
    gateKey,
  } as const;

  return {
    totalRawCount: buckets.totalRawCount,
    filteredLowNoiseCount:
      buckets.qol + buckets.comment + buckets.zero + buckets.duplicate + buckets.comboConsumed,
    filteredByRule: {
      qol: buckets.qol,
      comment: buckets.comment,
      zero: buckets.zero,
      duplicate: buckets.duplicate,
      comboConsumed: buckets.comboConsumed,
    },
    lowRelevanceCount: buckets.lowRelevance.length,
    coreSuspects,
    impactful: buckets.impactful,
    ...(options.allRed === true ? { lowRelevance: buckets.lowRelevance } : {}),
    gate,
    confirmPrompts: buildConfirmPrompts(coreSuspects),
    guardrailNotice: RED_TEXT_GUARDRAIL_NOTICE,
  };
}

export interface RedTextProbeRunResult {
  readonly audit: UnsupportedModsAudit;
  readonly probeOk: boolean;
  readonly hasFoxIdol: boolean;
}

export async function probeAndTriageRedText(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: RedTextTriageOptions = {},
): Promise<RedTextProbeRunResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  try {
    const probe = await worker.call("red_text_probe", {}, 45_000);
    return {
      audit: triageRedTextProbe(probe, options),
      probeOk: true,
      hasFoxIdol: readRecordArray(probe, "foxIdolUnsimulated").length > 0,
    };
  } catch {
    return { audit: triageRedTextProbe({}, options), probeOk: false, hasFoxIdol: false };
  }
}
