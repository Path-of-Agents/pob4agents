// SPDX-License-Identifier: GPL-3.0-only
import { compareAscii, compareStringArrays, type Realm } from "../shared/guards.js";
import { buildRelicTradeQuery, type RelicStatFilterInput } from "./affix_and_trade.js";
import {
  RELIC_R10_DISCLOSURE,
  type RelicBoardSpec,
  type RelicCellPlacement,
  type RelicExactCoverResult,
  type RelicPoolDoc,
  type RelicPoolItem,
  type RelicShapeKey,
  type RelicShapeSpec,
  type RelicTradeCurrency,
} from "./types.js";

export const DEFAULT_RELIC_MAX_NODES = 2_000_000;

export interface SolveRelicPoolOptions {
  readonly board?: RelicBoardSpec | undefined;
  readonly maxNodes?: number | undefined;
  readonly realm?: Realm | undefined;
  readonly league?: string | undefined;
  readonly shapeKey?: RelicShapeKey | undefined;
  readonly shape?: RelicShapeKey | string | undefined;
  readonly statFilters?: readonly RelicStatFilterInput[] | undefined;
  readonly stats?: readonly (string | RelicStatFilterInput)[] | undefined;
  readonly minMatchCount?: number | undefined;
  readonly maxPrice?: number | undefined;
  readonly budget?: number | undefined;
  readonly priceCurrency?: RelicTradeCurrency | undefined;
  readonly currency?: RelicTradeCurrency | undefined;
  readonly shapes?: readonly RelicShapeSpec[] | undefined;
}

export function generatePlacements(
  rows: number,
  cols: number,
  blockedMask: number,
  width: number,
  height: number,
): number[] {
  const out: number[] = [];
  for (let r = 0; r <= rows - height; r += 1) {
    for (let c = 0; c <= cols - width; c += 1) {
      let mask = 0;
      for (let dr = 0; dr < height; dr += 1) {
        const rowBase = (r + dr) * cols;
        for (let dc = 0; dc < width; dc += 1) {
          mask |= 1 << (rowBase + c + dc);
        }
      }
      if ((mask & blockedMask) === 0) {
        out.push(mask >>> 0);
      }
    }
  }
  return out;
}

interface TopEntry {
  readonly score: number;
  readonly cellsUsed: number;
  readonly relicIds: string[];
  readonly keyStr: string;
}

interface PreparedRelic {
  readonly id: string;
  readonly canonicalKey: string;
  readonly area: number;
  readonly score: number;
  readonly density: number;
  readonly tags: readonly number[];
  readonly placements: readonly number[];
}

interface CompiledRelicTables {
  readonly legalCells: number;
  readonly minArea: number;
  readonly caps: Int32Array;
  readonly n: number;
  readonly areas: Int32Array;
  readonly scores: Int32Array;
  readonly ids: readonly string[];
  readonly suffixMax: Float64Array;
  readonly sameAsPrev: Uint8Array;
  readonly groupEnd: Int32Array;
  readonly tagStart: Int32Array;
  readonly tagEnd: Int32Array;
  readonly tagFlat: Int32Array;
  readonly placeStart: Int32Array;
  readonly placeEnd: Int32Array;
  readonly placeFlat: Uint32Array;
}

