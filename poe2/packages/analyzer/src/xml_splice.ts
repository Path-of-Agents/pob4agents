// SPDX-License-Identifier: GPL-3.0-only
import { decodeXmlEntities, escapeXmlText } from "@pob4agents/build-import";
import type { CatalogGemEntry } from "@pob4agents/game-data";
import { type GameDataStore, getGameDataStore } from "@pob4agents/game-store";
import { removeTagWithIndentLine } from "./xml_spec_helpers.js";
import {
  findFirstXmlTag,
  findXmlTagBlocks,
  parseXmlAttributes,
  removeTagAttribute,
  setTagAttribute,
  type XmlTagBlock,
} from "./xml_utils.js";

const JEWEL_SLOT_RE = /^Jewel\s+(\d+)$/i;
const SKILL_ITEM_SOURCE_RE = /^Item:(\d+):(.*)$/;
const ITEM_META_LINE_RE =
  /^(?:Rarity|Unique ID|Item Level|Quality|Sockets|LevelReq|Implicits|Variant|Selected Variant|Crafted|Prefix|Suffix|Radius|Limited to|----)/i;

export type CompareDimensionKey = "items" | "tree" | "main_skill" | "supports" | "config";

export interface SpliceDimensionXmlOptions {
  readonly engineDir?: string | undefined;
  readonly gems?:
    | readonly Pick<CatalogGemEntry, "gemId" | "skillId" | "variantId" | "name" | "isSupport">[]
    | undefined;
}

interface GemRoleIndex {
  readonly byGemId: ReadonlyMap<string, boolean>;
  readonly bySkillId: ReadonlyMap<string, boolean>;
  readonly byVariantId: ReadonlyMap<string, boolean>;
  readonly byName: ReadonlyMap<string, boolean | "ambiguous">;
}

interface ParsedItemMeta {
  readonly id: number;
  readonly name: string;
  readonly grantsSkill: boolean;
}

interface ParsedItemCatalog {
  readonly itemsById: ReadonlyMap<number, ParsedItemMeta>;
  readonly slotItemByName: ReadonlyMap<string, number>;
  readonly socketItemByNodeId: ReadonlyMap<number, number>;
}

const EMPTY_GEM_ROLE_INDEX: GemRoleIndex = {
  byGemId: new Map(),
  bySkillId: new Map(),
  byVariantId: new Map(),
  byName: new Map(),
};

const GEM_ROLE_INDEX_CACHE = new WeakMap<GameDataStore, GemRoleIndex>();

function replaceXmlSection(mainXml: string, refXml: string, tagName: string): string {
  const refBlock = findFirstXmlTag(refXml, tagName);
  if (refBlock === null) {
    return mainXml;
  }
  const mainBlock = findFirstXmlTag(mainXml, tagName);
  if (mainBlock !== null) {
    return `${mainXml.slice(0, mainBlock.start)}${refBlock.full}${mainXml.slice(mainBlock.end)}`;
  }
  const rootCloseIdx = mainXml.lastIndexOf("</PathOfBuilding2>");
  if (rootCloseIdx >= 0) {
    return `${mainXml.slice(0, rootCloseIdx)}${refBlock.full}${mainXml.slice(rootCloseIdx)}`;
  }
  return mainXml;
}

function parsePositiveInt(raw: string | undefined): number {
  const trimmed = raw?.trim() ?? "";
  return /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : 0;
}

function normalizeGemIdKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^metadata\/items\/gem\//, "metadata/items/gems/");
}

function stripSupportSuffix(raw: string): string {
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === " " || raw[end - 1] === "\t")) {
    end -= 1;
  }
  if (end >= 7 && raw.slice(end - 7, end) === "support") {
    const before = end - 7;
    if (before > 0 && (raw[before - 1] === " " || raw[before - 1] === "\t")) {
      let cut = before;
      while (cut > 0 && (raw[cut - 1] === " " || raw[cut - 1] === "\t")) {
        cut -= 1;
      }
      return raw.slice(0, cut);
    }
  }
  return raw.slice(0, end);
}

