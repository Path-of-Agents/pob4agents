// SPDX-License-Identifier: GPL-3.0-only
import { RUNE_NAME_LIKE_RE } from "./wegame/translate_types.js";

const SKILLS_OPEN_TAG_RE = /<Skills\b([^>]*)>/i;
const BUILD_OPEN_TAG_RE = /<Build\b([^>]*)>/i;
const MAIN_SOCKET_GROUP_ATTR_RE = /\bmainSocketGroup="(\d+)"/i;
const SKILL_SET_BLOCK_RE = /(<SkillSet\b[^>]*>)([\s\S]*?)(<\/SkillSet>)/gi;
const SKILL_TAG_RE = /<Skill\b([^>]*)>([\s\S]*?)<\/Skill>/gi;
const GEM_OPEN_TAG_RE = /<Gem(?=[\s/>])([^>]*)>/gi;
const GEM_CLOSE_TAG_RE = /<\/Gem>/gi;
const ITEM_BLOCK_RE = /(<Item\b[^>]*\bid="(\d+)"[^>]*>)([\s\S]*?)(<\/Item>)/gi;

function readXmlAttr(attrs: string, name: string): string | undefined {
  const rx = new RegExp(`\\b${name}="([^"]*)"`, "i");
  return rx.exec(attrs)?.[1];
}

