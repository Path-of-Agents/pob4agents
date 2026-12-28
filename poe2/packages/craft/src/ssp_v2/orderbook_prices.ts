// SPDX-License-Identifier: GPL-3.0-only
/**
 * Order-book stock-depth slippage wrapper around `PriceBook` for CraftSolver v2 (`ssp_v2`).
 * Penalizes routes whose expected base or currency consumption approaches/exceeds live stock.
 * Pure isomorphic module (0 node:* imports).
 */

import { normKey } from "../catalog/slug_compiler.js";
import type { PriceBook } from "../price_book.js";
import type { LeverEntry } from "../types.js";
import type { StockDepthEntry } from "./types.js";

const THIN_STOCK_DEMAND_FRACTION = 0.3;

export interface EffectivePriceEval {
  readonly unitCostEx: number;
  readonly stockTight: boolean;
  readonly stockWarning: string | null;
}

export class OrderBookPriceModel {
  readonly baseBook: PriceBook;
  readonly stockByKey: ReadonlyMap<string, StockDepthEntry>;
  readonly baseStockCount: number | null;

  constructor(
    baseBook: PriceBook,
    stockDepth?: Readonly<Record<string, StockDepthEntry>> | null,
    baseStockCount?: number | null,
  ) {
    this.baseBook = baseBook;
    const map = new Map<string, StockDepthEntry>();
    if (stockDepth !== undefined && stockDepth !== null) {
      for (const [k, v] of Object.entries(stockDepth)) {
        if (Number.isFinite(v.availableStock) && v.availableStock >= 0) {
          map.set(normKey(k), v);
        }
      }
    }
    this.stockByKey = map;
    this.baseStockCount =
      baseStockCount !== undefined && baseStockCount !== null && Number.isFinite(baseStockCount)
        ? Math.max(0, Math.trunc(baseStockCount))
        : null;
  }

  /**
   * Compute stepped slippage-adjusted cost for purchasing `expectedDemand` copies of a base item.
   */
  effectiveBaseCost(rawBaseCostEx: number, expectedRestarts: number): EffectivePriceEval {
    const safeCost = Math.max(0.1, rawBaseCostEx);
    if (this.baseStockCount === null || expectedRestarts <= 0) {
      return { unitCostEx: safeCost, stockTight: false, stockWarning: null };
    }
    if (this.baseStockCount === 0) {
      return {
        unitCostEx: safeCost * 8.0,
        stockTight: true,
        stockWarning: `底材在售库存为 0（预计需 ${Math.ceil(expectedRestarts)} 件），当前无在售替换底材`,
      };
    }
    if (expectedRestarts <= 1) {
      return { unitCostEx: safeCost, stockTight: false, stockWarning: null };
    }
    const demand = expectedRestarts;
    const softCap = Math.max(1, this.baseStockCount * THIN_STOCK_DEMAND_FRACTION);
    if (demand <= softCap) {
      return { unitCostEx: safeCost, stockTight: false, stockWarning: null };
    }
    if (demand <= this.baseStockCount) {
      const excessRatio = (demand - softCap) / Math.max(1, this.baseStockCount - softCap);
      const mult = 1.0 + 0.5 * excessRatio;
      return {
        unitCostEx: safeCost * mult,
        stockTight: true,
        stockWarning: `底材在售库存偏紧（预计需 ${Math.ceil(demand)} 件 / 在售 ${this.baseStockCount} 件），已按阶梯滑点上调成本`,
      };
    }
    // Severe supply exhaustion penalty pushes solver toward base-preserving annul/chaos routes.
    const shortageFactor = Math.min(8.0, 1.5 + (demand / Math.max(1, this.baseStockCount) - 1.0));
    return {
      unitCostEx: safeCost * shortageFactor,
      stockTight: true,
      stockWarning: `底材在售库存不足（预计需 ${Math.ceil(demand)} 件 > 在售 ${this.baseStockCount} 件），存在买断货风险`,
    };
  }

  /**
   * Lookup effective action cost (currency + omens), applying stock depth escalation if scarce.
   */
  effectiveActionCost(
    lever: LeverEntry,
    omens: readonly LeverEntry[],
    expectedUses = 1,
  ): EffectivePriceEval | null {
    if (this.baseBook.isExcluded(lever) || omens.some((o) => this.baseBook.isExcluded(o))) {
      return null;
    }
    let rawTotal = 0;
    try {
      rawTotal = this.baseBook.actionCost(lever, omens);
    } catch {
      return null;
    }
    if (this.stockByKey.size === 0) {
      return {
        unitCostEx: rawTotal,
        stockTight: false,
        stockWarning: null,
      };
    }
    let extraSlippage = 0;
    let stockTight = false;
    let warn: string | null = null;
    const totalItems = 1 + omens.length;
    for (let idx = 0; idx < totalItems; idx += 1) {
      const item = idx === 0 ? lever : omens[idx - 1];
      if (item === undefined) continue;
      const entry = this.stockByKey.get(item.leverId) ?? this.stockByKey.get(normKey(item.name));
      if (entry === undefined) continue;
      const softCap =
        entry.availableStock === 0
          ? 0
          : Math.max(1, entry.availableStock * THIN_STOCK_DEMAND_FRACTION);
      if (expectedUses > softCap) {
        stockTight = true;
        const unit = this.baseBook.priceOf(item) ?? 0;
        const escalated =
          entry.escalatedPriceEx !== undefined && entry.escalatedPriceEx > unit
            ? entry.escalatedPriceEx
            : unit * (expectedUses > entry.availableStock ? 2.0 : 1.35);
        extraSlippage += Math.max(0, escalated - unit);
        if (warn === null) {
          warn = `${item.name} 在售库存仅 ${entry.availableStock} 件，批量采购将触发滑点`;
        }
      }
    }
    return {
      unitCostEx: rawTotal + extraSlippage,
      stockTight,
      stockWarning: warn,
    };
  }
}
