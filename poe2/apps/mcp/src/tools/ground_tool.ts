// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import {
  type GroundBatchLookupResult,
  groundBatchQuery,
  groundQuery,
  MAX_GROUND_BATCH_QUERIES,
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
        "Single PoE2 mechanics topic or keyword (EN or ZH). Mutually exclusive with `queries`.",
      ),
    queries: z
      .array(z.string().min(1))
      .min(1)
      .max(MAX_GROUND_BATCH_QUERIES)
      .optional()
      .describe(
        `Batch of 1..${MAX_GROUND_BATCH_QUERIES} PoE2 mechanics topics/keywords (EN or ZH) queried in one call with per-query hit/miss status and deduplicated merged cards/cookbook entries. Prefer this over multiple single calls; mutually exclusive with \`query\` and incompatible with \`verify: true\`.`,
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
        "Also verify matched fact cards against installed engine data (supported only with single `query`, not batch `queries`).",
      ),
  })
  .strict();

function fitBatchResultToBudget(
  result: GroundBatchLookupResult,
  maxResponseBytes: number,
): GroundBatchLookupResult {
  const budget = normalizeResponseLimit(maxResponseBytes);
  if (Buffer.byteLength(JSON.stringify(result), "utf8") <= budget) {
    return result;
  }
  const cards = [...result.cards];
  const cookbookEntries = [...result.cookbookEntries];
  let candidate: GroundBatchLookupResult = result;
  while (cards.length > 0 || cookbookEntries.length > 0) {
    if (cards.length >= cookbookEntries.length && cards.length > 0) {
      cards.pop();
    } else if (cookbookEntries.length > 0) {
      cookbookEntries.pop();
    }
    candidate = {
      ...result,
      count: cards.length,
      cards,
      cookbookCount: cookbookEntries.length,
      cookbookEntries,
      truncated: true,
    };
    if (Buffer.byteLength(JSON.stringify(candidate), "utf8") <= budget) {
      return candidate;
    }
  }
  return candidate;
}

export function registerGroundTool(server: McpServer, ctx: McpToolContext): void {
  const { config } = ctx.services;

  server.registerTool(
    "poe2_ground",
    {
      title: "Query PoE2 Grounding Facts",
      description:
        "Query verified PoE2 mechanics fact cards and the compiled Mechanics Cookbook from SSOT assets/data (returns `activeEnginePatch` and optional engine verification for single `query`). For multiple topics, prefer batch `queries: [...]` (1..10 terms, deduplicated in one call) instead of repeated single calls. Always check before guessing from PoE1 memory; if `activeEnginePatch` is older than the asked game patch (e.g. 0.5 vs 1.0), stop after 1-2 total misses across new-patch topics, state [PoB2未模拟], and reason from user-supplied notes/screenshots.",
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
          const fitted = fitBatchResultToBudget(batchLookup, config.maxResponseBytes);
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