function compileRelicTables(poolDoc: RelicPoolDoc): CompiledRelicTables {
  const { rows, cols, blockedCells, legalCells } = poolDoc.board;
  let blockedMask = 0;
  for (let i = 0; i < blockedCells.length; i += 1) {
    const cell = blockedCells[i];
    if (cell !== undefined) {
      blockedMask |= 1 << cell;
    }
  }

  const tagNames = Object.keys(poolDoc.maxTagCaps).sort(compareAscii);
  const tagToIdx = new Map<string, number>();
  const caps = new Int32Array(tagNames.length);
  for (let i = 0; i < tagNames.length; i += 1) {
    const name = tagNames[i];
    if (name !== undefined) {
      tagToIdx.set(name, i);
      caps[i] = poolDoc.maxTagCaps[name] ?? 0;
    }
  }

  const items: PreparedRelic[] = [];
  const keyCounts = new Map<string, number>();
  let minArea = legalCells;
  for (let i = 0; i < poolDoc.relics.length; i += 1) {
    const r = poolDoc.relics[i];
    if (r === undefined) {
      continue;
    }
    const area = r.width * r.height;
    if (area < minArea) {
      minArea = area;
    }
    const tags: number[] = [];
    for (let t = 0; t < r.tags.length; t += 1) {
      const tName = r.tags[t];
      const ti = tName !== undefined ? tagToIdx.get(tName) : undefined;
      if (ti !== undefined) {
        tags.push(ti);
      }
    }
    const sortedTagIdxs = [...tags].sort((a, b) => a - b);
    const sortedAllTags = [...r.tags].sort(compareAscii);
    const sortedMods = [...(r.mods ?? [])].sort(compareAscii);
    const canonicalKey = `${r.width}x${r.height}|${r.score}|${sortedTagIdxs.join(",")}|${sortedAllTags.join("\u0002")}|${sortedMods.join("\u0002")}`;
    keyCounts.set(canonicalKey, (keyCounts.get(canonicalKey) ?? 0) + 1);
    items.push({
      id: r.id,
      canonicalKey,
      area,
      score: r.score,
      density: r.score / area,
      tags,
      placements: generatePlacements(rows, cols, blockedMask, r.width, r.height),
    });
  }

  let hasDuplicates = false;
  for (const count of keyCounts.values()) {
    if (count > 1) {
      hasDuplicates = true;
      break;
    }
  }

  items.sort((a, b) => {
    if (a.density !== b.density) {
      return b.density - a.density;
    }
    if (hasDuplicates) {
      const keyCmp = compareAscii(a.canonicalKey, b.canonicalKey);
      if (keyCmp !== 0) {
        return keyCmp;
      }
    }
    return compareAscii(a.id, b.id);
  });

  const n = items.length;
  const sameAsPrev = new Uint8Array(n);
  const groupEnd = new Int32Array(n);
  if (hasDuplicates) {
    let i = 0;
    while (i < n) {
      const key = items[i]?.canonicalKey ?? "";
      let j = i + 1;
      while (j < n && (items[j]?.canonicalKey ?? "") === key) {
        sameAsPrev[j] = 1;
        j += 1;
      }
      for (let k = i; k < j; k += 1) {
        groupEnd[k] = j;
      }
      i = j;
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      groupEnd[i] = i + 1;
    }
  }
  const areas = new Int32Array(n);
  const scores = new Int32Array(n);
  const ids: string[] = new Array<string>(n);
  const suffixMax = new Float64Array(n + 1);

  let totalTags = 0;
  let totalPlacements = 0;
  for (let i = 0; i < n; i += 1) {
    const it = items[i];
    if (it === undefined) {
      continue;
    }
    areas[i] = it.area;
    scores[i] = it.score;
    ids[i] = it.id;
    totalTags += it.tags.length;
    totalPlacements += it.placements.length;
  }

  let mx = 0.0;
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = items[i]?.density ?? 0.0;
    if (d > mx) {
      mx = d;
    }
    suffixMax[i] = mx;
  }

  const tagStart = new Int32Array(n);
  const tagEnd = new Int32Array(n);
  const tagFlat = new Int32Array(totalTags);
  const placeStart = new Int32Array(n);
  const placeEnd = new Int32Array(n);
  const placeFlat = new Uint32Array(totalPlacements);

  let tOff = 0;
  let pOff = 0;
  for (let i = 0; i < n; i += 1) {
    const it = items[i];
    if (it === undefined) {
      continue;
    }
    tagStart[i] = tOff;
    for (let k = 0; k < it.tags.length; k += 1) {
      tagFlat[tOff] = it.tags[k] ?? 0;
      tOff += 1;
    }
    tagEnd[i] = tOff;

    placeStart[i] = pOff;
    for (let k = 0; k < it.placements.length; k += 1) {
      placeFlat[pOff] = it.placements[k] ?? 0;
      pOff += 1;
    }
    placeEnd[i] = pOff;
  }

  return {
    legalCells,
    minArea,
    caps,
    n,
    areas,
    scores,
    ids,
    suffixMax,
    sameAsPrev,
    groupEnd,
    tagStart,
    tagEnd,
    tagFlat,
    placeStart,
    placeEnd,
    placeFlat,
  };
}