function buildGemRoleIndexFromEntries(
  entries: readonly Pick<
    CatalogGemEntry,
    "gemId" | "skillId" | "variantId" | "name" | "isSupport"
  >[],
): GemRoleIndex {
  const byGemId = new Map<string, boolean>();
  const bySkillId = new Map<string, boolean>();
  const byVariantId = new Map<string, boolean>();
  const byName = new Map<string, boolean | "ambiguous">();

  const putName = (rawName: string, isSupport: boolean): void => {
    const key = rawName.trim().toLowerCase();
    if (key.length === 0) return;
    const prev = byName.get(key);
    if (prev === undefined) {
      byName.set(key, isSupport);
    } else if (prev !== isSupport) {
      byName.set(key, "ambiguous");
    }
  };

  for (const entry of entries) {
    const gemKey = normalizeGemIdKey(entry.gemId);
    if (gemKey.length > 0 && !byGemId.has(gemKey)) {
      byGemId.set(gemKey, entry.isSupport);
    }
    const skillKey = entry.skillId.trim().toLowerCase();
    if (skillKey.length > 0 && !bySkillId.has(skillKey)) {
      bySkillId.set(skillKey, entry.isSupport);
    }
    const variantKey = entry.variantId.trim().toLowerCase();
    if (variantKey.length > 0 && !byVariantId.has(variantKey)) {
      byVariantId.set(variantKey, entry.isSupport);
    }
    putName(entry.name, entry.isSupport);
  }
  return { byGemId, bySkillId, byVariantId, byName };
}

function getGemRoleIndex(options?: SpliceDimensionXmlOptions): GemRoleIndex {
  if (options?.gems !== undefined) {
    return buildGemRoleIndexFromEntries(options.gems);
  }
  try {
    const store = getGameDataStore(
      options?.engineDir !== undefined ? { engineDir: options.engineDir } : {},
    );
    const cached = GEM_ROLE_INDEX_CACHE.get(store);
    if (cached !== undefined) {
      return cached;
    }
    const entries: Array<
      Pick<CatalogGemEntry, "gemId" | "skillId" | "variantId" | "name" | "isSupport">
    > = [...store.getGems()];
    if (options?.engineDir !== undefined && options.engineDir.trim().length > 0) {
      const luaSrc = store.getGemLuaSource();
      for (const g of luaSrc.gems) {
        entries.push({
          gemId: g.gemId,
          skillId: g.grantedEffectId,
          variantId: "",
          name: g.name,
          isSupport: g.isSupport,
        });
      }
    }
    const index = buildGemRoleIndexFromEntries(entries);
    GEM_ROLE_INDEX_CACHE.set(store, index);
    return index;
  } catch {
    return EMPTY_GEM_ROLE_INDEX;
  }
}

function parseExplicitSupportAttr(attrs: Readonly<Record<string, string>>): boolean | undefined {
  const raw = (attrs.support ?? attrs.isSupport)?.trim().toLowerCase();
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return undefined;
}

function isSupportGemTag(header: string, roleIndex: GemRoleIndex): boolean {
  const attrs = parseXmlAttributes(header);
  const explicit = parseExplicitSupportAttr(attrs);
  if (explicit !== undefined) {
    return explicit;
  }

  const gemId = normalizeGemIdKey(decodeXmlEntities(attrs.gemId ?? ""));
  if (gemId.length > 0) {
    const byGem = roleIndex.byGemId.get(gemId);
    if (byGem !== undefined) return byGem;
  }
  const skillId = decodeXmlEntities(attrs.skillId ?? "")
    .trim()
    .toLowerCase();
  if (skillId.length > 0) {
    const bySkill = roleIndex.bySkillId.get(skillId);
    if (bySkill !== undefined) return bySkill;
  }
  const variantId = decodeXmlEntities(attrs.variantId ?? "")
    .trim()
    .toLowerCase();
  if (variantId.length > 0) {
    const byVariant = roleIndex.byVariantId.get(variantId);
    if (byVariant !== undefined) return byVariant;
  }
  const nameSpec = decodeXmlEntities(attrs.nameSpec ?? "")
    .trim()
    .toLowerCase();
  if (nameSpec.length > 0) {
    const byName =
      roleIndex.byName.get(nameSpec) ?? roleIndex.byName.get(stripSupportSuffix(nameSpec));
    if (typeof byName === "boolean") return byName;
  }

  return (
    nameSpec.includes("support") ||
    skillId.includes("support") ||
    gemId.includes("support") ||
    variantId.includes("support")
  );
}

