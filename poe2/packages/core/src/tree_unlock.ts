// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, ownValue, readStringOr } from "./guards.js";
import { resolvePoe2ClassOrAscendancyEn } from "./i18n/classes.js";

export interface NodeUnlockConstraint {
  readonly ascendancy?: string | undefined;
  readonly nodes: readonly number[];
}

export interface NodeUnlockContext {
  readonly ascendancyName?: string | undefined;
  readonly ascendancyInternalId?: string | undefined;
  readonly allocatedNodeIds: ReadonlySet<number>;
}

export interface NodeUnlockCheckResult {
  readonly unlocked: boolean;
  readonly ascendancyMismatch: boolean;
  readonly requiredAscendancy?: string | undefined;
  readonly missingNodeIds: readonly number[];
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
      let id: number | null = null;
      if (typeof item === "number" && Number.isInteger(item) && item > 0) {
        id = item;
      } else if (typeof item === "string" && /^\d+$/.test(item.trim())) {
        const parsed = Number.parseInt(item.trim(), 10);
        if (Number.isSafeInteger(parsed) && parsed > 0) {
          id = parsed;
        }
      }
      if (id !== null && !seen.has(id)) {
        seen.add(id);
        nodes.push(id);
      }
    }
  }
  if (ascendancy === undefined && nodes.length === 0) {
    return undefined;
  }
  return {
    ...(ascendancy !== undefined ? { ascendancy } : {}),
    nodes,
  };
}

export function evaluateNodeUnlockConstraint(
  constraint: NodeUnlockConstraint | undefined,
  context: NodeUnlockContext,
): NodeUnlockCheckResult {
  if (constraint === undefined) {
    return { unlocked: true, ascendancyMismatch: false, missingNodeIds: [] };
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
  return {
    unlocked: !ascendancyMismatch && missingNodeIds.length === 0,
    ascendancyMismatch,
    ...(requiredRaw !== undefined && requiredRaw.length > 0
      ? { requiredAscendancy: requiredRaw }
      : {}),
    missingNodeIds,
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
