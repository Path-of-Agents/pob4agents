// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  createBridgeClientWorkerAdapter,
  type SlotHistoryAdapter,
} from "@pob4agents/analyzer";
import { type BridgeClient, pushUndoEntry } from "@pob4agents/lua-bridge";
import type { DaemonSlotRecord, SlotSnapshotEntry } from "../types.js";

/**
 * Run a trial that must leave the slot's revision as it found it. Call it
 * inside the slot lock, so a load queued behind the trial is never rolled
 * back to an older revision.
 */
export async function runKeepingRev<T>(rec: DaemonSlotRecord, fn: () => Promise<T>): Promise<T> {
  const revBefore = rec.rev;
  try {
    return await fn();
  } finally {
    rec.rev = revBefore;
  }
}

/** The slot's current build as a history entry, or `code` with the slot's label and info. */
export function slotHistoryEntry(
  rec: DaemonSlotRecord,
  code: string | null = rec.committedCode,
): SlotSnapshotEntry | null {
  if (code === null) {
    return null;
  }
  return {
    code,
    sourceLabel: rec.sourceLabel,
    buildInfo: rec.buildInfo !== null ? { ...rec.buildInfo } : null,
  };
}

export function createSlotHistoryBridge(
  rec: DaemonSlotRecord,
  onMutated?: () => void,
  onCommittedCode?: (afterCode: string) => void,
): SlotHistoryAdapter {
  return {
    slotName: rec.slotName,
    recordCommit(beforeCode, afterCode) {
      const replaced = slotHistoryEntry(rec, beforeCode ?? rec.committedCode);
      const changed = (replaced?.code ?? null) !== afterCode;
      if (changed) {
        if (replaced !== null) {
          pushUndoEntry(rec, replaced);
        } else {
          rec.redoStack.length = 0;
        }
        rec.rev += 1;
        rec.lastLoadSnapshot = undefined;
      }
      rec.committedCode = afterCode ?? rec.committedCode;
      if (afterCode !== null && afterCode.length > 0) {
        onCommittedCode?.(afterCode);
      }
      if (changed) {
        onMutated?.();
      }
    },
    getDepths() {
      return {
        undoDepth: rec.undoStack.length,
        redoDepth: rec.redoStack.length,
      };
    },
    getRevision() {
      return rec.rev;
    },
  };
}

export function wrapBridgeClientAsAnalyzerWorker(
  client: BridgeClient,
  rec: DaemonSlotRecord,
  engineDir: string,
  onMutated?: () => void,
): AnalyzerWorker {
  return createBridgeClientWorkerAdapter(client, {
    engineDir,
    slotHistory: createSlotHistoryBridge(rec, onMutated, (afterCode) => {
      client.recordLoadedBuild(afterCode, rec.buildInfo ?? undefined);
    }),
  });
}
