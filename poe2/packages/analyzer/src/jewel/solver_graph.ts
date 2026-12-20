// SPDX-License-Identifier: GPL-3.0-only
import {
  buildTreeGraph,
  type PassiveNodeKind,
  type TreeGraph,
  type TreeNode,
} from "@pob4agents/solvers";
import type { RuntimeTreeTopology, TopologyNode } from "./topology.js";

function passiveKind(node: TopologyNode): PassiveNodeKind {
  if (node.isClassStart) return "start";
  if (node.isAscendancyStart) return "ascendancyStart";
  if (node.isJewelSocket) return "jewel";
  if (node.isKeystone) return "keystone";
  if (node.isNotable) return "notable";
  if (node.isAscendancy) return "ascendancy";
  return "small";
}

/** The tree solvers' graph (respec cost, prune, wheels) over a discovered tree topology. */
export function topologyToTreeGraph(
  topology: RuntimeTreeTopology,
  goldRespecPrices: readonly number[] = [],
): { readonly graph: TreeGraph; readonly nodes: readonly TreeNode[] } {
  const nodes: TreeNode[] = [];
  for (const tn of topology.nodes.values()) {
    nodes.push({
      id: tn.nodeId,
      name: tn.name,
      ...(tn.nameZh !== undefined && tn.nameZh.trim().length > 0
        ? { nameZh: tn.nameZh.trim() }
        : {}),
      kind: passiveKind(tn),
      isAscendancy: tn.isAscendancy,
      ...(tn.ascendancyName !== undefined && tn.ascendancyName.length > 0
        ? { ascendancyName: tn.ascendancyName }
        : {}),
      isClassStart: tn.isClassStart,
      isAscendancyStart: tn.isAscendancyStart,
      isJewelSocket: tn.isJewelSocket,
      ...(tn.containJewelSocket === true ? { containJewelSocket: true } : {}),
      ...(tn.isMultipleChoice === true ? { isMultipleChoice: true } : {}),
      ...(tn.isMultipleChoiceOption === true ? { isMultipleChoiceOption: true } : {}),
      ...(tn.isMultipleChoiceVariant === true ? { isMultipleChoiceVariant: true } : {}),
      ...(tn.isBlighted === true ? { isBlighted: true } : {}),
      ...(tn.isMastery === true ? { isMastery: true } : {}),
      ...(tn.isFreeAllocate === true ? { isFreeAllocate: true } : {}),
      ...(tn.isQuestReward === true ? { isQuestReward: true } : {}),
      ...(tn.isOnlyWeaponSet === true ? { isOnlyWeaponSet: true } : {}),
      ...(tn.isHideConnection === true ? { isHideConnection: true } : {}),
      groupId: tn.groupId,
      stats: tn.stats,
      neighbors: tn.neighbors,
      ...(tn.unlockConstraint !== undefined ? { unlockConstraint: tn.unlockConstraint } : {}),
    });
  }
  return { graph: buildTreeGraph(nodes, goldRespecPrices), nodes };
}
