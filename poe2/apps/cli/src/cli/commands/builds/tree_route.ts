// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import {
  loadOfflineRoutingTree,
  type OfflineRoutingTree,
  renderSpecXmlSnippet,
  resolveOfflineClassAndCap,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, GAME_ID, isRecord, readStringOr } from "@pob4agents/core";
import {
  type TreeApplySpecEntry,
  TreeRouteSpecInputSchema,
  type TreeRouteStageInput,
  TreeSteinerBatchSpecSchema,
  WEAPON_SET_POINTS_CEILING,
} from "@pob4agents/schema";
import { solveTreeRoute, steinerShortestPath, validateTreeRoute } from "@pob4agents/solvers";
import { parseJsonOrFile } from "../../../assets/data_loader.js";
import { resolveEffectiveAssetsDir } from "../../../assets/ssot_assets.js";
import { callDaemon } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import { parseIntCsv, parseOfflineGraphDoc } from "./tree_offline.js";
import {
  formatTreeRouteMarkdown,
  formatTreeRouteValidationFailureMessage,
  formatTreeSteinerBatchMarkdown,
  formatTreeSteinerMarkdown,
} from "./tree_route_format.js";

function loadTreeForOfflineCmd(
  ctx: CliCommandContext,
  explicitEngineDir: string | undefined,
): OfflineRoutingTree {
  const effectiveAssetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  return loadOfflineRoutingTree({
    assetsDir: effectiveAssetsDir,
    ...(explicitEngineDir !== undefined
      ? { engineDir: path.resolve(ctx.cwd, explicitEngineDir), preferBundled: false }
      : { preferBundled: true }),
    env: ctx.env,
  });
}

function resolveSteinerFromNodes(
  tree: OfflineRoutingTree,
  rawFrom: string | number | readonly number[] | undefined,
): number[] {
  if (rawFrom === undefined) return [];
  if (typeof rawFrom === "number") {
    return resolveOfflineClassAndCap(tree, { classInput: rawFrom }).rootIds.slice();
  }
  if (typeof rawFrom !== "string") {
    return rawFrom.filter((n): n is number => Number.isInteger(n) && n > 0);
  }
  const trimmed = rawFrom.trim();
  if (trimmed.length === 0) return [];
  if (/^\d+(?:\s*,\s*\d+)*$/.test(trimmed)) {
    return parseIntCsv(trimmed, "--from");
  }
  return [...resolveOfflineClassAndCap(tree, { classInput: trimmed }).rootIds];
}

