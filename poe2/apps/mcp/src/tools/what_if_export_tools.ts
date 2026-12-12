// SPDX-License-Identifier: GPL-3.0-only
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import {
  type AnalyzerWorker,
  appendRedTextGateWarningIfNeeded,
  ensureCodeAndXml,
  ensureSlotRedTextGate,
  evaluateSetSwitch,
  exportBuildFromWorker,
  markSlotRedTextProbeDegraded,
  parseBuildInfoFromXml,
  type RedTextGateSlotState,
  recordSlotRedTextAck,
  refreshSlotRedTextGate,
  runWhatIf,
} from "@pob4agents/analyzer";
import { GAME_ID, xmlToShareCode } from "@pob4agents/core";
import { isOfflineEnv, shareBuildToPoe2Db } from "@pob4agents/importers";
import type { RedTextGateSummary } from "@pob4agents/schema";
import { z } from "zod";
import type { CachedBuildRecord } from "../runtime/build_cache.js";
import {
  assertNoCookiesOrSecrets,
  assertNoLocalFilePath,
  assertValidatedPoe2BuildXml,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
  normalizeResponseLimit,
  redactSecretsForXml,
  sanitizeToolPayload,
} from "../security.js";
import { wrapGeminiCompatibleInputSchema } from "./schema_compat.js";
import type { McpToolContext } from "./types.js";
import {
  type ParsedWhatIfCommand,
  parseWhatIfCommand,
  WHAT_IF_TOOL_INPUT_SCHEMA,
  type WhatIfAction,
  type WhatIfRuntimeArgs,
} from "./what_if_schema.js";

const EXPORT_BUILD_SCHEMA = wrapGeminiCompatibleInputSchema(
  z
    .object({
      build_id: z.string().min(1).describe("Build ID returned by poe2_import_build."),
      format: z
        .enum(["code", "xml"])
        .optional()
        .describe(
          "Export format: 'code' (PoB2 share code, default) or 'xml' (<PathOfBuilding2> XML). Cannot be 'xml' when share='poe2db'.",
        ),
      share: z
        .enum(["poe2db"])
        .optional()
        .describe(
          "Optional share provider: 'poe2db' uploads the redacted PoB2 share code to poe2db.tw and returns compact share URLs instead of the raw code blob.",
        ),
      lang: z
        .enum(["en", "zh-CN", "zh-TW"])
        .optional()
        .describe(
          "Optional PoE2DB page language ('en', 'zh-CN', or 'zh-TW'; defaults to 'en') when share='poe2db'.",
        ),
    })
    .strict(),
);

interface WhatIfCommitReceipt {
  readonly build_id: string;
  readonly action: WhatIfAction;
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
  const limit = normalizeResponseLimit(maxResponseBytes);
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
  if (Buffer.byteLength(text, "utf8") <= limit) {
    return { content: [{ type: "text", text }] };
  }
  return formatToolSuccess({ ...receipt, committed: true }, limit);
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
  args: WhatIfRuntimeArgs,
  command: ParsedWhatIfCommand,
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

