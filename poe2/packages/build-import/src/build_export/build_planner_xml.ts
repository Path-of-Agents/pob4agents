// SPDX-License-Identifier: GPL-3.0-only
import { asciiLowerSegment } from "../build_import/legacy_quest_xml_scan.js";
import { decodeXmlEntities } from "../build_import/xml_text.js";

export interface XmlTagBlock {
  readonly attrs: string;
  readonly inner: string;
  readonly selfClosing: boolean;
}

export interface ParsedXmlBuildMeta {
  readonly className: string;
  readonly ascendClassName: string;
  readonly level: number;
  readonly mainSocketGroup: number;
}

export interface ParsedXmlSpec {
  readonly index: number;
  readonly title: string;
  readonly treeVersion: string;
  readonly classId: number | undefined;
  readonly ascendClassId: number | undefined;
  readonly nodes: readonly number[];
  readonly ws1: ReadonlySet<number>;
  readonly ws2: ReadonlySet<number>;
  readonly ws3: ReadonlySet<number>;
  readonly invalidWeaponSets: readonly string[];
  readonly strNodes: ReadonlySet<number>;
  readonly dexNodes: ReadonlySet<number>;
  readonly intNodes: ReadonlySet<number>;
}

export interface ParsedXmlGem {
  readonly nameSpec: string;
  readonly gemId: string;
  readonly skillId: string;
  readonly variantId: string;
  readonly level: number | undefined;
  readonly quality: number | undefined;
  readonly enabled: boolean;
}

export interface ParsedXmlSkillGroup {
  readonly label: string;
  readonly slot: string;
  readonly source: string;
  readonly enabled: boolean;
  readonly gems: readonly ParsedXmlGem[];
}

export interface ParsedXmlSkillSet {
  readonly id: string;
  readonly title: string;
  readonly groups: readonly ParsedXmlSkillGroup[];
}

export interface ParsedXmlItemSlotRef {
  readonly slotName: string;
  readonly itemId: number;
}

export interface ParsedXmlItemSet {
  readonly id: string;
  readonly title: string;
  readonly slots: readonly ParsedXmlItemSlotRef[];
}

export interface ParsedXmlItemsSection {
  readonly activeItemSetId: string;
  readonly itemsById: ReadonlyMap<number, string>;
  readonly itemSets: readonly ParsedXmlItemSet[];
}

export interface ParsedXmlSkillsSection {
  readonly activeSkillSetId: string;
  readonly skillSets: readonly ParsedXmlSkillSet[];
}

function isTagNameBoundary(ch: string | undefined): boolean {
  return ch === undefined || ch === ">" || ch === "/" || /\s/.test(ch);
}

/**
 * Single-pass linear XML comment stripper (zero ReDoS, immune to nested/spliced comment bombs).
 */
export function stripXmlCommentsLinear(xmlText: string): string {
  if (!xmlText.includes("<!--")) {
    return xmlText;
  }
  const out: string[] = [];
  let cursor = 0;
  let inComment = false;
  while (cursor < xmlText.length) {
    if (!inComment) {
      const open = xmlText.indexOf("<!--", cursor);
      if (open < 0) {
        out.push(xmlText.slice(cursor));
        break;
      }
      out.push(xmlText.slice(cursor, open));
      cursor = open + 4;
      inComment = true;
    } else {
      const close = xmlText.indexOf("-->", cursor);
      if (close < 0) {
        break;
      }
      cursor = close + 3;
      inComment = false;
    }
  }
  return out.join("");
}

/** Find the closing `>` of an XML opening tag respecting quoted attribute values. */
function findOpenTagEnd(text: string, openStart: number): number {
  let quote = 0;
  for (let i = openStart + 1; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (quote !== 0) {
      if (code === quote) {
        quote = 0;
      }
      continue;
    }
    if (code === 34 || code === 39) {
      quote = code;
      continue;
    }
    if (code === 62) {
      return i;
    }
  }
  return -1;
}

/**
 * Linear scanner for non-nested XML tag blocks `<TagName .../>` or `<TagName ...>...</TagName>`.
 */
