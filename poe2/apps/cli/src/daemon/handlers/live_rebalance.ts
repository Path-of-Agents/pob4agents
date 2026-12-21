// SPDX-License-Identifier: GPL-3.0-only

import {
  type AnalyzerWorker,
  discoverRuntimeTreeTopology,
  type RuntimeTreeTopology,
  resolveJewelRadius,
} from "@pob4agents/analyzer";
import { isRecord, ownValue, readNonBlankString, readOptionalNumber } from "@pob4agents/core";
import { BuildTransaction, captureDigest } from "@pob4agents/lua-bridge";
import { MAX_CHARACTER_LEVEL } from "@pob4agents/schema";
import {
  type AttributeKey,
  type AttributeNodeInfo,
  allHardFloorsMet,
  applyRunesToItemRaw,
  auditResistances,
  buildStage5Fallback,
  type EquippedSlotAudit,
  effectiveAttrDeficits,
  type FixGapsReport,
  isUnknownArray,
  type RuneInstillCatalog,
  resistanceHardDeficits,
  resistanceOvercapNeeds,
  resolveItemAugmentTypes,
  type StatSnapshot,
  solveFixGaps,
  spiritDeficit,
  statSnapshotFromPobStats,
  stripReplaceableRunesFromItemRaw,
} from "@pob4agents/solvers";

const CHARM_SLOTS: ReadonlySet<string> = new Set(["Charm 1", "Charm 2", "Charm 3"]);
const FLASK_SLOTS: ReadonlySet<string> = new Set(["Flask 1", "Flask 2"]);
const CATALYST_SLOTS: ReadonlySet<string> = new Set([
  "amulet",
  "ring 1",
  "ring 2",
  "ring 3",
  "belt",
]);
const WEAPON_SLOT_NAMES: ReadonlySet<string> = new Set([
  "weapon 1",
  "weapon 2",
  "weapon 1 swap",
  "weapon 2 swap",
  "weapon 1 set 3",
  "weapon 2 set 3",
]);
const ATTR_NAME_TO_IDX: Readonly<Record<AttributeKey, number>> = {
  str: 1,
  dex: 2,
  int: 3,
};
const GIANTS_BLOOD_RE = /giant'?s\s+blood/i;
const RADIUS_JEWEL_RE =
  /(?:from nothing|controlled metamorphosis|against the darkness|time-lost|undying hate|heroic tragedy|radius:)/i;

function parseOverrideAttr(rawOv: unknown): AttributeKey | null {
  if (typeof rawOv === "number") {
    if (rawOv === 1) return "str";
    if (rawOv === 2) return "dex";
    if (rawOv === 3) return "int";
    return null;
  }
  if (typeof rawOv === "string") {
    const low = rawOv.trim().toLowerCase();
    if (low === "1" || low === "str" || low === "strength") return "str";
    if (low === "2" || low === "dex" || low === "dexterity") return "dex";
    if (low === "3" || low === "int" || low === "intelligence") return "int";
    return null;
  }
  if (isRecord(rawOv)) {
    const name =
      `${readNonBlankString(rawOv, "name") ?? ""} ${readNonBlankString(rawOv, "attr") ?? ""}`.toLowerCase();
    if (name.includes("str")) return "str";
    if (name.includes("dex")) return "dex";
    if (name.includes("int")) return "int";
    if ((readOptionalNumber(rawOv, "grantedStrength") ?? 0) > 0) return "str";
    if ((readOptionalNumber(rawOv, "grantedDexterity") ?? 0) > 0) return "dex";
    if ((readOptionalNumber(rawOv, "grantedIntelligence") ?? 0) > 0) return "int";
  }
  return null;
}

async function readWorkerStats(worker: AnalyzerWorker): Promise<Record<string, unknown>> {
  const res = await worker.call("get_stats", {});
  return isRecord(res.stats) ? res.stats : res;
}

