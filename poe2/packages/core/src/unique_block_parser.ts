// SPDX-License-Identifier: GPL-3.0-only

export interface ParsedUniqueBlock {
  readonly name: string;
  readonly baseType: string;
  readonly league?: string | undefined;
  readonly source?: string | undefined;
  readonly variantCount: number;
  readonly implicits: readonly string[];
  readonly mods: readonly string[];
}

const UNIQUE_METADATA_PREFIXES: readonly string[] = [
  "Version:",
  "Selected Version:",
  "Variant:",
  "Base Variant:",
  "Selected Base Variant:",
  "Selected Variant Group:",
  "Has Variants:",
  "Selected Variant:",
  "Selected Variants:",
  "Has Alt Variant",
  "Selected Alt Variant",
  "Allow Duplicate Variants:",
  "Crafted:",
  "Limited to:",
  "Radius:",
  "Requires ",
  "LevelReq:",
  "Sockets:",
  "Unreleased:",
  "Upgrade:",
];

const VERSION_TAG_RE = /\{version:([^}]*)\}/gi;
const VARIANT_TAG_RE = /\{variant:([^}]*)\}/gi;
const CURRENT_LABEL_RE = /^current$/i;
const HISTORICAL_VARIANT_LABEL_RE =
  /^(?:pre\s+\d+\.\d+(?:\.\d+)?[a-z]?\.?|(?:legacy\s+)?\d+\.\d+(?:\.\d+)?[a-z]?\.?(?:\s+and\s+earlier)?)$/i;
const TRAILING_PRE_VERSION_RE = /\(\s*(?:pre\s+|legacy\s+)?\d+\.\d+(?:\.\d+)?[a-z]?\.?\s*\)\s*$/i;

function parseIdSpec(raw: string): number[] {
  const out: number[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number.parseInt(trimmed, 10);
      if (n > 0) {
        out.push(n);
      }
    }
  }
  return out;
}

function extractTagIds(line: string, re: RegExp): number[] | null {
  const scan = new RegExp(re.source, re.flags);
  let matched = false;
  const ids: number[] = [];
  for (let m = scan.exec(line); m !== null; m = scan.exec(line)) {
    matched = true;
    if (m[1] !== undefined) {
      ids.push(...parseIdSpec(m[1]));
    }
  }
  return matched ? ids : null;
}

function stripTag(line: string, re: RegExp): string {
  return line.replace(new RegExp(re.source, re.flags), "").trim();
}

function rewriteVariantTag(line: string, remappedIds: readonly number[]): string {
  const replacement = `{variant:${remappedIds.join(",")}}`;
  let replaced = false;
  return line
    .replace(new RegExp(VARIANT_TAG_RE.source, VARIANT_TAG_RE.flags), () => {
      if (!replaced) {
        replaced = true;
        return replacement;
      }
      return "";
    })
    .trim();
}

function isHistoricalOldVariantLabel(label: string): boolean {
  const trimmed = label.trim();
  return HISTORICAL_VARIANT_LABEL_RE.test(trimmed) || TRAILING_PRE_VERSION_RE.test(trimmed);
}

function resolveActiveVersionIndex(
  versionLabels: readonly string[],
  selectedVersion: number | undefined,
  rawModLines: readonly string[],
): number | null {
  for (let i = 0; i < versionLabels.length; i += 1) {
    const lbl = versionLabels[i];
    if (lbl !== undefined && CURRENT_LABEL_RE.test(lbl.trim())) {
      return i + 1;
    }
  }
  if (
    selectedVersion !== undefined &&
    Number.isInteger(selectedVersion) &&
    selectedVersion >= 1 &&
    selectedVersion <= versionLabels.length
  ) {
    return selectedVersion;
  }
  if (versionLabels.length > 0) {
    return versionLabels.length;
  }
  let maxSeen = 0;
  for (const line of rawModLines) {
    const ids = extractTagIds(line, VERSION_TAG_RE);
    if (ids !== null) {
      for (const id of ids) {
        if (id > maxSeen) {
          maxSeen = id;
        }
      }
    }
  }
  return maxSeen > 0 ? maxSeen : null;
}

