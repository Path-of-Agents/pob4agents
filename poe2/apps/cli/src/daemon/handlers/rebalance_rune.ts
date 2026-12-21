// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  type AnalyzerWorker,
  appendRedTextGateWarningIfNeeded,
  auditCampaignQuestRewards,
  type CraftSlotCandidateBundle,
  ensureSlotRedTextGate,
  evaluateInstillsLive,
  evaluateRunesLive,
  inspectSkillGroups,
  markSlotRedTextProbeDegraded,
  optimizeCraftForSlot,
  refreshSlotRedTextGate,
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
import { parseTreeVersionTuple } from "@pob4agents/game-data";
import { loadQuestRewardsDualAbi, normalizeSlotName, resolveGameDir } from "@pob4agents/lua-bridge";
import {
  buildDeficitOptionsFromReservations,
  buildOfflineSpiritPackOptions,
  CAMPAIGN_SPIRIT_QUESTS,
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
    const worker = wrapBridgeClientAsAnalyzerWorker(client, rec, host.engineDir, () =>
      host.persistSlotsRecovery(),
    );
    const result = await fn(worker);
    return Object.fromEntries(Object.entries(result));
  });
}

function parseCandidateBundles(raw: unknown): CraftSlotCandidateBundle[] {
  if (!isUnknownArray(raw)) {
    return [];
  }
  const out: CraftSlotCandidateBundle[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    const baseName = readNonBlankString(item, "baseName");
    const rawTargets = isUnknownArray(item.targets)
      ? item.targets.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];
    if (baseName === undefined || rawTargets.length === 0) {
      continue;
    }
    out.push({
      label: readNonBlankString(item, "label") ?? `${baseName} (${rawTargets.join(", ")})`,
      baseName,
      ilvl: readOptionalNumber(item, "ilvl") ?? 82,
      targets: rawTargets,
      estimatedDpsGainPct: readOptionalNumber(item, "estimatedDpsGainPct"),
      estimatedEhpGainPct: readOptionalNumber(item, "estimatedEhpGainPct"),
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

function extractCampaignSpiritFlags(
  configPayload: Readonly<Record<string, unknown>>,
  isWeGameImport: boolean,
  charLevel: number | undefined,
  engineDir?: string | undefined,
): Readonly<Record<string, boolean>> {
  const rawValues = new Map<string, unknown>();
  if (isUnknownArray(configPayload.sections)) {
    for (const sec of configPayload.sections) {
      if (!isRecord(sec) || !isUnknownArray(sec.items)) continue;
      for (const item of sec.items) {
        if (!isRecord(item)) continue;
        const varName = readNonBlankString(item, "var");
        if (varName !== undefined && Object.hasOwn(item, "value")) {
          rawValues.set(varName, item.value);
        }
      }
    }
  }
  for (const bagKey of ["vars", "inputs"] as const) {
    const bag = configPayload[bagKey];
    if (isRecord(bag)) {
      for (const [k, v] of Object.entries(bag)) {
        rawValues.set(k, v);
      }
    }
  }

  const hasExplicitQuestState = CAMPAIGN_SPIRIT_QUESTS.some(([varName]) => rawValues.has(varName));
  if (!hasExplicitQuestState && !(isWeGameImport && charLevel !== undefined && charLevel >= 65)) {
    return {};
  }

  // Delegate customMods attribution to auditCampaignQuestRewards so users who already added
  // `+100 to Spirit` in customMods are not falsely flagged as missing campaign Spirit quests.
  const spiritQuestMeta = CAMPAIGN_SPIRIT_QUESTS.map(([key, label, gain]) => ({
    key,
    configKey: key,
    act: label.split(":")[0]?.trim() ?? "Campaign",
    area: label,
    stat: `+${gain} to Spirit`,
    useConfig: true,
    isPermanent: true,
  }));
  const audited = auditCampaignQuestRewards(configPayload, {
    engineDir,
    questMetadata: spiritQuestMeta,
  });
  const missedSet = new Set(audited.missedRewards.map((r) => r.key));
  const flags: Record<string, boolean> = {};
  for (const [varName] of CAMPAIGN_SPIRIT_QUESTS) {
    if (missedSet.has(varName) && (rawValues.get(varName) === false || isWeGameImport)) {
      flags[varName] = false;
    } else if (rawValues.get(varName) === true) {
      flags[varName] = true;
    }
  }
  return flags;
}

function buildSpiritAuditWarnings(params: {
  readonly baseWarnings: readonly string[];
  readonly breakdownProbeOk: boolean;
  readonly emptyWithReserved: boolean;
  readonly breakdownDegraded: boolean;
  readonly isDeficit: boolean;
  readonly hasDeficitOptions: boolean;
  readonly spiritTotal: number;
  readonly spiritReserved: number;
  readonly spiritUnreserved: number;
  readonly expectedDemanded: number;
  readonly reservationsSum: number;
  readonly unaccountedSpirit: number;
}): string[] {
  const warnings = [...params.baseWarnings];
  if (!params.breakdownProbeOk) {
    warnings.push(
      "[spirit-breakdown-degraded] Engine get_spirit_breakdown probe failed or returned an invalid payload; active Spirit reservations could not be verified.",
    );
  } else if (params.emptyWithReserved) {
    warnings.push(
      `[spirit-breakdown-degraded] Engine reported reserved Spirit (${params.spiritReserved}/${params.spiritTotal}) but get_spirit_breakdown returned 0 active reservations (sum=${params.reservationsSum}); inspect enabled auras manually.`,
    );
  } else if (params.unaccountedSpirit !== 0) {
    const deltaStr =
      params.unaccountedSpirit > 0
        ? `+${params.unaccountedSpirit}`
        : String(params.unaccountedSpirit);
    warnings.push(
      `[spirit-breakdown-gap] Engine reports ${params.expectedDemanded} Spirit reserved (${params.spiritTotal} total, ${params.spiritUnreserved} unreserved), while listed active skills + Spirit supports sum to ${params.reservationsSum} Spirit (unaccounted delta: ${deltaStr} Spirit; inspect extra item/tree Spirit reservations or reservation-multiplier supports).`,
    );
  }
  if (params.isDeficit && !params.hasDeficitOptions && !params.breakdownDegraded) {
    warnings.push(
      `[spirit-deficit-no-removable] Spirit is in deficit (${params.spiritUnreserved} unreserved) with no removable reservation entries detected; not recommending additional Spirit reservations.`,
    );
  }
  return warnings;
}

function detectMainSkillDamageStyle(
  groups: readonly Readonly<Record<string, unknown>>[],
  mainIdx: number,
): { readonly mainSkillIsAttack: boolean; readonly mainSkillIsSpell: boolean } {
  let mainSkillIsAttack = false;
  let mainSkillIsSpell = false;
  const mainGroup = groups[mainIdx - 1];
  if (mainGroup !== undefined && mainGroup.enabled !== false && isUnknownArray(mainGroup.gems)) {
    for (const g of mainGroup.gems) {
      if (!isRecord(g) || g.enabled === false || g.isSupport === true) {
        continue;
      }
      const gName = readNonBlankString(g, "name") ?? readNonBlankString(g, "nameSpec") ?? "";
      if (
        /\b(?:slam|strike|shot|arrow|boneshatter|sunder|stampede|hammer|earthquake|whirling|flurry|shards|cleave|attack)\b/i.test(
          gName,
        )
      ) {
        mainSkillIsAttack = true;
      }
      if (
        /\b(?:spark|arc|fireball|comet|frostbolt|ice nova|essence drain|contagion|detonate|hexblast|conduit|eye of winter|ball lightning|flame wall|ember|incinerate|cold snap|spell)\b/i.test(
          gName,
        )
      ) {
        mainSkillIsSpell = true;
      }
    }
  }
  return { mainSkillIsAttack, mainSkillIsSpell };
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
  const isCI = life <= 1 && energyShield > 0;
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
  const { mainSkillIsAttack, mainSkillIsSpell } = detectMainSkillDamageStyle(groups, mainIdx);

  const deficit = spiritDeficit(snap);
  const rawOptions = buildOfflineSpiritPackOptions(catalog.spiritSupports, metric);
  const { compatible, excluded } = filterCompatibleSpiritOptions(rawOptions, {
    hasBloodMagic,
    mana,
    life,
    energyShield,
    isCI,
    mainSkillIsAttack,
    mainSkillIsSpell,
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
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(readNonBlankString(params, "target"));
  host.requireLoadedSlot(target);
  const metric = readNonBlankString(params, "metric") ?? "CombinedDPS";
  const fullRepack = readOptionalBoolean(params, "full_repack") === true;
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
    const target = readNonBlankString(params, "target");
    const rec = host.requireLoadedSlot(target);
    const ack = readNonBlankString(params, "red_text_ack");
    const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });
    const report = await runOnSlot(host, target, async (worker) => {
      const gate = await ensureSlotRedTextGate(rec, worker);
      const out = await evaluateRunesLive(worker, {
        catalog,
        slot: readNonBlankString(params, "slot"),
        itemType: readNonBlankString(params, "item_type"),
        baseName: readNonBlankString(params, "base_name"),
        charLevel: readOptionalNumber(params, "level"),
        isShaman: readOptionalBoolean(params, "shaman"),
        metric: readNonBlankString(params, "metric"),
        maxBudgetEx: readOptionalNumber(params, "budget"),
        limit: readOptionalNumber(params, "limit") ?? 12,
        topLiveEval: readOptionalNumber(params, "top_live_eval") ?? 28,
      });
      return appendRedTextGateWarningIfNeeded(rec, gate, ack, {
        ...out,
        ok: true,
        game: GAME_ID,
        patch: catalog.version,
      });
    });
    return report;
  });

  host.registerRpcHandler("rank_instill", async (params) => {
    const target = readNonBlankString(params, "target");
    const rec = host.requireLoadedSlot(target);
    const ack = readNonBlankString(params, "red_text_ack");
    const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });
    return runOnSlot(host, target, async (worker) => {
      const gate = await ensureSlotRedTextGate(rec, worker);
      const out = await evaluateInstillsLive(worker, {
        catalog,
        metric: readNonBlankString(params, "metric") ?? "CombinedDPS",
        maxBudgetEx: readOptionalNumber(params, "budget"),
        limit: readOptionalNumber(params, "limit") ?? 15,
        topLiveEval: readOptionalNumber(params, "top_live_eval") ?? 20,
        ignoreCorrupted: readOptionalBoolean(params, "ignore_corrupted") === true,
        engineDir: host.engineDir,
      });
      return appendRedTextGateWarningIfNeeded(rec, gate, ack, {
        ...out,
        ok: true,
        game: GAME_ID,
        patch: catalog.version,
      });
    });
  });

  host.registerRpcHandler("fix_gaps", async (params) => {
    const target = readNonBlankString(params, "target");
    const rec = host.requireLoadedSlot(target);
    const ack = readNonBlankString(params, "red_text_ack");
    const overcapTarget = readOptionalNumber(params, "overcap") ?? 20;
    const chaosTarget = readOptionalNumber(params, "chaos_target") ?? 0;
    const apply = readOptionalBoolean(params, "apply") === true;
    const catalog = loadRuneInstillCatalog({ assetsDir: host.assetsDir, env: host.getEnv() });

    return runOnSlot(host, target, async (worker) => {
      const gateRev = rec.rev;
      const gate = await ensureSlotRedTextGate(rec, worker);
      const run = () => runLiveFixGaps(worker, catalog, { overcapTarget, chaosTarget, apply });
      const res = await (apply ? run() : runKeepingRev(rec, run));
      const stamped = appendRedTextGateWarningIfNeeded(rec, gate, ack, { ...res }, gateRev);
      if (apply) {
        await refreshSlotRedTextGate(rec, worker).catch(() => markSlotRedTextProbeDegraded(rec));
      }
      return stamped;
    });
  });

  host.registerRpcHandler("spirit", (params) => handleLiveSpiritRpc(host, params));

  host.registerRpcHandler("craft_for_slot", async (params) => {
    const target = readNonBlankString(params, "target");
    const rec = host.requireLoadedSlot(target);
    const ack = readNonBlankString(params, "red_text_ack");
    const slot = readNonBlankString(params, "slot");
    const budgetEx = readOptionalNumber(params, "budgetEx");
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
    const rawRealm = readNonBlankString(params, "realm");
    const realm = rawRealm === "tw" || rawRealm === "cn" ? rawRealm : "intl";

    return runOnSlot(host, target, async (worker) => {
      const gate = await ensureSlotRedTextGate(rec, worker);
      const out = await optimizeCraftForSlot({
        slot,
        budgetEx,
        engine,
        candidates,
        worker,
        realm,
        nSims: readOptionalNumber(params, "nSims"),
        seed: readOptionalNumber(params, "seed"),
      });
      return appendRedTextGateWarningIfNeeded(rec, gate, ack, { ...out });
    });
  });
}