async function readLiveSnapshot(
  worker: AnalyzerWorker,
  params: {
    readonly hasWs2Equip: boolean;
    readonly level: number;
    readonly ascendancy: string;
    readonly giantsBlood: boolean;
  },
): Promise<StatSnapshot> {
  const ws1Stats = await readWorkerStats(worker);
  let ws2Stats: Record<string, unknown> | null = null;
  if (params.hasWs2Equip) {
    await worker.call("set_weapon_swap", { on: true });
    ws2Stats = await readWorkerStats(worker);
    await worker.call("set_weapon_swap", { on: false });
  }
  return statSnapshotFromPobStats(ws1Stats, {
    level: params.level,
    ascendancy: params.ascendancy,
    giantsBlood: params.giantsBlood,
    ws2Stats,
  });
}

interface LiveSlotAuditEntry {
  readonly audit: EquippedSlotAudit;
  readonly strippedRawText: string;
  readonly strippedRunes: readonly string[];
}

function collectAttributeNodes(
  nodesMap: Readonly<Record<string, unknown>>,
  allocatedNodes: readonly unknown[],
  overrides: Readonly<Record<string, unknown>>,
  nodeModes: Readonly<Record<string, unknown>>,
  ws1Set: ReadonlySet<number>,
  ws2Set: ReadonlySet<number>,
  ws3Set: ReadonlySet<number>,
  radiusJewelNodes: readonly number[],
  radiusProtection: number,
): AttributeNodeInfo[] {
  const jewelCoords: Array<readonly [number, number]> = [];
  for (const jnid of radiusJewelNodes) {
    const jnd = ownValue(nodesMap, String(jnid));
    if (isRecord(jnd)) {
      const x = readOptionalNumber(jnd, "x");
      const y = readOptionalNumber(jnd, "y");
      if (x !== undefined && y !== undefined) {
        jewelCoords.push([x, y]);
      }
    }
  }

  const out: AttributeNodeInfo[] = [];
  for (const rawNid of allocatedNodes) {
    if (typeof rawNid !== "number" || !Number.isFinite(rawNid)) {
      continue;
    }
    const nid = Math.trunc(rawNid);
    const nd = ownValue(nodesMap, String(nid));
    if (!isRecord(nd)) {
      continue;
    }
    const isAttrNode =
      nd.attribute === true ||
      nd.isAttribute === true ||
      readNonBlankString(nd, "name")?.toLowerCase() === "attribute";
    if (!isAttrNode) {
      continue;
    }
    const curAttr = parseOverrideAttr(ownValue(overrides, String(nid)));
    if (curAttr === null) {
      continue;
    }
    const rawMode = readOptionalNumber(nodeModes, String(nid));
    const modeNum =
      rawMode !== undefined
        ? Math.trunc(rawMode)
        : ws1Set.has(nid)
          ? 1
          : ws2Set.has(nid)
            ? 2
            : ws3Set.has(nid)
              ? 3
              : 0;
    const allocMode: 0 | 1 | 2 | 3 = modeNum === 1 ? 1 : modeNum === 2 ? 2 : modeNum === 3 ? 3 : 0;

    let inRadiusJewel = false;
    const nx = readOptionalNumber(nd, "x");
    const ny = readOptionalNumber(nd, "y");
    if (jewelCoords.length > 0 && nx !== undefined && ny !== undefined) {
      for (const [jx, jy] of jewelCoords) {
        if (Math.hypot(nx - jx, ny - jy) <= radiusProtection) {
          inRadiusJewel = true;
          break;
        }
      }
    }
    out.push({ nodeId: nid, currentAttr: curAttr, allocMode, inRadiusJewel });
  }
  return out;
}

export interface RunLiveFixGapsOptions {
  readonly overcapTarget: number;
  readonly chaosTarget: number;
  readonly apply?: boolean | undefined;
  readonly topologyOverride?: RuntimeTreeTopology | undefined;
}

