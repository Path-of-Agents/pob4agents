// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  type AnalyzerWorker,
  type CraftSlotCandidateBundle,
  enforceSlotRedTextGate,
  ensureSlotRedTextGate,
  evaluateInstillsLive,
  evaluateRunesLive,
  inspectSkillGroups,
  markSlotRedTextProbeDegraded,
  optimizeCraftForSlot,
  refreshSlotRedTextGate,
  stampRedTextGateDecision,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  isChaosInoculationFromStats,
  isRecord,
  nonBlankString,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";
import { parseTreeVersionTuple } from "@pob4agents/game-data";
import { loadQuestRewardsDualAbi, normalizeSlotName, resolveGameDir } from "@pob4agents/lua-bridge";
import type { DaemonRpcParsedParams } from "@pob4agents/schema";
import {
  buildDeficitOptionsFromReservations,
  buildOfflineSpiritPackOptions,
  detectDuplicateFreeSpiritGroups,
  filterCompatibleSpiritOptions,
  isUnknownArray,
  parseEngineSpiritReservations,
  type SpiritQuestAbi,
  solveSpiritPlan,
  spiritDeficit,
  statSnapshotFromPobStats,
} from "@pob4agents/solvers";
import { loadCraftEngine, loadRuneInstillCatalog } from "../../assets/data_loader.js";
import type { DaemonRpcHost } from "../types.js";
import { requireBridgePool } from "./engine.js";
import { runLiveFixGaps } from "./live_rebalance.js";
import {
  buildSpiritAuditWarnings,
  detectMainSkillDamageStyle,
  extractCampaignSpiritFlags,
} from "./spirit_live_helpers.js";
import { runKeepingRev, wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

async function runOnSlot<T extends object>(
  host: DaemonRpcHost,
  rawTarget: string | undefined,
  fn: (worker: AnalyzerWorker) => Promise<T>,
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
    const result = await fn(worker);
    return Object.fromEntries(Object.entries(result));
  });
}

function parseCandidateBundles(
  raw: DaemonRpcParsedParams<"craft_for_slot">["candidates"],
): CraftSlotCandidateBundle[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  const out: CraftSlotCandidateBundle[] = [];
  for (const item of raw) {
    const baseName = nonBlankString(item.baseName);
    const rawTargets = item.targets.filter((t) => t.trim().length > 0);
    if (baseName === undefined || rawTargets.length === 0) {
      continue;
    }
    out.push({
      label: nonBlankString(item.label) ?? `${baseName} (${rawTargets.join(", ")})`,
      baseName,
      ilvl: item.ilvl ?? 82,
      targets: rawTargets,
      estimatedDpsGainPct: item.estimatedDpsGainPct ?? undefined,
      estimatedEhpGainPct: item.estimatedEhpGainPct ?? undefined,
    });
  }
  return out;
}

export function resolveSpiritQuestAbi(
  engineDir: string | undefined,
  treeVersion?: string | undefined,
): SpiritQuestAbi {
  const trimmedTree = treeVersion?.trim() ?? "";
  if (trimmedTree.length > 0) {
    const tuple = parseTreeVersionTuple(trimmedTree);
    if (tuple !== null && tuple[0] === 0) {
      return "quest_rewards_lua";
    }
  }
  if (engineDir === undefined || engineDir.trim().length === 0) {
    return "quest_rewards_lua";
  }
  const gameDir = resolveGameDir(engineDir);
  if (
    !fs.existsSync(path.join(gameDir, "Data")) &&
    !fs.existsSync(path.join(gameDir, "TreeData")) &&
    !fs.existsSync(path.join(gameDir, "manifest.xml"))
  ) {
    return "quest_rewards_lua";
  }
  // Dual-ABI SSOT: native TreeData isQuestReward nodes or manifest.xml >= 0.27.0 always
  // take precedence over an orphaned Data/QuestRewards.lua left by an in-place upgrade.
  const dual = loadQuestRewardsDualAbi(engineDir, {
    treeVersion,
    allowBundledFallback: false,
  });
  if (dual !== null) {
    return dual.mode;
  }
  if (fs.existsSync(path.join(gameDir, "Data", "QuestRewards.lua"))) {
    return "quest_rewards_lua";
  }
  return "tree_nodes";
}

async function readAllocatedNodeIdsForSpirit(
  worker: AnalyzerWorker,
): Promise<readonly number[] | undefined> {
  try {
    const treeRes = await worker.call("get_tree_state", {});
    if (isRecord(treeRes) && isUnknownArray(treeRes.allocatedNodes)) {
      return treeRes.allocatedNodes
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
        .map((n) => Math.trunc(n));
    }
  } catch {
    // Best-effort tree state probe; omit allocatedNodeIds if unavailable.
  }
  return undefined;
}

