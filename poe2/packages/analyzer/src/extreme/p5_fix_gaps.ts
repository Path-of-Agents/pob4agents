// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readNonBlankString,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import { PriceBook } from "@pob4agents/craft";
import { detectImmutableItemFlag } from "@pob4agents/game-data";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  type AttributeKey,
  type AttributeNodeInfo,
  applyRunesToItemRaw,
  buildSingleSocketRunePlan,
  checkSocketableLimitConflict,
  type EquippedSlotAudit,
  effectiveAttrDeficits,
  type ExtremeCandidateInput,
  type RuneInstillCatalog,
  remainingRunesOnTargetItem,
  resistanceHardDeficits,
  resistanceOvercapNeeds,
  resolveItemAugmentTypes,
  resolveRuneEffectsForItem,
  resolveRunePriceEx,
  type StatSnapshot,
  socketEffectMultiplier,
  solveAttributeRespec,
  solveCatalystUpgrades,
  spiritDeficit,
} from "@pob4agents/solvers";
import { inspectEquippedItems } from "../inspect.js";
import { loadRuneInstillCatalogFromDir } from "../ssot_loaders.js";
import { type AnalyzerWorker, roundTo } from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";
import { resolveEquippedSlotItems } from "./p1_skill_probe.js";
import { isProtectedExistingSocketable } from "./p5_rune_select.js";

const CATALYST_SLOTS: ReadonlySet<string> = new Set([
  "amulet",
  "ring 1",
  "ring 2",
  "ring 3",
  "belt",
]);

const ATTR_NAME_TO_IDX: Readonly<Record<AttributeKey, 1 | 2 | 3>> = {
  str: 1,
  dex: 2,
  int: 3,
};

export interface DeterministicRemediationProposal {
  readonly candidate: ExtremeCandidateInput;
  readonly slotKey: string;
  readonly targetSocketIndex: number;
  readonly targetElement: string;
}

function parseAttrOverride(rawOv: unknown): AttributeKey | null {
  if (typeof rawOv === "number") {
    return rawOv === 1 ? "str" : rawOv === 2 ? "dex" : rawOv === 3 ? "int" : null;
  }
  if (typeof rawOv === "string") {
    const low = rawOv.trim().toLowerCase();
    if (low === "1" || low === "str" || low === "strength") return "str";
    if (low === "2" || low === "dex" || low === "dexterity") return "dex";
    if (low === "3" || low === "int" || low === "intelligence") return "int";
    return null;
  }
  if (isRecord(rawOv)) {
    const name = `${readStringOr(rawOv, "name")} ${readStringOr(rawOv, "attr")}`.toLowerCase();
    if (name.includes("str")) return "str";
    if (name.includes("dex")) return "dex";
    if (name.includes("int")) return "int";
    if ((readOptionalNumber(rawOv, "grantedStrength") ?? 0) > 0) return "str";
    if ((readOptionalNumber(rawOv, "grantedDexterity") ?? 0) > 0) return "dex";
    if ((readOptionalNumber(rawOv, "grantedIntelligence") ?? 0) > 0) return "int";
  }
  return null;
}

export function loadRuneCatalogSafe(assetsDir?: string | undefined): RuneInstillCatalog | null {
  try {
    const assets = locatePoe2Assets({ assetsDir });
    return loadRuneInstillCatalogFromDir(assets.dataDir);
  } catch {
    return null;
  }
}

/**
 * Apply deterministic catalyst quality (`Quality (<Descriptor> Modifiers): +20%`) to raw item text.
 */
export function applyCatalystQualityToRaw(
  rawText: string,
  descriptor: string,
  qualityPct = 20,
): string {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const qualityLine = `Quality (${descriptor} Modifiers): +${qualityPct}%`;
  const existingIdx = lines.findIndex((l) => /^Quality(?:\s*\([^)]+\))?:/i.test(l.trim()));
  if (existingIdx >= 0) {
    lines[existingIdx] = qualityLine;
    return lines.join("\n");
  }
  const insertAt = lines.findIndex((l) =>
    /^(?:Implicits:|Requirements:|Sockets:|LevelReq:)/i.test(l.trim()),
  );
  if (insertAt >= 0) {
    lines.splice(insertAt, 0, qualityLine);
    return lines.join("\n");
  }
  lines.push(qualityLine);
  return lines.join("\n");
}

