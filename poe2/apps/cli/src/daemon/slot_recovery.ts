// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { isRecord } from "@pob4agents/core";
import type { BridgeClient } from "@pob4agents/lua-bridge";
import { atomicWriteJson, ensureWritableDir, readJsonRecord } from "@pob4agents/platform";
import { resolveDaemonStatePath } from "./runtime.js";
import type { DaemonSlotRecord } from "./types.js";

export const SLOT_RECOVERY_FILENAME = "slots_recovery.json" as const;

export interface SlotRecoveryOwner {
  readonly pid?: number | undefined;
  readonly token?: string | undefined;
}

export interface SlotRecoveryEntry {
  readonly committedCode: string;
  readonly sourceLabel: string | null;
  readonly rev: number;
  readonly updatedAt: string;
  readonly buildInfo?: Record<string, unknown> | null | undefined;
}

export function resolveSlotRecoveryPath(runtimeDir: string): string {
  return path.join(path.resolve(runtimeDir), SLOT_RECOVERY_FILENAME);
}

export function readSlotRecoveryFile(runtimeDir: string): Record<string, SlotRecoveryEntry> {
  const filePath = resolveSlotRecoveryPath(runtimeDir);
  const raw = readJsonRecord(filePath);
  if (raw === null) {
    return {};
  }
  const source = isRecord(raw.slots) ? raw.slots : raw;
  const out: Record<string, SlotRecoveryEntry> = {};
  for (const [slotName, entry] of Object.entries(source)) {
    if (!isRecord(entry)) {
      continue;
    }
    const committedCode = typeof entry.committedCode === "string" ? entry.committedCode.trim() : "";
    if (committedCode.length === 0) {
      continue;
    }
    const sourceLabel = typeof entry.sourceLabel === "string" ? entry.sourceLabel : null;
    const rev =
      typeof entry.rev === "number" && Number.isFinite(entry.rev) && entry.rev >= 0
        ? Math.trunc(entry.rev)
        : 1;
    const updatedAt =
      typeof entry.updatedAt === "string" && entry.updatedAt.length > 0
        ? entry.updatedAt
        : new Date().toISOString();
    const buildInfo = isRecord(entry.buildInfo) ? { ...entry.buildInfo } : null;
    out[slotName] = { committedCode, sourceLabel, rev, updatedAt, buildInfo };
  }
  return out;
}

export function removeSlotRecoveryFile(runtimeDir: string): void {
  const filePath = resolveSlotRecoveryPath(runtimeDir);
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Best-effort cleanup.
  }
}

/**
 * Remove `slots_recovery.json` only when no successor daemon has taken ownership of
 * `daemon_poe2.json` or `slots_recovery.json`. Prevents a slow-teardown dying daemon
 * (or a delayed `stopDaemon` cleanup) from deleting a live successor's recovery file.
 */
export function removeSlotRecoveryFileIfOwned(runtimeDir: string, owner?: SlotRecoveryOwner): void {
  const filePath = resolveSlotRecoveryPath(runtimeDir);
  if (!fs.existsSync(filePath)) {
    return;
  }
  if (owner !== undefined && (owner.pid !== undefined || owner.token !== undefined)) {
    const state = readJsonRecord(resolveDaemonStatePath(runtimeDir));
    if (state !== null) {
      if (owner.pid !== undefined && typeof state.pid === "number" && state.pid !== owner.pid) {
        return;
      }
      if (
        owner.token !== undefined &&
        typeof state.token === "string" &&
        state.token !== owner.token
      ) {
        return;
      }
    }
    const raw = readJsonRecord(filePath);
    if (raw !== null) {
      if (
        owner.token !== undefined &&
        typeof raw.ownerToken === "string" &&
        raw.ownerToken.length > 0 &&
        raw.ownerToken !== owner.token
      ) {
        return;
      }
      if (
        owner.pid !== undefined &&
        typeof raw.ownerPid === "number" &&
        raw.ownerPid !== owner.pid
      ) {
        return;
      }
    }
  }
  removeSlotRecoveryFile(runtimeDir);
}

