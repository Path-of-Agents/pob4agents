// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  err,
  ok,
  type Result,
  readNumberOr,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import {
  isRecord,
  isUnknownArray,
  type Realm,
  readNumberArray,
  readStringArray,
  type SecurableTrade2Status,
} from "../shared/guards.js";

export const RELIC_R10_DISCLOSURE =
  "R-10 disclosure: PoE2 Sekhema Relic affix pool DropChance=1 weights are undisclosed; exact crafting/reforge odds are intentionally not fabricated.";

export type RelicShapeKey =
  | "urn_1x2"
  | "seal_2x1"
  | "amphora_1x3"
  | "tapestry_3x1"
  | "coffer_2x2"
  | "incense_1x4"
  | "censer_4x1";

export interface RelicShapeSpec {
  readonly key: RelicShapeKey;
  readonly width: number;
  readonly height: number;
  readonly area: number;
  readonly intlBase: string;
  readonly twBase: string;
  readonly cnBase: string;
  readonly allowedTags: readonly string[];
}

export const SEKHEMA_RELIC_SHAPES: readonly RelicShapeSpec[] = [
  {
    key: "urn_1x2",
    width: 1,
    height: 2,
    area: 2,
    intlBase: "Urn Relic",
    twBase: "甕聖物",
    cnBase: "古瓮圣物",
    allowedTags: [
      "honour_res",
      "max_honour",
      "merchant",
      "move_speed",
      "relic_quant",
      "boss_dmg",
      "defences",
    ],
  },
  {
    key: "seal_2x1",
    width: 2,
    height: 1,
    area: 2,
    intlBase: "Seal Relic",
    twBase: "印記聖物",
    cnBase: "印记圣物",
    allowedTags: [
      "honour_res",
      "max_honour",
      "merchant",
      "move_speed",
      "relic_quant",
      "boss_dmg",
      "defences",
      "fountain",
    ],
  },
  {
    key: "amphora_1x3",
    width: 1,
    height: 3,
    area: 3,
    intlBase: "Amphora Relic",
    twBase: "雙耳瓶聖物",
    cnBase: "双耳瓶圣物",
    allowedTags: [
      "boss_dmg",
      "relic_quant",
      "fountain",
      "max_honour",
      "merchant",
      "defences",
      "move_speed",
    ],
  },
  {
    key: "tapestry_3x1",
    width: 3,
    height: 1,
    area: 3,
    intlBase: "Tapestry Relic",
    twBase: "掛毯聖物",
    cnBase: "挂毯圣物",
    allowedTags: ["honour_res", "defences", "max_honour", "boss_dmg", "fountain", "relic_quant"],
  },
  {
    key: "coffer_2x2",
    width: 2,
    height: 2,
    area: 4,
    intlBase: "Coffer Relic",
    twBase: "寶箱聖物",
    cnBase: "宝箱圣物",
    allowedTags: ["merchant", "relic_quant", "defences", "honour_res", "max_honour", "boss_dmg"],
  },
  {
    key: "incense_1x4",
    width: 1,
    height: 4,
    area: 4,
    intlBase: "Incense Relic",
    twBase: "薰香聖物",
    cnBase: "薰香圣物",
    allowedTags: [
      "boss_dmg",
      "honour_res",
      "fountain",
      "max_honour",
      "merchant",
      "defences",
      "relic_quant",
    ],
  },
  {
    key: "censer_4x1",
    width: 4,
    height: 1,
    area: 4,
    intlBase: "Censer Relic",
    twBase: "香爐聖物",
    cnBase: "香炉圣物",
    allowedTags: [
      "relic_quant",
      "defences",
      "boss_dmg",
      "move_speed",
      "max_honour",
      "fountain",
      "honour_res",
    ],
  },
] as const;

export interface RelicPoolItem {
  readonly id: string;
  readonly name?: string | undefined;
  readonly width: number;
  readonly height: number;
  readonly score: number;
  readonly tags: readonly string[];
  readonly mods?: readonly string[] | undefined;
}

export interface RelicBoardSpec {
  readonly rows: number;
  readonly cols: number;
  readonly blockedCells: readonly number[];
  readonly legalCells: number;
}

export interface RelicLayout {
  readonly score: number;
  readonly cellsUsed: number;
  readonly relicIds: readonly string[];
}

export interface RelicCellPlacement {
  readonly relicId: string;
  readonly row: number;
  readonly col: number;
  readonly width: number;
  readonly height: number;
  readonly cellMask: number;
}

export type RelicTradeCurrency = "exalted" | "chaos" | "divine";

export interface RelicExactCoverResult {
  readonly bestScore: number;
  readonly top5: readonly RelicLayout[];
  readonly nodesExplored: number;
  readonly weightDisclosure: string;
  readonly truncated?: boolean | undefined;
  readonly truncationReason?: "node_limit" | undefined;
  readonly nodeBudget?: number | undefined;
  readonly tradeQuery?: RelicTradeQueryResult | undefined;
}

export interface RelicPoolDoc {
  readonly schemaVersion?: string | undefined;
  readonly board: RelicBoardSpec;
  readonly maxTagCaps: Readonly<Record<string, number>>;
  readonly relics: readonly RelicPoolItem[];
  readonly golden?: RelicExactCoverResult | undefined;
}

