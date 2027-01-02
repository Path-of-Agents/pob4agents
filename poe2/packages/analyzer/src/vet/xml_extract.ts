// SPDX-License-Identifier: GPL-3.0-only
import {
  isSquireItemSetTitle,
  scanXmlOpenTags,
  scanXmlTagBlocks,
  translatePoe2ClassOrAscendancy,
} from "@pob4agents/game-data";
import { SQUIRE_EQUIPMENT_SLOT_NAMES, type VetParallelSetVariant } from "@pob4agents/schema";
import { KNOWN_LINEAGE_SUPPORTS, stripTrailingSupportSuffix } from "../audit/l2_quest_lineage.js";
import type {
  VetExtractedItem,
  VetExtractedSkillGroup,
  VetItemResistContribution,
  VetXmlSnapshot,
} from "./types.js";

const PLAYER_CORE_SLOTS = [
  "Weapon 1",
  "Helmet",
  "Body Armour",
  "Gloves",
  "Boots",
  "Amulet",
  "Ring 1",
  "Ring 2",
  "Belt",
] as const;

const TIMELESS_JEWEL_NAMES: ReadonlySet<string> = new Set([
  "undying hate",
  "heroic tragedy",
  "glorious vanity",
  "lethal pride",
  "brutal restraint",
  "militant faith",
  "elegant hubris",
  "prism of belief",
]);

const CHASE_UNIQUE_NAMES: ReadonlySet<string> = new Set([
  "temporalis",
  "olroth's resolve",
  "mageblood",
  "headhunter",
  "kalandra's touch",
  "original sin",
  "astramentis",
  "ingenuity",
  "atziri's rule",
  "dream fragments",
  "against the darkness",
  "from nothing",
  "controlled metamorphosis",
  "megalomaniac",
  "rite of passage",
  "hateforge",
]);

const EXPLICIT_LEVEL_RANGE_RE =
  /(?:lv\.?|level|等级|級)\s*(\d{1,3})\s*(?:-|~|–|—|to|到)\s*(\d{1,3})\s*(?:级|級)?/i;
const LEVEL_SINGLE_RE = /(?:(?:lv\.?|level)\s*(\d{1,3})|(\d{1,3})\s*(?:级|級|\+))/i;
const BARE_LEVEL_RANGE_RE = /(\d{1,3})\s*(?:-|~|–|—)\s*(\d{1,3})\s*(?:级|級)?/;

