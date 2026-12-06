// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import {
  evaluateInstillsLive,
  evaluateRunesLive,
  loadCraftEngineFromDir,
  loadRuneInstillCatalogFromDir,
  orchestrateCraftV2,
} from "@pob4agents/analyzer";
import { GAME_ID } from "@pob4agents/core";
import {
  computeMatchedTiersForState,
  computeNextStepOutcomes,
  createCraftingState,
  defaultRarityForLever,
  inspectBasePool,
  inspectItemText,
  PriceBook,
} from "@pob4agents/craft";
import { z } from "zod";
import {
  assertNoCookiesOrSecrets,
  assertSafeTextInput,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
} from "../security.js";
import { type McpToolContext, resolveMcpAssetsDataDir } from "./types.js";

const REALM_ENUM = z.enum(["intl", "tw", "cn"]);
const METRIC_ENUM = z.enum([
  "CombinedDPS",
  "TotalDPS",
  "FullDPS",
  "TotalEHP",
  "Life",
  "EnergyShield",
  "Spirit",
]);
const MAX_MCP_CRAFT_SIMS = 1_000 as const;

const CRAFT_AND_ITEM_SCHEMA = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("item_inspect"),
      item_text: z.string().min(1).describe("Raw PoE2 item text (EN, TW, or CN)."),
      base: z.string().min(1).optional(),
      ilvl: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal("craft_inspect"),
      base: z.string().min(1).describe("PoE2 base item name (EN or ZH)."),
      ilvl: z.number().int().min(1).max(100).optional(),
      lever: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal("craft_odds"),
      base: z.string().min(1).describe("PoE2 base item name (EN or ZH)."),
      ilvl: z.number().int().min(1).max(100).optional(),
      want: z.array(z.string().min(1)).min(1).describe("Target modifiers to compute hit odds for."),
      item_text: z.string().min(1).optional(),
      lever: z.string().min(1).optional(),
      omens: z.array(z.string().min(1)).optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal("craft_plan_v2"),
      base: z.string().min(1).describe("PoE2 base item name."),
      ilvl: z.number().int().min(1).max(100).optional(),
      want: z.array(z.string().min(1)).min(1).describe("Must-have target modifiers."),
      buy_price: z
        .number()
        .min(0)
        .optional()
        .describe("Optional finished item buyout price in Ex."),
      base_cost: z.number().min(0).optional().describe("Optional clean base cost in Ex."),
      sims: z.number().int().min(20).max(MAX_MCP_CRAFT_SIMS).optional(),
      seed: z.number().int().optional(),
      realm: REALM_ENUM.optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal("craft_next_v2"),
      item_text: z.string().min(1).describe("Current PoE2 item clipboard text."),
      want: z.array(z.string().min(1)).min(1).describe("Must-have target modifiers."),
      ilvl: z.number().int().min(1).max(100).optional(),
      buy_price: z.number().min(0).optional(),
      sims: z.number().int().min(20).max(MAX_MCP_CRAFT_SIMS).optional(),
      seed: z.number().int().optional(),
      realm: REALM_ENUM.optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal("instill_rank"),
      build_id: z.string().min(1).describe("Cached PoE2 build_id."),
      limit: z.number().int().min(1).max(30).optional(),
      metric: METRIC_ENUM.optional(),
      max_budget_ex: z.number().min(0).optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal("rune_rank"),
      build_id: z.string().min(1).describe("Cached PoE2 build_id."),
      slot: z.string().min(1).optional().describe("Target equipment slot (default Weapon 1)."),
      limit: z.number().int().min(1).max(30).optional(),
      metric: METRIC_ENUM.optional(),
      max_budget_ex: z.number().min(0).optional(),
    })
    .strict(),
]);

type CraftAndItemArgs = z.infer<typeof CRAFT_AND_ITEM_SCHEMA>;

type LiveRankArgs = Extract<CraftAndItemArgs, { mode: "instill_rank" | "rune_rank" }>;