function extractItemDisplayName(rawItemText: string): string {
  const lines = rawItemText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const headerLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith("Rarity:")) continue;
    if (ITEM_META_LINE_RE.test(line)) break;
    headerLines.push(line);
    if (headerLines.length >= 2) break;
  }
  return decodeXmlEntities(headerLines.join(", "));
}

function parseItemCatalogFromXml(xml: string): ParsedItemCatalog {
  const itemsById = new Map<number, ParsedItemMeta>();
  const slotItemByName = new Map<string, number>();
  const socketItemByNodeId = new Map<number, number>();

  const itemsBlock = findFirstXmlTag(xml, "Items");
  if (itemsBlock !== null) {
    for (const itemBlock of findXmlTagBlocks(itemsBlock.inner, "Item")) {
      const id = parsePositiveInt(parseXmlAttributes(itemBlock.header).id);
      if (id <= 0) continue;
      itemsById.set(id, {
        id,
        name: extractItemDisplayName(itemBlock.inner),
        grantsSkill: /\bGrants Skill:/i.test(itemBlock.inner),
      });
    }

    const applySlotBlock = (slotBlock: XmlTagBlock): void => {
      const sAttrs = parseXmlAttributes(slotBlock.header);
      const slotName = decodeXmlEntities(sAttrs.name ?? "").trim();
      const itemId = parsePositiveInt(sAttrs.itemId);
      if (slotName.length === 0 || itemId <= 0 || !itemsById.has(itemId)) return;
      slotItemByName.set(slotName, itemId);
      const jewelMatch = JEWEL_SLOT_RE.exec(slotName);
      if (jewelMatch?.[1] !== undefined) {
        socketItemByNodeId.set(Number.parseInt(jewelMatch[1], 10), itemId);
      }
    };

    const itemSets = findXmlTagBlocks(itemsBlock.inner, "ItemSet");
    // Apply top-level <Slot> entries outside any <ItemSet>, then override with the active <ItemSet>.
    for (const slotBlock of findXmlTagBlocks(itemsBlock.inner, "Slot")) {
      const insideItemSet = itemSets.some(
        (set) => slotBlock.start >= set.start && slotBlock.end <= set.end,
      );
      if (!insideItemSet) {
        applySlotBlock(slotBlock);
      }
    }
    if (itemSets.length > 0) {
      const activeSetId = (parseXmlAttributes(itemsBlock.header).activeItemSet ?? "1").trim();
      const chosenSet =
        itemSets.find((s) => (parseXmlAttributes(s.header).id ?? "").trim() === activeSetId) ??
        itemSets[0];
      if (chosenSet !== undefined) {
        for (const slotBlock of findXmlTagBlocks(chosenSet.inner, "Slot")) {
          applySlotBlock(slotBlock);
        }
      }
    }
  }

  const treeBlock = findFirstXmlTag(xml, "Tree");
  if (treeBlock !== null) {
    const specs = findXmlTagBlocks(treeBlock.inner, "Spec");
    if (specs.length > 0) {
      const activeIdx = parsePositiveInt(parseXmlAttributes(treeBlock.header).activeSpec) || 1;
      const chosen = activeIdx >= 1 && activeIdx <= specs.length ? specs[activeIdx - 1] : specs[0];
      if (chosen !== undefined) {
        for (const sc of findXmlTagBlocks(chosen.inner, "Sockets")) {
          if (sc.selfClosing) continue;
          for (const sock of findXmlTagBlocks(sc.inner, "Socket")) {
            const attrs = parseXmlAttributes(sock.header);
            const nodeId = parsePositiveInt(attrs.nodeId);
            if (nodeId <= 0) continue;
            const itemId = parsePositiveInt(attrs.itemId);
            if (itemId > 0 && itemsById.has(itemId)) {
              socketItemByNodeId.set(nodeId, itemId);
            } else if (attrs.itemId !== undefined && itemId === 0) {
              socketItemByNodeId.delete(nodeId);
            }
          }
        }
      }
    }
  }

  return { itemsById, slotItemByName, socketItemByNodeId };
}

