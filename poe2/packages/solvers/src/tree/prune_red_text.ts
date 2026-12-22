// SPDX-License-Identifier: GPL-3.0-only
import type {
  PrunableBranch,
  PrunableBranchKind,
  PruneGuardrailResult,
  PruneProtectionReason,
  TreeGraph,
  TreeNode,
} from "./types.js";

export interface FindLoadBearingBridgeNodesOptions {
  readonly graph: TreeGraph;
  readonly allocatedIds: readonly number[];
  readonly alternateStartNodeIds?: ReadonlySet<number> | undefined;
  readonly occupiedSocketIds?: ReadonlySet<number> | undefined;
  readonly splitPersonalitySocketIds?: ReadonlySet<number> | undefined;
  readonly protectedNodeIds?: ReadonlySet<number> | undefined;
}

function bfsComponent(
  graph: TreeGraph,
  activeSet: ReadonlySet<number>,
  start: number,
  skipNode?: number,
): Set<number> {
  const visited = new Set<number>();
  if (start === skipNode || !activeSet.has(start)) {
    return visited;
  }
  visited.add(start);
  const queue: number[] = [start];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) continue;
    const nd = graph.nodes.get(cur);
    if (nd === undefined) continue;
    for (const nb of nd.neighbors) {
      if (nb !== skipNode && activeSet.has(nb) && !visited.has(nb)) {
        visited.add(nb);
        queue.push(nb);
      }
    }
  }
  return visited;
}

/**
 * Identify load-bearing bridge nodes (`LOCKED_BRIDGE`) in the real undirected allocated tree
 * (including `alternateStartNodeIds`, WITHOUT any virtual super-root cycle shortcut).
 *
 * A non-root allocated node `u` is a load-bearing bridge iff removing `u` disconnects at least
 * two anchors (class starts, ascendancy starts, alternate class starts, occupied jewel sockets,
 * Split Personality sockets, or explicitly protected nodes) that belong to the same connected
 * component of the allocated subgraph.
 */
export function findLoadBearingBridgeNodes(
  opts: FindLoadBearingBridgeNodesOptions,
): ReadonlySet<number> {
  const effectiveAlloc = new Set<number>();
  for (const id of opts.allocatedIds) {
    const nd = opts.graph.nodes.get(id);
    if (nd !== undefined && !nd.isAscendancy) {
      effectiveAlloc.add(id);
    }
  }
  const altStarts = opts.alternateStartNodeIds ?? new Set<number>();
  for (const sid of altStarts) {
    if (opts.graph.nodes.has(sid)) {
      effectiveAlloc.add(sid);
    }
  }
  if (effectiveAlloc.size < 3) {
    return new Set<number>();
  }

  const anchors = new Set<number>();
  for (const id of effectiveAlloc) {
    const nd = opts.graph.nodes.get(id);
    if (
      nd?.isClassStart === true ||
      nd?.isAscendancyStart === true ||
      altStarts.has(id) ||
      opts.occupiedSocketIds?.has(id) === true ||
      opts.splitPersonalitySocketIds?.has(id) === true ||
      opts.protectedNodeIds?.has(id) === true
    ) {
      anchors.add(id);
    }
  }
  if (anchors.size < 2) {
    return new Set<number>();
  }

  // Group effectiveAlloc into connected components and test cut-vertices inside components with >=2 anchors.
  const seen = new Set<number>();
  const bridges = new Set<number>();
  for (const id of [...effectiveAlloc].sort((a, b) => a - b)) {
    if (seen.has(id)) continue;
    const comp = bfsComponent(opts.graph, effectiveAlloc, id);
    for (const cid of comp) seen.add(cid);
    const compAnchors = [...comp].filter((cid) => anchors.has(cid));
    if (compAnchors.length < 2) continue;

    for (const cand of comp) {
      const nd = opts.graph.nodes.get(cand);
      if (nd === undefined || nd.isClassStart || nd.isAscendancyStart || altStarts.has(cand)) {
        continue;
      }
      const otherAnchors = compAnchors.filter((a) => a !== cand);
      const firstAnchor = otherAnchors[0];
      if (firstAnchor === undefined || otherAnchors.length < 2) {
        continue;
      }
      const afterCut = bfsComponent(opts.graph, comp, firstAnchor, cand);
      if (otherAnchors.some((a) => !afterCut.has(a))) {
        bridges.add(cand);
      }
    }
  }
  return bridges;
}

