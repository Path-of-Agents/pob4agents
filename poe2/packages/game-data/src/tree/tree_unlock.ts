// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, ownValue, readStringOr } from "@pob4agents/core";
import { resolvePoe2ClassOrAscendancyEn } from "../classes/class_i18n.js";

export interface NodeVariantRequirement {
  readonly nodeId: number;
  readonly effectId?: number | undefined;
}

export interface NodeUnlockConstraint {
  readonly ascendancy?: string | undefined;
  readonly nodes: readonly number[];
  readonly variantRequirement?: NodeVariantRequirement | undefined;
}

export interface NodeUnlockContext {
  readonly ascendancyName?: string | undefined;
  readonly ascendancyInternalId?: string | undefined;
  readonly allocatedNodeIds: ReadonlySet<number>;
  readonly variantOverrides?: ReadonlyMap<number, number> | undefined;
}

export interface NodeUnlockCheckResult {
  readonly unlocked: boolean;
  readonly ascendancyMismatch: boolean;
  readonly requiredAscendancy?: string | undefined;
  readonly missingNodeIds: readonly number[];
  readonly variantMismatch: boolean;
  readonly requiredVariant?: NodeVariantRequirement | undefined;
}

/**
 * Canonical PoE2 1.0 GGG `internalId` -> English ascendancy name map (from `TreeData/1_0/tree.lua`).
 * Used alongside `resolvePoe2ClassOrAscendancyEn` so both `"Druid1"` and `"Oracle"` (or localized
 * aliases) normalize to the same canonical ascendancy key without fabricating arithmetic rules.
 */
const ASCENDANCY_INTERNAL_ID_TO_EN: Readonly<Record<string, string>> = {
  witch1: "Infernalist",
  witch2: "Blood Mage",
  witch3: "Lich",
  witch3b: "Abyssal Lich",
  ranger1: "Deadeye",
  ranger3: "Pathfinder",
  duelist1: "Master at Arms",
  duelist2: "Knight",
  shadow1: "Assassin",
  shadow2: "Infiltrator",
  warrior1: "Titan",
  warrior2: "Warbringer",
  warrior3: "Smith of Kitava",
  sorceress1: "Stormweaver",
  sorceress2: "Chronomancer",
  sorceress3: "Disciple of Varashta",
  huntress1: "Amazon",
  huntress2: "Spirit Walker",
  huntress3: "Ritualist",
  mercenary1: "Tactician",
  mercenary2: "Witchhunter",
  mercenary3: "Gemling Legionnaire",
  monk1: "Martial Artist",
  monk2: "Invoker",
  monk3: "Acolyte of Chayula",
  druid1: "Oracle",
  druid2: "Shaman",
};

export function normalizeAscendancyIdentity(raw: string | undefined): string {
  if (raw === undefined) {
    return "";
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "";
  }
  const low = trimmed.toLowerCase();
  if (low === "none") {
    return "";
  }
  const fromInternal = ownValue(ASCENDANCY_INTERNAL_ID_TO_EN, low);
  if (fromInternal !== undefined) {
    return fromInternal.toLowerCase();
  }
  const fromI18n = resolvePoe2ClassOrAscendancyEn(trimmed);
  if (fromI18n !== undefined) {
    return fromI18n.toLowerCase();
  }
  return low;
}

function parsePositiveInt(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return undefined;
}

export function parseVariantOverridesFromTreeState(
  raw: unknown,
): ReadonlyMap<number, number> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const vo = ownValue(raw, "variantOverrides");
  if (!isRecord(vo)) {
    return undefined;
  }
  const out = new Map<number, number>();
  for (const [k, v] of Object.entries(vo)) {
    const nodeId = parsePositiveInt(k);
    const effectId = parsePositiveInt(v);
    if (nodeId !== undefined && effectId !== undefined) {
      out.set(nodeId, effectId);
    }
  }
  return out.size > 0 ? out : undefined;
}