export interface LiveFixGapsResult extends FixGapsReport {
  readonly evalMode: "live_cow";
  readonly applied: boolean;
  readonly cowRollbackVerified: boolean | null;
  readonly rev?: number | undefined;
  readonly undoDepth?: number | undefined;
  readonly redoDepth?: number | undefined;
}

interface EquippedSlotsAuditResult {
  readonly liveSlots: readonly LiveSlotAuditEntry[];
  readonly radiusJewelNodes: readonly number[];
  readonly activeCharmSlots: readonly string[];
  readonly hasWs2Equip: boolean;
}

async function auditEquippedSlotsLive(
  worker: AnalyzerWorker,
  listing: Readonly<Record<string, unknown>>,
  catalog: RuneInstillCatalog,
  isShaman: boolean,
): Promise<EquippedSlotsAuditResult> {
  const itemsById = new Map<number, Readonly<Record<string, unknown>>>();
  if (isUnknownArray(listing.items)) {
    for (const it of listing.items) {
      if (isRecord(it)) {
        const id = readOptionalNumber(it, "id");
        if (id !== undefined) {
          itemsById.set(Math.trunc(id), it);
        }
      }
    }
  }

  const radiusJewelNodes: number[] = [];
  const activeCharmSlots: string[] = [];
  const liveSlots: LiveSlotAuditEntry[] = [];
  let hasWs2Equip = false;

  const rawSlots = isUnknownArray(listing.slots) ? listing.slots : [];
  for (const sl of rawSlots) {
    if (!isRecord(sl)) continue;
    const slotName = readNonBlankString(sl, "name");
    const selId =
      readOptionalNumber(sl, "selItemId") ??
      readOptionalNumber(sl, "selectedId") ??
      readOptionalNumber(sl, "itemId") ??
      0;
    if (slotName === undefined || selId <= 0) continue;
    const itemId = Math.trunc(selId);
    const meta = itemsById.get(itemId);
    if (meta === undefined) continue;

    const rawRes: Record<string, unknown> = await worker
      .call("item_raw", { id: itemId })
      .catch((): Record<string, unknown> => ({}));
    const rawText = readNonBlankString(rawRes, "raw") ?? readNonBlankString(meta, "raw") ?? "";

    if (CHARM_SLOTS.has(slotName)) {
      if (sl.active === true) activeCharmSlots.push(slotName);
      continue;
    }
    if (FLASK_SLOTS.has(slotName)) {
      continue;
    }
    const nodeId = readOptionalNumber(sl, "nodeId");
    if (nodeId !== undefined && nodeId > 0) {
      if (RADIUS_JEWEL_RE.test(rawText)) {
        radiusJewelNodes.push(Math.trunc(nodeId));
      }
      continue;
    }
    if (slotName === "Weapon 1 Swap" || slotName === "Weapon 2 Swap") {
      hasWs2Equip = true;
    }

    const itemType = readNonBlankString(meta, "type") ?? "";
    const baseName = readNonBlankString(meta, "baseName") ?? "";
    const name = readNonBlankString(meta, "name") ?? baseName;
    const rarity = readNonBlankString(meta, "rarity") ?? "RARE";
    const parity = resolveItemAugmentTypes({
      itemType,
      rawText,
      baseName,
      socketBoundNames: catalog.socketBoundNames,
    });
    const stripped = stripReplaceableRunesFromItemRaw(rawText, catalog, {
      itemType,
      baseName,
      isShaman,
    });
    const editableSocketCount = parity.isMirrored
      ? 0
      : Math.max(0, parity.runeSocketCount - stripped.preservedBoundRunes.length);
    const slotLow = slotName.toLowerCase();

    liveSlots.push({
      strippedRawText: stripped.strippedRawText,
      strippedRunes: stripped.strippedRunes,
      audit: {
        slotName,
        itemId,
        name,
        baseName,
        rarity: rarity.toUpperCase(),
        itemType,
        rawText,
        parity,
        editableSocketCount,
        preservedBoundRunes: stripped.preservedBoundRunes,
        catalystEligible:
          CATALYST_SLOTS.has(slotLow) &&
          !parity.isMirrored &&
          !parity.isCorrupted &&
          !parity.isSanctified,
        isWeaponSlot: WEAPON_SLOT_NAMES.has(slotLow),
      },
    });
  }

  return { liveSlots, radiusJewelNodes, activeCharmSlots, hasWs2Equip };
}