interface RedTextMechanicTagRule {
  readonly tag: string;
  readonly redTextRe: RegExp;
  readonly nodeRe: RegExp;
}

const CHARM_OR_FLASK_DURATION_RE = /\b(?:charm|flask)\s+(?:effect\s+)?duration\b/i;

const RED_TEXT_MECHANIC_TAG_RULES: readonly RedTextMechanicTagRule[] = [
  {
    tag: "spell",
    redTextRe: /\b(?:spell|cast speed|triggered spell|meta skill|invocation)\b/i,
    nodeRe: /\b(?:spell damage|spell critical|cast speed|spells?\b|level of all spell)\b/i,
  },
  {
    tag: "projectile",
    redTextRe:
      /\b(?:projectile|proj\s+speed|pierce|chain|fork|split|return(?:ing)?\s+projectile)\b/i,
    nodeRe:
      /\b(?:projectiles?|projectile\s+speed|projectile\s+damage|pierc(?:e|es|ing)|chains?\s+(?:an\s+)?additional|fork(?:s|ing)?|split(?:s|ting)?)\b/i,
  },
  {
    tag: "cdr",
    redTextRe: /\b(?:cooldown|cdr|cooldown recovery)\b/i,
    nodeRe: /\b(?:cooldown recovery|cooldown)\b/i,
  },
  {
    tag: "duration",
    redTextRe: /\b(?:duration|expir(?:e|ing|ation)|linger|remnant)\b/i,
    nodeRe:
      /\b(?:skill\s+effect\s+duration|buff\s+duration|ailment\s+duration|ignite\s+duration|shock\s+duration|poison\s+duration|bleed(?:ing)?\s+duration|freeze\s+duration|curse\s+duration|hazard\s+duration|effect\s+duration)\b/i,
  },
  {
    tag: "trigger",
    redTextRe: /\b(?:trigger|meta skill|energy gain|cast on|invocation)\b/i,
    nodeRe: /\b(?:triggered|meta skill|energy gain|invocation|trigger)\b/i,
  },
  {
    tag: "warcry",
    redTextRe: /\b(?:warcry|warcries|exerted|empowered attack)\b/i,
    nodeRe: /\b(?:warcry|warcries|exerted|empowered)\b/i,
  },
  {
    tag: "totem",
    redTextRe: /\b(?:totem|ancestral)\b/i,
    nodeRe: /\b(?:totem|ancestral)\b/i,
  },
  {
    tag: "minion",
    redTextRe: /\b(?:minion|companion|offering|revive)\b/i,
    nodeRe: /\b(?:minion|companion|offering)\b/i,
  },
  {
    tag: "aftershock",
    redTextRe: /\b(?:aftershock|fissure|jagged ground|slam)\b/i,
    nodeRe: /\b(?:aftershock|fissure|slam|area of effect)\b/i,
  },
  {
    tag: "curse",
    redTextRe: /\b(?:curse|hex|blasphemy|doom)\b/i,
    nodeRe: /\b(?:curse|hex)\b/i,
  },
  {
    tag: "mark",
    redTextRe: /\b(?:mark|marked)\b/i,
    nodeRe: /\b(?:mark|marked)\b/i,
  },
  {
    tag: "ailment",
    redTextRe:
      /\b(?:ignite|shock|freeze|chill|electrocute|bleed|poison|ailment|exposure|infusion)\b/i,
    nodeRe: /\b(?:ignite|shock|freeze|chill|electrocute|bleed|poison|ailment|exposure|infusion)\b/i,
  },
  {
    tag: "rage",
    redTextRe: /\b(?:rage|berserk|inherent loss of rage)\b/i,
    nodeRe: /\b(?:rage|maximum rage)\b/i,
  },
  {
    tag: "darkness",
    redTextRe: /\b(?:darkness|nightguard|embrace the night)\b/i,
    nodeRe: /\b(?:darkness|nightguard)\b/i,
  },
  {
    tag: "block_thorns",
    redTextRe: /\b(?:thorns|retaliat|block)\b/i,
    nodeRe: /\b(?:thorns|retaliat|block)\b/i,
  },
];

