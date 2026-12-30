// SPDX-License-Identifier: GPL-3.0-only
import {
  findEntwinedRealitiesNativeStats,
  hasEntwinedRealitiesAllocated,
  isEntwinedRealitiesTargetEligible,
  resolveEntwinedRealitiesRadius,
} from "@pob4agents/game-data";
import { findBaseMapNodesInRadius, resolveBaseMapJewelRadius } from "./geometry.js";
import {
  type ControlledMetamorphosisOverlay,
  type EntwinedRealitiesOverlay,
  type FromNothingOverlay,
  type IsolatedStarOverlay,
  MAX_CALLOUT_TEXT_CHARS,
  type RadiusCircleJewelOverlay,
  type TreeConqueredNodeInfo,
  type TreeJewelOverlapHotspot,
  type TreeJewelOverlay,
  type TreeJewelOverlayInput,
  type TreeVizBaseMap,
  UNDYING_HATE_R01_DISCLAIMER,
} from "./types.js";

const DEFAULT_JEWEL_COLORS: Readonly<Record<TreeJewelOverlayInput["kind"], string>> = {
  controlled_metamorphosis: "#f59e0b",
  time_lost: "#38bdf8",
  against_the_darkness: "#a855f7",
  from_nothing: "#ec4899",
  entwined_realities: "#14b8a6",
  megalomaniac: "#eab308",
  anoint: "#facc15",
  undying_hate: "#ef4444",
};

export interface JewelSanitizers {
  readonly sanitizeHexColor: (raw: string | undefined, fallback: string) => string;
  readonly sanitizeSingleLineText: (raw: string, maxChars: number) => string;
  readonly dedupeValidIds: (
    ids: readonly number[] | undefined,
    baseMap: TreeVizBaseMap,
  ) => readonly number[];
}

