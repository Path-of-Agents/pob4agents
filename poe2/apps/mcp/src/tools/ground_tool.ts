// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import {
  type GroundBatchLookupResult,
  groundBatchQuery,
  groundQuery,
  MAX_GROUND_BATCH_QUERIES,
  reconcileBatchQueryStatuses,
  verifyGroundFactCards,
} from "@pob4agents/importers";
import { z } from "zod";
import {
  assertNoCookiesOrSecrets,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
  normalizeResponseLimit,
} from "../security.js";
import { wrapGeminiCompatibleInputSchema } from "./schema_compat.js";
import type { McpToolContext } from "./types.js";

const MCP_BATCH_MAX_CARDS = 20 as const;
const MCP_BATCH_MAX_COOKBOOK = 12 as const;

const GROUND_SCHEMA = z
  .object({
    query: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Single PoE2 1.0 mechanics topic or keyword (EN or ZH). Mutually exclusive with `queries`.",
      ),
    queries: z
      .array(z.string().min(1))
      .min(1)
      .max(MAX_GROUND_BATCH_QUERIES)
      .optional()
      .describe(
        `Batch of 1..${MAX_GROUND_BATCH_QUERIES} PoE2 1.0 mechanics topics/keywords (EN or ZH) queried in one call with per-query hit/miss status and deduplicated merged cards/cookbook entries. Prefer this over multiple single calls; mutually exclusive with \`query\` and incompatible with \`verify: true\`.`,
      ),
    category: z
      .string()
      .min(1)
      .optional()
      .describe("Optional mechanics fact-card category filter."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe("Maximum cards to return per query (1..20)."),
    verify: z
      .boolean()
      .optional()
      .describe(
        "Also verify matched fact cards against installed PoB2 engine data (0.5.5 baseline probes until TreeData/1_0 unpack; supported only with single `query`, not batch `queries`).",
      ),
  })
  .strict();

function fitsUtf8Budget(payload: unknown, budget: number): boolean {
  return Buffer.byteLength(JSON.stringify(payload), "utf8") <= budget;
}

function shrinkBatchResultToBudget(
  result: GroundBatchLookupResult,
  maxResponseBytes: number,
): GroundBatchLookupResult {
  const budget = normalizeResponseLimit(maxResponseBytes);
  if (fitsUtf8Budget(result, budget)) {
    return result;
  }

  // `groundBatchQuery` emits cards/cookbookEntries in round-robin rank order, so each hitting
  // query's rank-0 match is placed at the front. Trim non-rank-0 tail items across both lists
  // before touching any query's primary match.
  const topCardSlugs = new Set<string>();
  const topCookbookSlugs = new Set<string>();
  for (const item of result.results) {
    const firstCard = item.cardSlugs[0];
    if (firstCard !== undefined) {
      topCardSlugs.add(firstCard.toLowerCase());
    }
    const firstCookbook = item.cookbookSlugs[0];
    if (firstCookbook !== undefined) {
      topCookbookSlugs.add(firstCookbook.toLowerCase());
    }
  }

  const cards = [...result.cards];
  const cookbookEntries = [...result.cookbookEntries];
  let candidate: GroundBatchLookupResult = result;

  const rebuild = (
    overrides: Partial<Pick<GroundBatchLookupResult, "results" | "warnings">> = {},
  ): GroundBatchLookupResult => {
    const baseResults = overrides.results ?? result.results;
    const reconciledResults = reconcileBatchQueryStatuses(baseResults, cards, cookbookEntries);
    return {
      ...result,
      count: cards.length,
      cards,
      cookbookCount: cookbookEntries.length,
      cookbookEntries,
      truncated: true,
      ...overrides,
      results: reconciledResults,
    };
  };

  // Phase 1: trim lower-rank (non-primary) cards and cookbook entries first so no later query starves.
  while (cards.length > 0 || cookbookEntries.length > 0) {
    const excessCards = cards.length - topCardSlugs.size;
    const excessCookbook = cookbookEntries.length - topCookbookSlugs.size;
    const lastCard = cards[cards.length - 1];
    const lastCookbook = cookbookEntries[cookbookEntries.length - 1];
    const canDropSecondaryCard =
      lastCard !== undefined && !topCardSlugs.has(lastCard.slug.toLowerCase());
    const canDropSecondaryCookbook =
      lastCookbook !== undefined && !topCookbookSlugs.has(lastCookbook.slug.toLowerCase());
    if (!canDropSecondaryCard && !canDropSecondaryCookbook) {
      break;
    }
    if (canDropSecondaryCard && (!canDropSecondaryCookbook || excessCards >= excessCookbook)) {
      cards.pop();
    } else {
      cookbookEntries.pop();
    }
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return candidate;
    }
  }

  // Phase 2: if primary matches alone still exceed budget, trim remaining items from the tail.
  while (cards.length > 0 || cookbookEntries.length > 0) {
    if (cards.length >= cookbookEntries.length && cards.length > 0) {
      cards.pop();
    } else if (cookbookEntries.length > 0) {
      cookbookEntries.pop();
    }
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return candidate;
    }
  }

  // Phase 3: under extreme tight budgets (e.g. 1024B), strip warnings and secondary result fields
  // while keeping reconciled 0-delivered counts + omitted counts, activeEnginePatch, and missedQueries.
  let warnings = result.warnings;
  if (warnings.length > 0) {
    warnings = [];
    candidate = rebuild({ warnings });
    if (fitsUtf8Budget(candidate, budget)) {
      return candidate;
    }
  }

  const emptyStrings: readonly string[] = [];
  const slimResults = reconcileBatchQueryStatuses(result.results, cards, cookbookEntries).map(
    (item) => ({
      ...item,
      warningRuleIds: emptyStrings,
    }),
  );
  candidate = rebuild({ warnings, results: slimResults });
  if (fitsUtf8Budget(candidate, budget)) {
    return candidate;
  }

  const minimalResults = slimResults.map((item) => ({
    ...item,
    normalizedQuery: "",
  }));
  candidate = rebuild({ warnings, results: minimalResults });
  if (fitsUtf8Budget(candidate, budget)) {
    return candidate;
  }

  return rebuild({ warnings, results: [] });
}

