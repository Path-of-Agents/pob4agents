// SPDX-License-Identifier: GPL-3.0-only
import {
  applyTreeSpecsToBuildXml,
  computeTreeDisconnectedFixup,
  enforceSlotRedTextGate,
  ensureCodeAndXml,
  ensureSlotRedTextGate,
  evaluateRedTextGate,
  exportBuildFromWorker,
  loadOfflineRoutingTree,
  markSlotRedTextProbeDegraded,
  type OfflineRoutingTree,
  parseBuildInfoFromXml,
  recordSlotRedTextAck,
  refreshSlotRedTextGate,
  resolveOfflineGraphForClass,
  stampRedTextGateDecision,
} from "@pob4agents/analyzer";
import { buildTreeDisconnectedWsContext, extractActiveSpecNodeIds } from "@pob4agents/build-import";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
  xmlToShareCode,
} from "@pob4agents/core";
import { normalizeAscendancyIdentity, validateBuildXml } from "@pob4agents/game-data";
import { cleanPointsRecord, normalizeSlotName, pushUndoEntry } from "@pob4agents/lua-bridge";
import {
  MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS,
  MAX_WEAPON_SET_POINTS,
  type RedTextGateSummary,
  type TreeApplySpecEntry,
  TreeApplySpecEntrySchema,
} from "@pob4agents/schema";
import { validateTreeRoute } from "@pob4agents/solvers";
import type { DaemonRpcHost } from "../types.js";
import { requireBridgePool } from "./engine.js";
import { readNumList } from "./tree_prune_live.js";
import { slotHistoryEntry, wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

const DEGRADED_FALLBACK_RED_TEXT_GATE: RedTextGateSummary = {
  required: false,
  coreCount: 0,
  gateKey: null,
};

function parseSpecsFromRpcParams(params: Readonly<Record<string, unknown>>): TreeApplySpecEntry[] {
  if (Array.isArray(params.specs) && params.specs.length > 0) {
    const specs: TreeApplySpecEntry[] = [];
    for (const item of params.specs) {
      const checked = TreeApplySpecEntrySchema.safeParse(item);
      if (!checked.success) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Invalid tree_apply spec entry: ${checked.error.issues[0]?.message ?? "schema mismatch"}.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      specs.push(checked.data);
    }
    return specs;
  }

  const shared = readNumList(params, "shared");
  if (shared.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "tree_apply requires either non-empty `shared` node IDs or `specs` array.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const ws1 = readNumList(params, "ws1");
  const ws2 = readNumList(params, "ws2");
  const ws3 = readNumList(params, "ws3");
  const specTitle = readNonBlankString(params, "specTitle");
  const classId = readOptionalNumber(params, "classId");
  const ascendClassId = readOptionalNumber(params, "ascendClassId");
  const ascendancyInternalId = readNonBlankString(params, "ascendancyInternalId");
  return [
    {
      ...(specTitle !== undefined ? { title: specTitle } : {}),
      ...(classId !== undefined ? { classId: Math.trunc(classId) } : {}),
      ...(ascendClassId !== undefined ? { ascendClassId: Math.trunc(ascendClassId) } : {}),
      ...(ascendancyInternalId !== undefined ? { ascendancyInternalId } : {}),
      shared,
      ws1,
      ws2,
      ws3,
    },
  ];
}

function resolveSpecAscendancyForValidation(
  tree: OfflineRoutingTree,
  sp: TreeApplySpecEntry,
  baseInfo: Readonly<Record<string, unknown>>,
): string | undefined {
  if (sp.ascendancyInternalId !== undefined && sp.ascendancyInternalId.trim().length > 0) {
    const key = normalizeAscendancyIdentity(sp.ascendancyInternalId);
    const byInternal = tree.classSpecs.find(
      (cs) =>
        cs.ascendId > 0 &&
        (normalizeAscendancyIdentity(cs.ascendancyName) === key ||
          normalizeAscendancyIdentity(cs.ascendancyInternalId) === key),
    );
    if (byInternal !== undefined) return byInternal.ascendancyName;
  }

  const baseClassName = typeof baseInfo.className === "string" ? baseInfo.className.trim() : "";
  const baseClassEntry =
    baseClassName.length > 0
      ? tree.classSpecs.find(
          (cs) => cs.ascendId === 0 && cs.className.toLowerCase() === baseClassName.toLowerCase(),
        )
      : undefined;
  const effectiveClassId = sp.classId ?? baseClassEntry?.classId;

  if (sp.ascendClassId !== undefined) {
    if (sp.ascendClassId === 0) return undefined;
    const byId = tree.classSpecs.find(
      (cs) =>
        cs.ascendId === sp.ascendClassId &&
        (effectiveClassId === undefined || cs.classId === effectiveClassId),
    );
    if (byId !== undefined) return byId.ascendancyName;
  }

  if (
    sp.classId !== undefined &&
    baseClassEntry !== undefined &&
    sp.classId !== baseClassEntry.classId
  ) {
    return undefined;
  }

  const baseAsc =
    typeof baseInfo.ascendClassName === "string" ? baseInfo.ascendClassName.trim() : "";
  return baseAsc.length > 0 && baseAsc.toLowerCase() !== "none" ? baseAsc : undefined;
}

const MANIFOLD_MASTER_NODE_ID = 50042;

function hasManifoldMasterInSpec(tree: OfflineRoutingTree, ids: readonly number[]): boolean {
  for (const id of ids) {
    if (id === MANIFOLD_MASTER_NODE_ID) {
      return true;
    }
    const nd = tree.graph.nodes.get(id);
    if (nd?.isAscendancy === true && nd.name.trim().toLowerCase() === "manifold master") {
      return true;
    }
  }
  return false;
}

function resolveSpecClassNameForValidation(
  tree: OfflineRoutingTree,
  sp: TreeApplySpecEntry,
  baseInfo: Readonly<Record<string, unknown>>,
): string | undefined {
  if (sp.classId !== undefined) {
    const byId = tree.classSpecs.find((cs) => cs.ascendId === 0 && cs.classId === sp.classId);
    if (byId !== undefined) return byId.className;
  }
  const baseClassName = typeof baseInfo.className === "string" ? baseInfo.className.trim() : "";
  return baseClassName.length > 0 && baseClassName.toLowerCase() !== "unknown"
    ? baseClassName
    : undefined;
}

function validateSpecsBeforeApply(params: {
  readonly tree: OfflineRoutingTree;
  readonly specs: readonly TreeApplySpecEntry[];
  readonly baseInfo: Readonly<Record<string, unknown>>;
  readonly explicitWsCap: number | undefined;
}): void {
  const { tree } = params;

  for (let i = 0; i < params.specs.length; i += 1) {
    const sp = params.specs[i];
    if (sp === undefined) continue;
    const className = resolveSpecClassNameForValidation(tree, sp, params.baseInfo);
    const ascName = resolveSpecAscendancyForValidation(tree, sp, params.baseInfo);
    const graph = resolveOfflineGraphForClass(tree, { className, ascendClassName: ascName });
    const ws3NonEmpty = (sp.ws3?.length ?? 0) > 0;
    const hasManifoldMaster = hasManifoldMasterInSpec(tree, sp.shared);
    if (ws3NonEmpty && !hasManifoldMaster) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Spec #${i + 1}${sp.title ? ` (${sp.title})` : ""} uses Weapon Set 3 (ws3) without Manifold Master (#50042) allocated in shared.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const inferredCap =
      params.explicitWsCap ??
      (hasManifoldMaster ? MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS : MAX_WEAPON_SET_POINTS);
    const rootsInShared = sp.shared.filter((id) => {
      const nd = graph.nodes.get(id);
      return nd !== undefined && (nd.isClassStart || nd.isAscendancyStart);
    });
    const classStarts = sp.classId !== undefined ? (tree.classStartById.get(sp.classId) ?? []) : [];
    const rootIds =
      rootsInShared.length > 0
        ? rootsInShared
        : classStarts.length > 0
          ? classStarts
          : [...graph.classStartIds];
    const val = validateTreeRoute({
      graph,
      rootIds,
      ascendancyName: ascName,
      shared: sp.shared,
      ws1: sp.ws1,
      ws2: sp.ws2,
      ws3: sp.ws3,
      wsCap: inferredCap,
    });
    if (!val.valid) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Spec #${i + 1}${sp.title ? ` (${sp.title})` : ""} failed pre-apply tree validation (droppedIfLoaded=[${val.droppedIfLoaded.slice(0, 10).join(",")}], conflicts=${val.conflicts.length}, ineligible=${val.ineligible.length}, overCap=${val.overCap.length}).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
}

export async function handleTreeApplyRpc(
  host: DaemonRpcHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(readNonBlankString(params, "target"));
  const specs = parseSpecsFromRpcParams(params);
  const specIndex = readOptionalNumber(params, "specIndex");
  const createSpec = readOptionalBoolean(params, "createSpec") === true;
  const activeSpec = readOptionalNumber(params, "activeSpec");
  const explicitWsCap = readOptionalNumber(params, "wsCap");
  const useEngineTree = readOptionalBoolean(params, "useEngineTree") === true;
  const apply = readOptionalBoolean(params, "apply") === true;
  const force = readOptionalBoolean(params, "force") === true;
  const ack = readNonBlankString(params, "red_text_ack");
  const autonomous = readOptionalBoolean(params, "autonomous") === true;

  const rec = host.requireLoadedSlot(target);
  const pool = requireBridgePool(host);

  return pool.runOnSlot(target, async (client) => {
    await host.ensureSlotRehydrated(target, client);
    const worker = wrapBridgeClientAsAnalyzerWorker(client, rec, host.engineDir, () =>
      host.persistSlotsRecovery(),
    );
    const gateRev = rec.rev;
    const gate = await ensureSlotRedTextGate(rec, worker);
    const decision = enforceSlotRedTextGate(rec, gate, { ack, autonomous, expectedRev: gateRev });

    const exported = await exportBuildFromWorker(client, {
      includeXml: true,
      fallbackCodeOrXml: rec.committedCode ?? "",
    });
    const sourceXml =
      exported.xml !== undefined && exported.xml.length > 0
        ? exported.xml
        : ensureCodeAndXml(exported.code).xml;
    const baseInfo = parseBuildInfoFromXml(sourceXml);

    let routingTree: OfflineRoutingTree | null = null;
    if (!force) {
      routingTree = loadOfflineRoutingTree({
        assetsDir: host.assetsDir,
        engineDir: host.engineDir,
        runtimeDir: host.runtimeDir,
        env: host.getEnv(),
        preferBundled: !useEngineTree,
      });
      validateSpecsBeforeApply({ tree: routingTree, specs, baseInfo, explicitWsCap });
    } else {
      try {
        routingTree = loadOfflineRoutingTree({
          assetsDir: host.assetsDir,
          engineDir: host.engineDir,
          runtimeDir: host.runtimeDir,
          env: host.getEnv(),
          preferBundled: !useEngineTree,
        });
      } catch {
        routingTree = null;
      }
    }

    const ignoreStartNodeIds =
      routingTree !== null
        ? new Set<number>([
            ...routingTree.graph.classStartIds,
            ...routingTree.graph.ascendancyStartIds,
          ])
        : undefined;

    const applied = applyTreeSpecsToBuildXml(sourceXml, {
      specs,
      ...(specIndex !== undefined ? { specIndex: Math.trunc(specIndex) } : {}),
      createSpec,
      ...(activeSpec !== undefined ? { activeSpec: Math.trunc(activeSpec) } : {}),
      ...(ignoreStartNodeIds !== undefined ? { ignoreStartNodeIds } : {}),
    });

    if (!applied.changed) {
      throw new AppError(
        "POE2-NO-OP",
        "NoOp",
        "Requested tree allocation already matches the target build spec(s) (POE2-NO-OP).",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    if (!apply) {
      const payload = {
        ok: true,
        game: GAME_ID,
        mode: "tree-apply",
        target,
        applied: false,
        dryRun: true,
        updatedSpecCount: applied.updatedSpecCount,
        addedSpecCount: applied.addedSpecCount,
        addedNodeIds: applied.addedNodeIds,
        removedNodeIds: applied.removedNodeIds,
        activeSpecIndex: applied.activeSpecIndex,
        rev: rec.rev,
      };
      return stampRedTextGateDecision(payload, decision);
    }

    validateBuildXml(applied.xml, { expectedGame: "poe2", sourceHint: "tree_apply" });
    const nextCode = xmlToShareCode(applied.xml);

    // Downstream engine-first ordering: commit slot memory/history ONLY after engine import succeeds.
    await client.call("import_code", { code: nextCode, mode: "replace" }, 35_000);
    const freshInfo = await client.call("get_build_info", {}).catch(() => ({}));
    const treeState = await client.call("get_tree_state", {}).catch(() => null);
    const mergedBuildInfo: Record<string, unknown> = {
      ...parseBuildInfoFromXml(applied.xml),
      ...freshInfo,
    };

    const warnings: string[] = [];
    let droppedNodeIds: readonly number[] = [];
    const expectedActive = new Set<number>(extractActiveSpecNodeIds(applied.xml));
    if (expectedActive.size > 0 && treeState !== null && Array.isArray(treeState.allocatedNodes)) {
      const allocated = treeState.allocatedNodes
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
        .map((n) => Math.trunc(n));
      const allocSet = new Set<number>(allocated);
      const dropped = [...expectedActive].filter((id) => !allocSet.has(id)).sort((a, b) => a - b);
      const disc = computeTreeDisconnectedFixup(
        expectedActive,
        allocated,
        buildTreeDisconnectedWsContext(applied.xml, dropped),
      );
      if (disc !== null) {
        warnings.push(disc.warning);
        droppedNodeIds = disc.droppedNodeIds;
      }
    }

    let committedCode = nextCode;
    if (droppedNodeIds.length > 0) {
      const reExported = await client.call("export_code", {}).catch(() => null);
      if (
        reExported !== null &&
        typeof reExported.code === "string" &&
        reExported.code.length > 0
      ) {
        committedCode = reExported.code;
      }
    }

    const beforeCode = exported.code.length > 0 ? exported.code : rec.committedCode;
    const prevEntry = slotHistoryEntry(rec, beforeCode);
    if (prevEntry !== null) {
      pushUndoEntry(rec, prevEntry);
    } else {
      rec.redoStack.length = 0;
    }
    rec.committedCode = committedCode;
    rec.buildInfo = mergedBuildInfo;
    rec.pendingRehydrate = false;
    rec.rev += 1;
    rec.lastLoadSnapshot = undefined;
    client.recordLoadedBuild(committedCode, mergedBuildInfo);
    host.persistSlotsRecovery();

    recordSlotRedTextAck(rec, gate, ack);
    const nextGate = await refreshSlotRedTextGate(rec, worker).catch(() => {
      markSlotRedTextProbeDegraded(rec);
      return null;
    });

    const payload: Record<string, unknown> = {
      ok: true,
      game: GAME_ID,
      mode: "tree-apply",
      target,
      applied: true,
      dryRun: false,
      updatedSpecCount: applied.updatedSpecCount,
      addedSpecCount: applied.addedSpecCount,
      addedNodeIds: applied.addedNodeIds,
      removedNodeIds: applied.removedNodeIds,
      activeSpecIndex: applied.activeSpecIndex,
      points: cleanPointsRecord(mergedBuildInfo.points),
      ...(droppedNodeIds.length > 0 ? { droppedNodeIds } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      rev: rec.rev,
      undoDepth: rec.undoStack.length,
      redoDepth: rec.redoStack.length,
    };
    const postDecision = evaluateRedTextGate(rec, nextGate ?? DEGRADED_FALLBACK_RED_TEXT_GATE, {
      ack,
      autonomous,
      expectedRev: rec.rev,
    });
    return stampRedTextGateDecision(payload, postDecision);
  });
}
