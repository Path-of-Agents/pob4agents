// SPDX-License-Identifier: GPL-3.0-only
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import {
  type AnalyzerWorker,
  appendRedTextGateWarningIfNeeded,
  ensureCodeAndXml,
  ensureSlotRedTextGate,
  exportBuildFromWorker,
  markSlotRedTextProbeDegraded,
  parseBuildInfoFromXml,
  type RedTextGateSlotState,
  recordSlotRedTextAck,
  refreshSlotRedTextGate,
  runWhatIf,
  type WhatIfMutationSpec,
} from "@pob4agents/analyzer";
import { GAME_ID, xmlToShareCode } from "@pob4agents/core";
import type { RedTextGateSummary } from "@pob4agents/schema";
import { z } from "zod";
import type { CachedBuildRecord } from "../runtime/build_cache.js";
import {
  assertNoCookiesOrSecrets,
  assertNoLocalFilePath,
  assertSafeTextInput,
  assertValidatedPoe2BuildXml,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
  redactSecretsForXml,
  sanitizeToolPayload,
} from "../security.js";
import type { McpToolContext } from "./types.js";

const WHAT_IF_COMMON_FIELDS = {
  build_id: z.string().min(1).describe("Build ID returned by poe2_import_build."),
  commit: z
    .boolean()
    .optional()
    .describe(
      "When true, persist the mutated build back to your tenant-isolated cache (requires explicit red_text_ack when the red-text gate applies). Defaults to false (dry-run).",
    ),
  red_text_ack: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Explicit 12-char red-text gateKey confirmed by the user. Required when commit=true and core red-text lines are present; never auto-fill.",
    ),
} as const;

const WHAT_IF_SCHEMA = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("equip"),
      ...WHAT_IF_COMMON_FIELDS,
      slot: z.string().min(1),
      item_text: z.string().min(1),
    })
    .strict(),
  z
    .object({
      action: z.literal("tree"),
      ...WHAT_IF_COMMON_FIELDS,
      add_nodes: z.array(z.number().int().positive()).optional(),
      remove_nodes: z.array(z.number().int().positive()).optional(),
      alloc_mode: z.number().int().min(0).max(2).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("skill"),
      ...WHAT_IF_COMMON_FIELDS,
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
      ...WHAT_IF_COMMON_FIELDS,
      config_key: z.string().min(1).optional(),
      config_value: z.union([z.string(), z.number(), z.boolean()]).optional(),
      config_vars: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
      custom_mods: z.string().optional(),
    })
    .strict(),
]);

const EXPORT_BUILD_SCHEMA = z
  .object({
    build_id: z.string().min(1).describe("Build ID returned by poe2_import_build."),
    format: z
      .enum(["code", "xml"])
      .optional()
      .describe(
        "Export format: 'code' (PoB2 share code, default) or 'xml' (<PathOfBuilding2> XML).",
      ),
  })
  .strict();

type WhatIfArgs = z.infer<typeof WHAT_IF_SCHEMA>;