function resolveJewelOverlay(
  baseMap: TreeVizBaseMap,
  input: TreeJewelOverlayInput,
  previewDisabled: boolean,
  san: JewelSanitizers,
): TreeJewelOverlay | null {
  const color = san.sanitizeHexColor(input.color, DEFAULT_JEWEL_COLORS[input.kind]);

  switch (input.kind) {
    case "controlled_metamorphosis": {
      const sock = baseMap.nodes.get(input.socketNodeId);
      if (sock === undefined) return null;
      const rad = resolveBaseMapJewelRadius(baseMap, input.tier, "ring_large");
      const hits = findBaseMapNodesInRadius(baseMap, sock.x, sock.y, rad.outer, rad.inner);
      const hitNotableIds = hits
        .filter((n) => n.kind === "notable" || n.kind === "keystone" || n.kind === "jewelSocket")
        .map((n) => n.nodeId);
      const overlay: ControlledMetamorphosisOverlay = {
        kind: "controlled_metamorphosis",
        socketNodeId: sock.nodeId,
        centerX: sock.x,
        centerY: sock.y,
        tier: input.tier,
        innerRadius: rad.inner,
        outerRadius: rad.outer,
        hitNodeIds: hits.map((n) => n.nodeId),
        hitNotableIds,
        shortestPathNodeIds: san.dedupeValidIds(input.shortestPathNodeIds, baseMap),
        label: san.sanitizeSingleLineText(
          input.label ?? `受控的蜕变 #${sock.nodeId} (${input.tier})`,
          MAX_CALLOUT_TEXT_CHARS,
        ),
        color,
      };
      return overlay;
    }
    case "time_lost":
    case "against_the_darkness": {
      const sock = baseMap.nodes.get(input.socketNodeId);
      if (sock === undefined) return null;
      const rad = resolveBaseMapJewelRadius(baseMap, input.tier, "large");
      const hits = findBaseMapNodesInRadius(baseMap, sock.x, sock.y, rad.outer, 0);
      const defaultTitle =
        input.kind === "time_lost" ? `失落珠宝 #${sock.nodeId}` : `对抗黑暗 #${sock.nodeId}`;
      const overlay: RadiusCircleJewelOverlay = {
        kind: input.kind,
        socketNodeId: sock.nodeId,
        centerX: sock.x,
        centerY: sock.y,
        tier: input.tier,
        radius: rad.outer,
        hitNodeIds: hits.map((n) => n.nodeId),
        label: san.sanitizeSingleLineText(input.label ?? defaultTitle, MAX_CALLOUT_TEXT_CHARS),
        color,
      };
      return overlay;
    }
    case "from_nothing": {
      const ks = baseMap.nodes.get(input.keystoneNodeId);
      if (ks === undefined) return null;
      const tier = input.tier ?? "small";
      const rad = resolveBaseMapJewelRadius(baseMap, tier, "small");
      const hits = findBaseMapNodesInRadius(baseMap, ks.x, ks.y, rad.outer, 0);
      const ksLabel = ks.nameZh ?? ks.name;
      const overlay: FromNothingOverlay = {
        kind: "from_nothing",
        keystoneNodeId: ks.nodeId,
        keystoneName: ksLabel,
        centerX: ks.x,
        centerY: ks.y,
        tier,
        radius: rad.outer,
        hitNodeIds: hits.map((n) => n.nodeId),
        label: san.sanitizeSingleLineText(
          input.label ?? `无中生有 · ${ksLabel}`,
          MAX_CALLOUT_TEXT_CHARS,
        ),
        color,
      };
      return overlay;
    }
    case "entwined_realities": {
      const ks = baseMap.nodes.get(input.keystoneNodeId);
      if (ks === undefined) return null;
      const erSpec = resolveEntwinedRealitiesRadius({
        treeVersion: baseMap.treeVersion,
        jewelRadii: baseMap.jewelRadii,
        previewDisabled,
        nativeStats: findEntwinedRealitiesNativeStats(baseMap.nodes),
      });
      const hits = findBaseMapNodesInRadius(baseMap, ks.x, ks.y, erSpec.radius, 0).filter((n) =>
        isEntwinedRealitiesTargetEligible(n),
      );
      const ksLabel = ks.nameZh ?? ks.name;
      const defaultLabel = ksLabel.length > 0 ? `${erSpec.vizLabel} · ${ksLabel}` : erSpec.vizLabel;
      const overlay: EntwinedRealitiesOverlay = {
        kind: "entwined_realities",
        keystoneNodeId: ks.nodeId,
        keystoneName: ksLabel,
        centerX: ks.x,
        centerY: ks.y,
        tier: erSpec.tier,
        radius: erSpec.radius,
        hitNodeIds: hits.map((n) => n.nodeId),
        label: san.sanitizeSingleLineText(input.label ?? defaultLabel, MAX_CALLOUT_TEXT_CHARS),
        color,
      };
      return overlay;
    }
    case "megalomaniac":
    case "anoint": {
      const targets = san.dedupeValidIds(input.targetNodeIds, baseMap);
      if (targets.length === 0) return null;
      const overlay: IsolatedStarOverlay = {
        kind: input.kind,
        targetNodeIds: targets,
        label: san.sanitizeSingleLineText(
          input.label ?? (input.kind === "anoint" ? "涂油大点" : "妄想症大点"),
          MAX_CALLOUT_TEXT_CHARS,
        ),
        color,
      };
      return overlay;
    }
    case "undying_hate": {
      const sock = baseMap.nodes.get(input.socketNodeId);
      if (sock === undefined) return null;
      const tier = input.tier ?? "very_large";
      const rad = resolveBaseMapJewelRadius(baseMap, tier, "very_large");
      const hits = findBaseMapNodesInRadius(baseMap, sock.x, sock.y, rad.outer, 0);
      const guardWarn = input.guardWarning?.trim()
        ? san.sanitizeSingleLineText(input.guardWarning, MAX_CALLOUT_TEXT_CHARS)
        : undefined;
      const isLive = input.liveSimulated === true && guardWarn === undefined;
      const conqType = input.conquerorType?.trim()
        ? san.sanitizeSingleLineText(input.conquerorType, 24)
        : undefined;
      const conqueredNotables: TreeConqueredNodeInfo[] = (input.conqueredNotables ?? []).flatMap(
        (c) => {
          const nid = Math.trunc(c.nodeId);
          const nm = san.sanitizeSingleLineText(c.name, 48);
          if (!baseMap.nodes.has(nid) || nm.length === 0) return [];
          const zh = c.nameZh ? san.sanitizeSingleLineText(c.nameZh, 48) : undefined;
          const orig = c.originalName ? san.sanitizeSingleLineText(c.originalName, 48) : undefined;
          const ct = c.conquerorType ? san.sanitizeSingleLineText(c.conquerorType, 24) : conqType;
          return [
            {
              nodeId: nid,
              name: nm,
              ...(zh ? { nameZh: zh } : {}),
              ...(orig ? { originalName: orig } : {}),
              ...(ct ? { conquerorType: ct } : {}),
              ...(c.desecrated ? { desecrated: true } : {}),
            },
          ];
        },
      );
      const familyNameZh = conqType === "kalguur" ? "英雄的悲歌" : "不朽之恨";
      const defLabel = isLive
        ? `${familyNameZh} #${sock.nodeId} (实时征服)`
        : `${familyNameZh} #${sock.nodeId} [R-01 仅影响圈]`;
      return {
        kind: "undying_hate",
        socketNodeId: sock.nodeId,
        centerX: sock.x,
        centerY: sock.y,
        tier,
        radius: rad.outer,
        hitNodeIds: hits.map((n) => n.nodeId),
        ...(isLive
          ? { liveSimulated: true }
          : { r01Disclaimer: guardWarn ? `R-01: ${guardWarn}` : UNDYING_HATE_R01_DISCLAIMER }),
        ...(conqType ? { conquerorType: conqType } : {}),
        ...(guardWarn ? { guardWarning: guardWarn } : {}),
        ...(isLive && conqueredNotables.length > 0 ? { conqueredNotables } : {}),
        label: san.sanitizeSingleLineText(input.label ?? defLabel, MAX_CALLOUT_TEXT_CHARS),
        color,
      };
    }
  }
}

