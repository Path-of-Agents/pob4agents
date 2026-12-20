// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, readStringOr } from "@pob4agents/core";
import {
  buildUnlockContextFromInfo,
  collectLockedNodeIds,
  evaluateNodeUnlockConstraint,
  formatNodeUnlockConstraintError,
  type NodeUnlockContext,
  normalizeAscendancyIdentity,
  parseVariantOverridesFromTreeState,
} from "@pob4agents/game-data";
import type { SnapshotWorker } from "@pob4agents/lua-bridge";
import type { TreeGraph } from "@pob4agents/solvers";
import {
  collectLockedTopologyNodeIds,
  discoverRuntimeTreeTopology,
  type RuntimeTreeTopology,
} from "../jewel/topology.js";
import { readNumberArray } from "../worker_adapter.js";

type TopologyCapableWorker = SnapshotWorker & { readonly engineDir?: string | undefined };

export interface ResolveLockedNodesOptions {
  readonly className?: string | undefined;
  readonly ascendancyName?: string | undefined;
  readonly ascendancyInternalId?: string | undefined;
  readonly allocatedNodeIds?: ReadonlySet<number> | undefined;
  readonly variantOverrides?: ReadonlyMap<number, number> | undefined;
  readonly treeVersion?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly topologyOverride?: RuntimeTreeTopology | undefined;
  readonly graphOverride?: TreeGraph | undefined;
}

async function readWorkerUnlockMeta(
  worker: TopologyCapableWorker,
  options: Pick<
    ResolveLockedNodesOptions,
    | "className"
    | "ascendancyName"
    | "ascendancyInternalId"
    | "allocatedNodeIds"
    | "variantOverrides"
    | "treeVersion"
  >,
): Promise<{
  readonly className: string;
  readonly ascendancyName: string;
  readonly ascendancyInternalId?: string | undefined;
  readonly allocatedNodeIds: ReadonlySet<number>;
  readonly variantOverrides?: ReadonlyMap<number, number> | undefined;
  readonly treeVersion?: string | undefined;
}> {
  let className = options.className ?? "";
  let ascendancyName = options.ascendancyName ?? "";
  let ascendancyInternalId = options.ascendancyInternalId;
  let treeVersion = options.treeVersion;
  if (
    options.className === undefined ||
    (options.ascendancyName === undefined && options.ascendancyInternalId === undefined) ||
    treeVersion === undefined
  ) {
    try {
      const info = await worker.call("get_build_info", {});
      if (options.className === undefined) {
        className = readStringOr(info, "className");
      }
      if (options.ascendancyName === undefined) {
        ascendancyName = readStringOr(info, "ascendClassName");
      }
      if (ascendancyInternalId === undefined) {
        ascendancyInternalId = readStringOr(info, "ascendClassInternalId") || undefined;
      }
      if (treeVersion === undefined) {
        treeVersion = readStringOr(info, "treeVersion") || undefined;
      }
    } catch {
      // Best-effort metadata read for minimal test mocks.
    }
  }
  let allocatedNodeIds = options.allocatedNodeIds;
  let variantOverrides = options.variantOverrides;
  if (allocatedNodeIds === undefined || variantOverrides === undefined) {
    try {
      const ts = await worker.call("get_tree_state", {});
      if (allocatedNodeIds === undefined) {
        allocatedNodeIds = new Set(readNumberArray(ts, "allocatedNodes").map((n) => Math.trunc(n)));
      }
      if (variantOverrides === undefined) {
        variantOverrides = parseVariantOverridesFromTreeState(ts);
      }
    } catch {
      if (allocatedNodeIds === undefined) {
        allocatedNodeIds = new Set<number>();
      }
    }
  }
  return {
    className,
    ascendancyName,
    ascendancyInternalId,
    allocatedNodeIds,
    variantOverrides,
    treeVersion,
  };
}

