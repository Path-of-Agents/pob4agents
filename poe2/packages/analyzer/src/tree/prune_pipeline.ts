// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readOptionalNumber, readStringOr } from "@pob4agents/core";
import {
  collectEntwinedRealitiesJumpableIds,
  hasEntwinedRealitiesAllocated,
} from "@pob4agents/game-data";
import { callEvalNodePaths } from "@pob4agents/lua-bridge";
import {
  DEFAULT_PRUNE_EVAL_CAP,
  enumeratePrunableBranches,
  extractRedTextMechanicTags,
  findLoadBearingBridgeNodes,
  type PrunableBranch,
  prioritizePruneBranches,
  rankEvaluatedPruneBranches,
  type TreeGraph,
} from "@pob4agents/solvers";
import type { AllocatedTreeResult } from "../inspect_tree_skills.js";
import type { AnalyzerWorker } from "../worker_adapter.js";
import type { SocketOccupancySummary } from "./plan_helpers.js";

export interface PruneBranchInventory {
  readonly alternateStartNodeIds: ReadonlySet<number> | undefined;
  readonly lockedBridgeNodeIds: ReadonlySet<number>;
  readonly prunableAll: readonly PrunableBranch[];
  readonly activeWeaponSet?: 1 | 2 | 3 | undefined;
  readonly inactiveWeaponSetNodeModes?: ReadonlyMap<number, 1 | 2 | 3> | undefined;
}

export interface PreparePruneInventoryOptions {
  readonly graph: TreeGraph;
  readonly treeState: Pick<AllocatedTreeResult, "allocatedNodes" | "alternateClassStartNodes"> & {
    readonly weaponSetState?: Readonly<Record<string, unknown>> | undefined;
  };
  readonly characterLevel: number;
  readonly socketOcc: SocketOccupancySummary;
  readonly protectedNodeIds?: ReadonlySet<number> | undefined;
  readonly independentRootIds?: ReadonlySet<number> | undefined;
  readonly maxClusterSize: number;
  readonly includeOccupiedSockets?: boolean | undefined;
  readonly includeLongOccupiedSocketDetours?: boolean | undefined;
}

function normalizeWeaponSetNumber(raw: unknown): 1 | 2 | 3 | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const n = Math.trunc(raw);
    if (n === 1 || n === 2 || n === 3) {
      return n;
    }
  }
  return undefined;
}

function extractInactiveWeaponSetContext(wsState: Readonly<Record<string, unknown>> | undefined): {
  readonly activeWeaponSet: 1 | 2 | 3;
  readonly inactiveWeaponSetNodeModes: ReadonlyMap<number, 1 | 2 | 3>;
} | null {
  if (wsState === undefined) {
    return null;
  }
  const activeWs: 1 | 2 | 3 =
    normalizeWeaponSetNumber(wsState.activeWeaponSet) ??
    (wsState.useSecondWeaponSet === true ? 2 : 1);
  const rawModes = isRecord(wsState.nodeModes) ? wsState.nodeModes : undefined;
  if (rawModes === undefined) {
    return null;
  }
  const inactive = new Map<number, 1 | 2 | 3>();
  for (const [k, v] of Object.entries(rawModes)) {
    if (!/^\d+$/.test(k)) continue;
    const mode = normalizeWeaponSetNumber(v);
    if (mode !== undefined && mode !== activeWs) {
      inactive.set(Number.parseInt(k, 10), mode);
    }
  }
  return { activeWeaponSet: activeWs, inactiveWeaponSetNodeModes: inactive };
}

/**
 * Single source of truth for enumerating prunable branches & load-bearing bridges (`LOCKED_BRIDGE`)
 * shared by both `tree plan` and `tree prune`.
 */