async function executeLiveAugmentRank(
  args: LiveRankArgs,
  ctx: McpToolContext,
  dataDir: string,
): Promise<Record<string, unknown>> {
  const { cache, enginePool } = ctx.services;
  const catalog = loadRuneInstillCatalogFromDir(dataDir);
  return cache.withBuildLock(ctx.auth.userId, args.build_id, async () => {
    const cached = cache.get(ctx.auth.userId, args.build_id);
    const report = await enginePool.withLoadedBuild(cached, (worker) =>
      args.mode === "instill_rank"
        ? evaluateInstillsLive(worker, {
            catalog,
            metric: args.metric ?? "CombinedDPS",
            limit: args.limit ?? 10,
            maxBudgetEx: args.max_budget_ex,
          })
        : evaluateRunesLive(worker, {
            catalog,
            slot: args.slot ?? "Weapon 1",
            metric: args.metric ?? "CombinedDPS",
            limit: args.limit ?? 10,
            maxBudgetEx: args.max_budget_ex,
          }),
    );
    return { ok: true, mode: args.mode, build_id: cached.buildId, ...report };
  });
}

async function executeCraftAndItem(
  args: CraftAndItemArgs,
  ctx: McpToolContext,
): Promise<Record<string, unknown>> {
  const { config } = ctx.services;
  const dataDir = resolveMcpAssetsDataDir(config);

  switch (args.mode) {
    case "item_inspect": {
      assertSafeTextInput(args.item_text, "item_text");
      const engine = loadCraftEngineFromDir(dataDir);
      const rep = inspectItemText(args.item_text, engine, {
        ...(args.base !== undefined ? { baseOverride: args.base } : {}),
        ...(args.ilvl !== undefined ? { ilvlOverride: args.ilvl } : {}),
      });
      return {
        ok: true,
        game: GAME_ID,
        mode: args.mode,
        patch: rep.patch,
        itemCategory: rep.itemCategory,
        rarity: rep.rarity,
        itemName: rep.itemName,
        baseType: rep.baseType,
        baseSlug: rep.baseSlug,
        ilvl: rep.ilvl,
        corrupted: rep.corrupted,
        sanctified: rep.sanctified,
        openPrefixes: rep.openPrefixes,
        openSuffixes: rep.openSuffixes,
        craftedSlot: rep.craftedSlot,
        implicits: rep.implicits,
        prefixes: rep.prefixes,
        suffixes: rep.suffixes,
        warnings: rep.warnings,
      };
    }

    case "craft_inspect": {
      assertNoCookiesOrSecrets(args.base, "base");
      const engine = loadCraftEngineFromDir(dataDir);
      const report = inspectBasePool(args.base, engine, {
        ...(args.ilvl !== undefined ? { ilvl: args.ilvl } : {}),
        ...(args.lever !== undefined ? { leverName: args.lever } : {}),
      });
      return {
        ok: true,
        game: report.game,
        mode: args.mode,
        patch: report.patch,
        baseType: report.baseType,
        baseSlug: report.baseSlug,
        itemCategory: report.itemCategory,
        ilvl: report.ilvl,
        maxPrefixes: report.maxPrefixes,
        maxSuffixes: report.maxSuffixes,
        hasMeasuredWeights: report.hasMeasuredWeights,
        staleBaseWarning: report.staleBaseWarning,
        warnings: report.warnings,
        familyCount: report.outcomesReport.familyCount,
        totalPoolWeight: report.outcomesReport.totalPoolWeight,
        topOutcomes: report.outcomesReport.outcomes.slice(0, 20).map((f) => ({
          familyId: f.familyId,
          name: f.name,
          slot: f.slot,
          statPattern: f.statPattern,
          weight: f.weight,
          probability: f.probability,
          tierCount: f.tierCount,
          tierRange: f.tierRange,
        })),
      };
    }

    case "craft_odds": {
      assertNoCookiesOrSecrets(args.base, "base");
      if (args.item_text !== undefined) {
        assertSafeTextInput(args.item_text, "item_text");
      }
      const engine = loadCraftEngineFromDir(dataDir);
      const ilvl = args.ilvl ?? 82;
      const leverName = args.lever ?? "Exalted Orb";
      const omens = args.omens ?? [];
      const state =
        args.item_text !== undefined
          ? inspectItemText(args.item_text, engine, {
              baseOverride: args.base,
              ilvlOverride: ilvl,
            }).state
          : createCraftingState(engine.resolveBase(args.base), ilvl, {
              rarity: defaultRarityForLever(engine.resolveLever(leverName)),
            });
      const targetSpecs = args.want.map((w) =>
        engine.resolveTarget(state.base.poe2dbSlug, w, state.ilvl),
      );
      const targetIds = new Set<string>();
      for (const ts of targetSpecs) {
        for (const id of ts.matchingModIds) {
          targetIds.add(id);
        }
      }
      const ev = engine.evaluateAction(state, targetIds, leverName, omens);
      const matchedTiers = computeMatchedTiersForState(engine, state, targetSpecs, {
        leverName,
        omens,
      });
      const outcomes = computeNextStepOutcomes(engine, state, { leverName, omens });
      return {
        ok: true,
        game: GAME_ID,
        mode: args.mode,
        patch: engine.patch,
        base: state.base.name,
        baseSlug: state.base.poe2dbSlug,
        ilvl: state.ilvl,
        lever: ev.lever.name,
        omens: ev.omens.map((o) => o.name),
        hitProbability: ev.hitProbability,
        targetWeight: ev.targetWeight,
        totalWeight: outcomes.totalPoolWeight,
        matchedTiers,
        familyCount: outcomes.familyCount,
      };
    }

    case "craft_plan_v2": {
      assertNoCookiesOrSecrets(args.base, "base");
      const engine = loadCraftEngineFromDir(dataDir);
      const res = await orchestrateCraftV2({
        engine,
        baseName: args.base,
        ilvl: args.ilvl ?? 82,
        goalSet: { mustHave: args.want },
        realm: args.realm ?? "intl",
        priceBook: PriceBook.build(),
        ...(args.base_cost !== undefined ? { baseCostEx: args.base_cost } : {}),
        ...(args.buy_price !== undefined ? { buyPriceEx: args.buy_price } : {}),
        nSims: args.sims ?? 200,
        seed: args.seed ?? 42,
      });
      return { ...res, mode: args.mode };
    }

    case "craft_next_v2": {
      assertSafeTextInput(args.item_text, "item_text");
      const engine = loadCraftEngineFromDir(dataDir);
      const rep = inspectItemText(args.item_text, engine, {
        ...(args.ilvl !== undefined ? { ilvlOverride: args.ilvl } : {}),
      });
      if (rep.document.mirrored) {
        throw new McpGuardError("POE2-INVALID-ARGS", "Cannot craft on a Mirrored item.");
      }
      if (rep.document.unidentified) {
        throw new McpGuardError("POE2-INVALID-ARGS", "Cannot craft on an Unidentified item.");
      }
      const res = await orchestrateCraftV2({
        engine,
        baseName: rep.state.base.name,
        ilvl: rep.state.ilvl,
        goalSet: { mustHave: args.want },
        startingState: rep.state,
        realm: args.realm ?? "intl",
        priceBook: PriceBook.build(),
        ...(args.buy_price !== undefined ? { buyPriceEx: args.buy_price } : {}),
        nSims: args.sims ?? 200,
        seed: args.seed ?? 42,
      });
      return { ...res, mode: args.mode };
    }

    case "instill_rank":
    case "rune_rank":
      return executeLiveAugmentRank(args, ctx, dataDir);
  }
}

export function registerCraftAndItemTool(server: McpServer, ctx: McpToolContext): void {
  const { config } = ctx.services;

  server.registerTool(
    "poe2_craft_and_item",
    {
      title: "PoE2 Crafting v2 & Augment Optimizer",
      description:
        "Inspect PoE2 items/base pools, compute crafting odds, plan CraftSolver v2 routes (craft_plan_v2 / craft_next_v2), or rank live instillations and runes for a cached build.",
      inputSchema: CRAFT_AND_ITEM_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const payload = await executeCraftAndItem(args, ctx);
        return formatToolSuccess(payload, config.maxResponseBytes);
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}
