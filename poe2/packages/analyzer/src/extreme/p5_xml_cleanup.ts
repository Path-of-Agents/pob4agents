// SPDX-License-Identifier: GPL-3.0-only
import { decodeXmlEntities, partitionItemBondedLines } from "@pob4agents/build-import";
import { findXmlOpenTagEnd } from "@pob4agents/game-data";

interface XmlItemSpan {
  readonly start: number;
  readonly end: number;
  readonly openTag: string;
  readonly body: string;
  readonly closeTag: string;
  readonly id: string;
}

function isTagBoundary(code: number): boolean {
  return (
    Number.isNaN(code) ||
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 62 ||
    code === 47
  );
}

function readAttrLinear(attrs: string, attrName: string): string {
  const needle = `${attrName.toLowerCase()}=`;
  const low = attrs.toLowerCase();
  let cursor = 0;
  while (cursor < low.length) {
    const idx = low.indexOf(needle, cursor);
    if (idx < 0) {
      return "";
    }
    const prev = idx > 0 ? low.charCodeAt(idx - 1) : 32;
    if (prev !== 32 && prev !== 9 && prev !== 10 && prev !== 13) {
      cursor = idx + needle.length;
      continue;
    }
    const quoteIdx = idx + needle.length;
    const quoteChar = attrs.charCodeAt(quoteIdx);
    if (quoteChar !== 34 && quoteChar !== 39) {
      cursor = quoteIdx;
      continue;
    }
    const valStart = quoteIdx + 1;
    const valEnd = attrs.indexOf(quoteChar === 34 ? '"' : "'", valStart);
    return valEnd > valStart ? attrs.slice(valStart, valEnd) : "";
  }
  return "";
}

function escapeXmlTextPreservingLines(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function scanOpeningTagAttrs(xml: string, tagName: string): readonly string[] {
  const results: string[] = [];
  const low = xml.toLowerCase();
  const needle = `<${tagName.toLowerCase()}`;
  const needleLen = needle.length;
  let cursor = 0;
  while (cursor < low.length) {
    const openIdx = low.indexOf(needle, cursor);
    if (openIdx < 0) {
      break;
    }
    if (!isTagBoundary(low.charCodeAt(openIdx + needleLen))) {
      cursor = openIdx + needleLen;
      continue;
    }
    const tagEnd = findXmlOpenTagEnd(xml, openIdx);
    if (tagEnd < 0) {
      break;
    }
    const gtIdx = tagEnd - 1;
    const rawEnd = xml.charCodeAt(gtIdx - 1) === 47 ? gtIdx - 1 : gtIdx;
    results.push(xml.slice(openIdx + needleLen, rawEnd));
    cursor = tagEnd;
  }
  return results;
}

function scanItemSpans(xml: string): readonly XmlItemSpan[] {
  const spans: XmlItemSpan[] = [];
  const low = xml.toLowerCase();
  const openNeedle = "<item";
  const closeNeedle = "</item>";
  let cursor = 0;
  while (cursor < low.length) {
    const openIdx = low.indexOf(openNeedle, cursor);
    if (openIdx < 0) {
      break;
    }
    if (!isTagBoundary(low.charCodeAt(openIdx + openNeedle.length))) {
      cursor = openIdx + openNeedle.length;
      continue;
    }
    const tagEnd = findXmlOpenTagEnd(xml, openIdx);
    if (tagEnd < 0) {
      break;
    }
    const gtIdx = tagEnd - 1;
    if (xml.charCodeAt(gtIdx - 1) === 47) {
      cursor = tagEnd;
      continue;
    }
    const closeIdx = low.indexOf(closeNeedle, tagEnd);
    if (closeIdx < 0) {
      break;
    }
    const attrs = xml.slice(openIdx + openNeedle.length, gtIdx);
    const end = closeIdx + closeNeedle.length;
    spans.push({
      start: openIdx,
      end,
      openTag: xml.slice(openIdx, tagEnd),
      body: xml.slice(tagEnd, closeIdx),
      closeTag: xml.slice(closeIdx, end),
      id: readAttrLinear(attrs, "id").trim(),
    });
    cursor = end;
  }
  return spans;
}

/**
 * Collect all `<Item id="...">` IDs present in build XML (e.g. before P5 stacking begins).
 */
export function collectXmlItemIds(xml: string): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const span of scanItemSpans(xml)) {
    if (span.id.length > 0) {
      ids.add(span.id);
    }
  }
  return ids;
}

