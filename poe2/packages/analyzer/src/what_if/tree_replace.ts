// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, xmlToShareCode } from "@pob4agents/core";
import { validateBuildXml } from "@pob4agents/game-data";
import type { SnapshotWorker } from "@pob4agents/lua-bridge";
import { ensureCodeAndXml, exportBuildFromWorker } from "../bridge_adapter.js";
import { loadOfflineRoutingTree } from "../tree/offline_graph.js";
import { applyTreeSpecsToBuildXml } from "../xml_tree_spec.js";
import type { InternalOpOutcome } from "./equip_op.js";

const MANIFOLD_MASTER_NODE_ID = 50042;

export interface WhatIfTreeReplaceSpec {
  readonly shared: readonly number[];
  readonly ws1?: readonly number[] | undefined;
  readonly ws2?: readonly number[] | undefined;
  readonly ws3?: readonly number[] | undefined;
}

/**
 * Atomic single-spec `Shared + WS1/WS2/WS3` tree replacement inside a `REPLACES_BUILD`
 * full-XML CoW snapshot (dry-run restores `beforeCode` via `import_code` + `verifyBuildRestored`).
 */
export async function applyTreeReplaceOp(
  worker: SnapshotWorker,
  replaceSpec: WhatIfTreeReplaceSpec,
): Promise<InternalOpOutcome> {
  const exported = await exportBuildFromWorker(worker, {
    includeXml: true,
    fallbackCodeOrXml: worker.lastGoodCode ?? "",
  });
  const sourceXml =
    exported.xml !== undefined && exported.xml.length > 0
      ? exported.xml
      : ensureCodeAndXml(exported.code).xml;

  if (
    replaceSpec.ws3 !== undefined &&
    replaceSpec.ws3.length > 0 &&
    !replaceSpec.shared.includes(MANIFOLD_MASTER_NODE_ID)
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "tree.replace with non-empty ws3 requires Manifold Master (#50042) in shared.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  let ignoreStartNodeIds: ReadonlySet<number> | undefined;
  try {
    const routingTree = loadOfflineRoutingTree({ preferBundled: true });
    ignoreStartNodeIds = new Set<number>([
      ...routingTree.graph.classStartIds,
      ...routingTree.graph.ascendancyStartIds,
    ]);
  } catch {
    ignoreStartNodeIds = undefined;
  }

  const applied = applyTreeSpecsToBuildXml(sourceXml, {
    specs: [
      {
        shared: replaceSpec.shared,
        ...(replaceSpec.ws1 !== undefined ? { ws1: replaceSpec.ws1 } : {}),
        ...(replaceSpec.ws2 !== undefined ? { ws2: replaceSpec.ws2 } : {}),
        ...(replaceSpec.ws3 !== undefined ? { ws3: replaceSpec.ws3 } : {}),
      },
    ],
    ...(ignoreStartNodeIds !== undefined ? { ignoreStartNodeIds } : {}),
  });

  if (!applied.changed) {
    return {
      changed: false,
      noOpReason:
        "tree.replace matches the active spec's current Shared/WS1/WS2/WS3 nodes (POE2-NO-OP).",
      op: {
        op: "tree_replace",
        applied: false,
        noOp: true,
        detail: "active tree spec unchanged",
      },
    };
  }

  validateBuildXml(applied.xml, { expectedGame: "poe2", sourceHint: "what_if_tree_replace" });
  const nextCode = xmlToShareCode(applied.xml);
  await worker.call("import_code", { code: nextCode, mode: "replace" }, 35_000);

  return {
    changed: true,
    op: {
      op: "tree_replace",
      applied: true,
      noOp: false,
      detail: `shared=${replaceSpec.shared.length} ws1=${replaceSpec.ws1?.length ?? 0} ws2=${replaceSpec.ws2?.length ?? 0} ws3=${replaceSpec.ws3?.length ?? 0} (+${applied.addedNodeIds.length}/-${applied.removedNodeIds.length})`,
    },
  };
}
