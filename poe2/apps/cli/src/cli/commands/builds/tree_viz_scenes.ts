// SPDX-License-Identifier: GPL-3.0-only
import {
  normalizeJewelRadiusTierKey,
  type TreeAttrOverrideKind,
  type TreeCallout,
  type TreeConqueredNodeInfo,
  type TreeJewelOverlayInput,
  type TreeVizBaseMap,
} from "@pob4agents/analyzer";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import { callDaemon } from "../../../daemon/index.js";
import type { CliCommandContext } from "../../types.js";
import type { SerializableTreeSceneInput } from "./tree_viz_store.js";

export interface LiveTreeContext {
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
  readonly classId?: number | undefined;
  readonly ascendClassId?: number | undefined;
  readonly allocated: readonly number[];
  readonly weaponSets?:
    | {
        readonly ws1: readonly number[];
        readonly ws2: readonly number[];
        readonly ws3: readonly number[];
      }
    | undefined;
  readonly attrOverrides?: Record<string, TreeAttrOverrideKind> | undefined;
  readonly variantOverrides?: Record<string, number> | undefined;
  readonly conqueredNodes?: readonly TreeConqueredNodeInfo[] | undefined;
  readonly timelessGuardWarning?: string | undefined;
}

function readIntList(raw: unknown): number[] {
  if (!isUnknownArray(raw)) return [];
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item === "number" && Number.isFinite(item)) {
      const id = Math.trunc(item);
      if (id > 0) out.push(id);
    }
  }
  return out;
}

function readRecordList(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): Record<string, unknown>[] {
  const raw = ownValue(obj, key);
  if (!isUnknownArray(raw)) return [];
  return raw.filter((item): item is Record<string, unknown> => isRecord(item));
}

function parseLiveWeaponSets(
  wsRaw: unknown,
): { readonly ws1: number[]; readonly ws2: number[]; readonly ws3: number[] } | undefined {
  if (!isRecord(wsRaw)) return undefined;
  const nodeModes = isRecord(wsRaw.nodeModes) ? wsRaw.nodeModes : undefined;
  const ws1: number[] = [];
  const ws2: number[] = [];
  const ws3: number[] = [];
  if (nodeModes !== undefined) {
    for (const [k, v] of Object.entries(nodeModes)) {
      const id = Number.parseInt(k, 10);
      const mode = typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0;
      if (Number.isSafeInteger(id) && id > 0) {
        if (mode === 1) ws1.push(id);
        else if (mode === 2) ws2.push(id);
        else if (mode === 3) ws3.push(id);
      }
    }
  } else {
    ws1.push(...readIntList(ownValue(wsRaw, "ws1")));
    ws2.push(...readIntList(ownValue(wsRaw, "ws2")));
    ws3.push(...readIntList(ownValue(wsRaw, "ws3")));
  }
  if (ws1.length === 0 && ws2.length === 0 && ws3.length === 0) return undefined;
  return { ws1, ws2, ws3 };
}