function collectReferencedItemIdsAndSlots(xml: string): {
  readonly referencedIds: ReadonlySet<string>;
  readonly itemIdToSlot: ReadonlyMap<string, string>;
} {
  const referencedIds = new Set<string>();
  const itemIdToSlot = new Map<string, string>();

  // Covers every <Slot> across ALL <ItemSet> blocks (active, inactive, [Squire], Swap, Set 3).
  for (const attrs of scanOpeningTagAttrs(xml, "slot")) {
    const id = readAttrLinear(attrs, "itemId").trim();
    const name = decodeXmlEntities(readAttrLinear(attrs, "name")).trim();
    if (id.length > 0 && id !== "0") {
      referencedIds.add(id);
      if (name.length > 0 && !itemIdToSlot.has(id)) {
        itemIdToSlot.set(id, name);
      }
    }
  }

  // Covers tree jewel <Socket nodeId="..." itemId="..."/> bindings.
  for (const attrs of scanOpeningTagAttrs(xml, "socket")) {
    const id = readAttrLinear(attrs, "itemId").trim();
    const nodeId = readAttrLinear(attrs, "nodeId").trim();
    if (id.length > 0 && id !== "0") {
      referencedIds.add(id);
      if (nodeId.length > 0 && !itemIdToSlot.has(id)) {
        itemIdToSlot.set(id, `Jewel ${nodeId}`);
      }
    }
  }

  // Covers item-granted skill references <Skill source="Item:<id>:..."/>.
  for (const attrs of scanOpeningTagAttrs(xml, "skill")) {
    const src = readAttrLinear(attrs, "source").trim();
    const match = /^Item:(\d+):/i.exec(src);
    if (match?.[1] !== undefined) {
      referencedIds.add(match[1]);
    }
  }

  return { referencedIds, itemIdToSlot };
}

const IMPLICITS_HDR_RE = /^Implicits:\s*(\d+)\s*$/i;
const TRAILING_FLAG_LINES: ReadonlySet<string> = new Set([
  "mirrored",
  "sanctified",
  "corrupted",
  "twice corrupted",
  "unidentified",
]);

/**
 * Compute 1-based `<ModRange id="k">` indices of removed lines matching PoB2
 * `Classes/ItemsTab.lua:1267,1378-1402` list order:
 * `[enchantModLines, runeModLines, implicitModLines, explicitModLines]`.
 */
function collectRemovedModIndices(
  decodedText: string,
  inactiveBondedLines: readonly string[],
): ReadonlySet<number> {
  if (inactiveBondedLines.length === 0) {
    return new Set<number>();
  }
  const lines = decodedText.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const enchantRemoved: boolean[] = [];
  const runeRemoved: boolean[] = [];
  const implicitRemoved: boolean[] = [];
  const explicitRemoved: boolean[] = [];

  let implicitCount: number | null = null;
  let seenImplicitLines = 0;
  let removedCursor = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (implicitCount === null) {
      const m = IMPLICITS_HDR_RE.exec(trimmed);
      if (m?.[1] !== undefined) {
        implicitCount = Number.parseInt(m[1], 10);
      }
      continue;
    }
    if (trimmed.length === 0) {
      continue;
    }
    const low = trimmed.toLowerCase();
    // PoB2 Item.lua:2267,2274 outputs `Requires Class ...` between enchantModLines and
    // implicitModLines without counting it in `Implicits:` or `<ModRange>` indices.
    if (low.startsWith("requires class ")) {
      continue;
    }
    if (seenImplicitLines >= implicitCount && TRAILING_FLAG_LINES.has(low)) {
      continue;
    }
    const isRemoved =
      removedCursor < inactiveBondedLines.length && trimmed === inactiveBondedLines[removedCursor];
    if (isRemoved) {
      removedCursor += 1;
    }

    if (seenImplicitLines < implicitCount) {
      seenImplicitLines += 1;
      if (low.includes("{rune}")) {
        runeRemoved.push(isRemoved);
      } else if (low.includes("{enchant}")) {
        enchantRemoved.push(isRemoved);
      } else {
        implicitRemoved.push(isRemoved);
      }
    } else {
      explicitRemoved.push(isRemoved);
    }
  }

  const ordered = [...enchantRemoved, ...runeRemoved, ...implicitRemoved, ...explicitRemoved];
  const removedIndices = new Set<number>();
  for (let i = 0; i < ordered.length; i += 1) {
    if (ordered[i] === true) {
      removedIndices.add(i + 1);
    }
  }
  return removedIndices;
}