function unescapeAttr(raw: string): string {
  return raw
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

interface ParsedXmlGem {
  readonly rawTag: string;
  readonly skillId: string;
  readonly gemId: string;
  readonly nameSpec: string;
  readonly isSupport: boolean;
}

interface ParsedXmlSkillGroup {
  readonly fullMatch: string;
  readonly start: number;
  readonly end: number;
  readonly attrs: string;
  readonly body: string;
  readonly enabled: boolean;
  readonly slot: string;
  readonly source: string;
  readonly gems: readonly ParsedXmlGem[];
}

function isSupportGem(skillId: string, gemId: string): boolean {
  if (/^Support/i.test(skillId)) {
    return true;
  }
  return /\/SupportGem/i.test(gemId);
}

function parseGemsInBody(body: string): ParsedXmlGem[] {
  const out: ParsedXmlGem[] = [];
  GEM_OPEN_TAG_RE.lastIndex = 0;
  let m = GEM_OPEN_TAG_RE.exec(body);
  while (m !== null) {
    const openStart = m.index;
    const openEnd = openStart + m[0].length;
    const rawAttrs = m[1] ?? "";
    const isSelfClosing = rawAttrs.endsWith("/");
    const attrs = isSelfClosing ? rawAttrs.slice(0, -1) : rawAttrs;
    let elemEnd = openEnd;
    if (!isSelfClosing) {
      GEM_CLOSE_TAG_RE.lastIndex = openEnd;
      const closeMatch = GEM_CLOSE_TAG_RE.exec(body);
      if (closeMatch === null) {
        break;
      }
      elemEnd = closeMatch.index + closeMatch[0].length;
      GEM_OPEN_TAG_RE.lastIndex = elemEnd;
    }
    const rawTag = body.slice(openStart, elemEnd);
    const skillId = unescapeAttr(readXmlAttr(attrs, "skillId") ?? "").trim();
    const gemId = unescapeAttr(readXmlAttr(attrs, "gemId") ?? "").trim();
    const nameSpec = unescapeAttr(readXmlAttr(attrs, "nameSpec") ?? "").trim();
    out.push({
      rawTag,
      skillId,
      gemId,
      nameSpec,
      isSupport: isSupportGem(skillId, gemId),
    });
    m = GEM_OPEN_TAG_RE.exec(body);
  }
  return out;
}

function gemKey(g: ParsedXmlGem): string {
  const name = g.nameSpec.toLowerCase();
  if (name.length > 0) {
    return name;
  }
  return g.skillId.toLowerCase();
}

function gemDedupKey(g: ParsedXmlGem): string {
  return (g.skillId || g.nameSpec).toLowerCase();
}

type MainSocketGroupRemapper = (oldMainSocketGroup: number) => number | undefined;

interface SanitizedSkillSetResult {
  readonly content: string;
  readonly remapMainSocketGroup: MainSocketGroupRemapper | undefined;
}

function hasActiveGem(group: ParsedXmlSkillGroup): boolean {
  return group.gems.some((gem) => !gem.isSupport);
}

function buildMainSocketGroupRemap(
  groups: readonly ParsedXmlSkillGroup[],
  droppedIndices: ReadonlySet<number>,
  mergedTargetByDroppedIdx: ReadonlyMap<number, number>,
): MainSocketGroupRemapper | undefined {
  if (droppedIndices.size === 0) {
    return undefined;
  }
  const new1BasedByOld0Based = new Map<number, number>();
  let nextNewIdx = 1;
  for (let i = 0; i < groups.length; i += 1) {
    if (!droppedIndices.has(i)) {
      new1BasedByOld0Based.set(i, nextNewIdx);
      nextNewIdx += 1;
    }
  }
  if (new1BasedByOld0Based.size === 0) {
    return undefined;
  }

  return (oldMainSocketGroup: number): number | undefined => {
    const old0 = oldMainSocketGroup - 1;
    if (old0 < 0 || old0 >= groups.length) {
      return undefined;
    }
    const keptNewIdx = new1BasedByOld0Based.get(old0);
    if (keptNewIdx !== undefined) {
      return keptNewIdx;
    }
    const mergedTarget0 = mergedTargetByDroppedIdx.get(old0);
    if (mergedTarget0 !== undefined) {
      const targetNewIdx = new1BasedByOld0Based.get(mergedTarget0);
      if (targetNewIdx !== undefined) {
        return targetNewIdx;
      }
    }
    const droppedGroup = groups[old0];
    const findKeptNewIdx = (pred: (g: ParsedXmlSkillGroup) => boolean): number | undefined => {
      for (const [kept0, newIdx] of new1BasedByOld0Based.entries()) {
        const cand = groups[kept0];
        if (cand !== undefined && pred(cand)) {
          return newIdx;
        }
      }
      return undefined;
    };
    if (droppedGroup !== undefined && droppedGroup.source.length > 0) {
      const sameSource = findKeptNewIdx(
        (g) => g.enabled && g.source === droppedGroup.source && hasActiveGem(g),
      );
      if (sameSource !== undefined) {
        return sameSource;
      }
    }
    if (droppedGroup !== undefined && droppedGroup.slot.length > 0) {
      const sameSlot = findKeptNewIdx(
        (g) => g.enabled && g.slot === droppedGroup.slot && hasActiveGem(g),
      );
      if (sameSlot !== undefined) {
        return sameSlot;
      }
    }
    return findKeptNewIdx((g) => g.enabled && hasActiveGem(g)) ?? 1;
  };
}

function sanitizeSkillSetContent(
  content: string,
  warnings: Set<string>,
  activeSkillNamesLower: Set<string>,
): SanitizedSkillSetResult {
  const groups: ParsedXmlSkillGroup[] = [];
  SKILL_TAG_RE.lastIndex = 0;
  let m = SKILL_TAG_RE.exec(content);
  while (m !== null) {
    const attrs = m[1] ?? "";
    const body = m[2] ?? "";
    const gems = parseGemsInBody(body);
    for (const g of gems) {
      if (!g.isSupport && g.nameSpec.length > 0) {
        activeSkillNamesLower.add(g.nameSpec.toLowerCase());
      }
    }
    groups.push({
      fullMatch: m[0],
      start: m.index,
      end: m.index + m[0].length,
      attrs,
      body,
      enabled: (readXmlAttr(attrs, "enabled") ?? "true").toLowerCase() !== "false",
      slot: unescapeAttr(readXmlAttr(attrs, "slot") ?? "").trim(),
      source: unescapeAttr(readXmlAttr(attrs, "source") ?? "").trim(),
      gems,
    });
    m = SKILL_TAG_RE.exec(content);
  }
  if (groups.length === 0) {
    return { content, remapMainSocketGroup: undefined };
  }

  // Index enabled sourced (Item: / Tree:) groups by their primary active gem name.
  const sourcedByActiveKey = new Map<string, number[]>();
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (g === undefined || !g.enabled || g.source.length === 0) {
      continue;
    }
    const actives = g.gems.filter((gem) => !gem.isSupport);
    const firstActive = actives[0];
    if (actives.length === 1 && firstActive !== undefined) {
      const key = gemKey(firstActive);
      const list = sourcedByActiveKey.get(key) ?? [];
      list.push(i);
      sourcedByActiveKey.set(key, list);
    }
  }

  const droppedIndices = new Set<number>();
  const mergedTargetByDroppedIdx = new Map<number, number>();
  const appendedSupportsByIdx = new Map<number, ParsedXmlGem[]>();
  const dedupedSkillNames: string[] = [];

  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (g === undefined || !g.enabled || g.source.length > 0 || g.slot.length > 0) {
      continue;
    }
    const actives = g.gems.filter((gem) => !gem.isSupport);
    const supports = g.gems.filter((gem) => gem.isSupport);
    const firstActive = actives[0];
    if (actives.length !== 1 || firstActive === undefined) {
      continue;
    }
    const key = gemKey(firstActive);
    const sourcedTargets = sourcedByActiveKey.get(key);
    if (sourcedTargets === undefined || sourcedTargets.length !== 1) {
      continue;
    }
    const targetIdx = sourcedTargets[0];
    if (targetIdx === undefined) {
      continue;
    }
    const target = groups[targetIdx];
    if (target === undefined) {
      continue;
    }
    const existingKeys = new Set(target.gems.map(gemDedupKey));
    const existingSupportsCount = target.gems.filter((gem) => gem.isSupport).length;
    const missingSupports = supports.filter((s) => !existingKeys.has(gemDedupKey(s)));

    if (missingSupports.length === 0) {
      droppedIndices.add(i);
      mergedTargetByDroppedIdx.set(i, targetIdx);
      dedupedSkillNames.push(firstActive.nameSpec || firstActive.skillId);
    } else if (existingSupportsCount === 0) {
      droppedIndices.add(i);
      mergedTargetByDroppedIdx.set(i, targetIdx);
      const acc = appendedSupportsByIdx.get(targetIdx) ?? [];
      for (const sup of missingSupports) {
        if (!acc.some((e) => gemDedupKey(e) === gemDedupKey(sup))) {
          acc.push(sup);
        }
      }
      appendedSupportsByIdx.set(targetIdx, acc);
      dedupedSkillNames.push(firstActive.nameSpec || firstActive.skillId);
    }
  }

  // Detect decoupled support-only `source="Item:..."` groups (e.g. poe2db emitting Weapon 1
  // Elemental Discharge in its own Item: group with no active skill).
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (g === undefined || !g.enabled || !g.source.startsWith("Item:")) {
      continue;
    }
    if (g.gems.length === 0 || !g.gems.every((gem) => gem.isSupport)) {
      continue;
    }
    droppedIndices.add(i);
    const names = g.gems.map((gem) => gem.nameSpec || gem.skillId).join(", ");
    const slotLabel = g.slot.length > 0 ? ` (${g.slot})` : "";
    warnings.add(
      `[poe2db-import] Removed decoupled support-only item skill group${slotLabel} [${names}] from ${g.source}; verify support links on its intended active skill.`,
    );
  }

  if (dedupedSkillNames.length > 0) {
    const uniqueNames = [...new Set(dedupedSkillNames)];
    warnings.add(
      `[poe2db-import] Deduplicated ${uniqueNames.length} duplicate unsourced/sourced skill group(s) (${uniqueNames.join(", ")}) and merged their linked supports onto the sourced Item:/Tree: group.`,
    );
  }

  if (droppedIndices.size === 0 && appendedSupportsByIdx.size === 0) {
    return { content, remapMainSocketGroup: undefined };
  }

  let cursor = 0;
  let out = "";
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (g === undefined) {
      continue;
    }
    out += content.slice(cursor, g.start);
    cursor = g.end;
    if (droppedIndices.has(i)) {
      // Trim trailing line break left behind by the removed block.
      if (content.slice(cursor, cursor + 2) === "\r\n") {
        cursor += 2;
      } else if (content.charAt(cursor) === "\n") {
        cursor += 1;
      }
      continue;
    }
    const extraSupports = appendedSupportsByIdx.get(i);
    if (extraSupports !== undefined && extraSupports.length > 0) {
      const indentMatch = /\n([ \t]*)<Gem\b/.exec(g.body);
      const gemIndent = indentMatch?.[1] ?? "\t\t\t\t";
      const injected = extraSupports.map((s) => `${gemIndent}${s.rawTag}`).join("\n");
      const trimmedEnd = g.body.trimEnd();
      const tailWs = g.body.slice(trimmedEnd.length);
      out += `<Skill${g.attrs}>${trimmedEnd}\n${injected}${tailWs}</Skill>`;
    } else {
      out += g.fullMatch;
    }
  }
  out += content.slice(cursor);
  return {
    content: out,
    remapMainSocketGroup: buildMainSocketGroupRemap(
      groups,
      droppedIndices,
      mergedTargetByDroppedIdx,
    ),
  };
}