export function extractRedTextMechanicTags(lines: readonly string[]): ReadonlySet<string> {
  const tags = new Set<string>();
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    for (const rule of RED_TEXT_MECHANIC_TAG_RULES) {
      if (rule.redTextRe.test(line)) {
        tags.add(rule.tag);
      }
    }
  }
  return tags;
}

const SEED_KIND_PRIORITY: Readonly<Record<PrunableBranchKind, number>> = {
  empty_socket: 0,
  wheel: 1,
  wheel_spur: 2,
  twig: 3,
  leaf: 4,
};

export function collectPrunableRawSeeds(
  graph: TreeGraph,
  connectedAlloc: ReadonlySet<number>,
  emptySet: ReadonlySet<number>,
  independentRoots: ReadonlySet<number>,
  artPoints: ReadonlySet<number>,
  pendants: readonly ReadonlySet<number>[],
  maxPts: number,
): Array<{ readonly seed: Set<number>; readonly kind: PrunableBranchKind }> {
  const groupNotableMap = new Map<number, number[]>();
  const allocByGroup = new Map<number, Set<number>>();
  for (const id of connectedAlloc) {
    const nd = graph.nodes.get(id);
    if (nd === undefined || nd.groupId < 0) continue;
    const gSet = allocByGroup.get(nd.groupId) ?? new Set<number>();
    gSet.add(id);
    allocByGroup.set(nd.groupId, gSet);
    if (nd.kind === "notable" || nd.kind === "keystone") {
      const nList = groupNotableMap.get(nd.groupId) ?? [];
      nList.push(id);
      groupNotableMap.set(nd.groupId, nList);
    }
  }

  const rawSeeds: Array<{ readonly seed: Set<number>; readonly kind: PrunableBranchKind }> = [];
  for (const es of [...emptySet].sort((a, b) => a - b)) {
    if (connectedAlloc.has(es)) {
      rawSeeds.push({ seed: new Set([es]), kind: "empty_socket" });
    }
  }
  for (const sub of pendants) {
    if (sub.size >= 1 && sub.size <= maxPts) {
      const hasNotable = [...sub].some((id) => {
        const k = graph.nodes.get(id)?.kind;
        return k === "notable" || k === "keystone";
      });
      const onlyEmptySock = sub.size === 1 && [...sub].every((id) => emptySet.has(id));
      const kind: PrunableBranchKind = onlyEmptySock
        ? "empty_socket"
        : hasNotable
          ? "wheel_spur"
          : "twig";
      rawSeeds.push({ seed: new Set(sub), kind });
    }
  }
  for (const id of [...connectedAlloc].sort((a, b) => a - b)) {
    const nd = graph.nodes.get(id);
    if (nd === undefined || nd.isClassStart || nd.isAscendancyStart) continue;
    if (artPoints.has(id) && !independentRoots.has(id)) continue;
    const kind: PrunableBranchKind = emptySet.has(id) ? "empty_socket" : "leaf";
    rawSeeds.push({ seed: new Set([id]), kind });
  }
  for (const [grpId, gNodes] of allocByGroup) {
    if (
      gNodes.size >= 1 &&
      gNodes.size <= maxPts &&
      (groupNotableMap.get(grpId)?.length ?? 0) > 0
    ) {
      rawSeeds.push({ seed: gNodes, kind: "wheel" });
    }
  }
  rawSeeds.sort((a, b) => {
    const pa = SEED_KIND_PRIORITY[a.kind];
    const pb = SEED_KIND_PRIORITY[b.kind];
    if (pa !== pb) return pa - pb;
    if (a.seed.size !== b.seed.size) return a.seed.size - b.seed.size;
    return Math.min(...a.seed) - Math.min(...b.seed);
  });
  return rawSeeds;
}