export function buildUnlockContextFromInfo(input: {
  readonly buildInfo?: Readonly<Record<string, unknown>> | undefined;
  readonly treeState?: Readonly<Record<string, unknown>> | undefined;
  readonly ascendancyName?: string | undefined;
  readonly ascendancyInternalId?: string | undefined;
  readonly allocatedNodeIds: ReadonlySet<number>;
  readonly variantOverrides?: ReadonlyMap<number, number> | undefined;
}): NodeUnlockContext {
  const ascendancyName =
    input.ascendancyName !== undefined && input.ascendancyName.trim().length > 0
      ? input.ascendancyName.trim()
      : input.buildInfo !== undefined
        ? readStringOr(input.buildInfo, "ascendClassName").trim()
        : "";
  const rawInternal =
    input.ascendancyInternalId !== undefined && input.ascendancyInternalId.trim().length > 0
      ? input.ascendancyInternalId.trim()
      : input.buildInfo !== undefined
        ? readStringOr(input.buildInfo, "ascendClassInternalId").trim()
        : "";
  const variantOverrides =
    input.variantOverrides ?? parseVariantOverridesFromTreeState(input.treeState);
  return {
    ascendancyName,
    ...(rawInternal.length > 0 ? { ascendancyInternalId: rawInternal } : {}),
    allocatedNodeIds: input.allocatedNodeIds,
    ...(variantOverrides !== undefined && variantOverrides.size > 0 ? { variantOverrides } : {}),
  };
}

export function parseNodeUnlockConstraint(raw: unknown): NodeUnlockConstraint | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const rawAsc = readStringOr(raw, "ascendancy").trim();
  const ascendancy = rawAsc.length > 0 && rawAsc.toLowerCase() !== "none" ? rawAsc : undefined;
  const rawNodes = ownValue(raw, "nodes");
  const nodes: number[] = [];
  const seen = new Set<number>();
  if (isUnknownArray(rawNodes)) {
    for (const item of rawNodes) {
      const id = parsePositiveInt(item);
      if (id !== undefined && !seen.has(id)) {
        seen.add(id);
        nodes.push(id);
      }
    }
  }
  const rawVr = ownValue(raw, "variantRequirement");
  let variantRequirement: NodeVariantRequirement | undefined;
  if (isRecord(rawVr)) {
    const nodeId = parsePositiveInt(ownValue(rawVr, "nodeId"));
    if (nodeId !== undefined) {
      const effectId = parsePositiveInt(ownValue(rawVr, "effectId"));
      variantRequirement = effectId !== undefined ? { nodeId, effectId } : { nodeId };
    }
  }
  if (ascendancy === undefined && nodes.length === 0 && variantRequirement === undefined) {
    return undefined;
  }
  return {
    ...(ascendancy !== undefined ? { ascendancy } : {}),
    nodes,
    ...(variantRequirement !== undefined ? { variantRequirement } : {}),
  };
}

export function evaluateNodeUnlockConstraint(
  constraint: NodeUnlockConstraint | undefined,
  context: NodeUnlockContext,
): NodeUnlockCheckResult {
  if (constraint === undefined) {
    return {
      unlocked: true,
      ascendancyMismatch: false,
      missingNodeIds: [],
      variantMismatch: false,
    };
  }
  const requiredRaw = constraint.ascendancy?.trim();
  const requiredKey = normalizeAscendancyIdentity(requiredRaw);
  let ascendancyMismatch = false;
  if (requiredKey.length > 0) {
    const activeNameKey = normalizeAscendancyIdentity(context.ascendancyName);
    const activeIdKey = normalizeAscendancyIdentity(context.ascendancyInternalId);
    ascendancyMismatch = activeNameKey !== requiredKey && activeIdKey !== requiredKey;
  }
  const missingNodeIds: number[] = [];
  for (const reqId of constraint.nodes) {
    if (!context.allocatedNodeIds.has(reqId)) {
      missingNodeIds.push(reqId);
    }
  }
  let variantMismatch = false;
  const vr = constraint.variantRequirement;
  if (vr !== undefined) {
    if (vr.effectId === undefined) {
      variantMismatch = true;
    } else {
      const parentAllocated = context.allocatedNodeIds.has(vr.nodeId);
      const activeEffectId = context.variantOverrides?.get(vr.nodeId);
      variantMismatch = !parentAllocated || activeEffectId !== vr.effectId;
    }
  }
  return {
    unlocked: !ascendancyMismatch && !variantMismatch && missingNodeIds.length === 0,
    ascendancyMismatch,
    ...(requiredRaw !== undefined && requiredRaw.length > 0
      ? { requiredAscendancy: requiredRaw }
      : {}),
    missingNodeIds,
    variantMismatch,
    ...(vr !== undefined ? { requiredVariant: vr } : {}),
  };
}