function decodeXmlEntities(raw: string): string {
  return raw
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function readAttr(header: string, attrName: string): string | undefined {
  const target = attrName.toLowerCase();
  const re = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m = re.exec(header);
  while (m !== null) {
    if (m[1]?.toLowerCase() === target) {
      return decodeXmlEntities(m[2] ?? m[3] ?? "");
    }
    m = re.exec(header);
  }
  return undefined;
}

function hasTitleLevelHint(title: string): boolean {
  const trimmed = title.trim();
  if (trimmed.length === 0) return false;
  if (EXPLICIT_LEVEL_RANGE_RE.test(trimmed)) return true;
  if (LEVEL_SINGLE_RE.test(trimmed)) return true;
  const bare = BARE_LEVEL_RANGE_RE.exec(trimmed);
  if (bare !== null) {
    const prefix = trimmed.slice(0, bare.index);
    if (!/\bact\s*$/i.test(prefix) && !prefix.endsWith("第")) {
      return true;
    }
  }
  return false;
}

/** PoE2 passive tree node ID for Chaos Inoculation keystone (`TreeData/0_5` & `TreeData/1_0`). */
const CHAOS_INOCULATION_NODE_ID = "56349";

function collectSpecNodeIdSet(header: string, inner: string): Set<string> {
  const seen = new Set<string>();
  const addCsv = (raw: string | undefined): void => {
    if (raw === undefined) return;
    for (const part of raw.split(",")) {
      const t = part.trim();
      if (/^\d+$/.test(t)) seen.add(t);
    }
  };
  addCsv(readAttr(header, "nodes"));
  for (const wsTag of ["WeaponSet1", "WeaponSet2", "WeaponSet3"] as const) {
    for (const tag of scanXmlOpenTags(inner, wsTag, { caseInsensitive: true })) {
      addCsv(readAttr(tag.header, "nodes"));
    }
  }
  return seen;
}

function parseItemResists(rawText: string): VetItemResistContribution {
  let fire = 0;
  let cold = 0;
  let lightning = 0;
  let chaos = 0;
  const lines = rawText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.replace(/^\{[^}]+\}\s*/g, "").trim();
    if (line.length === 0) continue;
    const allEle = /^([+-]?\d+)%\s+to all Elemental Resistances$/i.exec(line);
    if (allEle?.[1] !== undefined) {
      const val = Number.parseInt(allEle[1], 10);
      fire += val;
      cold += val;
      lightning += val;
      continue;
    }
    const dual =
      /^([+-]?\d+)%\s+to (Fire|Cold|Lightning|Chaos) and (Fire|Cold|Lightning|Chaos) Resistances$/i.exec(
        line,
      );
    if (dual?.[1] !== undefined && dual[2] !== undefined && dual[3] !== undefined) {
      const val = Number.parseInt(dual[1], 10);
      for (const el of [dual[2].toLowerCase(), dual[3].toLowerCase()]) {
        if (el === "fire") fire += val;
        else if (el === "cold") cold += val;
        else if (el === "lightning") lightning += val;
        else if (el === "chaos") chaos += val;
      }
      continue;
    }
    const single = /^([+-]?\d+)%\s+to (Fire|Cold|Lightning|Chaos) Resistance$/i.exec(line);
    if (single?.[1] !== undefined && single[2] !== undefined) {
      const val = Number.parseInt(single[1], 10);
      const el = single[2].toLowerCase();
      if (el === "fire") fire += val;
      else if (el === "cold") cold += val;
      else if (el === "lightning") lightning += val;
      else if (el === "chaos") chaos += val;
    }
  }
  return { fire, cold, lightning, chaos };
}

function parseItemBlock(itemId: number, rawBody: string, slot: string): VetExtractedItem {
  const text = decodeXmlEntities(rawBody)
    .replace(/<ModRange\b[^>]*\/>/gi, "")
    .trim();
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let rarity = "RARE";
  let cursor = 0;
  if (lines[0]?.toLowerCase().startsWith("rarity:")) {
    rarity = lines[0].slice("rarity:".length).trim().toUpperCase();
    cursor = 1;
  }
  const name = lines[cursor] ?? `Item #${itemId}`;
  const baseCandidate = lines[cursor + 1] ?? "";
  const isMetaLine =
    /^(Unique ID|Item Level|LevelReq|Quality|Sockets|Implicits|Radius|Limited to|Energy Shield|Armour|Evasion|Spirit):/i.test(
      baseCandidate,
    );
  const baseName = baseCandidate.length > 0 && !isMetaLine ? baseCandidate : name;
  const isUnique = rarity === "UNIQUE" || rarity === "RELIC";
  const lowerName = name.toLowerCase();
  const isTimelessJewel =
    TIMELESS_JEWEL_NAMES.has(lowerName) ||
    /\bTimeless\s+Jewel\b/i.test(text) ||
    (/^Historic$/im.test(text) &&
      /(?:Commissioned|Conquered by|Bathed in the blood|Desecrated)/i.test(text));
  const isChaseUnique = isUnique && (CHASE_UNIQUE_NAMES.has(lowerName) || isTimelessJewel);

  return {
    itemId,
    slot,
    name,
    baseName,
    rarity,
    isUnique,
    isTimelessJewel,
    isChaseUnique,
    resists: parseItemResists(text),
    rawText: text,
  };
}

