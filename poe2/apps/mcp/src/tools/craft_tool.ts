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
import {
  assertAllowedBranchKeys,
  requireNonEmptyParam,
  wrapGeminiCompatibleInputSchema,
} from "./schema_compat.js";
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

const CRAFT_MODES = [
  "item_inspect",
  "craft_inspect",
  "craft_odds",
  "craft_plan_v2",
  "craft_next_v2",
  "instill_rank",
  "rune_rank",
] as const;
type CraftMode = (typeof CRAFT_MODES)[number];

const CRAFT_AND_ITEM_FLAT_SCHEMA = z
  .object({
    mode: z
      .enum(CRAFT_MODES)
      .describe(
        "Operation mode: 'item_inspect', 'craft_inspect', 'craft_odds', 'craft_plan_v2', 'craft_next_v2', 'instill_rank', or 'rune_rank'.",
      ),
    item_text: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Raw PoE2 1.0 item clipboard text (EN, TW, or CN; required for item_inspect / craft_next_v2, optional for craft_odds).",
      ),
    base: z
      .string()
      .min(1)
      .optional()
      .describe(
        "PoE2 base item name (EN or ZH; required for craft_inspect / craft_odds / craft_plan_v2, optional override for item_inspect).",
      ),
    ilvl: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Item level 1..100 (optional override)."),
    lever: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Crafting currency/lever name, e.g. Exalted Orb, Fracturing Orb, Verisium Alloy, or Flux (craft_inspect / craft_odds).",
      ),
    want: z
      .array(z.string().min(1))
      .min(1)
      .optional()
      .describe(
        "Target modifiers to hit (required for craft_odds / craft_plan_v2 / craft_next_v2).",
      ),
    omens: z.array(z.string().min(1)).optional().describe("Optional active omens (craft_odds)."),
    buy_price: z
      .number()
      .min(0)
      .optional()
      .describe("Optional finished item buyout price in Ex (craft_plan_v2 / craft_next_v2)."),
    base_cost: z
      .number()
      .min(0)
      .optional()
      .describe("Optional clean base cost in Ex (craft_plan_v2)."),
    sims: z
      .number()
      .int()
      .min(20)
      .max(MAX_MCP_CRAFT_SIMS)
      .optional()
      .describe("Monte Carlo simulation count 20..1000 (craft_plan_v2 / craft_next_v2)."),
    seed: z
      .number()
      .int()
      .optional()
      .describe("Deterministic PRNG seed (craft_plan_v2 / craft_next_v2)."),
    realm: REALM_ENUM.optional().describe("Trade realm (craft_plan_v2 / craft_next_v2)."),
    build_id: z
      .string()
      .min(1)
      .optional()
      .describe("Cached PoE2 build_id (required for instill_rank / rune_rank)."),
    slot: z
      .string()
      .min(1)
      .optional()
      .describe("Target equipment slot for rune_rank (default Weapon 1)."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(30)
      .optional()
      .describe("Maximum ranked candidates 1..30 (instill_rank / rune_rank)."),
    metric: METRIC_ENUM.optional().describe("Ranking metric (instill_rank / rune_rank)."),
    max_budget_ex: z
      .number()
      .min(0)
      .optional()
      .describe("Optional max budget in Ex (instill_rank / rune_rank)."),
  })
  .strict();

const CRAFT_AND_ITEM_TOOL_SCHEMA = wrapGeminiCompatibleInputSchema(CRAFT_AND_ITEM_FLAT_SCHEMA);

type CraftAndItemRawArgs = z.infer<typeof CRAFT_AND_ITEM_FLAT_SCHEMA>;
type RealmName = z.infer<typeof REALM_ENUM>;
type MetricName = z.infer<typeof METRIC_ENUM>;

type CraftAndItemArgs =
  | {
      readonly mode: "item_inspect";
      readonly item_text: string;
      readonly base?: string | undefined;
      readonly ilvl?: number | undefined;
    }
  | {
      readonly mode: "craft_inspect";
      readonly base: string;
      readonly ilvl?: number | undefined;
      readonly lever?: string | undefined;
    }
  | {
      readonly mode: "craft_odds";
      readonly base: string;
      readonly ilvl?: number | undefined;
      readonly want: readonly string[];
      readonly item_text?: string | undefined;
      readonly lever?: string | undefined;
      readonly omens?: readonly string[] | undefined;
    }
  | {
      readonly mode: "craft_plan_v2";
      readonly base: string;
      readonly ilvl?: number | undefined;
      readonly want: readonly string[];
      readonly buy_price?: number | undefined;
      readonly base_cost?: number | undefined;
      readonly sims?: number | undefined;
      readonly seed?: number | undefined;
      readonly realm?: RealmName | undefined;
    }
  | {
      readonly mode: "craft_next_v2";
      readonly item_text: string;
      readonly want: readonly string[];
      readonly ilvl?: number | undefined;
      readonly buy_price?: number | undefined;
      readonly sims?: number | undefined;
      readonly seed?: number | undefined;
      readonly realm?: RealmName | undefined;
    }
  | {
      readonly mode: "instill_rank";
      readonly build_id: string;
      readonly limit?: number | undefined;
      readonly metric?: MetricName | undefined;
      readonly max_budget_ex?: number | undefined;
    }
  | {
      readonly mode: "rune_rank";
      readonly build_id: string;
      readonly slot?: string | undefined;
      readonly limit?: number | undefined;
      readonly metric?: MetricName | undefined;
      readonly max_budget_ex?: number | undefined;
    };