function reconcileTreeSockets(
  xml: string,
  targetSocketItemByNodeId: ReadonlyMap<number, number>,
): string {
  const treeBlock = findFirstXmlTag(xml, "Tree");
  if (treeBlock === null || treeBlock.selfClosing) {
    return xml;
  }
  let treeInner = treeBlock.inner;
  const specs = findXmlTagBlocks(treeInner, "Spec");
  for (let si = specs.length - 1; si >= 0; si -= 1) {
    const spec = specs[si];
    if (spec === undefined || spec.selfClosing) continue;
    let specInner = spec.inner;
    const sockBlocks = findXmlTagBlocks(specInner, "Sockets");
    let specChanged = false;
    for (let bi = sockBlocks.length - 1; bi >= 0; bi -= 1) {
      const sc = sockBlocks[bi];
      if (sc === undefined || sc.selfClosing) continue;
      let scInner = sc.inner;
      const sockets = findXmlTagBlocks(scInner, "Socket");
      let scChanged = false;
      for (let ki = sockets.length - 1; ki >= 0; ki -= 1) {
        const sock = sockets[ki];
        if (sock === undefined) continue;
        const attrs = parseXmlAttributes(sock.header);
        const nodeId = parsePositiveInt(attrs.nodeId);
        const curItemId = parsePositiveInt(attrs.itemId);
        if (nodeId <= 0) continue;
        const mapped = targetSocketItemByNodeId.get(nodeId);
        if (mapped !== undefined) {
          if (mapped !== curItemId) {
            const openEnd = sock.full.indexOf(">") + 1;
            const newOpen = setTagAttribute(sock.full.slice(0, openEnd), "itemId", String(mapped));
            const rebuilt = sock.selfClosing ? newOpen : `${newOpen}${sock.inner}</Socket>`;
            scInner = `${scInner.slice(0, sock.start)}${rebuilt}${scInner.slice(sock.end)}`;
            scChanged = true;
          }
        } else if (curItemId > 0) {
          scInner = removeTagWithIndentLine(scInner, sock.start, sock.end);
          scChanged = true;
        }
      }
      if (scChanged) {
        const openEnd = sc.full.indexOf(">") + 1;
        const rebuiltSc = `${sc.full.slice(0, openEnd)}${scInner}</Sockets>`;
        specInner = `${specInner.slice(0, sc.start)}${rebuiltSc}${specInner.slice(sc.end)}`;
        specChanged = true;
      }
    }
    if (specChanged) {
      const openEnd = spec.full.indexOf(">") + 1;
      const rebuiltSpec = `${spec.full.slice(0, openEnd)}${specInner}</Spec>`;
      treeInner = `${treeInner.slice(0, spec.start)}${rebuiltSpec}${treeInner.slice(spec.end)}`;
    }
  }
  if (treeInner === treeBlock.inner) {
    return xml;
  }
  const treeOpenEnd = treeBlock.full.indexOf(">") + 1;
  const rebuiltTree = `${treeBlock.full.slice(0, treeOpenEnd)}${treeInner}</Tree>`;
  return `${xml.slice(0, treeBlock.start)}${rebuiltTree}${xml.slice(treeBlock.end)}`;
}

