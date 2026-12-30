// SPDX-License-Identifier: GPL-3.0-only
import {
  buildTreeScene,
  renderTreeSceneHtml,
  renderTreeSceneSvg,
  type TreeJewelOverlayInput,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, echoPath, GAME_ID } from "@pob4agents/core";
import { atomicWriteText } from "@pob4agents/platform";
import { hasRunningDaemon } from "../../../daemon/index.js";
import { parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { BrowserOpenResult, CliCommandContext } from "../../types.js";
import { parseIntCsv } from "./tree_offline.js";
import {
  collectAnchorCandidates,
  formatTreeViewMarkdown,
  normalizeOptionalPathFlags,
  parseJewelOverlaySpec,
  resolveClassIdentity,
} from "./tree_view_args.js";
import {
  baseFieldsFromLive,
  buildLiveTimelessOverlays,
  fetchLiveTreeContextBestEffort,
  resolveLiveTimelessOverlay,
} from "./tree_viz_live_context.js";
import {
  ALLOWED_HTML_EXTENSIONS,
  ALLOWED_SVG_EXTENSIONS,
  openTargetInBrowser,
  resolvePoe2DbLinkForScene,
  type TreeViewPoe2DbOutput,
  validateSafeVizFilePath,
} from "./tree_viz_open.js";
import {
  loadBaseMapForCli,
  loadLastTreeScene,
  resolveDefaultTreeVizOutPath,
  resolveLastTreeScenePath,
  resolveOrderedAnchors,
  type SerializableTreeSceneInput,
  toTreeSceneInput,
} from "./tree_viz_store.js";

interface ResolvedViewSource {
  readonly sceneInput: SerializableTreeSceneInput;
  readonly source: string;
  readonly allowOnlineFullBuild: boolean;
  readonly savedTargetSlot?: string | undefined;
}

async function resolveTreeViewSceneInput(
  ctx: CliCommandContext,
  opts: {
    readonly explicitLast: boolean;
    readonly wantDiff: boolean;
    readonly explicitNodes: readonly number[];
    readonly parsedJewels: readonly TreeJewelOverlayInput[];
    readonly explicitClass?: string | undefined;
    readonly explicitAsc?: string | undefined;
    readonly explicitTitle?: string | undefined;
    readonly engineDir?: string | undefined;
    readonly targetSlot: string;
    readonly explicitTarget: boolean;
  },
): Promise<ResolvedViewSource> {
  let source = "last_tree_scene";
  let sceneInput: SerializableTreeSceneInput;
  let allowOnlineFullBuild = false;
  let savedTargetSlot: string | undefined;

  if (opts.explicitLast) {
    const savedDoc = loadLastTreeScene(ctx.runtimeDir);
    if (savedDoc === null) {
      throw new AppError(
        "POE2-NO-BUILD",
        "InvalidArgs",
        `No saved tree scene found at '${echoPath(resolveLastTreeScenePath(ctx.runtimeDir))}'.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: "Run 'pob2 tree plan|prune|jewel-radar|route|steiner' first, or pass '--nodes <csv>' / '--jewel <socketId>:<tier>' for offline rendering.",
        },
      );
    }
    sceneInput = { ...savedDoc.sceneInput };
    source = `last_tree_scene (${savedDoc.sourceCommand})`;
    savedTargetSlot = savedDoc.targetSlot;
    allowOnlineFullBuild =
      opts.explicitNodes.length === 0 &&
      (savedDoc.sourceCommand === "tree plan" ||
        savedDoc.sourceCommand === "tree prune" ||
        savedDoc.sourceCommand === "tree jewel-radar");
  } else if (opts.explicitNodes.length > 0) {
    sceneInput = {
      title: opts.explicitTitle ?? "PoE2 Passive Tree",
      allocated: [...opts.explicitNodes],
      focusNodeIds: [...opts.explicitNodes],
    };
    source = "offline_nodes";
    if (opts.wantDiff) {
      const savedDoc = loadLastTreeScene(ctx.runtimeDir);
      if (savedDoc !== null) {
        const prevAlloc = savedDoc.sceneInput.allocated ?? [];
        const prevSet = new Set(prevAlloc);
        const nextSet = new Set(opts.explicitNodes);
        sceneInput = {
          ...sceneInput,
          ...(savedDoc.sceneInput.className !== undefined
            ? { className: savedDoc.sceneInput.className }
            : {}),
          ...(savedDoc.sceneInput.ascendClassName !== undefined
            ? { ascendClassName: savedDoc.sceneInput.ascendClassName }
            : {}),
          ...(savedDoc.sceneInput.classId !== undefined
            ? { classId: savedDoc.sceneInput.classId }
            : {}),
          ...(savedDoc.sceneInput.ascendClassId !== undefined
            ? { ascendClassId: savedDoc.sceneInput.ascendClassId }
            : {}),
          diff: {
            added: opts.explicitNodes.filter((id) => !prevSet.has(id)),
            removed: prevAlloc.filter((id) => !nextSet.has(id)),
            kept: opts.explicitNodes.filter((id) => prevSet.has(id)),
          },
        };
        source = "diff_vs_last";
        savedTargetSlot = savedDoc.targetSlot;
      }
    }
  } else if (opts.parsedJewels.length > 0 && !opts.wantDiff) {
    let resolvedJewels: readonly TreeJewelOverlayInput[] = [...opts.parsedJewels];
    let liveBase: Partial<SerializableTreeSceneInput> = {};
    let jewelSource = "offline_jewels";
    if (opts.explicitTarget && opts.parsedJewels.some((j) => j.kind === "undying_hate")) {
      const daemonUp = await hasRunningDaemon({
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
      }).catch(() => false);
      const live = daemonUp ? await fetchLiveTreeContextBestEffort(ctx, opts.targetSlot) : null;
      if (live !== null) {
        liveBase = baseFieldsFromLive(live);
        resolvedJewels = opts.parsedJewels.map((j) => resolveLiveTimelessOverlay(live, j));
        jewelSource = `live_jewels (${opts.targetSlot})`;
      }
    }
    sceneInput = {
      ...liveBase,
      title: opts.explicitTitle ?? "PoE2 Jewel Overlay",
      jewels: [...resolvedJewels],
    };
    source = jewelSource;
  } else {
    const savedDoc = loadLastTreeScene(ctx.runtimeDir);
    if (savedDoc !== null) {
      sceneInput = { ...savedDoc.sceneInput };
      source = `last_tree_scene (${savedDoc.sourceCommand})`;
      savedTargetSlot = savedDoc.targetSlot;
      allowOnlineFullBuild =
        savedDoc.sourceCommand === "tree plan" ||
        savedDoc.sourceCommand === "tree prune" ||
        savedDoc.sourceCommand === "tree jewel-radar";
    } else if (opts.parsedJewels.length > 0) {
      sceneInput = {
        title: opts.explicitTitle ?? "PoE2 Jewel Overlay",
        jewels: [...opts.parsedJewels],
      };
      source = "offline_jewels";
    } else {
      const daemonUp = await hasRunningDaemon({
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
      }).catch(() => false);
      const live = daemonUp ? await fetchLiveTreeContextBestEffort(ctx, opts.targetSlot) : null;
      if (live === null) {
        throw new AppError(
          "POE2-NO-BUILD",
          "InvalidArgs",
          `No saved tree scene at '${echoPath(resolveLastTreeScenePath(ctx.runtimeDir))}' and no loaded daemon build.`,
          {
            exitCode: EXIT_CODES.INVALID_ARGS,
            hint: "Run 'pob2 tree plan|prune|jewel-radar|route|steiner' first, or pass '--nodes <csv>' / '--jewel <socketId>:<tier>' for offline rendering.",
          },
        );
      }
      const liveTimeless = buildLiveTimelessOverlays(live);
      sceneInput = {
        ...baseFieldsFromLive(live),
        title: opts.explicitTitle ?? `Live Tree (${opts.targetSlot})`,
        ...(liveTimeless.length > 0 ? { jewels: liveTimeless } : {}),
      };
      source = `live_slot (${opts.targetSlot})`;
      allowOnlineFullBuild = true;
    }
  }

  sceneInput = await applyViewSceneOverrides(ctx, sceneInput, source, opts);
  return {
    sceneInput,
    source,
    allowOnlineFullBuild,
    ...(savedTargetSlot !== undefined ? { savedTargetSlot } : {}),
  };
}

async function applyViewSceneOverrides(
  ctx: CliCommandContext,
  initial: SerializableTreeSceneInput,
  source: string,
  opts: {
    readonly explicitLast: boolean;
    readonly wantDiff: boolean;
    readonly explicitNodes: readonly number[];
    readonly parsedJewels: readonly TreeJewelOverlayInput[];
    readonly explicitClass?: string | undefined;
    readonly explicitAsc?: string | undefined;
    readonly explicitTitle?: string | undefined;
    readonly engineDir?: string | undefined;
    readonly targetSlot: string;
    readonly explicitTarget: boolean;
  },
): Promise<SerializableTreeSceneInput> {
  let sceneInput = initial;
  if (opts.explicitLast && opts.explicitNodes.length > 0) {
    const { tabs: _droppedTabs, diff: _droppedDiff, ...baseWithoutTabsOrDiff } = sceneInput;
    if (opts.wantDiff) {
      const prevAlloc = sceneInput.allocated ?? [];
      const prevSet = new Set(prevAlloc);
      const nextSet = new Set(opts.explicitNodes);
      sceneInput = {
        ...baseWithoutTabsOrDiff,
        allocated: [...opts.explicitNodes],
        diff: {
          added: opts.explicitNodes.filter((id) => !prevSet.has(id)),
          removed: prevAlloc.filter((id) => !nextSet.has(id)),
          kept: opts.explicitNodes.filter((id) => prevSet.has(id)),
        },
        focusNodeIds: [...opts.explicitNodes],
      };
    } else {
      sceneInput = {
        ...baseWithoutTabsOrDiff,
        allocated: [...opts.explicitNodes],
        focusNodeIds: [...opts.explicitNodes],
      };
    }
  }

  if (
    opts.parsedJewels.length > 0 &&
    source !== "offline_jewels" &&
    !source.startsWith("live_jewels (")
  ) {
    const nextTabs = sceneInput.tabs?.map((tab) => ({
      ...tab,
      jewels: [...(tab.jewels ?? []), ...opts.parsedJewels],
    }));
    sceneInput = {
      ...sceneInput,
      jewels: [...(sceneInput.jewels ?? []), ...opts.parsedJewels],
      ...(nextTabs !== undefined ? { tabs: nextTabs } : {}),
    };
  }

  if (opts.explicitClass !== undefined || opts.explicitAsc !== undefined) {
    const resolvedCls = resolveClassIdentity(ctx, {
      classInput: opts.explicitClass,
      ascendancyInput: opts.explicitAsc,
      engineDir: opts.engineDir,
    });
    const {
      ascendClassName: prevAscName,
      ascendClassId: prevAscId,
      secondaryAscendClassId: prevSecAscId,
      tabs: prevTabs,
      ...restScene
    } = sceneInput;
    const clearAsc = opts.explicitClass !== undefined && opts.explicitAsc === undefined;
    const nextAscName = resolvedCls.ascendClassName ?? (clearAsc ? undefined : prevAscName);
    const nextAscId = resolvedCls.ascendClassId ?? (clearAsc ? undefined : prevAscId);
    const nextSecAscId = clearAsc ? undefined : prevSecAscId;
    const nextTabs = prevTabs?.map((tab) => {
      const { ascendancyName: _prevTabAsc, ...tabRest } = tab;
      return {
        ...tabRest,
        ...(nextAscName !== undefined ? { ascendancyName: nextAscName } : {}),
      };
    });
    sceneInput = {
      ...restScene,
      ...(resolvedCls.className !== undefined ? { className: resolvedCls.className } : {}),
      ...(nextAscName !== undefined ? { ascendClassName: nextAscName } : {}),
      ...(resolvedCls.classId !== undefined ? { classId: resolvedCls.classId } : {}),
      ...(nextAscId !== undefined ? { ascendClassId: nextAscId } : {}),
      ...(nextSecAscId !== undefined ? { secondaryAscendClassId: nextSecAscId } : {}),
      ...(nextTabs !== undefined ? { tabs: nextTabs } : {}),
    };
  }

  if (opts.explicitTitle !== undefined && opts.explicitTitle.trim().length > 0) {
    sceneInput = { ...sceneInput, title: opts.explicitTitle.trim() };
  }

  if (opts.wantDiff && sceneInput.diff === undefined) {
    const daemonUp = await hasRunningDaemon({
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      platform: ctx.options.platform,
    }).catch(() => false);
    if (daemonUp) {
      const mainLive = await fetchLiveTreeContextBestEffort(ctx, opts.targetSlot);
      const cmpLive = await fetchLiveTreeContextBestEffort(ctx, "compare");
      if (mainLive !== null && cmpLive !== null) {
        const { tabs: _droppedTabs, ...baseWithoutTabs } = sceneInput;
        const oldSet = new Set(cmpLive.allocated);
        const newSet = new Set(mainLive.allocated);
        sceneInput = {
          ...baseWithoutTabs,
          diff: {
            added: mainLive.allocated.filter((id) => !oldSet.has(id)),
            removed: cmpLive.allocated.filter((id) => !newSet.has(id)),
            kept: mainLive.allocated.filter((id) => oldSet.has(id)),
          },
        };
      } else if (mainLive !== null && sceneInput.allocated !== undefined) {
        const { tabs: _droppedTabs, ...baseWithoutTabs } = sceneInput;
        const oldSet = new Set(mainLive.allocated);
        const nextSet = new Set(sceneInput.allocated);
        sceneInput = {
          ...baseWithoutTabs,
          diff: {
            added: sceneInput.allocated.filter((id) => !oldSet.has(id)),
            removed: mainLive.allocated.filter((id) => !nextSet.has(id)),
            kept: sceneInput.allocated.filter((id) => oldSet.has(id)),
          },
        };
      }
    }
  }
  return sceneInput;
}

interface TreeViewHtmlOutput {
  readonly path: string;
  readonly byteLength: number;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly tabCount: number;
}

interface TreeViewSvgOutput {
  readonly path: string;
  readonly byteLength: number;
  readonly renderMs: number;
}

function renderTreeViewFiles(
  ctx: CliCommandContext,
  baseMap: ReturnType<typeof loadBaseMapForCli>,
  scene: ReturnType<typeof buildTreeScene>,
  opts: {
    readonly htmlFlag?: string | undefined;
    readonly svgFlag?: string | undefined;
    readonly wantOpen: boolean;
    readonly wantPoe2Db: boolean;
    readonly tabId?: string | undefined;
  },
): {
  readonly htmlOutput?: TreeViewHtmlOutput | undefined;
  readonly svgOutput?: TreeViewSvgOutput | undefined;
} {
  const wantHtml =
    opts.htmlFlag !== undefined ||
    (opts.wantOpen && opts.svgFlag === undefined && !opts.wantPoe2Db);
  const wantSvg = opts.svgFlag !== undefined;

  let htmlOutput: TreeViewHtmlOutput | undefined;
  if (wantHtml) {
    const hasExplicitHtmlPath = opts.htmlFlag !== undefined && opts.htmlFlag.trim().length > 0;
    const outPath = validateSafeVizFilePath(
      hasExplicitHtmlPath ? opts.htmlFlag : resolveDefaultTreeVizOutPath(ctx.runtimeDir, "html"),
      ALLOWED_HTML_EXTENSIONS,
      { cwd: ctx.cwd, label: "--html output path" },
    );
    const rendered = renderTreeSceneHtml(baseMap, scene);
    atomicWriteText(outPath, rendered.html, {
      guardRuntimePermission: !hasExplicitHtmlPath,
    });
    htmlOutput = {
      path: outPath,
      byteLength: rendered.byteLength,
      nodeCount: rendered.nodeCount,
      edgeCount: rendered.edgeCount,
      tabCount: rendered.tabCount,
    };
  }

  let svgOutput: TreeViewSvgOutput | undefined;
  if (wantSvg) {
    const hasExplicitSvgPath = opts.svgFlag !== undefined && opts.svgFlag.trim().length > 0;
    const outPath = validateSafeVizFilePath(
      hasExplicitSvgPath ? opts.svgFlag : resolveDefaultTreeVizOutPath(ctx.runtimeDir, "svg"),
      ALLOWED_SVG_EXTENSIONS,
      { cwd: ctx.cwd, label: "--svg output path" },
    );
    const rendered = renderTreeSceneSvg(baseMap, scene, {
      ...(opts.tabId !== undefined ? { tabId: opts.tabId } : {}),
    });
    atomicWriteText(outPath, rendered.svg, {
      guardRuntimePermission: !hasExplicitSvgPath,
    });
    svgOutput = { path: outPath, byteLength: rendered.byteLength, renderMs: rendered.renderMs };
  }

  return { htmlOutput, svgOutput };
}

export async function handleTreeView(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const normalized = normalizeOptionalPathFlags(args);
  const parsed = parseSubFlags(
    normalized,
    {
      booleans: ["--last", "--diff", "--poe2db", "--open"],
      strings: [
        "--nodes",
        "--html",
        "--svg",
        "--class",
        "--ascendancy",
        "--title",
        "--tab",
        "--lang",
        "--target",
        "--slot",
        "--engine-dir",
      ],
      multiples: ["--jewel"],
    },
    "tree view",
  );

  const explicitLast = parsed.booleans.get("--last") === true;
  const wantDiff = parsed.booleans.get("--diff") === true;
  const wantPoe2Db = parsed.booleans.get("--poe2db") === true;
  const wantOpen = parsed.booleans.get("--open") === true;
  const htmlFlag = parsed.strings.get("--html");
  const svgFlag = parsed.strings.get("--svg");
  const explicitNodes = parseIntCsv(parsed.strings.get("--nodes"), "--nodes");
  const parsedJewels: TreeJewelOverlayInput[] = (parsed.multiples.get("--jewel") ?? []).map(
    parseJewelOverlaySpec,
  );
  const engineDir = parsed.strings.get("--engine-dir");
  const tabId = parsed.strings.get("--tab");
  const explicitTargetFlag = parsed.strings.get("--target") ?? parsed.strings.get("--slot");
  const targetSlot = resolveTargetSlot(explicitTargetFlag, ctx.env);

  const resolved = await resolveTreeViewSceneInput(ctx, {
    explicitLast,
    wantDiff,
    explicitNodes,
    parsedJewels,
    explicitClass: parsed.strings.get("--class"),
    explicitAsc: parsed.strings.get("--ascendancy"),
    explicitTitle: parsed.strings.get("--title"),
    engineDir,
    targetSlot,
    explicitTarget: explicitTargetFlag !== undefined,
  });

  const baseMap = loadBaseMapForCli(ctx, {
    className: resolved.sceneInput.className,
    ascendClassName: resolved.sceneInput.ascendClassName,
    engineDir,
  });
  const scene = buildTreeScene(baseMap, toTreeSceneInput(resolved.sceneInput));

  const { htmlOutput, svgOutput } = renderTreeViewFiles(ctx, baseMap, scene, {
    htmlFlag,
    svgFlag,
    wantOpen,
    wantPoe2Db,
    tabId,
  });

  const hasOfflineInputs = explicitNodes.length > 0 || parsedJewels.length > 0;
  let poe2dbOutput: TreeViewPoe2DbOutput | undefined;
  if (wantPoe2Db) {
    const effectiveLang = parsed.strings.get("--lang") ?? resolveDisplayLang(ctx);
    const poe2dbTargetSlot =
      explicitTargetFlag !== undefined
        ? targetSlot
        : resolveTargetSlot(resolved.savedTargetSlot, ctx.env);
    poe2dbOutput = await resolvePoe2DbLinkForScene(ctx, scene, {
      targetSlot: poe2dbTargetSlot,
      allowOnlineFullBuild: resolved.allowOnlineFullBuild && !hasOfflineInputs,
      lang: effectiveLang,
    });
  }

  let openResult: BrowserOpenResult | undefined;
  if (wantOpen) {
    const openOpts = {
      platform: ctx.options.platform,
      browserOpener: ctx.options.browserOpener,
    };
    if (htmlOutput !== undefined) {
      openResult = openTargetInBrowser(htmlOutput.path, "file", {
        ...openOpts,
        allowedExtensions: ALLOWED_HTML_EXTENSIONS,
      });
    } else if (svgOutput !== undefined) {
      openResult = openTargetInBrowser(svgOutput.path, "file", {
        ...openOpts,
        allowedExtensions: ALLOWED_SVG_EXTENSIONS,
      });
    } else if (poe2dbOutput !== undefined) {
      openResult = openTargetInBrowser(poe2dbOutput.url, "url", openOpts);
    }
  }

  const anchors = resolveOrderedAnchors(baseMap, collectAnchorCandidates(scene), 10);
  const payload: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    mode: "view",
    source: resolved.source,
    title: scene.title,
    treeVersion: scene.treeVersion,
    ...(scene.className !== undefined ? { className: scene.className } : {}),
    ...(scene.ascendClassName !== undefined ? { ascendClassName: scene.ascendClassName } : {}),
    allocatedCount: scene.allocated.length,
    weaponSetCounts: {
      ws1: scene.weaponSets.ws1.length,
      ws2: scene.weaponSets.ws2.length,
      ws3: scene.weaponSets.ws3.length,
    },
    ...(scene.diff !== undefined
      ? {
          diff: {
            addedCount: scene.diff.added.length,
            removedCount: scene.diff.removed.length,
            keptCount: scene.diff.kept.length,
            added: scene.diff.added,
            removed: scene.diff.removed,
          },
        }
      : {}),
    jewelCount: scene.jewels.length,
    overlapHotspots: scene.overlapHotspots,
    tabCount: scene.tabs.length,
    anchors,
    ...(htmlOutput !== undefined ? { html: htmlOutput } : {}),
    ...(svgOutput !== undefined ? { svg: svgOutput } : {}),
    ...(poe2dbOutput !== undefined ? { poe2db: poe2dbOutput } : {}),
    ...(openResult !== undefined ? { open: openResult } : {}),
  };

  const md = formatTreeViewMarkdown({
    scene,
    baseMap,
    source: resolved.source,
    htmlOutput,
    svgOutput,
    poe2db: poe2dbOutput,
    openResult,
  });
  return emitCommandOutput(ctx, payload, md);
}