export function solveRelicPool(
  poolDoc: RelicPoolDoc,
  options?: SolveRelicPoolOptions | undefined,
): RelicExactCoverResult {
  const effectiveDoc: RelicPoolDoc =
    options?.board !== undefined ? { ...poolDoc, board: options.board } : poolDoc;
  const maxNodes =
    options?.maxNodes !== undefined && Number.isFinite(options.maxNodes) && options.maxNodes >= 1
      ? Math.trunc(options.maxNodes)
      : DEFAULT_RELIC_MAX_NODES;
  const {
    legalCells,
    minArea,
    caps,
    n,
    areas,
    scores,
    ids,
    suffixMax,
    sameAsPrev,
    groupEnd,
    tagStart,
    tagEnd,
    tagFlat,
    placeStart,
    placeEnd,
    placeFlat,
  } = compileRelicTables(effectiveDoc);

  const tagCounts = new Int32Array(caps.length);
  const chosenIdx = new Int32Array(legalCells);
  let chosenLen = 0;

  const top5: TopEntry[] = [];
  const top5Keys = new Set<string>();
  let fifthScore = -1;
  let hasFive = false;
  let nodesExplored = 0;
  let truncated = false;

  function maybeRecord(curScore: number, cellsUsed: number): void {
    if (curScore <= 0) {
      return;
    }
    if (hasFive && curScore <= fifthScore) {
      return;
    }
    const relicIds: string[] = [];
    for (let i = 0; i < chosenLen; i += 1) {
      const idx = chosenIdx[i] ?? 0;
      relicIds.push(ids[idx] ?? "");
    }
    relicIds.sort(compareAscii);
    const keyStr = relicIds.join("\u0001");
    if (top5Keys.has(keyStr)) {
      return;
    }
    top5.push({ score: curScore, cellsUsed, relicIds, keyStr });
    top5Keys.add(keyStr);
    top5.sort((a, b) => {
      if (a.score !== b.score) {
        return b.score - a.score;
      }
      if (a.cellsUsed !== b.cellsUsed) {
        return b.cellsUsed - a.cellsUsed;
      }
      return compareStringArrays(a.relicIds, b.relicIds);
    });
    if (top5.length > 5) {
      const removed = top5.pop();
      if (removed !== undefined) {
        top5Keys.delete(removed.keyStr);
      }
    }
    if (top5.length === 5) {
      hasFive = true;
      fifthScore = top5[4]?.score ?? -1;
    }
  }

  function dfs(
    idx: number,
    occ: number,
    freeCells: number,
    curScore: number,
    prevPlaceOffset: number,
  ): void {
    if (truncated) {
      return;
    }
    if (nodesExplored >= maxNodes) {
      truncated = true;
      return;
    }
    nodesExplored += 1;
    if (idx === n || freeCells < minArea) {
      maybeRecord(curScore, legalCells - freeCells);
      return;
    }
    if (hasFive && curScore + freeCells * (suffixMax[idx] ?? 0.0) <= fifthScore) {
      return;
    }
    const area = areas[idx] ?? 0;
    if (area <= freeCells) {
      const ts = tagStart[idx] ?? 0;
      const te = tagEnd[idx] ?? 0;
      let canPlace = true;
      for (let t = ts; t < te; t += 1) {
        const ti = tagFlat[t] ?? 0;
        if ((tagCounts[ti] ?? 0) >= (caps[ti] ?? 0)) {
          canPlace = false;
          break;
        }
      }
      if (canPlace) {
        for (let t = ts; t < te; t += 1) {
          const ti = tagFlat[t] ?? 0;
          tagCounts[ti] = (tagCounts[ti] ?? 0) + 1;
        }
        chosenIdx[chosenLen] = idx;
        chosenLen += 1;
        const nextScore = curScore + (scores[idx] ?? 0);
        const nextFree = freeCells - area;
        const ps = placeStart[idx] ?? 0;
        const pe = placeEnd[idx] ?? 0;
        const startP =
          sameAsPrev[idx] === 1 && prevPlaceOffset >= 0 ? ps + prevPlaceOffset + 1 : ps;
        for (let p = startP; p < pe; p += 1) {
          const pm = placeFlat[p] ?? 0;
          if ((occ & pm) === 0) {
            dfs(idx + 1, (occ | pm) >>> 0, nextFree, nextScore, p - ps);
            if (truncated) {
              break;
            }
          }
        }
        chosenLen -= 1;
        for (let t = ts; t < te; t += 1) {
          const ti = tagFlat[t] ?? 0;
          tagCounts[ti] = (tagCounts[ti] ?? 0) - 1;
        }
      }
    }
    if (!truncated) {
      dfs(groupEnd[idx] ?? idx + 1, occ, freeCells, curScore, -1);
    }
  }

  dfs(0, 0, legalCells, 0, -1);

  const tradeQuery =
    options?.realm !== undefined
      ? buildRelicTradeQuery({
          realm: options.realm,
          league: options.league ?? "Standard",
          shapeKey: options.shapeKey,
          shape: options.shape,
          statFilters: options.statFilters,
          stats: options.stats,
          minMatchCount: options.minMatchCount,
          maxPrice: options.maxPrice,
          budget: options.budget,
          priceCurrency: options.priceCurrency,
          currency: options.currency,
          shapes: options.shapes,
        })
      : undefined;

  return {
    bestScore: top5[0]?.score ?? 0,
    top5: top5.map((e) => ({
      score: e.score,
      cellsUsed: e.cellsUsed,
      relicIds: e.relicIds,
    })),
    nodesExplored,
    weightDisclosure: RELIC_R10_DISCLOSURE,
    ...(truncated
      ? { truncated: true, truncationReason: "node_limit" as const, nodeBudget: maxNodes }
      : {}),
    ...(tradeQuery !== undefined ? { tradeQuery } : {}),
  };
}

