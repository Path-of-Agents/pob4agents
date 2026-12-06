// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import {
  ablateItemAffixes,
  appendRedTextGateWarningIfNeeded,
  buildSummary,
  clearSlotRedTextGate,
  diagnoseBuild,
  extractBuildNotes,
  inspectAllocatedTree,
  inspectBuildConfig,
  inspectEquippedItems,
  inspectSkillGroups,
  markSlotRedTextProbeDegraded,
  mergeUniqueWarnings,
  parseBuildInfoFromXml,
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  rankUniquesForBuild,
  resolveFullPoe2BuildSource,
  updateSlotRedTextGate,
} from "@pob4agents/analyzer";
import { GAME_ID, readStringOr, translatePoe2ClassOrAscendancy } from "@pob4agents/core";
import { classifyImportInput, extractEquippedItemsFromXml } from "@pob4agents/importers";
import { z } from "zod";
import {
  assertNoCookiesOrSecretsInBuildXml,
  assertSafeBuildSource,
  assertValidatedPoe2BuildXml,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
} from "../security.js";
import type { McpToolContext } from "./types.js";

const CORE_EQUIPMENT_SLOTS = [
  "Weapon 1",
  "Helmet",
  "Body Armour",
  "Gloves",
  "Boots",
  "Amulet",
  "Ring 1",
  "Ring 2",
  "Belt",
] as const;

const IMPORT_BUILD_SCHEMA = z
  .object({
    source: z
      .string()
      .min(1)
      .describe(
        "PoE2 share code, <PathOfBuilding2> XML, or public URL (pobb.in/poe.ninja/WeGame).",
      ),
  })
  .strict();

const DIAGNOSE_BUILD_SCHEMA = z
  .object({
    build_id: z.string().min(1).describe("Build ID returned by poe2_import_build."),
    overcap: z.number().min(0).max(100).optional().describe("Target elemental resistance overcap."),
    chaos_floor: z.number().min(-60).max(90).optional().describe("Minimum Chaos resistance floor."),
    node_power: z.boolean().optional().describe("Include passive node_power ranking (slower)."),
  })
  .strict();

const INSPECT_BUILD_SCHEMA = z
  .object({
    build_id: z.string().min(1).describe("Build ID returned by poe2_import_build."),
    view: z
      .enum(["summary", "items", "skills", "tree", "config", "notes", "uniques", "item_ablate"])
      .describe("Build view to inspect."),
    slot: z
      .string()
      .min(1)
      .optional()
      .describe("Equipment slot (required for view='uniques' or view='item_ablate')."),
  })
  .strict();

function detectMissingCoreSlots(xml: string): string[] {
  const equipped = extractEquippedItemsFromXml(xml);
  const present = new Set(equipped.map((item) => item.slotName.toLowerCase()));
  return CORE_EQUIPMENT_SLOTS.filter((slot) => !present.has(slot.toLowerCase()));
}

function buildChineseSummaryLine(info: Readonly<Record<string, unknown>>): string {
  const level = typeof info.level === "number" ? info.level : 1;
  const className = readStringOr(info, "className") || "Unknown";
  const ascend = readStringOr(info, "ascendClassName");
  const classZh = translatePoe2ClassOrAscendancy(className, "cn") ?? className;
  const ascendZh =
    ascend.length > 0 ? (translatePoe2ClassOrAscendancy(ascend, "cn") ?? ascend) : "";
  const label = ascendZh.length > 0 ? `${ascendZh} (${classZh})` : classZh;
  return `Lv.${level} ${label}`;
}

function registerImportBuildTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache, enginePool } = ctx.services;

  server.registerTool(
    "poe2_import_build",
    {
      title: "Import PoE2 Build",
      description:
        "Import a PoE2 build from a share code, <PathOfBuilding2> XML, or public URL (pobb.in/poe.ninja/WeGame), run post-load calibration, and return a tenant-isolated build_id.",
      inputSchema: IMPORT_BUILD_SCHEMA,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ source }) => {
      try {
        assertSafeBuildSource(source);
        const classified = classifyImportInput(source);
        if (classified.kind === "local_file") {
          throw new McpGuardError(
            "POE2-PATH-REJECTED",
            "Local filesystem paths are rejected in remote MCP parameter 'source'.",
          );
        }
        const resolved = await resolveFullPoe2BuildSource(source, {
          engineDir: config.engineDir,
          buildsDirs: [],
          disableLocalBuilds: true,
          env: {},
          timeoutMs: config.requestTimeoutMs,
        });
        assertNoCookiesOrSecretsInBuildXml(resolved.xml, "source");
        assertValidatedPoe2BuildXml(resolved.xml, cache.maxBuildXmlBytes, "mcp_import");

        const { loadResult, cached } = await enginePool.importBuild(
          resolved.code,
          resolved.xml,
          (res) =>
            cache.put({
              userId: ctx.auth.userId,
              code: res.effectiveCode,
              xml: resolved.xml,
              buildInfo: res.buildInfo,
              sourceKind: resolved.sourceKind,
              sourceLabel: resolved.sourceLabel,
            }),
        );
        if (cached === null) {
          throw new McpGuardError("POE2-INTERNAL-ERROR", "Failed to cache imported build.");
        }

        const parsedInfo = parseBuildInfoFromXml(resolved.xml);
        const mergedInfo: Record<string, unknown> = { ...parsedInfo, ...loadResult.buildInfo };
        const missingCoreSlots = detectMissingCoreSlots(resolved.xml);
        const missingWarnings =
          missingCoreSlots.length > 0
            ? [`[missing-core-slots] 缺少核心装备槽位: ${missingCoreSlots.join(", ")}`]
            : [];
        const allWarnings = mergeUniqueWarnings(
          resolved.warnings,
          loadResult.fixupWarnings,
          missingWarnings,
        );

        const basePayload: Record<string, unknown> = {
          ok: true,
          game: GAME_ID,
          build_id: cached.buildId,
          summary_zh: buildChineseSummaryLine(mergedInfo),
          sourceKind: resolved.sourceKind,
          sourceLabel: resolved.sourceLabel,
          buildInfo: mergedInfo,
          missingCoreSlots,
          notes: loadResult.notes,
          redTextGate: cached.redTextState.redTextGate?.summary ?? null,
          warnings: allWarnings,
          ...loadResult.loadExtras,
        };
        const gateSummary = cached.redTextState.redTextGate?.summary;
        const payload =
          gateSummary !== undefined
            ? appendRedTextGateWarningIfNeeded(
                cached.redTextState,
                gateSummary,
                undefined,
                basePayload,
              )
            : basePayload;
        return formatToolSuccess(payload, config.maxResponseBytes);
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}

function registerDiagnoseBuildTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache, enginePool } = ctx.services;

  server.registerTool(
    "poe2_diagnose_build",
    {
      title: "Diagnose PoE2 Build",
      description:
        "Run full PoE2 build diagnostics (summary, resistances, dehydration, red-text gate, findings, optional node_power) for a previously imported build_id.",
      inputSchema: DIAGNOSE_BUILD_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ build_id, overcap, chaos_floor, node_power }) => {
      try {
        const result = await cache.withBuildLock(ctx.auth.userId, build_id, async () => {
          const cached = cache.get(ctx.auth.userId, build_id);
          return enginePool.withLoadedBuild(cached, async (worker) => {
            const diag = await diagnoseBuild(worker, {
              overcapTarget: overcap,
              chaosFloor: chaos_floor,
              includeNodePower: node_power,
              engineDir: config.engineDir,
            });
            const probeDegraded = diag.audit.warnings.some((w) =>
              w.startsWith(RED_TEXT_PROBE_DEGRADED_PREFIX),
            );
            if (probeDegraded) {
              clearSlotRedTextGate(cached.redTextState);
              markSlotRedTextProbeDegraded(cached.redTextState);
            } else {
              updateSlotRedTextGate(cached.redTextState, diag.redTextGate);
            }
            return appendRedTextGateWarningIfNeeded(
              cached.redTextState,
              diag.redTextGate,
              undefined,
              {
                ...diag,
                build_id: cached.buildId,
              },
            );
          });
        });
        return formatToolSuccess(result, config.maxResponseBytes);
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}

function registerInspectBuildTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache, enginePool } = ctx.services;

  server.registerTool(
    "poe2_inspect_build",
    {
      title: "Inspect PoE2 Build",
      description:
        "Inspect a specific view of a cached PoE2 build: summary, items, skills, tree, config, notes, uniques (requires slot), or item_ablate (requires slot).",
      inputSchema: INSPECT_BUILD_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ build_id, view, slot }) => {
      try {
        if ((view === "uniques" || view === "item_ablate") && (!slot || slot.trim().length === 0)) {
          throw new McpGuardError(
            "POE2-INVALID-ARGS",
            `Parameter 'slot' is required when view='${view}'.`,
          );
        }
        const payload = await cache.withBuildLock(ctx.auth.userId, build_id, async () => {
          const cached = cache.get(ctx.auth.userId, build_id);
          const result = await enginePool.withLoadedBuild(cached, async (worker) => {
            switch (view) {
              case "summary":
                return buildSummary(worker);
              case "items":
                return inspectEquippedItems(worker);
              case "skills":
                return inspectSkillGroups(worker);
              case "tree":
                return inspectAllocatedTree(worker);
              case "config":
                return inspectBuildConfig(worker);
              case "notes":
                return extractBuildNotes(worker);
              case "uniques":
                return rankUniquesForBuild(worker, { slot: slot ?? "" });
              case "item_ablate":
                return ablateItemAffixes(worker, { slot: slot ?? "" });
            }
          });
          return { build_id: cached.buildId, view, ...result };
        });
        return formatToolSuccess(payload, config.maxResponseBytes);
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}

export function registerBuildTools(server: McpServer, ctx: McpToolContext): void {
  registerImportBuildTool(server, ctx);
  registerDiagnoseBuildTool(server, ctx);
  registerInspectBuildTool(server, ctx);
}
