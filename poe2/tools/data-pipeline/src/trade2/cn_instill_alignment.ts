// SPDX-License-Identifier: GPL-3.0-only
import type { Trade2StatsDoc } from "../types.js";

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const ALLOCATES_PREFIX_RE = /^配置\s*/;
const INTL_ALLOCATES_PREFIX_RE = /^Allocates\s+/i;

export interface InstillDuplicateCnGroup {
  readonly zhCn: string;
  readonly names: readonly string[];
  readonly nodeIds: readonly number[];
}

export interface PreviousInstillRecord {
  readonly nodeId: number;
  readonly name: string;
  readonly zhCn: string;
}

export interface AlignTrade2InstillsOptions {
  /** Paired `intl_stats` snapshot (`Allocates <Name>`) verifying English entity identity per `nodeId`. */
  readonly intlStats?: Trade2StatsDoc | undefined;
  /** Optional previous catalog instills for English-name migration and stale `nodeId` verification. */
  readonly previousInstills?: readonly PreviousInstillRecord[] | undefined;
}

export interface InstillsCnAlignmentResult {
  readonly nodeIdToCn: ReadonlyMap<number, string>;
  readonly enNameToCn: ReadonlyMap<string, string>;
  readonly rejectedStaleCnByNodeId: ReadonlyMap<number, string>;
  /** Node IDs whose previous catalog `zh_cn` was invalidated by identity conflict or CN lag. */
  readonly invalidatedNodeIds: ReadonlySet<number>;
  readonly alignedCount: number;
  readonly duplicateZhCn: readonly InstillDuplicateCnGroup[];
}

function normalizeNotableNameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function extractAllocatesNodeMap(
  statsDoc: Trade2StatsDoc,
  prefixRe: RegExp,
  requireCjk: boolean,
): Map<number, string> {
  const enchantByNode = new Map<number, string>();
  const explicitByNode = new Map<number, string>();
  for (const group of statsDoc.result) {
    for (const entry of group.entries) {
      const pipeIdx = entry.id.indexOf("stat_2954116742|");
      if (pipeIdx < 0) continue;
      const idStr = entry.id.slice(pipeIdx + "stat_2954116742|".length);
      const nodeId = Number.parseInt(idStr, 10);
      if (!Number.isInteger(nodeId) || nodeId < 0) continue;
      const stripped = entry.text.trim().replace(prefixRe, "").trim();
      if (stripped.length === 0) continue;
      if (requireCjk && !CJK_CHAR_RE.test(stripped)) continue;
      if (group.id === "enchant") enchantByNode.set(nodeId, stripped);
      else explicitByNode.set(nodeId, stripped);
    }
  }
  const merged = new Map<number, string>(explicitByNode);
  for (const [nodeId, text] of enchantByNode) {
    merged.set(nodeId, text);
  }
  return merged;
}

function recordUnambiguousNameMapping(
  target: Map<string, string>,
  ambiguous: Set<string>,
  rawEnName: string,
  cnText: string,
): void {
  const norm = normalizeNotableNameKey(rawEnName);
  const cleanCn = cnText.trim();
  if (norm.length === 0 || cleanCn.length === 0 || ambiguous.has(norm)) return;
  const existing = target.get(norm);
  if (existing !== undefined && existing !== cleanCn) {
    target.delete(norm);
    ambiguous.add(norm);
    return;
  }
  target.set(norm, cleanCn);
}

function addCnOwner(ownersMap: Map<string, Set<string>>, cn: string, normEn: string): void {
  const cleanCn = cn.trim();
  if (cleanCn.length === 0 || normEn.length === 0) return;
  const set = ownersMap.get(cleanCn) ?? new Set<string>();
  set.add(normEn);
  ownersMap.set(cleanCn, set);
}

interface PreviousInstillIndex {
  readonly prevByNode: ReadonlyMap<number, PreviousInstillRecord>;
  readonly prevCnByNormEn: Map<string, string>;
  readonly recoveredPrevCnByNormEn: ReadonlyMap<string, string>;
  readonly prevCnOwners: Map<string, Set<string>>;
  readonly invalidatedNodeIds: Set<number>;
}

