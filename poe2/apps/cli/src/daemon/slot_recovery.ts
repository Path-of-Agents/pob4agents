// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { isRecord } from "@pob4agents/core";
import { type EngineClient, normalizeSlotName } from "@pob4agents/lua-bridge";
import { atomicWriteJson, ensureWritableDir, readJsonRecord } from "@pob4agents/updater";
import type { DaemonSlotRecord } from "./types.js";

export const SLOT_RECOVERY_FILENAME = "slots_recovery.json" as const;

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

function normalizeRecoveredSlotKey(rawKey: string): string | null {
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "__proto__" || lower === "constructor" || lower === "prototype") {
    return null;
  }
  try {
    return normalizeSlotName(trimmed);
  } catch {
    return null;
  }
}

export function readSlotRecoveryFile(runtimeDir: string): Record<string, SlotRecoveryEntry> {
  const filePath = resolveSlotRecoveryPath(runtimeDir);
  const raw = readJsonRecord(filePath);
  if (raw === null) {
    return {};
  }
  const source = isRecord(raw.slots) ? raw.slots : raw;
  const out = new Map<string, SlotRecoveryEntry>();
  for (const [rawSlotName, entry] of Object.entries(source)) {
    const slotName = normalizeRecoveredSlotKey(rawSlotName);
    if (slotName === null || !isRecord(entry)) {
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
    out.set(slotName, { committedCode, sourceLabel, rev, updatedAt, buildInfo });
  }
  return Object.fromEntries(out);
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

export function persistSlotsToRecoveryFile(
  runtimeDir: string,
  slots: ReadonlyMap<string, DaemonSlotRecord>,
): void {
  const payloadEntries = new Map<string, SlotRecoveryEntry>();
  const nowIso = new Date().toISOString();
  for (const [rawSlotName, rec] of slots.entries()) {
    const slotName = normalizeRecoveredSlotKey(rawSlotName);
    if (slotName !== null && rec.committedCode !== null && rec.committedCode.trim().length > 0) {
      payloadEntries.set(slotName, {
        committedCode: rec.committedCode,
        sourceLabel: rec.sourceLabel,
        rev: rec.rev,
        updatedAt: nowIso,
        buildInfo: rec.buildInfo !== null ? { ...rec.buildInfo } : null,
      });
    }
  }
  if (payloadEntries.size === 0) {
    removeSlotRecoveryFile(runtimeDir);
    return;
  }
  try {
    const rtDir = ensureWritableDir(runtimeDir, { checkWrite: false });
    atomicWriteJson(
      resolveSlotRecoveryPath(rtDir),
      { version: 1, slots: Object.fromEntries(payloadEntries) },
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
  for (const [rawSlotName, entry] of Object.entries(recovered)) {
    const slotName = normalizeRecoveredSlotKey(rawSlotName);
    if (slotName === null) {
      continue;
    }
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
  client: EngineClient | undefined,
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
  client: EngineClient,
): Promise<void> {
  if (rec === undefined || rec.pendingRehydrate !== true || rec.committedCode === null) {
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