function remapBuildMainSocketGroup(
  xml: string,
  remap: MainSocketGroupRemapper | undefined,
): string {
  if (remap === undefined) {
    return xml;
  }
  return xml.replace(BUILD_OPEN_TAG_RE, (fullTag, attrs: string) => {
    const attrMatch = MAIN_SOCKET_GROUP_ATTR_RE.exec(attrs);
    if (attrMatch?.[1] === undefined) {
      return fullTag;
    }
    const oldIdx = Number.parseInt(attrMatch[1], 10);
    if (!Number.isInteger(oldIdx) || oldIdx < 1) {
      return fullTag;
    }
    const newIdx = remap(oldIdx);
    if (newIdx === undefined || newIdx === oldIdx) {
      return fullTag;
    }
    const updatedAttrs = attrs.replace(MAIN_SOCKET_GROUP_ATTR_RE, `mainSocketGroup="${newIdx}"`);
    return `<Build${updatedAttrs}>`;
  });
}

function sanitizeInvalidItemRunes(
  xml: string,
  activeSkillNamesLower: ReadonlySet<string>,
  warnings: Set<string>,
): string {
  if (activeSkillNamesLower.size === 0 || !xml.includes("Rune:")) {
    return xml;
  }
  return xml.replace(
    ITEM_BLOCK_RE,
    (full, openTag: string, itemId: string, body: string, closeTag: string) => {
      if (!body.includes("Rune:")) {
        return full;
      }
      const lines = body.split(/\r?\n/);
      let changed = false;
      const kept: string[] = [];
      for (const ln of lines) {
        const m = /^(\s*)Rune:\s*(.+?)\s*$/i.exec(ln);
        if (m?.[2] !== undefined) {
          const runeName = m[2].trim();
          const low = runeName.toLowerCase();
          if (activeSkillNamesLower.has(low) && !RUNE_NAME_LIKE_RE.test(runeName)) {
            changed = true;
            warnings.add(
              `[poe2db-import] Stripped invalid 'Rune: ${runeName}' header from Item #${itemId} (matches an active skill name rather than a PoE2 rune/soul core).`,
            );
            continue;
          }
        }
        kept.push(ln);
      }
      if (!changed) {
        return full;
      }
      return `${openTag}${kept.join("\n")}${closeTag}`;
    },
  );
}

