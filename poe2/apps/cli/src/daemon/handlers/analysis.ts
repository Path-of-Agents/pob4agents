// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  ablateItemAffixes,
  appendRedTextGateWarningIfNeeded,
  buildSummary,
  compareBuilds,
  createBuildSourceResolver,
  diagnoseBuild,
  diffBuilds,
  ensureCodeAndXml,
  ensureSlotRedTextGate,
  extractBuildNotes,
  extractNotesFromXmlFallback,
  inspectAllocatedTree,
  inspectBuildConfig,
  inspectEquippedItems,
  inspectSkillGroups,
  JEWEL_RADIUS_SIZES,
  markSlotRedTextProbeDegraded,
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  rankUniquesForBuild,
  refreshSlotRedTextGate,
  runDeepAudit,
  runWhatIf,
  runWhatIfVariants,
  SPECIAL_JEWEL_FAMILIES,
  type SpecialJewelFamily,
  scanSpecialJewelRadar,
  updateSlotRedTextGate,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  isRecord,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";
import { normalizeSlotName } from "@pob4agents/lua-bridge";
import type { DaemonRpcHost } from "../types.js";
import { requireBridgePool } from "./engine.js";
import { handleTreeOptimizeRpc } from "./tree_optimize.js";
import { runKeepingRev, wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

async function runAnalyzerOnSlot<T extends object>(
  host: DaemonRpcHost,
  rawTarget: string | undefined,
  fn: (worker: AnalyzerWorker) => Promise<T>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(rawTarget);
  const rec = host.requireLoadedSlot(target);
  const pool = requireBridgePool(host);
  return pool.runOnSlot(target, async (client) => {
    await host.ensureSlotRehydrated(target, client);
    const worker = wrapBridgeClientAsAnalyzerWorker(client, rec, host.engineDir, () =>
      host.persistSlotsRecovery(),
    );
    const result = await fn(worker);
    return Object.fromEntries(Object.entries(result));
  });
}

function parseJewelFamilies(raw: unknown): readonly SpecialJewelFamily[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const allowed = new Set<string>(SPECIAL_JEWEL_FAMILIES);
  const out: SpecialJewelFamily[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      continue;
    }
    const low = item.trim().toLowerCase();
    const hit = SPECIAL_JEWEL_FAMILIES.find((f) => f.toLowerCase() === low);
    if (hit !== undefined && allowed.has(hit)) {
      out.push(hit);
    }
  }
  return out.length > 0 ? out : undefined;
}

function parseRadiusTier(raw: string | undefined): keyof typeof JEWEL_RADIUS_SIZES | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const low = raw.trim().toLowerCase();
  if (Object.hasOwn(JEWEL_RADIUS_SIZES, low)) {
    return low;
  }
  return undefined;
}

async function handleExportRpc(
  host: DaemonRpcHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(readNonBlankString(params, "target"));
  const includeXml =
    readOptionalBoolean(params, "include_xml") === true ||
    readNonBlankString(params, "format") === "xml";
  const rec = host.requireLoadedSlot(target);
  const pool = host.getBridgePool();

  let code = "";
  let xml = "";
  if (pool?.hasSlot(target)) {
    await pool.runOnSlot(target, async (client) => {
      await host.ensureSlotRehydrated(target, client);
      if (client.hasLoadedBuild) {
        const codeRes = await client.call("export_code", {}).catch(() => ({}));
        code = readNonBlankString(codeRes, "code") ?? "";
        if (includeXml) {
          const xmlRes = await client.call("save_xml", {}).catch(() => ({}));
          xml = readNonBlankString(xmlRes, "xml") ?? "";
        }
      }
    });
  }

  if (code.length === 0 && xml.length === 0) {
    if (rec.committedCode === null) {
      host.requireLoadedSlot(target);
    }
    const pair = ensureCodeAndXml(rec.committedCode ?? "");
    code = pair.code;
    xml = pair.xml;
  } else if (includeXml && xml.length === 0 && code.length > 0) {
    xml = ensureCodeAndXml(code).xml;
  } else if (code.length === 0 && xml.length > 0) {
    code = ensureCodeAndXml(xml).code;
  }

  return {
    ok: true,
    game: GAME_ID,
    target,
    format: includeXml ? "xml" : "code",
    code,
    ...(includeXml ? { xml } : {}),
  };
}

