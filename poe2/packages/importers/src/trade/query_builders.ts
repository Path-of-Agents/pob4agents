// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
import {
  TRADE2_LOCKED_STATUS,
  type Trade2QueryBody,
  type Trade2StatGroup,
} from "@pob4agents/schema";
import { lockSecurableQuery } from "./securable.js";

const SLOT_TO_CATEGORY: Readonly<Record<string, string>> = {
  helmet: "armour.helmet",
  "body armour": "armour.chest",
  gloves: "armour.gloves",
  boots: "armour.boots",
  amulet: "accessory.amulet",
  "ring 1": "accessory.ring",
  "ring 2": "accessory.ring",
  belt: "accessory.belt",
  "weapon 1": "weapon",
  "weapon 2": "armour.shield",
};

export interface BasicSecurableQueryOptions {
  readonly slot?: string | undefined;
  readonly type?: string | undefined;
  readonly name?: string | undefined;
}

export function buildBasicSecurableQuery(options: BasicSecurableQueryOptions): Trade2QueryBody {
  const category =
    options.slot !== undefined ? ownValue(SLOT_TO_CATEGORY, options.slot.toLowerCase()) : undefined;
  const queryObj: Record<string, unknown> = {
    status: { option: TRADE2_LOCKED_STATUS },
    stats: [],
  };
  if (options.name !== undefined && options.name.trim().length > 0) {
    queryObj.name = options.name.trim();
  }
  if (options.type !== undefined && options.type.trim().length > 0) {
    queryObj.type = options.type.trim();
  }
  if (category !== undefined) {
    queryObj.filters = {
      type_filters: {
        filters: { category: { option: category } },
      },
    };
  }
  return lockSecurableQuery({
    query: queryObj,
    sort: { price: "asc" },
  });
}

export function parseItemTextToSecurableQuery(rawText: string): Trade2QueryBody {
  const lines = rawText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let rarity = "Rare";
  let headerLines: string[] = [];
  for (const ln of lines) {
    if (ln.startsWith("--------")) {
      break;
    }
    const rarMatch = /^(?:Rarity|稀有度|稀\s*有\s*度)\s*[:：]\s*(.+)$/i.exec(ln);
    if (rarMatch?.[1] !== undefined) {
      rarity = rarMatch[1].trim();
      continue;
    }
    if (/^(?:Item Class|物品类别|物品種類)\s*[:：]/i.test(ln)) {
      continue;
    }
    headerLines.push(ln);
  }
  headerLines = headerLines.slice(0, 2);
  const isUnique = /unique|传奇|傳奇/i.test(rarity);
  const name = isUnique && headerLines.length >= 2 ? headerLines[0] : undefined;
  const type = headerLines.length >= 2 ? headerLines[1] : headerLines[0];
  return buildBasicSecurableQuery({ name, type });
}

export interface ItemPricerQueryOptions {
  readonly baseName: string;
  readonly ilvl: number;
  readonly fracturedOnly: boolean;
  readonly rarityOption?: "normal" | "magic" | "nonunique" | undefined;
  readonly excludeCorruptedAndMirrored?: boolean | undefined;
  readonly stats?: readonly Trade2StatGroup[] | undefined;
}

export function buildItemPricerQuery(options: ItemPricerQueryOptions): Trade2QueryBody {
  return lockSecurableQuery({
    query: {
      status: { option: TRADE2_LOCKED_STATUS },
      type: options.baseName,
      filters: {
        ...(options.rarityOption !== undefined
          ? {
              type_filters: {
                filters: {
                  rarity: { option: options.rarityOption },
                },
              },
            }
          : {}),
        misc_filters: {
          filters: {
            ilvl: { min: options.ilvl },
            ...(options.excludeCorruptedAndMirrored === true
              ? {
                  corrupted: { option: "false" },
                  mirrored: { option: "false" },
                }
              : {}),
            ...(options.fracturedOnly ? { fractured_item: { option: "true" } } : {}),
          },
        },
      },
      stats: options.stats !== undefined ? [...options.stats] : [],
    },
    sort: { price: "asc" },
  });
}