async function applyPlanStagesLive(
  worker: AnalyzerWorker,
  report: FixGapsReport,
  liveSlots: readonly LiveSlotAuditEntry[],
  catalog: RuneInstillCatalog,
  charLevel: number,
  isShaman: boolean,
  warnings: string[],
): Promise<void> {
  for (const sw of report.stage1.swaps) {
    await worker.call("tree_attribute", {
      id: sw.nodeId,
      attribute: ATTR_NAME_TO_IDX[sw.toAttr],
    });
  }

  const bySlot = new Map<string, string[]>();
  for (const asgn of report.stage2.assignments) {
    const list = bySlot.get(asgn.slotName) ?? [];
    list.push(asgn.runeName);
    bySlot.set(asgn.slotName, list);
  }

  for (const entry of liveSlots) {
    const newRunes = bySlot.get(entry.audit.slotName) ?? [];
    if (newRunes.length === 0 && entry.strippedRunes.length === 0) {
      continue;
    }
    const fullRunes = [...entry.audit.preservedBoundRunes, ...newRunes];
    const rendered = applyRunesToItemRaw(entry.strippedRawText, fullRunes, catalog, {
      itemType: entry.audit.itemType,
      baseName: entry.audit.baseName,
      charLevel,
      isShaman,
      allowOverwriteBound: true,
    });
    if (!rendered.ok) {
      warnings.push(
        `Skipped live rune write for ${entry.audit.slotName}: ${rendered.error.message}`,
      );
      continue;
    }
    await worker.call("add_item", {
      raw: rendered.value,
      slotName: entry.audit.slotName,
    });
  }
}

