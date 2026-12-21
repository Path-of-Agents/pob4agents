// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import { xmlToShareCode } from "@pob4agents/core";
import { DERIVED_CACHE_STAT_KEYS, withCowSnapshot } from "@pob4agents/lua-bridge";
import type {
  ExtremeCloneRemovalDelta,
  ExtremeHygieneReport,
  ExtremeInjectAllocateSpec,
  ExtremeMissingUniqueMetadata,
} from "@pob4agents/schema";
import {
  applyInjectAllocatesToXml,
  inspectXmlHygiene,
  type ParsedXmlHygieneSummary,
  POE2_ASCENDANCY_LOCK_RULES,
  POE2_POOL_EXCLUSION_RULES,
  parseInjectAllocatesSpecs,
} from "@pob4agents/solvers";
import { exportBuildFromWorker } from "../bridge_adapter.js";
import { type AnalyzerWorker, readFiniteNumber, readRecord, roundTo } from "../worker_adapter.js";

export interface ExtremeP0Result {
  readonly baseXml: string;
  readonly shadowXml: string;
  readonly sourceSha256Before: string;
  readonly parsed: ParsedXmlHygieneSummary;
  readonly injectedSpecs: readonly ExtremeInjectAllocateSpec[];
  readonly reportDraft: ExtremeHygieneReport;
}

export function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function readMainDps(statsPayload: Readonly<Record<string, unknown>>): number {
  const stats = readRecord(statsPayload, "stats");
  const source = Object.keys(stats).length > 0 ? stats : statsPayload;
  return readFiniteNumber(source, "CombinedDPS", 0) || readFiniteNumber(source, "TotalDPS", 0);
}

function readMainEhp(statsPayload: Readonly<Record<string, unknown>>): number {
  const stats = readRecord(statsPayload, "stats");
  const source = Object.keys(stats).length > 0 ? stats : statsPayload;
  return readFiniteNumber(source, "TotalEHP", 0);
}

/**
 * Phase P0: Snapshot `--target` read-only SHA-256, audit XML hygiene, strip synthetic
 * `*(Supports)` / `removed="true"` clone groups on isolated shadow XML, and apply optional
 * `--inject-allocates` without ever mutating `--target` (Invariant I1).
 */
export async function runExtremeP0Hygiene(
  worker: AnalyzerWorker,
  options: {
    readonly targetSlot: string;
    readonly injectAllocates?: readonly string[] | undefined;
  },
): Promise<ExtremeP0Result> {
  const exported = await exportBuildFromWorker(worker, {
    includeXml: true,
    fallbackCodeOrXml: worker.lastGoodCode ?? "",
  });
  const baseXml = exported.xml ?? "";
  const sourceSha256Before = sha256Hex(baseXml);
  const parsed = inspectXmlHygiene(baseXml);
  const injectedSpecs =
    options.injectAllocates !== undefined && options.injectAllocates.length > 0
      ? parseInjectAllocatesSpecs(options.injectAllocates)
      : [];

  const injected = applyInjectAllocatesToXml(parsed.cleanedXml, injectedSpecs);
  const shadowXml = injected.xml;

  const warnings: string[] = [];
  let cloneRemovalDeltas: readonly ExtremeCloneRemovalDelta[] = parsed.cloneGroupsDetected;

  if (parsed.cloneGroupsDetected.length > 0) {
    try {
      const beforeStats = await worker.call("get_stats", {}, 20_000);
      const beforeDps = readMainDps(beforeStats);
      const beforeEhp = readMainEhp(beforeStats);
      const cowRes = await withCowSnapshot(
        worker,
        async (w) => {
          await w.call(
            "import_code",
            { code: xmlToShareCode(parsed.cleanedXml), mode: "replace" },
            30_000,
          );
          return w.call("get_stats", {}, 20_000);
        },
        {
          apply: false,
          scope: "ACTIVE_SETS",
          verifyRestore: true,
          isolatedDerivedStats: DERIVED_CACHE_STAT_KEYS,
        },
      );
      const afterDps = readMainDps(cowRes.detail);
      const afterEhp = readMainEhp(cowRes.detail);
      const dpsDeltaPct =
        beforeDps > 0 ? roundTo(((afterDps - beforeDps) / beforeDps) * 100, 2) : 0;
      const ehpDeltaPct =
        beforeEhp > 0 ? roundTo(((afterEhp - beforeEhp) / beforeEhp) * 100, 2) : 0;
      cloneRemovalDeltas = parsed.cloneGroupsDetected.map((entry) => ({
        ...entry,
        dpsDeltaPct,
        ehpDeltaPct,
      }));
      warnings.push(
        `Stripped ${parsed.cloneGroupsDetected.length} synthetic/removed skill group(s) on isolated __shadow (DPS delta ${dpsDeltaPct}%, EHP delta ${ehpDeltaPct}%).`,
      );
    } catch {
      warnings.push(
        `Detected ${parsed.cloneGroupsDetected.length} synthetic/removed skill group(s); shadow clone-removal delta measurement skipped.`,
      );
    }
  }

  const injectedBySlot = new Map<string, readonly string[]>();
  for (const spec of injectedSpecs) {
    injectedBySlot.set(spec.slot.toLowerCase(), spec.allocates);
  }
  const missingUniqueMetadata: ExtremeMissingUniqueMetadata[] = parsed.missingUniqueMetadata.map(
    (entry) => {
      const injectedVals = injectedBySlot.get(entry.slot.toLowerCase());
      return {
        slot: entry.slot,
        itemName: entry.itemName,
        missingField: entry.missingField,
        injected: injectedVals !== undefined && injectedVals.length > 0,
        ...(injectedVals !== undefined && injectedVals.length > 0
          ? { injectedValues: injectedVals }
          : {}),
      };
    },
  );

  if (parsed.customModifierBlocks.length > 0) {
    warnings.push(
      `Detected ${parsed.customModifierBlocks.length} CustomModifierBlock(s) in source XML; flagged as non-native overrides.`,
    );
  }

  const reportDraft: ExtremeHygieneReport = {
    sourceSlot: options.targetSlot,
    sourceSha256Before,
    sourceSha256After: sourceSha256Before,
    sourceUnmodified: true,
    cloneGroupsDetected: parsed.cloneGroupsDetected.length,
    cloneGroupsRemoved: parsed.cloneGroupsDetected.length,
    cloneRemovalDeltas,
    customModifierBlocks: parsed.customModifierBlocks,
    missingUniqueMetadata,
    injectedAllocates: injectedSpecs,
    preservedRawTags: parsed.preservedRawTags,
    ascendancyLocks: POE2_ASCENDANCY_LOCK_RULES.map((r) => r.label),
    poolExclusions: POE2_POOL_EXCLUSION_RULES.map((r) => r.label),
    warnings,
  };

  return {
    baseXml,
    shadowXml,
    sourceSha256Before,
    parsed,
    injectedSpecs,
    reportDraft,
  };
}