interface VariantFilterPolicy {
  readonly active: boolean;
  readonly survivingVariantCount: number;
  readonly dropIndices: ReadonlySet<number>;
  readonly stripVariantTagWhenAllowed: ReadonlySet<number>;
  readonly stripAllVariantTags: boolean;
  readonly remapIndex: ReadonlyMap<number, number>;
}

function buildVariantFilterPolicy(variantLabels: readonly string[]): VariantFilterPolicy {
  const historicalOld = new Set<number>();
  const historicalCurrent = new Set<number>();
  const selectable = new Set<number>();

  for (let i = 0; i < variantLabels.length; i += 1) {
    const idx = i + 1;
    const label = (variantLabels[i] ?? "").trim();
    if (CURRENT_LABEL_RE.test(label)) {
      historicalCurrent.add(idx);
    } else if (isHistoricalOldVariantLabel(label)) {
      historicalOld.add(idx);
    } else {
      selectable.add(idx);
    }
  }

  // Only filter historical Variant: blocks when Current or Pre 0.x / 0.x.0 labels exist.
  if (historicalOld.size === 0 && historicalCurrent.size === 0) {
    return {
      active: false,
      survivingVariantCount: Math.max(1, variantLabels.length),
      dropIndices: new Set(),
      stripVariantTagWhenAllowed: new Set(),
      stripAllVariantTags: false,
      remapIndex: new Map(),
    };
  }

  // Purely historical Variant: list (no selectable options): keep only Current (or highest index)
  // and strip the historical `{variant:N}` prefix tag cleanly.
  if (selectable.size === 0) {
    const keepIdx =
      historicalCurrent.size > 0 ? Math.max(...historicalCurrent) : variantLabels.length;
    const dropIndices = new Set<number>();
    for (let i = 1; i <= variantLabels.length; i += 1) {
      if (i !== keepIdx) {
        dropIndices.add(i);
      }
    }
    return {
      active: true,
      survivingVariantCount: 1,
      dropIndices,
      stripVariantTagWhenAllowed: new Set([keepIdx]),
      stripAllVariantTags: true,
      remapIndex: new Map([[keepIdx, 1]]),
    };
  }

  // Mixed Variant: list (e.g. Guiding Palm, Morior Invictus, The Vertex):
  // drop obsolete historical indices, remap surviving selectable indices contiguously to 1..K,
  // and strip tags when only 1 selectable variant survives or a mod covers all surviving variants.
  const selectableSorted = [...selectable].sort((a, b) => a - b);
  const remapIndex = new Map<number, number>();
  for (let i = 0; i < selectableSorted.length; i += 1) {
    const oldIdx = selectableSorted[i];
    if (oldIdx !== undefined) {
      remapIndex.set(oldIdx, i + 1);
    }
  }
  return {
    active: historicalOld.size > 0 || historicalCurrent.size > 0,
    survivingVariantCount: selectableSorted.length,
    dropIndices: historicalOld,
    stripVariantTagWhenAllowed: historicalCurrent,
    stripAllVariantTags: selectableSorted.length <= 1,
    remapIndex,
  };
}

/**
 * Parse a single `[[ ... ]]` block from PoB2 `Data/Uniques/*.lua`, filtering historical
 * `Version:` / `{version:N}` and historical `Variant:` / `{variant:N}` lines while preserving
 * selectable multi-variant options (e.g. Controlled Metamorphosis, Mageblood, Megalomaniac)
 * and accurate `Implicits:` slicing.
 */