export interface StructuralPruneGuardrailContext {
  readonly graph?: TreeGraph | undefined;
  readonly lockedBridgeNodeIds?: ReadonlySet<number> | undefined;
  readonly occupiedUniqueSocketIds?: ReadonlySet<number> | undefined;
  readonly occupiedSocketNames?: ReadonlyMap<number, string> | undefined;
  readonly activeRedTextTags?: ReadonlySet<string> | undefined;
  readonly redTextProtectedNodeIds?: ReadonlySet<number> | undefined;
  readonly zeroDeltaProtectedMechanicTags?: ReadonlySet<string> | undefined;
  readonly activeWeaponSet?: 1 | 2 | 3 | undefined;
  readonly inactiveWeaponSetNodeModes?: ReadonlyMap<number, 1 | 2 | 3> | undefined;
  readonly weaponSetProtectionDegraded?: boolean | undefined;
}

export function applyStructuralPruneGuardrails(
  br: PrunableBranch,
  base: PruneGuardrailResult,
  ctx: StructuralPruneGuardrailContext,
  metrics?: { readonly dpsPct: number; readonly ehpPct: number } | undefined,
): PruneGuardrailResult {
  const violations = [...base.violations];
  const reasons = new Set<PruneProtectionReason>(base.protectionReasons);
  let tag = base.protectionTag;

  const bridgeIds = new Set<number>(br.lockedBridgeNodeIds ?? []);
  if (ctx.lockedBridgeNodeIds !== undefined) {
    for (const id of br.nodeIds) {
      if (ctx.lockedBridgeNodeIds.has(id)) {
        bridgeIds.add(id);
      }
    }
  }
  if (bridgeIds.size > 0) {
    const sorted = [...bridgeIds].sort((a, b) => a - b);
    violations.push(`LOCKED_BRIDGE: load-bearing path node (#${sorted.slice(0, 4).join(", #")})`);
    reasons.add("bridge");
    tag = tag !== undefined ? `${tag} [LOCKED_BRIDGE]` : "[LOCKED_BRIDGE]";
  }

  if (ctx.occupiedUniqueSocketIds !== undefined && ctx.occupiedUniqueSocketIds.size > 0) {
    const uniqueSocks = br.nodeIds.filter((id) => ctx.occupiedUniqueSocketIds?.has(id) === true);
    if (uniqueSocks.length > 0) {
      const labels = uniqueSocks.map((id) => {
        const nm = ctx.occupiedSocketNames?.get(id);
        return nm !== undefined && nm.length > 0 ? `#${id} ${nm}` : `#${id}`;
      });
      violations.push(`Occupied unique jewel socket (${labels.join(", ")}) protected`);
      reasons.add("jewel");
      tag = tag !== undefined ? `${tag} [Unique Jewel protected]` : "[Unique Jewel protected]";
    }
  }

  const redTextNodeIds = ctx.redTextProtectedNodeIds;
  const activeTags = ctx.activeRedTextTags;
  if (
    (redTextNodeIds !== undefined && redTextNodeIds.size > 0) ||
    (activeTags !== undefined && activeTags.size > 0 && ctx.graph !== undefined)
  ) {
    const matchedNotes: string[] = [];
    for (const id of br.nodeIds) {
      const nd = ctx.graph?.nodes.get(id);
      if (redTextNodeIds?.has(id) === true) {
        matchedNotes.push(nd !== undefined ? `${nd.name} (#${id})` : `#${id}`);
        continue;
      }
      if (nd !== undefined && activeTags !== undefined && activeTags.size > 0) {
        const tags = matchNodeRedTextMechanicTags(nd, activeTags);
        if (tags.length > 0) {
          matchedNotes.push(`${nd.name} [${tags.join("/")}]`);
        }
      }
    }
    if (matchedNotes.length > 0) {
      violations.push(
        `Active red-text/unsimulated mechanic protected (${matchedNotes.slice(0, 3).join(", ")})`,
      );
      reasons.add("red_text");
      tag =
        tag !== undefined
          ? `${tag} [Red-text mechanic protected]`
          : "[Red-text mechanic protected]";
    }
  }

  const zeroDeltaTags = ctx.zeroDeltaProtectedMechanicTags;
  const isZeroDelta =
    metrics === undefined || (Math.abs(metrics.dpsPct) < 0.1 && Math.abs(metrics.ehpPct) < 0.1);
  if (
    isZeroDelta &&
    zeroDeltaTags !== undefined &&
    zeroDeltaTags.size > 0 &&
    ctx.graph !== undefined
  ) {
    const matchedZeroNotes: string[] = [];
    for (const id of br.nodeIds) {
      const nd = ctx.graph.nodes.get(id);
      if (nd === undefined) {
        continue;
      }
      const tags = matchNodeRedTextMechanicTags(nd, zeroDeltaTags, { includeSmall: true });
      if (tags.length > 0) {
        matchedZeroNotes.push(`${nd.name} [${tags.join("/")}]`);
      }
    }
    if (matchedZeroNotes.length > 0) {
      violations.push(
        `Unmodeled/0%-delta build mechanic passive protected (${matchedZeroNotes.slice(0, 3).join(", ")})`,
      );
      reasons.add("red_text");
      tag =
        tag !== undefined ? `${tag} [Mechanic passive protected]` : "[Mechanic passive protected]";
    }
  }

  if (ctx.weaponSetProtectionDegraded === true) {
    violations.push(
      "Weapon Set state unavailable (get_weapon_set_state degraded); fail-closed protection active — cannot verify active vs inactive Weapon Set ownership",
    );
    reasons.add("weapon_set");
    tag = tag !== undefined ? `${tag} [Weapon Set unverified]` : "[Weapon Set unverified]";
  } else {
    const inactiveWsModes = ctx.inactiveWeaponSetNodeModes;
    if (inactiveWsModes !== undefined && inactiveWsModes.size > 0) {
      const activeWs = ctx.activeWeaponSet ?? 1;
      const hitSets = new Set<number>();
      const matchedNodes: string[] = [];
      for (const id of br.nodeIds) {
        const mode = inactiveWsModes.get(id);
        if (mode !== undefined && mode !== activeWs) {
          hitSets.add(mode);
          const nd = ctx.graph?.nodes.get(id);
          matchedNodes.push(nd !== undefined ? `${nd.name} (#${id})` : `#${id}`);
        }
      }
      if (matchedNodes.length > 0) {
        const wsLabels = [...hitSets].sort((a, b) => a - b).map((ws) => `WS${ws}`);
        violations.push(
          `Inactive Weapon Set node(s) (${wsLabels.join("/")}-only while WS${activeWs} is active) protected: ${matchedNodes.slice(0, 3).join(", ")}`,
        );
        reasons.add("weapon_set");
        tag = tag !== undefined ? `${tag} [Weapon Set protected]` : "[Weapon Set protected]";
      }
    }
  }

  if (violations.length === base.violations.length) {
    return base;
  }
  return {
    safe: false,
    violations,
    protectionReasons: [...reasons],
    ...(tag !== undefined ? { protectionTag: tag } : {}),
  };
}

function nodeMatchesRule(node: TreeNode, rule: RedTextMechanicTagRule): boolean {
  if (rule.tag === "duration") {
    const lines = [node.name, ...node.stats];
    return lines.some((ln) => !CHARM_OR_FLASK_DURATION_RE.test(ln) && rule.nodeRe.test(ln));
  }
  return rule.nodeRe.test(`${node.name} ${node.stats.join(" ")}`);
}

export function matchNodeRedTextMechanicTags(
  node: TreeNode,
  activeTags: ReadonlySet<string>,
  options: { readonly includeSmall?: boolean | undefined } = {},
): readonly string[] {
  if (activeTags.size === 0) {
    return [];
  }
  const allowedKind =
    node.kind === "notable" ||
    node.kind === "keystone" ||
    (options.includeSmall === true && node.kind === "small");
  if (!allowedKind) {
    return [];
  }
  const matched: string[] = [];
  for (const rule of RED_TEXT_MECHANIC_TAG_RULES) {
    if (activeTags.has(rule.tag) && nodeMatchesRule(node, rule)) {
      matched.push(rule.tag);
    }
  }
  return matched;
}