export async function handleTreeSteiner(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      positionals: 1,
      booleans: ["--weapon-set-eligible"],
      strings: [
        "--target",
        "--slot",
        "--targets",
        "--allocated",
        "--from",
        "--forbid",
        "--spec",
        "--graph-file",
        "--engine-dir",
      ],
    },
    "tree steiner",
  );
  const specRaw = parsed.strings.get("--spec");
  const fromRaw = parsed.strings.get("--from");
  const forbidNodeIds = parseIntCsv(parsed.strings.get("--forbid"), "--forbid");
  const weaponSetEligibleOnly = parsed.booleans.get("--weapon-set-eligible") === true;
  const graphFile = parsed.strings.get("--graph-file");
  const explicitEngineDir = parsed.strings.get("--engine-dir");

  if (specRaw !== undefined) {
    const rawDoc = parseJsonOrFile(specRaw, ctx.cwd);
    const checked = TreeSteinerBatchSpecSchema.safeParse(rawDoc);
    if (!checked.success) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid tree steiner --spec: ${checked.error.issues[0]?.message ?? "schema mismatch"}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const tree = loadTreeForOfflineCmd(ctx, explicitEngineDir);
    const baseFrom = resolveSteinerFromNodes(tree, checked.data.from ?? fromRaw);
    const baseForbid = [...(checked.data.forbid ?? []), ...forbidNodeIds];
    const results = checked.data.queries.map((q) => {
      const alloc = q.from !== undefined ? resolveSteinerFromNodes(tree, q.from) : baseFrom;
      const forbid = new Set<number>([...baseForbid, ...(q.forbid ?? [])]);
      const wsOnly = q.weaponSetEligible ?? checked.data.weaponSetEligible ?? weaponSetEligibleOnly;
      const st = steinerShortestPath(tree.graph, alloc, q.targets, undefined, undefined, {
        ...(forbid.size > 0 ? { forbidNodeIds: forbid } : {}),
        ...(wsOnly ? { weaponSetEligibleOnly: true } : {}),
      });
      return {
        ...(q.label !== undefined ? { label: q.label } : {}),
        ...st,
      };
    });
    const payload = {
      ok: true,
      game: GAME_ID,
      mode: "steiner-batch",
      treeVersion: tree.treeVersion,
      topologySource: tree.source,
      results,
    };
    return emitCommandOutput(ctx, payload, formatTreeSteinerBatchMarkdown(results));
  }

  const targetNodeIds = parseIntCsv(
    parsed.strings.get("--targets") ?? parsed.positionals[0],
    "--targets",
  );
  if (targetNodeIds.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "tree steiner requires --targets <id1,id2,...> or --spec <json|@file>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  if (graphFile !== undefined) {
    const doc = parseOfflineGraphDoc(parseJsonOrFile(graphFile, ctx.cwd));
    const overrideAlloc = parseIntCsv(parsed.strings.get("--allocated"), "--allocated");
    const alloc = overrideAlloc.length > 0 ? overrideAlloc : doc.allocatedIds;
    const steiner = steinerShortestPath(doc.graph, alloc, targetNodeIds, undefined, undefined, {
      ...(forbidNodeIds.length > 0 ? { forbidNodeIds: new Set<number>(forbidNodeIds) } : {}),
      ...(weaponSetEligibleOnly ? { weaponSetEligibleOnly: true } : {}),
    });
    const payload = {
      ...steiner,
      game: GAME_ID,
      mode: "steiner",
      topologySource: "offline_graph_file",
    };
    return emitCommandOutput(ctx, payload, formatTreeSteinerMarkdown(payload));
  }

  if (fromRaw !== undefined) {
    const tree = loadTreeForOfflineCmd(ctx, explicitEngineDir);
    const alloc = resolveSteinerFromNodes(tree, fromRaw);
    const steiner = steinerShortestPath(tree.graph, alloc, targetNodeIds, undefined, undefined, {
      ...(forbidNodeIds.length > 0 ? { forbidNodeIds: new Set<number>(forbidNodeIds) } : {}),
      ...(weaponSetEligibleOnly ? { weaponSetEligibleOnly: true } : {}),
    });
    const payload = {
      ...steiner,
      game: GAME_ID,
      mode: "steiner",
      treeVersion: tree.treeVersion,
      topologySource: tree.source,
    };
    return emitCommandOutput(ctx, payload, formatTreeSteinerMarkdown(payload));
  }

  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const res = await callDaemon(
    "tree_optimize",
    {
      mode: "steiner",
      target,
      targetNodeIds,
      ...(forbidNodeIds.length > 0 ? { forbidNodeIds } : {}),
      ...(weaponSetEligibleOnly ? { weaponSetEligibleOnly: true } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(ctx, res, formatTreeSteinerMarkdown(res));
}

function executeSingleRouteStage(
  tree: OfflineRoutingTree,
  stage: TreeRouteStageInput,
  includeXmlSnippet: boolean,
): { readonly payload: Record<string, unknown>; readonly applySpec: TreeApplySpecEntry } {
  const resolved = resolveOfflineClassAndCap(tree, {
    classInput: stage.class,
    ascendancyInput: stage.ascendancy,
    fromIds: stage.from,
    sharedIds: stage.shared,
    ws3Ids: stage.ws3,
    explicitWsCap: stage.wsCap,
  });
  if (resolved.rootIds.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "tree route requires --class <name|id>, --ascendancy <name>, --from <ids>, or --live.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  if (stage.validate === true) {
    const proposedShared = [...new Set([...resolved.rootIds, ...(stage.shared ?? [])])].sort(
      (a, b) => a - b,
    );
    const ws1 = [...new Set(stage.ws1 ?? [])].sort((a, b) => a - b);
    const ws2 = [...new Set(stage.ws2 ?? [])].sort((a, b) => a - b);
    const ws3 = [...new Set(stage.ws3 ?? [])].sort((a, b) => a - b);
    const validation = validateTreeRoute({
      graph: tree.graph,
      rootIds: resolved.rootIds,
      ascendancyName: resolved.ascendancyName,
      ascendancyRootIds: resolved.ascendancyRootIds,
      shared: proposedShared,
      ws1,
      ws2,
      ws3,
      forbidNodeIds: stage.forbid,
      wsCap: resolved.wsCap,
    });
    const applySpec: TreeApplySpecEntry = {
      ...(stage.title !== undefined ? { title: stage.title } : {}),
      ...(resolved.classId !== undefined ? { classId: resolved.classId } : {}),
      ...(resolved.ascendClassId !== undefined ? { ascendClassId: resolved.ascendClassId } : {}),
      ...(resolved.ascendancyInternalId !== undefined
        ? { ascendancyInternalId: resolved.ascendancyInternalId }
        : {}),
      treeVersion: tree.treeVersion,
      shared: proposedShared,
      ws1,
      ws2,
      ws3,
    };
    const sharedPoints = proposedShared.filter((id) => {
      const nd = tree.graph.nodes.get(id);
      return (
        nd !== undefined &&
        !nd.isClassStart &&
        !nd.isAscendancyStart &&
        !nd.isAscendancy &&
        nd.isMultipleChoiceOption !== true &&
        nd.isFreeAllocate !== true
      );
    }).length;
    const ascendancyPoints = proposedShared.filter((id) => {
      const nd = tree.graph.nodes.get(id);
      return (
        nd?.isAscendancy === true &&
        !nd.isAscendancyStart &&
        nd.isMultipleChoiceOption !== true &&
        nd.isFreeAllocate !== true
      );
    }).length;
    return {
      applySpec,
      payload: {
        ...(stage.title !== undefined ? { title: stage.title } : {}),
        ok: validation.valid,
        validatedOnly: true,
        shared: proposedShared,
        ws1,
        ws2,
        ws3,
        points: {
          sharedPoints,
          ascendancyPoints,
          ws1Points: ws1.length,
          ws2Points: ws2.length,
          ws3Points: ws3.length,
          totalPassivePoints: sharedPoints + Math.max(ws1.length, ws2.length, ws3.length),
          wsCap: resolved.wsCap,
          weaponSetCount: resolved.weaponSetCount,
        },
        unknownNodeIds: validation.unknownNodeIds,
        conflicts: validation.conflicts,
        ineligible: validation.ineligible,
        overCap: validation.overCap,
        validation,
        ...(includeXmlSnippet ? { xmlSnippet: renderSpecXmlSnippet(applySpec) } : {}),
        ...(resolved.warnings.length > 0 ? { warnings: resolved.warnings } : {}),
      },
    };
  }

  const solved = solveTreeRoute({
    graph: tree.graph,
    rootIds: resolved.rootIds,
    ascendancyName: resolved.ascendancyName,
    ascendancyRootIds: resolved.ascendancyRootIds,
    sharedTargets: stage.shared ?? [],
    ws1Targets: stage.ws1,
    ws2Targets: stage.ws2,
    ws3Targets: stage.ws3,
    forbidNodeIds: stage.forbid,
    wsCap: resolved.wsCap,
    autoPromoteBridges: stage.autoPromoteBridges,
  });
  const applySpec: TreeApplySpecEntry = {
    ...(stage.title !== undefined ? { title: stage.title } : {}),
    ...(resolved.classId !== undefined ? { classId: resolved.classId } : {}),
    ...(resolved.ascendClassId !== undefined ? { ascendClassId: resolved.ascendClassId } : {}),
    ...(resolved.ascendancyInternalId !== undefined
      ? { ascendancyInternalId: resolved.ascendancyInternalId }
      : {}),
    treeVersion: tree.treeVersion,
    shared: solved.shared,
    ws1: solved.ws1,
    ws2: solved.ws2,
    ws3: solved.ws3,
  };
  return {
    applySpec,
    payload: {
      ...(stage.title !== undefined ? { title: stage.title } : {}),
      ...solved,
      ...(includeXmlSnippet ? { xmlSnippet: renderSpecXmlSnippet(applySpec) } : {}),
      ...(resolved.warnings.length > 0 ? { warnings: resolved.warnings } : {}),
    },
  };
}

function mergeRouteStageDefaults(
  base: TreeRouteStageInput,
  defaults: {
    readonly title?: string | undefined;
    readonly class?: string | number | undefined;
    readonly ascendancy?: string | undefined;
    readonly from?: readonly number[] | undefined;
    readonly forbid?: readonly number[] | undefined;
    readonly wsCap?: number | undefined;
    readonly autoPromoteBridges?: boolean | undefined;
    readonly validate?: boolean | undefined;
  },
): TreeRouteStageInput {
  const title = base.title ?? defaults.title;
  const cls = base.class ?? defaults.class;
  const asc = base.ascendancy ?? defaults.ascendancy;
  const from = base.from ?? defaults.from;
  const mergedForbid = [...(defaults.forbid ?? []), ...(base.forbid ?? [])];
  const wsCap = base.wsCap ?? defaults.wsCap;
  const autoPromote = base.autoPromoteBridges ?? defaults.autoPromoteBridges;
  const validate = base.validate ?? defaults.validate;
  return {
    ...(title !== undefined ? { title } : {}),
    ...(cls !== undefined ? { class: cls } : {}),
    ...(asc !== undefined ? { ascendancy: asc } : {}),
    ...(from !== undefined && from.length > 0 ? { from } : {}),
    ...(base.shared !== undefined ? { shared: base.shared } : {}),
    ...(base.ws1 !== undefined ? { ws1: base.ws1 } : {}),
    ...(base.ws2 !== undefined ? { ws2: base.ws2 } : {}),
    ...(base.ws3 !== undefined ? { ws3: base.ws3 } : {}),
    ...(mergedForbid.length > 0 ? { forbid: mergedForbid } : {}),
    ...(wsCap !== undefined ? { wsCap } : {}),
    ...(autoPromote !== undefined ? { autoPromoteBridges: autoPromote } : {}),
    ...(validate !== undefined ? { validate } : {}),
  };
}

function resolveRouteStagesFromArgs(params: {
  readonly parsed: ReturnType<typeof parseSubFlags>;
  readonly cwd: string;
  readonly explicitWsCap: number | undefined;
  readonly liveClass: string | undefined;
  readonly liveAsc: string | undefined;
  readonly liveFrom: readonly number[] | undefined;
}): {
  readonly stages: TreeRouteStageInput[];
  readonly isBatch: boolean;
  readonly specActiveSpec?: number | undefined;
} {
  const { parsed, cwd, explicitWsCap, liveClass, liveAsc, liveFrom } = params;
  const cliFromIds = parseIntCsv(parsed.strings.get("--from"), "--from");
  const cliForbidIds = parseIntCsv(parsed.strings.get("--forbid"), "--forbid");
  const effectiveFromDefault = cliFromIds.length > 0 ? cliFromIds : liveFrom;
  const specRaw = parsed.strings.get("--spec");
  if (specRaw !== undefined) {
    const rawDoc = parseJsonOrFile(specRaw, cwd);
    const checked = TreeRouteSpecInputSchema.safeParse(rawDoc);
    if (!checked.success) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid tree route --spec: ${checked.error.issues[0]?.message ?? "schema mismatch"}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const doc = checked.data;
    const cliAutoPromote = parsed.booleans.get("--auto-promote-bridges") === true;
    const cliValidate = parsed.booleans.get("--validate") === true;
    if ("stages" in doc) {
      return {
        isBatch: true,
        ...(doc.activeSpec !== undefined ? { specActiveSpec: doc.activeSpec } : {}),
        stages: doc.stages.map((st) =>
          mergeRouteStageDefaults(st, {
            class: doc.class ?? parsed.strings.get("--class") ?? liveClass,
            ascendancy: doc.ascendancy ?? parsed.strings.get("--ascendancy") ?? liveAsc,
            from: effectiveFromDefault,
            forbid: doc.forbid ?? (cliForbidIds.length > 0 ? cliForbidIds : undefined),
            wsCap: doc.wsCap ?? explicitWsCap,
            autoPromoteBridges: doc.autoPromoteBridges ?? cliAutoPromote,
            validate: doc.validate ?? cliValidate,
          }),
        ),
      };
    }
    return {
      isBatch: false,
      stages: [
        mergeRouteStageDefaults(doc, {
          title: parsed.strings.get("--spec-title"),
          class: parsed.strings.get("--class") ?? liveClass,
          ascendancy: parsed.strings.get("--ascendancy") ?? liveAsc,
          from: effectiveFromDefault,
          forbid: cliForbidIds.length > 0 ? cliForbidIds : undefined,
          wsCap: explicitWsCap,
          autoPromoteBridges: cliAutoPromote,
          validate: cliValidate,
        }),
      ],
    };
  }
  const sharedIds = parseIntCsv(parsed.strings.get("--shared"), "--shared");
  const ws1Ids = parseIntCsv(parsed.strings.get("--ws1"), "--ws1");
  const ws2Ids = parseIntCsv(parsed.strings.get("--ws2"), "--ws2");
  const ws3Ids = parseIntCsv(parsed.strings.get("--ws3"), "--ws3");
  return {
    isBatch: false,
    stages: [
      mergeRouteStageDefaults(
        {
          ...(sharedIds.length > 0 ? { shared: sharedIds } : {}),
          ...(ws1Ids.length > 0 ? { ws1: ws1Ids } : {}),
          ...(ws2Ids.length > 0 ? { ws2: ws2Ids } : {}),
          ...(ws3Ids.length > 0 ? { ws3: ws3Ids } : {}),
        },
        {
          title: parsed.strings.get("--spec-title"),
          class: parsed.strings.get("--class") ?? liveClass,
          ascendancy: parsed.strings.get("--ascendancy") ?? liveAsc,
          from: effectiveFromDefault,
          forbid: cliForbidIds,
          wsCap: explicitWsCap,
          autoPromoteBridges: parsed.booleans.get("--auto-promote-bridges") === true,
          validate: parsed.booleans.get("--validate") === true,
        },
      ),
    ],
  };
}

export async function handleTreeRoute(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: [
        "--validate",
        "--auto-promote-bridges",
        "--xml-snippet",
        "--live",
        "--apply",
        "--commit",
        "--create-spec",
        "--force",
      ],
      strings: [
        "--class",
        "--ascendancy",
        "--from",
        "--shared",
        "--ws1",
        "--ws2",
        "--ws3",
        "--forbid",
        "--ws-cap",
        "--spec",
        "--target",
        "--slot",
        "--spec-title",
        "--spec-index",
        "--active-spec",
        "--engine-dir",
      ],
    },
    "tree route",
  );

  const explicitEngineDir = parsed.strings.get("--engine-dir");
  const tree = loadTreeForOfflineCmd(ctx, explicitEngineDir);
  const includeXml = parsed.booleans.get("--xml-snippet") === true;
  const doApply =
    parsed.booleans.get("--apply") === true || parsed.booleans.get("--commit") === true;
  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const explicitWsCap = parseIntFlag(parsed.strings.get("--ws-cap"), "--ws-cap", {
    min: 0,
    max: WEAPON_SET_POINTS_CEILING,
  });

  let liveFrom: number[] | undefined;
  let liveClass: string | undefined;
  let liveAsc: string | undefined;
  if (parsed.booleans.get("--live") === true) {
    const liveRes = await callDaemon(
      "tree",
      { target },
      { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
    );
    if (Array.isArray(liveRes.allocatedNodes)) {
      liveFrom = liveRes.allocatedNodes
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
        .map((n) => Math.trunc(n));
    }
    const cls = readStringOr(liveRes, "className").trim();
    if (cls.length > 0 && cls.toLowerCase() !== "none") {
      liveClass = cls;
    }
    const asc = readStringOr(liveRes, "ascendClassName").trim();
    if (asc.length > 0 && asc.toLowerCase() !== "none") {
      liveAsc = asc;
    }
  }

  const { stages, isBatch, specActiveSpec } = resolveRouteStagesFromArgs({
    parsed,
    cwd: ctx.cwd,
    explicitWsCap,
    liveClass,
    liveAsc,
    liveFrom,
  });

  const results = stages.map((st) => executeSingleRouteStage(tree, st, includeXml));
  const allOk = results.every((r) => r.payload.ok === true);

  let applyResult: Record<string, unknown> | undefined;
  if (doApply) {
    if (!allOk && parsed.booleans.get("--force") !== true) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Refusing --apply because routed/validated tree has unresolved issues (fix conflicts/unreachable/over-cap or pass --force).",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const specIndex = parseIntFlag(parsed.strings.get("--spec-index"), "--spec-index", { min: 1 });
    if (specIndex !== undefined && stages.length > 1) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot combine --spec-index with multi-stage --spec batch apply (match specs by title or omit --spec-index).",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const cliActiveSpec = parseIntFlag(parsed.strings.get("--active-spec"), "--active-spec", {
      min: 1,
    });
    const activeSpec = cliActiveSpec ?? specActiveSpec;
    applyResult = await callDaemon(
      "tree_apply",
      {
        target,
        specs: results.map((r) => r.applySpec),
        ...(specIndex !== undefined ? { specIndex } : {}),
        ...(activeSpec !== undefined ? { activeSpec } : {}),
        ...(parsed.booleans.get("--create-spec") === true ? { createSpec: true } : {}),
        ...(explicitWsCap !== undefined ? { wsCap: explicitWsCap } : {}),
        ...(explicitEngineDir !== undefined ? { useEngineTree: true } : {}),
        ...(parsed.booleans.get("--force") === true ? { force: true } : {}),
        ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
        apply: true,
      },
      {
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
        timeoutMs: 60_000,
      },
    );
  }

  const out: Record<string, unknown> = isBatch
    ? {
        ok: allOk,
        game: GAME_ID,
        mode: "route-batch",
        treeVersion: tree.treeVersion,
        topologySource: tree.source,
        stages: results.map((r) => r.payload),
        ...(applyResult !== undefined ? { applyResult } : {}),
      }
    : {
        game: GAME_ID,
        mode: "route",
        treeVersion: tree.treeVersion,
        topologySource: tree.source,
        ...(isRecord(results[0]?.payload) ? results[0].payload : { ok: false }),
        ...(applyResult !== undefined ? { applyResult } : {}),
      };

  const anyValidateFailed = stages.some(
    (st, idx) => st.validate === true && results[idx]?.payload.ok !== true,
  );
  if (anyValidateFailed) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      formatTreeRouteValidationFailureMessage(out),
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: formatTreeRouteMarkdown(out),
        details: out,
      },
    );
  }

  return emitCommandOutput(ctx, out, formatTreeRouteMarkdown(out));
}