export interface Poe2DbSanitizeResult {
  readonly xml: string;
  readonly changed: boolean;
  readonly warnings: readonly string[];
}

/**
 * Sanitize known `poe2db.tw/pob/<id>/raw` export artifacts:
 * - Duplicate unsourced + sourced (`Item:`/`Tree:`) skill groups (merges supports into sourced group),
 * - Decoupled support-only `source="Item:..."` groups (e.g. Weapon 1 `Elemental Discharge`),
 * - Invalid `Rune: <ActiveSkillName>` headers emitted on items (e.g. `Rune: Frostflame`).
 */
export function sanitizePoe2DbImportedXml(xml: string): Poe2DbSanitizeResult {
  const warnings = new Set<string>();
  const activeSkillNamesLower = new Set<string>();
  const skillsAttrs = SKILLS_OPEN_TAG_RE.exec(xml)?.[1] ?? "";
  const activeSkillSetId = readXmlAttr(skillsAttrs, "activeSkillSet")?.trim();
  let matchedActiveSet = false;
  let activeRemap: MainSocketGroupRemapper | undefined;
  let firstRemap: MainSocketGroupRemapper | undefined;
  let skillSetCount = 0;

  const afterSkills = xml.replace(
    SKILL_SET_BLOCK_RE,
    (_full, openTag: string, body: string, closeTag: string) => {
      skillSetCount += 1;
      const setId = readXmlAttr(openTag, "id")?.trim();
      const sanitized = sanitizeSkillSetContent(body, warnings, activeSkillNamesLower);
      if (skillSetCount === 1) {
        firstRemap = sanitized.remapMainSocketGroup;
      }
      if (
        !matchedActiveSet &&
        activeSkillSetId !== undefined &&
        activeSkillSetId.length > 0 &&
        setId === activeSkillSetId
      ) {
        matchedActiveSet = true;
        activeRemap = sanitized.remapMainSocketGroup;
      }
      return `${openTag}${sanitized.content}${closeTag}`;
    },
  );
  const effectiveRemap = matchedActiveSet ? activeRemap : firstRemap;
  const afterMainGroup = remapBuildMainSocketGroup(afterSkills, effectiveRemap);
  const afterItems = sanitizeInvalidItemRunes(afterMainGroup, activeSkillNamesLower, warnings);
  return {
    xml: afterItems,
    changed: afterItems !== xml,
    warnings: [...warnings],
  };
}
