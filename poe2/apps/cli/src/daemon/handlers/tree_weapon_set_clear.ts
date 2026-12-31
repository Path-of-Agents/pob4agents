// SPDX-License-Identifier: GPL-3.0-only
import {
  enforceSlotRedTextGate,
  ensureCodeAndXml,
  ensureSlotRedTextGate,
  evaluateRedTextGate,
  exportBuildFromWorker,
  markSlotRedTextProbeDegraded,
  parseBuildInfoFromXml,
  recordSlotRedTextAck,
  refreshSlotRedTextGate,
  stampRedTextGateDecision,
  stripWeaponSetFromBuildXml,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, GAME_ID, xmlToShareCode } from "@pob4agents/core";
import { validateBuildXml } from "@pob4agents/game-data";
import { cleanPointsRecord, normalizeSlotName, pushUndoEntry } from "@pob4agents/lua-bridge";
import type { DaemonRpcParsedParams, RedTextGateSummary } from "@pob4agents/schema";
import type { DaemonRpcHost } from "../types.js";
import { requireBridgePool } from "./engine.js";
import { slotHistoryEntry, wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

const DEGRADED_FALLBACK_RED_TEXT_GATE: RedTextGateSummary = {
  required: false,
  coreCount: 0,
  gateKey: null,
};

function nonBlank(val: string | null | undefined): string | undefined {
  return typeof val === "string" && val.trim().length > 0 ? val : undefined;
}

export async function handleTreeWeaponSetClearRpc(
  host: DaemonRpcHost,
  params: Readonly<DaemonRpcParsedParams<"tree_optimize">>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(nonBlank(params.target));
  const weaponSet = params.weaponSet;
  if (weaponSet === undefined || weaponSet === null) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "weaponSet must be 1, 2, or 3.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  const apply = params.apply === true;
  const ack = nonBlank(params.red_text_ack);
  const autonomous = params.autonomous === true;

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

    const stripped = stripWeaponSetFromBuildXml(sourceXml, weaponSet);
    if (!stripped.changed) {
      throw new AppError(
        "POE2-NO-OP",
        "NoOp",
        `Weapon Set ${weaponSet} has no allocated passive nodes to clear (POE2-NO-OP).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    if (!apply) {
      const payload = {
        ok: true,
        game: GAME_ID,
        mode: "weapon-set-clear",
        target,
        weaponSet,
        applied: false,
        dryRun: true,
        removedNodeCount: stripped.removedNodeIds.length,
        removedNodeIds: stripped.removedNodeIds,
        removedAttributeOverrideIds: stripped.removedAttributeOverrideIds,
        removedSocketNodeIds: stripped.removedSocketNodeIds,
        rev: rec.rev,
      };
      return stampRedTextGateDecision(payload, decision);
    }

    validateBuildXml(stripped.xml, { expectedGame: "poe2", sourceHint: "tree_weapon_set_clear" });
    const nextCode = xmlToShareCode(stripped.xml);

    // Downstream engine-first ordering: never mutate slot memory or undo stack before import succeeds.
    await client.call("import_code", { code: nextCode, mode: "replace" }, 35_000);
    const freshInfo = await client.call("get_build_info", {}).catch(() => ({}));
    const mergedBuildInfo: Record<string, unknown> = {
      ...parseBuildInfoFromXml(stripped.xml),
      ...freshInfo,
    };

    const beforeCode = exported.code.length > 0 ? exported.code : rec.committedCode;
    const prevEntry = slotHistoryEntry(rec, beforeCode);
    if (prevEntry !== null) {
      pushUndoEntry(rec, prevEntry);
    } else {
      rec.redoStack.length = 0;
    }
    rec.committedCode = nextCode;
    rec.buildInfo = mergedBuildInfo;
    rec.pendingRehydrate = false;
    rec.rev += 1;
    rec.lastLoadSnapshot = undefined;
    client.recordLoadedBuild(nextCode, mergedBuildInfo);
    host.persistSlotsRecovery();

    recordSlotRedTextAck(rec, gate, ack);
    const nextGate = await refreshSlotRedTextGate(rec, worker).catch(() => {
      markSlotRedTextProbeDegraded(rec);
      return null;
    });

    const payload = {
      ok: true,
      game: GAME_ID,
      mode: "weapon-set-clear",
      target,
      weaponSet,
      applied: true,
      dryRun: false,
      removedNodeCount: stripped.removedNodeIds.length,
      removedNodeIds: stripped.removedNodeIds,
      removedAttributeOverrideIds: stripped.removedAttributeOverrideIds,
      removedSocketNodeIds: stripped.removedSocketNodeIds,
      points: cleanPointsRecord(mergedBuildInfo.points),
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
