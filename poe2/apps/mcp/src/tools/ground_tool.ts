// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import {
  groundBatchQuery,
  groundQuery,
  MAX_GROUND_BATCH_QUERIES,
  verifyGroundFactCards,
} from "@pob4agents/game-store";
import { z } from "zod";
import {
  assertNoCookiesOrSecrets,
  computeDualTrackSingleBudget,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
} from "../security.js";
import { MCP_LANG_DESCRIPTION, MCP_LANG_SCHEMA } from "../term_glossary.js";
import { shrinkBatchResultToBudget, shrinkSingleResultToBudget } from "./ground_budget.js";
import { registerDualTrackTool, wrapGeminiCompatibleInputSchema } from "./schema_compat.js";
import type { McpToolContext } from "./types.js";

const MCP_BATCH_MAX_CARDS = 20 as const;
const MCP_BATCH_MAX_COOKBOOK = 12 as const;
const MCP_BATCH_MAX_REFERENCE = 10 as const;
const MCP_SINGLE_DEFAULT_MAX_REFERENCE = 5 as const;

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
        "Also verify matched fact cards against installed PoB2 engine data (native 1.0 TreeData/1_0 & Data/* probes; supported only with single `query`, not batch `queries`).",
      ),
    lang: MCP_LANG_SCHEMA.optional().describe(MCP_LANG_DESCRIPTION),
  })
  .strict();

export function registerGroundTool(server: McpServer, ctx: McpToolContext): void {
  const { config } = ctx.services;

  registerDualTrackTool(
    server,
    "poe2_ground",
    {
      title: "Query PoE2 1.0 Grounding Facts",
      description:
        "Query verified PoE2 1.0 mechanics fact cards (EN 1.0.0 reconciled) and the compiled Mechanics Cookbook from SSOT assets/data (returns `activeEnginePatch` and optional engine verification against installed PoB2 1.0 engine data for single `query`). For multiple topics, prefer batch `queries: [...]` (1..10 terms, deduplicated in one call) instead of repeated single calls. Always check before guessing from PoE1 memory; if `activeEnginePatch` is older than the asked game patch (e.g. 0.5 vs 1.0), stop after 1-2 total misses across new-patch topics, state [PoB2未模拟], and reason from user-supplied notes/screenshots.",
      inputSchema: wrapGeminiCompatibleInputSchema(GROUND_SCHEMA),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      maxResponseBytes: config.maxResponseBytes,
    },
    async ({ query, queries, category, limit, verify, lang }) => {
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
        const singleBudget = computeDualTrackSingleBudget(config.maxResponseBytes);
        const fmtOpts = { lang, assetsDir: config.assetsDir } as const;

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
            runtimeDir: config.runtimeDir,
            category,
            limit: limit ?? 5,
            maxTotalCards: MCP_BATCH_MAX_CARDS,
            maxTotalCookbookEntries: MCP_BATCH_MAX_COOKBOOK,
            maxTotalReferenceEntries: MCP_BATCH_MAX_REFERENCE,
          });
          const fitted = shrinkBatchResultToBudget(batchLookup, singleBudget);
          return formatToolSuccess(fitted, config.maxResponseBytes, fmtOpts);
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
          runtimeDir: config.runtimeDir,
          category,
          limit: limit ?? 8,
          referenceLimit: Math.min(limit ?? MCP_SINGLE_DEFAULT_MAX_REFERENCE, 20),
        });
        if (verify === true) {
          const slugs = lookup.cards.map((c) => c.slug);
          const verification = await verifyGroundFactCards(undefined, {
            assetsDir: config.assetsDir,
            engineDir: config.engineDir,
            slugs: slugs.length > 0 ? slugs : undefined,
            category,
          });
          const fitted = shrinkSingleResultToBudget({ ...lookup, verification }, singleBudget);
          return formatToolSuccess(fitted, config.maxResponseBytes, fmtOpts);
        }
        return formatToolSuccess(
          shrinkSingleResultToBudget(lookup, singleBudget),
          config.maxResponseBytes,
          fmtOpts,
        );
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}
