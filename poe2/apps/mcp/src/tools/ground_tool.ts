// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import {
  type GroundBatchLookupResult,
  type GroundLookupResult,
  groundBatchQuery,
  groundQuery,
  MAX_GROUND_BATCH_QUERIES,
  reconcileBatchQueryStatuses,
  verifyGroundFactCards,
} from "@pob4agents/game-store";
import { z } from "zod";
import {
  assertNoCookiesOrSecrets,
  computeDualTrackSingleBudget,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
  normalizeResponseLimit,
} from "../security.js";
import { MCP_LANG_DESCRIPTION, MCP_LANG_SCHEMA } from "../term_glossary.js";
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

function fitsUtf8Budget(payload: unknown, budget: number): boolean {
  return Buffer.byteLength(JSON.stringify(payload), "utf8") <= budget;
}

function truncateUtf8Plain(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const suffix = "...";
  const budget = Math.max(0, maxBytes - suffix.length);
  let bytes = 0;
  let cut = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > budget) {
      break;
    }
    bytes += chBytes;
    cut += ch.length;
  }
  return `${text.slice(0, cut)}${suffix}`;
}

function compactSingleCardForTightBudget<TCard extends GroundLookupResult["cards"][number]>(
  card: TCard,
  maxFieldBytes: number,
): TCard {
  const compactEntries: Array<[string, unknown]> = [];
  for (const [k, v] of Object.entries(card)) {
    if (typeof v === "string" && Buffer.byteLength(v, "utf8") > maxFieldBytes) {
      compactEntries.push([k, truncateUtf8Plain(v, maxFieldBytes)]);
    } else if (Array.isArray(v) && v.length > 3 && v.every((x) => typeof x === "string")) {
      compactEntries.push([
        k,
        v.slice(0, 3).map((line) => truncateUtf8Plain(String(line), maxFieldBytes)),
      ]);
    } else {
      compactEntries.push([k, v]);
    }
  }
  return Object.assign({}, card, Object.fromEntries(compactEntries));
}

function shrinkSingleResultToBudget<T extends GroundLookupResult>(
  result: T,
  maxResponseBytes: number,
): T & {
  readonly truncated?: true | undefined;
  readonly referenceEntriesOmitted?: number | undefined;
  readonly cookbookEntriesOmitted?: number | undefined;
  readonly cardsOmitted?: number | undefined;
} {
  const budget = normalizeResponseLimit(maxResponseBytes);
  if (fitsUtf8Budget(result, budget)) {
    return result;
  }

  const origRefCount = result.referenceEntries.length;
  const origCookbookCount = result.cookbookEntries.length;
  const origCardCount = result.cards.length;
  const referenceEntries = [...result.referenceEntries];
  const cookbookEntries = [...result.cookbookEntries];
  const cards = [...result.cards];
  let warnings = result.warnings;

  const assemble = (): T & {
    readonly truncated: true;
    readonly referenceEntriesOmitted?: number | undefined;
    readonly cookbookEntriesOmitted?: number | undefined;
    readonly cardsOmitted?: number | undefined;
  } => {
    const refOmitted = origRefCount - referenceEntries.length;
    const cbOmitted = origCookbookCount - cookbookEntries.length;
    const cardOmitted = origCardCount - cards.length;
    return {
      ...result,
      count: cards.length,
      cards,
      cookbookCount: cookbookEntries.length,
      cookbookEntries,
      referenceCount: referenceEntries.length,
      referenceEntries,
      warnings,
      truncated: true,
      ...(refOmitted > 0 ? { referenceEntriesOmitted: refOmitted } : {}),
      ...(cbOmitted > 0 ? { cookbookEntriesOmitted: cbOmitted } : {}),
      ...(cardOmitted > 0 ? { cardsOmitted: cardOmitted } : {}),
    };
  };

  // Phase 0: shed lower-priority offline reference entries first.
  while (referenceEntries.length > 0) {
    referenceEntries.pop();
    const cand = assemble();
    if (fitsUtf8Budget(cand, budget)) {
      return cand;
    }
  }

  // Phase 1: shed cookbook entries from the tail while preserving top fact cards.
  while (cookbookEntries.length > 0) {
    cookbookEntries.pop();
    const cand = assemble();
    if (fitsUtf8Budget(cand, budget)) {
      return cand;
    }
  }

  // Phase 2: shed lower-rank fact cards from the tail, keeping at least the top card when possible.
  while (cards.length > 1) {
    cards.pop();
    const cand = assemble();
    if (fitsUtf8Budget(cand, budget)) {
      return cand;
    }
  }

  // Phase 3: shed auxiliary warnings, then compact the sole surviving top card if tight.
  if (warnings.length > 0) {
    warnings = [];
    const cand = assemble();
    if (fitsUtf8Budget(cand, budget)) {
      return cand;
    }
  }

  const headCard = cards[0];
  if (headCard !== undefined) {
    for (const fieldCap of [320, 160, 80] as const) {
      cards[0] = compactSingleCardForTightBudget(headCard, fieldCap);
      const cand = assemble();
      if (fitsUtf8Budget(cand, budget)) {
        return cand;
      }
    }
    cards.pop();
  }

  return assemble();
}

