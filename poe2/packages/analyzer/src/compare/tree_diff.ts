// SPDX-License-Identifier: GPL-3.0-only
import {
  estimateRespecCost,
  loadGoldRespecPrices,
  loadTreeNodeCatalog,
  type RespecCostEstimate,
  type TreeNodeMeta,
} from "@pob4agents/lua-bridge";
import type { NodeAllocMode } from "@pob4agents/schema";
import { parseActiveTreeSpecFromXml } from "../xml_utils.js";

export interface TreeNodeDiffEntry {
  readonly id: number;
  readonly name: string | null;
  readonly displayName: string;
  readonly isAscendancy: boolean | null;
  readonly allocMode: NodeAllocMode;
}

export interface AllocModeChangeEntry {
  readonly id: number;
  readonly name: string | null;
  readonly displayName: string;
  readonly beforeMode: NodeAllocMode;
  readonly afterMode: NodeAllocMode;
}

export interface WeaponSetDiffSection {
  readonly removed: readonly TreeNodeDiffEntry[];
  readonly added: readonly TreeNodeDiffEntry[];
  readonly beforeCount: number;
  readonly afterCount: number;
}

export interface WeaponSetsDiff {
  readonly set1: WeaponSetDiffSection;
  readonly set2: WeaponSetDiffSection;
  readonly set3: WeaponSetDiffSection;
  readonly allocModeChanges: readonly AllocModeChangeEntry[];
}

export interface TreeDiffReport {
  readonly treeVersionBefore: string | null;
  readonly treeVersionAfter: string | null;
  readonly nodeCatalogAvailable: boolean;
  readonly beforeNodeCount: number;
  readonly afterNodeCount: number;
  readonly removedCount: number;
  readonly addedCount: number;
  readonly removedNodes: readonly TreeNodeDiffEntry[];
  readonly addedNodes: readonly TreeNodeDiffEntry[];
  readonly weaponSets: WeaponSetsDiff;
  readonly respecCost: RespecCostEstimate;
}

export interface ComputeTreeDiffOptions {
  readonly engineDir?: string | undefined;
  readonly charLevel?: number | undefined;
  readonly catalog?: ReadonlyMap<number, TreeNodeMeta> | null | undefined;
  readonly goldPrices?: ReadonlyMap<number, number> | null | undefined;
}

function allocModeOf(
  nodeId: number,
  ws1: ReadonlySet<number>,
  ws2: ReadonlySet<number>,
  ws3: ReadonlySet<number>,
): NodeAllocMode {
  if (ws1.has(nodeId)) {
    return 1;
  }
  if (ws2.has(nodeId)) {
    return 2;
  }
  if (ws3.has(nodeId)) {
    return 3;
  }
  return 0;
}

function isStartNode(nodeId: number, catalog: ReadonlyMap<number, TreeNodeMeta> | null): boolean {
  const meta = catalog?.get(nodeId);
  return meta !== undefined && (meta.isClassStart || meta.isAscendancyStart);
}

function makeNodeEntry(
  nodeId: number,
  allocMode: NodeAllocMode,
  catalog: ReadonlyMap<number, TreeNodeMeta> | null,
): TreeNodeDiffEntry {
  const meta = catalog?.get(nodeId);
  const name = meta !== undefined && meta.name.length > 0 ? meta.name : null;
  const isAscendancy = meta !== undefined ? meta.isAscendancy : null;
  return {
    id: nodeId,
    name,
    displayName: name ?? `Node ${nodeId}`,
    isAscendancy,
    allocMode,
  };
}

function setDiffSorted(a: ReadonlySet<number>, b: ReadonlySet<number>): number[] {
  const out: number[] = [];
  for (const val of a) {
    if (!b.has(val)) {
      out.push(val);
    }
  }
  out.sort((x, y) => x - y);
  return out;
}