function parseSkillGroupsFromXml(
  xml: string,
  mainSocketGroup: number,
): {
  readonly groups: readonly VetExtractedSkillGroup[];
  readonly enabledCount: number;
  readonly lineageGems: readonly string[];
  readonly mainSkill: string | null;
  readonly hasSquireSkill: boolean;
} {
  const skillsBlock = scanXmlTagBlocks(xml, "Skills", { caseInsensitive: true })[0];
  if (skillsBlock === undefined || skillsBlock.selfClosing) {
    return { groups: [], enabledCount: 0, lineageGems: [], mainSkill: null, hasSquireSkill: false };
  }
  const activeSetId = (readAttr(skillsBlock.header, "activeSkillSet") ?? "1").trim();
  const sets = scanXmlTagBlocks(skillsBlock.inner, "SkillSet", { caseInsensitive: true });
  const chosenSet =
    sets.find((s) => (readAttr(s.header, "id") ?? "").trim() === activeSetId) ?? sets[0];
  const region = chosenSet !== undefined ? chosenSet.inner : skillsBlock.inner;

  const groups: VetExtractedSkillGroup[] = [];
  const lineageSeen = new Set<string>();
  const lineageGems: string[] = [];
  let enabledCount = 0;
  let hasSquireSkill = false;

  const skillBlocks = scanXmlTagBlocks(region, "Skill", { caseInsensitive: true });
  for (let i = 0; i < skillBlocks.length; i += 1) {
    const sb = skillBlocks[i];
    if (sb === undefined) continue;
    const enabled = (readAttr(sb.header, "enabled") ?? "true").trim().toLowerCase() !== "false";
    if (enabled) enabledCount += 1;
    const slot = readAttr(sb.header, "slot")?.trim();
    const rawLabel = (readAttr(sb.header, "label") ?? "").trim();
    const gems: string[] = [];
    const groupLineage: string[] = [];
    let groupHasSquire = /squire/i.test(rawLabel);

    if (!sb.selfClosing) {
      for (const gt of scanXmlOpenTags(sb.inner, "Gem", { caseInsensitive: true })) {
        const gemEnabled =
          (readAttr(gt.header, "enabled") ?? "true").trim().toLowerCase() !== "false";
        const nameSpec = (
          readAttr(gt.header, "nameSpec") ??
          readAttr(gt.header, "skillId") ??
          ""
        ).trim();
        if (nameSpec.length === 0) continue;
        if (
          /squire/i.test(nameSpec) ||
          /SquireCompanion/i.test(readAttr(gt.header, "skillId") ?? "")
        ) {
          groupHasSquire = true;
        }
        if (!gemEnabled) continue;
        gems.push(nameSpec);
        const norm = stripTrailingSupportSuffix(nameSpec.toLowerCase());
        if (
          KNOWN_LINEAGE_SUPPORTS.has(norm) ||
          KNOWN_LINEAGE_SUPPORTS.has(nameSpec.toLowerCase())
        ) {
          groupLineage.push(nameSpec);
          if (!lineageSeen.has(norm)) {
            lineageSeen.add(norm);
            lineageGems.push(nameSpec);
          }
        }
      }
    }
    if (groupHasSquire) hasSquireSkill = true;
    const label = rawLabel.length > 0 ? rawLabel : (gems[0] ?? `Group #${i + 1}`);
    groups.push({
      index: i + 1,
      label,
      ...(slot !== undefined && slot.length > 0 ? { slot } : {}),
      enabled,
      isMain: i + 1 === mainSocketGroup,
      gems,
      lineageGems: groupLineage,
      isSquireGroup: groupHasSquire,
    });
  }

  const mainGroup = groups.find((g) => g.isMain) ?? groups.find((g) => g.enabled) ?? groups[0];
  return {
    groups,
    enabledCount,
    lineageGems,
    mainSkill: mainGroup?.label ?? null,
    hasSquireSkill,
  };
}