function replaceIdAttrInTagLinear(tagText: string, newId: number): string {
  const low = tagText.toLowerCase();
  const needle = "id=";
  let cursor = 0;
  while (cursor < low.length) {
    const idx = low.indexOf(needle, cursor);
    if (idx < 0) {
      return tagText;
    }
    const prev = idx > 0 ? low.charCodeAt(idx - 1) : 32;
    if (prev !== 32 && prev !== 9 && prev !== 10 && prev !== 13) {
      cursor = idx + needle.length;
      continue;
    }
    const quoteIdx = idx + needle.length;
    const quoteChar = tagText.charCodeAt(quoteIdx);
    if (quoteChar !== 34 && quoteChar !== 39) {
      cursor = quoteIdx;
      continue;
    }
    const valStart = quoteIdx + 1;
    const valEnd = tagText.indexOf(quoteChar === 34 ? '"' : "'", valStart);
    if (valEnd <= valStart) {
      return tagText;
    }
    return `${tagText.slice(0, valStart)}${String(newId)}${tagText.slice(valEnd)}`;
  }
  return tagText;
}

/**
 * Linear O(n) `<ModRange id="k" .../>` re-indexer (zero regex backtracking):
 * drops entries whose `id` is in `removedIndices`, and shifts all subsequent `id`s down by
 * the count of strictly smaller removed indices.
 */
function remapModRangeTailLinear(tailPart: string, removedIndices: ReadonlySet<number>): string {
  if (tailPart.length === 0 || removedIndices.size === 0) {
    return tailPart;
  }
  const low = tailPart.toLowerCase();
  const needle = "<modrange";
  let out = "";
  let cursor = 0;
  let scanFrom = 0;
  let changed = false;

  while (scanFrom < low.length) {
    const openIdx = low.indexOf(needle, scanFrom);
    if (openIdx < 0) {
      break;
    }
    if (!isTagBoundary(low.charCodeAt(openIdx + needle.length))) {
      scanFrom = openIdx + needle.length;
      continue;
    }
    const tagEnd = findXmlOpenTagEnd(tailPart, openIdx);
    if (tagEnd < 0) {
      break;
    }
    const gtIdx = tagEnd - 1;
    const rawAttrEnd = tailPart.charCodeAt(gtIdx - 1) === 47 ? gtIdx - 1 : gtIdx;
    const attrs = tailPart.slice(openIdx + needle.length, rawAttrEnd);
    const idRaw = readAttrLinear(attrs, "id").trim();
    if (!/^\d+$/.test(idRaw)) {
      scanFrom = tagEnd;
      continue;
    }
    const idNum = Number.parseInt(idRaw, 10);
    if (removedIndices.has(idNum)) {
      let removeStart = openIdx;
      while (
        removeStart > cursor &&
        (tailPart.charCodeAt(removeStart - 1) === 32 || tailPart.charCodeAt(removeStart - 1) === 9)
      ) {
        removeStart -= 1;
      }
      let removeEnd = tagEnd;
      if (tailPart.startsWith("\r\n", removeEnd)) {
        removeEnd += 2;
      } else if (tailPart.charCodeAt(removeEnd) === 10) {
        removeEnd += 1;
      }
      out += tailPart.slice(cursor, removeStart);
      cursor = removeEnd;
      scanFrom = removeEnd;
      changed = true;
      continue;
    }

    let shift = 0;
    for (const r of removedIndices) {
      if (r < idNum) {
        shift += 1;
      }
    }
    if (shift > 0) {
      const updatedTag = replaceIdAttrInTagLinear(tailPart.slice(openIdx, tagEnd), idNum - shift);
      out += tailPart.slice(cursor, openIdx) + updatedTag;
      cursor = tagEnd;
      changed = true;
    }
    scanFrom = tagEnd;
  }

  if (!changed) {
    return tailPart;
  }
  return out + tailPart.slice(cursor);
}

