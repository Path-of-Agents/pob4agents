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
} from "@pob4agents/importers";
import { TabletStrategySchema, TRADE2_LOCKED_STATUS } from "@pob4agents/schema";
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
import {
  type McpToolContext,
  resolveMcpTrade2MetaDir,
  resolveMcpWaystoneBricksPath,
} from "./types.js";

const REALM_ENUM = z.enum(["intl", "tw", "cn"]);
const CURRENCY_ENUM = z.enum(["exalted", "chaos", "divine"]);

const TRADE_AND_REGEX_SCHEMA = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("trade_link"),
      realm: REALM_ENUM.optional(),
      league: z.string().min(1).optional(),
      item_text: z.string().min(1).optional(),
      base: z.string().min(1).optional(),
      name: z.string().min(1).optional(),
      slot: z.string().min(1).optional(),
      budget: z.number().positive().optional(),
      currency: CURRENCY_ENUM.optional(),
      max_level: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal("tablet_plan"),
      strategy: TabletStrategySchema.describe(
        "breach|ritual|abyss|delirium|expedition|boss|temple|xp|safe",
      ),
      realm: REALM_ENUM.optional(),
      budget: z.enum(["starter", "mid", "endgame"]).optional(),
      slots: z.number().int().min(1).max(6).optional(),
      waystone_mods: z.number().int().min(0).max(12).optional(),
      unique_name: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal("tablet_regex"),
      strategy: TabletStrategySchema,
      realm: REALM_ENUM.optional(),
      preset: z.enum(["strategy", "full_charge", "safe_exclude"]).optional(),
      max_chars: z.number().int().min(1).max(50).optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal("waystone_regex"),
      realm: REALM_ENUM.optional(),
      avoid: z.array(z.string().min(1)).optional(),
      build_id: z.string().min(1).optional(),
      min_quant: z.number().int().min(0).optional(),
      min_pack: z.number().int().min(0).optional(),
      max_chars: z.number().int().min(1).max(50).optional(),
      list_bricks: z.boolean().optional(),
    })
    .strict(),
]);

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

export function registerTradeAndRegexTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache, enginePool } = ctx.services;

  server.registerTool(
    "poe2_trade_and_regex",
    {
      title: "PoE2 Trade2 Links & <=50-Rune Regex",
      description:
        "Generate Instant-Buyout (securable) Trade2 links, plan Precursor Tablets, or compile <=50-rune tri-realm Tablet / Waystone regex filters.",
      inputSchema: TRADE_AND_REGEX_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        switch (args.mode) {
          case "trade_link": {
            const realm = args.realm ?? "intl";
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
                budget: args.budget,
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
            );
          }

          case "tablet_plan": {
            const realm = args.realm ?? "intl";
            const stratRes = parseStrategy(args.strategy);
            if (!stratRes.ok) {
              throw stratRes.error;
            }
            const budgetRes = parseBudget(args.budget ?? "mid");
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
            );
          }

          case "tablet_regex": {
            const realm = args.realm ?? "intl";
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
            );
          }

          case "waystone_regex": {
            const realm = args.realm ?? "intl";
            const bricksDoc = loadWaystoneBricksFromFile(resolveMcpWaystoneBricksPath(config));
            if (args.list_bricks === true) {
              return formatToolSuccess(
                { ...listWaystoneBricks(bricksDoc, realm), mode: args.mode },
                config.maxResponseBytes,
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
            if (
              avoidKeys.length === 0 &&
              args.min_quant === undefined &&
              args.min_pack === undefined
            ) {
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
            );
          }
        }
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}
