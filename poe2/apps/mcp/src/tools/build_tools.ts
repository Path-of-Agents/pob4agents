// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import {
  ablateItemAffixes,
  appendRedTextGateWarningIfNeeded,
  buildSummary,
  diagnoseBuild,
  ensureSlotRedTextGate,
  extractBuildNotes,
  inspectAllocatedTree,
  inspectBuildConfig,
  inspectEquippedItems,
  inspectSkillGroups,
  mergeUniqueWarnings,
  parseBuildInfoFromXml,
  rankUniquesForBuild,
  resolveFullPoe2BuildSource,
  runWhatIf,
  updateSlotRedTextGate,
  type WhatIfMutationSpec,
} from "@pob4agents/analyzer";
import {
  GAME_ID,
  readStringOr,
  translatePoe2ClassOrAscendancy,
  validateBuildXml,
} from "@pob4agents/core";
import { classifyImportInput, extractEquippedItemsFromXml } from "@pob4agents/importers";
import { z } from "zod";
import {
  assertNotPoe1Xml,
  assertSafeBuildSource,
  assertSafeTextInput,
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

const WHAT_IF_SCHEMA = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("equip"),
      build_id: z.string().min(1),
      slot: z.string().min(1),
      item_text: z.string().min(1),
    })
    .strict(),
  z
    .object({
      action: z.literal("tree"),
      build_id: z.string().min(1),
      add_nodes: z.array(z.number().int().positive()).optional(),
      remove_nodes: z.array(z.number().int().positive()).optional(),
      alloc_mode: z.number().int().min(0).max(2).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("skill"),
      build_id: z.string().min(1),
      gem_group: z.number().int().positive().optional(),
      gem_index: z.number().int().positive().optional(),
      gem_level: z.number().int().min(1).max(40).optional(),
      gem_quality: z.number().int().min(0).max(30).optional(),
      gem_enabled: z.boolean().optional(),
      set1: z.boolean().optional(),
      set2: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("config"),
      build_id: z.string().min(1),
      config_key: z.string().min(1).optional(),
      config_value: z.union([z.string(), z.number(), z.boolean()]).optional(),
      config_vars: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
      custom_mods: z.string().optional(),
    })
    .strict(),
]);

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
        assertNotPoe1Xml(resolved.xml);
        const xmlBytes = Buffer.byteLength(resolved.xml, "utf8");
        if (xmlBytes > cache.maxBuildXmlBytes) {
          throw new McpGuardError(
            "POE2-INVALID-ARGS",
            `Build XML exceeds the ${cache.maxBuildXmlBytes} byte limit.`,
          );
        }
        validateBuildXml(resolved.xml, { expectedGame: "poe2", sourceHint: "mcp_import" });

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
    },
    async ({ build_id, overcap, chaos_floor, node_power }) => {
      try {
        const cached = cache.get(ctx.auth.userId, build_id);
        const result = await enginePool.withLoadedBuild(cached, async (worker) => {
          const diag = await diagnoseBuild(worker, {
            overcapTarget: overcap,
            chaosFloor: chaos_floor,
            includeNodePower: node_power,
            engineDir: config.engineDir,
          });
          updateSlotRedTextGate(cached.redTextState, diag.redTextGate);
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
    },
    async ({ build_id, view, slot }) => {
      try {
        const cached = cache.get(ctx.auth.userId, build_id);
        if ((view === "uniques" || view === "item_ablate") && (!slot || slot.trim().length === 0)) {
          throw new McpGuardError(
            "POE2-INVALID-ARGS",
            `Parameter 'slot' is required when view='${view}'.`,
          );
        }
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
        return formatToolSuccess(
          { build_id: cached.buildId, view, ...result },
          config.maxResponseBytes,
        );
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}

function registerWhatIfTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache, enginePool } = ctx.services;

  server.registerTool(
    "poe2_what_if",
    {
      title: "PoE2 Non-Destructive What-If",
      description:
        "Run a non-destructive Copy-on-Write what-if simulation (equip, tree, skill, or config) on a cached PoE2 build without mutating the cached baseline.",
      inputSchema: WHAT_IF_SCHEMA,
    },
    async (args) => {
      try {
        const cached = cache.get(ctx.auth.userId, args.build_id);
        let spec: WhatIfMutationSpec;
        switch (args.action) {
          case "equip":
            assertSafeTextInput(args.item_text, "item_text");
            spec = { slot: args.slot, itemText: args.item_text };
            break;
          case "tree":
            if (
              (args.add_nodes === undefined || args.add_nodes.length === 0) &&
              (args.remove_nodes === undefined || args.remove_nodes.length === 0)
            ) {
              throw new McpGuardError(
                "POE2-INVALID-ARGS",
                "what_if action='tree' requires add_nodes or remove_nodes.",
              );
            }
            spec = {
              ...(args.add_nodes !== undefined ? { addNodes: args.add_nodes } : {}),
              ...(args.remove_nodes !== undefined ? { removeNodes: args.remove_nodes } : {}),
              ...(args.alloc_mode !== undefined ? { allocMode: args.alloc_mode } : {}),
            };
            break;
          case "skill":
            spec = {
              ...(args.gem_group !== undefined ? { gemGroup: args.gem_group } : {}),
              ...(args.gem_index !== undefined ? { gemIndex: args.gem_index } : {}),
              ...(args.gem_level !== undefined ? { gemLevel: args.gem_level } : {}),
              ...(args.gem_quality !== undefined ? { gemQuality: args.gem_quality } : {}),
              ...(args.gem_enabled !== undefined ? { gemEnabled: args.gem_enabled } : {}),
              ...(args.set1 !== undefined ? { set1: args.set1 } : {}),
              ...(args.set2 !== undefined ? { set2: args.set2 } : {}),
            };
            break;
          case "config":
            if (args.config_key !== undefined) {
              assertSafeTextInput(args.config_key, "config_key");
            }
            if (typeof args.config_value === "string") {
              assertSafeTextInput(args.config_value, "config_value");
            }
            if (args.config_vars !== undefined) {
              for (const [varKey, varVal] of Object.entries(args.config_vars)) {
                assertSafeTextInput(varKey, "config_vars");
                if (typeof varVal === "string") {
                  assertSafeTextInput(varVal, "config_vars");
                }
              }
            }
            if (args.custom_mods !== undefined) {
              assertSafeTextInput(args.custom_mods, "custom_mods");
            }
            spec = {
              ...(args.config_key !== undefined ? { configKey: args.config_key } : {}),
              ...(args.config_value !== undefined ? { configValue: args.config_value } : {}),
              ...(args.config_vars !== undefined ? { configVars: args.config_vars } : {}),
              ...(args.custom_mods !== undefined ? { customMods: args.custom_mods } : {}),
            };
            break;
        }

        const result = await enginePool.withLoadedBuild(
          cached,
          async (worker) => {
            const gate = await ensureSlotRedTextGate(cached.redTextState, worker);
            const sim = await runWhatIf(worker, spec, { apply: false, verifyRestore: true });
            return {
              verified: sim.verified,
              payload: appendRedTextGateWarningIfNeeded(cached.redTextState, gate, undefined, {
                ...sim,
                build_id: cached.buildId,
                action: args.action,
              }),
            };
          },
          { verifyCleanResult: (res) => res.verified },
        );
        return formatToolSuccess(result.payload, config.maxResponseBytes);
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
  registerWhatIfTool(server, ctx);
}