function parseItemsAndSquireFromXml(xml: string): {
  readonly playerItems: readonly VetExtractedItem[];
  readonly playerMissingCoreSlots: readonly string[];
  readonly squirePresentInItems: boolean;
  readonly squireItems: readonly VetExtractedItem[];
  readonly squireMissingSlots: readonly string[];
} {
  const itemsBlock = scanXmlTagBlocks(xml, "Items", { caseInsensitive: true })[0];
  if (itemsBlock === undefined || itemsBlock.selfClosing) {
    return {
      playerItems: [],
      playerMissingCoreSlots: [...PLAYER_CORE_SLOTS],
      squirePresentInItems: false,
      squireItems: [],
      squireMissingSlots: [],
    };
  }
  const activeItemSetId = (readAttr(itemsBlock.header, "activeItemSet") ?? "1").trim();
  const rawItemsById = new Map<number, string>();
  for (const ib of scanXmlTagBlocks(itemsBlock.inner, "Item", { caseInsensitive: true })) {
    const idRaw = readAttr(ib.header, "id");
    if (idRaw !== undefined && /^\d+$/.test(idRaw.trim())) {
      rawItemsById.set(Number.parseInt(idRaw.trim(), 10), ib.inner);
    }
  }

  const itemSets = scanXmlTagBlocks(itemsBlock.inner, "ItemSet", { caseInsensitive: true });
  const squireSet = itemSets.find((s) => isSquireItemSetTitle(readAttr(s.header, "title") ?? ""));
  const nonSquireSets = itemSets.filter((s) => s !== squireSet);
  const activePlayerSet =
    nonSquireSets.find((s) => (readAttr(s.header, "id") ?? "").trim() === activeItemSetId) ??
    nonSquireSets[0];

  const extractSetItems = (setInner: string): VetExtractedItem[] => {
    const out: VetExtractedItem[] = [];
    for (const slotTag of scanXmlOpenTags(setInner, "Slot", { caseInsensitive: true })) {
      const slotName = (readAttr(slotTag.header, "name") ?? "").trim();
      const idRaw = (readAttr(slotTag.header, "itemId") ?? "").trim();
      if (slotName.length === 0 || !/^\d+$/.test(idRaw)) continue;
      const itemId = Number.parseInt(idRaw, 10);
      if (itemId <= 0) continue;
      const rawBody = rawItemsById.get(itemId);
      if (rawBody === undefined) continue;
      out.push(parseItemBlock(itemId, rawBody, slotName));
    }
    return out;
  };

  // Fallback for XML without <ItemSet> wrapper
  const playerItems =
    activePlayerSet !== undefined
      ? extractSetItems(activePlayerSet.inner)
      : extractSetItems(itemsBlock.inner);
  const seenItemIds = new Set(playerItems.map((it) => it.itemId));

  // Include passive-tree socketed jewels (<Tree><Spec><Sockets><Socket nodeId="..." itemId="..."/>),
  // where PoB2 stores Historic/Timeless jewels (e.g. Undying Hate) and unique radius jewels.
  const treeBlock = scanXmlTagBlocks(xml, "Tree", { caseInsensitive: true })[0];
  if (treeBlock !== undefined && !treeBlock.selfClosing) {
    const activeSpecRaw = (readAttr(treeBlock.header, "activeSpec") ?? "1").trim();
    const specs = scanXmlTagBlocks(treeBlock.inner, "Spec", { caseInsensitive: true });
    const parsedSpecIdx = /^\d+$/.test(activeSpecRaw) ? Number.parseInt(activeSpecRaw, 10) : 1;
    const activeSpec = specs[parsedSpecIdx - 1] ?? specs[0];
    if (activeSpec !== undefined && !activeSpec.selfClosing) {
      for (const sockTag of scanXmlOpenTags(activeSpec.inner, "Socket", {
        caseInsensitive: true,
      })) {
        const idRaw = (readAttr(sockTag.header, "itemId") ?? "").trim();
        const nodeRaw = (readAttr(sockTag.header, "nodeId") ?? "").trim();
        if (!/^\d+$/.test(idRaw)) continue;
        const itemId = Number.parseInt(idRaw, 10);
        if (itemId <= 0 || seenItemIds.has(itemId)) continue;
        const rawBody = rawItemsById.get(itemId);
        if (rawBody === undefined) continue;
        seenItemIds.add(itemId);
        const slotLabel = nodeRaw.length > 0 ? `Jewel ${nodeRaw}` : `Jewel #${itemId}`;
        playerItems.push(parseItemBlock(itemId, rawBody, slotLabel));
      }
    }
  }

  const playerSlotSet = new Set(playerItems.map((it) => it.slot.toLowerCase()));
  const playerMissingCoreSlots = PLAYER_CORE_SLOTS.filter(
    (s) => !playerSlotSet.has(s.toLowerCase()),
  );

  const squireItems = squireSet !== undefined ? extractSetItems(squireSet.inner) : [];
  const squireSlotSet = new Set(squireItems.map((it) => it.slot.toLowerCase()));
  const squireMissingSlots =
    squireSet !== undefined
      ? SQUIRE_EQUIPMENT_SLOT_NAMES.filter((s) => !squireSlotSet.has(s.toLowerCase()))
      : [];

  return {
    playerItems,
    playerMissingCoreSlots,
    squirePresentInItems: squireSet !== undefined,
    squireItems,
    squireMissingSlots,
  };
}