function extractAttrOrSpiritGain(
  mods: readonly string[],
  target: AttributeKey | "spirit",
  mult: number,
): number {
  let total = 0;
  for (const raw of mods) {
    const line = raw.trim();
    if (target === "spirit") {
      const m = /^\+(\d+(?:\.\d+)?)\s+to\s+spirit$/i.exec(line);
      if (m?.[1] !== undefined) total += Math.floor(Number.parseFloat(m[1]) * mult);
      continue;
    }
    const allM = /^\+(\d+(?:\.\d+)?)\s+to\s+all\s+attributes$/i.exec(line);
    if (allM?.[1] !== undefined) {
      total += Math.floor(Number.parseFloat(allM[1]) * mult);
      continue;
    }
    const re =
      target === "str"
        ? /^\+(\d+(?:\.\d+)?)\s+to\s+strength(?:\s+and\s+(?:dexterity|intelligence))?$/i
        : target === "dex"
          ? /^\+(\d+(?:\.\d+)?)\s+to\s+(?:dexterity(?:\s+and\s+intelligence)?|strength\s+and\s+dexterity)$/i
          : /^\+(\d+(?:\.\d+)?)\s+to\s+(?:intelligence|(?:strength|dexterity)\s+and\s+intelligence)$/i;
    const m = re.exec(line);
    if (m?.[1] !== undefined) total += Math.floor(Number.parseFloat(m[1]) * mult);
  }
  return total;
}

async function proposeAttrRespecStep(
  worker: AnalyzerWorker,
  snap: StatSnapshot,
  goldRespecPrices: readonly number[],
  triedCandidateIds: ReadonlySet<string>,
): Promise<DeterministicRemediationProposal | null> {
  try {
    const [tstate, tdata, wsState] = await Promise.all([
      worker.call("get_tree_state", {}),
      worker.call("tree_data", {}),
      worker.call("get_weapon_set_state", {}).catch((): Record<string, unknown> => ({})),
    ]);
    const nodesMap = isRecord(tdata.nodes) ? tdata.nodes : {};
    const allocated = isUnknownArray(tstate.allocatedNodes) ? tstate.allocatedNodes : [];
    const overrides = isRecord(wsState.hashOverrides)
      ? wsState.hashOverrides
      : isRecord(tstate.overrides)
        ? tstate.overrides
        : {};
    const nodeModes = isRecord(wsState.nodeModes) ? wsState.nodeModes : {};
    const attrNodes: AttributeNodeInfo[] = [];
    for (const rawId of allocated) {
      if (typeof rawId !== "number" || !Number.isFinite(rawId)) continue;
      const nid = Math.trunc(rawId);
      const nd = ownValue(nodesMap, String(nid));
      if (!isRecord(nd)) continue;
      const isAttr =
        nd.attribute === true ||
        nd.isAttribute === true ||
        readNonBlankString(nd, "name")?.toLowerCase() === "attribute";
      if (!isAttr) continue;
      const curAttr = parseAttrOverride(ownValue(overrides, String(nid)));
      if (curAttr === null) continue;
      const rawMode = readOptionalNumber(nodeModes, String(nid));
      const allocMode: 0 | 1 | 2 | 3 =
        rawMode === 1 ? 1 : rawMode === 2 ? 2 : rawMode === 3 ? 3 : 0;
      attrNodes.push({ nodeId: nid, currentAttr: curAttr, allocMode, inRadiusJewel: false });
    }
    const s1 = solveAttributeRespec(snap, attrNodes, goldRespecPrices);
    for (const sw of s1.swaps) {
      const candId = `remediate:attr_respec:${sw.nodeId}:${sw.fromAttr}_to_${sw.toAttr}`;
      if (triedCandidateIds.has(candId)) continue;
      return {
        candidate: {
          id: candId,
          label: `Fix-Gaps Attribute Respec #${sw.nodeId}: ${sw.fromAttr.toUpperCase()} -> ${sw.toAttr.toUpperCase()} (+${sw.delta})`,
          kind: "tree",
          tierHint: "budget",
          deltaDpsPct: 0,
          deltaEhpPct: 0,
          mutation: {
            kind: "tree_attribute",
            nodeId: sw.nodeId,
            attribute: ATTR_NAME_TO_IDX[sw.toAttr],
          },
        },
        slotKey: "__tree__",
        targetSocketIndex: -1,
        targetElement: sw.toAttr,
      };
    }
  } catch {
    // Fall through when tree_data is unavailable.
  }
  return null;
}

