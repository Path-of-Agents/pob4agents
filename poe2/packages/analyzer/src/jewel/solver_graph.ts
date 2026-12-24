// SPDX-License-Identifier: GPL-3.0-only
import { isTruthyEnv, POB2_ENV_KEYS } from "@pob4agents/core";
import {
  findEntwinedRealitiesNativeStats,
  resolveEntwinedRealitiesRadius,
} from "@pob4agents/game-data";
import { resolveSwitchableNodeFields, type TreeNodeSwitchContext } from "@pob4agents/lua-bridge";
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
  switchContext?: TreeNodeSwitchContext | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): { readonly graph: TreeGraph; readonly nodes: readonly TreeNode[] } {
  const nodes: TreeNode[] = [];
  for (const tn of topology.nodes.values()) {
    const eff =
      switchContext !== undefined && tn.isSwitchable === true && tn.classOptions !== undefined
        ? resolveSwitchableNodeFields(tn, switchContext)
        : null;
    const effName = eff !== null ? eff.name : tn.name;
    const effStats = eff !== null ? eff.stats : tn.stats;
    const effAscName = eff !== null ? eff.ascendancyName : (tn.ascendancyName ?? "");
    const keepNameZh = eff === null || !eff.switched || effName === tn.name;
    nodes.push({
      id: tn.nodeId,
      name: effName,
      ...(keepNameZh && tn.nameZh !== undefined && tn.nameZh.trim().length > 0
        ? { nameZh: tn.nameZh.trim() }
        : {}),
      x: tn.x,
      y: tn.y,
      kind: passiveKind(tn),
      isAscendancy: tn.isAscendancy || effAscName.length > 0,
      ...(effAscName.length > 0 ? { ascendancyName: effAscName } : {}),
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
      stats: effStats,
      neighbors: tn.neighbors,
      ...(tn.unlockConstraint !== undefined ? { unlockConstraint: tn.unlockConstraint } : {}),
    });
  }
  const entwinedRadius = resolveEntwinedRealitiesRadius({
    treeVersion: topology.treeVersion,
    jewelRadii: topology.jewelRadii,
    previewDisabled: isTruthyEnv(env[POB2_ENV_KEYS.DISABLE_ENTWINED_REALITIES_SHIELD]),
    nativeStats: findEntwinedRealitiesNativeStats(topology.nodes),
  }).radius;
  return { graph: buildTreeGraph(nodes, goldRespecPrices, entwinedRadius), nodes };
}
