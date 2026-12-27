// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  exportPob2XmlToBuildPlanner,
  type Poe2DbPageLang,
  shareBuildToPoe2Db,
} from "@pob4agents/build-import";
import { AppError, EXIT_CODES, redactSecretsForXml, xmlToShareCode } from "@pob4agents/core";
import { validateBuildXml } from "@pob4agents/game-data";
import type {
  ExtremeAppliedResult,
  ExtremeExportFormat,
  ExtremeTierExportArtifact,
  ExtremeTierName,
  ExtremeTierResult,
} from "@pob4agents/schema";
import { exportBuildFromWorker } from "../bridge_adapter.js";
import type { AnalyzerWorker } from "../worker_adapter.js";
import { canonicalizePob2XmlForHash, type ExtremeP0Result, sha256Hex } from "./p0_hygiene.js";

export type ExtremePoe2DbTransport = NonNullable<
  Parameters<typeof shareBuildToPoe2Db>[1]
>["transport"];

export interface GenerateExtremeTierExportsParams {
  readonly exportFormats: readonly ExtremeExportFormat[];
  readonly tiers: readonly ExtremeTierResult[];
  readonly tierXmlByTier: ReadonlyMap<ExtremeTierName, string>;
  readonly fallbackXml: string;
  readonly outDir?: string | undefined;
  readonly inlinePayloads?: boolean | undefined;
  readonly offline?: boolean | undefined;
  readonly lang?: Poe2DbPageLang | undefined;
  readonly assetsDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly httpTransport?: ExtremePoe2DbTransport | undefined;
}

const EXTREME_EXPORT_TRUNCATED_HINT = "Pass --full to inline full share codes and .build payloads";

/**
 * Validate requested `--export-format` values upfront, hard-rejecting `poe2db` under
 * `--offline` / `POB2_OFFLINE` with `POE2-INVALID-ARGS` (zero stealth network calls).
 */
export function assertExportFormatsAllowed(
  exportFormats: readonly ExtremeExportFormat[] | undefined,
  offline: boolean | undefined,
): void {
  if (exportFormats === undefined || exportFormats.length === 0) {
    return;
  }
  if (offline === true && exportFormats.includes("poe2db")) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot use '--export-format poe2db' while offline mode is active; poe2db sharing requires an outbound network request. Use 'code' or 'build' for 100% offline export.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
}