export function parseUniqueItemBlock(rawBlock: string): ParsedUniqueBlock {
  const lines = rawBlock
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0 && !/^Rarity:/i.test(ln));
  const name = lines[0] ?? "";
  const baseType = lines[1] ?? "";
  if (name.length === 0 || baseType.length === 0) {
    return { name, baseType, variantCount: 1, implicits: [], mods: [] };
  }

  let league: string | undefined;
  let source: string | undefined;
  let expectedImplicits = 0;
  let selectedVersion: number | undefined;
  const versionLabels: string[] = [];
  const variantLabels: string[] = [];
  const rawModEntries: Array<{ readonly line: string; readonly isImplicitSlot: boolean }> = [];
  let seenImplicitsHeader = false;
  let rawModsAfterImplicits = 0;

  for (const ln of lines.slice(2)) {
    if (ln.startsWith("League:")) {
      league = ln.slice("League:".length).trim();
    } else if (ln.startsWith("Source:")) {
      source = ln.slice("Source:".length).trim();
    } else if (ln.startsWith("Version:")) {
      versionLabels.push(ln.slice("Version:".length).trim());
    } else if (ln.startsWith("Selected Version:")) {
      const parsedVer = Number.parseInt(ln.slice("Selected Version:".length).trim(), 10);
      if (Number.isFinite(parsedVer) && parsedVer > 0) {
        selectedVersion = parsedVer;
      }
    } else if (ln.startsWith("Variant:")) {
      variantLabels.push(ln.slice("Variant:".length).trim());
    } else if (ln.startsWith("Implicits:")) {
      const parsedImp = Number.parseInt(ln.slice("Implicits:".length).trim(), 10);
      expectedImplicits = Number.isFinite(parsedImp) && parsedImp > 0 ? parsedImp : 0;
      seenImplicitsHeader = true;
      rawModsAfterImplicits = 0;
    } else if (!UNIQUE_METADATA_PREFIXES.some((prefix) => ln.startsWith(prefix))) {
      const isImplicitSlot = seenImplicitsHeader && rawModsAfterImplicits < expectedImplicits;
      if (seenImplicitsHeader) {
        rawModsAfterImplicits += 1;
      }
      rawModEntries.push({ line: ln, isImplicitSlot });
    }
  }

  const activeVersion = resolveActiveVersionIndex(
    versionLabels,
    selectedVersion,
    rawModEntries.map((e) => e.line),
  );
  const variantPolicy = buildVariantFilterPolicy(variantLabels);

  const implicits: string[] = [];
  const mods: string[] = [];

  for (const entry of rawModEntries) {
    let text = entry.line;

    // 1. Filter and strip `{version:...}` tags (always keep only active/Current version).
    const versionIds = extractTagIds(text, VERSION_TAG_RE);
    if (versionIds !== null) {
      if (activeVersion !== null && !versionIds.includes(activeVersion)) {
        continue;
      }
      text = stripTag(text, VERSION_TAG_RE);
    }

    // 2. Filter historical `{variant:...}` lines while keeping selectable variants cleanly remapped.
    if (variantPolicy.active) {
      const variantIds = extractTagIds(text, VARIANT_TAG_RE);
      if (variantIds !== null) {
        const surviving = variantIds.filter((id) => !variantPolicy.dropIndices.has(id));
        if (surviving.length === 0) {
          continue;
        }
        const onlyHistoricalCurrent = surviving.every((id) =>
          variantPolicy.stripVariantTagWhenAllowed.has(id),
        );
        if (variantPolicy.stripAllVariantTags || onlyHistoricalCurrent) {
          text = stripTag(text, VARIANT_TAG_RE);
        } else {
          const remappedSet = new Set<number>();
          for (const id of surviving) {
            const mapped = variantPolicy.remapIndex.get(id);
            if (mapped !== undefined) {
              remappedSet.add(mapped);
            }
          }
          const remapped = [...remappedSet].sort((a, b) => a - b);
          if (remapped.length === 0 || remapped.length >= variantPolicy.survivingVariantCount) {
            text = stripTag(text, VARIANT_TAG_RE);
          } else {
            text = rewriteVariantTag(text, remapped);
          }
        }
      }
    }

    if (text.length === 0) {
      continue;
    }
    if (entry.isImplicitSlot) {
      implicits.push(text);
    }
    mods.push(text);
  }

  return {
    name,
    baseType,
    ...(league !== undefined && league.length > 0 ? { league } : {}),
    ...(source !== undefined && source.length > 0 ? { source } : {}),
    variantCount: variantPolicy.survivingVariantCount,
    implicits,
    mods,
  };
}