function reconcileSkillItemSources(xml: string, refItems: ParsedItemCatalog): string {
  const skillsBlock = findFirstXmlTag(xml, "Skills");
  if (skillsBlock === null || skillsBlock.selfClosing) {
    return xml;
  }
  let skillsInner = skillsBlock.inner;
  const groups = findXmlTagBlocks(skillsInner, "Skill");
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const grp = groups[i];
    if (grp === undefined) continue;
    const attrs = parseXmlAttributes(grp.header);
    const rawSource = attrs.source !== undefined ? decodeXmlEntities(attrs.source) : undefined;
    if (rawSource === undefined) continue;
    const match = SKILL_ITEM_SOURCE_RE.exec(rawSource);
    if (match === null) continue;
    const oldItemName = (match[2] ?? "").trim();
    const slotName = attrs.slot !== undefined ? decodeXmlEntities(attrs.slot).trim() : "";
    const refItemId = slotName.length > 0 ? refItems.slotItemByName.get(slotName) : undefined;
    const refItem = refItemId !== undefined ? refItems.itemsById.get(refItemId) : undefined;
    const openEnd = grp.full.indexOf(">") + 1;
    const origOpen = grp.full.slice(0, openEnd);
    let newOpen: string;
    if (
      refItem !== undefined &&
      (refItem.grantsSkill || (oldItemName.length > 0 && refItem.name === oldItemName))
    ) {
      const nextSource = `Item:${refItem.id}:${refItem.name}`;
      newOpen = setTagAttribute(origOpen, "source", escapeXmlText(nextSource));
    } else {
      newOpen = removeTagAttribute(origOpen, "source");
    }
    if (newOpen !== origOpen) {
      const rebuilt = grp.selfClosing ? newOpen : `${newOpen}${grp.inner}</Skill>`;
      skillsInner = `${skillsInner.slice(0, grp.start)}${rebuilt}${skillsInner.slice(grp.end)}`;
    }
  }
  if (skillsInner === skillsBlock.inner) {
    return xml;
  }
  const skillsOpenEnd = skillsBlock.full.indexOf(">") + 1;
  const rebuiltSkills = `${skillsBlock.full.slice(0, skillsOpenEnd)}${skillsInner}</Skills>`;
  return `${xml.slice(0, skillsBlock.start)}${rebuiltSkills}${xml.slice(skillsBlock.end)}`;
}

function locateMainSkillBlock(xml: string): {
  readonly block: XmlTagBlock;
  readonly offsetInRoot: number;
} | null {
  const buildBlock = findFirstXmlTag(xml, "Build");
  const rawMain =
    buildBlock !== null ? (parseXmlAttributes(buildBlock.header).mainSocketGroup ?? "1") : "1";
  const mainIdx = /^\d+$/.test(rawMain) ? Number.parseInt(rawMain, 10) : 1;

  const skillsBlock = findFirstXmlTag(xml, "Skills");
  if (skillsBlock === null) {
    return null;
  }
  const skillsOpenLen = skillsBlock.full.indexOf(">") + 1;
  const skillsInnerStart = skillsBlock.start + skillsOpenLen;

  const activeSetId = parseXmlAttributes(skillsBlock.header).activeSkillSet ?? "1";
  const skillSets = findXmlTagBlocks(skillsBlock.inner, "SkillSet");
  const chosenSet =
    skillSets.find((s) => parseXmlAttributes(s.header).id === activeSetId) ?? skillSets[0];

  const containerXml = chosenSet !== undefined ? chosenSet.inner : skillsBlock.inner;
  const containerOffset =
    chosenSet !== undefined
      ? skillsInnerStart + chosenSet.start + chosenSet.full.indexOf(">") + 1
      : skillsInnerStart;

  const groups = findXmlTagBlocks(containerXml, "Skill");
  if (groups.length === 0) {
    return null;
  }
  const idx = Math.max(0, Math.min(mainIdx - 1, groups.length - 1));
  const target = groups[idx];
  return target !== undefined ? { block: target, offsetInRoot: containerOffset } : null;
}