export function persistSlotsToRecoveryFile(
  runtimeDir: string,
  slots: ReadonlyMap<string, DaemonSlotRecord>,
  owner?: SlotRecoveryOwner,
): void {
  const payloadSlots: Record<string, SlotRecoveryEntry> = {};
  const nowIso = new Date().toISOString();
  for (const [slotName, rec] of slots.entries()) {
    if (rec.ephemeral === true) {
      continue;
    }
    if (rec.committedCode !== null && rec.committedCode.trim().length > 0) {
      payloadSlots[slotName] = {
        committedCode: rec.committedCode,
        sourceLabel: rec.sourceLabel,
        rev: rec.rev,
        updatedAt: nowIso,
        buildInfo: rec.buildInfo !== null ? { ...rec.buildInfo } : null,
      };
    }
  }
  if (Object.keys(payloadSlots).length === 0) {
    removeSlotRecoveryFileIfOwned(runtimeDir, owner);
    return;
  }
  try {
    const rtDir = ensureWritableDir(runtimeDir, { checkWrite: false });
    atomicWriteJson(
      resolveSlotRecoveryPath(rtDir),
      {
        version: 1,
        ...(owner?.pid !== undefined ? { ownerPid: owner.pid } : {}),
        ...(owner?.token !== undefined ? { ownerToken: owner.token } : {}),
        slots: payloadSlots,
      },
      { mode: 0o600 },
    );
  } catch {
    // Best-effort crash recovery journal; never fail primary RPC on read-only runtimeDir.
  }
}

export function restoreSlotsFromRecoveryFile(
  runtimeDir: string,
  slots: Map<string, DaemonSlotRecord>,
): number {
  const recovered = readSlotRecoveryFile(runtimeDir);
  let count = 0;
  for (const [slotName, entry] of Object.entries(recovered)) {
    const existing = slots.get(slotName);
    if (existing !== undefined) {
      existing.committedCode = entry.committedCode;
      existing.sourceLabel = entry.sourceLabel;
      existing.buildInfo = entry.buildInfo ?? null;
      existing.rev = entry.rev;
      existing.pendingRehydrate = true;
    } else {
      slots.set(slotName, {
        slotName,
        committedCode: entry.committedCode,
        sourceLabel: entry.sourceLabel,
        buildInfo: entry.buildInfo ?? null,
        rev: entry.rev,
        undoStack: [],
        redoStack: [],
        pendingRehydrate: true,
      });
    }
    count += 1;
  }
  return count;
}

export function buildSlotStatusSnapshot(
  rec: DaemonSlotRecord,
  client: BridgeClient | undefined,
): Record<string, unknown> {
  const alive = client?.isAlive() ?? false;
  const hasLoadedBuild = rec.committedCode !== null || client?.hasLoadedBuild === true;
  const buildInfo = rec.buildInfo ?? client?.buildInfo ?? null;
  const hello =
    client !== undefined && Object.keys(client.getHelloInfo()).length > 0
      ? client.getHelloInfo()
      : null;

  return {
    alive,
    hasLoadedBuild,
    buildInfo,
    hello,
    rev: rec.rev,
    undoDepth: rec.undoStack.length,
    redoDepth: rec.redoStack.length,
    ...(rec.sourceLabel !== null ? { sourceLabel: rec.sourceLabel } : {}),
    ...(rec.redTextGate !== undefined && rec.redTextGate.rev === rec.rev
      ? { redTextGate: rec.redTextGate.summary }
      : {}),
    ...(rec.ackedGateKey !== undefined ? { ackedGateKey: rec.ackedGateKey } : {}),
  };
}

export async function rehydrateSlotClientIfNeeded(
  rec: DaemonSlotRecord | undefined,
  client: BridgeClient,
): Promise<void> {
  if (rec === undefined || rec.committedCode === null) {
    return;
  }
  if (rec.pendingRehydrate !== true && client.hasLoadedBuild) {
    return;
  }
  if (!client.hasLoadedBuild) {
    await client.call("import_code", { code: rec.committedCode, mode: "replace" });
    const info = await client.call("get_build_info", {}).catch(() => rec.buildInfo);
    if (isRecord(info)) {
      rec.buildInfo = info;
    }
    client.recordLoadedBuild(rec.committedCode, rec.buildInfo ?? undefined);
  }
  rec.pendingRehydrate = false;
}
