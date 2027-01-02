// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import {
  appendRedTextGateWarningIfNeeded,
  clearSlotRedTextGate,
  diagnoseBuild,
  markSlotRedTextProbeDegraded,
  mergeUniqueWarnings,
  parseBuildInfoFromXml,
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  resolveFullPoe2BuildSource,
  updateSlotRedTextGate,
} from "@pob4agents/analyzer";
import { extractVetFactsSync, renderVetShortCard } from "@pob4agents/analyzer/vet";
import { classifyImportInput, extractEquippedItemsFromXml } from "@pob4agents/build-import";
import { GAME_ID, readStringOr } from "@pob4agents/core";
import { translatePoe2ClassOrAscendancy } from "@pob4agents/game-data";
import { z } from "zod";
import {
  assertNoCookiesOrSecretsInBuildXml,
  assertSafeBuildSource,
  assertValidatedPoe2BuildXml,
  computeDualTrackSingleBudget,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
} from "../security.js";
import { MCP_LANG_DESCRIPTION, MCP_LANG_SCHEMA, type McpLang } from "../term_glossary.js";
import { projectDiagnoseForMcp } from "./diagnose_projection.js";
import { MCP_COMPACT_AGENT_RULES } from "./guide_tool.js";
import { registerInspectBuildTool } from "./inspect_build_tool.js";
import { registerDualTrackTool, wrapGeminiCompatibleInputSchema } from "./schema_compat.js";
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
        "PoE2 share code, <PathOfBuilding2> XML, or public URL (pobb.in/poe2db.tw/poe.ninja/Solved Exile/WeGame, including language-prefixed poe2db.tw/<lang>/pob/<id> links).",
      ),
    lang: MCP_LANG_SCHEMA.optional().describe(MCP_LANG_DESCRIPTION),
  })
  .strict();

const DIAGNOSE_BUILD_SCHEMA = z
  .object({
    build_id: z.string().min(1).describe("Build ID returned by poe2_import_build."),
    overcap: z.number().min(0).max(100).optional().describe("Target elemental resistance overcap."),
    chaos_floor: z.number().min(-60).max(90).optional().describe("Minimum Chaos resistance floor."),
    node_power: z.boolean().optional().describe("Include passive node_power ranking (slower)."),
    lang: MCP_LANG_SCHEMA.optional().describe(MCP_LANG_DESCRIPTION),
  })
  .strict();

const DEGRADED_WARNING_PREFIXES = [
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  "[diagnose-degraded]",
  "[summary-degraded]",
] as const;

function hasDegradedWarning(warnings: unknown): boolean {
  if (!Array.isArray(warnings)) {
    return false;
  }
  return warnings.some(
    (w) =>
      typeof w === "string" && DEGRADED_WARNING_PREFIXES.some((prefix) => w.startsWith(prefix)),
  );
}

function detectMissingCoreSlots(xml: string): string[] {
  const equipped = extractEquippedItemsFromXml(xml);
  const present = new Set(equipped.map((item) => item.slotName.toLowerCase()));
  return CORE_EQUIPMENT_SLOTS.filter((slot) => !present.has(slot.toLowerCase()));
}

function buildLocalizedSummaryLine(
  info: Readonly<Record<string, unknown>>,
  lang?: McpLang | undefined,
): string {
  const level = typeof info.level === "number" ? info.level : 1;
  const className = readStringOr(info, "className") || "Unknown";
  const ascend = readStringOr(info, "ascendClassName");
  if (lang === "en") {
    const label = ascend.length > 0 ? `${ascend} (${className})` : className;
    return `Lv.${level} ${label}`;
  }
  const locale = lang === "zh-TW" ? "tw" : "cn";
  const classLoc = translatePoe2ClassOrAscendancy(className, locale) ?? className;
  const ascendLoc =
    ascend.length > 0 ? (translatePoe2ClassOrAscendancy(ascend, locale) ?? ascend) : "";
  const label = ascendLoc.length > 0 ? `${ascendLoc} (${classLoc})` : classLoc;
  return `Lv.${level} ${label}`;
}

function registerImportBuildTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache, enginePool } = ctx.services;

  registerDualTrackTool(
    server,
    "poe2_import_build",
    {
      title: "Import PoE2 1.0 Build",
      description:
        "Import a PoE2 build (PoE2 1.0 rules, native TreeData/1_0) from a share code, <PathOfBuilding2> XML, or public URL (pobb.in/poe2db.tw/poe.ninja/Solved Exile/WeGame, including language-prefixed poe2db.tw/<lang>/pob/<id> links), run post-load calibration, and return a tenant-isolated build_id. Report only returned tool truth; never guess unseen mods, passives, or stats—follow with poe2_diagnose_build and poe2_inspect_build.",
      inputSchema: wrapGeminiCompatibleInputSchema(IMPORT_BUILD_SCHEMA),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      maxResponseBytes: config.maxResponseBytes,
    },
    async ({ source, lang }) => {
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

        const gateRecord = cached.redTextState.redTextGate;
        const importDiagnoseRecord: Record<string, unknown> | undefined =
          gateRecord !== undefined
            ? {
                redTextGate: gateRecord.summary,
                audit: {
                  unsupportedMods: {
                    coreSuspects: gateRecord.coreSuspects ?? [],
                    impactful: [],
                  },
                },
              }
            : undefined;
        const vetFacts = extractVetFactsSync({
          mode: "vet",
          sourceKind: resolved.sourceKind === "pob2_xml" ? "xml" : "share_link",
          sourceLabel: resolved.sourceLabel,
          rawXml: resolved.xml,
          ...(importDiagnoseRecord !== undefined ? { diagnoseRecord: importDiagnoseRecord } : {}),
        });
        const vetCardText = renderVetShortCard(vetFacts, {
          projection: "qq",
          maxBytes: 900,
        }).text;

        const basePayload: Record<string, unknown> = {
          ok: true,
          game: GAME_ID,
          build_id: cached.buildId,
          summary_zh: buildLocalizedSummaryLine(mergedInfo, lang),
          vetCard: vetCardText,
          agent_rules: MCP_COMPACT_AGENT_RULES,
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
                cached.redTextState.rev,
                "mcp",
              )
            : basePayload;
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

function registerDiagnoseBuildTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache, enginePool, resultCache, cacheVersion } = ctx.services;

  registerDualTrackTool(
    server,
    "poe2_diagnose_build",
    {
      title: "Diagnose PoE2 1.0 Build",
      description:
        "Run PoE2 build diagnostics (PoE2 1.0 rules, native TreeData/1_0) and return a budget-safe compact MCP projection preserving summary, versionStamp, aggregated red-text coreSuspects (with verbatim lines and PoB2 nativeConfigHints), redTextGate, resistances/dehydration, and prioritized findings. STOP and confirm with the user whenever redTextGate.required=true; NEVER auto-fill red_text_ack or guess custom_mods. Call poe2_inspect_build for full gear, ascendancy/keystone, skill quality, or multi-set details.",
      inputSchema: wrapGeminiCompatibleInputSchema(DIAGNOSE_BUILD_SCHEMA),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      maxResponseBytes: config.maxResponseBytes,
    },
    async ({ build_id, overcap, chaos_floor, node_power, lang }) => {
      try {
        const snapshot = cache.get(ctx.auth.userId, build_id);
        const singleBudget = computeDualTrackSingleBudget(config.maxResponseBytes);
        let cacheable = true;
        const result = await resultCache.getOrCompute(
          {
            userId: snapshot.userId,
            buildId: snapshot.buildId,
            revision: snapshot.revision,
            contentHash: snapshot.contentHash,
            engineVersion: cacheVersion?.engineVersion ?? snapshot.engineVersion,
            treeVersion: cacheVersion?.treeVersion ?? snapshot.treeVersion,
            toolName: "poe2_diagnose_build",
            params: {
              ...(overcap !== undefined ? { overcap } : {}),
              ...(chaos_floor !== undefined ? { chaos_floor } : {}),
              ...(node_power !== undefined ? { node_power } : {}),
              ...(lang !== undefined ? { lang } : {}),
              max_bytes: singleBudget,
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
              return enginePool.withLoadedBuild(cached, async (worker) => {
                const diag = await diagnoseBuild(worker, {
                  overcapTarget: overcap,
                  chaosFloor: chaos_floor,
                  includeNodePower: node_power,
                  engineDir: config.engineDir,
                  assetsDir: config.assetsDir,
                  lang,
                  full: true,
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
                if (
                  probeDegraded ||
                  hasDegradedWarning(diag.warnings) ||
                  hasDegradedWarning(diag.audit.warnings) ||
                  hasDegradedWarning(diag.summary.warnings)
                ) {
                  cacheable = false;
                }
                const withGateWarning = appendRedTextGateWarningIfNeeded(
                  cached.redTextState,
                  diag.redTextGate,
                  undefined,
                  { warnings: diag.warnings ?? [] },
                  cached.redTextState.rev,
                  "mcp",
                );
                const effectiveWarnings = Array.isArray(withGateWarning.warnings)
                  ? withGateWarning.warnings.filter((w): w is string => typeof w === "string")
                  : (diag.warnings ?? []);
                return projectDiagnoseForMcp(diag, {
                  buildId: cached.buildId,
                  maxResponseBytes: singleBudget,
                  warnings: effectiveWarnings,
                  rawXml: cached.xml,
                });
              });
            }),
          { shouldCache: () => cacheable },
        );
        return formatToolSuccess(result, config.maxResponseBytes, {
          lang,
          assetsDir: config.assetsDir,
        });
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
