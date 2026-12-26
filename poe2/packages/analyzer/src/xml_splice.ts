// SPDX-License-Identifier: GPL-3.0-only
import { decodeXmlEntities, escapeXmlText } from "@pob4agents/build-import";
import type { CatalogGemEntry } from "@pob4agents/game-data";
import { type GameDataStore, getGameDataStore } from "@pob4agents/game-store";
import {
  parseItemCatalogFromXml,
  reconcileSkillItemSources,
  reconcileTreeSockets,
  SKILL_ITEM_SOURCE_RE,
} from "./xml_splice_reconcile.js";
import {
  findFirstXmlTag,
  findXmlOpenTagEnd,
  findXmlTagBlocks,
  parseXmlAttributes,
  removeTagAttribute,
  setTagAttribute,
  type XmlTagBlock,
} from "./xml_utils.js";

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
  const skillsOpenLen = findXmlOpenTagEnd(skillsBlock.full);
  const skillsInnerStart = skillsBlock.start + skillsOpenLen;

  const activeSetId = parseXmlAttributes(skillsBlock.header).activeSkillSet ?? "1";
  const skillSets = findXmlTagBlocks(skillsBlock.inner, "SkillSet");
  const chosenSet =
    skillSets.find((s) => parseXmlAttributes(s.header).id === activeSetId) ?? skillSets[0];

  const containerXml = chosenSet !== undefined ? chosenSet.inner : skillsBlock.inner;
  const containerOffset =
    chosenSet !== undefined
      ? skillsInnerStart + chosenSet.start + findXmlOpenTagEnd(chosenSet.full)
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
      const openEnd = findXmlOpenTagEnd(mBuild.full);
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

  const rAttrs = parseXmlAttributes(rLoc.block.header);
  const mAttrs = parseXmlAttributes(mLoc.block.header);
  const rSource = rAttrs.source !== undefined ? decodeXmlEntities(rAttrs.source).trim() : "";
  const mSource = mAttrs.source !== undefined ? decodeXmlEntities(mAttrs.source).trim() : "";
  const rIsItemGranted = rSource === "Default Attack" || SKILL_ITEM_SOURCE_RE.test(rSource);
  const mIsItemGranted = mSource === "Default Attack" || SKILL_ITEM_SOURCE_RE.test(mSource);

  const newGems =
    dimension === "main_skill"
      ? rActive.length > 0
        ? [...rActive, ...mSupps]
        : rIsItemGranted
          ? [...mSupps]
          : [...mActive, ...mSupps]
      : [...mActive, ...rSupps];

  const openEnd = findXmlOpenTagEnd(mLoc.block.full);
  let newOpen = mLoc.block.full.slice(0, openEnd);
  if (dimension === "main_skill") {
    const rMainActive = rAttrs.mainActiveSkill;
    if (rMainActive !== undefined && rMainActive.length > 0) {
      newOpen = setTagAttribute(
        newOpen,
        "mainActiveSkill",
        escapeXmlText(decodeXmlEntities(rMainActive)),
      );
    }
    if (rActive.length === 0 && rIsItemGranted) {
      newOpen = setTagAttribute(newOpen, "source", escapeXmlText(rSource));
      const rSlot = rAttrs.slot !== undefined ? decodeXmlEntities(rAttrs.slot).trim() : "";
      if (rSlot.length > 0) {
        newOpen = setTagAttribute(newOpen, "slot", escapeXmlText(rSlot));
      }
    } else if (rActive.length > 0 && !rIsItemGranted && mIsItemGranted) {
      newOpen = removeTagAttribute(newOpen, "source");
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
