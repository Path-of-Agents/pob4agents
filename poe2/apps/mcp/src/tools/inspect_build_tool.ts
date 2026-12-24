// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import {
  type AnalyzerWorker,
  ablateItemAffixes,
  buildSummary,
  extractBuildNotes,
  inspectAllocatedTree,
  inspectBuildConfig,
  inspectBuildSets,
  inspectEquippedItems,
  inspectSkillGroups,
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  rankUniquesForBuild,
} from "@pob4agents/analyzer";
import { GAME_ID } from "@pob4agents/core";
import { z } from "zod";
import {
  computeDualTrackSingleBudget,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
} from "../security.js";
import { MCP_LANG_DESCRIPTION, MCP_LANG_SCHEMA, type McpLang } from "../term_glossary.js";
import { projectInspectForMcp } from "./inspect_projection.js";
import { wrapGeminiCompatibleInputSchema } from "./schema_compat.js";
import type { McpToolContext } from "./types.js";

export const INSPECT_VIEW_VALUES = [
  "summary",
  "items",
  "skills",
  "tree",
  "config",
  "notes",
  "sets",
  "uniques",
  "item_ablate",
] as const;

export type InspectViewName = (typeof INSPECT_VIEW_VALUES)[number];

export const MAX_INSPECT_VIEWS = 3 as const;

const DEGRADED_WARNING_PREFIXES = [
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  "[diagnose-degraded]",
  "[summary-degraded]",
] as const;

const INSPECT_BUILD_SCHEMA = z
  .object({
    build_id: z.string().min(1).describe("Build ID returned by poe2_import_build."),
    view: z
      .enum(INSPECT_VIEW_VALUES)
      .optional()
      .describe(
        "Single build view: summary, items, skills, tree, config, notes, sets (4-domain Item/Skill/Tree/Config set lists), uniques (requires slot), or item_ablate (requires slot). Mutually exclusive with `views`.",
      ),
    views: z
      .array(z.enum(INSPECT_VIEW_VALUES))
      .min(1)
      .max(MAX_INSPECT_VIEWS)
      .optional()
      .describe(
        "Optional list of 1..3 build views evaluated together on a single loaded build context under the shared response budget. Mutually exclusive with `view`.",
      ),
    slot: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Equipment slot (required when requesting 'uniques' or 'item_ablate'; optional filter for 'items').",
      ),
    lang: MCP_LANG_SCHEMA.optional().describe(MCP_LANG_DESCRIPTION),
  })
  .strict();

function hasDegradedWarning(warnings: unknown): boolean {
  if (!Array.isArray(warnings)) {
    return false;
  }
  return warnings.some(
    (w) =>
      typeof w === "string" && DEGRADED_WARNING_PREFIXES.some((prefix) => w.startsWith(prefix)),
  );
}

async function runSingleInspectView(
  worker: AnalyzerWorker,
  view: InspectViewName,
  options: {
    readonly normalizedSlot: string | undefined;
    readonly engineDir: string;
    readonly lang: McpLang | undefined;
  },
): Promise<Record<string, unknown>> {
  switch (view) {
    case "summary":
      return { ...(await buildSummary(worker)) };
    case "items":
      return {
        ...(await inspectEquippedItems(
          worker,
          options.normalizedSlot !== undefined && options.normalizedSlot.length > 0
            ? { slot: options.normalizedSlot, includeRaw: true }
            : {},
        )),
      };
    case "skills":
      return {
        ...(await inspectSkillGroups(worker, {
          engineDir: options.engineDir,
          lang: options.lang,
        })),
      };
    case "tree":
      return {
        ...(await inspectAllocatedTree(worker, {
          engineDir: options.engineDir,
          lang: options.lang,
        })),
      };
    case "config":
      return { ...(await inspectBuildConfig(worker)) };
    case "notes":
      return { ...(await extractBuildNotes(worker)) };
    case "sets":
      return { ...(await inspectBuildSets(worker)) };
    case "uniques":
      return { ...(await rankUniquesForBuild(worker, { slot: options.normalizedSlot ?? "" })) };
    case "item_ablate":
      return { ...(await ablateItemAffixes(worker, { slot: options.normalizedSlot ?? "" })) };
  }
}

export function projectMultiViewInspectForMcp(
  buildId: string,
  views: readonly InspectViewName[],
  rawByView: ReadonlyMap<InspectViewName, Readonly<Record<string, unknown>>>,
  singleBudget: number,
): Record<string, unknown> {
  const perViewBudget = Math.max(256, Math.floor((singleBudget - 256) / Math.max(1, views.length)));
  const projectedEntries = new Map<InspectViewName, Record<string, unknown>>();
  for (const v of views) {
    const raw = rawByView.get(v) ?? {};
    projectedEntries.set(v, projectInspectForMcp(v, { ...raw }, perViewBudget));
  }

  const assemble = (): Record<string, unknown> => ({
    ok: true,
    game: GAME_ID,
    build_id: buildId,
    views: [...views],
    results: Object.fromEntries(projectedEntries),
  });

  let combined = assemble();
  const trimmableViews = views.filter((v) => v === "items" || v === "skills" || v === "tree");
  for (
    let pass = 0;
    pass < 3 && Buffer.byteLength(JSON.stringify(combined), "utf8") > singleBudget;
    pass += 1
  ) {
    const excess = Buffer.byteLength(JSON.stringify(combined), "utf8") - singleBudget;
    let largestView: InspectViewName | undefined;
    let largestBytes = 0;
    for (const v of trimmableViews) {
      const entry = projectedEntries.get(v);
      if (entry === undefined) continue;
      const sz = Buffer.byteLength(JSON.stringify(entry), "utf8");
      if (sz > largestBytes) {
        largestBytes = sz;
        largestView = v;
      }
    }
    if (largestView === undefined || largestBytes <= 256) {
      break;
    }
    const nextCap = Math.max(256, largestBytes - excess - 64);
    const raw = rawByView.get(largestView) ?? {};
    projectedEntries.set(largestView, projectInspectForMcp(largestView, { ...raw }, nextCap));
    combined = assemble();
  }
  return combined;
}