export function preparePruneBranchInventory(
  opts: PreparePruneInventoryOptions,
): PruneBranchInventory {
  const alternateStartNodeIds =
    opts.treeState.alternateClassStartNodes !== undefined &&
    opts.treeState.alternateClassStartNodes.length > 0
      ? new Set<number>(opts.treeState.alternateClassStartNodes)
      : undefined;

  const lockedBridgeNodeIds = findLoadBearingBridgeNodes({
    graph: opts.graph,
    allocatedIds: opts.treeState.allocatedNodes,
    alternateStartNodeIds,
    occupiedSocketIds: opts.socketOcc.occupiedSocketIds,
    splitPersonalitySocketIds: opts.socketOcc.splitPersonalitySocketIds,
    protectedNodeIds: opts.protectedNodeIds,
  });

  let effectiveIndependentRootIds = opts.independentRootIds;
  if (
    hasEntwinedRealitiesAllocated(opts.treeState.allocatedNodes, (id) => opts.graph.nodes.get(id))
  ) {
    const allocKeystones = new Set<number>();
    for (const id of opts.treeState.allocatedNodes) {
      const nd = opts.graph.nodes.get(id);
      if (nd !== undefined && nd.kind === "keystone" && !nd.isAscendancy) {
        allocKeystones.add(id);
      }
    }
    if (allocKeystones.size > 0) {
      const jumpable = collectEntwinedRealitiesJumpableIds(
        opts.graph.nodes.values(),
        allocKeystones,
        opts.graph.entwinedRealitiesRadius,
      );
      const merged = new Set<number>(opts.independentRootIds ?? []);
      for (const id of opts.treeState.allocatedNodes) {
        if (jumpable.has(id)) {
          merged.add(id);
        }
      }
      if (merged.size > 0) {
        effectiveIndependentRootIds = merged;
      }
    }
  }

  const prunableAll = enumeratePrunableBranches({
    graph: opts.graph,
    allocatedIds: opts.treeState.allocatedNodes,
    characterLevel: opts.characterLevel,
    occupiedSocketIds: opts.socketOcc.occupiedSocketIds,
    splitPersonalitySocketIds: opts.socketOcc.splitPersonalitySocketIds,
    emptySocketIds: opts.socketOcc.emptySocketIds,
    protectedNodeIds: opts.protectedNodeIds,
    independentRootIds: effectiveIndependentRootIds,
    ...(alternateStartNodeIds !== undefined ? { alternateStartNodeIds } : {}),
    maxClusterSize: opts.maxClusterSize,
    ...(opts.includeOccupiedSockets === true ? { includeOccupiedSockets: true } : {}),
    includeLongOccupiedSocketDetours: opts.includeLongOccupiedSocketDetours ?? true,
  });

  const wsCtx = extractInactiveWeaponSetContext(opts.treeState.weaponSetState);

  return {
    alternateStartNodeIds,
    lockedBridgeNodeIds,
    prunableAll,
    ...(wsCtx !== null
      ? {
          activeWeaponSet: wsCtx.activeWeaponSet,
          inactiveWeaponSetNodeModes: wsCtx.inactiveWeaponSetNodeModes,
        }
      : {}),
  };
}

export interface RedTextPruneProtectionContext {
  readonly activeRedTextTags: ReadonlySet<string>;
  readonly redTextProtectedNodeIds: ReadonlySet<number>;
  readonly degraded: boolean;
  readonly warnings: readonly string[];
}

function sanitizeProbeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .trim()
    .slice(0, 160);
}

