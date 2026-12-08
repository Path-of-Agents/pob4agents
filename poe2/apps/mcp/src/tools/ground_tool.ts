// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import { groundQuery, verifyGroundFactCards } from "@pob4agents/importers";
import { z } from "zod";
import { assertNoCookiesOrSecrets, formatToolError, formatToolSuccess } from "../security.js";
import { wrapGeminiCompatibleInputSchema } from "./schema_compat.js";
import type { McpToolContext } from "./types.js";

const GROUND_SCHEMA = z
  .object({
    query: z.string().min(1).describe("PoE2 1.0 mechanics topic or keyword (EN or ZH)."),
    category: z
      .string()
      .min(1)
      .optional()
      .describe("Optional mechanics fact-card category filter."),
    limit: z.number().int().min(1).max(20).optional().describe("Maximum cards to return (1..20)."),
    verify: z
      .boolean()
      .optional()
      .describe(
        "Also verify matched fact cards against installed PoB2 engine data (0.5.5 baseline probes until TreeData/1_0 unpack).",
      ),
  })
  .strict();

export function registerGroundTool(server: McpServer, ctx: McpToolContext): void {
  const { config } = ctx.services;

  server.registerTool(
    "poe2_ground",
    {
      title: "Query PoE2 1.0 Grounding Facts",
      description:
        "Query verified PoE2 1.0 mechanics fact cards from SSOT assets/data (EN 1.0.0 patch notes reconciled, with 0.5.5 engine-constant probe compatibility until TreeData/1_0 unpack). Always call this instead of guessing from PoE1 memory or stale patch assumptions; if still unmodeled after checking, state [PoB2未模拟] and never fabricate.",
      inputSchema: wrapGeminiCompatibleInputSchema(GROUND_SCHEMA),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query, category, limit, verify }) => {
      try {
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
