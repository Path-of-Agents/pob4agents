// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  compareBuilds,
  createBuildSourceResolver,
  diffBuilds,
  ensureCodeAndXml,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { type BridgeClient, normalizeSlotName } from "@pob4agents/lua-bridge";
import type { DaemonRpcHost } from "../types.js";
import { requireBridgePool } from "./engine.js";

export type RunAnalyzerOnSlotFn = <T extends object>(
  host: DaemonRpcHost,
  rawTarget: string | undefined,
  fn: (worker: AnalyzerWorker, client: BridgeClient) => Promise<T>,
) => Promise<Record<string, unknown>>;

function nonBlank(val: string | null | undefined): string | undefined {
  return typeof val === "string" && val.trim().length > 0 ? val : undefined;
}

export function registerCompareDiffRpcHandlers(
  host: DaemonRpcHost,
  runAnalyzerOnSlot: RunAnalyzerOnSlotFn,
): void {
  const buildResolver = (offline?: boolean) =>
    createBuildSourceResolver({
      engineDir: host.engineDir,
      env: host.getEnv(),
      offline,
      platform: host.getPlatform(),
    });

  host.registerRpcHandler("compare", async (params) => {
    const target = normalizeSlotName(nonBlank(params.target));
    const refSource = nonBlank(params.ref_source);
    const refXml = nonBlank(params.ref_xml);
    const refTarget = nonBlank(params.ref_target);
    const normalizeConfig = params.normalize_config === true;
    const includeSlotGaps = params.slot_gaps === true;
    host.requireLoadedSlot(target);
    const offline = params.offline ?? (host.offline ? true : undefined);
    const sourceResolver = buildResolver(offline);
    requireBridgePool(host);

    if (refSource === undefined && refXml === undefined && refTarget !== undefined) {
      const normRef = normalizeSlotName(refTarget);
      if (normRef === target) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Cannot compare build slot '${target}' against itself.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      const refRec = host.requireLoadedSlot(normRef);
      const refCode = refRec.committedCode ?? "";
      const resolvedRefXml = ensureCodeAndXml(refCode).xml;
      return runAnalyzerOnSlot(host, target, (worker) =>
        compareBuilds(worker, {
          refXml: resolvedRefXml,
          sourceResolver,
          engineDir: host.engineDir,
          ...(normalizeConfig ? { normalizeConfig: true } : {}),
          ...(includeSlotGaps ? { includeSlotGaps: true } : {}),
        }),
      );
    }

    return runAnalyzerOnSlot(host, target, (worker) =>
      compareBuilds(worker, {
        refSource,
        refXml,
        sourceResolver,
        engineDir: host.engineDir,
        ...(normalizeConfig ? { normalizeConfig: true } : {}),
        ...(includeSlotGaps ? { includeSlotGaps: true } : {}),
      }),
    );
  });

  host.registerRpcHandler("diff", async (params) => {
    const offline = params.offline ?? (host.offline ? true : undefined);
    return runAnalyzerOnSlot(host, nonBlank(params.target), (worker) =>
      diffBuilds(worker, {
        source: nonBlank(params.source),
        xml: nonBlank(params.xml),
        sourceResolver: buildResolver(offline),
        engineDir: host.engineDir,
      }),
    );
  });
}
