// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  isRecord,
  isUnknownArray,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import {
  extractEvaluateNotPorted,
  mapBuildViewToBuildInfo,
  mapBuildViewToConfig,
  mapBuildViewToItems,
  mapBuildViewToSkills,
  mapBuildViewToTreeState,
  mapCalcWarningsToStrings,
  mapEvaluateOutputToStats,
  mapNodePowerToBridgeResult,
  mapTreeViewToTopology,
  mapUnparsedLinesToRedTextProbe,
} from "./mappers.js";

export interface TsBuildSnapshotView {
  readonly handle: string;
  readonly gameVersion: string;
  readonly unparsedLines: readonly unknown[];
  readonly beyondUpstream: readonly unknown[];
  readonly rawItemsBySlot: ReadonlyMap<string, string>;
  readonly notesText: string;
}

export interface TsReadDispatchHost {
  requireActive(): TsBuildSnapshotView;
  getActiveView(): Promise<Record<string, unknown>>;
  getActiveEvaluate(options?: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>>;
  getTreeForVersion(gameVersion: string, treeVersion?: string): Promise<Record<string, unknown>>;
  invokeUpstream(
    method: string,
    params: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>>;
}

async function handleNodePower(
  host: TsReadDispatchHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const cur = host.requireActive();
  const evalRes = await host.getActiveEvaluate();
  const stats = mapEvaluateOutputToStats(isRecord(evalRes.output) ? evalRes.output : {});
  const fullDps = typeof stats.FullDPS === "number" ? stats.FullDPS : 0;
  const statKey = readOptionalString(params, "stat") ?? (fullDps > 0 ? "FullDPS" : "CombinedDPS");
  const limit = readOptionalNumber(params, "limit") ?? 50;
  const npRes = await host.invokeUpstream("nodePower", {
    build: cur.handle,
    keys: [statKey],
    limit,
  });
  const view = await host.getActiveView();
  const treeView = await host
    .getTreeForVersion(cur.gameVersion, readOptionalString(view, "treeVersion"))
    .catch(() => null);
  const baselineRaw = stats[statKey];
  const baselineVal = typeof baselineRaw === "number" ? baselineRaw : undefined;
  return mapNodePowerToBridgeResult(npRes, view, treeView, statKey, baselineVal);
}

async function handleTsDiff(
  host: TsReadDispatchHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const cur = host.requireActive();
  const targetXml = readOptionalString(params, "targetXml")?.trim();
  const targetCode = readOptionalString(params, "targetCode")?.trim();
  if (!targetXml && !targetCode) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "ts_diff requires 'targetCode' or 'targetXml'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const source =
    targetXml !== undefined && targetXml.length > 0
      ? { format: "xml", xml: targetXml }
      : { format: "code", code: targetCode ?? "" };
  const imp = await host.invokeUpstream("importBuild", { source });
  const targetHandle = readStringOr(imp, "build");
  try {
    const keys = isUnknownArray(params.keys)
      ? params.keys.filter((k): k is string => typeof k === "string" && k.length > 0)
      : undefined;
    const diffRes = await host.invokeUpstream("diff", {
      from: cur.handle,
      to: targetHandle,
      ...(keys !== undefined && keys.length > 0 ? { keys } : {}),
    });
    return { ok: true, ...diffRes };
  } finally {
    await host.invokeUpstream("closeBuild", { build: targetHandle }).catch(() => ({}));
  }
}

async function handleTsEvaluate(
  host: TsReadDispatchHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const opts: Record<string, unknown> = {
    mode: readOptionalString(params, "mode") ?? "MAIN",
    stage: readOptionalString(params, "stage") ?? "final",
    partial: readOptionalBoolean(params, "partial") ?? true,
  };
  if (readOptionalBoolean(params, "breakdowns") === true) {
    opts.breakdowns = true;
  }
  if (isUnknownArray(params.modQueries)) {
    opts.modQueries = params.modQueries;
  }
  if (isRecord(params.mainSkill)) {
    opts.mainSkill = params.mainSkill;
  }
  const res = await host.getActiveEvaluate(opts);
  return { ok: true, ...res };
}

export async function dispatchTsReadMethod(
  host: TsReadDispatchHost,
  method: string,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown> | null> {
  switch (method) {
    case "get_stats": {
      const evalRes = await host.getActiveEvaluate();
      const stats = mapEvaluateOutputToStats(isRecord(evalRes.output) ? evalRes.output : {});
      const notPorted = extractEvaluateNotPorted(evalRes);
      return {
        ok: true,
        stats,
        stage: readStringOr(evalRes, "stage") || "final",
        ...(notPorted !== undefined ? { notPorted } : {}),
        ...(isRecord(evalRes.mainSkill) ? { mainSkill: evalRes.mainSkill } : {}),
      };
    }
    case "get_sidebar": {
      const evalRes = await host.getActiveEvaluate();
      const warnings = mapCalcWarningsToStrings(evalRes.warnings);
      const notPorted = extractEvaluateNotPorted(evalRes);
      if (notPorted !== undefined) {
        warnings.push(
          `[ts-engine-not-ported] Evaluation stopped at stage=${readStringOr(evalRes, "stage")} (${JSON.stringify(notPorted)}).`,
        );
      }
      return { ok: true, warnings };
    }
    case "get_build_info":
    case "get_build_header":
      return mapBuildViewToBuildInfo(await host.getActiveView());
    case "get_notes":
      return { ok: true, text: host.requireActive().notesText };
    case "list_items": {
      const cur = host.requireActive();
      return mapBuildViewToItems(await host.getActiveView(), cur.rawItemsBySlot).payload;
    }
    case "item_raw": {
      const cur = host.requireActive();
      const idNum = readOptionalNumber(params, "id");
      const mapped = mapBuildViewToItems(await host.getActiveView(), cur.rawItemsBySlot);
      const raw = idNum !== undefined ? (mapped.rawByItemId.get(Math.trunc(idNum)) ?? "") : "";
      return { ok: true, id: idNum ?? 0, raw };
    }
    case "list_skills":
      return mapBuildViewToSkills(await host.getActiveView());
    case "list_config":
      return mapBuildViewToConfig(await host.getActiveView());
    case "select_best_main_skill": {
      const view = await host.getActiveView();
      const skills = isRecord(view.skills) ? view.skills : {};
      const main = isRecord(skills.mainSkill) ? skills.mainSkill : {};
      return { ok: true, changed: false, mainSocketGroup: readOptionalNumber(main, "group") ?? 1 };
    }
    case "get_tree_state":
      return mapBuildViewToTreeState(await host.getActiveView());
    case "get_tree_topology":
    case "tree_data": {
      const cur = host.requireActive();
      const view = await host.getActiveView();
      const treeVer =
        readOptionalString(params, "version") ?? readOptionalString(view, "treeVersion");
      return mapTreeViewToTopology(await host.getTreeForVersion(cur.gameVersion, treeVer));
    }
    case "red_text_probe": {
      const cur = host.requireActive();
      return mapUnparsedLinesToRedTextProbe(
        cur.unparsedLines,
        await host.getActiveView(),
        cur.beyondUpstream,
      );
    }
    case "node_power":
      return handleNodePower(host, params);
    case "ts_evaluate":
      return handleTsEvaluate(host, params);
    case "ts_diff":
      return handleTsDiff(host, params);
    default:
      return null;
  }
}