function buildWhatIfSpec(args: WhatIfArgs): WhatIfMutationSpec {
  if (args.red_text_ack !== undefined) {
    assertNoCookiesOrSecrets(args.red_text_ack, "red_text_ack");
  }
  switch (args.action) {
    case "equip":
      assertSafeTextInput(args.item_text, "item_text");
      return { slot: args.slot, itemText: args.item_text };
    case "tree":
      if (
        (args.add_nodes === undefined || args.add_nodes.length === 0) &&
        (args.remove_nodes === undefined || args.remove_nodes.length === 0) &&
        args.alloc_mode === undefined
      ) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "what_if action='tree' requires add_nodes, remove_nodes, or alloc_mode.",
        );
      }
      return {
        ...(args.add_nodes !== undefined ? { addNodes: args.add_nodes } : {}),
        ...(args.remove_nodes !== undefined ? { removeNodes: args.remove_nodes } : {}),
        ...(args.alloc_mode !== undefined ? { allocMode: args.alloc_mode } : {}),
      };
    case "skill": {
      const hasGemField =
        args.gem_level !== undefined ||
        args.gem_quality !== undefined ||
        args.gem_enabled !== undefined;
      if (hasGemField && (args.gem_group === undefined || args.gem_index === undefined)) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "what_if action='skill' with gem_level, gem_quality, or gem_enabled requires both gem_group and gem_index.",
        );
      }
      return {
        ...(args.gem_group !== undefined ? { gemGroup: args.gem_group } : {}),
        ...(args.gem_index !== undefined ? { gemIndex: args.gem_index } : {}),
        ...(args.gem_level !== undefined ? { gemLevel: args.gem_level } : {}),
        ...(args.gem_quality !== undefined ? { gemQuality: args.gem_quality } : {}),
        ...(args.gem_enabled !== undefined ? { gemEnabled: args.gem_enabled } : {}),
        ...(args.set1 !== undefined ? { set1: args.set1 } : {}),
        ...(args.set2 !== undefined ? { set2: args.set2 } : {}),
      };
    }
    case "config":
      if (args.config_key !== undefined && args.config_value === undefined) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "what_if action='config' with config_key requires config_value.",
        );
      }
      if (args.config_value !== undefined && args.config_key === undefined) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "what_if action='config' with config_value requires config_key.",
        );
      }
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
      return {
        ...(args.config_key !== undefined ? { configKey: args.config_key } : {}),
        ...(args.config_value !== undefined ? { configValue: args.config_value } : {}),
        ...(args.config_vars !== undefined ? { configVars: args.config_vars } : {}),
        ...(args.custom_mods !== undefined ? { customMods: args.custom_mods } : {}),
      };
  }
}

interface WhatIfCommitReceipt {
  readonly build_id: string;
  readonly action: WhatIfArgs["action"];
  readonly revision: number;
  readonly xmlBytes: number;
  readonly verified: boolean;
  readonly redTextGate: RedTextGateSummary | null;
  readonly warnings: readonly string[];
}

interface WhatIfExecutionResult {
  readonly verified: boolean;
  readonly committed: boolean;
  readonly payload: Record<string, unknown>;
  readonly receipt?: WhatIfCommitReceipt | undefined;
}

function formatValidatedExportResult(
  payload: Readonly<Record<string, unknown>>,
  maxJsonBytes: number,
): CallToolResult {
  const text = JSON.stringify(payload);
  if (Buffer.byteLength(text, "utf8") > maxJsonBytes) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      `Exported build payload exceeds the ${maxJsonBytes} byte response limit.`,
    );
  }
  return {
    content: [{ type: "text", text }],
  };
}

function readStringWarnings(payload: Readonly<Record<string, unknown>>): string[] {
  return Array.isArray(payload.warnings)
    ? payload.warnings.filter((w): w is string => typeof w === "string")
    : [];
}

function buildCompactCommitReceipt(
  receipt: WhatIfCommitReceipt,
  warnings: readonly string[],
): Record<string, unknown> {
  return {
    ok: true,
    build_id: receipt.build_id,
    action: receipt.action,
    committed: true,
    revision: receipt.revision,
    xmlBytes: receipt.xmlBytes,
    verified: receipt.verified,
    redTextGate: receipt.redTextGate,
    warnings,
    truncated: true,
  };
}

