// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import {
  JEWEL_RADIUS_SIZES,
  loadOfflineRoutingTree,
  normalizeJewelRadiusTierKey,
  resolveOfflineClassAndCap,
  type TreeJewelOverlayInput,
  type TreeScene,
  type TreeVizBaseMap,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import { resolveEffectiveAssetsDir } from "../../../assets/ssot_assets.js";
import type { BrowserOpenResult, CliCommandContext } from "../../types.js";
import type { TreeViewPoe2DbOutput } from "./tree_viz_open.js";
import { formatLayer0AnchorsMarkdown, resolveOrderedAnchors } from "./tree_viz_store.js";

const OPTIONAL_PATH_FLAGS: ReadonlySet<string> = new Set(["--html", "--svg"]);

/**
 * Normalize optional-value path flags (`--html [path]`, `--svg [path]`):
 * when followed by another flag or end-of-argv, rewrite `--html` -> `--html=` so `parseSubFlags`
 * treats it as enabled with the default output path while preserving explicit `--html out.html`.
 */
export function normalizeOptionalPathFlags(args: readonly string[]): string[] {
  const out: string[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === undefined) continue;
    if (afterDoubleDash) {
      out.push(tok);
      continue;
    }
    if (tok === "--") {
      afterDoubleDash = true;
      out.push(tok);
      continue;
    }
    if (OPTIONAL_PATH_FLAGS.has(tok)) {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("-")) {
        out.push(`${tok}=`);
      } else {
        out.push(tok, next);
        i += 1;
      }
      continue;
    }
    out.push(tok);
  }
  return out;
}

function parsePositiveNodeId(raw: string, context: string): number {
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid node ID '${echoArg(raw)}' in ${context} (expected positive integer).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const id = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Node ID '${echoArg(raw)}' in ${context} exceeds safe integer range.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return id;
}