export function isNodeUnlocked(
  constraint: NodeUnlockConstraint | undefined,
  context: NodeUnlockContext,
): boolean {
  return evaluateNodeUnlockConstraint(constraint, context).unlocked;
}

export function collectLockedNodeIds(
  nodes: Iterable<{
    readonly id: number;
    readonly unlockConstraint?: NodeUnlockConstraint | undefined;
  }>,
  context: NodeUnlockContext,
): Set<number> {
  const locked = new Set<number>();
  for (const node of nodes) {
    if (
      node.unlockConstraint !== undefined &&
      !context.allocatedNodeIds.has(node.id) &&
      !isNodeUnlocked(node.unlockConstraint, context)
    ) {
      locked.add(node.id);
    }
  }
  return locked;
}

export function formatNodeUnlockConstraintError(
  nodeId: number,
  nodeName: string,
  check: NodeUnlockCheckResult,
  context: NodeUnlockContext,
  resolveNodeName?: (id: number) => string | undefined,
): string {
  const safeName = nodeName.replace(/[\r\n\u2028\u2029]+/g, " ").trim() || String(nodeId);
  const parts: string[] = [];
  if (check.ascendancyMismatch && check.requiredAscendancy !== undefined) {
    const curAsc = context.ascendancyName?.trim() || context.ascendancyInternalId?.trim() || "None";
    parts.push(`requires ascendancy '${check.requiredAscendancy}' (current: '${curAsc}')`);
  }
  if (check.variantMismatch && check.requiredVariant !== undefined) {
    const vr = check.requiredVariant;
    const parentNm = resolveNodeName?.(vr.nodeId)
      ?.replace(/[\r\n\u2028\u2029]+/g, " ")
      .trim();
    const parentLabel =
      parentNm !== undefined && parentNm.length > 0
        ? `${vr.nodeId} (${parentNm})`
        : String(vr.nodeId);
    if (vr.effectId === undefined) {
      parts.push(`requires selecting a variant on node ${parentLabel} (placeholder node)`);
    } else {
      const parentAlloc = context.allocatedNodeIds.has(vr.nodeId);
      const activeEff = context.variantOverrides?.get(vr.nodeId);
      parts.push(
        `requires variantRequirement node ${parentLabel} with effectId ${vr.effectId} (allocated=${parentAlloc}, activeEffectId=${activeEff ?? "none"})`,
      );
    }
  }
  if (check.missingNodeIds.length > 0) {
    const labels = check.missingNodeIds.map((id) => {
      const nm = resolveNodeName?.(id)
        ?.replace(/[\r\n\u2028\u2029]+/g, " ")
        .trim();
      return nm !== undefined && nm.length > 0 ? `${id} (${nm})` : String(id);
    });
    parts.push(`missing prerequisite node(s) [${labels.join(", ")}]`);
  }
  const detail = parts.length > 0 ? parts.join("; ") : "unlockConstraint not satisfied";
  return `Node ${nodeId} (${safeName}) is locked by unlockConstraint: ${detail}.`;
}