function formatBoundedCommitResult(
  payload: Readonly<Record<string, unknown>>,
  receipt: WhatIfCommitReceipt,
  maxResponseBytes: number,
): CallToolResult {
  const limit = Math.max(128, Math.trunc(maxResponseBytes));
  const fullText = JSON.stringify(sanitizeToolPayload(payload));
  if (Buffer.byteLength(fullText, "utf8") <= limit) {
    return { content: [{ type: "text", text: fullText }] };
  }

  const sanitizedWarnings = readStringWarnings({
    warnings: sanitizeToolPayload([...receipt.warnings]),
  });
  const compactAll = JSON.stringify(
    sanitizeToolPayload(buildCompactCommitReceipt(receipt, sanitizedWarnings)),
  );
  if (Buffer.byteLength(compactAll, "utf8") <= limit) {
    return { content: [{ type: "text", text: compactAll }] };
  }

  const fittedWarnings: string[] = [];
  for (const warning of sanitizedWarnings) {
    const candidate = JSON.stringify(
      sanitizeToolPayload(buildCompactCommitReceipt(receipt, [...fittedWarnings, warning])),
    );
    if (Buffer.byteLength(candidate, "utf8") <= limit) {
      fittedWarnings.push(warning);
    } else {
      break;
    }
  }
  const text = JSON.stringify(
    sanitizeToolPayload(buildCompactCommitReceipt(receipt, fittedWarnings)),
  );
  return { content: [{ type: "text", text }] };
}

/**
 * Re-probe the mutated worker before `cache.put` and fail closed (`POE2-RED-TEXT-GATE`) whenever
 * the post-mutation probe throws or degrades, leaving the prior cached revision untouched while
 * `enginePool.withLoadedBuild` invalidates the dirty worker slot.
 */
export async function verifyPostMutationRedTextGate(
  nextRev: number,
  worker: AnalyzerWorker,
  refreshFn: (
    rec: RedTextGateSlotState,
    w: AnalyzerWorker,
  ) => Promise<unknown> = refreshSlotRedTextGate,
): Promise<RedTextGateSlotState> {
  const tempRedTextState: RedTextGateSlotState = { rev: nextRev };
  let probeThrew = false;
  try {
    await refreshFn(tempRedTextState, worker);
  } catch {
    probeThrew = true;
    markSlotRedTextProbeDegraded(tempRedTextState);
  }

  if (!worker.isAlive()) {
    throw new McpGuardError(
      "POE2-REQUEST-TIMEOUT",
      "PoE2 engine lease ended before committed build could be written back.",
    );
  }

  if (
    probeThrew ||
    tempRedTextState.redTextProbeDegradedRev === tempRedTextState.rev ||
    tempRedTextState.redTextGate?.rev !== tempRedTextState.rev
  ) {
    throw new McpGuardError(
      "POE2-RED-TEXT-GATE",
      "[RED-TEXT-GATE] Cannot commit what_if because post-mutation red_text_probe degraded and the updated core red-text gate could not be verified. Retry once the probe recovers.",
    );
  }
  return tempRedTextState;
}

/**
 * Commit contract (aligned with the local CLI red-text gate):
 * 1. Pre-mutation validates the current revision's red-text gate (blocking degraded or unacked builds).
 * 2. Post-mutation probe degradation fails closed before `cache.put` so prior cache state is untouched.
 * 3. If the mutation introduces new core red-text lines while the probe is healthy, the new revision
 *    is written back, surfaced via `redTextGate` + `warnings`, and locked behind the new `gateKey`
 *    for subsequent commits (avoiding pre/post gateKey deadlock).
 */