async function handleCompareRpc(
  host: DaemonRpcHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(readNonBlankString(params, "target"));
  const refSource = readNonBlankString(params, "ref_source");
  const refXml = readNonBlankString(params, "ref_xml");
  const refTarget = readNonBlankString(params, "ref_target");
  host.requireLoadedSlot(target);
  const offline = readOptionalBoolean(params, "offline") ?? (host.offline ? true : undefined);
  const sourceResolver = createBuildSourceResolver({
    engineDir: host.engineDir,
    env: host.getEnv(),
    offline,
    platform: host.getPlatform(),
  });
  requireBridgePool(host);

  if (refSource === undefined && refXml === undefined && refTarget !== undefined) {
    const normRef = normalizeSlotName(refTarget);
    if (normRef === target) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Cannot compare build slot '${target}' against itself.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const refRec = host.requireLoadedSlot(normRef);
    const refCode = refRec.committedCode ?? "";
    const resolvedRefXml = ensureCodeAndXml(refCode).xml;
    return runAnalyzerOnSlot(host, target, (worker) =>
      compareBuilds(worker, {
        refXml: resolvedRefXml,
        sourceResolver,
        engineDir: host.engineDir,
      }),
    );
  }

  return runAnalyzerOnSlot(host, target, (worker) =>
    compareBuilds(worker, {
      refSource,
      refXml,
      sourceResolver,
      engineDir: host.engineDir,
    }),
  );
}