export function computeTreeDiff(
  beforeXml: string,
  afterXml: string,
  options: ComputeTreeDiffOptions = {},
): TreeDiffReport {
  const before = parseActiveTreeSpecFromXml(beforeXml);
  const after = parseActiveTreeSpecFromXml(afterXml);

  const treeVer = before.treeVersion ?? after.treeVersion ?? undefined;
  const catalog =
    options.catalog !== undefined
      ? options.catalog
      : options.engineDir !== undefined
        ? loadTreeNodeCatalog(options.engineDir, treeVer)
        : null;
  const catalogOk = catalog !== null && catalog.size > 0;
  const goldPrices =
    options.goldPrices !== undefined
      ? options.goldPrices
      : options.engineDir !== undefined
        ? loadGoldRespecPrices(options.engineDir)
        : null;

  const removedIds = setDiffSorted(before.nodes, after.nodes).filter(
    (nid) => !isStartNode(nid, catalog),
  );
  const addedIds = setDiffSorted(after.nodes, before.nodes).filter(
    (nid) => !isStartNode(nid, catalog),
  );

  const removedNodes = removedIds.map((nid) =>
    makeNodeEntry(nid, allocModeOf(nid, before.ws1, before.ws2, before.ws3), catalog),
  );
  const addedNodes = addedIds.map((nid) =>
    makeNodeEntry(nid, allocModeOf(nid, after.ws1, after.ws2, after.ws3), catalog),
  );

  const ws1Removed = setDiffSorted(before.ws1, after.ws1).map((nid) =>
    makeNodeEntry(nid, 1, catalog),
  );
  const ws1Added = setDiffSorted(after.ws1, before.ws1).map((nid) =>
    makeNodeEntry(nid, 1, catalog),
  );
  const ws2Removed = setDiffSorted(before.ws2, after.ws2).map((nid) =>
    makeNodeEntry(nid, 2, catalog),
  );
  const ws2Added = setDiffSorted(after.ws2, before.ws2).map((nid) =>
    makeNodeEntry(nid, 2, catalog),
  );
  const ws3Removed = setDiffSorted(before.ws3, after.ws3).map((nid) =>
    makeNodeEntry(nid, 3, catalog),
  );
  const ws3Added = setDiffSorted(after.ws3, before.ws3).map((nid) =>
    makeNodeEntry(nid, 3, catalog),
  );

  const sharedIds: number[] = [];
  for (const nid of before.nodes) {
    if (after.nodes.has(nid)) {
      sharedIds.push(nid);
    }
  }
  sharedIds.sort((a, b) => a - b);

  const allocModeChanges: AllocModeChangeEntry[] = [];
  for (const nid of sharedIds) {
    const beforeMode = allocModeOf(nid, before.ws1, before.ws2, before.ws3);
    const afterMode = allocModeOf(nid, after.ws1, after.ws2, after.ws3);
    if (beforeMode !== afterMode) {
      const meta = catalog?.get(nid);
      const name = meta !== undefined && meta.name.length > 0 ? meta.name : null;
      allocModeChanges.push({
        id: nid,
        name,
        displayName: name ?? `Node ${nid}`,
        beforeMode,
        afterMode,
      });
    }
  }

  const effLevel = options.charLevel ?? before.level ?? after.level;
  const respecCost = estimateRespecCost(removedIds, {
    catalog,
    goldPrices,
    level: effLevel,
  });

  return {
    treeVersionBefore: before.treeVersion,
    treeVersionAfter: after.treeVersion,
    nodeCatalogAvailable: catalogOk,
    beforeNodeCount: before.nodes.size,
    afterNodeCount: after.nodes.size,
    removedCount: removedNodes.length,
    addedCount: addedNodes.length,
    removedNodes,
    addedNodes,
    weaponSets: {
      set1: {
        removed: ws1Removed,
        added: ws1Added,
        beforeCount: before.ws1.size,
        afterCount: after.ws1.size,
      },
      set2: {
        removed: ws2Removed,
        added: ws2Added,
        beforeCount: before.ws2.size,
        afterCount: after.ws2.size,
      },
      set3: {
        removed: ws3Removed,
        added: ws3Added,
        beforeCount: before.ws3.size,
        afterCount: after.ws3.size,
      },
      allocModeChanges,
    },
    respecCost,
  };
}
