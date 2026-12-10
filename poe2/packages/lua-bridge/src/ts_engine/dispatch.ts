// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalNumber,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import type { TsEvaluateMainSkill, TsModQuery, TsModQueryType } from "../bridge/methods.js";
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
  const baselineRaw = ownValue(stats, statKey);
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

const ALLOWED_MOD_QUERY_TYPES: ReadonlySet<TsModQueryType> = new Set([
  "BASE",
  "INC",
  "MORE",
  "FLAG",
  "OVERRIDE",
  "LIST",
  "SUM",
  "MAX",
  "MIN",
  "TABULATE",
]);

function badTsEvalArgs(message: string): AppError {
  return new AppError("POE2-INVALID-ARGS", "InvalidArgs", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
  });
}

function parseModQueryType(raw: unknown): TsModQueryType | undefined {
  if (typeof raw !== "string") return undefined;
  for (const candidate of ALLOWED_MOD_QUERY_TYPES) {
    if (candidate === raw) return candidate;
  }
  return undefined;
}

function validatePositiveIntField(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  label: string,
  required: boolean,
): number | undefined {
  const raw = ownValue(obj, key);
  if (raw === undefined) {
    if (required) throw badTsEvalArgs(`${label} requires positive integer '${key}'.`);
    return undefined;
  }
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    throw badTsEvalArgs(`${label}.${key} must be a positive integer.`);
  }
  return raw;
}

function validateMainSkillParam(raw: unknown): TsEvaluateMainSkill {
  if (!isRecord(raw)) {
    throw badTsEvalArgs("ts_evaluate.mainSkill must be an object.");
  }
  const group = validatePositiveIntField(raw, "group", "ts_evaluate.mainSkill", true);
  if (group === undefined) {
    throw badTsEvalArgs("ts_evaluate.mainSkill requires positive integer 'group'.");
  }
  const skill = validatePositiveIntField(raw, "skill", "ts_evaluate.mainSkill", false);
  const part = validatePositiveIntField(raw, "part", "ts_evaluate.mainSkill", false);
  return {
    group,
    ...(skill !== undefined ? { skill } : {}),
    ...(part !== undefined ? { part } : {}),
  };
}

function validateModQueriesParam(raw: unknown): readonly TsModQuery[] {
  if (!isUnknownArray(raw)) {
    throw badTsEvalArgs("ts_evaluate.modQueries must be an array.");
  }
  const out: TsModQuery[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      throw badTsEvalArgs("Each ts_evaluate.modQueries entry must be an object.");
    }
    const qType = parseModQueryType(ownValue(entry, "type"));
    if (qType === undefined) {
      throw badTsEvalArgs(
        `Invalid ts_evaluate.modQueries[].type '${echoArg(String(ownValue(entry, "type") ?? ""))}'.`,
      );
    }
    const nameRaw = ownValue(entry, "name");
    const namesRaw = ownValue(entry, "names");
    const name = typeof nameRaw === "string" && nameRaw.length > 0 ? nameRaw : undefined;
    let names: readonly string[] | undefined;
    if (namesRaw !== undefined) {
      if (
        !isUnknownArray(namesRaw) ||
        namesRaw.length === 0 ||
        !namesRaw.every((n): n is string => typeof n === "string" && n.length > 0)
      ) {
        throw badTsEvalArgs("ts_evaluate.modQueries[].names must be a non-empty string array.");
      }
      names = namesRaw;
    }
    if (name === undefined && names === undefined) {
      throw badTsEvalArgs("ts_evaluate.modQueries[] requires 'name' or 'names'.");
    }
    const flagsRaw = ownValue(entry, "flags");
    const kwFlagsRaw = ownValue(entry, "keywordFlags");
    const sourceRaw = ownValue(entry, "source");
    if (flagsRaw !== undefined && (typeof flagsRaw !== "number" || !Number.isFinite(flagsRaw))) {
      throw badTsEvalArgs("ts_evaluate.modQueries[].flags must be a finite number.");
    }
    if (
      kwFlagsRaw !== undefined &&
      (typeof kwFlagsRaw !== "number" || !Number.isFinite(kwFlagsRaw))
    ) {
      throw badTsEvalArgs("ts_evaluate.modQueries[].keywordFlags must be a finite number.");
    }
    if (sourceRaw !== undefined && typeof sourceRaw !== "string") {
      throw badTsEvalArgs("ts_evaluate.modQueries[].source must be a string.");
    }
    out.push({
      type: qType,
      ...(name !== undefined ? { name } : {}),
      ...(names !== undefined ? { names } : {}),
      ...(flagsRaw !== undefined ? { flags: flagsRaw } : {}),
      ...(kwFlagsRaw !== undefined ? { keywordFlags: kwFlagsRaw } : {}),
      ...(sourceRaw !== undefined ? { source: sourceRaw } : {}),
    });
  }
  return out;
}

async function handleTsEvaluate(
  host: TsReadDispatchHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const modeRaw = ownValue(params, "mode");
  let mode: "MAIN" | "CALCS" = "MAIN";
  if (modeRaw !== undefined) {
    if (modeRaw !== "MAIN" && modeRaw !== "CALCS") {
      throw badTsEvalArgs(
        `ts_evaluate.mode must be 'MAIN' or 'CALCS', got '${echoArg(String(modeRaw))}'.`,
      );
    }
    mode = modeRaw;
  }

  const stageRaw = ownValue(params, "stage");
  let stage: "perform" | "final" = "final";
  if (stageRaw !== undefined) {
    if (stageRaw !== "perform" && stageRaw !== "final") {
      throw badTsEvalArgs(
        `ts_evaluate.stage must be 'perform' or 'final', got '${echoArg(String(stageRaw))}'.`,
      );
    }
    stage = stageRaw;
  }

  const partialRaw = ownValue(params, "partial");
  if (partialRaw !== undefined && typeof partialRaw !== "boolean") {
    throw badTsEvalArgs("ts_evaluate.partial must be a boolean.");
  }
  const breakdownsRaw = ownValue(params, "breakdowns");
  if (breakdownsRaw !== undefined && typeof breakdownsRaw !== "boolean") {
    throw badTsEvalArgs("ts_evaluate.breakdowns must be a boolean.");
  }

  const opts: Record<string, unknown> = {
    mode,
    stage,
    partial: partialRaw ?? true,
  };
  if (breakdownsRaw === true) {
    opts.breakdowns = true;
  }
  const modQueriesRaw = ownValue(params, "modQueries");
  if (modQueriesRaw !== undefined) {
    opts.modQueries = validateModQueriesParam(modQueriesRaw);
  }
  const mainSkillRaw = ownValue(params, "mainSkill");
  if (mainSkillRaw !== undefined) {
    opts.mainSkill = validateMainSkillParam(mainSkillRaw);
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
