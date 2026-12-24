// SPDX-License-Identifier: GPL-3.0-only
import {
  ATLAS_SUBTREE_IDS,
  type AtlasPricingRealm,
  type AtlasStore,
  type AtlasSubtreeId,
  type AtlasTreeKind,
  decodePoe2dbAtlasUrl,
  type Poe2dbAtlasTreeType,
  queryAtlasNodes,
} from "@pob4agents/atlas";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  foldSearchText,
  isPrototypePollutionKey,
} from "@pob4agents/core";
import { currentLang, normalizeLang, type SupportedLang } from "../../../locale/locale_cfg.js";
import { requireNonBlankFlag } from "../../args.js";
import type { CliCommandContext } from "../../types.js";

const SUBTREE_SET: ReadonlySet<string> = new Set(ATLAS_SUBTREE_IDS);

export function atlasArgsError(message: string, hint?: string): AppError {
  return new AppError("POE2-INVALID-ARGS", "InvalidArgs", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
    ...(hint !== undefined ? { hint } : {}),
  });
}

export function resolveAtlasLang(
  rawLang: string | undefined,
  ctx: CliCommandContext,
): SupportedLang {
  if (rawLang !== undefined) {
    return normalizeLang(rawLang);
  }
  return currentLang(ctx.runtimeDir, ctx.env);
}

export function parseAtlasTreeFilter(raw: string | undefined): AtlasTreeKind | "all" {
  if (raw === undefined) return "all";
  const norm = raw.trim().toLowerCase();
  if (norm === "all" || norm === "atlas" || norm === "genesis" || norm === "masters") {
    return norm;
  }
  throw atlasArgsError(
    `Invalid --tree '${echoArg(raw)}'. Expected one of: all, atlas, genesis, masters.`,
  );
}

export function parseAtlasRouteTree(raw: string | undefined): Poe2dbAtlasTreeType {
  if (raw === undefined) return "atlas";
  const norm = raw.trim().toLowerCase();
  if (norm === "atlas" || norm === "genesis") {
    return norm;
  }
  throw atlasArgsError(
    `Invalid --tree '${echoArg(raw)}' for 'atlas route'. Expected: atlas or genesis.`,
  );
}

export function parseAtlasSubtree(raw: string | undefined): AtlasSubtreeId | "all" {
  if (raw === undefined) return "all";
  const norm = raw.trim().toLowerCase();
  if (norm === "all") return "all";
  if (SUBTREE_SET.has(norm)) {
    for (const id of ATLAS_SUBTREE_IDS) {
      if (id === norm) return id;
    }
  }
  throw atlasArgsError(
    `Invalid --subtree '${echoArg(raw)}'. Expected one of: all, ${ATLAS_SUBTREE_IDS.join(", ")}.`,
  );
}

export function parseAtlasRealm(raw: string | undefined): AtlasPricingRealm {
  if (raw === undefined) return "global";
  const norm = raw.trim().toLowerCase();
  if (norm === "global" || norm === "intl") return "global";
  if (norm === "cn") return "cn";
  throw atlasArgsError(`Invalid --realm '${echoArg(raw)}'. Expected: global (or intl) or cn.`);
}

