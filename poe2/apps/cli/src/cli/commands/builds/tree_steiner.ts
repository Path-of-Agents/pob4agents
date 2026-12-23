// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import {
  loadOfflineRoutingTree,
  type OfflineRoutingTree,
  resolveOfflineClassAndCap,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, GAME_ID, ownValue } from "@pob4agents/core";
import { TreeSteinerBatchSpecSchema } from "@pob4agents/schema";
import { steinerShortestPath } from "@pob4agents/solvers";
import { parseJsonOrFile } from "../../../assets/data_loader.js";
import { resolveEffectiveAssetsDir } from "../../../assets/ssot_assets.js";
import { callDaemon } from "../../../daemon/index.js";
import { parseSubFlags, resolveTargetSlot } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import { parseIntCsv, parseOfflineGraphDoc } from "./tree_offline.js";
import { formatTreeSteinerBatchMarkdown, formatTreeSteinerMarkdown } from "./tree_route_format.js";
import { buildSceneFromTreeSteiner, fetchLiveTreeContextBestEffort } from "./tree_viz_scenes.js";
import { finalizeTreeCommandViz } from "./tree_viz_store.js";

export function loadTreeForOfflineCmd(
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
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
  });
}

function resolveSteinerFromMeta(
  tree: OfflineRoutingTree,
  rawFrom: string | number | readonly number[] | undefined,
): {
  readonly rootIds: number[];
  readonly className?: string | undefined;
  readonly classId?: number | undefined;
} {
  if (rawFrom === undefined) return { rootIds: [] };
  if (typeof rawFrom === "number") {
    const resolved = resolveOfflineClassAndCap(tree, { classInput: rawFrom });
    return {
      rootIds: resolved.rootIds.slice(),
      className: resolved.className,
      classId: resolved.classId,
    };
  }
  if (typeof rawFrom !== "string") {
    return { rootIds: rawFrom.filter((n): n is number => Number.isInteger(n) && n > 0) };
  }
  const trimmed = rawFrom.trim();
  if (trimmed.length === 0) return { rootIds: [] };
  if (/^\d+(?:\s*,\s*\d+)*$/.test(trimmed)) {
    return { rootIds: parseIntCsv(trimmed, "--from") };
  }
  const resolved = resolveOfflineClassAndCap(tree, { classInput: trimmed });
  return {
    rootIds: [...resolved.rootIds],
    className: resolved.className,
    classId: resolved.classId,
  };
}

function readAddedIds(obj: Readonly<Record<string, unknown>>): number[] {
  const raw = ownValue(obj, "addedNodeIds");
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n));
}

function handleTreeSteinerBatch(
  ctx: CliCommandContext,
  opts: {
    readonly specRaw: string;
    readonly fromRaw: string | undefined;
    readonly forbidNodeIds: readonly number[];
    readonly weaponSetEligibleOnly: boolean;
    readonly emitViz: boolean;
    readonly explicitEngineDir: string | undefined;
  },
): number {
  const rawDoc = parseJsonOrFile(opts.specRaw, ctx.cwd);
  const checked = TreeSteinerBatchSpecSchema.safeParse(rawDoc);
  if (!checked.success) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid tree steiner --spec: ${checked.error.issues[0]?.message ?? "schema mismatch"}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const tree = loadTreeForOfflineCmd(ctx, opts.explicitEngineDir);
  const baseFromMeta = resolveSteinerFromMeta(tree, checked.data.from ?? opts.fromRaw);
  const baseForbid = [...(checked.data.forbid ?? []), ...opts.forbidNodeIds];
  const batchTabs: Array<{
    readonly id: string;
    readonly label: string;
    readonly allocated: readonly number[];
    readonly addedNodeIds: readonly number[];
    readonly targetNodeIds: readonly number[];
  }> = [];
  const results = checked.data.queries.map((q, idx) => {
    const fromMeta = q.from !== undefined ? resolveSteinerFromMeta(tree, q.from) : baseFromMeta;
    const forbid = new Set<number>([...baseForbid, ...(q.forbid ?? [])]);
    const wsOnly =
      q.weaponSetEligible ?? checked.data.weaponSetEligible ?? opts.weaponSetEligibleOnly;
    const st = steinerShortestPath(tree.graph, fromMeta.rootIds, q.targets, undefined, undefined, {
      ...(forbid.size > 0 ? { forbidNodeIds: forbid } : {}),
      ...(wsOnly ? { weaponSetEligibleOnly: true } : {}),
    });
    batchTabs.push({
      id: `query-${idx + 1}`,
      label: q.label ?? `Query #${idx + 1}`,
      allocated: fromMeta.rootIds,
      addedNodeIds: st.addedNodeIds,
      targetNodeIds: q.targets,
    });
    return {
      ...(q.label !== undefined ? { label: q.label } : {}),
      ...st,
    };
  });
  const firstTab = batchTabs[0];
  const { sceneInput, anchorNodeIds } = buildSceneFromTreeSteiner({
    allocated: firstTab?.allocated ?? baseFromMeta.rootIds,
    addedNodeIds: firstTab?.addedNodeIds ?? [],
    targetNodeIds: batchTabs.flatMap((t) => [...t.targetNodeIds]),
    className: baseFromMeta.className,
    classId: baseFromMeta.classId,
    batchTabs,
  });
  const vizOut = finalizeTreeCommandViz(ctx, {
    sourceCommand: "tree steiner",
    sceneInput,
    anchorNodeIds,
    emitViz: opts.emitViz,
    engineDir: opts.explicitEngineDir,
  });
  const payload: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    mode: "steiner-batch",
    treeVersion: tree.treeVersion,
    topologySource: tree.source,
    results,
    ...(vizOut.viz !== undefined ? { viz: vizOut.viz } : {}),
  };
  return emitCommandOutput(
    ctx,
    payload,
    `${formatTreeSteinerBatchMarkdown(results)}${vizOut.markdownSuffix}`,
  );
}