export async function resolveLockedNodeIdsForWorker(
  worker: TopologyCapableWorker,
  options: ResolveLockedNodesOptions = {},
): Promise<ReadonlySet<number>> {
  const canInspectTopology =
    options.topologyOverride !== undefined ||
    worker.getCaps().treeTopology === true ||
    (options.engineDir ?? worker.engineDir) !== undefined;
  if (options.graphOverride === undefined && !canInspectTopology) {
    return new Set<number>();
  }
  const meta = await readWorkerUnlockMeta(worker, options);
  const ctx = buildUnlockContextFromInfo({
    ascendancyName: meta.ascendancyName,
    ascendancyInternalId: meta.ascendancyInternalId,
    allocatedNodeIds: meta.allocatedNodeIds,
    variantOverrides: meta.variantOverrides,
  });
  if (options.graphOverride !== undefined) {
    return collectLockedNodeIds(options.graphOverride.nodes.values(), ctx);
  }
  try {
    const topology = await discoverRuntimeTreeTopology(worker, {
      topologyOverride: options.topologyOverride,
      engineDir: options.engineDir ?? worker.engineDir,
      treeVersion: meta.treeVersion,
      className: meta.className || undefined,
      ascendClassName: meta.ascendancyName || undefined,
    });
    return collectLockedTopologyNodeIds(topology, ctx);
  } catch {
    return new Set<number>();
  }
}

export interface WhatIfUnlockState {
  readonly topology: RuntimeTreeTopology;
  readonly ascendancyName: string;
  readonly ascendancyInternalId?: string | undefined;
  readonly variantOverrides?: ReadonlyMap<number, number> | undefined;
}

async function loadWhatIfUnlockState(
  worker: TopologyCapableWorker,
  knownVariantOverrides?: ReadonlyMap<number, number>,
): Promise<WhatIfUnlockState | null> {
  if (worker.getCaps().treeTopology !== true && worker.engineDir === undefined) {
    return null;
  }
  let className = "";
  let ascendancyName = "";
  let ascendancyInternalId: string | undefined;
  let treeVersion: string | undefined;
  try {
    const info = await worker.call("get_build_info", {});
    className = readStringOr(info, "className");
    ascendancyName = readStringOr(info, "ascendClassName");
    ascendancyInternalId = readStringOr(info, "ascendClassInternalId") || undefined;
    treeVersion = readStringOr(info, "treeVersion") || undefined;
  } catch {
    className = "";
    ascendancyName = "";
  }
  let variantOverrides = knownVariantOverrides;
  if (variantOverrides === undefined) {
    try {
      const ts = await worker.call("get_tree_state", {});
      variantOverrides = parseVariantOverridesFromTreeState(ts);
    } catch {
      variantOverrides = undefined;
    }
  }
  try {
    const topology = await discoverRuntimeTreeTopology(worker, {
      engineDir: worker.engineDir,
      treeVersion,
      className: className || undefined,
      ascendClassName: ascendancyName || undefined,
    });
    if (topology.nodes.size === 0) {
      return null;
    }
    return {
      topology,
      ascendancyName,
      ascendancyInternalId,
      ...(variantOverrides !== undefined ? { variantOverrides } : {}),
    };
  } catch {
    return null;
  }
}

export function assertNodeUnlockedAgainstState(
  state: WhatIfUnlockState,
  nodeId: number,
  allocatedNodeIds: ReadonlySet<number>,
): void {
  const node = state.topology.nodes.get(nodeId);
  if (node?.unlockConstraint === undefined || allocatedNodeIds.has(nodeId)) {
    return;
  }
  const ctx: NodeUnlockContext = {
    ascendancyName: state.ascendancyName,
    ascendancyInternalId: state.ascendancyInternalId,
    allocatedNodeIds,
    ...(state.variantOverrides !== undefined ? { variantOverrides: state.variantOverrides } : {}),
  };
  const check = evaluateNodeUnlockConstraint(node.unlockConstraint, ctx);
  if (!check.unlocked) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      formatNodeUnlockConstraintError(
        nodeId,
        node.name || String(nodeId),
        check,
        ctx,
        (id) => state.topology.nodes.get(id)?.name,
      ),
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
}

