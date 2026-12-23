// SPDX-License-Identifier: GPL-3.0-only
import { decodeXmlEntities } from "@pob4agents/build-import";
import { roundTo } from "../worker_adapter.js";
import {
  findFirstXmlTag,
  findXmlTagBlocks,
  parseActiveConfigSetInputsFromXml,
  parseXmlAttributes,
} from "../xml_utils.js";

export interface ConfigRatioDecomposition {
  readonly mainRaw: number;
  readonly refRaw: number;
  readonly mainNormalized: number;
  readonly refNormalized: number;
  readonly rawRatio: number | null;
  readonly normalizedRatio: number | null;
  readonly configInflationRatio: number | null;
}

export interface SideConfigDehydrationSummary {
  readonly rawDps: number;
  readonly normalizedDps: number;
  readonly dpsInflationRatio: number | null;
  readonly rawEhp: number;
  readonly normalizedEhp: number;
  readonly ehpInflationRatio: number | null;
  readonly strippedConfigDiffs: readonly string[];
}

export interface CompareConfigNormalizationReport {
  readonly preset: "PinnacleSustained";
  readonly main: SideConfigDehydrationSummary;
  readonly ref: SideConfigDehydrationSummary;
  readonly dps: ConfigRatioDecomposition;
  readonly ehp: ConfigRatioDecomposition;
}

export interface ComputeConfigNormalizationInput {
  readonly mainRawDps: number;
  readonly mainNormDps: number;
  readonly mainRawEhp: number;
  readonly mainNormEhp: number;
  readonly refRawDps: number;
  readonly refNormDps: number;
  readonly refRawEhp: number;
  readonly refNormEhp: number;
  readonly mainXml: string;
  readonly refXml: string;
}

function safeRatio(numerator: number, denominator: number): number | null {
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator <= 1e-9 ||
    numerator < 0
  ) {
    return null;
  }
  return roundTo(numerator / denominator, 2);
}

function buildRatioDecomposition(
  mainRaw: number,
  refRaw: number,
  mainNormalized: number,
  refNormalized: number,
): ConfigRatioDecomposition {
  const rawRatio = safeRatio(refRaw, mainRaw);
  const normalizedRatio = safeRatio(refNormalized, mainNormalized);
  let configInflationRatio: number | null = null;
  if (
    Number.isFinite(mainRaw) &&
    Number.isFinite(refRaw) &&
    Number.isFinite(mainNormalized) &&
    Number.isFinite(refNormalized) &&
    mainRaw > 1e-9 &&
    mainNormalized > 1e-9 &&
    refNormalized > 1e-9 &&
    refRaw >= 0
  ) {
    const exactRaw = refRaw / mainRaw;
    const exactNorm = refNormalized / mainNormalized;
    if (exactNorm > 1e-9) {
      configInflationRatio = roundTo(exactRaw / exactNorm, 2);
    }
  }
  return {
    mainRaw: roundTo(mainRaw, 2),
    refRaw: roundTo(refRaw, 2),
    mainNormalized: roundTo(mainNormalized, 2),
    refNormalized: roundTo(refNormalized, 2),
    rawRatio,
    normalizedRatio,
    configInflationRatio,
  };
}

function countActiveEquippedCharms(xml: string): number {
  const itemsBlock = findFirstXmlTag(xml, "Items");
  if (itemsBlock === null) return 0;
  const activeSetId = (parseXmlAttributes(itemsBlock.header).activeItemSet ?? "1").trim() || "1";
  const itemSets = findXmlTagBlocks(itemsBlock.inner, "ItemSet");
  const chosenSet =
    itemSets.find((s) => (parseXmlAttributes(s.header).id ?? "").trim() === activeSetId) ??
    itemSets[0];
  const container = chosenSet !== undefined ? chosenSet.inner : itemsBlock.inner;
  let count = 0;
  for (const sl of findXmlTagBlocks(container, "Slot")) {
    const attrs = parseXmlAttributes(sl.header);
    const name = decodeXmlEntities(attrs.name ?? "").trim();
    if (!/^Charm \d+$/i.test(name)) continue;
    const itemId = /^\d+$/.test((attrs.itemId ?? "").trim())
      ? Number.parseInt(attrs.itemId ?? "0", 10)
      : 0;
    const active = (attrs.active ?? "").trim().toLowerCase() === "true";
    if (itemId > 0 && active) count += 1;
  }
  return count;
}

export function extractStrippedConfigDiffs(xml: string): readonly string[] {
  const inputs = parseActiveConfigSetInputsFromXml(xml);
  const diffs: string[] = [];
  const boss = inputs.get("enemyIsBoss");
  if (boss !== "Pinnacle") {
    const label = typeof boss === "string" && boss.trim().length > 0 ? boss.trim() : "None";
    diffs.push(`enemyIsBoss: ${label} -> Pinnacle`);
  }
  const boolFlags: readonly string[] = [
    "conditionKilledRecently",
    "conditionUsingCharm",
    "usePowerCharges",
    "useFrenzyCharges",
    "useEnduranceCharges",
  ];
  for (const key of boolFlags) {
    if (inputs.get(key) === true) {
      diffs.push(`${key}: true -> false`);
    }
  }
  const activeCharms = countActiveEquippedCharms(xml);
  if (activeCharms > 0) {
    diffs.push(`activeCharms: ${activeCharms} disabled`);
  }
  return diffs;
}

export function computeConfigNormalization(
  input: ComputeConfigNormalizationInput,
): CompareConfigNormalizationReport {
  return {
    preset: "PinnacleSustained",
    main: {
      rawDps: roundTo(input.mainRawDps, 2),
      normalizedDps: roundTo(input.mainNormDps, 2),
      dpsInflationRatio: safeRatio(input.mainRawDps, input.mainNormDps),
      rawEhp: roundTo(input.mainRawEhp, 2),
      normalizedEhp: roundTo(input.mainNormEhp, 2),
      ehpInflationRatio: safeRatio(input.mainRawEhp, input.mainNormEhp),
      strippedConfigDiffs: extractStrippedConfigDiffs(input.mainXml),
    },
    ref: {
      rawDps: roundTo(input.refRawDps, 2),
      normalizedDps: roundTo(input.refNormDps, 2),
      dpsInflationRatio: safeRatio(input.refRawDps, input.refNormDps),
      rawEhp: roundTo(input.refRawEhp, 2),
      normalizedEhp: roundTo(input.refNormEhp, 2),
      ehpInflationRatio: safeRatio(input.refRawEhp, input.refNormEhp),
      strippedConfigDiffs: extractStrippedConfigDiffs(input.refXml),
    },
    dps: buildRatioDecomposition(
      input.mainRawDps,
      input.refRawDps,
      input.mainNormDps,
      input.refNormDps,
    ),
    ehp: buildRatioDecomposition(
      input.mainRawEhp,
      input.refRawEhp,
      input.mainNormEhp,
      input.refNormEhp,
    ),
  };
}