function findLastIndexMatching<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item !== undefined && predicate(item)) {
      return i;
    }
  }
  return -1;
}

function shrinkBatchResultToBudget(
  result: GroundBatchLookupResult,
  maxResponseBytes: number,
): GroundBatchLookupResult {
  const budget = normalizeResponseLimit(maxResponseBytes);
  if (fitsUtf8Budget(result, budget)) {
    return result;
  }

  // `groundBatchQuery` emits items in round-robin rank order, so each hitting query's rank-0 match
  // sits at the front. Shed lower-priority `referenceEntries` first so verified `cards` and
  // `cookbookEntries` always retain budget priority, then trim non-rank-0 cards/cookbook entries.
  const topCardSlugs = new Set<string>();
  const topCookbookSlugs = new Set<string>();
  const topReferenceSlugs = new Set<string>();
  const refOnlyPrimarySlugs = new Set<string>();
  for (const item of result.results) {
    const firstCard = item.cardSlugs[0];
    if (firstCard !== undefined) {
      topCardSlugs.add(firstCard.toLowerCase());
    }
    const firstCookbook = item.cookbookSlugs[0];
    if (firstCookbook !== undefined) {
      topCookbookSlugs.add(firstCookbook.toLowerCase());
    }
    const firstRef = item.referenceSlugs[0];
    if (firstRef !== undefined) {
      topReferenceSlugs.add(firstRef.toLowerCase());
      if (item.cardSlugs.length === 0 && item.cookbookSlugs.length === 0) {
        refOnlyPrimarySlugs.add(firstRef.toLowerCase());
      }
    }
  }

  const cards = [...result.cards];
  const cookbookEntries = [...result.cookbookEntries];
  const referenceEntries = [...result.referenceEntries];
  let warnings = result.warnings;
  let candidate: GroundBatchLookupResult = result;

  const rebuild = (
    overrides: Partial<Pick<GroundBatchLookupResult, "results" | "warnings">> = {},
  ): GroundBatchLookupResult => {
    const baseResults = overrides.results ?? result.results;
    const reconciledResults = reconcileBatchQueryStatuses(
      baseResults,
      cards,
      cookbookEntries,
      referenceEntries,
    );
    return {
      ...result,
      count: cards.length,
      cards,
      cookbookCount: cookbookEntries.length,
      cookbookEntries,
      referenceCount: referenceEntries.length,
      referenceEntries,
      warnings,
      truncated: true,
      ...overrides,
      results: reconciledResults,
    };
  };

  // Phase 0: shed offline reference entries before touching verified fact cards or cookbook entries
  // (drop secondary references first, then redundant references for queries that already have a
  // card/cookbook match, and finally remaining reference entries from the tail).
  while (referenceEntries.length > 0) {
    let dropIdx = findLastIndexMatching(
      referenceEntries,
      (entry) => !topReferenceSlugs.has(entry.slug.toLowerCase()),
    );
    if (dropIdx === -1) {
      dropIdx = findLastIndexMatching(
        referenceEntries,
        (entry) => !refOnlyPrimarySlugs.has(entry.slug.toLowerCase()),
      );
    }
    if (dropIdx === -1) {
      dropIdx = referenceEntries.length - 1;
    }
    referenceEntries.splice(dropIdx, 1);
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return candidate;
    }
  }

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

  // Phase 1b: before starving any query's sole primary match, drop primary cards whose query
  // already retains a primary cookbook entry, then shed auxiliary warnings if still over budget.
  const solePrimaryCardSlugs = new Set<string>();
  for (const item of result.results) {
    const firstCard = item.cardSlugs[0];
    if (firstCard !== undefined && item.cookbookSlugs.length === 0) {
      solePrimaryCardSlugs.add(firstCard.toLowerCase());
    }
  }
  while (cards.length > 0) {
    const redundantIdx = findLastIndexMatching(
      cards,
      (card) => !solePrimaryCardSlugs.has(card.slug.toLowerCase()),
    );
    if (redundantIdx === -1) {
      break;
    }
    cards.splice(redundantIdx, 1);
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return candidate;
    }
  }
  if (warnings.length > 0) {
    warnings = [];
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return candidate;
    }
  }

  // Phase 2: if sole primary matches alone still exceed budget, trim remaining items from the tail.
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

  // Phase 3: under extreme tight budgets (e.g. 1024B), strip secondary result fields
  // while keeping reconciled 0-delivered counts + omitted counts, activeEnginePatch, and missedQueries.

  const emptyStrings: readonly string[] = [];
  const slimResults = reconcileBatchQueryStatuses(
    result.results,
    cards,
    cookbookEntries,
    referenceEntries,
  ).map((item) => ({
    ...item,
    warningRuleIds: emptyStrings,
  }));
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