function sanitizeItemBlockBodyForNonShaman(body: string, slotName: string): string {
  if (slotName.length === 0) {
    return body;
  }
  const low = body.toLowerCase();
  const childTagIdx = low.indexOf("<modrange");
  const textPart = childTagIdx >= 0 ? body.slice(0, childTagIdx) : body;
  const tailPart = childTagIdx >= 0 ? body.slice(childTagIdx) : "";
  if (!textPart.includes("Bonded:")) {
    return body;
  }
  const hasLeadingNewline = textPart.startsWith("\r\n") || textPart.startsWith("\n");
  const hasTrailingNewline = textPart.endsWith("\n");
  const decoded = decodeXmlEntities(textPart);
  const part = partitionItemBondedLines(slotName, decoded);
  if (part.inactiveBondedLines.length === 0) {
    return body;
  }
  const removedModIndices = collectRemovedModIndices(decoded, part.inactiveBondedLines);
  const remappedTail = remapModRangeTailLinear(tailPart, removedModIndices);
  let cleaned = escapeXmlTextPreservingLines(part.cleanedWithoutInactive);
  if (hasLeadingNewline && !cleaned.startsWith("\n") && !cleaned.startsWith("\r\n")) {
    cleaned = `\n${cleaned}`;
  }
  if (hasTrailingNewline && !cleaned.endsWith("\n")) {
    cleaned = `${cleaned}\n`;
  }
  return `${cleaned}${remappedTail}`;
}

export interface SanitizeExtremeExportXmlOptions {
  readonly xml: string;
  readonly originalItemIds: ReadonlySet<string>;
  readonly ascendClassName: string;
  readonly canUseBonded?: boolean | undefined;
}

/**
 * Post-export XML sanitizer for Phase P5 tier exports:
 * 1. Prunes orphan intermediate cloned `<Item id="N">` nodes created during stacked rune/item
 *    edits (STRICTLY requiring `!originalItemIds.has(N)` AND unreferenced by ANY `<ItemSet>/<Slot>`,
 *    `<Socket>`, or `<Skill source="Item:N:...">`, so original spare items, inactive `[Squire]` sets,
 *    and weapon-swap sets are never touched).
 * 2. Strips PoB2 `Item:UpdateRunes()` re-injected inactive `Bonded:` lines from cloned/mutated items
 *    on non-Shaman builds via `@pob4agents/build-import`'s `partitionItemBondedLines` SSOT
 *    (preserving Shaman `Bonded:` lines and Body Armour `Fox Idol` local Idol `Bonded:` lines).
 */
export function sanitizeExtremeClonedItemsXml(opts: SanitizeExtremeExportXmlOptions): string {
  const spans = scanItemSpans(opts.xml);
  if (spans.length === 0) {
    return opts.xml;
  }
  const { referencedIds, itemIdToSlot } = collectReferencedItemIdsAndSlots(opts.xml);
  const allowBonded =
    opts.canUseBonded === true || opts.ascendClassName.trim().toLowerCase() === "shaman";

  let out = "";
  let cursor = 0;
  let changed = false;

  for (const span of spans) {
    const isNewClone = span.id.length > 0 && !opts.originalItemIds.has(span.id);
    const isReferenced = span.id.length > 0 && referencedIds.has(span.id);

    if (isNewClone && !isReferenced) {
      let removeStart = span.start;
      while (
        removeStart > cursor &&
        (opts.xml.charCodeAt(removeStart - 1) === 32 || opts.xml.charCodeAt(removeStart - 1) === 9)
      ) {
        removeStart -= 1;
      }
      let removeEnd = span.end;
      if (opts.xml.startsWith("\r\n", removeEnd)) {
        removeEnd += 2;
      } else if (opts.xml.charCodeAt(removeEnd) === 10) {
        removeEnd += 1;
      }
      out += opts.xml.slice(cursor, removeStart);
      cursor = removeEnd;
      changed = true;
      continue;
    }

    if (!allowBonded) {
      const slotName = itemIdToSlot.get(span.id) ?? "";
      if (slotName.length > 0) {
        const sanitizedBody = sanitizeItemBlockBodyForNonShaman(span.body, slotName);
        if (sanitizedBody !== span.body) {
          out += opts.xml.slice(cursor, span.start);
          out += `${span.openTag}${sanitizedBody}${span.closeTag}`;
          cursor = span.end;
          changed = true;
        }
      }
    }
  }

  if (!changed) {
    return opts.xml;
  }
  out += opts.xml.slice(cursor);
  return out;
}
