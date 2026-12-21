// SPDX-License-Identifier: GPL-3.0-only
import { getPatch10RemovedGemNote, parseTreeVersionTuple } from "@pob4agents/game-data";
import { findActiveSpecAttrs } from "./xml_spec_scan.js";

const TREE_VERSION_ATTR_RE = /\btreeVersion\s*=\s*"([^"]+)"/i;
const GEM_NAME_SPEC_RE = /<Gem\b[^>]*\bnameSpec\s*=\s*"([^"]+)"/gi;

/**
 * True iff `treeVersion` parses as an explicit legacy `0.x` tree version (`0_1`, `0_4`, `0_5`, etc.).
 */
export function isExplicitLegacyZeroXTree(treeVersion: string | undefined | null): boolean {
  if (treeVersion === undefined || treeVersion === null) {
    return false;
  }
  const trimmed = treeVersion.trim();
  if (trimmed.length === 0) {
    return false;
  }
  const tuple = parseTreeVersionTuple(trimmed);
  return tuple !== null && tuple[0] === 0;
}

function extractActiveTreeVersion(xml: string): string | undefined {
  const activeAttrs = findActiveSpecAttrs(xml);
  if (activeAttrs !== undefined) {
    const m = TREE_VERSION_ATTR_RE.exec(activeAttrs);
    if (m?.[1] !== undefined) {
      return m[1].trim();
    }
  }
  const fallback = TREE_VERSION_ATTR_RE.exec(xml);
  return fallback?.[1]?.trim();
}

function unescapeBasicXmlAttr(raw: string): string {
  return raw
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/**
 * Inspect imported `<PathOfBuilding2>` XML for pre-1.0 (`0.x`) passive tree versions or
 * Patch 1.0 removed gems, returning a `[stale-pre-1.0-build]` banner warning when matched.
 */
export function detectStalePre10BuildWarnings(xml: string): readonly string[] {
  const treeVersion = extractActiveTreeVersion(xml);
  const isLegacyTree = isExplicitLegacyZeroXTree(treeVersion);

  const removedGems = new Set<string>();
  GEM_NAME_SPEC_RE.lastIndex = 0;
  let match = GEM_NAME_SPEC_RE.exec(xml);
  while (match !== null) {
    const rawName = match[1];
    if (rawName !== undefined && rawName.trim().length > 0) {
      const name = unescapeBasicXmlAttr(rawName).trim();
      if (getPatch10RemovedGemNote(name) !== undefined) {
        removedGems.add(name);
      }
    }
    match = GEM_NAME_SPEC_RE.exec(xml);
  }

  if (!isLegacyTree && removedGems.size === 0) {
    return [];
  }

  const reasons: string[] = [];
  if (isLegacyTree && treeVersion !== undefined) {
    reasons.push(`legacy treeVersion='${treeVersion}'`);
  }
  if (removedGems.size > 0) {
    const sorted = [...removedGems].sort();
    const preview = sorted.slice(0, 6).join(", ");
    const tail = sorted.length > 6 ? `, +${sorted.length - 6} more` : "";
    reasons.push(`Patch 1.0 removed gem(s): ${preview}${tail}`);
  }

  return [
    `[stale-pre-1.0-build] Imported build appears to target pre-1.0 PoE2 (${reasons.join("; ")}). Tree nodes, quest rewards, and gem setups may be outdated for PoE2 1.0.`,
  ];
}