function parseParallelSetsFromXml(xml: string): {
  readonly detected: boolean;
  readonly activeIndex: number | null;
  readonly variants: readonly VetParallelSetVariant[];
  readonly hasCiKeystone: boolean;
} {
  const treeBlock = scanXmlTagBlocks(xml, "Tree", { caseInsensitive: true })[0];
  if (treeBlock === undefined || treeBlock.selfClosing) {
    return { detected: false, activeIndex: null, variants: [], hasCiKeystone: false };
  }
  const activeRaw = (readAttr(treeBlock.header, "activeSpec") ?? "1").trim();
  const specs = scanXmlTagBlocks(treeBlock.inner, "Spec", { caseInsensitive: true });
  if (specs.length === 0) {
    return { detected: false, activeIndex: null, variants: [], hasCiKeystone: false };
  }
  const parsedActive = /^\d+$/.test(activeRaw) ? Number.parseInt(activeRaw, 10) : 1;
  const activeIndex = parsedActive >= 1 && parsedActive <= specs.length ? parsedActive : 1;

  const specNodeSets = specs.map((sp) => collectSpecNodeIdSet(sp.header, sp.inner));
  const variants: VetParallelSetVariant[] = specs.map((sp, i) => ({
    index: i + 1,
    title: (readAttr(sp.header, "title") ?? "").trim() || `Set ${i + 1}`,
    passiveCount: specNodeSets[i]?.size ?? 0,
    isActive: i + 1 === activeIndex,
  }));

  let detected = false;
  if (variants.length > 1) {
    const allHaveLevelHints = variants.every((v) => hasTitleLevelHint(v.title));
    let strictlyIncreasing = true;
    for (let i = 1; i < variants.length; i += 1) {
      if ((variants[i]?.passiveCount ?? 0) <= (variants[i - 1]?.passiveCount ?? 0)) {
        strictlyIncreasing = false;
        break;
      }
    }
    detected = !allHaveLevelHints && !strictlyIncreasing;
  }

  const activeNodeSet = specNodeSets[activeIndex - 1] ?? specNodeSets[0];
  const hasCiKeystone = activeNodeSet?.has(CHAOS_INOCULATION_NODE_ID) ?? false;

  return { detected, activeIndex, variants, hasCiKeystone };
}

/**
 * Parse full pre-compression build facts from PoB2 XML before `intake_budget` truncation.
 */
