// SPDX-License-Identifier: GPL-3.0-only
import { readBooleanOr, readOptionalBoolean, readStringOr } from "@pob4agents/core";
import { readInteger, readRecordArray, readStringArray } from "../worker_adapter.js";
import { stripLeadingModTags } from "./red_text_rules.js";

const CHARM_SLOT_RE = /^(?:charm\s*[1-6]|护符\s*[1-6]|護符\s*[1-6])$/i;

/**
 * Charm lines that represent Charge generation, resource/special effects, or core
 * unique mechanics (including 1.0 Spirit buffs and ailments) and should NOT be
 * silenced even on non-Charm builds.
 */
const CHARM_KEEP_MECHANIC_RE =
  /(?:\b(?:(?:power|frenzy|endurance)\s+charges?|grants?\s+(?:a|an|\d{1,3})\s+(?:power|frenzy|endurance)\s+charge|gains?\s+(?:a|an|\d{1,3})\s+(?:power|frenzy|endurance)\s+charge|gains?\s+\d{1,3}\s+rage|maximum\s+rage|onslaught|possessed\s+by\s+spirit|spirit\s+of\s+the\s+(?:owl|serpent|primate|bear|boar|ox|wolf|stag|cat)|consecrated\s+ground|recouped\s+as\s+life|energy\s+shield\s+recharge\s+starts|defend\s+with\s+\d{1,3}%\s+of\s+armour|arcane\s+surge|unholy\s+might|rampage|nightguard|critical\s+weakness|necrotic\s+poison|corrupted\s+blood|opening\s+blows?|impale|exposure|withered)\b|暴击球|暴擊球|狂怒球|耐力球|猛攻|奉献地面|奉獻地面|最大盛怒|灵魂附身|靈魂附身|能量护盾充能|能量護盾充能|夜卫|夜衛|腐化之血)/i;

export interface CharmTriageContext {
  readonly ascendClassName?: string | undefined;
  readonly hasCharmCorePassive?: boolean | undefined;
}

export function isCharmSlot(slot: string): boolean {
  return CHARM_SLOT_RE.test(slot.trim());
}

/**
 * Determine whether the build is Charm-focused.
 * Single source of truth for allocated Charm-core passives is `red_text_probe.lua`'s
 * `charmCorePassives` array; when that probe field is absent (e.g. offline/legacy fixtures),
 * falls back to checking `hasForUtopia` and `Ritualist` / `utopia` passives.
 */
