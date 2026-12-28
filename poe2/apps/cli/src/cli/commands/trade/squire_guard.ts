// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray } from "@pob4agents/core";
import {
  extractAllocatedNodeIdsFromTree,
  hasSquireBuildSignal,
  hasSquireSignalInPayloads,
  isSquireSkillGemIdentity,
} from "@pob4agents/game-data";

/**
 * Pure check across already-fetched daemon `skills`/`tree`/`items`/`audit` responses
 * for whether the active build uses Knight `Esteemed Mentor` (`Summon Squire`) or
 * carries a `[Squire]` ItemSet.
 */
export function hasSquireInDaemonTradeResponses(input: {
  readonly skillsRes?: unknown;
  readonly treeRes?: unknown;
  readonly itemsRes?: unknown;
  readonly auditRes?: unknown;
}): boolean {
  for (const res of [input.skillsRes, input.itemsRes, input.auditRes]) {
    if (isRecord(res) && isRecord(res.squire) && res.squire.present === true) {
      return true;
    }
  }
  const allocatedNodes = isRecord(input.treeRes)
    ? extractAllocatedNodeIdsFromTree(input.treeRes)
    : undefined;
  const skillGroups =
    isRecord(input.skillsRes) && isUnknownArray(input.skillsRes.groups)
      ? input.skillsRes.groups
      : undefined;
  const itemSets =
    isRecord(input.itemsRes) && isUnknownArray(input.itemsRes.itemSets)
      ? input.itemsRes.itemSets
      : undefined;
  const squireItemSets =
    isRecord(input.itemsRes) && isUnknownArray(input.itemsRes.squireItemSets)
      ? input.itemsRes.squireItemSets
      : undefined;
  return hasSquireSignalInPayloads({
    allocatedNodes,
    skillGroups,
    itemSets,
    squireItemSets,
  });
}

/**
 * Pure offline check for `trade shopping-list --build-file <json>` documents (zero RPCs).
 * Detects Summon Squire via parsed gems, optional XML, explicit squire summary, or
 * allocatedNodes / skillGroups / itemSets / squireItemSets fields.
 */
export function hasSquireInOfflineBuildDoc(
  doc: Readonly<Record<string, unknown>>,
  gems: ReadonlyArray<{ readonly name: string }>,
): boolean {
  if (gems.some((g) => isSquireSkillGemIdentity({ name: g.name }))) {
    return true;
  }
  if (isRecord(doc.squire) && doc.squire.present === true) {
    return true;
  }
  if (typeof doc.xml === "string" && doc.xml.includes("<") && hasSquireBuildSignal(doc.xml)) {
    return true;
  }
  const allocatedNodes = extractAllocatedNodeIdsFromTree(doc);
  const skillGroups = isUnknownArray(doc.skillGroups)
    ? doc.skillGroups
    : isUnknownArray(doc.groups)
      ? doc.groups
      : undefined;
  const itemSets = isUnknownArray(doc.itemSets) ? doc.itemSets : undefined;
  const squireItemSets = isUnknownArray(doc.squireItemSets) ? doc.squireItemSets : undefined;
  return hasSquireSignalInPayloads({
    allocatedNodes: allocatedNodes.length > 0 ? allocatedNodes : undefined,
    skillGroups,
    itemSets,
    squireItemSets,
  });
}