function buildSanitizedPreviousIndex(
  previousInstills: readonly PreviousInstillRecord[],
  cnByNode: ReadonlyMap<number, string>,
  intlEnByNode: ReadonlyMap<number, string>,
  targetEnByNode: ReadonlyMap<number, string>,
  liveEnNames: ReadonlySet<string>,
): PreviousInstillIndex {
  const prevByNode = new Map<number, PreviousInstillRecord>();
  const prevCnByNormEn = new Map<string, string>();
  const ambiguousPrevEn = new Set<string>();
  const recoveredPrevCnByNormEn = new Map<string, string>();
  const ambiguousRecoveredEn = new Set<string>();
  const prevCnOwners = new Map<string, Set<string>>();
  const invalidatedNodeIds = new Set<number>();

  for (const prev of previousInstills) {
    prevByNode.set(prev.nodeId, prev);
    const normPrevEn = normalizeNotableNameKey(prev.name);
    if (normPrevEn.length === 0) continue;
    const cleanZh = prev.zhCn.trim();
    const targetEn = targetEnByNode.get(prev.nodeId);
    const intlEn = intlEnByNode.get(prev.nodeId);
    const prevMatchesTarget =
      targetEn === undefined || normalizeNotableNameKey(targetEn) === normPrevEn;
    const intlMismatch = intlEn !== undefined && normalizeNotableNameKey(intlEn) !== normPrevEn;
    // Only invalidate prev when it already carries the target node's new name yet contradicts
    // intlStats (e.g. R1 poisoned record {27417: Explosives Expert / 普洛斯彼罗契约} while
    // intlStats still says 27417=Prospero's Pact). When prev carries the OLD entity name on a
    // reused node (prev 27417=Prospero's Pact, target & intl 27417=Explosives Expert), prev is a
    // clean historical owner record needed to reject CN lag and migrate 9609 Prospero's Pact.
    if (prevMatchesTarget && intlMismatch) {
      invalidatedNodeIds.add(prev.nodeId);
      if (cleanZh.length > 0 && intlEn !== undefined) {
        recordUnambiguousNameMapping(
          recoveredPrevCnByNormEn,
          ambiguousRecoveredEn,
          intlEn,
          cleanZh,
        );
      }
      continue;
    }
    if (cleanZh.length > 0) {
      recordUnambiguousNameMapping(prevCnByNormEn, ambiguousPrevEn, prev.name, cleanZh);
      addCnOwner(prevCnOwners, cleanZh, normPrevEn);
    }
  }

  // Cross-check unreferenced prev entries (node absent from both intlStats & cnStats) against
  // live verified intl+cn pairs: if a prev zh_cn is exclusively owned by another live entity,
  // purge that tainted prev entry so preservedZh cannot keep stale cross-entity pollution.
  const verifiedLiveCnOwners = new Map<string, Set<string>>();
  for (const [nodeId, cn] of cnByNode) {
    const intlEn = intlEnByNode.get(nodeId);
    if (intlEn === undefined) continue;
    const normIntl = normalizeNotableNameKey(intlEn);
    const prev = prevByNode.get(nodeId);
    if (prev !== undefined && normalizeNotableNameKey(prev.name) !== normIntl) continue;
    addCnOwner(verifiedLiveCnOwners, cn, normIntl);
  }
  for (const prev of previousInstills) {
    if (invalidatedNodeIds.has(prev.nodeId)) continue;
    if (cnByNode.has(prev.nodeId) || intlEnByNode.has(prev.nodeId)) continue;
    const cleanZh = prev.zhCn.trim();
    const normPrevEn = normalizeNotableNameKey(prev.name);
    if (cleanZh.length === 0 || normPrevEn.length === 0) continue;
    const liveOwners = verifiedLiveCnOwners.get(cleanZh);
    if (
      liveOwners !== undefined &&
      !liveOwners.has(normPrevEn) &&
      [...liveOwners].some((o) => liveEnNames.has(o))
    ) {
      invalidatedNodeIds.add(prev.nodeId);
      if (prevCnByNormEn.get(normPrevEn) === cleanZh) {
        prevCnByNormEn.delete(normPrevEn);
      }
      const owners = prevCnOwners.get(cleanZh);
      owners?.delete(normPrevEn);
      if (owners !== undefined && owners.size === 0) {
        prevCnOwners.delete(cleanZh);
      }
    }
  }

  return {
    prevByNode,
    prevCnByNormEn,
    recoveredPrevCnByNormEn,
    prevCnOwners,
    invalidatedNodeIds,
  };
}