function proposeSingleSocketAttrOrSpiritRune(params: {
  readonly liveSlots: readonly ReturnType<typeof resolveEquippedSlotItems>[number][];
  readonly catalog: RuneInstillCatalog;
  readonly needStat: AttributeKey | "spirit";
  readonly charLevel: number;
  readonly isShaman: boolean;
  readonly divineRateEx: number;
  readonly protectedSocketsBySlot: ReadonlyMap<string, ReadonlySet<number>>;
  readonly tempExcludedSocketsBySlot?: ReadonlyMap<string, ReadonlySet<number>> | undefined;
  readonly triedCandidateIds: ReadonlySet<string>;
}): DeterministicRemediationProposal | null {
  const { liveSlots, catalog, needStat, charLevel, isShaman, divineRateEx, triedCandidateIds } =
    params;
  const existingBySlot = new Map<string, readonly string[]>();
  for (const eq of liveSlots) {
    if (eq.slot.length === 0 || eq.raw.length === 0) continue;
    const eqParity = resolveItemAugmentTypes({
      itemType: eq.itemType,
      rawText: eq.raw,
      baseName: eq.baseName,
      socketBoundNames: catalog.socketBoundNames,
    });
    if (eqParity.existingRunes.length > 0) {
      existingBySlot.set(eq.slot.toLowerCase(), eqParity.existingRunes);
    }
  }
  const statRunes = catalog.runes.filter(
    (r) =>
      !r.isSocketBound &&
      Object.values(r.slots).some((s) => extractAttrOrSpiritGain(s.stats, needStat, 1) > 0),
  );
  for (const eq of liveSlots) {
    const slotLow = eq.slot.toLowerCase();
    if (
      eq.raw.length === 0 ||
      slotLow.includes("jewel") ||
      slotLow.includes("flask") ||
      slotLow.includes("charm") ||
      slotLow.includes("swap") ||
      slotLow.includes("set 3")
    ) {
      continue;
    }
    const parity = resolveItemAugmentTypes({
      itemType: eq.itemType,
      rawText: eq.raw,
      baseName: eq.baseName,
      socketBoundNames: catalog.socketBoundNames,
    });
    if (parity.runeSocketCount <= 0 || parity.isMirrored) continue;
    const protExist: number[] = [];
    for (let i = 0; i < parity.existingRunes.length; i += 1) {
      const ex = parity.existingRunes[i];
      if (
        ex !== undefined &&
        isProtectedExistingSocketable(catalog, ex, parity, charLevel, isShaman)
      ) {
        protExist.push(i);
      }
    }
    const blocked = new Set<number>([
      ...(params.protectedSocketsBySlot.get(slotLow) ?? []),
      ...(params.tempExcludedSocketsBySlot?.get(slotLow) ?? []),
      ...protExist,
    ]);
    const elsewhere: string[] = [];
    for (const [k, list] of existingBySlot.entries()) {
      if (k !== slotLow) elsewhere.push(...list);
    }
    for (const rune of statRunes) {
      const eff = resolveRuneEffectsForItem(rune, parity, charLevel, isShaman);
      if (eff.reasons.length > 0) continue;
      const gain = extractAttrOrSpiritGain(
        eff.mods,
        needStat,
        socketEffectMultiplier(parity, rune.kind),
      );
      if (gain <= 0) continue;
      const plan = buildSingleSocketRunePlan(parity, rune.name, blocked);
      if (plan === null) continue;
      if (
        checkSocketableLimitConflict(catalog, rune, [
          ...elsewhere,
          ...remainingRunesOnTargetItem(parity, plan.targetSocketIndex),
        ]) !== null
      ) {
        continue;
      }
      const candId = `remediate:rune:${slotLow.replace(/[^a-z0-9]+/g, "_")}:s${plan.targetSocketIndex}:${needStat}:${rune.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
      if (triedCandidateIds.has(candId)) continue;
      const applied = applyRunesToItemRaw(eq.raw, plan.targetRunes, catalog, {
        itemType: eq.itemType,
        baseName: eq.baseName,
        charLevel,
        isShaman,
        allowOverwriteBound: false,
      });
      if (!applied.ok) continue;
      const [priceEx] = resolveRunePriceEx(rune);
      const estimatedCostDiv =
        divineRateEx > 0 && priceEx > 0 ? roundTo(priceEx / divineRateEx, 3) : 0.05;
      return {
        candidate: {
          id: candId,
          label: `Fix-Gaps Socket #${plan.targetSocketIndex + 1} on ${eq.slot}: ${rune.name} (fix ${needStat} deficit)`,
          kind: "rune",
          tierHint: "budget",
          slot: eq.slot,
          baseName: eq.baseName,
          deltaDpsPct: 0,
          deltaEhpPct: 0.5,
          estimatedCostDiv,
          ...(eff.mods.length > 0 ? { modLines: eff.mods } : {}),
          mutation: { kind: "equip_item", slot: eq.slot, rawItemText: applied.value },
        },
        slotKey: slotLow,
        targetSocketIndex: plan.targetSocketIndex,
        targetElement: needStat,
      };
    }
  }
  return null;
}