async function executeCommittedWhatIf(
  ctx: McpToolContext,
  cached: CachedBuildRecord,
  worker: AnalyzerWorker,
  args: WhatIfArgs,
  spec: WhatIfMutationSpec,
  gate: RedTextGateSummary,
): Promise<WhatIfExecutionResult> {
  const { cache } = ctx.services;
  if (
    cached.redTextState.redTextProbeDegradedRev === cached.redTextState.rev ||
    cached.redTextState.redTextGate?.rev !== cached.redTextState.rev
  ) {
    throw new McpGuardError(
      "POE2-RED-TEXT-GATE",
      "[RED-TEXT-GATE] Cannot commit what_if because red_text_probe degraded and the core red-text gate could not be verified. Retry or run poe2_diagnose_build once the probe recovers.",
    );
  }
  if (gate.required && gate.gateKey !== null) {
    const providedAck = args.red_text_ack?.trim();
    if (providedAck !== gate.gateKey) {
      throw new McpGuardError(
        "POE2-RED-TEXT-GATE",
        `[RED-TEXT-GATE] Cannot commit what_if while ${gate.coreCount} core red-text lines are unconfirmed (gateKey=${gate.gateKey}). Pass red_text_ack='${gate.gateKey}' ONLY after explicit user confirmation; never auto-fill.`,
      );
    }
  }

  const sim = await runWhatIf(worker, spec, { apply: true, verifyRestore: true });
  const exported = await exportBuildFromWorker(worker, {
    includeXml: true,
    requireWorkerExport: true,
    sourceHint: "mcp_what_if_commit",
  });
  const xml = exported.xml ?? "";
  if (xml.length === 0 || exported.code.length === 0) {
    throw new McpGuardError(
      "POE2-INTERNAL-ERROR",
      "Committed what_if mutation produced an empty build export.",
    );
  }
  assertValidatedPoe2BuildXml(xml, cache.maxBuildXmlBytes, "mcp_what_if_commit");
  const decodedCodePair = ensureCodeAndXml(exported.code);
  assertValidatedPoe2BuildXml(decodedCodePair.xml, cache.maxBuildXmlBytes, "mcp_what_if_commit");
  if (decodedCodePair.xml.trim() !== xml.trim()) {
    throw new McpGuardError(
      "POE2-INTERNAL-ERROR",
      "Committed what_if worker save_xml and export_code outputs diverged.",
    );
  }

  const parsedInfo = parseBuildInfoFromXml(xml);
  const workerInfo = await worker.call("get_build_info", {}).catch((err: unknown) => {
    if (err instanceof McpGuardError) {
      throw err;
    }
    return {};
  });
  const mergedBuildInfo: Record<string, unknown> = {
    ...cached.buildInfo,
    ...parsedInfo,
    ...workerInfo,
  };

  const tempRedTextState = await verifyPostMutationRedTextGate(cached.revision + 1, worker);

  const updated = cache.put({
    userId: ctx.auth.userId,
    buildId: cached.buildId,
    expectedRevision: cached.revision,
    code: decodedCodePair.code,
    xml,
    buildInfo: mergedBuildInfo,
    sourceKind: cached.sourceKind,
    sourceLabel: cached.sourceLabel,
  });
  Object.assign(updated.redTextState, tempRedTextState);
  const postGate = updated.redTextState.redTextGate?.summary;
  if (postGate !== undefined) {
    recordSlotRedTextAck(updated.redTextState, postGate, args.red_text_ack);
  }

  const payload = appendRedTextGateWarningIfNeeded(
    updated.redTextState,
    postGate ?? { required: false, coreCount: 0, gateKey: null },
    args.red_text_ack,
    {
      ...sim,
      build_id: updated.buildId,
      action: args.action,
      committed: true,
      revision: updated.revision,
      xmlBytes: updated.xmlBytes,
      buildInfo: updated.buildInfo,
      redTextGate: postGate ?? null,
    },
  );
  return {
    verified: sim.verified,
    committed: true,
    payload,
    receipt: {
      build_id: updated.buildId,
      action: args.action,
      revision: updated.revision,
      xmlBytes: updated.xmlBytes,
      verified: sim.verified,
      redTextGate: postGate ?? null,
      warnings: readStringWarnings(payload),
    },
  };
}

function registerWhatIfTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache, enginePool } = ctx.services;

  server.registerTool(
    "poe2_what_if",
    {
      title: "PoE2 What-If Simulation & Commit",
      description:
        "Run a Copy-on-Write what-if simulation (equip, tree, skill, or config) on a cached PoE2 build. Defaults to dry-run (commit=false); set commit=true to persist the validated build back to your tenant-isolated cache (strictly requires explicit red_text_ack when the red-text gate applies).",
      inputSchema: WHAT_IF_SCHEMA,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const spec = buildWhatIfSpec(args);
        const commit = args.commit === true;

        const result = await cache.withBuildLock(ctx.auth.userId, args.build_id, async () => {
          const cached = cache.get(ctx.auth.userId, args.build_id);
          return enginePool.withLoadedBuild(
            cached,
            async (worker): Promise<WhatIfExecutionResult> => {
              const gate = await ensureSlotRedTextGate(cached.redTextState, worker);
              if (!commit) {
                const sim = await runWhatIf(worker, spec, { apply: false, verifyRestore: true });
                return {
                  verified: sim.verified,
                  committed: false,
                  payload: appendRedTextGateWarningIfNeeded(
                    cached.redTextState,
                    gate,
                    args.red_text_ack,
                    {
                      ...sim,
                      build_id: cached.buildId,
                      action: args.action,
                      committed: false,
                      revision: cached.revision,
                    },
                  ),
                };
              }
              return executeCommittedWhatIf(ctx, cached, worker, args, spec, gate);
            },
            {
              invalidateAfter: commit,
              verifyCleanResult: (res) => !res.committed && res.verified,
            },
          );
        });
        if (result.committed && result.receipt !== undefined) {
          return formatBoundedCommitResult(result.payload, result.receipt, config.maxResponseBytes);
        }
        return formatToolSuccess(result.payload, config.maxResponseBytes);
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}

/**
 * Export contract: `poe2_export_build` returns the current tenant's own build source with XML-safe
 * credential/cookie redaction only (`[REDACTED]`), intentionally skipping host-path rewriting so
 * `<Notes>` links and verbatim user build metadata stay intact.
 */
function registerExportBuildTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache, enginePool } = ctx.services;

  server.registerTool(
    "poe2_export_build",
    {
      title: "Export PoE2 Build",
      description:
        "Export a cached PoE2 build owned by the current user directly as a PoB2 share code ('code', default) or <PathOfBuilding2> XML ('xml'). Never accepts or writes local filesystem paths.",
      inputSchema: EXPORT_BUILD_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ build_id, format }) => {
      try {
        assertNoCookiesOrSecrets(build_id, "build_id");
        assertNoLocalFilePath(build_id, "build_id");
        const exportFormat = format ?? "code";
        const includeXml = exportFormat === "xml";
        const maxExportJsonBytes = Math.max(
          config.maxResponseBytes,
          cache.maxBuildXmlBytes * 6 + 4096,
        );

        return await cache.withBuildLock(ctx.auth.userId, build_id, async () => {
          const cached = cache.get(ctx.auth.userId, build_id);
          const exported = await enginePool.withLoadedBuild(cached, (worker) =>
            exportBuildFromWorker(worker, {
              includeXml,
              requireWorkerExport: true,
              sourceHint: "mcp_export",
            }),
          );

          if (includeXml) {
            const safeXml = redactSecretsForXml(exported.xml ?? "");
            const xmlBytes = assertValidatedPoe2BuildXml(
              safeXml,
              cache.maxBuildXmlBytes,
              "mcp_export",
            );
            return formatValidatedExportResult(
              {
                ok: true,
                game: GAME_ID,
                build_id: cached.buildId,
                revision: cached.revision,
                format: "xml",
                xml: safeXml,
                xmlBytes,
              },
              maxExportJsonBytes,
            );
          }

          const validatedPair = ensureCodeAndXml(exported.code);
          const safeDecodedXml = redactSecretsForXml(validatedPair.xml);
          assertValidatedPoe2BuildXml(safeDecodedXml, cache.maxBuildXmlBytes, "mcp_export");
          const safeCode =
            safeDecodedXml === validatedPair.xml
              ? validatedPair.code
              : xmlToShareCode(safeDecodedXml);
          return formatValidatedExportResult(
            {
              ok: true,
              game: GAME_ID,
              build_id: cached.buildId,
              revision: cached.revision,
              format: "code",
              code: safeCode,
              codeBytes: Buffer.byteLength(safeCode, "utf8"),
            },
            maxExportJsonBytes,
          );
        });
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}

export function registerWhatIfAndExportTools(server: McpServer, ctx: McpToolContext): void {
  registerWhatIfTool(server, ctx);
  registerExportBuildTool(server, ctx);
}