export function parsePriceOverrides(rawEntries: readonly string[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (const raw of rawEntries) {
    const eqIdx = raw.lastIndexOf("=");
    if (eqIdx <= 0 || eqIdx === raw.length - 1) {
      throw atlasArgsError(
        `Invalid --price '${echoArg(raw)}'. Expected '<item>=<exalted>' (e.g. chaos_orb=14.5).`,
      );
    }
    const itemKey = raw.slice(0, eqIdx).trim();
    const numStr = raw.slice(eqIdx + 1).trim();
    if (itemKey.length === 0 || isPrototypePollutionKey(itemKey)) {
      throw atlasArgsError(`Invalid --price item key '${echoArg(itemKey)}'.`);
    }
    const price = Number(numStr);
    if (!Number.isFinite(price) || price <= 0) {
      throw atlasArgsError(
        `Invalid --price value '${echoArg(numStr)}' for '${echoArg(itemKey)}'. Expected positive finite number.`,
      );
    }
    map.set(itemKey, price);
  }
  return map;
}

export function parsePositiveFloatFlag(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const val = Number(raw.trim());
  if (!Number.isFinite(val) || val <= 0) {
    throw atlasArgsError(
      `Option '${flagName}' requires a positive finite number (got '${echoArg(raw)}').`,
    );
  }
  return val;
}

export function looksLikeUrl(input: string): boolean {
  const trimmed = input.trim();
  return /^https?:\/\//i.test(trimmed) || trimmed.toLowerCase().includes("poe2db.tw/");
}

export function decodeAtlasUrlOrThrow(rawUrl: string) {
  try {
    return decodePoe2dbAtlasUrl(rawUrl);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw atlasArgsError(
      `Invalid poe2db Atlas/Genesis URL '${echoArg(rawUrl)}': ${detail}`,
      "Expected a valid poe2db.tw atlas-skill-tree or the-genesis-tree URL.",
    );
  }
}

/**
 * Split comma-separated / positional target arguments into individual non-blank tokens.
 */
export function splitTargetTokens(rawPositionals: readonly string[]): string[] {
  const tokens: string[] = [];
  for (const pos of rawPositionals) {
    for (const piece of pos.split(",")) {
      const clean = piece.trim();
      if (clean.length > 0) {
        tokens.push(clean);
      }
    }
  }
  return tokens;
}

/**
 * Resolve one target token (numeric ID, node key, EN name, or CN name) into a numeric node ID
 * on the selected Atlas or Genesis tree.
 */
export function resolveTreeNodeToken(
  store: AtlasStore,
  tree: Poe2dbAtlasTreeType,
  token: string,
): { readonly ok: true; readonly nodeId: number } | { readonly ok: false; readonly token: string } {
  const trimmed = token.trim();
  if (/^\d+$/.test(trimmed)) {
    const id = Number.parseInt(trimmed, 10);
    const exists = tree === "atlas" ? store.atlasById.has(id) : store.genesisById.has(id);
    return exists ? { ok: true, nodeId: id } : { ok: false, token: trimmed };
  }

  const folded = foldSearchText(trimmed);
  const nodes = tree === "atlas" ? store.atlas.nodes : store.genesis.nodes;
  for (const n of nodes) {
    if (
      n.key.toLowerCase() === trimmed.toLowerCase() ||
      foldSearchText(n.nameEn) === folded ||
      (n.nameCn.length > 0 && foldSearchText(n.nameCn) === folded)
    ) {
      return { ok: true, nodeId: n.id };
    }
  }

  const matches = queryAtlasNodes(store, trimmed, { tree, limit: 2 });
  const first = matches[0];
  if (matches.length === 1 && first?.numericId !== undefined) {
    return { ok: true, nodeId: first.numericId };
  }
  return { ok: false, token: trimmed };
}

export interface ParsedFromAllocation {
  readonly allocatedNodeIds: readonly number[];
  readonly variantSelections: ReadonlyMap<number, number>;
  readonly detectedTree?: Poe2dbAtlasTreeType | undefined;
}

/**
 * Parse `--from <ids-or-url>`: accepts either a poe2db Atlas/Genesis share URL or a comma-separated
 * list of node IDs / node names.
 */
export function parseFromAllocations(
  store: AtlasStore,
  tree: Poe2dbAtlasTreeType,
  rawFrom: string | undefined,
): ParsedFromAllocation {
  if (rawFrom === undefined || rawFrom.trim().length === 0) {
    return { allocatedNodeIds: [], variantSelections: new Map() };
  }
  const trimmed = rawFrom.trim();
  if (looksLikeUrl(trimmed)) {
    const decoded = decodeAtlasUrlOrThrow(trimmed);
    if (decoded.treeType !== tree) {
      throw atlasArgsError(
        `--from URL encodes a '${decoded.treeType}' tree, which conflicts with --tree '${tree}'.`,
      );
    }
    return {
      allocatedNodeIds: decoded.nodeIds,
      variantSelections: decoded.variantSelections,
      detectedTree: decoded.treeType,
    };
  }

  const tokens = splitTargetTokens([trimmed]);
  const ids: number[] = [];
  const unknown: string[] = [];
  for (const tok of tokens) {
    const resolved = resolveTreeNodeToken(store, tree, tok);
    if (resolved.ok) {
      ids.push(resolved.nodeId);
    } else {
      unknown.push(resolved.token);
    }
  }
  if (unknown.length > 0) {
    throw atlasArgsError(
      `Unknown --from node(s) on '${tree}' tree: ${unknown.map(echoArg).join(", ")}.`,
    );
  }
  return { allocatedNodeIds: ids, variantSelections: new Map() };
}

/**
 * Parse `--atlas-allocated <ids|url>` for Genesis dynamic point-cap calculation.
 * Accepts comma-separated numeric Atlas node IDs (e.g. `29245,53248,21252`) or a
 * `poe2db` Atlas tree share URL. Rejects blank values, non-Atlas URLs, non-numeric
 * tokens, prototype keys, and unknown/out-of-range Atlas node IDs.
 */
export function parseAtlasAllocatedFlag(
  store: AtlasStore,
  raw: string | undefined,
): readonly number[] {
  if (raw === undefined) {
    return [];
  }
  const trimmed = requireNonBlankFlag(raw, "--atlas-allocated");
  if (trimmed === undefined) {
    return [];
  }
  if (looksLikeUrl(trimmed)) {
    const decoded = decodeAtlasUrlOrThrow(trimmed);
    if (decoded.treeType !== "atlas") {
      throw atlasArgsError(
        `--atlas-allocated URL encodes a '${decoded.treeType}' tree, expected a poe2db Atlas tree URL.`,
      );
    }
    const invalidIds = decoded.nodeIds.filter((id) => !store.atlasById.has(id));
    if (invalidIds.length > 0) {
      throw atlasArgsError(
        `Unknown Atlas node ID(s) in --atlas-allocated URL: ${invalidIds.map((id) => echoArg(String(id))).join(", ")}.`,
      );
    }
    return [...new Set(decoded.nodeIds)];
  }

  const pieces = trimmed.split(",");
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const rawPiece of pieces) {
    const piece = rawPiece.trim();
    if (piece.length === 0 || isPrototypePollutionKey(piece) || !/^\d+$/.test(piece)) {
      throw atlasArgsError(
        `Invalid Atlas node ID '${echoArg(piece)}' in --atlas-allocated. Expected comma-separated numeric Atlas node IDs or a poe2db Atlas tree URL.`,
      );
    }
    const id = Number.parseInt(piece, 10);
    if (!Number.isSafeInteger(id) || !store.atlasById.has(id)) {
      throw atlasArgsError(
        `Unknown or out-of-range Atlas node ID '${echoArg(piece)}' in --atlas-allocated.`,
      );
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}