function parseLiveAttrOverrides(raw: unknown): Record<string, TreeAttrOverrideKind> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, TreeAttrOverrideKind> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    const id = Number.parseInt(k, 10);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    let kind: TreeAttrOverrideKind | undefined;
    if (typeof v === "string") {
      const low = v.trim().toLowerCase();
      if (low === "str" || low.includes("strength")) kind = "str";
      else if (low === "dex" || low.includes("dexterity")) kind = "dex";
      else if (low === "int" || low.includes("intelligence")) kind = "int";
    } else if (isRecord(v)) {
      const nm = readStringOr(v, "name").trim().toLowerCase();
      if (nm.includes("strength")) kind = "str";
      else if (nm.includes("dexterity")) kind = "dex";
      else if (nm.includes("intelligence")) kind = "int";
    }
    if (kind !== undefined) {
      out[String(id)] = kind;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function parseLiveVariantOverrides(raw: unknown): Record<string, number> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, number> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    const id = Number.parseInt(k, 10);
    if (
      Number.isSafeInteger(id) &&
      id > 0 &&
      typeof v === "number" &&
      Number.isSafeInteger(v) &&
      v >= 0
    ) {
      out[String(id)] = v;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function parseLiveConqueredNodes(raw: unknown): readonly TreeConqueredNodeInfo[] | undefined {
  if (!isRecord(raw)) return undefined;
  const out: TreeConqueredNodeInfo[] = [];
  for (const [k, v] of Object.entries(raw)) {
    const id = Number.parseInt(k, 10);
    if (!Number.isSafeInteger(id) || id <= 0 || !isRecord(v)) continue;
    if (readStringOr(v, "why") !== "conquered") continue;
    const name = readStringOr(v, "name").trim();
    if (name.length === 0) continue;
    const nameZh = readStringOr(v, "nameZh").trim();
    const originalName = readStringOr(v, "originalName").trim();
    const conquerorType = readStringOr(v, "conquerorType").trim();
    const desecrated = ownValue(v, "desecrated") === true;
    out.push({
      nodeId: id,
      name,
      ...(nameZh.length > 0 ? { nameZh } : {}),
      ...(originalName.length > 0 ? { originalName } : {}),
      ...(conquerorType.length > 0 ? { conquerorType } : {}),
      ...(desecrated ? { desecrated: true } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function parseTimelessGuardWarning(raw: unknown): string | undefined {
  if (!isUnknownArray(raw)) return undefined;
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (readStringOr(item, "code") === "timeless_tree_fingerprint_mismatch") {
      return readStringOr(item, "message").trim() || "Timeless tree fingerprint mismatch";
    }
  }
  return undefined;
}

export function extractLiveTreeContext(
  res: Readonly<Record<string, unknown>>,
): LiveTreeContext | null {
  const allocated = readIntList(ownValue(res, "allocatedNodes"));
  const rawClass = readStringOr(res, "className").trim();
  const className = rawClass.length > 0 && rawClass.toLowerCase() !== "none" ? rawClass : undefined;
  const rawAsc = readStringOr(res, "ascendClassName").trim();
  const ascendClassName = rawAsc.length > 0 && rawAsc.toLowerCase() !== "none" ? rawAsc : undefined;
  const classIdRaw = readOptionalNumber(res, "classId");
  const classId = classIdRaw !== undefined && classIdRaw >= 0 ? Math.trunc(classIdRaw) : undefined;
  const ascIdRaw = readOptionalNumber(res, "ascendClassId");
  const ascendClassId = ascIdRaw !== undefined && ascIdRaw >= 0 ? Math.trunc(ascIdRaw) : undefined;
  if (allocated.length === 0 && className === undefined) {
    return null;
  }
  const weaponSets = parseLiveWeaponSets(ownValue(res, "weaponSetState"));
  const overridesRaw = ownValue(res, "overrides");
  const attrOverrides = parseLiveAttrOverrides(overridesRaw);
  const variantOverrides = parseLiveVariantOverrides(ownValue(res, "variantOverrides"));
  const conqueredNodes = parseLiveConqueredNodes(overridesRaw);
  const timelessGuardWarning = parseTimelessGuardWarning(ownValue(res, "engineWarnings"));
  return {
    ...(className !== undefined ? { className } : {}),
    ...(ascendClassName !== undefined ? { ascendClassName } : {}),
    ...(classId !== undefined ? { classId } : {}),
    ...(ascendClassId !== undefined ? { ascendClassId } : {}),
    allocated,
    ...(weaponSets !== undefined ? { weaponSets } : {}),
    ...(attrOverrides !== undefined ? { attrOverrides } : {}),
    ...(variantOverrides !== undefined ? { variantOverrides } : {}),
    ...(conqueredNodes !== undefined ? { conqueredNodes } : {}),
    ...(timelessGuardWarning !== undefined ? { timelessGuardWarning } : {}),
  };
}

export async function fetchLiveTreeContextBestEffort(
  ctx: CliCommandContext,
  target: string,
): Promise<LiveTreeContext | null> {
  try {
    const res = await callDaemon(
      "tree",
      { target, full: true },
      {
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
        timeoutMs: 8_000,
      },
    );
    return extractLiveTreeContext(res);
  } catch {
    return null;
  }
}

function baseFieldsFromLive(live: LiveTreeContext | null): Partial<SerializableTreeSceneInput> {
  if (live === null) return {};
  return {
    ...(live.className !== undefined ? { className: live.className } : {}),
    ...(live.ascendClassName !== undefined ? { ascendClassName: live.ascendClassName } : {}),
    ...(live.classId !== undefined ? { classId: live.classId } : {}),
    ...(live.ascendClassId !== undefined ? { ascendClassId: live.ascendClassId } : {}),
    ...(live.allocated.length > 0 ? { allocated: [...live.allocated] } : {}),
    ...(live.weaponSets !== undefined
      ? {
          weaponSets: {
            ws1: [...live.weaponSets.ws1],
            ws2: [...live.weaponSets.ws2],
            ws3: [...live.weaponSets.ws3],
          },
        }
      : {}),
    ...(live.attrOverrides !== undefined ? { attrOverrides: live.attrOverrides } : {}),
    ...(live.variantOverrides !== undefined ? { variantOverrides: live.variantOverrides } : {}),
  };
}

export function buildSceneFromTreePlan(
  res: Readonly<Record<string, unknown>>,
  metric: string,
  live: LiveTreeContext | null,
): { readonly sceneInput: SerializableTreeSceneInput; readonly anchorNodeIds: readonly number[] } {
  const removed: number[] = [];
  const added: number[] = [];
  const callouts: TreeCallout[] = [];
  const anchorNodeIds: number[] = [];

  const pruneSec = isRecord(res.prune) ? res.prune : {};
  for (const br of readRecordList(pruneSec, "safe").slice(0, 3)) {
    const ids = readIntList(ownValue(br, "nodeIds"));
    removed.push(...ids);
    const anchorId = readOptionalNumber(br, "anchorNodeId") ?? ids[0];
    if (anchorId !== undefined && anchorId > 0) {
      const id = Math.trunc(anchorId);
      anchorNodeIds.push(id);
      const label = readStringOr(br, "labelZh") || readStringOr(br, "label") || `剪枝 #${id}`;
      callouts.push({ nodeId: id, text: `剪枝 ${label}`, accent: "red" });
    }
  }

  const globalSec = isRecord(res.globalPassives) ? res.globalPassives : {};
  for (const bucketKey of ["near", "mid"] as const) {
    for (const item of readRecordList(globalSec, bucketKey).slice(0, 3)) {
      const nid = readOptionalNumber(item, "nodeId");
      const pathIds = readIntList(ownValue(item, "pathIds"));
      added.push(...pathIds);
      if (nid !== undefined && nid > 0) {
        const id = Math.trunc(nid);
        added.push(id);
        anchorNodeIds.push(id);
        const nm = readStringOr(item, "nameZh") || readStringOr(item, "name") || `#${id}`;
        callouts.push({ nodeId: id, text: `+ ${nm}`, accent: "green" });
      }
    }
  }

  const socketsSec = isRecord(res.jewelSockets) ? res.jewelSockets : {};
  for (const sock of readRecordList(socketsSec, "sockets").slice(0, 2)) {
    const sid = readOptionalNumber(sock, "socketNodeId");
    if (sid !== undefined && sid > 0) {
      anchorNodeIds.push(Math.trunc(sid));
    }
  }

  const kept = (live?.allocated ?? []).filter((id) => !removed.includes(id));
  const sceneInput: SerializableTreeSceneInput = {
    ...baseFieldsFromLive(live),
    title: `Tree Plan (${metric})`,
    subtitle: live?.ascendClassName ?? live?.className ?? "PoE2 1.0",
    ...(added.length > 0 || removed.length > 0 ? { diff: { added, removed, kept } } : {}),
    ...(callouts.length > 0 ? { callouts } : {}),
    ...(anchorNodeIds.length > 0 ? { focusNodeIds: anchorNodeIds } : {}),
  };
  return { sceneInput, anchorNodeIds };
}

export function buildSceneFromTreePrune(
  res: Readonly<Record<string, unknown>>,
  metric: string,
  live: LiveTreeContext | null,
  offlineAllocated?: readonly number[],
): { readonly sceneInput: SerializableTreeSceneInput; readonly anchorNodeIds: readonly number[] } {
  const cands = readRecordList(res, "candidates");
  const removed: number[] = [];
  const callouts: TreeCallout[] = [];
  const anchorNodeIds: number[] = [];

  for (const c of cands.slice(0, 5)) {
    const cluster = readIntList(ownValue(c, "removedClusterIds"));
    const nodeIds = cluster.length > 0 ? cluster : readIntList(ownValue(c, "nodeIds"));
    removed.push(...nodeIds);
    const nid =
      readOptionalNumber(c, "nodeId") ?? readOptionalNumber(c, "anchorNodeId") ?? nodeIds[0];
    if (nid !== undefined && nid > 0) {
      const id = Math.trunc(nid);
      anchorNodeIds.push(id);
      const nm =
        readStringOr(c, "nameZh") ||
        readStringOr(c, "name") ||
        readStringOr(c, "label") ||
        `#${id}`;
      callouts.push({ nodeId: id, text: `剪枝 ${nm}`, accent: "red" });
    }
  }

  const baseAlloc = live?.allocated ?? offlineAllocated ?? [];
  const kept = baseAlloc.filter((id) => !removed.includes(id));
  const sceneInput: SerializableTreeSceneInput = {
    ...baseFieldsFromLive(live),
    ...(live === null && baseAlloc.length > 0 ? { allocated: [...baseAlloc] } : {}),
    title: `Tree Prune (${metric})`,
    ...(removed.length > 0 ? { diff: { added: [], removed, kept } } : {}),
    ...(callouts.length > 0 ? { callouts } : {}),
    ...(anchorNodeIds.length > 0 ? { focusNodeIds: anchorNodeIds } : {}),
  };
  return { sceneInput, anchorNodeIds };
}

function findKeystoneIdByName(baseMap: TreeVizBaseMap | null, rawName: string): number | undefined {
  if (baseMap === null) return undefined;
  const low = rawName.trim().toLowerCase();
  if (low.length === 0) return undefined;
  for (const ksId of baseMap.keystoneIds) {
    const nd = baseMap.nodes.get(ksId);
    if (nd === undefined) continue;
    if (nd.name.trim().toLowerCase() === low || nd.nameZh?.trim().toLowerCase() === low) {
      return ksId;
    }
  }
  return undefined;
}

export function buildSceneFromJewelRadar(
  res: Readonly<Record<string, unknown>>,
  live: LiveTreeContext | null,
  baseMap: TreeVizBaseMap | null,
): { readonly sceneInput: SerializableTreeSceneInput; readonly anchorNodeIds: readonly number[] } {
  const cands = readRecordList(res, "candidates");
  const jewels: TreeJewelOverlayInput[] = [];
  const callouts: TreeCallout[] = [];
  const anchorNodeIds: number[] = [];

  for (const cand of cands.slice(0, 6)) {
    const family = readStringOr(cand, "jewelFamily").trim();
    const famLow = family.toLowerCase();
    const sockRaw = readOptionalNumber(cand, "socketNodeId");
    const sockId = sockRaw !== undefined && sockRaw > 0 ? Math.trunc(sockRaw) : undefined;
    const tierRaw = readStringOr(cand, "radiusTier").trim();
    const tier = tierRaw.length > 0 ? normalizeJewelRadiusTierKey(tierRaw) : undefined;
    const anchorName = readStringOr(cand, "anchorName").trim();

    if (famLow.includes("controlled metamorphosis") && sockId !== undefined) {
      const ringTier = tier?.startsWith("ring_") ? tier : "ring_large";
      jewels.push({ kind: "controlled_metamorphosis", socketNodeId: sockId, tier: ringTier });
      anchorNodeIds.push(sockId);
      callouts.push({ nodeId: sockId, text: `受控的蜕变 (${ringTier})`, accent: "amber" });
    } else if (famLow.includes("against the darkness") && sockId !== undefined) {
      jewels.push({ kind: "against_the_darkness", socketNodeId: sockId, tier: tier ?? "large" });
      anchorNodeIds.push(sockId);
      callouts.push({ nodeId: sockId, text: `对抗黑暗 (${tier ?? "large"})`, accent: "purple" });
    } else if (famLow.includes("time-lost") && sockId !== undefined) {
      jewels.push({ kind: "time_lost", socketNodeId: sockId, tier: tier ?? "large" });
      anchorNodeIds.push(sockId);
      callouts.push({ nodeId: sockId, text: `失落珠宝 (${tier ?? "large"})`, accent: "cyan" });
    } else if (famLow.includes("from nothing")) {
      const ksId = sockId ?? findKeystoneIdByName(baseMap, anchorName);
      if (ksId !== undefined) {
        jewels.push({ kind: "from_nothing", keystoneNodeId: ksId, tier: tier ?? "small" });
        anchorNodeIds.push(ksId);
        callouts.push({
          nodeId: ksId,
          text: `无中生有 ${anchorName || `#${ksId}`}`,
          accent: "purple",
        });
      }
    } else if (
      (famLow.includes("undying hate") || famLow.includes("heroic tragedy")) &&
      sockId !== undefined
    ) {
      const hasLiveConquest =
        live !== null &&
        live.timelessGuardWarning === undefined &&
        live.conqueredNodes !== undefined &&
        live.conqueredNodes.length > 0;
      const conqType = famLow.includes("heroic tragedy") ? "kalguur" : "abyss";
      jewels.push({
        kind: "undying_hate",
        socketNodeId: sockId,
        tier: tier ?? "very_large",
        ...(hasLiveConquest
          ? {
              liveSimulated: true,
              conquerorType: conqType,
              conqueredNotables: live.conqueredNodes,
            }
          : {}),
        ...(live?.timelessGuardWarning !== undefined
          ? { guardWarning: live.timelessGuardWarning }
          : {}),
      });
      anchorNodeIds.push(sockId);
    } else if (sockId !== undefined) {
      anchorNodeIds.push(sockId);
    }
  }

  const sceneInput: SerializableTreeSceneInput = {
    ...baseFieldsFromLive(live),
    title: "Special Jewel Radar",
    subtitle: live?.ascendClassName ?? live?.className ?? "PoE2 1.0",
    ...(jewels.length > 0 ? { jewels } : {}),
    ...(callouts.length > 0 ? { callouts } : {}),
    ...(anchorNodeIds.length > 0 ? { focusNodeIds: anchorNodeIds } : {}),
  };
  return { sceneInput, anchorNodeIds };
}

export interface RouteStageSceneSpec {
  readonly title?: string | undefined;
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
  readonly classId?: number | undefined;
  readonly ascendClassId?: number | undefined;
  readonly shared: readonly number[];
  readonly ws1: readonly number[];
  readonly ws2: readonly number[];
  readonly ws3: readonly number[];
  readonly targetIds: readonly number[];
}

export function buildSceneFromTreeRoute(
  stages: readonly RouteStageSceneSpec[],
  liveFrom?: readonly number[],
): { readonly sceneInput: SerializableTreeSceneInput; readonly anchorNodeIds: readonly number[] } {
  const first = stages[0];
  const primaryShared = first?.shared ?? [];
  const primaryWs1 = first?.ws1 ?? [];
  const primaryWs2 = first?.ws2 ?? [];
  const primaryWs3 = first?.ws3 ?? [];
  const primaryAll = [...new Set([...primaryShared, ...primaryWs1, ...primaryWs2, ...primaryWs3])];

  const anchorNodeIds: number[] = [];
  for (const st of stages) {
    anchorNodeIds.push(...st.targetIds, ...st.ws1, ...st.ws2, ...st.ws3, ...st.shared);
  }

  let diff: { added: number[]; removed: number[]; kept: number[] } | undefined;
  if (liveFrom !== undefined && liveFrom.length > 0) {
    const oldSet = new Set(liveFrom);
    const newSet = new Set(primaryAll);
    const added = primaryAll.filter((id) => !oldSet.has(id));
    const removed = liveFrom.filter((id) => !newSet.has(id));
    const kept = primaryAll.filter((id) => oldSet.has(id));
    if (added.length > 0 || removed.length > 0) {
      diff = { added, removed, kept };
    }
  }

  const tabs =
    stages.length > 1
      ? stages.map((st, idx) => ({
          id: `stage-${idx + 1}`,
          label: st.title ?? `阶段 ${idx + 1}`,
          allocated: [...new Set([...st.shared, ...st.ws1, ...st.ws2, ...st.ws3])],
          weaponSets: { ws1: [...st.ws1], ws2: [...st.ws2], ws3: [...st.ws3] },
          ...(st.targetIds.length > 0 ? { focusNodeIds: [...st.targetIds] } : {}),
          ...(st.ascendClassName !== undefined ? { ascendancyName: st.ascendClassName } : {}),
        }))
      : undefined;

  const focusIds =
    first !== undefined && first.targetIds.length > 0 ? [...first.targetIds] : primaryAll;
  const sceneInput: SerializableTreeSceneInput = {
    title:
      first?.title ?? (stages.length > 1 ? `Tree Route (${stages.length} stages)` : "Tree Route"),
    ...(first?.className !== undefined ? { className: first.className } : {}),
    ...(first?.ascendClassName !== undefined ? { ascendClassName: first.ascendClassName } : {}),
    ...(first?.classId !== undefined ? { classId: first.classId } : {}),
    ...(first?.ascendClassId !== undefined ? { ascendClassId: first.ascendClassId } : {}),
    allocated: primaryAll,
    ...(diff !== undefined ? { diff } : {}),
    weaponSets: { ws1: [...primaryWs1], ws2: [...primaryWs2], ws3: [...primaryWs3] },
    ...(tabs !== undefined ? { tabs } : {}),
    ...(focusIds.length > 0 ? { focusNodeIds: focusIds } : {}),
  };
  return { sceneInput, anchorNodeIds };
}

export function buildSceneFromTreeSteiner(params: {
  readonly allocated: readonly number[];
  readonly addedNodeIds: readonly number[];
  readonly targetNodeIds: readonly number[];
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
  readonly classId?: number | undefined;
  readonly ascendClassId?: number | undefined;
  readonly batchTabs?:
    | readonly {
        readonly id: string;
        readonly label: string;
        readonly allocated: readonly number[];
        readonly addedNodeIds: readonly number[];
        readonly targetNodeIds: readonly number[];
      }[]
    | undefined;
}): { readonly sceneInput: SerializableTreeSceneInput; readonly anchorNodeIds: readonly number[] } {
  const combined = [...new Set([...params.allocated, ...params.addedNodeIds])];
  const anchorNodeIds = [...params.targetNodeIds, ...params.addedNodeIds];
  const tabs =
    params.batchTabs !== undefined && params.batchTabs.length > 1
      ? params.batchTabs.map((t) => ({
          id: t.id,
          label: t.label,
          allocated: [...new Set([...t.allocated, ...t.addedNodeIds])],
          diff: { added: [...t.addedNodeIds], removed: [], kept: [...t.allocated] },
          paths:
            t.addedNodeIds.length > 0
              ? [{ id: t.id, label: t.label, nodeIds: [...t.addedNodeIds], color: "#22c55e" }]
              : [],
          focusNodeIds: t.targetNodeIds.length > 0 ? [...t.targetNodeIds] : [...t.addedNodeIds],
        }))
      : undefined;

  const sceneInput: SerializableTreeSceneInput = {
    title: tabs !== undefined ? `Steiner Batch (${tabs.length} queries)` : "Steiner Shortest Path",
    ...(params.className !== undefined ? { className: params.className } : {}),
    ...(params.ascendClassName !== undefined ? { ascendClassName: params.ascendClassName } : {}),
    ...(params.classId !== undefined ? { classId: params.classId } : {}),
    ...(params.ascendClassId !== undefined ? { ascendClassId: params.ascendClassId } : {}),
    allocated: combined,
    ...(params.addedNodeIds.length > 0
      ? {
          diff: {
            added: [...params.addedNodeIds],
            removed: [],
            kept: [...params.allocated],
          },
          paths: [
            {
              id: "steiner-path",
              label: "Steiner 路径",
              nodeIds: [...params.addedNodeIds],
              color: "#22c55e",
            },
          ],
        }
      : {}),
    ...(tabs !== undefined ? { tabs } : {}),
    focusNodeIds:
      params.targetNodeIds.length > 0 ? [...params.targetNodeIds] : [...params.addedNodeIds],
  };
  return { sceneInput, anchorNodeIds };
}