export function reconstructRelicPlacements(
  board: RelicBoardSpec,
  relics: readonly RelicPoolItem[],
  relicIds: readonly string[],
): readonly RelicCellPlacement[] | null {
  const byId = new Map<string, RelicPoolItem>();
  for (const r of relics) {
    byId.set(r.id, r);
  }
  const selected: RelicPoolItem[] = [];
  for (const id of relicIds) {
    const item = byId.get(id);
    if (item === undefined) {
      return null;
    }
    selected.push(item);
  }
  selected.sort(
    (a, b) =>
      b.width * b.height - a.width * a.height ||
      b.width - a.width ||
      b.height - a.height ||
      compareAscii(a.id, b.id),
  );

  let blockedMask = 0;
  for (const cell of board.blockedCells) {
    blockedMask |= 1 << cell;
  }

  interface CandidatePos {
    readonly row: number;
    readonly col: number;
    readonly mask: number;
  }

  const posLists: CandidatePos[][] = selected.map((item) => {
    const list: CandidatePos[] = [];
    for (let r = 0; r <= board.rows - item.height; r += 1) {
      for (let c = 0; c <= board.cols - item.width; c += 1) {
        let mask = 0;
        for (let dr = 0; dr < item.height; dr += 1) {
          const rowBase = (r + dr) * board.cols;
          for (let dc = 0; dc < item.width; dc += 1) {
            mask |= 1 << (rowBase + c + dc);
          }
        }
        if ((mask & blockedMask) === 0) {
          list.push({ row: r, col: c, mask: mask >>> 0 });
        }
      }
    }
    return list;
  });

  const placed: RelicCellPlacement[] = [];
  let steps = 0;
  function backtrack(idx: number, occ: number, prevPosIdx: number): boolean {
    if (idx === selected.length) {
      return true;
    }
    if (steps >= DEFAULT_RELIC_MAX_NODES) {
      return false;
    }
    steps += 1;
    const item = selected[idx];
    const positions = posLists[idx];
    if (item === undefined || positions === undefined) {
      return false;
    }
    const prev = idx > 0 ? selected[idx - 1] : undefined;
    const sameShapeAsPrev =
      prev !== undefined && prev.width === item.width && prev.height === item.height;
    const startP = sameShapeAsPrev && prevPosIdx >= 0 ? prevPosIdx + 1 : 0;
    for (let p = startP; p < positions.length; p += 1) {
      const pos = positions[p];
      if (pos === undefined || (occ & pos.mask) !== 0) {
        continue;
      }
      placed.push({
        relicId: item.id,
        row: pos.row,
        col: pos.col,
        width: item.width,
        height: item.height,
        cellMask: pos.mask,
      });
      if (backtrack(idx + 1, (occ | pos.mask) >>> 0, p)) {
        return true;
      }
      placed.pop();
    }
    return false;
  }

  return backtrack(0, 0, -1) ? placed : null;
}
