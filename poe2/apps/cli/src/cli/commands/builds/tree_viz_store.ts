// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  buildTreeScene,
  describeNodeAnchors,
  loadTreeVizBaseMap,
  type NodeAnchorInfo,
  renderTreeSceneHtml,
  type TreeCallout,
  type TreeJewelOverlayInput,
  type TreePathHighlight,
  type TreeSceneInput,
  type TreeSceneTabInput,
  type TreeVizBaseMap,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  echoPath,
  hasPrototypePollutionKey,
  isRecord,
} from "@pob4agents/core";
import { atomicWriteJson, atomicWriteText } from "@pob4agents/platform";
import { z } from "zod";
import { resolveEffectiveAssetsDir } from "../../../assets/ssot_assets.js";
import type { CliCommandContext } from "../../types.js";

export const LAST_TREE_SCENE_FILENAME = "last_tree_scene.json";
const MAX_LAST_TREE_SCENE_BYTES = 2_097_152;
const DEFAULT_MAX_ANCHORS = 8;

const PositiveIntSchema = z.number().int().positive();
const NonNegIntSchema = z.number().int().nonnegative();
const PositiveIntKeySchema = z.string().regex(/^[1-9]\d*$/);

const PositiveIntListSchema = z.array(PositiveIntSchema).readonly();

const DiffOverlaySchema = z.strictObject({
  added: PositiveIntListSchema.optional(),
  removed: PositiveIntListSchema.optional(),
  kept: PositiveIntListSchema.optional(),
});

const WeaponSetsSchema = z.strictObject({
  ws1: PositiveIntListSchema.optional(),
  ws2: PositiveIntListSchema.optional(),
  ws3: PositiveIntListSchema.optional(),
});

const JewelOverlayInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("controlled_metamorphosis"),
    socketNodeId: PositiveIntSchema,
    tier: z.string().min(1),
    shortestPathNodeIds: PositiveIntListSchema.optional(),
    label: z.string().optional(),
    color: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("time_lost"),
    socketNodeId: PositiveIntSchema,
    tier: z.string().min(1),
    label: z.string().optional(),
    color: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("against_the_darkness"),
    socketNodeId: PositiveIntSchema,
    tier: z.string().min(1),
    label: z.string().optional(),
    color: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("from_nothing"),
    keystoneNodeId: PositiveIntSchema,
    tier: z.string().optional(),
    label: z.string().optional(),
    color: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("entwined_realities"),
    keystoneNodeId: PositiveIntSchema,
    tier: z.string().optional(),
    label: z.string().optional(),
    color: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("megalomaniac"),
    targetNodeIds: PositiveIntListSchema,
    label: z.string().optional(),
    color: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("anoint"),
    targetNodeIds: PositiveIntListSchema,
    label: z.string().optional(),
    color: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("undying_hate"),
    socketNodeId: PositiveIntSchema,
    tier: z.string().optional(),
    label: z.string().optional(),
    color: z.string().optional(),
    liveSimulated: z.boolean().optional(),
    conquerorType: z.string().optional(),
    guardWarning: z.string().optional(),
    conqueredNotables: z
      .array(
        z.strictObject({
          nodeId: PositiveIntSchema,
          name: z.string().min(1),
          nameZh: z.string().optional(),
          originalName: z.string().optional(),
          conquerorType: z.string().optional(),
          desecrated: z.boolean().optional(),
        }),
      )
      .readonly()
      .optional(),
  }),
]);

const PathHighlightInputSchema = z.strictObject({
  id: z.string().optional(),
  label: z.string().optional(),
  nodeIds: PositiveIntListSchema,
  color: z.string().optional(),
  dashed: z.boolean().optional(),
});

const CalloutInputSchema = z.strictObject({
  nodeId: PositiveIntSchema,
  text: z.string().min(1),
  accent: z.enum(["gold", "green", "red", "cyan", "amber", "purple"]).optional(),
});

const SceneTabInputSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1),
  allocated: PositiveIntListSchema.optional(),
  diff: DiffOverlaySchema.optional(),
  weaponSets: WeaponSetsSchema.optional(),
  jewels: z.array(JewelOverlayInputSchema).readonly().optional(),
  paths: z.array(PathHighlightInputSchema).readonly().optional(),
  callouts: z.array(CalloutInputSchema).readonly().optional(),
  focusNodeIds: PositiveIntListSchema.optional(),
  ascendancyName: z.string().optional(),
});

const SerializableTreeSceneInputSchema = z.strictObject({
  title: z.string().min(1),
  subtitle: z.string().optional(),
  className: z.string().optional(),
  ascendClassName: z.string().optional(),
  classId: NonNegIntSchema.optional(),
  ascendClassId: NonNegIntSchema.optional(),
  secondaryAscendClassId: NonNegIntSchema.optional(),
  allocated: PositiveIntListSchema.optional(),
  diff: DiffOverlaySchema.optional(),
  weaponSets: WeaponSetsSchema.optional(),
  attrOverrides: z.record(PositiveIntKeySchema, z.enum(["str", "dex", "int"])).optional(),
  variantOverrides: z.record(PositiveIntKeySchema, NonNegIntSchema).optional(),
  anoints: PositiveIntListSchema.optional(),
  jewels: z.array(JewelOverlayInputSchema).readonly().optional(),
  paths: z.array(PathHighlightInputSchema).readonly().optional(),
  callouts: z.array(CalloutInputSchema).readonly().optional(),
  tabs: z.array(SceneTabInputSchema).readonly().optional(),
  focusNodeIds: PositiveIntListSchema.optional(),
});

const PersistedTreeSceneDocSchema = z.strictObject({
  version: z.literal(1),
  sourceCommand: z.string().min(1),
  savedAt: z.string().min(1),
  targetSlot: z.string().optional(),
  sceneInput: SerializableTreeSceneInputSchema,
});

export type SerializableTreeSceneInput = z.infer<typeof SerializableTreeSceneInputSchema>;
export type PersistedTreeSceneDoc = z.infer<typeof PersistedTreeSceneDocSchema>;

export function resolveLastTreeScenePath(runtimeDir: string): string {
  return path.join(runtimeDir, LAST_TREE_SCENE_FILENAME);
}

export function resolveDefaultTreeVizOutPath(runtimeDir: string, ext: "html" | "svg"): string {
  return path.join(runtimeDir, "tree_viz", `tree_view.${ext}`);
}

function cleanDiffOverlay(
  raw: z.infer<typeof DiffOverlaySchema> | undefined,
): TreeSceneInput["diff"] {
  if (raw === undefined) return undefined;
  return {
    ...(raw.added !== undefined ? { added: raw.added } : {}),
    ...(raw.removed !== undefined ? { removed: raw.removed } : {}),
    ...(raw.kept !== undefined ? { kept: raw.kept } : {}),
  };
}

function cleanWeaponSets(
  raw: z.infer<typeof WeaponSetsSchema> | undefined,
): TreeSceneInput["weaponSets"] {
  if (raw === undefined) return undefined;
  return {
    ...(raw.ws1 !== undefined ? { ws1: raw.ws1 } : {}),
    ...(raw.ws2 !== undefined ? { ws2: raw.ws2 } : {}),
    ...(raw.ws3 !== undefined ? { ws3: raw.ws3 } : {}),
  };
}

function cleanPaths(
  raw: readonly z.infer<typeof PathHighlightInputSchema>[] | undefined,
): readonly Partial<TreePathHighlight>[] | undefined {
  if (raw === undefined) return undefined;
  return raw.map((p) => ({
    ...(p.id !== undefined ? { id: p.id } : {}),
    ...(p.label !== undefined ? { label: p.label } : {}),
    nodeIds: p.nodeIds,
    ...(p.color !== undefined ? { color: p.color } : {}),
    ...(p.dashed !== undefined ? { dashed: p.dashed } : {}),
  }));
}

