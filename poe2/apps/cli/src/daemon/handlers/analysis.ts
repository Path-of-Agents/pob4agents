// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  applySlotSoftBannerFolding,
  buildSummary,
  diagnoseBuild,
  type ExportedBuildData,
  enforceSlotRedTextGate,
  ensureCodeAndXml,
  ensureSlotRedTextGate,
  evaluateRedTextGate,
  evaluateSetSwitch,
  exportBuildFromWorker,
  extractBuildNotes,
  extractNotesFromXmlFallback,
  inspectAllocatedTree,
  inspectBuildConfig,
  inspectBuildSets,
  inspectEquippedItems,
  inspectSkillGroups,
  JEWEL_RADIUS_SIZES,
  markSlotRedTextProbeDegraded,
  normalizeJewelRadiusTierKey,
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  refreshSlotRedTextGate,
  runDeepAudit,
  runWhatIf,
  runWhatIfVariants,
  SPECIAL_JEWEL_FAMILIES,
  type SpecialJewelFamily,
  scanSpecialJewelRadar,
  stampRedTextGateDecision,
  updateSlotRedTextGate,
} from "@pob4agents/analyzer";
import { slimStandaloneAuditResult } from "@pob4agents/analyzer/slim";
import { AppError, EXIT_CODES, GAME_ID, isRecord, nonBlankString } from "@pob4agents/core";
import { type BridgeClient, normalizeSlotName } from "@pob4agents/lua-bridge";
import type { DaemonRpcParsedParams } from "@pob4agents/schema";
import type { DaemonRpcHost } from "../types.js";
import { registerAblateHandler } from "./ablate.js";
import { slimSkillsRpcPayload } from "./audit_skills_slim.js";
import { registerCompareDiffRpcHandlers } from "./compare_diff.js";
import { requireBridgePool } from "./engine.js";
import { registerItemEvalHandlers } from "./item_eval.js";
import { registerSkillsSupportsHandler } from "./skills_supports.js";
import { handleTreeApplyRpc } from "./tree_apply.js";
import { slimTreeJewelRadarPayload } from "./tree_display_slim.js";
import { handleTreeOptimizeRpc } from "./tree_optimize.js";
import { runKeepingRev, wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

async function runAnalyzerOnSlot<T extends object>(
  host: DaemonRpcHost,
  rawTarget: string | undefined,
  fn: (worker: AnalyzerWorker, client: BridgeClient) => Promise<T>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(rawTarget);
  const rec = host.requireLoadedSlot(target);
  const pool = requireBridgePool(host);
  return pool.runOnSlot(target, async (client) => {
    await host.ensureSlotRehydrated(target, client);
    const worker = wrapBridgeClientAsAnalyzerWorker(
      client,
      rec,
      host.engineDir,
      () => host.persistSlotsRecovery(),
      pool.getElasticReadonlyPool(),
    );
    const result = await fn(worker, client);
    return Object.fromEntries(Object.entries(result));
  });
}

const TIMELESS_FAMILY_TOKENS: ReadonlySet<string> = new Set([
  "timeless",
  "timeless jewel",
  "undying hate",
  "heroic tragedy",
  "uh",
  "ht",
]);

function parseJewelFamilies(raw: unknown): readonly SpecialJewelFamily[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const allowed = new Set<string>(SPECIAL_JEWEL_FAMILIES);
  const out: SpecialJewelFamily[] = [];
  let sawTimelessToken = false;
  for (const item of raw) {
    if (typeof item !== "string") {
      continue;
    }
    const low = item.trim().toLowerCase().replaceAll("_", " ");
    if (TIMELESS_FAMILY_TOKENS.has(low)) {
      sawTimelessToken = true;
      continue;
    }
    const hit = SPECIAL_JEWEL_FAMILIES.find((f) => f.toLowerCase() === low);
    if (hit !== undefined && allowed.has(hit)) {
      out.push(hit);
    }
  }
  if (out.length > 0) return out;
  return sawTimelessToken ? [] : undefined;
}

export function parseRadiusTier(
  raw: string | undefined,
): keyof typeof JEWEL_RADIUS_SIZES | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const norm = normalizeJewelRadiusTierKey(raw);
  if (Object.hasOwn(JEWEL_RADIUS_SIZES, norm)) {
    return norm;
  }
  const safeInput = raw
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .trim()
    .slice(0, 64);
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unknown jewel radius tier '${safeInput}'. Valid tiers: ${Object.keys(JEWEL_RADIUS_SIZES).join(", ")}.`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

async function handleExportRpc(
  host: DaemonRpcHost,
  params: Readonly<DaemonRpcParsedParams<"export">>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(nonBlankString(params.target));
  const includeXml = params.include_xml === true || nonBlankString(params.format) === "xml";
  const rec = host.requireLoadedSlot(target);
  const pool = host.getBridgePool();

  let exported: ExportedBuildData | null = null;
  if (pool?.hasSlot(target)) {
    exported = await pool.runOnSlot(target, async (client) => {
      if (rec.committedCode !== null && !client.hasLoadedBuild && rec.pendingRehydrate !== true) {
        return null;
      }
      await host.ensureSlotRehydrated(target, client);
      if (!client.hasLoadedBuild) {
        return null;
      }
      return exportBuildFromWorker(client, {
        includeXml,
        fallbackCodeOrXml: rec.committedCode ?? "",
      });
    });
  }

  if (exported === null) {
    if (rec.committedCode === null) {
      host.requireLoadedSlot(target);
    }
    const pair = ensureCodeAndXml(rec.committedCode ?? "");
    exported = includeXml ? { code: pair.code, xml: pair.xml } : { code: pair.code };
  }

  return {
    ok: true,
    game: GAME_ID,
    target,
    format: includeXml ? "xml" : "code",
    code: exported.code,
    ...(includeXml && exported.xml !== undefined ? { xml: exported.xml } : {}),
  };
}

const POSITIVE_INT_SET_ID_RE = /^[1-9]\d*$/;

function normalizeRpcSetId(val: number | string | null | undefined): number | string | undefined {
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val === "number") {
    return val;
  }
  const trimmed = val.trim();
  return POSITIVE_INT_SET_ID_RE.test(trimmed) ? Number(trimmed) : trimmed;
}

function registerMutationAndItemRpcHandlers(host: DaemonRpcHost): void {
  host.registerRpcHandler("sets", async (params) =>
    runAnalyzerOnSlot(host, nonBlankString(params.target), (worker) => inspectBuildSets(worker)),
  );

  host.registerRpcHandler("switch_set", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const commit = params.commit === true || params.apply === true;
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    const rec = host.requireLoadedSlot(target);
    const itemSetId = normalizeRpcSetId(params.item_set_id);
    const skillSetId = normalizeRpcSetId(params.skill_set_id);
    const specId = params.spec_id ?? undefined;
    const configSetId = normalizeRpcSetId(params.config_set_id);
    return runAnalyzerOnSlot(host, target, async (worker) => {
      const gateRev = rec.rev;
      const gate = await ensureSlotRedTextGate(rec, worker);
      const decision = enforceSlotRedTextGate(rec, gate, { ack, autonomous, expectedRev: gateRev });
      const run = () =>
        evaluateSetSwitch(
          worker,
          {
            ...(itemSetId !== undefined ? { itemSetId } : {}),
            ...(skillSetId !== undefined ? { skillSetId } : {}),
            ...(specId !== undefined ? { specId } : {}),
            ...(configSetId !== undefined ? { configSetId } : {}),
          },
          { commit, target },
        );
      const out = await (commit ? run() : runKeepingRev(rec, run));
      const stamped = stampRedTextGateDecision({ ...out, rev: rec.rev }, decision);
      if (commit) {
        await refreshSlotRedTextGate(rec, worker).catch(() => markSlotRedTextProbeDegraded(rec));
      }
      return stamped;
    });
  });

  host.registerRpcHandler("what_if", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const apply = params.apply === true;
    const full = params.full === true;
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    const rec = host.requireLoadedSlot(target);
    const rawVariants = params.variants;
    if (Array.isArray(rawVariants)) {
      const variants = rawVariants.filter((item): item is Record<string, unknown> =>
        isRecord(item),
      );
      return runAnalyzerOnSlot(host, target, async (worker) => {
        const gateRev = rec.rev;
        const gate = await ensureSlotRedTextGate(rec, worker);
        const decision = enforceSlotRedTextGate(rec, gate, {
          ack,
          autonomous,
          expectedRev: gateRev,
        });
        const out = await runKeepingRev(rec, () =>
          runWhatIfVariants(worker, variants, { target, full }),
        );
        return stampRedTextGateDecision({ ...out, rev: rec.rev }, decision);
      });
    }
    const {
      target: _ignoredTarget,
      apply: _ignoredApply,
      full: _ignoredFull,
      red_text_ack: _ignoredAck,
      autonomous: _ignoredAutonomous,
      ...spec
    } = params;
    return runAnalyzerOnSlot(host, target, async (worker, client) => {
      const gateRev = rec.rev;
      const gate = await ensureSlotRedTextGate(rec, worker);
      const decision = enforceSlotRedTextGate(rec, gate, { ack, autonomous, expectedRev: gateRev });
      const run = () => runWhatIf(worker, spec, { apply, full, target });
      const out = await (apply ? run() : runKeepingRev(rec, run));
      const stamped = stampRedTextGateDecision({ ...out, rev: rec.rev }, decision);
      if (apply) {
        const freshInfo = await worker.call("get_build_info", {}).catch(() => null);
        if (isRecord(freshInfo)) {
          rec.buildInfo = freshInfo;
          if (rec.committedCode !== null && rec.committedCode.length > 0) {
            client.recordLoadedBuild(rec.committedCode, freshInfo);
          }
          host.persistSlotsRecovery();
        }
        await refreshSlotRedTextGate(rec, worker).catch(() => markSlotRedTextProbeDegraded(rec));
      }
      return stamped;
    });
  });

  registerItemEvalHandlers(host, (rawTarget, run) => runAnalyzerOnSlot(host, rawTarget, run), {
    assetsDir: host.assetsDir,
    getEnv: () => host.getEnv(),
  });
}

function registerInspectAndTreeRpcHandlers(
  host: DaemonRpcHost,
  runGated: (
    rawTarget: string | undefined,
    gateOpts: { readonly ack?: string | undefined; readonly autonomous?: boolean | undefined },
    run: (worker: AnalyzerWorker) => Promise<Record<string, unknown>>,
  ) => Promise<Record<string, unknown>>,
): void {
  host.registerRpcHandler("items", async (params) =>
    runAnalyzerOnSlot(host, nonBlankString(params.target), (worker) =>
      inspectEquippedItems(worker, {
        slot: nonBlankString(params.slot),
        includeRaw: params.include_raw ?? undefined,
        full: params.full === true,
        squire: params.squire === true,
      }),
    ),
  );

  host.registerRpcHandler("skills", async (params) => {
    const full = params.full === true;
    const res = await runAnalyzerOnSlot(host, nonBlankString(params.target), (worker) =>
      inspectSkillGroups(worker, { full }),
    );
    return slimSkillsRpcPayload(res, { full });
  });

  const configHandler = async (
    params: Readonly<DaemonRpcParsedParams<"config">>,
  ): Promise<Record<string, unknown>> => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const rec = host.requireLoadedSlot(target);
    const full = params.full === true;
    const res = await runAnalyzerOnSlot(host, target, (worker) =>
      inspectBuildConfig(worker, { full }),
    );
    res.rev = rec.rev;
    if (isRecord(res.raw) && typeof res.raw.rev === "number") {
      res.raw = { ...res.raw, rev: rec.rev };
    }
    return res;
  };
  host.registerRpcHandler("config", configHandler);
  host.registerRpcHandler("config_list", configHandler);

  host.registerRpcHandler("tree", async (params) =>
    runAnalyzerOnSlot(host, nonBlankString(params.target), (worker) =>
      inspectAllocatedTree(worker, {
        full: params.full === true,
      }),
    ),
  );

  host.registerRpcHandler("tree_jewel_radar", async (params) => {
    const full = params.full === true;
    const hasExplicitTopStage2 = params.topStage2 !== undefined && params.topStage2 !== null;
    const res = await runGated(
      nonBlankString(params.target),
      {
        ack: nonBlankString(params.red_text_ack),
        autonomous: params.autonomous === true,
      },
      async (worker) =>
        Object.fromEntries(
          Object.entries(
            await scanSpecialJewelRadar(worker, {
              families: parseJewelFamilies(params.families),
              radiusTier: parseRadiusTier(nonBlankString(params.radiusTier)),
              topStage2: params.topStage2 ?? undefined,
              includeTimelessQuery: params.includeTimelessQuery ?? undefined,
              mainSkillName: nonBlankString(params.mainSkillName),
              engineDir: host.engineDir,
            }),
          ),
        ),
    );
    return slimTreeJewelRadarPayload(res, { full, hasExplicitTopStage2 });
  });

  host.registerRpcHandler("tree_optimize", async (params) =>
    handleTreeOptimizeRpc(host, params, runAnalyzerOnSlot),
  );
  host.registerRpcHandler("tree_apply", async (params) => handleTreeApplyRpc(host, params));
}

export function registerAnalysisRpcHandlers(host: DaemonRpcHost): void {
  host.registerRpcHandler("export", (params) => handleExportRpc(host, params));

  host.registerRpcHandler("notes", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const rec = host.requireLoadedSlot(target);
    const pool = host.getBridgePool();
    if (pool !== null) {
      return runAnalyzerOnSlot(host, target, (worker) => extractBuildNotes(worker));
    }
    const { xml } = ensureCodeAndXml(rec.committedCode ?? "");
    return { ok: true, game: GAME_ID, ...extractNotesFromXmlFallback(xml) };
  });

  host.registerRpcHandler("summary", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const rec = host.requireLoadedSlot(target);
    const full = params.full === true;
    const res = await runAnalyzerOnSlot(host, target, (worker) => buildSummary(worker, { full }));
    return { ...res, rev: rec.rev };
  });

  host.registerRpcHandler("audit", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    const rec = host.requireLoadedSlot(target);
    return runAnalyzerOnSlot(host, target, async (worker) => {
      const res = await runDeepAudit(worker, {
        overcapTarget: params.overcap ?? undefined,
        chaosFloor: params.chaos_floor ?? undefined,
        engineDir: host.engineDir,
        allRed: params.all_red ?? undefined,
        target,
      });
      const probeDegraded = res.warnings.some((w) => w.startsWith(RED_TEXT_PROBE_DEGRADED_PREFIX));
      if (probeDegraded) {
        markSlotRedTextProbeDegraded(rec);
      } else {
        updateSlotRedTextGate(rec, res.redTextGate, res.unsupportedMods.coreSuspects);
      }
      const decision = evaluateRedTextGate(rec, res.redTextGate, { ack, autonomous });
      const consumeSoftBanner = params.consume_soft_banner !== false;
      const foldedSummary = applySlotSoftBannerFolding(rec, decision.summary, rec.committedCode, {
        consumeSoftBanner,
      });
      const warnings =
        decision.state === "AUTONOMOUS" && decision.warning !== null
          ? [...res.warnings, decision.warning]
          : res.warnings;
      return slimStandaloneAuditResult(
        { ...res, redTextGate: foldedSummary, warnings },
        { full: params.full === true, allRed: params.all_red === true },
      );
    });
  });

  host.registerRpcHandler("diagnose", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const source =
      nonBlankString(params.source) ?? nonBlankString(params.xml) ?? nonBlankString(params.code);
    if (source !== undefined) {
      const offline = params.offline ?? (host.offline ? true : undefined);
      await host.loadIntoSlot({
        target,
        source,
        sourceLabel: nonBlankString(params.sourceLabel),
        ...(offline !== undefined ? { offline } : {}),
      });
    }
    const rec = host.requireLoadedSlot(target);
    const includeNodePower = params.node_power ?? undefined;
    const include =
      params.include !== undefined && params.include !== null
        ? [...new Set(params.include)]
        : undefined;
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    return runAnalyzerOnSlot(host, target, async (worker) => {
      const res = await diagnoseBuild(worker, {
        overcapTarget: params.overcap ?? undefined,
        chaosFloor: params.chaos_floor ?? undefined,
        includeNodePower,
        engineDir: host.engineDir,
        allRed: params.all_red ?? undefined,
        full: params.full === true,
        ...(include !== undefined && include.length > 0 ? { include } : {}),
        target,
      });
      const probeDegraded = res.audit.warnings.some((w) =>
        w.startsWith(RED_TEXT_PROBE_DEGRADED_PREFIX),
      );
      if (probeDegraded) {
        markSlotRedTextProbeDegraded(rec);
      } else {
        updateSlotRedTextGate(rec, res.redTextGate, res.audit.unsupportedMods.coreSuspects);
      }
      const decision = evaluateRedTextGate(rec, res.redTextGate, { ack, autonomous });
      const consumeSoftBanner = params.consume_soft_banner !== false;
      const foldedSummary = applySlotSoftBannerFolding(rec, decision.summary, rec.committedCode, {
        consumeSoftBanner,
      });
      const baseWarnings = res.warnings ?? [];
      const extraWarn =
        (decision.state === "AUTONOMOUS" ||
          (includeNodePower === true && decision.state === "BLOCKED")) &&
        decision.warning !== null &&
        !baseWarnings.includes(decision.warning)
          ? [decision.warning]
          : [];
      return {
        ...res,
        redTextGate: foldedSummary,
        audit: { ...res.audit, redTextGate: foldedSummary },
        ...(extraWarn.length > 0 ? { warnings: [...baseWarnings, ...extraWarn] } : {}),
      };
    });
  });

  registerCompareDiffRpcHandlers(host, runAnalyzerOnSlot);

  const runGated = (
    rawTarget: string | undefined,
    gateOpts: { readonly ack?: string | undefined; readonly autonomous?: boolean | undefined },
    run: (worker: AnalyzerWorker) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> => {
    const target = normalizeSlotName(rawTarget);
    const rec = host.requireLoadedSlot(target);
    return runAnalyzerOnSlot(host, target, async (worker) => {
      const gateRev = rec.rev;
      const gate = await ensureSlotRedTextGate(rec, worker);
      const decision = enforceSlotRedTextGate(rec, gate, {
        ack: gateOpts.ack,
        autonomous: gateOpts.autonomous,
        expectedRev: gateRev,
      });
      const out = await runKeepingRev(rec, () => run(worker));
      return stampRedTextGateDecision({ ...out, rev: rec.rev }, decision);
    });
  };

  registerInspectAndTreeRpcHandlers(host, runGated);
  registerMutationAndItemRpcHandlers(host);
  registerAblateHandler(host, runGated);
  registerSkillsSupportsHandler(host, runGated, {
    engineDir: host.engineDir,
    assetsDir: host.assetsDir,
  });
}