  let simFields: Record<string, unknown>;
  let verified: boolean;
  if (command.kind === "switch_set") {
    const sw = await evaluateSetSwitch(worker, command.targetSpec, { commit: true });
    verified = sw.committed;
    simFields = { ...sw, applied: sw.committed, verified };
  } else {
    const sim = await runWhatIf(worker, command.spec, { apply: true, verifyRestore: true });
    verified = sim.verified;
    simFields = { ...sim };
  }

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
      ...simFields,
      build_id: updated.buildId,
      action: args.action,
      committed: true,
      revision: updated.revision,
      xmlBytes: updated.xmlBytes,
      buildInfo: updated.buildInfo,
      redTextGate: postGate ?? null,
    },
    updated.redTextState.rev,
    "mcp",
  );
  return {
    verified,
    committed: true,
    payload,
    receipt: {
      build_id: updated.buildId,
      action: args.action,
      revision: updated.revision,
      xmlBytes: updated.xmlBytes,
      verified,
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
        "Run a Copy-on-Write what-if simulation (action='equip'|'tree'|'skill'|'config'|'switch_set') on a cached PoE2 build. Defaults to non-destructive dry-run (commit=false); set commit=true ONLY when the user explicitly requests saving changes (requires explicit user-confirmed red_text_ack when the red-text gate applies; never auto-fill). Use action='switch_set' with itemSetId/skillSetId/specId/configSetId (discovered via poe2_inspect_build(view='sets')) to trial-switch or commit sets. For action='config', pass config_value as string and config_vars as [{ key, value }].",
      inputSchema: WHAT_IF_TOOL_INPUT_SCHEMA,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const command = parseWhatIfCommand(args);
        const commit = args.commit === true;

        const result = await cache.withBuildLock(ctx.auth.userId, args.build_id, async () => {
          const cached = cache.get(ctx.auth.userId, args.build_id);
          return enginePool.withLoadedBuild(
            cached,
            async (worker): Promise<WhatIfExecutionResult> => {
              const gate = await ensureSlotRedTextGate(cached.redTextState, worker);
              if (!commit) {
                if (command.kind === "switch_set") {
                  const sw = await evaluateSetSwitch(worker, command.targetSpec, { commit: false });
                  const verified = sw.restored;
                  return {
                    verified,
                    committed: false,
                    payload: appendRedTextGateWarningIfNeeded(
                      cached.redTextState,
                      gate,
                      args.red_text_ack,
                      {
                        ...sw,
                        build_id: cached.buildId,
                        action: args.action,
                        committed: false,
                        applied: false,
                        verified,
                        revision: cached.revision,
                      },
                      cached.redTextState.rev,
                      "mcp",
                    ),
                  };
                }
                const sim = await runWhatIf(worker, command.spec, {
                  apply: false,
                  verifyRestore: true,
                });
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
                    cached.redTextState.rev,
                    "mcp",
                  ),
                };
              }
              return executeCommittedWhatIf(ctx, cached, worker, args, command, gate);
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
        "Export a cached PoE2 build owned by the current user as a PoB2 share code ('code', default), <PathOfBuilding2> XML ('xml'), or a compact PoE2DB online share link (share='poe2db', optional lang='en'|'zh-CN'|'zh-TW'). Never accepts or writes local filesystem paths.",
      inputSchema: EXPORT_BUILD_SCHEMA,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ build_id, format, share, lang }) => {
      try {
        assertNoCookiesOrSecrets(build_id, "build_id");
        assertNoLocalFilePath(build_id, "build_id");
        const exportFormat = format ?? "code";
        const includeXml = exportFormat === "xml";
        if (lang !== undefined && share !== "poe2db") {
          throw new McpGuardError(
            "POE2-INVALID-ARGS",
            "Parameter 'lang' is only supported when share='poe2db'.",
          );
        }
        if (share === "poe2db" && includeXml) {
          throw new McpGuardError(
            "POE2-INVALID-ARGS",
            "Cannot combine share='poe2db' with format='xml'; PoE2DB sharing requires format='code'.",
          );
        }
        const effectiveEnv = ctx.services.env ?? process.env;
        const isOffline = config.offline || isOfflineEnv(effectiveEnv);
        if (share === "poe2db" && isOffline) {
          throw new McpGuardError(
            "POE2-OFFLINE-BLOCKED",
            "Cannot share build to PoE2DB while offline mode (POB2_OFFLINE) is enabled.",
          );
        }
        const maxExportJsonBytes = Math.max(
          config.maxResponseBytes,
          cache.maxBuildXmlBytes * 6 + 4096,
        );

        type LockedExportSnapshot =
          | {
              readonly format: "xml";
              readonly buildId: string;
              readonly revision: number;
              readonly safeXml: string;
              readonly xmlBytes: number;
            }
          | {
              readonly format: "code";
              readonly buildId: string;
              readonly revision: number;
              readonly safeCode: string;
              readonly codeBytes: number;
            };

        const snapshot: LockedExportSnapshot = await cache.withBuildLock(
          ctx.auth.userId,
          build_id,
          async (): Promise<LockedExportSnapshot> => {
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
              return {
                format: "xml",
                buildId: cached.buildId,
                revision: cached.revision,
                safeXml,
                xmlBytes,
              };
            }

            const validatedPair = ensureCodeAndXml(exported.code);
            const safeDecodedXml = redactSecretsForXml(validatedPair.xml);
            assertValidatedPoe2BuildXml(safeDecodedXml, cache.maxBuildXmlBytes, "mcp_export");
            const safeCode =
              safeDecodedXml === validatedPair.xml
                ? validatedPair.code
                : xmlToShareCode(safeDecodedXml);
            const codeBytes = Buffer.byteLength(safeCode, "utf8");
            return {
              format: "code",
              buildId: cached.buildId,
              revision: cached.revision,
              safeCode,
              codeBytes,
            };
          },
        );

        if (snapshot.format === "xml") {
          return formatValidatedExportResult(
            {
              ok: true,
              game: GAME_ID,
              build_id: snapshot.buildId,
              revision: snapshot.revision,
              format: "xml",
              xml: snapshot.safeXml,
              xmlBytes: snapshot.xmlBytes,
            },
            maxExportJsonBytes,
          );
        }

        if (share === "poe2db") {
          const shareResult = await shareBuildToPoe2Db(snapshot.safeCode, {
            lang,
            offline: isOffline,
            env: effectiveEnv,
            transport: ctx.services.httpTransport,
            timeoutMs: Math.min(config.requestTimeoutMs, 15_000),
          });
          return formatValidatedExportResult(
            {
              ok: true,
              game: GAME_ID,
              build_id: snapshot.buildId,
              revision: snapshot.revision,
              format: "code",
              share: shareResult,
              codeBytes: snapshot.codeBytes,
            },
            config.maxResponseBytes,
          );
        }

        return formatValidatedExportResult(
          {
            ok: true,
            game: GAME_ID,
            build_id: snapshot.buildId,
            revision: snapshot.revision,
            format: "code",
            code: snapshot.safeCode,
            codeBytes: snapshot.codeBytes,
          },
          maxExportJsonBytes,
        );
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