export function isCharmBuildFocused(
  probe: Readonly<Record<string, unknown>>,
  context: CharmTriageContext = {},
): boolean {
  const asc = (readStringOr(probe, "ascendClassName") || context.ascendClassName || "")
    .trim()
    .toLowerCase();
  if (asc === "ritualist") {
    return true;
  }
  if (
    context.hasCharmCorePassive === true ||
    readBooleanOr(probe, "hasForUtopia", false) ||
    readStringArray(probe, "charmCorePassives").length > 0
  ) {
    return true;
  }
  const hasProbePassivesField = Object.hasOwn(probe, "charmCorePassives");
  for (const node of readRecordArray(probe, "passives")) {
    const nodeAsc = readStringOr(node, "ascendancyName").trim().toLowerCase();
    if (nodeAsc === "ritualist") {
      return true;
    }
    if (!hasProbePassivesField) {
      const dn = readStringOr(node, "dn").trim().toLowerCase();
      if (dn.includes("utopia")) {
        return true;
      }
      const nodeType = readStringOr(node, "nodeType");
      const line = readStringOr(node, "line");
      if ((nodeType === "Notable" || nodeType === "Keystone") && /\bcharms?\b/i.test(line)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Default-silence ordinary defense/cleansing/Guard red-text lines on `Charm 1..6`
 * (0.5.5 max 3, 1.0 max 6).
 * Passes through:
 * 1) Unique charms (`rarity === "UNIQUE"`, e.g. Rite of Passage / The Fall of the Axe / For Utopia)
 *    or lines explicitly involving Charge generation / core special effects;
 * 2) Charm-focused builds (Ritualist ascendancy or Charm-core passives such as For Utopia).
 */
export function shouldKeepCharmRedTextLine(
  item: Readonly<Record<string, unknown>>,
  line: string,
  charmBuildFocused: boolean,
): boolean {
  const slot = readStringOr(item, "slot");
  if (!isCharmSlot(slot)) {
    return true;
  }
  if (charmBuildFocused) {
    return true;
  }
  if (readStringOr(item, "rarity").trim().toUpperCase() === "UNIQUE") {
    return true;
  }
  return CHARM_KEEP_MECHANIC_RE.test(stripLeadingModTags(line));
}

const REVERIE_CONSTANT_FLASK_RE =
  /non-unique\s+life\s+flasks\s+apply\s+their\s+effects\s+constantly/i;
const REVERIE_COMPANION_LINE_RE =
  /(?:^cannot\s+use\s+life\s+flasks$|(?:^|\s)\d{1,3}%\s+less\s+life\s+flask\s+recovery\b|recovery\s+from\s+life\s+flasks\s+cannot\s+be\s+instant|recovery\s+from\s+your\s+life\s+flasks\s+cannot\s+be\s+applied\s+to\s+anything\s+other\s+than\s+you)/i;

export const REVERIE_COMBO_IMPACT_SUMMARY =
  "组合联动机制（Reverie 常驻生命药剂）：牺牲手动喝药与部分药剂回复量（该 % less Life Flask Recovery 未被 PoB2 建模），换取非暗金生命药剂效果常驻生效（与 Herbalism 等药剂回复加成联动提供常驻生命回复）；属收益与代价并存的机制置换，不可单向判为纯负面或面板纯虚高。";

export interface SemanticComboMatch {
  readonly combinedLine: string;
  readonly consumedExtraCount: number;
  readonly impactSummary: string;
  readonly directionHint: "uncertain";
}

export interface ItemSemanticComboIndex {
  readonly primaryByIndex: ReadonlyMap<number, SemanticComboMatch>;
  readonly skipIndices: ReadonlySet<number>;
}

/**
 * Group multi-line synergistic item red-text lines (e.g. `Reverie` constant Life Flask
 * trade-off lines) so they are triaged as one balanced semantic entry instead of
 * splitting the downside (`% less Life Flask Recovery`) from the upside (`apply constantly`).
 */
export function buildItemSemanticComboIndex(
  items: readonly Readonly<Record<string, unknown>>[],
): ItemSemanticComboIndex {
  const byItem = new Map<
    string,
    Array<{ readonly idx: number; readonly line: string; readonly isAnchor: boolean }>
  >();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item === undefined) {
      continue;
    }
    const rawLine = readStringOr(item, "line").trim();
    if (rawLine.length === 0) {
      continue;
    }
    const clean = stripLeadingModTags(rawLine);
    const isAnchor = REVERIE_CONSTANT_FLASK_RE.test(clean);
    const isCompanion = !isAnchor && REVERIE_COMPANION_LINE_RE.test(clean);
    if (!isAnchor && !isCompanion) {
      continue;
    }
    const slot = readStringOr(item, "slot");
    const itemId = readInteger(item, "itemId", 0);
    const sourceName = readStringOr(item, "itemName") || slot || "Unknown Item";
    const inWs = readOptionalBoolean(item, "inWeaponSetActive") ?? true;
    const key = `${slot}\0${itemId}\0${sourceName.toLowerCase()}\0${String(inWs)}`;
    let list = byItem.get(key);
    if (list === undefined) {
      list = [];
      byItem.set(key, list);
    }
    list.push({ idx: i, line: rawLine, isAnchor });
  }

  const primaryByIndex = new Map<number, SemanticComboMatch>();
  const skipIndices = new Set<number>();

  for (const list of byItem.values()) {
    const hasAnchor = list.some((x) => x.isAnchor);
    if (!hasAnchor || list.length < 2) {
      continue;
    }
    const first = list[0];
    if (first === undefined) {
      continue;
    }
    const uniqueLines: string[] = [];
    const seen = new Set<string>();
    for (const entry of list) {
      const norm = entry.line.toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        uniqueLines.push(entry.line);
      }
      if (entry.idx !== first.idx) {
        skipIndices.add(entry.idx);
      }
    }
    primaryByIndex.set(first.idx, {
      combinedLine: uniqueLines.join("; "),
      consumedExtraCount: list.length - 1,
      impactSummary: REVERIE_COMBO_IMPACT_SUMMARY,
      directionHint: "uncertain",
    });
  }

  return { primaryByIndex, skipIndices };
}

/**
 * Matches UI choice-box prompt prose on multi-choice ascendancy parent nodes
 * (e.g. `Select a clever trick learned in your youth`, `Choose a culture ...`,
 * `Select 1 free Weapon Mastery for each Weapon Set`) without matching real
 * mechanical restrictions or stat lines (e.g. `Can only use a Normal Body Armour`).
 */
const CHOICE_BOX_SELECTOR_LINE_RE = /\b(?:select|choose)\s+(?:a|an|\d+)\b/i;

export function isChoiceBoxSelectorLine(line: string): boolean {
  return CHOICE_BOX_SELECTOR_LINE_RE.test(line);
}

/**
 * Data-driven filter for resolved ascendancy choice-box parent placeholders:
 * returns true only when the probe confirms both that the node is a multi-choice
 * parent (`isMultipleChoiceParent === true`) AND that a concrete child/variant option
 * is already active in the build (`hasSelectedOption === true`), AND the line itself is
 * selector prose rather than a standalone mechanical modifier.
 */
export function isResolvedChoiceBoxParentPlaceholder(
  node: Readonly<Record<string, unknown>>,
  line: string,
): boolean {
  return (
    readBooleanOr(node, "isMultipleChoiceParent", false) &&
    readBooleanOr(node, "hasSelectedOption", false) &&
    isChoiceBoxSelectorLine(line)
  );
}
