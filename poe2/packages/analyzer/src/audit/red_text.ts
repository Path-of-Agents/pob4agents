// SPDX-License-Identifier: GPL-3.0-only
import type { BridgeTransport } from "@pob4agents/core";
import type {
  AffinityAuditResult,
  CookbookRuntimeBundle,
  DiagnoseCookbookNote,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import { type AnalyzerWorker, ensureAnalyzerWorker, readRecordArray } from "../worker_adapter.js";
import { auditBuildAffinities } from "./affinity_audit.js";
import {
  buildUnsettledAffinityCoreEntries,
  hasAffinityRedTextSignal,
  isAffinityProbeReconstructed,
} from "./affinity_red_text.js";
import type { NativeConfigOptionMeta } from "./config_options.js";
import {
  type EquippedItemTriggerInfo,
  evaluateCookbookForBuild,
  resolveCookbookContextFromWorker,
} from "./cookbook_triage.js";
import type { EquippedItemDetail } from "./flask_synergy.js";
import { finalizeRedTextAudit } from "./red_text_aggregate.js";
import {
  ingestCustomModsAndSkills,
  ingestFoxIdol,
  ingestItems,
  ingestPassives,
  recordRedTextEntry,
  type SeenEntryRecord,
  type TriageBuckets,
} from "./red_text_ingest.js";
import { collectEquippedItemRecords } from "./res_override.js";

export interface RedTextTriageOptions {
  readonly allRed?: boolean | undefined;
  readonly skillGroups?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly mainSocketGroup?: number | undefined;
  readonly equippedItems?: readonly EquippedItemTriggerInfo[] | undefined;
  readonly equippedItemDetails?: readonly EquippedItemDetail[] | undefined;
  readonly affinityAudit?: AffinityAuditResult | null | undefined;
  readonly allocatedPassives?: readonly string[] | undefined;
  readonly preloadedTreePayload?: Readonly<Record<string, unknown>> | undefined;
  readonly ascendClassName?: string | undefined;
  readonly hasCharmCorePassive?: boolean | undefined;
  readonly engineDir?: string | undefined;
  readonly enginePatch?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly cookbookBundle?: CookbookRuntimeBundle | undefined;
  readonly dataDir?: string | undefined;
  readonly configOptions?: readonly NativeConfigOptionMeta[] | undefined;
  readonly configSections?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly lang?: string | undefined;
}

export interface RedTextWithCookbookResult {
  readonly audit: UnsupportedModsAudit;
  readonly cookbookNotes: readonly DiagnoseCookbookNote[];
  readonly cookbookWarnings: readonly string[];
  readonly affinityReconstructed?: boolean | undefined;
}

export function triageRedTextWithCookbook(
  probe: Readonly<Record<string, unknown>>,
  options: RedTextTriageOptions = {},
): RedTextWithCookbookResult {
  const buckets: TriageBuckets = {
    totalRawCount: 0,
    qol: 0,
    comment: 0,
    zero: 0,
    duplicate: 0,
    comboConsumed: 0,
    seenEntries: new Map<string, SeenEntryRecord>(),
    coreCandidates: [],
    impactful: [],
    lowRelevance: [],
  };

  const cookbook = evaluateCookbookForBuild({
    probe,
    skillGroups: options.skillGroups,
    equippedItems: options.equippedItems,
    allocatedPassives: options.allocatedPassives,
    ascendClassName: options.ascendClassName,
    engineDir: options.engineDir,
    enginePatch: options.enginePatch,
    assetsDir: options.assetsDir,
    cookbookBundle: options.cookbookBundle,
    lang: options.lang,
  });

  let resolvedAffinityAudit = options.affinityAudit ?? null;
  if (
    resolvedAffinityAudit === null &&
    options.equippedItemDetails !== undefined &&
    hasAffinityRedTextSignal(probe, options.equippedItemDetails)
  ) {
    resolvedAffinityAudit = auditBuildAffinities({
      equippedItems: options.equippedItemDetails,
      skillGroups: options.skillGroups,
      treePayload: options.preloadedTreePayload,
      redTextProbe: probe,
      assetsDir: options.assetsDir,
    });
  }
  const affinityCore = buildUnsettledAffinityCoreEntries({
    probe,
    affinityAudit: resolvedAffinityAudit,
    assetsDir: options.assetsDir,
  });
  const affinityReconstructed = isAffinityProbeReconstructed(
    probe,
    resolvedAffinityAudit,
    options.equippedItemDetails,
  );

  const foxIndex = ingestFoxIdol(probe, buckets);
  ingestItems(
    probe,
    foxIndex,
    { ...options, handledAffinityNames: affinityCore.handledAffinityNames },
    buckets,
  );
  ingestPassives(probe, buckets, options.lang);
  ingestCustomModsAndSkills(probe, buckets, cookbook.coversUnsimulatedSkill);

  for (const entry of affinityCore.entries) {
    buckets.totalRawCount += 1;
    recordRedTextEntry(
      buckets,
      entry,
      2,
      `affinity_core\0${(entry.slot ?? "").toLowerCase()}\0${entry.line.toLowerCase()}`,
    );
  }

  for (const hit of cookbook.gateEntries) {
    buckets.totalRawCount += 1;
    // Highest core priority (0) so curated Cookbook gates are never crowded out by item/passive red-text.
    recordRedTextEntry(buckets, hit.entry, 0, `cookbook_gate\0${hit.slug}`);
  }

  return {
    audit: finalizeRedTextAudit(buckets, options),
    cookbookNotes: cookbook.notes,
    cookbookWarnings: cookbook.warnings,
    affinityReconstructed,
  };
}

export function triageRedTextProbe(
  probe: Readonly<Record<string, unknown>>,
  options: RedTextTriageOptions = {},
): UnsupportedModsAudit {
  return triageRedTextWithCookbook(probe, options).audit;
}

export interface RedTextProbeRunResult {
  readonly audit: UnsupportedModsAudit;
  readonly cookbookNotes: readonly DiagnoseCookbookNote[];
  readonly cookbookWarnings: readonly string[];
  readonly probeOk: boolean;
  readonly hasFoxIdol: boolean;
  readonly rawProbe?: Readonly<Record<string, unknown>> | undefined;
}

export async function probeAndTriageRedText(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: RedTextTriageOptions = {},
): Promise<RedTextProbeRunResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const resolvedEngineDir = options.engineDir ?? worker.engineDir;
  try {
    const probe = await worker.call("red_text_probe", {}, 45_000);
    const effectiveLang = options.lang ?? worker.getLocale?.();
    const ctx = await resolveCookbookContextFromWorker(worker, probe, {
      skillGroups: options.skillGroups,
      equippedItems: options.equippedItems,
      allocatedPassives: options.allocatedPassives,
      preloadedTreePayload: options.preloadedTreePayload,
      engineDir: resolvedEngineDir,
      enginePatch: options.enginePatch,
      assetsDir: options.assetsDir,
      cookbookBundle: options.cookbookBundle,
      dataDir: options.dataDir,
      lang: effectiveLang,
    });
    let equippedItemDetails = options.equippedItemDetails;
    let affinityItemsFetchFailed = false;
    const hasAffinitySignal = hasAffinityRedTextSignal(probe, equippedItemDetails);
    if (equippedItemDetails === undefined && hasAffinitySignal) {
      try {
        const itemsPayload = await worker.call("list_items", {});
        equippedItemDetails = await collectEquippedItemRecords(worker, itemsPayload, {
          strict: true,
        });
      } catch {
        affinityItemsFetchFailed = true;
        equippedItemDetails = undefined;
      }
    }
    const effectiveOpts: RedTextTriageOptions = {
      ...options,
      lang: effectiveLang,
      skillGroups: ctx.skillGroups,
      equippedItems: ctx.equippedItems,
      ...(equippedItemDetails !== undefined ? { equippedItemDetails } : {}),
      allocatedPassives: ctx.allocatedPassives,
      engineDir: resolvedEngineDir,
      enginePatch: ctx.enginePatch,
    };
    const triaged = triageRedTextWithCookbook(probe, effectiveOpts);
    const probeOk =
      !affinityItemsFetchFailed && (!hasAffinitySignal || triaged.affinityReconstructed !== false);
    return {
      audit: triaged.audit,
      cookbookNotes: triaged.cookbookNotes,
      cookbookWarnings: triaged.cookbookWarnings,
      probeOk,
      hasFoxIdol: readRecordArray(probe, "foxIdolUnsimulated").length > 0,
      rawProbe: probe,
    };
  } catch {
    const effectiveOpts: RedTextTriageOptions = {
      ...options,
      engineDir: resolvedEngineDir,
    };
    const triaged = triageRedTextWithCookbook({}, effectiveOpts);
    return {
      audit: triaged.audit,
      cookbookNotes: triaged.cookbookNotes,
      cookbookWarnings: triaged.cookbookWarnings,
      probeOk: false,
      hasFoxIdol: false,
    };
  }
}