export interface LiveSpiritAuditOptions {
  readonly target: string;
  readonly metric: string;
  readonly fullRepack: boolean;
  readonly catalog: ReturnType<typeof loadRuneInstillCatalog>;
  readonly engineDir?: string | undefined;
}

export async function runLiveSpiritAudit(
  worker: AnalyzerWorker,
  options: LiveSpiritAuditOptions,
): Promise<Record<string, unknown>> {
  const { target, metric, fullRepack, catalog, engineDir } = options;
  const info = await worker.call("get_build_info", {});
  const statsRes = await worker.call("get_stats", {});
  const rawStats = isRecord(statsRes.stats) ? statsRes.stats : {};
  const skills = await inspectSkillGroups(worker).catch(() => null);
  let configPayload: Record<string, unknown> = {};
  let configReadOk = false;
  try {
    const cfgRes = await worker.call("list_config", {});
    if (isRecord(cfgRes)) {
      configPayload = cfgRes;
      configReadOk = true;
    }
  } catch {
    configPayload = {};
  }
  let notesText = "";
  try {
    const notesRes = await worker.call("get_notes", {});
    notesText = isRecord(notesRes) ? (readNonBlankString(notesRes, "text") ?? "") : "";
  } catch {
    notesText = "";
  }
  const isWeGameImport =
    notesText.includes("WeGame PoE2 CN Import") ||
    notesText.includes("WeGame does not export skill weapon-set bindings");
  const rawLevel = readOptionalNumber(info, "level");
  const charLevel = rawLevel !== undefined && rawLevel > 0 ? rawLevel : undefined;
  let breakdownProbeOk = true;
  let breakdownRes: Record<string, unknown> = {};
  try {
    const rawBd = await worker.call("get_spirit_breakdown", {});
    if (isRecord(rawBd) && isUnknownArray(rawBd.entries)) {
      breakdownRes = rawBd;
    } else {
      breakdownProbeOk = false;
    }
  } catch {
    breakdownProbeOk = false;
  }
  const snap = statSnapshotFromPobStats(rawStats, {
    level: charLevel ?? 90,
    ascendancy: readNonBlankString(info, "ascendClassName") ?? "",
  });

  const mana = readOptionalNumber(rawStats, "Mana") ?? 0;
  const life = readOptionalNumber(rawStats, "Life") ?? 0;
  const energyShield = readOptionalNumber(rawStats, "EnergyShield") ?? 0;
  const isCI = isChaosInoculationFromStats({ life, energyShield });
  const hasBloodMagic = mana <= 0;

  const currentReservations = breakdownProbeOk
    ? parseEngineSpiritReservations(breakdownRes.entries)
    : [];
  const reservationsSum = currentReservations.reduce((acc, r) => acc + r.spiritCost, 0);
  const expectedDemanded = Math.max(0, snap.spiritTotal - snap.spiritUnreserved);
  const emptyWithReserved =
    currentReservations.length === 0 && (snap.spiritReserved > 0 || expectedDemanded > 0);
  const breakdownDegraded = !breakdownProbeOk || emptyWithReserved;
  const spiritBreakdownSource = breakdownDegraded ? "degraded" : "engine";
  const breakdownReservations = isUnknownArray(breakdownRes.breakdownReservations)
    ? breakdownRes.breakdownReservations
    : [];
  const duplicateFreeGroups = detectDuplicateFreeSpiritGroups(
    currentReservations,
    snap.spiritUnreserved,
  );
  const skillWs2Exclusive = (skills?.skillWeaponSets ?? []).some(
    (s) => s.enabled !== false && s.set2 === true && s.set1 === false,
  );
  const ws2Populated =
    readOptionalBoolean(breakdownRes, "ws2Populated") === true || skillWs2Exclusive;
  const ws2TreeConfigured = readOptionalBoolean(breakdownRes, "ws2TreeConfigured") === true;

  const groups = skills?.groups ?? [];
  const mainIdx = skills?.mainSocketGroup ?? 1;
  const { mainSkillIsAttack, mainSkillIsSpell, mainSkillTags, mainSkillName } =
    detectMainSkillDamageStyle(groups, mainIdx, skills?.activeSkillDetails);
  const className = readNonBlankString(info, "className");
  const ascendancy = readNonBlankString(info, "ascendClassName");
  const evasion = readOptionalNumber(rawStats, "Evasion");
  const armour = readOptionalNumber(rawStats, "Armour");

  const deficit = spiritDeficit(snap);
  const rawOptions = buildOfflineSpiritPackOptions(catalog.spiritSupports, metric);
  const { compatible, excluded } = filterCompatibleSpiritOptions(rawOptions, {
    hasBloodMagic,
    mana,
    life,
    energyShield,
    ...(evasion !== undefined ? { evasion } : {}),
    ...(armour !== undefined ? { armour } : {}),
    isCI,
    mainSkillIsAttack,
    mainSkillIsSpell,
    ...(mainSkillTags.length > 0 ? { mainSkillTags } : {}),
    ...(mainSkillName !== undefined ? { mainSkillName } : {}),
    ...(className !== undefined ? { className } : {}),
    ...(ascendancy !== undefined ? { ascendancy } : {}),
    currentReservationNames: currentReservations.map((r) => r.name),
  });

  const isDeficit = deficit > 0;
  const budgetForPack =
    snap.spiritReserved > 0 && !fullRepack
      ? Math.max(0, Math.floor(snap.spiritUnreserved))
      : Math.max(0, Math.floor(snap.spiritTotal));

  const deficitOptions = isDeficit
    ? buildDeficitOptionsFromReservations(currentReservations, duplicateFreeGroups)
    : [];
  const packOptions = breakdownDegraded ? [] : compatible;
  const treeVersion = readNonBlankString(info, "treeVersion");
  const questAbi = resolveSpiritQuestAbi(engineDir, treeVersion);
  const allocatedNodeIds =
    questAbi === "tree_nodes" ? await readAllocatedNodeIdsForSpirit(worker) : undefined;
  const spiritConfigFlags =
    questAbi === "quest_rewards_lua" && configReadOk
      ? extractCampaignSpiritFlags(configPayload, isWeGameImport, charLevel, engineDir)
      : {};
  const plan = solveSpiritPlan({
    mode: isDeficit ? "deficit" : "pack",
    targetSpirit: isDeficit ? deficit : budgetForPack,
    options: isDeficit ? deficitOptions : packOptions,
    questAbi,
    configFlags: spiritConfigFlags,
    ...(allocatedNodeIds !== undefined ? { allocatedNodeIds } : {}),
  });
  const safeTarget = /^[a-zA-Z0-9._-]+$/.test(target) ? target : "main";
  const missingSpiritCommand =
    questAbi === "quest_rewards_lua" &&
    configReadOk &&
    plan.missingCampaignSpirit.length > 0 &&
    charLevel !== undefined &&
    charLevel >= 65
      ? `pob2 what-if apply --target ${safeTarget} --spec '${JSON.stringify({
          configVars: Object.fromEntries(
            plan.missingCampaignSpirit.map((q) => [q.configVar, true] as const),
          ),
        })}' --apply`
      : undefined;
  const rawUnaccountedSpirit = expectedDemanded - reservationsSum;
  // PoB2 CalcDefence.lua:314 applies math.ceil per skill while :339 applies math.ceil to the
  // combined percentage pool, so 2+ percentage skills can sum 1 Spirit above total reserved (-1).
  const unaccountedSpirit =
    rawUnaccountedSpirit < 0 && Math.abs(rawUnaccountedSpirit) <= 1 ? 0 : rawUnaccountedSpirit;
  const warnings = buildSpiritAuditWarnings({
    baseWarnings: plan.warnings,
    breakdownProbeOk,
    emptyWithReserved,
    breakdownDegraded,
    isDeficit,
    hasDeficitOptions: deficitOptions.length > 0,
    spiritTotal: snap.spiritTotal,
    spiritReserved: snap.spiritReserved,
    spiritUnreserved: snap.spiritUnreserved,
    expectedDemanded,
    reservationsSum,
    unaccountedSpirit,
  });

  return {
    ...plan,
    warnings,
    ok: true,
    game: GAME_ID,
    evalMode: "live_daemon_slot",
    spiritBreakdownSource,
    spiritTotal: snap.spiritTotal,
    spiritReserved: snap.spiritReserved,
    spiritUnreserved: snap.spiritUnreserved,
    reservationsSum,
    ...(unaccountedSpirit !== 0 ? { unaccountedSpirit } : {}),
    ...(isWeGameImport ? { isWeGameImport: true } : {}),
    ...(missingSpiritCommand !== undefined ? { missingSpiritCommand } : {}),
    ...(charLevel !== undefined ? { charLevel } : {}),
    mana,
    life,
    energyShield,
    hasBloodMagic,
    isCI,
    currentReservations,
    duplicateFreeGroups,
    ws2Populated,
    ws2TreeConfigured,
    breakdownReservations,
    excludedIncompatible: excluded,
    skillGroupCount: groups.length,
    applied: false,
  };
}