export async function assertSingleNodeUnlockedForWhatIf(
  worker: TopologyCapableWorker,
  nodeId: number,
  allocatedNodeIds: ReadonlySet<number>,
  variantOverrides?: ReadonlyMap<number, number>,
): Promise<void> {
  const state = await loadWhatIfUnlockState(worker, variantOverrides);
  if (state === null) {
    return;
  }
  assertNodeUnlockedAgainstState(state, nodeId, allocatedNodeIds);
}

function orderBatchIdsByPrerequisites(
  nodeIds: readonly number[],
  topology: RuntimeTreeTopology,
): number[] {
  const inBatch = new Set<number>(nodeIds);
  const visited = new Set<number>();
  const visiting = new Set<number>();
  const ordered: number[] = [];

  const visit = (id: number): void => {
    if (visited.has(id) || visiting.has(id)) {
      return;
    }
    visiting.add(id);
    const uc = topology.nodes.get(id)?.unlockConstraint;
    if (uc !== undefined) {
      for (const reqId of uc.nodes) {
        if (inBatch.has(reqId)) {
          visit(reqId);
        }
      }
      const vrNodeId = uc.variantRequirement?.nodeId;
      if (vrNodeId !== undefined && inBatch.has(vrNodeId)) {
        visit(vrNodeId);
      }
    }
    visiting.delete(id);
    visited.add(id);
    ordered.push(id);
  };

  for (const id of nodeIds) {
    visit(id);
  }
  return ordered;
}

export async function validateAndOrderBatchAddNodesForWhatIf(
  worker: TopologyCapableWorker,
  eligibleNodeIds: readonly number[],
  beforeAlloc: ReadonlySet<number>,
  variantOverrides?: ReadonlyMap<number, number>,
): Promise<{
  readonly orderedIds: readonly number[];
  readonly unlockState: WhatIfUnlockState | null;
}> {
  const state = await loadWhatIfUnlockState(worker, variantOverrides);
  if (state === null) {
    return { orderedIds: eligibleNodeIds, unlockState: null };
  }

  const activeNameKey = normalizeAscendancyIdentity(state.ascendancyName);
  const activeIdKey = normalizeAscendancyIdentity(state.ascendancyInternalId);
  const effectiveAlloc = new Set<number>(beforeAlloc);
  for (const id of eligibleNodeIds) {
    const nd = state.topology.nodes.get(id);
    const ndAscKey = normalizeAscendancyIdentity(nd?.ascendancyName);
    if (ndAscKey.length === 0 || ndAscKey === activeNameKey || ndAscKey === activeIdKey) {
      effectiveAlloc.add(id);
    }
  }

  for (const id of eligibleNodeIds) {
    const nd = state.topology.nodes.get(id);
    if (nd?.unlockConstraint === undefined || beforeAlloc.has(id)) {
      continue;
    }
    const ctx: NodeUnlockContext = {
      ascendancyName: state.ascendancyName,
      ascendancyInternalId: state.ascendancyInternalId,
      allocatedNodeIds: effectiveAlloc,
      ...(state.variantOverrides !== undefined ? { variantOverrides: state.variantOverrides } : {}),
    };
    const check = evaluateNodeUnlockConstraint(nd.unlockConstraint, ctx);
    if (!check.unlocked) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        formatNodeUnlockConstraintError(
          id,
          nd.name || String(id),
          check,
          ctx,
          (reqId) => state.topology.nodes.get(reqId)?.name,
        ),
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }

  return {
    orderedIds: orderBatchIdsByPrerequisites(eligibleNodeIds, state.topology),
    unlockState: state,
  };
}