export async function handleTreeSteiner(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      positionals: 1,
      booleans: ["--weapon-set-eligible", "--viz"],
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
  const emitViz = parsed.booleans.get("--viz") === true;
  const graphFile = parsed.strings.get("--graph-file");
  const explicitEngineDir = parsed.strings.get("--engine-dir");

  if (specRaw !== undefined) {
    return handleTreeSteinerBatch(ctx, {
      specRaw,
      fromRaw,
      forbidNodeIds,
      weaponSetEligibleOnly,
      emitViz,
      explicitEngineDir,
    });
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
    const { sceneInput, anchorNodeIds } = buildSceneFromTreeSteiner({
      allocated: alloc,
      addedNodeIds: steiner.addedNodeIds,
      targetNodeIds,
    });
    const vizOut = finalizeTreeCommandViz(ctx, {
      sourceCommand: "tree steiner",
      sceneInput,
      anchorNodeIds,
      emitViz,
      skipBaseMapAnchors: true,
    });
    const payload: Record<string, unknown> = {
      ...steiner,
      game: GAME_ID,
      mode: "steiner",
      topologySource: "offline_graph_file",
      ...(vizOut.viz !== undefined ? { viz: vizOut.viz } : {}),
    };
    return emitCommandOutput(
      ctx,
      payload,
      `${formatTreeSteinerMarkdown(payload)}${vizOut.markdownSuffix}`,
    );
  }

  if (fromRaw !== undefined) {
    const tree = loadTreeForOfflineCmd(ctx, explicitEngineDir);
    const fromMeta = resolveSteinerFromMeta(tree, fromRaw);
    const steiner = steinerShortestPath(
      tree.graph,
      fromMeta.rootIds,
      targetNodeIds,
      undefined,
      undefined,
      {
        ...(forbidNodeIds.length > 0 ? { forbidNodeIds: new Set<number>(forbidNodeIds) } : {}),
        ...(weaponSetEligibleOnly ? { weaponSetEligibleOnly: true } : {}),
      },
    );
    const { sceneInput, anchorNodeIds } = buildSceneFromTreeSteiner({
      allocated: fromMeta.rootIds,
      addedNodeIds: steiner.addedNodeIds,
      targetNodeIds,
      className: fromMeta.className,
      classId: fromMeta.classId,
    });
    const vizOut = finalizeTreeCommandViz(ctx, {
      sourceCommand: "tree steiner",
      sceneInput,
      anchorNodeIds,
      emitViz,
      engineDir: explicitEngineDir,
    });
    const payload: Record<string, unknown> = {
      ...steiner,
      game: GAME_ID,
      mode: "steiner",
      treeVersion: tree.treeVersion,
      topologySource: tree.source,
      ...(vizOut.viz !== undefined ? { viz: vizOut.viz } : {}),
    };
    return emitCommandOutput(
      ctx,
      payload,
      `${formatTreeSteinerMarkdown(payload)}${vizOut.markdownSuffix}`,
    );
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
  const live = await fetchLiveTreeContextBestEffort(ctx, target);
  const { sceneInput, anchorNodeIds } = buildSceneFromTreeSteiner({
    allocated: live?.allocated ?? [],
    addedNodeIds: readAddedIds(res),
    targetNodeIds,
    className: live?.className,
    ascendClassName: live?.ascendClassName,
    classId: live?.classId,
    ascendClassId: live?.ascendClassId,
  });
  const vizOut = finalizeTreeCommandViz(ctx, {
    sourceCommand: "tree steiner",
    targetSlot: target,
    sceneInput,
    anchorNodeIds,
    emitViz,
  });
  const payload: Record<string, unknown> =
    vizOut.viz !== undefined ? { ...res, viz: vizOut.viz } : res;
  return emitCommandOutput(
    ctx,
    payload,
    `${formatTreeSteinerMarkdown(res)}${vizOut.markdownSuffix}`,
  );
}
