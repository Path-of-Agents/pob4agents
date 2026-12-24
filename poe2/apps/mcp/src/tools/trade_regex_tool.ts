// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import {
  buildSummary,
  loadTrade2MetaBundleFromDir,
  loadWaystoneBricksFromFile,
  resolveDefaultLeagueFromMetaDir,
} from "@pob4agents/analyzer";
import { GAME_ID } from "@pob4agents/core";
import {
  applyTradeFilters,
  buildBasicSecurableQuery,
  buildTrade2Shortlink,
  lockSecurableQuery,
  parseItemTextToSecurableQuery,
} from "@pob4agents/market/pure";
import { TabletStrategySchema, TRADE2_LOCKED_STATUS, Trade2RealmSchema } from "@pob4agents/schema";
import {
  compileTabletRegex,
  compileWaystoneRegex,
  deriveWaystoneBricksForBuild,
  listWaystoneBricks,
  parseBudget,
  parseStrategy,
  planTablet,
} from "@pob4agents/solvers";
import { z } from "zod";
import {
  assertNoCookiesOrSecrets,
  assertSafeTextInput,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
} from "../security.js";
import { MCP_LANG_DESCRIPTION, MCP_LANG_SCHEMA } from "../term_glossary.js";
import {
  assertAllowedBranchKeys,
  registerDualTrackTool,
  wrapDualGeminiInputSchema,
} from "./schema_compat.js";
import {
  type McpToolContext,
  resolveMcpTrade2MetaDir,
  resolveMcpWaystoneBricksPath,
} from "./types.js";

const REALM_ENUM = Trade2RealmSchema;
const CURRENCY_ENUM = z.enum(["exalted", "chaos", "divine"]);

const TRADE_REGEX_MODES = ["trade_link", "tablet_plan", "tablet_regex", "waystone_regex"] as const;
type TradeRegexMode = (typeof TRADE_REGEX_MODES)[number];
const TABLET_BUDGET_TIERS: ReadonlySet<string> = new Set(["starter", "mid", "endgame"]);

const TRADE_AND_REGEX_JSON_FIELDS = {
  mode: z
    .enum(TRADE_REGEX_MODES)
    .describe("Operation mode: 'trade_link', 'tablet_plan', 'tablet_regex', or 'waystone_regex'."),
  realm: REALM_ENUM.optional().describe("Trade realm: 'intl', 'tw', or 'cn' (default 'intl')."),
  league: z
    .string()
    .min(1)
    .optional()
    .describe("League name override (e.g. 'Conquerors of Wraeclast'; mode='trade_link')."),
  item_text: z
    .string()
    .min(1)
    .optional()
    .describe("Raw PoE2 item text to convert into a securable query (mode='trade_link')."),
  base: z.string().min(1).optional().describe("Base item type (mode='trade_link')."),
  name: z.string().min(1).optional().describe("Unique item name (mode='trade_link')."),
  slot: z.string().min(1).optional().describe("Equipment slot filter (mode='trade_link')."),
  budget: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Budget cap: positive numeric string for mode='trade_link' (e.g. '50'), or 'starter'|'mid'|'endgame' for mode='tablet_plan'.",
    ),
  currency: CURRENCY_ENUM.optional().describe("Price currency for trade_link budget."),
  max_level: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum required level 1..100 (mode='trade_link')."),
  strategy: TabletStrategySchema.optional().describe(
    "Farming strategy: breach|ritual|abyss|delirium|expedition|boss|temple|xp|safe (required for tablet_plan / tablet_regex).",
  ),
  slots: z
    .number()
    .int()
    .min(1)
    .max(6)
    .optional()
    .describe(
      "Number of Map Device Precursor Tablet slots 1..6 (elastic for PoE2 1.0; mode='tablet_plan').",
    ),
  waystone_mods: z
    .number()
    .int()
    .min(0)
    .max(12)
    .optional()
    .describe("Waystone modifier count 0..12 (mode='tablet_plan')."),
  unique_name: z
    .string()
    .min(1)
    .optional()
    .describe("Optional unique Precursor Tablet name (mode='tablet_plan')."),
  preset: z
    .enum(["strategy", "full_charge", "safe_exclude"])
    .optional()
    .describe("Regex preset (mode='tablet_regex')."),
  max_chars: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Maximum regex character length 1..50 (tablet_regex / waystone_regex)."),
  avoid: z
    .array(z.string().min(1))
    .optional()
    .describe("Waystone brick keys/phrases to exclude (mode='waystone_regex')."),
  build_id: z
    .string()
    .min(1)
    .optional()
    .describe("Cached build_id for auto-derived brick exclusions (mode='waystone_regex')."),
  min_quant: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Minimum item quantity % (mode='waystone_regex')."),
  min_pack: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Minimum monster pack size % (mode='waystone_regex')."),
  list_bricks: z
    .boolean()
    .optional()
    .describe("Return the full list of supported waystone brick keys (mode='waystone_regex')."),
  lang: MCP_LANG_SCHEMA.optional().describe(MCP_LANG_DESCRIPTION),
} as const;