export function computeCircleOverlapHotspots(
  baseMap: TreeVizBaseMap,
  jewels: readonly TreeJewelOverlay[],
): readonly TreeJewelOverlapHotspot[] {
  const circles = jewels.filter(
    (j): j is RadiusCircleJewelOverlay =>
      j.kind === "time_lost" || j.kind === "against_the_darkness",
  );
  if (circles.length < 2) return [];

  const nodeToSockets = new Map<number, number[]>();
  for (const circle of circles) {
    for (const nid of circle.hitNodeIds) {
      let sockets = nodeToSockets.get(nid);
      if (sockets === undefined) {
        sockets = [];
        nodeToSockets.set(nid, sockets);
      }
      if (!sockets.includes(circle.socketNodeId)) {
        sockets.push(circle.socketNodeId);
      }
    }
  }

  const groups = new Map<
    string,
    { readonly socketIds: readonly number[]; readonly nodeIds: number[] }
  >();
  for (const [nid, sids] of nodeToSockets.entries()) {
    if (sids.length < 2) continue;
    const sorted = [...sids].sort((a, b) => a - b);
    const key = sorted.join(",");
    let entry = groups.get(key);
    if (entry === undefined) {
      entry = { socketIds: sorted, nodeIds: [] };
      groups.set(key, entry);
    }
    entry.nodeIds.push(nid);
  }

  const hotspots: TreeJewelOverlapHotspot[] = [];
  for (const grp of groups.values()) {
    grp.nodeIds.sort((a, b) => a - b);
    let sx = 0;
    let sy = 0;
    let cnt = 0;
    for (const nid of grp.nodeIds) {
      const nd = baseMap.nodes.get(nid);
      if (nd !== undefined) {
        sx += nd.x;
        sy += nd.y;
        cnt += 1;
      }
    }
    if (cnt > 0) {
      hotspots.push({
        nodeIds: grp.nodeIds,
        socketNodeIds: grp.socketIds,
        overlapCount: grp.socketIds.length,
        centerX: Math.round((sx / cnt) * 10) / 10,
        centerY: Math.round((sy / cnt) * 10) / 10,
      });
    }
  }
  hotspots.sort((a, b) => b.overlapCount - a.overlapCount || b.nodeIds.length - a.nodeIds.length);
  return hotspots;
}

export function resolveJewelsList(
  baseMap: TreeVizBaseMap,
  inputs: readonly TreeJewelOverlayInput[] | undefined,
  allocatedIds: readonly number[],
  previewDisabled: boolean,
  san: JewelSanitizers,
): readonly TreeJewelOverlay[] {
  const out: TreeJewelOverlay[] = [];
  const coveredEntwinedKeystones = new Set<number>();
  if (inputs !== undefined && inputs.length > 0) {
    for (const item of inputs) {
      const resolved = resolveJewelOverlay(baseMap, item, previewDisabled, san);
      if (resolved !== null) {
        out.push(resolved);
        if (resolved.kind === "entwined_realities") {
          coveredEntwinedKeystones.add(resolved.keystoneNodeId);
        }
      }
    }
  }
  if (hasEntwinedRealitiesAllocated(allocatedIds, (id) => baseMap.nodes.get(id))) {
    const ksIds = allocatedIds
      .filter((id) => {
        const nd = baseMap.nodes.get(id);
        return nd !== undefined && nd.kind === "keystone" && !nd.isAscendancy;
      })
      .sort((a, b) => a - b);
    for (const ksId of ksIds) {
      if (coveredEntwinedKeystones.has(ksId)) continue;
      const resolved = resolveJewelOverlay(
        baseMap,
        {
          kind: "entwined_realities",
          keystoneNodeId: ksId,
        },
        previewDisabled,
        san,
      );
      if (resolved !== null) {
        out.push(resolved);
        coveredEntwinedKeystones.add(ksId);
      }
    }
  }
  return out;
}
