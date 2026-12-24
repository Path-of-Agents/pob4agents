// SPDX-License-Identifier: GPL-3.0-only
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import {
  buildPoe2DbWeaponSet3Warning,
  ensureCodeAndXml,
  exportBuildFromWorker,
  inspectBuildXmlWeaponSets,
  stripWeaponSetFromBuildXml,
  type WeaponSetIndex,
} from "@pob4agents/analyzer";
import { shareBuildToPoe2Db } from "@pob4agents/build-import";
import { GAME_ID, xmlToShareCode } from "@pob4agents/core";
import { isOfflineEnv } from "@pob4agents/platform";
import { z } from "zod";
import {
  assertNoCookiesOrSecrets,
  assertNoLocalFilePath,
  assertValidatedPoe2BuildXml,
  buildDualTrackCallToolResult,
  computeDualTrackSingleBudget,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
  redactSecretsForXml,
} from "../security.js";
import { MCP_LANG_SCHEMA } from "../term_glossary.js";
import { registerDualTrackTool, wrapGeminiCompatibleInputSchema } from "./schema_compat.js";
import type { McpToolContext } from "./types.js";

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
      lang: MCP_LANG_SCHEMA.optional().describe(
        "Optional language ('zh-CN', 'zh-TW', or 'en'); also controls PoE2DB page language (default 'en') when share='poe2db'.",
      ),
      drop_weapon_set: z
        .number()
        .int()
        .min(1)
        .max(3)
        .optional()
        .describe(
          "Optional weapon set index (1, 2, or 3) to strip from the exported XML without mutating the cached build (useful when sharing a 3-weapon-set Master at Arms build to poe2db.tw).",
        ),
    })
    .strict(),
);

interface DroppedWeaponSetSummary {
  readonly weaponSet: WeaponSetIndex;
  readonly changed: boolean;
  readonly removedNodeCount: number;
}

function formatValidatedExportResult(
  payload: Readonly<Record<string, unknown>>,
  maxJsonBytes: number,
): CallToolResult {
  const singleLimit = computeDualTrackSingleBudget(maxJsonBytes);
  const text = JSON.stringify(payload);
  if (Buffer.byteLength(text, "utf8") > singleLimit) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      `Exported build payload exceeds the ${maxJsonBytes} byte response limit.`,
    );
  }
  return buildDualTrackCallToolResult(payload, false);
}

function toWeaponSetIndex(value: number | undefined): WeaponSetIndex | undefined {
  if (value === 1 || value === 2 || value === 3) {
    return value;
  }
  return undefined;
}

type LockedExportSnapshot =
  | {
      readonly format: "xml";
      readonly buildId: string;
      readonly revision: number;
      readonly safeXml: string;
      readonly xmlBytes: number;
      readonly droppedWeaponSet?: DroppedWeaponSetSummary;
    }
  | {
      readonly format: "code";
      readonly buildId: string;
      readonly revision: number;
      readonly safeCode: string;
      readonly codeBytes: number;
      readonly warnings: readonly string[];
      readonly droppedWeaponSet?: DroppedWeaponSetSummary;
    };