function collectRedTextSignalsFromProbe(
  probe: Readonly<Record<string, unknown>>,
  lines: string[],
  nodeIds: Set<number>,
): void {
  const pushRecordLines = (raw: unknown, checkNodeId: boolean): void => {
    if (!Array.isArray(raw)) return;
    for (const entry of raw) {
      if (!isRecord(entry) || entry.inWeaponSetActive === false) continue;
      const line = readStringOr(entry, "line").trim();
      if (line.length > 0) lines.push(line);
      if (checkNodeId) {
        const nid = readOptionalNumber(entry, "nodeId");
        if (nid !== undefined && nid > 0) nodeIds.add(Math.trunc(nid));
      }
    }
  };
  pushRecordLines(probe.items, false);
  pushRecordLines(probe.passives, true);
  if (Array.isArray(probe.unsimulatedSkills)) {
    for (const sk of probe.unsimulatedSkills) {
      if (!isRecord(sk)) continue;
      const reason = readStringOr(sk, "reason").trim();
      const skillName = readStringOr(sk, "skillName").trim();
      if (reason.length > 0) lines.push(reason);
      if (skillName.length > 0) lines.push(skillName);
    }
  }
  if (Array.isArray(probe.foxIdolUnsimulated)) {
    for (const fox of probe.foxIdolUnsimulated) {
      if (!isRecord(fox) || !Array.isArray(fox.bondedLines)) continue;
      for (const bl of fox.bondedLines) {
        if (typeof bl === "string" && bl.trim().length > 0) lines.push(bl.trim());
      }
    }
  }
}

async function resolveActiveRedTextPruneContext(
  worker: AnalyzerWorker,
  explicitLines?: readonly string[] | undefined,
  explicitNodeIds?: ReadonlySet<number> | undefined,
): Promise<RedTextPruneProtectionContext> {
  const lines: string[] = [...(explicitLines ?? [])];
  const nodeIds = new Set<number>(explicitNodeIds ?? []);
  const warnings: string[] = [];
  let degraded = false;

  if (explicitLines === undefined) {
    try {
      const probe = await worker.call("red_text_probe", {}, 20_000);
      if (isRecord(probe)) {
        collectRedTextSignalsFromProbe(probe, lines, nodeIds);
      } else {
        degraded = true;
        warnings.push(
          "[red-text-prune-degraded] red_text_probe returned an invalid payload; active red-text/unsimulated mechanic protection could not be verified for prune candidates.",
        );
      }
    } catch (err) {
      degraded = true;
      const reason = sanitizeProbeError(err);
      warnings.push(
        `[red-text-prune-degraded] red_text_probe failed (${reason || "unknown error"}); active red-text/unsimulated mechanic protection could not be verified for prune candidates.`,
      );
    }
  }

  return {
    activeRedTextTags: extractRedTextMechanicTags(lines),
    redTextProtectedNodeIds: nodeIds,
    degraded,
    warnings,
  };
}

export interface EvaluatePruneBranchesLiveOptions {
  readonly graph: TreeGraph;
  readonly inventory: PruneBranchInventory;
  readonly socketOcc: SocketOccupancySummary;
  readonly requiredPruneKeys?: ReadonlySet<string> | undefined;
  readonly limit: number;
  readonly evalCap?: number | undefined;
  readonly activeRedTextLines?: readonly string[] | undefined;
  readonly redTextProtectedNodeIds?: ReadonlySet<number> | undefined;
  readonly zeroDeltaProtectedMechanicTags?: ReadonlySet<string> | undefined;
}

/**
 * Shared live evaluation & guardrail ranking pipeline for both `tree plan` and `tree prune`.
 */