async function executeLiveFixGapsTransaction(
  worker: AnalyzerWorker,
  params: {
    readonly slotAudit: EquippedSlotsAuditResult;
    readonly attrNodes: readonly AttributeNodeInfo[];
    readonly catalog: RuneInstillCatalog;
    readonly level: number;
    readonly ascendancy: string;
    readonly isShaman: boolean;
    readonly giantsBlood: boolean;
    readonly overcapTarget: number;
    readonly chaosTarget: number;
    readonly apply: boolean;
  },
): Promise<{
  readonly report: FixGapsReport;
  readonly afterVerified: StatSnapshot;
  readonly applied: boolean;
  readonly cowRollbackVerified: boolean | null;
  readonly extraWarnings: readonly string[];
}> {
  const extraWarnings: string[] = [];
  const snapOpts = {
    hasWs2Equip: params.slotAudit.hasWs2Equip,
    level: params.level,
    ascendancy: params.ascendancy,
    giantsBlood: params.giantsBlood,
  };
  const beforeDigest = await captureDigest(worker);
  const tx = new BuildTransaction(worker, {
    scope: "ACTIVE_SETS",
    willCommit: params.apply,
  });
  await tx.begin(beforeDigest);

  let settled = false;
  try {
    for (const cname of params.slotAudit.activeCharmSlots) {
      await worker.call("set_slot_active", { slotName: cname, active: false }).catch(() => null);
    }

    const currentSnap = await readLiveSnapshot(worker, snapOpts);

    let anyStripped = false;
    for (const entry of params.slotAudit.liveSlots) {
      if (entry.strippedRunes.length > 0) {
        await worker.call("add_item", {
          raw: entry.strippedRawText,
          slotName: entry.audit.slotName,
        });
        anyStripped = true;
      }
    }
    const bareSnap = anyStripped ? await readLiveSnapshot(worker, snapOpts) : currentSnap;

    const slots = params.slotAudit.liveSlots.map((e) => e.audit);
    const report = solveFixGaps({
      current: currentSnap,
      bareNet: bareSnap,
      slots,
      attrNodes: params.attrNodes,
      catalog: params.catalog,
      overcapTarget: params.overcapTarget,
      chaosTarget: params.chaosTarget,
    });

    const hasMutations = report.stage1.swaps.length > 0 || report.stage2.assignments.length > 0;

    if (!hasMutations) {
      const chk = await tx.rollbackVerified(beforeDigest);
      settled = true;
      if (chk.fallback !== undefined) {
        extraWarnings.push(chk.fallback);
      }
      if (params.apply) {
        extraWarnings.push(
          "No Stage-1 attribute swaps or Stage-2 rune changes required; build left unchanged.",
        );
      }
      return {
        report,
        afterVerified: currentSnap,
        applied: false,
        cowRollbackVerified: chk.verified && chk.fallback === undefined,
        extraWarnings,
      };
    }

    await applyPlanStagesLive(
      worker,
      report,
      params.slotAudit.liveSlots,
      params.catalog,
      params.level,
      params.isShaman,
      extraWarnings,
    );
    const afterVerified = await readLiveSnapshot(worker, snapOpts);

    if (params.apply) {
      for (const cname of params.slotAudit.activeCharmSlots) {
        await worker.call("set_slot_active", { slotName: cname, active: true }).catch(() => null);
      }
      const afterCode = await tx.commit();
      settled = true;
      worker.slotHistory?.recordCommit(tx.beforeCode, afterCode.length > 0 ? afterCode : null);
      return {
        report,
        afterVerified,
        applied: true,
        cowRollbackVerified: null,
        extraWarnings,
      };
    }

    const chk = await tx.rollbackVerified(beforeDigest);
    settled = true;
    if (chk.fallback !== undefined) {
      extraWarnings.push(chk.fallback);
    }
    return {
      report,
      afterVerified,
      applied: false,
      cowRollbackVerified: chk.verified && chk.fallback === undefined,
      extraWarnings,
    };
  } finally {
    if (!settled) {
      await tx.rollback();
    }
  }
}

/**
 * Execute genuine Step-0 live net-gap analysis, live PoB2 `afterVerified` verification
 * (applying Stage-1 attribute swaps + Stage-2 rune assignments in CoW), and optional
 * `--apply` commit with `SlotHistory` revision bumping.
 */