async function captureLockedExportSnapshot(
  ctx: McpToolContext,
  buildId: string,
  opts: {
    readonly includeXml: boolean;
    readonly share: "poe2db" | undefined;
    readonly dropWeaponSet: WeaponSetIndex | undefined;
  },
): Promise<LockedExportSnapshot> {
  const { cache, enginePool } = ctx.services;
  return cache.withBuildLock(ctx.auth.userId, buildId, async (): Promise<LockedExportSnapshot> => {
    const cached = cache.get(ctx.auth.userId, buildId);
    const exported = await enginePool.withLoadedBuild(cached, (worker) =>
      exportBuildFromWorker(worker, {
        includeXml: opts.includeXml,
        requireWorkerExport: true,
        sourceHint: "mcp_export",
      }),
    );

    if (opts.includeXml) {
      const redactedXml = redactSecretsForXml(exported.xml ?? "");
      let finalXml = redactedXml;
      let droppedWeaponSet: DroppedWeaponSetSummary | undefined;
      if (opts.dropWeaponSet !== undefined) {
        const stripped = stripWeaponSetFromBuildXml(redactedXml, opts.dropWeaponSet);
        finalXml = stripped.xml;
        droppedWeaponSet = {
          weaponSet: opts.dropWeaponSet,
          changed: stripped.changed,
          removedNodeCount: stripped.removedNodeIds.length,
        };
      }
      const xmlBytes = assertValidatedPoe2BuildXml(finalXml, cache.maxBuildXmlBytes, "mcp_export");
      return {
        format: "xml",
        buildId: cached.buildId,
        revision: cached.revision,
        safeXml: finalXml,
        xmlBytes,
        ...(droppedWeaponSet !== undefined ? { droppedWeaponSet } : {}),
      };
    }

    const validatedPair = ensureCodeAndXml(exported.code);
    const redactedXml = redactSecretsForXml(validatedPair.xml);
    let finalXml = redactedXml;
    let droppedWeaponSet: DroppedWeaponSetSummary | undefined;
    if (opts.dropWeaponSet !== undefined) {
      const stripped = stripWeaponSetFromBuildXml(redactedXml, opts.dropWeaponSet);
      finalXml = stripped.xml;
      droppedWeaponSet = {
        weaponSet: opts.dropWeaponSet,
        changed: stripped.changed,
        removedNodeCount: stripped.removedNodeIds.length,
      };
    }
    assertValidatedPoe2BuildXml(finalXml, cache.maxBuildXmlBytes, "mcp_export");
    const safeCode = finalXml === validatedPair.xml ? validatedPair.code : xmlToShareCode(finalXml);
    const codeBytes = Buffer.byteLength(safeCode, "utf8");
    const warnings: string[] = [];
    if (opts.share === "poe2db") {
      const wsInfo = inspectBuildXmlWeaponSets(finalXml);
      if (wsInfo.hasWeaponSet3) {
        warnings.push(buildPoe2DbWeaponSet3Warning(wsInfo.totalWs3Count));
      }
    }
    return {
      format: "code",
      buildId: cached.buildId,
      revision: cached.revision,
      safeCode,
      codeBytes,
      warnings,
      ...(droppedWeaponSet !== undefined ? { droppedWeaponSet } : {}),
    };
  });
}

/**
 * Export contract: `poe2_export_build` returns the current tenant's own build source with XML-safe
 * credential/cookie redaction only (`[REDACTED]`), intentionally skipping host-path rewriting so
 * `<Notes>` links and verbatim user build metadata stay intact.
 */
export function registerExportBuildTool(server: McpServer, ctx: McpToolContext): void {
  const { config, cache } = ctx.services;

  registerDualTrackTool(
    server,
    "poe2_export_build",
    {
      title: "Export PoE2 Build",
      description:
        "Export a cached PoE2 build owned by the current user as a PoB2 share code ('code', default), <PathOfBuilding2> XML ('xml'), or a compact PoE2DB online share link (share='poe2db', optional lang='en'|'zh-CN'|'zh-TW', optional drop_weapon_set=1|2|3). Never accepts or writes local filesystem paths.",
      inputSchema: EXPORT_BUILD_SCHEMA,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      maxResponseBytes: config.maxResponseBytes,
    },
    async ({ build_id, format, share, lang, drop_weapon_set }) => {
      try {
        assertNoCookiesOrSecrets(build_id, "build_id");
        assertNoLocalFilePath(build_id, "build_id");
        const exportFormat = format ?? "code";
        const includeXml = exportFormat === "xml";
        const dropWeaponSet = toWeaponSetIndex(drop_weapon_set);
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

        const snapshot = await captureLockedExportSnapshot(ctx, build_id, {
          includeXml,
          share,
          dropWeaponSet,
        });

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
              ...(snapshot.droppedWeaponSet !== undefined
                ? { droppedWeaponSet: snapshot.droppedWeaponSet }
                : {}),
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
          return formatToolSuccess(
            {
              ok: true,
              game: GAME_ID,
              build_id: snapshot.buildId,
              revision: snapshot.revision,
              format: "code",
              share: shareResult,
              codeBytes: snapshot.codeBytes,
              ...(snapshot.warnings.length > 0 ? { warnings: snapshot.warnings } : {}),
              ...(snapshot.droppedWeaponSet !== undefined
                ? { droppedWeaponSet: snapshot.droppedWeaponSet }
                : {}),
            },
            config.maxResponseBytes,
            { lang, assetsDir: config.assetsDir },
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
            ...(snapshot.droppedWeaponSet !== undefined
              ? { droppedWeaponSet: snapshot.droppedWeaponSet }
              : {}),
          },
          maxExportJsonBytes,
        );
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );
}