export interface RelicAffixValidationResult {
  readonly valid: boolean;
  readonly shapeKey: RelicShapeKey | null;
  readonly issues: readonly string[];
  readonly weightDisclosure: string;
}

export interface SecurableRelicQueryPayload {
  readonly query: {
    readonly status: SecurableTrade2Status;
    readonly type?: string;
    readonly stats: readonly {
      readonly type: "and" | "count";
      readonly value?: { readonly min: number };
      readonly filters: readonly {
        readonly id: string;
        readonly value?: { readonly min?: number; readonly max?: number };
      }[];
    }[];
    readonly filters: {
      readonly type_filters: {
        readonly filters: {
          readonly category: { readonly option: "sanctum.relic" };
        };
      };
      readonly trade_filters?: {
        readonly filters: {
          readonly price: { readonly max: number; readonly option?: string };
        };
      };
    };
  };
  readonly sort: { readonly price: "asc" };
}

export interface RelicTradeQueryResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly realm: Realm;
  readonly league: string;
  readonly shapeKey: RelicShapeKey | null;
  readonly localBase: string | null;
  readonly queryPayload: SecurableRelicQueryPayload;
  readonly tradeUrl: string;
  readonly weightDisclosure: string;
}

/** Cells the board solver can address: it keeps occupancy in one 32-bit mask. */
export const MAX_RELIC_BOARD_CELLS = 32;

export function parseRelicPoolDoc(raw: unknown): Result<RelicPoolDoc> {
  if (!isRecord(raw) || !isRecord(raw.board) || !isUnknownArray(raw.relics)) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Relic pool document must include 'board' object and 'relics' array",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      ),
    );
  }
  const b = raw.board;
  const rows = readNumberOr(b, "rows", 0);
  const cols = readNumberOr(b, "cols", 0);
  const legalCells = readNumberOr(b, "legalCells", 0);
  const blockedCells = readNumberArray(b, "blockedCells");
  if (
    !Number.isInteger(rows) ||
    rows <= 0 ||
    !Number.isInteger(cols) ||
    cols <= 0 ||
    legalCells <= 0
  ) {
    return err(
      new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid relic board geometry: ${rows}x${cols} (legalCells=${legalCells})`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      ),
    );
  }

  // The solver packs the board into one 32-bit mask and trusts `legalCells`, so a board it
  // cannot represent would come back as a confident, wrong plan. Refuse it here instead.
  const cellCount = rows * cols;
  const usableCells = cellCount - new Set(blockedCells).size;
  // Judged on the raw value: `readNumberArray` drops whatever is not a number, and a dropped
  // entry would hand the planner a cell the pool meant to block.
  const blockedRaw = b.blockedCells === undefined ? [] : b.blockedCells;
  const blockedCellsValid =
    isUnknownArray(blockedRaw) &&
    blockedRaw.every(
      (cell) => typeof cell === "number" && Number.isInteger(cell) && cell >= 0 && cell < cellCount,
    );
  const boardProblem =
    cellCount > MAX_RELIC_BOARD_CELLS
      ? `${rows}x${cols} is ${cellCount} cells, and the planner handles at most ${MAX_RELIC_BOARD_CELLS}`
      : !blockedCellsValid
        ? `blockedCells must be a list of cell indexes (row * cols + col) from 0 to ${cellCount - 1}`
        : legalCells !== usableCells
          ? `legalCells=${legalCells} must equal ${rows}x${cols} minus the blocked cells (${usableCells})`
          : null;
  if (boardProblem !== null) {
    return err(
      new AppError("POE2-INVALID-ARGS", "InvalidArgs", `Invalid relic board: ${boardProblem}.`, {
        exitCode: EXIT_CODES.INVALID_ARGS,
      }),
    );
  }

  const maxTagCaps: Record<string, number> = {};
  if (isRecord(raw.maxTagCaps)) {
    for (const [k, v] of Object.entries(raw.maxTagCaps)) {
      if (typeof v === "number" && Number.isInteger(v) && v >= 0) {
        maxTagCaps[k] = v;
      }
    }
  }

  const relics: RelicPoolItem[] = [];
  for (const item of raw.relics) {
    if (!isRecord(item)) {
      continue;
    }
    const id = readStringOr(item, "id").trim();
    const width = readNumberOr(item, "width", 0);
    const height = readNumberOr(item, "height", 0);
    const score = readNumberOr(item, "score", -1);
    if (
      id.length === 0 ||
      !Number.isInteger(width) ||
      width <= 0 ||
      !Number.isInteger(height) ||
      height <= 0 ||
      !Number.isInteger(score) ||
      score < 0
    ) {
      return err(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Invalid relic item '${id}': width=${width}, height=${height}, score=${score}`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
    }
    const name = readOptionalString(item, "name");
    const mods = isUnknownArray(item.mods) ? readStringArray(item, "mods") : undefined;
    relics.push({
      id,
      ...(name !== undefined ? { name } : {}),
      width,
      height,
      score,
      tags: readStringArray(item, "tags"),
      ...(mods !== undefined ? { mods } : {}),
    });
  }

  const schemaVersion = readOptionalString(raw, "schemaVersion");
  return ok({
    ...(schemaVersion !== undefined ? { schemaVersion } : {}),
    board: { rows, cols, blockedCells, legalCells },
    maxTagCaps,
    relics,
  });
}