export function spliceDimensionXml(
  mainXml: string,
  refXml: string,
  dimension: CompareDimensionKey,
  options?: SpliceDimensionXmlOptions,
): string {
  if (dimension === "items") {
    const refItems = parseItemCatalogFromXml(refXml);
    let out = replaceXmlSection(mainXml, refXml, "Items");
    out = reconcileTreeSockets(out, refItems.socketItemByNodeId);
    out = reconcileSkillItemSources(out, refItems);
    return out;
  }
  if (dimension === "config") {
    return replaceXmlSection(mainXml, refXml, "Config");
  }
  if (dimension === "tree") {
    const mainItems = parseItemCatalogFromXml(mainXml);
    let out = replaceXmlSection(mainXml, refXml, "Tree");
    out = reconcileTreeSockets(out, mainItems.socketItemByNodeId);
    const mBuild = findFirstXmlTag(out, "Build");
    const rBuild = findFirstXmlTag(refXml, "Build");
    if (mBuild !== null && rBuild !== null) {
      const rAttrs = parseXmlAttributes(rBuild.header);
      const openEnd = mBuild.full.indexOf(">") + 1;
      let newOpen = mBuild.full.slice(0, openEnd);
      for (const attr of ["className", "ascendClassName", "level"] as const) {
        const val = rAttrs[attr];
        if (val !== undefined && val.length > 0) {
          newOpen = setTagAttribute(newOpen, attr, escapeXmlText(decodeXmlEntities(val)));
        }
      }
      const rebuilt = `${newOpen}${mBuild.full.slice(openEnd)}`;
      out = `${out.slice(0, mBuild.start)}${rebuilt}${out.slice(mBuild.end)}`;
    }
    return out;
  }

  const mLoc = locateMainSkillBlock(mainXml);
  const rLoc = locateMainSkillBlock(refXml);
  if (mLoc === null || rLoc === null) {
    return mainXml;
  }
  const roleIndex = getGemRoleIndex(options);
  const mGems = findXmlTagBlocks(mLoc.block.inner, "Gem");
  const rGems = findXmlTagBlocks(rLoc.block.inner, "Gem");
  const mActive = mGems.filter((g) => !isSupportGemTag(g.header, roleIndex));
  const mSupps = mGems.filter((g) => isSupportGemTag(g.header, roleIndex));
  const rActive = rGems.filter((g) => !isSupportGemTag(g.header, roleIndex));
  const rSupps = rGems.filter((g) => isSupportGemTag(g.header, roleIndex));

  const newGems =
    dimension === "main_skill"
      ? [...(rActive.length > 0 ? rActive : mActive), ...mSupps]
      : [...mActive, ...rSupps];

  const openEnd = mLoc.block.full.indexOf(">") + 1;
  let newOpen = mLoc.block.full.slice(0, openEnd);
  if (dimension === "main_skill") {
    const rMainActive = parseXmlAttributes(rLoc.block.header).mainActiveSkill;
    if (rMainActive !== undefined && rMainActive.length > 0) {
      newOpen = setTagAttribute(
        newOpen,
        "mainActiveSkill",
        escapeXmlText(decodeXmlEntities(rMainActive)),
      );
    }
  }
  let newSkillXml: string;
  if (newGems.length === 0) {
    newSkillXml = mLoc.block.selfClosing ? newOpen : `${newOpen}</Skill>`;
  } else {
    const pairedOpen = newOpen.endsWith("/>") ? `${newOpen.slice(0, -2)}>` : newOpen;
    newSkillXml = `${pairedOpen}\n${newGems.map((g) => g.full).join("\n")}\n</Skill>`;
  }
  const absStart = mLoc.offsetInRoot + mLoc.block.start;
  const absEnd = mLoc.offsetInRoot + mLoc.block.end;
  return `${mainXml.slice(0, absStart)}${newSkillXml}${mainXml.slice(absEnd)}`;
}