const ALLOWED_CRAFT_KEYS_BY_MODE: Readonly<Record<CraftMode, ReadonlySet<string>>> = {
  item_inspect: new Set(["mode", "item_text", "base", "ilvl"]),
  craft_inspect: new Set(["mode", "base", "ilvl", "lever"]),
  craft_odds: new Set(["mode", "base", "ilvl", "want", "item_text", "lever", "omens"]),
  craft_plan_v2: new Set([
    "mode",
    "base",
    "ilvl",
    "want",
    "buy_price",
    "base_cost",
    "sims",
    "seed",
    "realm",
  ]),
  craft_next_v2: new Set([
    "mode",
    "item_text",
    "want",
    "ilvl",
    "buy_price",
    "sims",
    "seed",
    "realm",
  ]),
  instill_rank: new Set(["mode", "build_id", "limit", "metric", "max_budget_ex"]),
  rune_rank: new Set(["mode", "build_id", "slot", "limit", "metric", "max_budget_ex"]),
};

function requireWantList(val: readonly string[] | undefined, mode: CraftMode): readonly string[] {
  if (val === undefined || val.length === 0) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      `Parameter 'want' (non-empty array) is required when mode='${mode}'.`,
    );
  }
  return val;
}

function validateCraftAndItemArgs(raw: CraftAndItemRawArgs): CraftAndItemArgs {
  assertAllowedBranchKeys(raw, "mode", raw.mode, ALLOWED_CRAFT_KEYS_BY_MODE, "poe2_craft_and_item");
  const modeLabel = `mode='${raw.mode}'`;
  switch (raw.mode) {
    case "item_inspect":
      return {
        mode: "item_inspect",
        item_text: requireNonEmptyParam(raw.item_text, "item_text", modeLabel),
        base: raw.base,
        ilvl: raw.ilvl,
      };
    case "craft_inspect":
      return {
        mode: "craft_inspect",
        base: requireNonEmptyParam(raw.base, "base", modeLabel),
        ilvl: raw.ilvl,
        lever: raw.lever,
      };
    case "craft_odds":
      return {
        mode: "craft_odds",
        base: requireNonEmptyParam(raw.base, "base", modeLabel),
        want: requireWantList(raw.want, raw.mode),
        ilvl: raw.ilvl,
        item_text: raw.item_text,
        lever: raw.lever,
        omens: raw.omens,
      };
    case "craft_plan_v2":
      return {
        mode: "craft_plan_v2",
        base: requireNonEmptyParam(raw.base, "base", modeLabel),
        want: requireWantList(raw.want, raw.mode),
        ilvl: raw.ilvl,
        buy_price: raw.buy_price,
        base_cost: raw.base_cost,
        sims: raw.sims,
        seed: raw.seed,
        realm: raw.realm,
      };
    case "craft_next_v2":
      return {
        mode: "craft_next_v2",
        item_text: requireNonEmptyParam(raw.item_text, "item_text", modeLabel),
        want: requireWantList(raw.want, raw.mode),
        ilvl: raw.ilvl,
        buy_price: raw.buy_price,
        sims: raw.sims,
        seed: raw.seed,
        realm: raw.realm,
      };
    case "instill_rank":
      return {
        mode: "instill_rank",
        build_id: requireNonEmptyParam(raw.build_id, "build_id", modeLabel),
        limit: raw.limit,
        metric: raw.metric,
        max_budget_ex: raw.max_budget_ex,
      };
    case "rune_rank":
      return {
        mode: "rune_rank",
        build_id: requireNonEmptyParam(raw.build_id, "build_id", modeLabel),
        slot: raw.slot,
        limit: raw.limit,
        metric: raw.metric,
        max_budget_ex: raw.max_budget_ex,
      };
  }
}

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
      title: "PoE2 1.0 Crafting v2 & Augment Optimizer",
      description:
        "Inspect PoE2 1.0 items/base pools (50% item quality cap, >=4 fracturable mods / unfracturable Desecrated, single-mod Fluxes, Alloy/Spell-prefix advisories; 0.5.5 weight snapshots until 1.0 unpack), compute crafting odds, plan CraftSolver v2 routes (craft_plan_v2 / craft_next_v2), or rank live instillations and runes for a cached build.",
      inputSchema: CRAFT_AND_ITEM_TOOL_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (rawArgs) => {
      try {
        const args = validateCraftAndItemArgs(rawArgs);
        const payload = await executeCraftAndItem(args, ctx);
        return formatToolSuccess(payload, config.maxResponseBytes);
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}