function isStaleCnLagAtNode(params: {
  readonly nodeId: number;
  readonly normTargetEn: string;
  readonly cnAtNode: string;
  readonly prevByNode: ReadonlyMap<number, PreviousInstillRecord>;
  readonly prevCnOwners: ReadonlyMap<string, ReadonlySet<string>>;
  readonly liveEnNames: ReadonlySet<string>;
  readonly targetNodeIdsByNormEn: ReadonlyMap<string, ReadonlySet<number>>;
  readonly cnByNode: ReadonlyMap<number, string>;
}): boolean {
  const cleanCn = params.cnAtNode.trim();
  const owners = params.prevCnOwners.get(cleanCn);
  if (owners === undefined || owners.size === 0 || owners.has(params.normTargetEn)) {
    return false;
  }
  const liveOwners = [...owners].filter((o) => params.liveEnNames.has(o));
  if (liveOwners.length === 0) {
    return false;
  }
  const prevNode = params.prevByNode.get(params.nodeId);
  if (prevNode !== undefined && normalizeNotableNameKey(prevNode.name) !== params.normTargetEn) {
    return true;
  }
  for (const owner of liveOwners) {
    const ownerNodes = params.targetNodeIdsByNormEn.get(owner);
    if (ownerNodes !== undefined && [...ownerNodes].some((nid) => !params.cnByNode.has(nid))) {
      return true;
    }
  }
  if (liveOwners.length === 1 && prevNode !== undefined) {
    const prevZh = prevNode.zhCn.trim();
    if (prevZh.length === 0) {
      return true;
    }
    // S7 rollback guard: target already holds a distinct non-empty translation while the
    // candidate CN text is uniquely owned by another live entity that still holds it.
    if (prevZh !== cleanCn) {
      const onlyOwner = liveOwners[0];
      const ownerNodes =
        onlyOwner !== undefined ? params.targetNodeIdsByNormEn.get(onlyOwner) : undefined;
      const ownerStillHoldsCn =
        ownerNodes === undefined ||
        [...ownerNodes].some((nid) => {
          const liveOwnerCn = params.cnByNode.get(nid);
          return liveOwnerCn === undefined || liveOwnerCn.trim() === cleanCn;
        });
      if (ownerStillHoldsCn) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Aligns PoE2 instill notable CN names via official Trade2 `enchant.stat_2954116742|<nodeId>`
 * (with `explicit.` fallback) while guarding against stale `nodeId` reuse and INTL/CN lag:
 * - Verifies each `nodeId` against its paired English notable name (`intlStats` / `previousInstills`).
 * - Rejects stale `cnStats` names owned by another live English entity when INTL updates ahead of CN.
 * - Excludes invalidated previous entries from fallback and migrates verified CN names by English entity.
 */
export function alignTrade2InstillsCnNames(
  cnStats: Trade2StatsDoc,
  instills: ReadonlyArray<{ readonly nodeId: number; readonly name: string }>,
  options: AlignTrade2InstillsOptions = {},
): InstillsCnAlignmentResult {
  const cnByNode = extractAllocatesNodeMap(cnStats, ALLOCATES_PREFIX_RE, true);
  const intlEnByNode =
    options.intlStats !== undefined
      ? extractAllocatesNodeMap(options.intlStats, INTL_ALLOCATES_PREFIX_RE, false)
      : new Map<number, string>();

  const liveEnNames = new Set<string>();
  const targetEnByNode = new Map<number, string>();
  const targetNodeIdsByNormEn = new Map<string, Set<number>>();
  for (const ins of instills) {
    const clean = ins.name.trim();
    const norm = normalizeNotableNameKey(clean);
    if (norm.length === 0) continue;
    liveEnNames.add(norm);
    targetEnByNode.set(ins.nodeId, clean);
    const set = targetNodeIdsByNormEn.get(norm) ?? new Set<number>();
    set.add(ins.nodeId);
    targetNodeIdsByNormEn.set(norm, set);
  }

  const prevIdx = buildSanitizedPreviousIndex(
    options.previousInstills ?? [],
    cnByNode,
    intlEnByNode,
    targetEnByNode,
    liveEnNames,
  );

  const liveCnByNormEn = new Map<string, string>();
  const ambiguousLiveEn = new Set<string>();
  for (const [nodeId, cn] of cnByNode) {
    const pairedEn =
      intlEnByNode.get(nodeId) ??
      (!prevIdx.invalidatedNodeIds.has(nodeId) ? prevIdx.prevByNode.get(nodeId)?.name : undefined);
    if (pairedEn === undefined) continue;
    const normPaired = normalizeNotableNameKey(pairedEn);
    if (
      isStaleCnLagAtNode({
        nodeId,
        normTargetEn: normPaired,
        cnAtNode: cn,
        prevByNode: prevIdx.prevByNode,
        prevCnOwners: prevIdx.prevCnOwners,
        liveEnNames,
        targetNodeIdsByNormEn,
        cnByNode,
      })
    ) {
      continue;
    }
    recordUnambiguousNameMapping(liveCnByNormEn, ambiguousLiveEn, pairedEn, cn);
  }

  const nodeIdToCn = new Map<number, string>();
  const enNameToCn = new Map<string, string>();
  const rejectedStaleCnByNodeId = new Map<number, string>();
  const invalidatedNodeIds = new Set<number>(prevIdx.invalidatedNodeIds);
  const byZhCn = new Map<string, { names: Set<string>; nodeIds: number[] }>();
  let alignedCount = 0;

  for (const ins of instills) {
    const cleanName = ins.name.trim();
    const normName = normalizeNotableNameKey(cleanName);
    const cnAtNode = cnByNode.get(ins.nodeId);
    const intlEnAtNode = intlEnByNode.get(ins.nodeId);
    const pairedEnAtNode =
      intlEnAtNode ??
      (!prevIdx.invalidatedNodeIds.has(ins.nodeId)
        ? prevIdx.prevByNode.get(ins.nodeId)?.name
        : undefined);
    const liveByEn = liveCnByNormEn.get(normName);
    const prevByEn =
      prevIdx.prevCnByNormEn.get(normName) ?? prevIdx.recoveredPrevCnByNormEn.get(normName);

    let cn: string | undefined;
    if (cnAtNode !== undefined) {
      const nameMismatch =
        pairedEnAtNode !== undefined && normalizeNotableNameKey(pairedEnAtNode) !== normName;
      const cnLag =
        !nameMismatch &&
        isStaleCnLagAtNode({
          nodeId: ins.nodeId,
          normTargetEn: normName,
          cnAtNode,
          prevByNode: prevIdx.prevByNode,
          prevCnOwners: prevIdx.prevCnOwners,
          liveEnNames,
          targetNodeIdsByNormEn,
          cnByNode,
        });
      if (nameMismatch || cnLag) {
        rejectedStaleCnByNodeId.set(ins.nodeId, cnAtNode);
        const prevNode = prevIdx.prevByNode.get(ins.nodeId);
        const prevZh = prevNode?.zhCn.trim() ?? "";
        const isDistinctVerifiedPrev =
          !nameMismatch &&
          cnLag &&
          prevNode !== undefined &&
          !prevIdx.invalidatedNodeIds.has(ins.nodeId) &&
          normalizeNotableNameKey(prevNode.name) === normName &&
          prevZh.length > 0 &&
          prevZh !== cnAtNode.trim();
        if (isDistinctVerifiedPrev) {
          cn = liveByEn !== undefined && liveByEn !== cnAtNode ? liveByEn : prevZh;
        } else {
          invalidatedNodeIds.add(ins.nodeId);
          cn = liveByEn !== undefined && liveByEn !== cnAtNode ? liveByEn : undefined;
        }
      } else {
        cn = cnAtNode;
      }
    } else if (invalidatedNodeIds.has(ins.nodeId)) {
      cn = liveByEn;
    } else {
      cn = liveByEn ?? prevByEn;
    }

    if (cn === undefined) continue;
    nodeIdToCn.set(ins.nodeId, cn);
    if (cleanName.length > 0) enNameToCn.set(cleanName, cn);
    alignedCount += 1;
    const bucket = byZhCn.get(cn) ?? { names: new Set<string>(), nodeIds: [] };
    bucket.names.add(cleanName);
    bucket.nodeIds.push(ins.nodeId);
    byZhCn.set(cn, bucket);
  }

  const duplicateZhCn: InstillDuplicateCnGroup[] = [];
  for (const [zhCn, bucket] of byZhCn) {
    if (bucket.names.size > 1) {
      duplicateZhCn.push({
        zhCn,
        names: [...bucket.names].sort(),
        nodeIds: [...bucket.nodeIds].sort((a, b) => a - b),
      });
    }
  }
  duplicateZhCn.sort((a, b) => (a.zhCn < b.zhCn ? -1 : a.zhCn > b.zhCn ? 1 : 0));

  return {
    nodeIdToCn,
    enNameToCn,
    rejectedStaleCnByNodeId,
    invalidatedNodeIds,
    alignedCount,
    duplicateZhCn,
  };
}

/**
 * Builds an English-entity-safe lookup from previous catalog instills so refreshes migrate
 * verified `zh_cn` by notable English name across `node_id` moves without bleeding onto a
 * renamed notable reusing an old `node_id`.
 */
export function resolveInstillCnFromPrevious(
  previousInstills: readonly PreviousInstillRecord[],
): (nodeId: number, name: string) => string | undefined {
  const byNormEn = new Map<string, string>();
  const ambiguousEn = new Set<string>();
  const byNodeId = new Map<number, PreviousInstillRecord>();
  for (const prev of previousInstills) {
    byNodeId.set(prev.nodeId, prev);
    if (prev.zhCn.trim().length > 0) {
      recordUnambiguousNameMapping(byNormEn, ambiguousEn, prev.name, prev.zhCn);
    }
  }
  return (nodeId: number, name: string): string | undefined => {
    const norm = normalizeNotableNameKey(name);
    const byName = byNormEn.get(norm);
    if (byName !== undefined) return byName;
    const byId = byNodeId.get(nodeId);
    if (byId !== undefined && normalizeNotableNameKey(byId.name) === norm) {
      const clean = byId.zhCn.trim();
      return clean.length > 0 ? clean : undefined;
    }
    return undefined;
  };
}

/**
 * Resolves the final `zh_cn` for a compiled instill entry, preventing invalidated/stale nodes
 * from re-inheriting tainted `previousInstills` translations while allowing clean entity migration.
 */
export function resolveCompiledInstillZhCn(params: {
  readonly nodeId: number;
  readonly name: string;
  readonly instillsCn: InstillsCnAlignmentResult | undefined;
  readonly prevLookup: ((nodeId: number, name: string) => string | undefined) | null;
  readonly previousInstillsTrusted?: boolean | undefined;
  readonly zhPassives: Readonly<Record<string, string>>;
}): string {
  const { nodeId, name, instillsCn, prevLookup, previousInstillsTrusted, zhPassives } = params;
  const rawPassive = Object.hasOwn(zhPassives, name) ? zhPassives[name]?.trim() : undefined;
  const zhPassive = rawPassive !== undefined && rawPassive.length > 0 ? rawPassive : undefined;
  if (instillsCn !== undefined) {
    const isInvalidated = instillsCn.invalidatedNodeIds.has(nodeId);
    const trustedPrev =
      !isInvalidated && previousInstillsTrusted !== false ? prevLookup?.(nodeId, name) : undefined;
    return (
      instillsCn.nodeIdToCn.get(nodeId) ??
      (!isInvalidated ? instillsCn.enNameToCn.get(name.trim()) : undefined) ??
      trustedPrev ??
      zhPassive ??
      ""
    );
  }
  if (zhPassive !== undefined) {
    return zhPassive;
  }
  return previousInstillsTrusted === true ? (prevLookup?.(nodeId, name) ?? "") : "";
}

export interface SourceInstillRecord {
  readonly nodeId: number;
  readonly name: string;
  readonly recipe: readonly [string, string, string];
  readonly stats: readonly string[];
}

export interface CompiledInstillCatalogEntry {
  readonly node_id: number;
  readonly name: string;
  readonly zh_cn: string;
  readonly recipe: [string, string, string];
  readonly stats: string[];
}

export function buildCompiledInstillEntries(params: {
  readonly instills: readonly SourceInstillRecord[];
  readonly instillsCn: InstillsCnAlignmentResult | undefined;
  readonly previousInstills: readonly PreviousInstillRecord[] | null | undefined;
  readonly previousInstillsTrusted?: boolean | undefined;
  readonly zhPassives: Readonly<Record<string, string>>;
}): CompiledInstillCatalogEntry[] {
  const prevLookup =
    params.previousInstills != null && params.previousInstills.length > 0
      ? resolveInstillCnFromPrevious(params.previousInstills)
      : null;
  const prevTrusted = params.previousInstillsTrusted ?? prevLookup !== null;
  return params.instills.map((ins) => ({
    node_id: ins.nodeId,
    name: ins.name,
    zh_cn: resolveCompiledInstillZhCn({
      nodeId: ins.nodeId,
      name: ins.name,
      instillsCn: params.instillsCn,
      prevLookup,
      previousInstillsTrusted: prevTrusted,
      zhPassives: params.zhPassives,
    }),
    recipe: [ins.recipe[0], ins.recipe[1], ins.recipe[2]],
    stats: [...ins.stats],
  }));
}