export function extractVetSnapshotFromXml(
  xml: string,
  sourceKind: "xml" | "share_link",
  sourceLabel: string,
): VetXmlSnapshot {
  const buildTag = scanXmlOpenTags(xml, "Build", { caseInsensitive: true })[0];
  const buildHeader = buildTag?.header ?? "";
  const levelRaw = readAttr(buildHeader, "level");
  const level =
    levelRaw !== undefined && /^\d+$/.test(levelRaw.trim())
      ? Number.parseInt(levelRaw.trim(), 10)
      : null;
  const className = readAttr(buildHeader, "className")?.trim() || null;
  const rawAsc = readAttr(buildHeader, "ascendClassName")?.trim() || "";
  const ascendClassName = rawAsc.length > 0 && rawAsc.toLowerCase() !== "none" ? rawAsc : null;
  const mainGroupRaw = readAttr(buildHeader, "mainSocketGroup");
  const mainSocketGroup =
    mainGroupRaw !== undefined && /^\d+$/.test(mainGroupRaw.trim())
      ? Math.max(1, Number.parseInt(mainGroupRaw.trim(), 10))
      : 1;

  const skills = parseSkillGroupsFromXml(xml, mainSocketGroup);
  const items = parseItemsAndSquireFromXml(xml);
  const parallel = parseParallelSetsFromXml(xml);

  const timelessJewels = items.playerItems.filter((it) => it.isTimelessJewel);
  const chaseUniques = items.playerItems.filter((it) => it.isChaseUnique && !it.isTimelessJewel);
  const unpricedRares = items.playerItems.filter(
    (it) => !it.isUnique && !it.slot.toLowerCase().includes("flask"),
  );
  const squirePresent = items.squirePresentInItems || skills.hasSquireSkill;

  const hasCiFromItem = items.playerItems.some((it) =>
    /Allocates\s+Chaos\s+Inoculation/i.test(it.rawText),
  );

  return {
    sourceKind,
    sourceLabel,
    level,
    className,
    ascendClassName,
    mainSocketGroup,
    mainSkill: skills.mainSkill,
    skillGroups: skills.groups,
    enabledSkillGroupCount: skills.enabledCount,
    lineageGems: skills.lineageGems,
    playerItems: items.playerItems,
    playerMissingCoreSlots: items.playerMissingCoreSlots,
    squirePresent,
    squireItems: items.squireItems,
    squireMissingSlots: items.squireMissingSlots,
    timelessJewels,
    chaseUniques,
    unpricedRares,
    parallelSetsDetected: parallel.detected,
    parallelSetActiveIndex: parallel.activeIndex,
    parallelSetVariants: parallel.variants,
    hasChaosInoculationKeystone: parallel.hasCiKeystone || hasCiFromItem,
    claimedUnverifiedLines: [],
  };
}

/**
 * Parse a no-link video/text guide honestly without fabricating DPS/EHP/cost numbers.
 */
export function extractVetSnapshotFromNoLinkText(
  rawText: string,
  sourceLabel: string,
): VetXmlSnapshot {
  const cleanLines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const claimedUnverifiedLines = cleanLines
    .filter((l) => /(?:DPS|秒伤|血量|EHP|造价|崇高|神圣|T15|秒杀|Boss)/i.test(l))
    .slice(0, 3);

  return {
    sourceKind: "no_link_guide",
    sourceLabel,
    level: null,
    className: null,
    ascendClassName: null,
    mainSocketGroup: 1,
    mainSkill: null,
    skillGroups: [],
    enabledSkillGroupCount: 0,
    lineageGems: [],
    playerItems: [],
    playerMissingCoreSlots: [...PLAYER_CORE_SLOTS],
    squirePresent: false,
    squireItems: [],
    squireMissingSlots: [],
    timelessJewels: [],
    chaseUniques: [],
    unpricedRares: [],
    parallelSetsDetected: false,
    parallelSetActiveIndex: null,
    parallelSetVariants: [],
    hasChaosInoculationKeystone: false,
    claimedUnverifiedLines,
  };
}

export function formatLocalizedClassLabel(
  className: string | null,
  ascendClassName: string | null,
): string {
  if (className === null && ascendClassName === null) {
    return "未知职业";
  }
  const cZh =
    className !== null ? (translatePoe2ClassOrAscendancy(className, "cn") ?? className) : "";
  const aZh =
    ascendClassName !== null
      ? (translatePoe2ClassOrAscendancy(ascendClassName, "cn") ?? ascendClassName)
      : "";
  if (cZh.length > 0 && aZh.length > 0) return `${cZh}/${aZh}`;
  return aZh || cZh || "未知职业";
}