export async function evaluatePruneBranchesLive(
  worker: AnalyzerWorker,
  opts: EvaluatePruneBranchesLiveOptions,
) {
  let activeWeaponSet = opts.inventory.activeWeaponSet;
  let inactiveWeaponSetNodeModes = opts.inventory.inactiveWeaponSetNodeModes;
  let weaponSetProtectionDegraded = false;
  const wsWarnings: string[] = [];

  if (inactiveWeaponSetNodeModes === undefined) {
    try {
      const wsPayload = await worker.call("get_weapon_set_state", {});
      const wsCtx = isRecord(wsPayload) ? extractInactiveWeaponSetContext(wsPayload) : null;
      if (wsCtx !== null) {
        activeWeaponSet = wsCtx.activeWeaponSet;
        inactiveWeaponSetNodeModes = wsCtx.inactiveWeaponSetNodeModes;
      } else {
        weaponSetProtectionDegraded = true;
        wsWarnings.push(
          "[weapon-set-prune-degraded] get_weapon_set_state returned a payload without nodeModes; active vs inactive Weapon Set ownership could not be verified — safe prune is fail-closed.",
        );
      }
    } catch (err) {
      weaponSetProtectionDegraded = true;
      const reason = sanitizeProbeError(err);
      wsWarnings.push(
        `[weapon-set-prune-degraded] get_weapon_set_state failed (${reason || "unknown error"}); active vs inactive Weapon Set ownership could not be verified — safe prune is fail-closed.`,
      );
    }
  }

  const inactiveWsBranches: PrunableBranch[] = [];
  const activeBranches: PrunableBranch[] = [];
  if (
    !weaponSetProtectionDegraded &&
    inactiveWeaponSetNodeModes !== undefined &&
    inactiveWeaponSetNodeModes.size > 0
  ) {
    for (const br of opts.inventory.prunableAll) {
      if (br.nodeIds.some((id) => inactiveWeaponSetNodeModes.has(id))) {
        inactiveWsBranches.push(br);
      } else {
        activeBranches.push(br);
      }
    }
  } else {
    activeBranches.push(...opts.inventory.prunableAll);
  }

  const prunePool = prioritizePruneBranches(
    activeBranches,
    opts.evalCap ?? DEFAULT_PRUNE_EVAL_CAP,
    opts.requiredPruneKeys,
  );
  const redTextCtx = await resolveActiveRedTextPruneContext(
    worker,
    opts.activeRedTextLines,
    opts.redTextProtectedNodeIds,
  );
  const pruneEval = await callEvalNodePaths(
    worker,
    {
      candidates: prunePool.map((br) => ({ key: br.key, mode: "remove", nodeIds: br.nodeIds })),
    },
    60_000,
  );
  const evalResultsByKey = new Map<
    string,
    {
      readonly outputStats?: Readonly<Record<string, number>> | undefined;
      readonly error?: string | undefined;
    }
  >(pruneEval.results.map((r) => [r.key, r]));
  for (const br of inactiveWsBranches) {
    if (!evalResultsByKey.has(br.key)) {
      evalResultsByKey.set(br.key, { outputStats: pruneEval.baseStats });
    }
  }
  const pruneRanked = rankEvaluatedPruneBranches({
    branches: [...prunePool, ...inactiveWsBranches],
    baseStats: pruneEval.baseStats,
    evalResultsByKey,
    limit: opts.limit,
    graph: opts.graph,
    lockedBridgeNodeIds: opts.inventory.lockedBridgeNodeIds,
    occupiedUniqueSocketIds: opts.socketOcc.occupiedUniqueSocketIds,
    occupiedSocketNames: opts.socketOcc.occupiedSocketNames,
    activeRedTextTags: redTextCtx.activeRedTextTags,
    redTextProtectedNodeIds: redTextCtx.redTextProtectedNodeIds,
    ...(opts.zeroDeltaProtectedMechanicTags !== undefined &&
    opts.zeroDeltaProtectedMechanicTags.size > 0
      ? { zeroDeltaProtectedMechanicTags: opts.zeroDeltaProtectedMechanicTags }
      : {}),
    ...(activeWeaponSet !== undefined ? { activeWeaponSet } : {}),
    ...(inactiveWeaponSetNodeModes !== undefined ? { inactiveWeaponSetNodeModes } : {}),
    ...(weaponSetProtectionDegraded ? { weaponSetProtectionDegraded: true } : {}),
  });
  return {
    prunePool,
    pruneEval,
    pruneRanked,
    pruneWarnings: [...redTextCtx.warnings, ...wsWarnings],
    redTextProtectionDegraded: redTextCtx.degraded,
    weaponSetProtectionDegraded,
  };
}