export function findAllXmlTagBlocks(text: string, tagName: string): XmlTagBlock[] {
  const blocks: XmlTagBlock[] = [];
  const lowerText = asciiLowerSegment(text);
  const lowerTag = asciiLowerSegment(tagName);
  const needle = `<${lowerTag}`;
  const closeNeedle = `</${lowerTag}`;
  let cursor = 0;

  while (cursor < text.length) {
    const open = lowerText.indexOf(needle, cursor);
    if (open < 0) {
      break;
    }
    const afterName = open + needle.length;
    if (!isTagNameBoundary(text[afterName])) {
      cursor = afterName;
      continue;
    }
    const openEnd = findOpenTagEnd(text, open);
    if (openEnd < 0) {
      break;
    }
    const rawInside = text.slice(afterName, openEnd);
    const trimmedInside = rawInside.trimEnd();
    const selfClosing = trimmedInside.endsWith("/");
    const attrs = selfClosing ? trimmedInside.slice(0, -1).trim() : rawInside.trim();
    if (selfClosing) {
      blocks.push({ attrs, inner: "", selfClosing: true });
      cursor = openEnd + 1;
      continue;
    }

    let closePos = lowerText.indexOf(closeNeedle, openEnd + 1);
    while (closePos >= 0) {
      const afterClose = closePos + closeNeedle.length;
      if (isTagNameBoundary(text[afterClose])) {
        const closeEnd = text.indexOf(">", afterClose);
        if (closeEnd >= 0) {
          blocks.push({
            attrs,
            inner: text.slice(openEnd + 1, closePos),
            selfClosing: false,
          });
          cursor = closeEnd + 1;
          break;
        }
      }
      closePos = lowerText.indexOf(closeNeedle, afterClose);
    }
    if (closePos < 0) {
      break;
    }
  }
  return blocks;
}

export function findFirstXmlTagBlock(text: string, tagName: string): XmlTagBlock | null {
  return findAllXmlTagBlocks(text, tagName)[0] ?? null;
}

/**
 * Linear, prototype-safe attribute parser for an XML tag's attribute substring.
 */
export function parseXmlAttrsMap(attrsText: string): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  let i = 0;
  const len = attrsText.length;

  while (i < len) {
    while (i < len && /\s/.test(attrsText[i] ?? "")) {
      i += 1;
    }
    if (i >= len) {
      break;
    }
    const nameStart = i;
    while (i < len && /[A-Za-z0-9_:-]/.test(attrsText[i] ?? "")) {
      i += 1;
    }
    const name = attrsText.slice(nameStart, i);
    if (name.length === 0) {
      i += 1;
      continue;
    }
    while (i < len && /\s/.test(attrsText[i] ?? "")) {
      i += 1;
    }
    if (attrsText[i] !== "=") {
      continue;
    }
    i += 1;
    while (i < len && /\s/.test(attrsText[i] ?? "")) {
      i += 1;
    }
    const quote = attrsText[i];
    if (quote !== '"' && quote !== "'") {
      while (i < len && !/\s/.test(attrsText[i] ?? "")) {
        i += 1;
      }
      continue;
    }
    i += 1;
    const valStart = i;
    const valEnd = attrsText.indexOf(quote, valStart);
    if (valEnd < 0) {
      break;
    }
    out.set(name.toLowerCase(), decodeXmlEntities(attrsText.slice(valStart, valEnd)));
    i = valEnd + 1;
  }
  return out;
}

export function parseIntCsvOrdered(raw: string | undefined): number[] {
  if (raw === undefined || raw.length === 0) {
    return [];
  }
  const out: number[] = [];
  const seen = new Set<number>();
  let current = 0;
  let inDigits = false;
  for (let i = 0; i <= raw.length; i += 1) {
    const code = i < raw.length ? raw.charCodeAt(i) : 0;
    if (code >= 48 && code <= 57) {
      current = current * 10 + (code - 48);
      inDigits = true;
    } else if (inDigits) {
      if (Number.isSafeInteger(current) && !seen.has(current)) {
        seen.add(current);
        out.push(current);
      }
      current = 0;
      inDigits = false;
    }
  }
  return out;
}

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

export function parseBuildHeaderMeta(cleanXml: string): ParsedXmlBuildMeta {
  const buildTag = findFirstXmlTagBlock(cleanXml, "Build");
  const attrs = buildTag !== null ? parseXmlAttrsMap(buildTag.attrs) : new Map<string, string>();
  const level = Math.max(1, Math.min(100, parseOptionalInt(attrs.get("level")) ?? 1));
  const mainSocketGroup = Math.max(1, parseOptionalInt(attrs.get("mainsocketgroup")) ?? 1);
  return {
    className: (attrs.get("classname") ?? "").trim(),
    ascendClassName: (attrs.get("ascendclassname") ?? "").trim(),
    level,
    mainSocketGroup,
  };
}

const VALID_XML_WEAPON_SET_SUFFIXES: ReadonlySet<string> = new Set(["1", "2", "3"]);