const TRADE_AND_REGEX_JSON_SCHEMA = z.object(TRADE_AND_REGEX_JSON_FIELDS).strict();
const TRADE_AND_REGEX_RUNTIME_SCHEMA = z
  .object({
    ...TRADE_AND_REGEX_JSON_FIELDS,
    budget: z.union([z.string().min(1), z.number().finite()]).optional(),
  })
  .strict();

const TRADE_AND_REGEX_TOOL_SCHEMA = wrapDualGeminiInputSchema(
  TRADE_AND_REGEX_JSON_SCHEMA,
  TRADE_AND_REGEX_RUNTIME_SCHEMA,
);

type TradeRegexRawArgs = z.infer<typeof TRADE_AND_REGEX_RUNTIME_SCHEMA>;

const ALLOWED_TRADE_KEYS_BY_MODE: Readonly<Record<TradeRegexMode, ReadonlySet<string>>> = {
  trade_link: new Set([
    "mode",
    "realm",
    "league",
    "item_text",
    "base",
    "name",
    "slot",
    "budget",
    "currency",
    "max_level",
    "lang",
  ]),
  tablet_plan: new Set([
    "mode",
    "strategy",
    "realm",
    "budget",
    "slots",
    "waystone_mods",
    "unique_name",
    "lang",
  ]),
  tablet_regex: new Set(["mode", "strategy", "realm", "preset", "max_chars", "lang"]),
  waystone_regex: new Set([
    "mode",
    "realm",
    "avoid",
    "build_id",
    "min_quant",
    "min_pack",
    "max_chars",
    "list_bricks",
    "lang",
  ]),
};

function parseTradeLinkBudget(raw: string | number | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const num = typeof raw === "number" ? raw : Number(raw.trim());
  if (!Number.isFinite(num) || num <= 0) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      "Parameter 'budget' for mode='trade_link' must be a positive number.",
    );
  }
  return num;
}

function parseTabletPlanBudget(raw: string | number | undefined): string {
  if (raw === undefined) {
    return "mid";
  }
  if (typeof raw !== "string") {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      "Parameter 'budget' for mode='tablet_plan' must be 'starter', 'mid', or 'endgame'.",
    );
  }
  const normalized = raw.trim().toLowerCase();
  if (!TABLET_BUDGET_TIERS.has(normalized)) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      "Parameter 'budget' for mode='tablet_plan' must be 'starter', 'mid', or 'endgame'.",
    );
  }
  return normalized;
}

function deriveProfileFromSummary(summary: {
  readonly defence: Readonly<Record<string, number | null>>;
}): {
  readonly overcapPct?: number | undefined;
  readonly chaosResist?: number | undefined;
  readonly reliesOnArmour?: boolean | undefined;
  readonly reliesOnEvasion?: boolean | undefined;
} {
  const def = summary.defence;
  const fire = def.fireRes ?? 75;
  const cold = def.coldRes ?? 75;
  const light = def.lightningRes ?? 75;
  const chaos = def.chaosRes;
  const armour = def.armour ?? 0;
  const evasion = def.evasion ?? 0;
  const minEle = Math.min(fire, cold, light);
  return {
    overcapPct: Math.max(0, minEle - 75),
    ...(chaos !== null && chaos !== undefined ? { chaosResist: chaos } : {}),
    reliesOnArmour: armour >= 5_000,
    reliesOnEvasion: evasion >= 5_000,
  };
}