function cleanTabs(
  raw: readonly z.infer<typeof SceneTabInputSchema>[] | undefined,
): readonly TreeSceneTabInput[] | undefined {
  if (raw === undefined) return undefined;
  return raw.map((t) => {
    const diff = cleanDiffOverlay(t.diff);
    const weaponSets = cleanWeaponSets(t.weaponSets);
    const paths = cleanPaths(t.paths);
    const jewels: readonly TreeJewelOverlayInput[] | undefined = t.jewels;
    const callouts: readonly TreeCallout[] | undefined = t.callouts;
    return {
      id: t.id,
      label: t.label,
      ...(t.allocated !== undefined ? { allocated: t.allocated } : {}),
      ...(diff !== undefined ? { diff } : {}),
      ...(weaponSets !== undefined ? { weaponSets } : {}),
      ...(jewels !== undefined ? { jewels } : {}),
      ...(paths !== undefined ? { paths } : {}),
      ...(callouts !== undefined ? { callouts } : {}),
      ...(t.focusNodeIds !== undefined ? { focusNodeIds: t.focusNodeIds } : {}),
      ...(t.ascendancyName !== undefined ? { ascendancyName: t.ascendancyName } : {}),
    };
  });
}

/** Convert a `SerializableTreeSceneInput` (plain JSON) into `TreeSceneInput` for `buildTreeScene`. */
export function toTreeSceneInput(raw: SerializableTreeSceneInput): TreeSceneInput {
  const diff = cleanDiffOverlay(raw.diff);
  const weaponSets = cleanWeaponSets(raw.weaponSets);
  const jewels: readonly TreeJewelOverlayInput[] | undefined = raw.jewels;
  const paths = cleanPaths(raw.paths);
  const callouts: readonly TreeCallout[] | undefined = raw.callouts;
  const tabs = cleanTabs(raw.tabs);
  return {
    title: raw.title,
    ...(raw.subtitle !== undefined ? { subtitle: raw.subtitle } : {}),
    ...(raw.className !== undefined ? { className: raw.className } : {}),
    ...(raw.ascendClassName !== undefined ? { ascendClassName: raw.ascendClassName } : {}),
    ...(raw.classId !== undefined ? { classId: raw.classId } : {}),
    ...(raw.ascendClassId !== undefined ? { ascendClassId: raw.ascendClassId } : {}),
    ...(raw.secondaryAscendClassId !== undefined
      ? { secondaryAscendClassId: raw.secondaryAscendClassId }
      : {}),
    ...(raw.allocated !== undefined ? { allocated: raw.allocated } : {}),
    ...(diff !== undefined ? { diff } : {}),
    ...(weaponSets !== undefined ? { weaponSets } : {}),
    ...(raw.attrOverrides !== undefined ? { attrOverrides: raw.attrOverrides } : {}),
    ...(raw.variantOverrides !== undefined ? { variantOverrides: raw.variantOverrides } : {}),
    ...(raw.anoints !== undefined ? { anoints: raw.anoints } : {}),
    ...(jewels !== undefined ? { jewels } : {}),
    ...(paths !== undefined ? { paths } : {}),
    ...(callouts !== undefined ? { callouts } : {}),
    ...(tabs !== undefined ? { tabs } : {}),
    ...(raw.focusNodeIds !== undefined ? { focusNodeIds: raw.focusNodeIds } : {}),
  };
}

export function saveLastTreeScene(
  runtimeDir: string,
  params: {
    readonly sourceCommand: string;
    readonly targetSlot?: string | undefined;
    readonly sceneInput: SerializableTreeSceneInput;
  },
): string | null {
  const doc: PersistedTreeSceneDoc = {
    version: 1,
    sourceCommand: params.sourceCommand,
    savedAt: new Date().toISOString(),
    ...(params.targetSlot !== undefined ? { targetSlot: params.targetSlot } : {}),
    sceneInput: params.sceneInput,
  };
  const filePath = resolveLastTreeScenePath(runtimeDir);
  try {
    atomicWriteJson(filePath, doc, { guardRuntimePermission: false });
    return filePath;
  } catch {
    return null;
  }
}