function validateKnownRadiusTier(rawTier: string, rawSpec: string): string {
  const norm = normalizeJewelRadiusTierKey(rawTier);
  if (!Object.hasOwn(JEWEL_RADIUS_SIZES, norm)) {
    const allowed = [
      ...Object.keys(JEWEL_RADIUS_SIZES),
      "from_nothing",
      "undying_hate",
      "heroic_tragedy",
    ].join(", ");
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unknown jewel radius tier '${echoArg(rawTier)}' in --jewel '${echoArg(rawSpec)}'. Expected one of: ${allowed}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return norm;
}

/**
 * Parse repeatable `--jewel <socketId>:<tier>` (also accepts `<kind>:<nodeId>[:<tier>]`):
 * - `58953:ring_large` -> `controlled_metamorphosis`
 * - `38296:large` -> `time_lost`
 * - `against_the_darkness:32671:large` / `from_nothing:14540:small` / `undying_hate:45196:very_large`
 */
export function parseJewelOverlaySpec(rawSpec: string): TreeJewelOverlayInput {
  const parts = rawSpec
    .trim()
    .split(":")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  if (parts.length === 2) {
    const first = parts[0] ?? "";
    const second = parts[1] ?? "";
    if (/^[1-9]\d*$/.test(first)) {
      const socketNodeId = parsePositiveNodeId(first, "--jewel");
      const lowTier = second.toLowerCase();
      if (lowTier === "from_nothing") {
        return { kind: "from_nothing", keystoneNodeId: socketNodeId, tier: "small" };
      }
      if (lowTier === "undying_hate" || lowTier === "uh") {
        return { kind: "undying_hate", socketNodeId, tier: "very_large" };
      }
      if (lowTier === "heroic_tragedy" || lowTier === "ht") {
        return {
          kind: "undying_hate",
          socketNodeId,
          tier: "very_large",
          conquerorType: "kalguur",
        };
      }
      const tier = validateKnownRadiusTier(second, rawSpec);
      if (tier.startsWith("ring_")) {
        return { kind: "controlled_metamorphosis", socketNodeId, tier };
      }
      return { kind: "time_lost", socketNodeId, tier };
    }
    const kindLow = first.toLowerCase();
    const targetId = parsePositiveNodeId(second, "--jewel");
    if (kindLow === "from_nothing" || kindLow === "fn") {
      return { kind: "from_nothing", keystoneNodeId: targetId, tier: "small" };
    }
    if (kindLow === "undying_hate" || kindLow === "uh") {
      return { kind: "undying_hate", socketNodeId: targetId, tier: "very_large" };
    }
    if (kindLow === "heroic_tragedy" || kindLow === "ht") {
      return {
        kind: "undying_hate",
        socketNodeId: targetId,
        tier: "very_large",
        conquerorType: "kalguur",
      };
    }
    if (kindLow === "anoint") {
      return { kind: "anoint", targetNodeIds: [targetId] };
    }
    if (kindLow === "megalomaniac") {
      return { kind: "megalomaniac", targetNodeIds: [targetId] };
    }
  }

  if (parts.length === 3) {
    const kindLow = (parts[0] ?? "").toLowerCase();
    const nodeId = parsePositiveNodeId(parts[1] ?? "", "--jewel");
    const tier = validateKnownRadiusTier(parts[2] ?? "", rawSpec);
    if (kindLow === "controlled_metamorphosis" || kindLow === "cm") {
      return { kind: "controlled_metamorphosis", socketNodeId: nodeId, tier };
    }
    if (kindLow === "time_lost" || kindLow === "timelost" || kindLow === "tl") {
      return { kind: "time_lost", socketNodeId: nodeId, tier };
    }
    if (kindLow === "against_the_darkness" || kindLow === "atd") {
      return { kind: "against_the_darkness", socketNodeId: nodeId, tier };
    }
    if (kindLow === "from_nothing" || kindLow === "fn") {
      return { kind: "from_nothing", keystoneNodeId: nodeId, tier };
    }
    if (kindLow === "undying_hate" || kindLow === "uh") {
      return { kind: "undying_hate", socketNodeId: nodeId, tier };
    }
    if (kindLow === "heroic_tragedy" || kindLow === "ht") {
      return { kind: "undying_hate", socketNodeId: nodeId, tier, conquerorType: "kalguur" };
    }
  }

  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Invalid --jewel spec '${echoArg(rawSpec)}'. Expected '<socketId>:<tier>' (e.g. '58953:ring_large' or '38296:large') or '<kind>:<nodeId>:<tier>'.`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

export function resolveClassIdentity(
  ctx: CliCommandContext,
  opts: {
    readonly classInput?: string | undefined;
    readonly ascendancyInput?: string | undefined;
    readonly engineDir?: string | undefined;
  },
): {
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
  readonly classId?: number | undefined;
  readonly ascendClassId?: number | undefined;
} {
  if (opts.classInput === undefined && opts.ascendancyInput === undefined) {
    return {};
  }
  const effectiveAssetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const tree = loadOfflineRoutingTree({
    assetsDir: effectiveAssetsDir,
    ...(opts.engineDir !== undefined
      ? { engineDir: path.resolve(ctx.cwd, opts.engineDir), preferBundled: false }
      : { preferBundled: true }),
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
  });
  const resolved = resolveOfflineClassAndCap(tree, {
    classInput: opts.classInput,
    ascendancyInput: opts.ascendancyInput,
  });
  return {
    ...(resolved.className !== undefined ? { className: resolved.className } : {}),
    ...(resolved.ascendancyName !== undefined ? { ascendClassName: resolved.ascendancyName } : {}),
    ...(resolved.classId !== undefined ? { classId: resolved.classId } : {}),
    ...(resolved.ascendClassId !== undefined ? { ascendClassId: resolved.ascendClassId } : {}),
  };
}

export function collectAnchorCandidates(scene: TreeScene): number[] {
  const out: number[] = [];
  out.push(...scene.focusNodeIds);
  if (scene.diff !== undefined) {
    out.push(...scene.diff.added, ...scene.diff.removed);
  }
  for (const j of scene.jewels) {
    switch (j.kind) {
      case "from_nothing":
      case "entwined_realities":
        out.push(j.keystoneNodeId);
        break;
      case "megalomaniac":
      case "anoint":
        out.push(...j.targetNodeIds);
        break;
      case "controlled_metamorphosis":
      case "time_lost":
      case "against_the_darkness":
      case "undying_hate":
        out.push(j.socketNodeId);
        break;
    }
  }
  for (const c of scene.callouts) out.push(c.nodeId);
  out.push(...scene.allocated);
  return out;
}

export function formatTreeViewMarkdown(params: {
  readonly scene: TreeScene;
  readonly baseMap: TreeVizBaseMap;
  readonly source: string;
  readonly htmlOutput?: { readonly path: string; readonly byteLength: number } | undefined;
  readonly svgOutput?: { readonly path: string; readonly byteLength: number } | undefined;
  readonly poe2db?: TreeViewPoe2DbOutput | undefined;
  readonly openResult?: BrowserOpenResult | undefined;
}): string {
  const { scene, baseMap, source, htmlOutput, svgOutput, poe2db, openResult } = params;
  const classTag =
    scene.ascendClassName !== undefined && scene.className !== undefined
      ? `${scene.className} / ${scene.ascendClassName}`
      : (scene.ascendClassName ?? scene.className ?? "PoE2 1.0");
  const lines: string[] = [
    `### PoE2 Tree View — ${scene.title} (${classTag})`,
    `- Source: \`${source}\` | Allocated: ${scene.allocated.length} | WS1/WS2/WS3: ${scene.weaponSets.ws1.length}/${scene.weaponSets.ws2.length}/${scene.weaponSets.ws3.length}`,
  ];
  if (scene.diff !== undefined) {
    lines.push(
      `- Diff: +${scene.diff.added.length} added, -${scene.diff.removed.length} removed, ${scene.diff.kept.length} kept`,
    );
  }
  if (scene.jewels.length > 0) {
    const jewelDesc = scene.jewels.map((j) => j.label).join("; ");
    lines.push(`- Jewels (${scene.jewels.length}): ${jewelDesc}`);
    if (scene.overlapHotspots.length > 0) {
      const hsDesc = scene.overlapHotspots
        .slice(0, 3)
        .map((h) => `${h.overlapCount}x[${h.socketNodeIds.join("+")}] (${h.nodeIds.length} nodes)`)
        .join("; ");
      lines.push(`- Overlap hotspots: ${hsDesc}`);
    }
  }
  if (htmlOutput !== undefined) {
    lines.push(
      `- HTML (Tier 1): \`${htmlOutput.path}\` (${(htmlOutput.byteLength / 1024).toFixed(1)} KB)`,
    );
  }
  if (svgOutput !== undefined) {
    lines.push(
      `- SVG (Tier 2): \`${svgOutput.path}\` (${(svgOutput.byteLength / 1024).toFixed(1)} KB)`,
    );
  }
  if (poe2db !== undefined) {
    const modeLabel =
      poe2db.mode === "online_full_build"
        ? "online full build (shareBuildToPoe2Db)"
        : `offline passive tree v${poe2db.version ?? 6}`;
    lines.push(`- PoE2DB (Tier 3, ${modeLabel}): ${poe2db.url}`);
    if (poe2db.omittedVisualFeatures.length > 0) {
      lines.push(`- Omitted in PoE2DB: ${poe2db.omittedVisualFeatures.join(", ")}`);
    }
    if (poe2db.recommendLocalHtml) {
      lines.push(
        `- Advisory: PoE2DB cannot display local diff/jewel/multi-tab overlays; run \`pob2 tree view --html --open\` for full local interactive rendering.`,
      );
    }
  }
  if (openResult !== undefined) {
    lines.push(
      openResult.opened
        ? `- Opened via \`${openResult.command}\``
        : `- Open failed (${openResult.command}): ${openResult.error ?? "unknown error"}`,
    );
  }

  const anchors = resolveOrderedAnchors(baseMap, collectAnchorCandidates(scene), 10);
  const anchorMd = formatLayer0AnchorsMarkdown(anchors);
  if (anchorMd.length > 0) {
    lines.push("", anchorMd);
  }
  if (htmlOutput === undefined && svgOutput === undefined && poe2db === undefined) {
    lines.push("", "- Tip: pass `--html --open`, `--svg [path]`, or `--poe2db` to export.");
  }
  return lines.join("\n");
}