function collectInvalidWeaponSetIndices(specInner: string): string[] {
  const found = new Set<string>();
  const re = /<WeaponSet([^\s>/]+)(?=[\s>/]|$)/gi;
  let m = re.exec(specInner);
  while (m !== null) {
    const suffix = m[1] ?? "";
    if (suffix.length > 0 && !VALID_XML_WEAPON_SET_SUFFIXES.has(suffix)) {
      found.add(suffix);
    }
    m = re.exec(specInner);
  }
  return [...found].sort();
}

function parseWeaponSetNodeSet(specInner: string, wsNum: 1 | 2 | 3): Set<number> {
  const out = new Set<number>();
  for (const tag of findAllXmlTagBlocks(specInner, `WeaponSet${wsNum}`)) {
    const attrs = parseXmlAttrsMap(tag.attrs);
    for (const id of parseIntCsvOrdered(attrs.get("nodes"))) {
      out.add(id);
    }
  }
  return out;
}

function parseSpecAttributeOverrides(specInner: string): {
  readonly strNodes: Set<number>;
  readonly dexNodes: Set<number>;
  readonly intNodes: Set<number>;
} {
  const strNodes = new Set<number>();
  const dexNodes = new Set<number>();
  const intNodes = new Set<number>();
  for (const ov of findAllXmlTagBlocks(specInner, "Overrides")) {
    for (const attrTag of findAllXmlTagBlocks(ov.inner, "AttributeOverride")) {
      const attrs = parseXmlAttrsMap(attrTag.attrs);
      for (const id of parseIntCsvOrdered(attrs.get("strnodes"))) {
        strNodes.add(id);
      }
      for (const id of parseIntCsvOrdered(attrs.get("dexnodes"))) {
        dexNodes.add(id);
      }
      for (const id of parseIntCsvOrdered(attrs.get("intnodes"))) {
        intNodes.add(id);
      }
    }
  }
  return { strNodes, dexNodes, intNodes };
}

export function parseTreeSpecs(cleanXml: string): {
  readonly activeSpecIndex: number;
  readonly specs: readonly ParsedXmlSpec[];
} {
  const treeBlock = findFirstXmlTagBlock(cleanXml, "Tree");
  if (treeBlock === null) {
    return { activeSpecIndex: 1, specs: [] };
  }
  const treeAttrs = parseXmlAttrsMap(treeBlock.attrs);
  const specBlocks = findAllXmlTagBlocks(treeBlock.inner, "Spec");
  const rawActive = parseOptionalInt(treeAttrs.get("activespec")) ?? 1;
  const activeSpecIndex = rawActive >= 1 && rawActive <= specBlocks.length ? rawActive : 1;

  const specs: ParsedXmlSpec[] = [];
  for (let i = 0; i < specBlocks.length; i += 1) {
    const sb = specBlocks[i];
    if (sb === undefined) {
      continue;
    }
    const attrs = parseXmlAttrsMap(sb.attrs);
    const nodes = parseIntCsvOrdered(attrs.get("nodes"));
    const ws1 = parseWeaponSetNodeSet(sb.inner, 1);
    const ws2 = parseWeaponSetNodeSet(sb.inner, 2);
    const ws3 = parseWeaponSetNodeSet(sb.inner, 3);
    const invalidWeaponSets = collectInvalidWeaponSetIndices(sb.inner);
    const overrides = parseSpecAttributeOverrides(sb.inner);

    specs.push({
      index: i + 1,
      title: (attrs.get("title") ?? "").trim(),
      treeVersion: (attrs.get("treeversion") ?? "").trim(),
      classId: parseOptionalInt(attrs.get("classid")),
      ascendClassId: parseOptionalInt(attrs.get("ascendclassid")),
      nodes,
      ws1,
      ws2,
      ws3,
      invalidWeaponSets,
      strNodes: overrides.strNodes,
      dexNodes: overrides.dexNodes,
      intNodes: overrides.intNodes,
    });
  }
  return { activeSpecIndex, specs };
}