export function loadLastTreeScene(runtimeDir: string): PersistedTreeSceneDoc | null {
  const filePath = resolveLastTreeScenePath(runtimeDir);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (err) {
    const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
    if (code === "ENOENT") {
      return null;
    }
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unable to inspect saved tree scene file '${echoPath(filePath)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Saved tree scene file '${echoPath(filePath)}' must be a regular non-symlink file.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (stat.size > MAX_LAST_TREE_SCENE_BYTES) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Saved tree scene file '${echoPath(filePath)}' exceeds the ${MAX_LAST_TREE_SCENE_BYTES}-byte limit.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unable to read saved tree scene file '${echoPath(filePath)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Saved tree scene file '${echoPath(filePath)}' is not valid JSON.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (hasPrototypePollutionKey(parsedJson)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Saved tree scene file '${echoPath(filePath)}' contains forbidden object keys.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const checked = PersistedTreeSceneDocSchema.safeParse(parsedJson);
  if (!checked.success) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Saved tree scene file '${echoPath(filePath)}' failed schema validation: ${checked.error.issues[0]?.message ?? "invalid shape"}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return checked.data;
}

/**
 * Load PoE2 1.0 `TreeVizBaseMap` for CLI commands, always passing `className` and
 * `ascendClassName` so all 175 `isSwitchable` starting/ascendancy nodes resolve accurately.
 */
export function loadBaseMapForCli(
  ctx: CliCommandContext,
  options: {
    readonly className?: string | undefined;
    readonly ascendClassName?: string | undefined;
    readonly engineDir?: string | undefined;
  } = {},
): TreeVizBaseMap {
  const effectiveAssetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  return loadTreeVizBaseMap({
    assetsDir: effectiveAssetsDir,
    ...(options.engineDir !== undefined
      ? { engineDir: path.resolve(ctx.cwd, options.engineDir), preferBundled: false }
      : { preferBundled: true }),
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    ...(options.className !== undefined && options.className.trim().length > 0
      ? { className: options.className.trim() }
      : {}),
    ...(options.ascendClassName !== undefined && options.ascendClassName.trim().length > 0
      ? { ascendClassName: options.ascendClassName.trim() }
      : {}),
  });
}

export function resolveOrderedAnchors(
  baseMap: TreeVizBaseMap,
  nodeIds: readonly number[],
  maxAnchors = DEFAULT_MAX_ANCHORS,
): readonly NodeAnchorInfo[] {
  const uniqueOrder: number[] = [];
  const seen = new Set<number>();
  for (const raw of nodeIds) {
    const id = Math.trunc(raw);
    if (Number.isSafeInteger(id) && id > 0 && !seen.has(id) && baseMap.nodes.has(id)) {
      seen.add(id);
      uniqueOrder.push(id);
    }
  }
  if (uniqueOrder.length === 0) {
    return [];
  }
  // Prefer notable/keystone/jewelSocket nodes first, then small passives, preserving caller order within tier.
  const priority = (id: number): number => {
    const kind = baseMap.nodes.get(id)?.kind;
    if (kind === "keystone") return 0;
    if (kind === "notable") return 1;
    if (kind === "jewelSocket") return 2;
    if (kind === "ascendancyStart" || kind === "classStart") return 3;
    return 4;
  };
  const ranked = [...uniqueOrder].sort((a, b) => priority(a) - priority(b)).slice(0, maxAnchors);
  const anchorMap = describeNodeAnchors(baseMap, ranked);
  const out: NodeAnchorInfo[] = [];
  for (const id of ranked) {
    const info = anchorMap.get(id);
    if (info !== undefined) {
      out.push(info);
    }
  }
  return out;
}

export function formatLayer0AnchorsMarkdown(anchors: readonly NodeAnchorInfo[]): string {
  if (anchors.length === 0) {
    return "";
  }
  const lines = ["#### 方位地标 (Layer 0)"];
  for (const a of anchors) {
    const label =
      a.displayName.length > 0 && !a.summary.includes(a.displayName)
        ? `${a.displayName} (${a.summary})`
        : a.summary;
    lines.push(`- ${label}`);
  }
  return lines.join("\n");
}

export interface TreeCommandVizAttachment {
  readonly scenePath: string | null;
  readonly htmlPath: string;
  readonly byteLength: number;
  readonly nodeCount: number;
  readonly tabCount: number;
  readonly anchors: readonly string[];
}

/**
 * Shared post-processing for `tree plan|prune|jewel-radar|route|steiner`:
 * 1. Persists `last_tree_scene.json` in `ctx.runtimeDir` (skipped for synthetic `--graph-file` runs).
 * 2. Computes compact Layer 0 text anchors (skipped for synthetic `--graph-file` toy IDs).
 * 3. When `--viz` is passed, renders local interactive HTML and returns structured `viz` metadata.
 */
export function finalizeTreeCommandViz(
  ctx: CliCommandContext,
  params: {
    readonly sourceCommand: string;
    readonly targetSlot?: string | undefined;
    readonly sceneInput: SerializableTreeSceneInput;
    readonly anchorNodeIds: readonly number[];
    readonly emitViz: boolean;
    readonly skipBaseMapAnchors?: boolean | undefined;
    readonly engineDir?: string | undefined;
  },
): {
  readonly markdownSuffix: string;
  readonly viz?: TreeCommandVizAttachment | undefined;
} {
  const isSyntheticGraph = params.skipBaseMapAnchors === true;
  const scenePath = isSyntheticGraph
    ? null
    : saveLastTreeScene(ctx.runtimeDir, {
        sourceCommand: params.sourceCommand,
        targetSlot: params.targetSlot,
        sceneInput: params.sceneInput,
      });

  if ((isSyntheticGraph || ctx.flags.json) && !params.emitViz) {
    return { markdownSuffix: "" };
  }

  let baseMap: TreeVizBaseMap;
  try {
    baseMap = loadBaseMapForCli(ctx, {
      className: params.sceneInput.className,
      ascendClassName: params.sceneInput.ascendClassName,
      engineDir: params.engineDir,
    });
  } catch {
    return { markdownSuffix: "" };
  }

  const anchors =
    params.skipBaseMapAnchors === true
      ? []
      : resolveOrderedAnchors(baseMap, params.anchorNodeIds, DEFAULT_MAX_ANCHORS);
  const mdParts: string[] = [];
  const anchorMd = formatLayer0AnchorsMarkdown(anchors);
  if (anchorMd.length > 0) {
    mdParts.push(anchorMd);
  }

  let viz: TreeCommandVizAttachment | undefined;
  if (params.emitViz) {
    const scene = buildTreeScene(baseMap, toTreeSceneInput(params.sceneInput));
    const rendered = renderTreeSceneHtml(baseMap, scene);
    const htmlPath = resolveDefaultTreeVizOutPath(ctx.runtimeDir, "html");
    atomicWriteText(htmlPath, rendered.html);
    viz = {
      scenePath,
      htmlPath,
      byteLength: rendered.byteLength,
      nodeCount: rendered.nodeCount,
      tabCount: rendered.tabCount,
      anchors: anchors.map((a) => a.summary),
    };
    mdParts.push(
      `- **交互视图 (--viz)**: \`${htmlPath}\` (${(rendered.byteLength / 1024).toFixed(1)} KB; 打开: \`pob2 tree view --html --open\`)`,
    );
  }

  return {
    markdownSuffix: mdParts.length > 0 ? `\n\n${mdParts.join("\n")}` : "",
    ...(viz !== undefined ? { viz } : {}),
  };
}