function proposeCatalystUpgradeStep(params: {
  readonly liveSlots: readonly ReturnType<typeof resolveEquippedSlotItems>[number][];
  readonly catalog: RuneInstillCatalog;
  readonly attrDef: Readonly<Record<AttributeKey, number>>;
  readonly resHard: Readonly<Record<"fire" | "cold" | "lightning" | "chaos", number>>;
  readonly resOver: Readonly<Record<"fire" | "cold" | "lightning", number>>;
  readonly divineRateEx: number;
  readonly triedCandidateIds: ReadonlySet<string>;
}): DeterministicRemediationProposal | null {
  const slotAudits: EquippedSlotAudit[] = [];
  for (const eq of params.liveSlots) {
    const slotLow = eq.slot.toLowerCase();
    if (!CATALYST_SLOTS.has(slotLow) || eq.raw.trim().length === 0) continue;
    const parity = resolveItemAugmentTypes({
      itemType: eq.itemType,
      rawText: eq.raw,
      baseName: eq.baseName,
      socketBoundNames: params.catalog.socketBoundNames,
    });
    if (
      detectImmutableItemFlag(eq.raw) !== null ||
      parity.isCorrupted ||
      parity.isMirrored ||
      parity.isSanctified
    ) {
      continue;
    }
    slotAudits.push({
      slotName: eq.slot,
      itemId: readOptionalNumber(eq.item, "id") ?? 0,
      name: readStringOr(eq.item, "name") || eq.baseName || eq.slot,
      baseName: eq.baseName,
      rarity: (readStringOr(eq.item, "rarity") || "RARE").toUpperCase(),
      itemType: eq.itemType,
      rawText: eq.raw,
      parity,
      editableSocketCount: 0,
      preservedBoundRunes: [],
      catalystEligible: true,
      isWeaponSlot: false,
    });
  }
  if (slotAudits.length === 0) {
    return null;
  }
  const s3 = solveCatalystUpgrades(
    slotAudits,
    {
      str: params.attrDef.str,
      dex: params.attrDef.dex,
      int: params.attrDef.int,
      fire: params.resHard.fire,
      cold: params.resHard.cold,
      lightning: params.resHard.lightning,
      chaos: params.resHard.chaos,
    },
    params.resOver,
  );
  for (const act of s3.actions) {
    const candId = `remediate:catalyst:${act.slotName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}:${act.catalystName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
    if (params.triedCandidateIds.has(candId)) continue;
    const targetAudit = slotAudits.find((s) => s.slotName === act.slotName);
    if (targetAudit === undefined) continue;
    const nextRaw = applyCatalystQualityToRaw(
      targetAudit.rawText,
      act.descriptor,
      act.qualityPct,
    );
    if (nextRaw === targetAudit.rawText) continue;
    const estimatedCostDiv =
      params.divineRateEx > 0 && act.totalCostEx > 0
        ? roundTo(act.totalCostEx / params.divineRateEx, 3)
        : 0.1;
    return {
      candidate: {
        id: candId,
        label: `Fix-Gaps Catalyst on ${act.slotName}: ${act.catalystName} (+${act.qualityPct}% ${act.descriptor})`,
        kind: "item",
        tierHint: "budget",
        slot: act.slotName,
        baseName: targetAudit.baseName,
        deltaDpsPct: 0,
        deltaEhpPct: 0.5,
        estimatedCostDiv,
        mutation: { kind: "equip_item", slot: act.slotName, rawItemText: nextRaw },
      },
      slotKey: act.slotName.toLowerCase(),
      targetSocketIndex: -1,
      targetElement: act.descriptor.toLowerCase(),
    };
  }
  return null;
}

/**
 * Deterministic `fix-gaps` Stage 1 (attribute respec) + Stage 2 (single-socket attr/spirit rune)
 * + Stage 3 (jewelry Catalyst) remediation proposal builder (zero multi-slot Cartesian search).
 */
export async function buildFixGapsRemediationProposal(params: {
  readonly worker: AnalyzerWorker;
  readonly p1: ExtremeP1Result;
  readonly snap: StatSnapshot;
  readonly overcap: number;
  readonly chaosFloor: number;
  readonly protectedSocketsBySlot: ReadonlyMap<string, ReadonlySet<number>>;
  readonly tempExcludedSocketsBySlot?: ReadonlyMap<string, ReadonlySet<number>> | undefined;
  readonly triedCandidateIds: ReadonlySet<string>;
  readonly assetsDir?: string | undefined;
}): Promise<DeterministicRemediationProposal | null> {
  const { worker, p1, snap, overcap, chaosFloor, triedCandidateIds } = params;
  const attrDef = effectiveAttrDeficits(snap);
  const spDef = spiritDeficit(snap);
  const resHard = resistanceHardDeficits(snap, chaosFloor);
  const resOver = resistanceOvercapNeeds(snap, overcap);
  const hasAttrGap = attrDef.str > 0 || attrDef.dex > 0 || attrDef.int > 0;
  const hasResGap =
    resHard.fire > 0 ||
    resHard.cold > 0 ||
    resHard.lightning > 0 ||
    resHard.chaos > 0 ||
    resOver.fire > 0 ||
    resOver.cold > 0 ||
    resOver.lightning > 0;

  const catalog = loadRuneCatalogSafe(params.assetsDir);
  if (hasAttrGap) {
    const attrStep = await proposeAttrRespecStep(
      worker,
      snap,
      catalog?.goldRespecPrices ?? [],
      triedCandidateIds,
    );
    if (attrStep !== null) {
      return attrStep;
    }
  }
  if ((!hasAttrGap && spDef <= 0 && !hasResGap) || catalog === null) {
    return null;
  }

  const liveEquipped = await inspectEquippedItems(worker, { includeRaw: true, full: false });
  const liveSlots = resolveEquippedSlotItems(liveEquipped);
  const isShaman = p1.baseline.ascendClassName.trim().toLowerCase() === "shaman";
  const charLevel = p1.baseline.level || 90;
  const divineRateEx = PriceBook.build().divineRateEx;

  const needStat: AttributeKey | "spirit" | null =
    spDef > 0
      ? "spirit"
      : attrDef.str >= attrDef.dex && attrDef.str >= attrDef.int && attrDef.str > 0
        ? "str"
        : attrDef.dex >= attrDef.int && attrDef.dex > 0
          ? "dex"
          : attrDef.int > 0
            ? "int"
            : null;

  if (needStat !== null) {
    const runeStep = proposeSingleSocketAttrOrSpiritRune({
      liveSlots,
      catalog,
      needStat,
      charLevel,
      isShaman,
      divineRateEx,
      protectedSocketsBySlot: params.protectedSocketsBySlot,
      tempExcludedSocketsBySlot: params.tempExcludedSocketsBySlot,
      triedCandidateIds,
    });
    if (runeStep !== null) {
      return runeStep;
    }
  }

  if (hasAttrGap || hasResGap) {
    return proposeCatalystUpgradeStep({
      liveSlots,
      catalog,
      attrDef,
      resHard,
      resOver,
      divineRateEx,
      triedCandidateIds,
    });
  }

  return null;
}