function parseSkillGroupsInRegion(region: string): ParsedXmlSkillGroup[] {
  const groups: ParsedXmlSkillGroup[] = [];
  for (const sb of findAllXmlTagBlocks(region, "Skill")) {
    const attrs = parseXmlAttrsMap(sb.attrs);
    const enabled = (attrs.get("enabled") ?? "true").trim().toLowerCase() !== "false";
    const gems: ParsedXmlGem[] = [];
    for (const gb of findAllXmlTagBlocks(sb.inner, "Gem")) {
      const gAttrs = parseXmlAttrsMap(gb.attrs);
      gems.push({
        nameSpec: (gAttrs.get("namespec") ?? "").trim(),
        gemId: (gAttrs.get("gemid") ?? "").trim(),
        skillId: (gAttrs.get("skillid") ?? "").trim(),
        variantId: (gAttrs.get("variantid") ?? "").trim(),
        level: parseOptionalInt(gAttrs.get("level")),
        quality: parseOptionalInt(gAttrs.get("quality")),
        enabled: (gAttrs.get("enabled") ?? "true").trim().toLowerCase() !== "false",
      });
    }
    groups.push({
      label: (attrs.get("label") ?? "").trim(),
      slot: (attrs.get("slot") ?? "").trim(),
      source: (attrs.get("source") ?? "").trim(),
      enabled,
      gems,
    });
  }
  return groups;
}

export function parseSkillsSection(cleanXml: string): ParsedXmlSkillsSection {
  const skillsBlock = findFirstXmlTagBlock(cleanXml, "Skills");
  if (skillsBlock === null) {
    return { activeSkillSetId: "1", skillSets: [] };
  }
  const skillsAttrs = parseXmlAttrsMap(skillsBlock.attrs);
  const activeSkillSetId = (skillsAttrs.get("activeskillset") ?? "1").trim() || "1";
  const setBlocks = findAllXmlTagBlocks(skillsBlock.inner, "SkillSet");
  if (setBlocks.length === 0) {
    const groups = parseSkillGroupsInRegion(skillsBlock.inner);
    return {
      activeSkillSetId: "1",
      skillSets: groups.length > 0 ? [{ id: "1", title: "", groups }] : [],
    };
  }
  const skillSets: ParsedXmlSkillSet[] = [];
  for (let i = 0; i < setBlocks.length; i += 1) {
    const sb = setBlocks[i];
    if (sb === undefined) {
      continue;
    }
    const attrs = parseXmlAttrsMap(sb.attrs);
    skillSets.push({
      id: (attrs.get("id") ?? String(i + 1)).trim() || String(i + 1),
      title: (attrs.get("title") ?? "").trim(),
      groups: parseSkillGroupsInRegion(sb.inner),
    });
  }
  return { activeSkillSetId, skillSets };
}

function parseSlotRefsInRegion(region: string): ParsedXmlItemSlotRef[] {
  const slots: ParsedXmlItemSlotRef[] = [];
  for (const sb of findAllXmlTagBlocks(region, "Slot")) {
    const attrs = parseXmlAttrsMap(sb.attrs);
    const slotName = (attrs.get("name") ?? "").trim();
    const itemId = parseOptionalInt(attrs.get("itemid")) ?? 0;
    if (slotName.length > 0 && itemId > 0) {
      slots.push({ slotName, itemId });
    }
  }
  return slots;
}

export function parseItemsSection(cleanXml: string): ParsedXmlItemsSection {
  const itemsBlock = findFirstXmlTagBlock(cleanXml, "Items");
  if (itemsBlock === null) {
    return { activeItemSetId: "1", itemsById: new Map(), itemSets: [] };
  }
  const itemsAttrs = parseXmlAttrsMap(itemsBlock.attrs);
  const activeItemSetId = (itemsAttrs.get("activeitemset") ?? "1").trim() || "1";

  const itemsById = new Map<number, string>();
  for (const ib of findAllXmlTagBlocks(itemsBlock.inner, "Item")) {
    const attrs = parseXmlAttrsMap(ib.attrs);
    const id = parseOptionalInt(attrs.get("id")) ?? 0;
    if (id > 0) {
      const rawText = decodeXmlEntities(ib.inner).trim();
      if (rawText.length > 0) {
        itemsById.set(id, rawText);
      }
    }
  }

  const setBlocks = findAllXmlTagBlocks(itemsBlock.inner, "ItemSet");
  if (setBlocks.length === 0) {
    const slots = parseSlotRefsInRegion(itemsBlock.inner);
    return {
      activeItemSetId: "1",
      itemsById,
      itemSets: slots.length > 0 ? [{ id: "1", title: "", slots }] : [],
    };
  }
  const itemSets: ParsedXmlItemSet[] = [];
  for (let i = 0; i < setBlocks.length; i += 1) {
    const sb = setBlocks[i];
    if (sb === undefined) {
      continue;
    }
    const attrs = parseXmlAttrsMap(sb.attrs);
    itemSets.push({
      id: (attrs.get("id") ?? String(i + 1)).trim() || String(i + 1),
      title: (attrs.get("title") ?? "").trim(),
      slots: parseSlotRefsInRegion(sb.inner),
    });
  }
  return { activeItemSetId, itemsById, itemSets };
}