function registerMutationAndItemRpcHandlers(host: DaemonRpcHost): void {
  host.registerRpcHandler("what_if", async (params) => {
    const target = normalizeSlotName(readNonBlankString(params, "target"));
    const apply = readOptionalBoolean(params, "apply") === true;
    const ack = readNonBlankString(params, "red_text_ack");
    const rec = host.requireLoadedSlot(target);
    const rawVariants = params.variants;
    if (Array.isArray(rawVariants)) {
      const variants = rawVariants.filter((item): item is Record<string, unknown> =>
        isRecord(item),
      );
      return runAnalyzerOnSlot(host, target, async (worker) => {
        const gate = await ensureSlotRedTextGate(rec, worker);
        const out = await runKeepingRev(rec, () => runWhatIfVariants(worker, variants, { target }));
        return appendRedTextGateWarningIfNeeded(rec, gate, ack, { ...out, rev: rec.rev });
      });
    }
    const {
      target: _ignoredTarget,
      apply: _ignoredApply,
      red_text_ack: _ignoredAck,
      ...spec
    } = params;
    return runAnalyzerOnSlot(host, target, async (worker) => {
      const gateRev = rec.rev;
      const gate = await ensureSlotRedTextGate(rec, worker);
      const run = () => runWhatIf(worker, spec, { apply, target });
      const out = await (apply ? run() : runKeepingRev(rec, run));
      const stamped = appendRedTextGateWarningIfNeeded(
        rec,
        gate,
        ack,
        { ...out, rev: rec.rev },
        gateRev,
      );
      if (apply) {
        await refreshSlotRedTextGate(rec, worker).catch(() => markSlotRedTextProbeDegraded(rec));
      }
      return stamped;
    });
  });

  host.registerRpcHandler("item_ablate", async (params) => {
    const slot = readNonBlankString(params, "slot");
    if (slot === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "item_ablate requires a non-empty 'slot' parameter.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return runAnalyzerOnSlot(host, readNonBlankString(params, "target"), (worker) =>
      ablateItemAffixes(worker, {
        slot,
        rawItemText: readNonBlankString(params, "raw_item_text"),
        includeImplicits: readOptionalBoolean(params, "include_implicits"),
      }),
    );
  });

  const uniquesHandler = async (
    params: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> => {
    const slot = readNonBlankString(params, "slot");
    if (slot === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "uniques / item_db requires a non-empty 'slot' parameter.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return runAnalyzerOnSlot(host, readNonBlankString(params, "target"), (worker) =>
      rankUniquesForBuild(worker, {
        slot,
        stat: readNonBlankString(params, "stat"),
        top: readOptionalNumber(params, "top"),
        evalSanctified: readOptionalBoolean(params, "eval_sanctified"),
        maxScan: readOptionalNumber(params, "max_scan"),
      }),
    );
  };
  host.registerRpcHandler("uniques", uniquesHandler);
  host.registerRpcHandler("item_db", uniquesHandler);
}

export function registerAnalysisRpcHandlers(host: DaemonRpcHost): void {
  const buildResolver = (offline?: boolean) =>
    createBuildSourceResolver({
      engineDir: host.engineDir,
      env: host.getEnv(),
      offline,
      platform: host.getPlatform(),
    });

  host.registerRpcHandler("export", (params) => handleExportRpc(host, params));

  host.registerRpcHandler("notes", async (params) => {
    const target = normalizeSlotName(readNonBlankString(params, "target"));
    const rec = host.requireLoadedSlot(target);
    const pool = host.getBridgePool();
    if (pool !== null) {
      return runAnalyzerOnSlot(host, target, (worker) => extractBuildNotes(worker));
    }
    const { xml } = ensureCodeAndXml(rec.committedCode ?? "");
    return { ok: true, game: GAME_ID, ...extractNotesFromXmlFallback(xml) };
  });

  host.registerRpcHandler("summary", async (params) => {
    const target = normalizeSlotName(readNonBlankString(params, "target"));
    const rec = host.requireLoadedSlot(target);
    const full = readOptionalBoolean(params, "full") === true;
    const res = await runAnalyzerOnSlot(host, target, (worker) => buildSummary(worker, { full }));
    return { ...res, rev: rec.rev };
  });

  host.registerRpcHandler("audit", async (params) => {
    const target = normalizeSlotName(readNonBlankString(params, "target"));
    const rec = host.requireLoadedSlot(target);
    return runAnalyzerOnSlot(host, target, async (worker) => {
      const res = await runDeepAudit(worker, {
        overcapTarget: readOptionalNumber(params, "overcap"),
        chaosFloor: readOptionalNumber(params, "chaos_floor"),
        engineDir: host.engineDir,
        allRed: readOptionalBoolean(params, "all_red"),
      });
      const probeDegraded = res.warnings.some((w) => w.startsWith(RED_TEXT_PROBE_DEGRADED_PREFIX));
      if (probeDegraded) {
        markSlotRedTextProbeDegraded(rec);
      } else {
        updateSlotRedTextGate(rec, res.redTextGate);
      }
      return res;
    });
  });

  host.registerRpcHandler("diagnose", async (params) => {
    const target = normalizeSlotName(readNonBlankString(params, "target"));
    const source =
      readNonBlankString(params, "source") ??
      readNonBlankString(params, "xml") ??
      readNonBlankString(params, "code");
    if (source !== undefined) {
      const offline = readOptionalBoolean(params, "offline") ?? (host.offline ? true : undefined);
      await host.loadIntoSlot({
        target,
        source,
        sourceLabel: readNonBlankString(params, "sourceLabel"),
        ...(offline !== undefined ? { offline } : {}),
      });
    }
    const rec = host.requireLoadedSlot(target);
    const includeNodePower = readOptionalBoolean(params, "node_power");
    const ack = readNonBlankString(params, "red_text_ack");
    return runAnalyzerOnSlot(host, target, async (worker) => {
      const res = await diagnoseBuild(worker, {
        overcapTarget: readOptionalNumber(params, "overcap"),
        chaosFloor: readOptionalNumber(params, "chaos_floor"),
        includeNodePower,
        engineDir: host.engineDir,
        allRed: readOptionalBoolean(params, "all_red"),
        full: readOptionalBoolean(params, "full") === true,
      });
      const probeDegraded = res.audit.warnings.some((w) =>
        w.startsWith(RED_TEXT_PROBE_DEGRADED_PREFIX),
      );
      if (probeDegraded) {
        markSlotRedTextProbeDegraded(rec);
      } else {
        updateSlotRedTextGate(rec, res.redTextGate);
      }
      if (includeNodePower === true) {
        return appendRedTextGateWarningIfNeeded(rec, res.redTextGate, ack, { ...res });
      }
      return res;
    });
  });

  host.registerRpcHandler("compare", (params) => handleCompareRpc(host, params));

  host.registerRpcHandler("diff", async (params) => {
    const offline = readOptionalBoolean(params, "offline") ?? (host.offline ? true : undefined);
    return runAnalyzerOnSlot(host, readNonBlankString(params, "target"), (worker) =>
      diffBuilds(worker, {
        source: readNonBlankString(params, "source"),
        xml: readNonBlankString(params, "xml"),
        sourceResolver: buildResolver(offline),
        engineDir: host.engineDir,
      }),
    );
  });

  host.registerRpcHandler("items", async (params) =>
    runAnalyzerOnSlot(host, readNonBlankString(params, "target"), (worker) =>
      inspectEquippedItems(worker, {
        slot: readNonBlankString(params, "slot"),
        includeRaw: readOptionalBoolean(params, "include_raw"),
        full: readOptionalBoolean(params, "full") === true,
      }),
    ),
  );

  host.registerRpcHandler("skills", async (params) =>
    runAnalyzerOnSlot(host, readNonBlankString(params, "target"), (worker) =>
      inspectSkillGroups(worker, {
        full: readOptionalBoolean(params, "full") === true,
      }),
    ),
  );

  const configHandler = async (
    params: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> => {
    const target = normalizeSlotName(readNonBlankString(params, "target"));
    const rec = host.requireLoadedSlot(target);
    const full = readOptionalBoolean(params, "full") === true;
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
    runAnalyzerOnSlot(host, readNonBlankString(params, "target"), (worker) =>
      inspectAllocatedTree(worker),
    ),
  );

  host.registerRpcHandler("tree_jewel_radar", async (params) =>
    runAnalyzerOnSlot(host, readNonBlankString(params, "target"), (worker) =>
      scanSpecialJewelRadar(worker, {
        families: parseJewelFamilies(params.families),
        radiusTier: parseRadiusTier(readNonBlankString(params, "radiusTier")),
        topStage2: readOptionalNumber(params, "topStage2"),
        includeTimelessQuery: readOptionalBoolean(params, "includeTimelessQuery"),
        mainSkillName: readNonBlankString(params, "mainSkillName"),
        engineDir: host.engineDir,
      }),
    ),
  );

  host.registerRpcHandler("tree_optimize", async (params) =>
    handleTreeOptimizeRpc(host, params, runAnalyzerOnSlot),
  );
  registerMutationAndItemRpcHandlers(host);
}
