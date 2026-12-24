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

/**
 * Aligns PoE2 instill notable CN names via official Trade2 `enchant.stat_2954116742|<nodeId>`
 * (with `explicit.` fallback) while guarding against stale `nodeId` reuse across patches:
 * - Verifies each `nodeId` against its paired English notable name (`intlStats` or `previousInstills`).
 * - Refuses to bind a stale `nodeId` CN name onto a renamed/reused English notable.
 * - Migrates verified CN names by stable English entity name when a notable moves to a new `nodeId`.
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

  const prevEnByNode = new Map<number, string>();
  const prevCnByNormEn = new Map<string, string>();
  const ambiguousPrevEn = new Set<string>();
  for (const prev of options.previousInstills ?? []) {
    const cleanEn = prev.name.trim();
    if (cleanEn.length === 0) continue;
    prevEnByNode.set(prev.nodeId, cleanEn);
    if (prev.zhCn.trim().length > 0) {
      recordUnambiguousNameMapping(prevCnByNormEn, ambiguousPrevEn, cleanEn, prev.zhCn);
    }
  }

  const liveCnByNormEn = new Map<string, string>();
  const ambiguousLiveEn = new Set<string>();
  for (const [nodeId, cn] of cnByNode) {
    const pairedEn = intlEnByNode.get(nodeId) ?? prevEnByNode.get(nodeId);
    if (pairedEn !== undefined) {
      recordUnambiguousNameMapping(liveCnByNormEn, ambiguousLiveEn, pairedEn, cn);
    }
  }

  const nodeIdToCn = new Map<number, string>();
  const enNameToCn = new Map<string, string>();
  const rejectedStaleCnByNodeId = new Map<number, string>();
  const byZhCn = new Map<string, { names: Set<string>; nodeIds: number[] }>();
  let alignedCount = 0;

  for (const ins of instills) {
    const cleanName = ins.name.trim();
    const normName = normalizeNotableNameKey(cleanName);
    const cnAtNode = cnByNode.get(ins.nodeId);
    const pairedEnAtNode = intlEnByNode.get(ins.nodeId) ?? prevEnByNode.get(ins.nodeId);
    const byEnName = liveCnByNormEn.get(normName) ?? prevCnByNormEn.get(normName);

    let cn: string | undefined;
    if (cnAtNode !== undefined) {
      if (pairedEnAtNode === undefined || normalizeNotableNameKey(pairedEnAtNode) === normName) {
        cn = cnAtNode;
      } else {
        rejectedStaleCnByNodeId.set(ins.nodeId, cnAtNode);
        cn = byEnName;
      }
    } else {
      cn = byEnName;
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

  return { nodeIdToCn, enNameToCn, rejectedStaleCnByNodeId, alignedCount, duplicateZhCn };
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