export async function runLiveFixGaps(
  worker: AnalyzerWorker,
  catalog: RuneInstillCatalog,
  options: RunLiveFixGapsOptions,
): Promise<LiveFixGapsResult> {
  const warnings: string[] = [];
  const apply = options.apply === true;
  const info = await worker.call("get_build_info", {});
  const level = Math.max(
    1,
    Math.min(MAX_CHARACTER_LEVEL, Math.trunc(readOptionalNumber(info, "level") ?? 90)),
  );
  const ascendancy =
    readNonBlankString(info, "ascendClassName") ?? readNonBlankString(info, "ascendancyName") ?? "";
  const isShaman = ascendancy.toLowerCase() === "shaman";

  const listing = await worker.call("list_items", {});
  const tstate = await worker.call("get_tree_state", {});
  const tdata = await worker.call("tree_data", {});
  const wsState: Record<string, unknown> = await worker
    .call("get_weapon_set_state", {})
    .catch((): Record<string, unknown> => ({}));
  const nodesMap = isRecord(tdata.nodes) ? tdata.nodes : {};
  const allocatedNodes = isUnknownArray(tstate.allocatedNodes) ? tstate.allocatedNodes : [];

  let giantsBlood = false;
  for (const rawNid of allocatedNodes) {
    if (typeof rawNid !== "number") continue;
    const nd = nodesMap[String(Math.trunc(rawNid))];
    if (isRecord(nd) && GIANTS_BLOOD_RE.test(readNonBlankString(nd, "name") ?? "")) {
      giantsBlood = true;
    }
  }

  const slotAudit = await auditEquippedSlotsLive(worker, listing, catalog, isShaman);
  if (slotAudit.activeCharmSlots.length > 0) {
    warnings.push(
      "Hit-triggered Charm(s) deactivated for permanent resistance & overcap calculation.",
    );
  }

  const overrides = isRecord(wsState.hashOverrides)
    ? wsState.hashOverrides
    : isRecord(tstate.overrides)
      ? tstate.overrides
      : {};
  const nodeModes = isRecord(wsState.nodeModes) ? wsState.nodeModes : {};
  const ws1Set = new Set<number>(
    isUnknownArray(wsState.weaponSet1Nodes)
      ? wsState.weaponSet1Nodes.filter((n): n is number => typeof n === "number")
      : [],
  );
  const ws2Set = new Set<number>(
    isUnknownArray(wsState.weaponSet2Nodes)
      ? wsState.weaponSet2Nodes.filter((n): n is number => typeof n === "number")
      : [],
  );
  const ws3Set = new Set<number>(
    isUnknownArray(wsState.weaponSet3Nodes)
      ? wsState.weaponSet3Nodes.filter((n): n is number => typeof n === "number")
      : [],
  );
  let radiusProtection = resolveJewelRadius(options.topologyOverride, "massive").outer;
  if (slotAudit.radiusJewelNodes.length > 0) {
    const treeVersion = readNonBlankString(info, "treeVersion");
    const topology = await discoverRuntimeTreeTopology(worker, {
      topologyOverride: options.topologyOverride,
      treeVersion,
    });
    radiusProtection = topology.maxJewelRadius ?? resolveJewelRadius(topology, "massive").outer;
  }

  const attrNodes = collectAttributeNodes(
    nodesMap,
    allocatedNodes,
    overrides,
    nodeModes,
    ws1Set,
    ws2Set,
    ws3Set,
    slotAudit.radiusJewelNodes,
    radiusProtection,
  );

  const txOut = await executeLiveFixGapsTransaction(worker, {
    slotAudit,
    attrNodes,
    catalog,
    level,
    ascendancy,
    isShaman,
    giantsBlood,
    overcapTarget: options.overcapTarget,
    chaosTarget: options.chaosTarget,
    apply,
  });

  const afterVerified = txOut.afterVerified;
  const finalHard: Record<string, number> = {
    ...effectiveAttrDeficits(afterVerified),
    ...resistanceHardDeficits(afterVerified, options.chaosTarget),
    spirit: spiritDeficit(afterVerified),
  };
  const stage5 = buildStage5Fallback(
    slotAudit.liveSlots.map((e) => e.audit),
    finalHard,
    resistanceOvercapNeeds(afterVerified, options.overcapTarget),
  );
  const historyMeta =
    apply && worker.slotHistory !== undefined
      ? {
          rev: worker.slotHistory.getRevision(),
          ...worker.slotHistory.getDepths(),
        }
      : {};

  return {
    ...txOut.report,
    afterVerified,
    allHardFloorsMet: allHardFloorsMet(afterVerified, options.chaosTarget, options.overcapTarget),
    resistanceAuditAfter: auditResistances(
      afterVerified,
      options.overcapTarget,
      options.chaosTarget,
    ),
    stage5,
    warnings: [...new Set([...warnings, ...txOut.extraWarnings, ...txOut.report.warnings])],
    evalMode: "live_cow",
    applied: txOut.applied,
    cowRollbackVerified: txOut.cowRollbackVerified,
    ...historyMeta,
  };
}
