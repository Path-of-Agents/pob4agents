// SPDX-License-Identifier: GPL-3.0-only
import {
  appendRedTextGateWarningIfNeeded,
  ensureCodeAndXml,
  ensureSlotRedTextGate,
  exportBuildFromWorker,
  markSlotRedTextProbeDegraded,
  parseBuildInfoFromXml,
  parseWeaponSetIndex,
  refreshSlotRedTextGate,
  stripWeaponSetFromBuildXml,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
  validateBuildXml,
  xmlToShareCode,
} from "@pob4agents/core";
import { cleanPointsRecord, normalizeSlotName, pushUndoEntry } from "@pob4agents/lua-bridge";
import type { DaemonRpcHost } from "../types.js";
import { requireBridgePool } from "./engine.js";
import { slotHistoryEntry, wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

export async function handleTreeWeaponSetClearRpc(
  host: DaemonRpcHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(readNonBlankString(params, "target"));
  const rawWsNum = readOptionalNumber(params, "weaponSet");
  const rawWsStr = rawWsNum !== undefined ? String(Math.trunc(rawWsNum)) : "";
  const weaponSet = parseWeaponSetIndex(rawWsStr, "weaponSet");
  const apply = readOptionalBoolean(params, "apply") === true;
  const ack = readNonBlankString(params, "red_text_ack");

  const rec = host.requireLoadedSlot(target);
  const pool = requireBridgePool(host);

  return pool.runOnSlot(target, async (client) => {
    await host.ensureSlotRehydrated(target, client);
    const worker = wrapBridgeClientAsAnalyzerWorker(client, rec, host.engineDir, () =>
      host.persistSlotsRecovery(),
    );
    const gateRev = rec.rev;
    const gate = await ensureSlotRedTextGate(rec, worker);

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
      return appendRedTextGateWarningIfNeeded(rec, gate, ack, payload, gateRev);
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

    const prevEntry = slotHistoryEntry(rec);
    if (prevEntry !== null) {
      pushUndoEntry(rec, prevEntry);
    }
    rec.committedCode = nextCode;
    rec.buildInfo = mergedBuildInfo;
    rec.pendingRehydrate = false;
    rec.rev += 1;
    host.persistSlotsRecovery();

    await refreshSlotRedTextGate(rec, worker).catch(() => markSlotRedTextProbeDegraded(rec));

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
    return appendRedTextGateWarningIfNeeded(rec, gate, ack, payload, gateRev);
  });
}