export async function generateExtremeTierExports(
  params: GenerateExtremeTierExportsParams,
): Promise<readonly ExtremeTierExportArtifact[]> {
  assertExportFormatsAllowed(params.exportFormats, params.offline);
  if (params.exportFormats.length === 0) {
    return [];
  }
  const wantCode = params.exportFormats.includes("code");
  const wantBuild = params.exportFormats.includes("build");
  const wantPoe2Db = params.exportFormats.includes("poe2db");
  const inlinePayloads = params.inlinePayloads === true;
  const resolvedOutDir =
    params.outDir !== undefined && params.outDir.trim().length > 0
      ? path.resolve(params.outDir)
      : undefined;
  if (resolvedOutDir !== undefined) {
    fs.mkdirSync(resolvedOutDir, { recursive: true });
  }

  const poe2dbCache = new Map<string, { readonly url: string; readonly id: string }>();
  const seenCompactWarnings = new Set<string>();
  let truncatedHintEmitted = false;
  const out: ExtremeTierExportArtifact[] = [];

  for (const tier of params.tiers) {
    const rawTierXml = params.tierXmlByTier.get(tier.tier) ?? params.fallbackXml;
    const safeXml = redactSecretsForXml(rawTierXml);
    const tierCode = xmlToShareCode(safeXml);
    const tierSha256 = sha256Hex(canonicalizePob2XmlForHash(safeXml));
    const warnings: string[] = [];

    let code: string | undefined;
    let codePath: string | undefined;
    let codeBytes: number | undefined;
    if (wantCode) {
      codeBytes = Buffer.byteLength(tierCode, "utf8");
      if (inlinePayloads) {
        code = tierCode;
      }
      if (resolvedOutDir !== undefined) {
        codePath = path.join(resolvedOutDir, `extreme-cand-${tier.tier}.code.txt`);
        fs.writeFileSync(codePath, `${tierCode}\n`, "utf8");
      }
    }

    let buildFilename: string | undefined;
    let buildPath: string | undefined;
    let buildBytes: number | undefined;
    let buildJson: string | undefined;
    if (wantBuild) {
      const exported = exportPob2XmlToBuildPlanner(safeXml, {
        lang: params.lang ?? "en",
        assetsDir: params.assetsDir,
        env: params.env,
      });
      for (const w of exported.warnings) {
        if (inlinePayloads || !seenCompactWarnings.has(w)) {
          seenCompactWarnings.add(w);
          warnings.push(w);
        }
      }
      buildFilename = exported.filename;
      buildBytes = Buffer.byteLength(exported.json, "utf8");
      if (resolvedOutDir !== undefined) {
        buildPath = path.join(resolvedOutDir, `extreme-cand-${tier.tier}.build`);
        fs.writeFileSync(buildPath, exported.json, "utf8");
      }
      if (inlinePayloads) {
        buildJson = exported.json;
      }
    }

    let poe2dbUrl: string | undefined;
    let poe2dbId: string | undefined;
    if (wantPoe2Db) {
      let shared = poe2dbCache.get(tierCode);
      if (shared === undefined) {
        const res = await shareBuildToPoe2Db(tierCode, {
          lang: params.lang ?? "en",
          env: params.env,
          offline: false,
          transport: params.httpTransport,
        });
        shared = { url: res.url, id: res.id };
        poe2dbCache.set(tierCode, shared);
      }
      poe2dbUrl = shared.url;
      poe2dbId = shared.id;
      if (resolvedOutDir !== undefined) {
        fs.writeFileSync(
          path.join(resolvedOutDir, `extreme-cand-${tier.tier}.poe2db.txt`),
          `${poe2dbUrl}\n`,
          "utf8",
        );
      }
    }

    const truncated = !inlinePayloads && (wantCode || wantBuild);
    const includeHint = truncated && !truncatedHintEmitted;
    if (includeHint) {
      truncatedHintEmitted = true;
    }
    out.push({
      tier: tier.tier,
      ...(code !== undefined ? { code } : {}),
      ...(codePath !== undefined ? { codePath } : {}),
      ...(codeBytes !== undefined ? { codeBytes } : {}),
      ...(buildFilename !== undefined ? { buildFilename } : {}),
      ...(buildPath !== undefined ? { buildPath } : {}),
      ...(buildBytes !== undefined ? { buildBytes } : {}),
      ...(buildJson !== undefined ? { buildJson } : {}),
      ...(poe2dbUrl !== undefined ? { poe2dbUrl } : {}),
      ...(poe2dbId !== undefined ? { poe2dbId } : {}),
      sha256: tierSha256,
      ...(truncated ? { truncated: true } : {}),
      ...(includeHint ? { hint: EXTREME_EXPORT_TRUNCATED_HINT } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    });
  }

  return out;
}

const DEFAULT_APPLY_TIER_PRIORITY: Readonly<Record<ExtremeTierName, number>> = {
  balanced: 1,
  endgame: 2,
  budget: 3,
  boss: 4,
};

function selectTierToApply(
  tiers: readonly ExtremeTierResult[],
  requestedTier: ExtremeTierName | undefined,
): ExtremeTierResult | null {
  if (requestedTier !== undefined) {
    const match = tiers.find((t) => t.tier === requestedTier);
    return match !== undefined && match.selectedCandidates.length > 0 ? match : null;
  }
  const surviving = tiers.filter((t) => t.selectedCandidates.length > 0);
  if (surviving.length === 0) {
    return null;
  }
  const sorted = [...surviving].sort((a, b) => {
    if (a.hardFloorsMet !== b.hardFloorsMet) {
      return a.hardFloorsMet ? -1 : 1;
    }
    const scoreA = a.stackedDeltaDpsPct + a.stackedDeltaEhpPct * 0.35;
    const scoreB = b.stackedDeltaDpsPct + b.stackedDeltaEhpPct * 0.35;
    if (Math.abs(scoreB - scoreA) > 1e-6) {
      return scoreB - scoreA;
    }
    return DEFAULT_APPLY_TIER_PRIORITY[a.tier] - DEFAULT_APPLY_TIER_PRIORITY[b.tier];
  });
  return sorted[0] ?? null;
}

/**
 * Commit the chosen surviving tier to the target slot ONLY when explicit `--apply` is set.
 * Runs live `import_code` + post-export verification BEFORE calling `slotHistory.recordCommit`
 * so `pob2 undo` cleanly reverts to the original pre-extreme build on failure or user undo.
 */
export async function applyChosenExtremeTier(params: {
  readonly worker: AnalyzerWorker;
  readonly targetSlot: string;
  readonly p0: ExtremeP0Result;
  readonly tiers: readonly ExtremeTierResult[];
  readonly tierXmlByTier: ReadonlyMap<ExtremeTierName, string>;
  readonly applyTier?: ExtremeTierName | undefined;
}): Promise<{
  readonly applied: ExtremeAppliedResult | null;
  readonly sourceSha256After: string;
  readonly sourceUnmodified: boolean;
  readonly warning?: string | undefined;
}> {
  const chosen = selectTierToApply(params.tiers, params.applyTier);
  if (chosen === null) {
    return {
      applied: null,
      sourceSha256After: params.p0.sourceSha256Before,
      sourceUnmodified: true,
      warning:
        params.applyTier !== undefined
          ? `--apply skipped: requested tier '${params.applyTier}' had no surviving upgrades; source slot '${params.targetSlot}' left untouched.`
          : `--apply skipped: no surviving tier upgrades available; source slot '${params.targetSlot}' left untouched.`,
    };
  }

  const tierXml = params.tierXmlByTier.get(chosen.tier);
  if (tierXml === undefined || tierXml.trim().length === 0) {
    return {
      applied: null,
      sourceSha256After: params.p0.sourceSha256Before,
      sourceUnmodified: true,
      warning: `--apply skipped: missing verified XML for tier '${chosen.tier}'; source slot '${params.targetSlot}' left untouched.`,
    };
  }

  validateBuildXml(tierXml, { expectedGame: "poe2", sourceHint: `extreme_apply_${chosen.tier}` });
  const afterCode = xmlToShareCode(tierXml);

  try {
    await params.worker.call("import_code", { code: afterCode, mode: "replace" }, 30_000);
    const verifiedExport = await exportBuildFromWorker(params.worker, {
      includeXml: true,
      requireWorkerExport: true,
      sourceHint: "extreme_apply_verify",
    });
    const appliedSha256 = sha256Hex(canonicalizePob2XmlForHash(verifiedExport.xml ?? tierXml));
    const committedCode = verifiedExport.code.length > 0 ? verifiedExport.code : afterCode;
    // Commit history ONLY after live engine import & export verification succeed.
    params.worker.slotHistory?.recordCommit(params.p0.baseCode, committedCode);
    return {
      applied: {
        tier: chosen.tier,
        slot: params.targetSlot,
        sha256: appliedSha256,
      },
      sourceSha256After: appliedSha256,
      sourceUnmodified: appliedSha256 === params.p0.sourceSha256Before,
    };
  } catch (err) {
    await params.worker
      .call("import_code", { code: params.p0.baseCode, mode: "replace" }, 30_000)
      .catch(() => null);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      applied: null,
      sourceSha256After: params.p0.sourceSha256Before,
      sourceUnmodified: true,
      warning: `--apply rolled back on '${params.targetSlot}' after import verification failure (${msg.slice(0, 120)}).`,
    };
  }
}