export function registerInspectBuildTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache, enginePool, resultCache, cacheVersion } = ctx.services;

  server.registerTool(
    "poe2_inspect_build",
    {
      title: "Inspect PoE2 1.0 Build",
      description:
        "Inspect one view (`view`) or up to 3 combined views (`views`, sharing one loaded build context under the shared response budget) of a cached PoE2 build (PoE2 1.0 rules, native TreeData/1_0): summary, items (with itemSets/activeItemSetId), skills (with activeSkillDetails strictly distinguishing inherentQualityStats, Gemling Advanced Thaumaturgy gemlingAltQualityStats where active=true is required, totalAtGemQuality vs totalAtEffectiveQuality when effectiveQuality differs, and externalQualitySources, plus skillSets), tree (with verbatim ascendancyNotables, keystones, and specs), config, notes, sets (all 4 Item/Skill/Tree/Config set lists), uniques (requires slot), or item_ablate (requires slot). Never fabricate unseen ascendancy, keystone, skill quality, or unique text.",
      inputSchema: wrapGeminiCompatibleInputSchema(INSPECT_BUILD_SCHEMA),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ build_id, view, views, slot, lang }) => {
      try {
        const hasView = view !== undefined;
        const hasViews = views !== undefined;
        if (hasView === hasViews) {
          throw new McpGuardError(
            "POE2-INVALID-ARGS",
            hasView
              ? "Provide either 'view' or 'views', not both."
              : "Either 'view' or 'views' is required for poe2_inspect_build.",
          );
        }
        const normalizedSlot = slot?.trim();
        const requestedViews: readonly InspectViewName[] =
          views !== undefined ? [...new Set(views)] : view !== undefined ? [view] : [];
        if (requestedViews.length === 0 || requestedViews.length > MAX_INSPECT_VIEWS) {
          throw new McpGuardError(
            "POE2-INVALID-ARGS",
            `Parameter 'views' must contain 1..${MAX_INSPECT_VIEWS} unique views.`,
          );
        }
        for (const v of requestedViews) {
          if (
            (v === "uniques" || v === "item_ablate") &&
            (normalizedSlot === undefined || normalizedSlot.length === 0)
          ) {
            throw new McpGuardError(
              "POE2-INVALID-ARGS",
              `Parameter 'slot' is required when requesting view '${v}'.`,
            );
          }
        }

        const singleBudget = computeDualTrackSingleBudget(config.maxResponseBytes);
        const isMultiView = views !== undefined;
        const snapshot = cache.get(ctx.auth.userId, build_id);
        let cacheable = true;
        const payload = await resultCache.getOrCompute(
          {
            userId: snapshot.userId,
            buildId: snapshot.buildId,
            revision: snapshot.revision,
            contentHash: snapshot.contentHash,
            engineVersion: cacheVersion?.engineVersion ?? snapshot.engineVersion,
            treeVersion: cacheVersion?.treeVersion ?? snapshot.treeVersion,
            toolName: "poe2_inspect_build",
            params: {
              ...(isMultiView ? { views: requestedViews } : { view: requestedViews[0] }),
              ...(normalizedSlot !== undefined && normalizedSlot.length > 0
                ? { slot: normalizedSlot }
                : {}),
              ...(lang !== undefined ? { lang } : {}),
              ...(isMultiView ||
              requestedViews[0] === "tree" ||
              requestedViews[0] === "skills" ||
              requestedViews[0] === "items"
                ? { max_bytes: singleBudget }
                : {}),
            },
          },
          () =>
            cache.withBuildLock(ctx.auth.userId, build_id, async () => {
              const cached = cache.get(ctx.auth.userId, build_id);
              if (
                cached.revision !== snapshot.revision ||
                cached.contentHash !== snapshot.contentHash
              ) {
                cacheable = false;
              }
              if (!isMultiView) {
                const singleView = requestedViews[0] ?? "summary";
                const result = await enginePool.withLoadedBuild(cached, (worker) =>
                  runSingleInspectView(worker, singleView, {
                    normalizedSlot,
                    engineDir: config.engineDir,
                    lang,
                  }),
                );
                if ("warnings" in result && hasDegradedWarning(result.warnings)) {
                  cacheable = false;
                }
                return projectInspectForMcp(
                  singleView,
                  { build_id: cached.buildId, view: singleView, ...result },
                  singleBudget,
                );
              }
              const rawByView = await enginePool.withLoadedBuild(cached, async (worker) => {
                const map = new Map<InspectViewName, Readonly<Record<string, unknown>>>();
                for (const v of requestedViews) {
                  const res = await runSingleInspectView(worker, v, {
                    normalizedSlot,
                    engineDir: config.engineDir,
                    lang,
                  });
                  if ("warnings" in res && hasDegradedWarning(res.warnings)) {
                    cacheable = false;
                  }
                  map.set(v, res);
                }
                return map;
              });
              return projectMultiViewInspectForMcp(
                cached.buildId,
                requestedViews,
                rawByView,
                singleBudget,
              );
            }),
          { shouldCache: () => cacheable },
        );
        return formatToolSuccess(payload, config.maxResponseBytes, {
          lang,
          assetsDir: config.assetsDir,
        });
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}