async function handleLiveSpiritRpc(
  host: DaemonRpcHost,
  params: Readonly<DaemonRpcParsedParams<"spirit">>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(nonBlankString(params.target));
  host.requireLoadedSlot(target);
  const metric = nonBlankString(params.metric) ?? "CombinedDPS";
  const fullRepack = params.full_repack === true;
  const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });
  return runOnSlot(host, target, (worker) =>
    runLiveSpiritAudit(worker, {
      target,
      metric,
      fullRepack,
      catalog,
      engineDir: host.engineDir,
    }),
  );
}

export function registerRebalanceRuneRpcHandlers(host: DaemonRpcHost): void {
  // Alias `rpc` -> `bridge_rpc` for Python-Oracle compatibility (`trade_generate_query`, etc.).
  host.registerRpcHandler("rpc", async (params) => {
    const res = await host.runBridgeRpc(params);
    return isRecord(res.result) ? res.result : res;
  });

  host.registerRpcHandler("rune_rank", async (params) => {
    const target = nonBlankString(params.target);
    const rec = host.requireLoadedSlot(target);
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });
    const report = await runOnSlot(host, target, async (worker) => {
      const gate = await ensureSlotRedTextGate(rec, worker);
      const decision = enforceSlotRedTextGate(rec, gate, { ack, autonomous });
      const out = await evaluateRunesLive(worker, {
        catalog,
        slot: nonBlankString(params.slot),
        itemType: nonBlankString(params.item_type),
        baseName: nonBlankString(params.base_name),
        charLevel: params.level ?? undefined,
        isShaman: params.shaman ?? undefined,
        metric: nonBlankString(params.metric),
        maxBudgetEx: params.budget ?? undefined,
        limit: params.limit ?? 12,
        topLiveEval: params.top_live_eval ?? undefined,
      });
      return stampRedTextGateDecision(
        {
          ...out,
          ok: true,
          game: GAME_ID,
          patch: catalog.version,
        },
        decision,
      );
    });
    return report;
  });

  host.registerRpcHandler("rank_instill", async (params) => {
    const target = nonBlankString(params.target);
    const rec = host.requireLoadedSlot(target);
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });
    return runOnSlot(host, target, async (worker) => {
      const gate = await ensureSlotRedTextGate(rec, worker);
      const decision = enforceSlotRedTextGate(rec, gate, { ack, autonomous });
      const out = await evaluateInstillsLive(worker, {
        catalog,
        metric: nonBlankString(params.metric) ?? "CombinedDPS",
        maxBudgetEx: params.budget ?? undefined,
        limit: params.limit ?? 15,
        topLiveEval: params.top_live_eval ?? 20,
        ignoreCorrupted: params.ignore_corrupted === true,
        engineDir: host.engineDir,
      });
      return stampRedTextGateDecision(
        {
          ...out,
          ok: true,
          game: GAME_ID,
          patch: catalog.version,
        },
        decision,
      );
    });
  });

  host.registerRpcHandler("fix_gaps", async (params) => {
    const target = nonBlankString(params.target);
    const rec = host.requireLoadedSlot(target);
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    const overcapTarget = params.overcap ?? 20;
    const chaosTarget = params.chaos_target ?? params.chaos_floor ?? 75;
    const apply = params.apply === true;
    const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });

    return runOnSlot(host, target, async (worker) => {
      const gateRev = rec.rev;
      const gate = await ensureSlotRedTextGate(rec, worker);
      const decision = enforceSlotRedTextGate(rec, gate, { ack, autonomous, expectedRev: gateRev });
      const run = () => runLiveFixGaps(worker, catalog, { overcapTarget, chaosTarget, apply });
      const res = await (apply ? run() : runKeepingRev(rec, run));
      const stamped = stampRedTextGateDecision({ ...res }, decision);
      if (apply) {
        await refreshSlotRedTextGate(rec, worker).catch(() => markSlotRedTextProbeDegraded(rec));
      }
      return stamped;
    });
  });

  host.registerRpcHandler("spirit", (params) => handleLiveSpiritRpc(host, params));

  host.registerRpcHandler("craft_for_slot", async (params) => {
    const target = nonBlankString(params.target);
    const rec = host.requireLoadedSlot(target);
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    const slot = nonBlankString(params.slot);
    const budgetEx = params.budgetEx ?? undefined;
    if (slot === undefined || budgetEx === undefined || budgetEx <= 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "craft_for_slot requires 'slot' and positive 'budgetEx'.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const candidates = parseCandidateBundles(params.candidates);
    const engine = loadCraftEngine({ assetsDir: host.assetsDir, env: host.getEnv() });
    const rawRealm = nonBlankString(params.realm);
    const realm = rawRealm === "tw" || rawRealm === "cn" ? rawRealm : "intl";

    return runOnSlot(host, target, async (worker) => {
      const gate = await ensureSlotRedTextGate(rec, worker);
      const decision = enforceSlotRedTextGate(rec, gate, { ack, autonomous });
      const out = await optimizeCraftForSlot({
        slot,
        budgetEx,
        engine,
        candidates,
        worker,
        realm,
        nSims: params.nSims ?? undefined,
        seed: params.seed ?? undefined,
      });
      return stampRedTextGateDecision({ ...out }, decision);
    });
  });
}