async function executeTradeAndRegex(
  args: TradeRegexRawArgs,
  ctx: McpToolContext,
): Promise<ReturnType<typeof formatToolSuccess>> {
  const { config, cache, enginePool } = ctx.services;
  const fmtOpts = { lang: args.lang, assetsDir: config.assetsDir } as const;
  assertAllowedBranchKeys(
    args,
    "mode",
    args.mode,
    ALLOWED_TRADE_KEYS_BY_MODE,
    "poe2_trade_and_regex",
  );
  switch (args.mode) {
    case "trade_link": {
      const realm = args.realm ?? "intl";
      const parsedBudget = parseTradeLinkBudget(args.budget);
      if (args.item_text !== undefined) {
        assertSafeTextInput(args.item_text, "item_text");
      }
      if (args.league !== undefined) {
        assertNoCookiesOrSecrets(args.league, "league");
      }
      if (args.base !== undefined) {
        assertNoCookiesOrSecrets(args.base, "base");
      }
      if (args.name !== undefined) {
        assertNoCookiesOrSecrets(args.name, "name");
      }
      if (
        args.item_text === undefined &&
        args.base === undefined &&
        args.name === undefined &&
        args.slot === undefined
      ) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "trade_link requires item_text, base, name, or slot.",
        );
      }
      let metaDir: string | undefined;
      try {
        metaDir = resolveMcpTrade2MetaDir(config);
      } catch {
        metaDir = undefined;
      }
      const league = resolveDefaultLeagueFromMetaDir(metaDir, realm, args.league);
      const rawQuery =
        args.item_text !== undefined
          ? parseItemTextToSecurableQuery(args.item_text)
          : buildBasicSecurableQuery({
              slot: args.slot,
              type: args.base,
              name: args.name,
            });
      const filtered = lockSecurableQuery(
        applyTradeFilters(rawQuery, {
          budget: parsedBudget,
          currency: args.currency,
          maxLevel: args.max_level,
        }),
      );
      const link = buildTrade2Shortlink(realm, league, filtered);
      return formatToolSuccess(
        {
          ok: true,
          game: GAME_ID,
          mode: args.mode,
          realm,
          league,
          statusOption: TRADE2_LOCKED_STATUS,
          securableLocked: true,
          format: link.format,
          tradeUrl: link.url,
          queryPayload: link.queryPayload,
        },
        config.maxResponseBytes,
        fmtOpts,
      );
    }

    case "tablet_plan": {
      const realm = args.realm ?? "intl";
      if (args.strategy === undefined) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "Parameter 'strategy' is required when mode='tablet_plan'.",
        );
      }
      const stratRes = parseStrategy(args.strategy);
      if (!stratRes.ok) {
        throw stratRes.error;
      }
      const budgetRes = parseBudget(parseTabletPlanBudget(args.budget));
      if (!budgetRes.ok) {
        throw budgetRes.error;
      }
      const metaDir = resolveMcpTrade2MetaDir(config);
      const metaPair = loadTrade2MetaBundleFromDir(metaDir, realm);
      const plan = planTablet({
        strategy: stratRes.value,
        realm,
        targetMeta: metaPair.targetMeta,
        intlMeta: metaPair.intlMeta,
        budget: budgetRes.value,
        slots: args.slots,
        waystoneMods: args.waystone_mods,
        uniqueName: args.unique_name,
      });
      return formatToolSuccess(
        { ...plan, ok: true, mode: args.mode },
        config.maxResponseBytes,
        fmtOpts,
      );
    }

    case "tablet_regex": {
      const realm = args.realm ?? "intl";
      if (args.strategy === undefined) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "Parameter 'strategy' is required when mode='tablet_regex'.",
        );
      }
      const metaDir = resolveMcpTrade2MetaDir(config);
      const metaPair = loadTrade2MetaBundleFromDir(metaDir, realm);
      const compiled = compileTabletRegex({
        strategyRaw: args.strategy,
        realm,
        targetMeta: metaPair.targetMeta,
        intlMeta: metaPair.intlMeta,
        preset: args.preset ?? "strategy",
        maxChars: args.max_chars ?? 50,
      });
      if (!compiled.ok) {
        throw compiled.error;
      }
      return formatToolSuccess(
        { ...compiled.value, mode: args.mode },
        config.maxResponseBytes,
        fmtOpts,
      );
    }

    case "waystone_regex": {
      const realm = args.realm ?? "intl";
      const bricksDoc = loadWaystoneBricksFromFile(resolveMcpWaystoneBricksPath(config));
      if (args.list_bricks === true) {
        return formatToolSuccess(
          { ...listWaystoneBricks(bricksDoc, realm), mode: args.mode },
          config.maxResponseBytes,
          fmtOpts,
        );
      }
      let derivedKeys: readonly string[] = [];
      if (args.build_id !== undefined) {
        const buildId = args.build_id;
        const summary = await cache.withBuildLock(ctx.auth.userId, buildId, async () => {
          const cached = cache.get(ctx.auth.userId, buildId);
          return enginePool.withLoadedBuild(cached, (worker) => buildSummary(worker));
        });
        derivedKeys = deriveWaystoneBricksForBuild(deriveProfileFromSummary(summary));
      }
      const avoidKeys = [...(args.avoid ?? []), ...derivedKeys];
      if (avoidKeys.length === 0 && args.min_quant === undefined && args.min_pack === undefined) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "waystone_regex requires avoid, build_id, min_quant, min_pack, or list_bricks=true.",
        );
      }
      const compiled = compileWaystoneRegex({
        bricksDoc,
        realm,
        avoidKeys,
        minQuant: args.min_quant,
        minPack: args.min_pack,
        maxChars: args.max_chars ?? 50,
      });
      if (!compiled.ok) {
        throw compiled.error;
      }
      return formatToolSuccess(
        { ...compiled.value, mode: args.mode },
        config.maxResponseBytes,
        fmtOpts,
      );
    }
  }
}

export function registerTradeAndRegexTool(server: McpServer, ctx: McpToolContext): void {
  const { config } = ctx.services;

  registerDualTrackTool(
    server,
    "poe2_trade_and_regex",
    {
      title: "PoE2 1.0 Trade2 Links & <=50-Rune Regex",
      description:
        "Generate Instant-Buyout (securable) PoE2 1.0 Trade2 links (Conquerors of Wraeclast / Standard), plan elastic 1..6-slot Precursor Tablets, or compile <=50-rune tri-realm Tablet / Waystone regex filters.",
      inputSchema: TRADE_AND_REGEX_TOOL_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      maxResponseBytes: config.maxResponseBytes,
    },
    async (args) => {
      try {
        return await executeTradeAndRegex(args, ctx);
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}