export function registerGroundTool(server: McpServer, ctx: McpToolContext): void {
  const { config } = ctx.services;

  server.registerTool(
    "poe2_ground",
    {
      title: "Query PoE2 1.0 Grounding Facts",
      description:
        "Query verified PoE2 1.0 mechanics fact cards (EN 1.0.0 reconciled) and the compiled Mechanics Cookbook from SSOT assets/data (returns `activeEnginePatch` and optional engine verification for single `query`; 0.5.5 probes until TreeData/1_0 unpack). For multiple topics, prefer batch `queries: [...]` (1..10 terms, deduplicated in one call) instead of repeated single calls. Always check before guessing from PoE1 memory; if `activeEnginePatch` is older than the asked game patch (e.g. 0.5 vs 1.0), stop after 1-2 total misses across new-patch topics, state [PoB2未模拟], and reason from user-supplied notes/screenshots.",
      inputSchema: wrapGeminiCompatibleInputSchema(GROUND_SCHEMA),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query, queries, category, limit, verify }) => {
      try {
        const hasQuery = query !== undefined;
        const hasQueries = queries !== undefined;
        if (hasQuery === hasQueries) {
          throw new McpGuardError(
            "POE2-INVALID-ARGS",
            hasQuery
              ? "Provide either 'query' or 'queries', not both."
              : "Either 'query' or 'queries' is required for poe2_ground.",
          );
        }

        if (queries !== undefined) {
          if (verify === true) {
            throw new McpGuardError(
              "POE2-INVALID-ARGS",
              "Parameter 'verify=true' is only supported with single 'query', not batch 'queries'.",
            );
          }
          for (let i = 0; i < queries.length; i += 1) {
            const q = queries[i];
            if (q !== undefined) {
              assertNoCookiesOrSecrets(q, `queries[${i}]`);
            }
          }
          const batchLookup = groundBatchQuery(queries, {
            assetsDir: config.assetsDir,
            engineDir: config.engineDir,
            category,
            limit: limit ?? 5,
            maxTotalCards: MCP_BATCH_MAX_CARDS,
            maxTotalCookbookEntries: MCP_BATCH_MAX_COOKBOOK,
          });
          const fitted = shrinkBatchResultToBudget(batchLookup, config.maxResponseBytes);
          return formatToolSuccess(fitted, config.maxResponseBytes);
        }

        if (query === undefined || query.trim().length === 0) {
          throw new McpGuardError(
            "POE2-INVALID-ARGS",
            "Parameter 'query' must be a non-empty string.",
          );
        }
        assertNoCookiesOrSecrets(query, "query");
        const lookup = groundQuery(query, {
          assetsDir: config.assetsDir,
          engineDir: config.engineDir,
          category,
          limit: limit ?? 8,
        });
        if (verify === true) {
          const slugs = lookup.cards.map((c) => c.slug);
          const verification = await verifyGroundFactCards(undefined, {
            assetsDir: config.assetsDir,
            engineDir: config.engineDir,
            slugs: slugs.length > 0 ? slugs : undefined,
            category,
          });
          return formatToolSuccess({ ...lookup, verification }, config.maxResponseBytes);
        }
        return formatToolSuccess(lookup, config.maxResponseBytes);
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}
