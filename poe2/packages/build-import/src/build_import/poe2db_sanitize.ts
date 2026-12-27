// SPDX-License-Identifier: GPL-3.0-only
import { scanXmlOpenTags, scanXmlTagBlocks } from "@pob4agents/game-data";
import { RUNE_NAME_LIKE_RE } from "./wegame/translate_types.js";
import { readXmlAttr } from "./xml_text.js";

const MAIN_SOCKET_GROUP_ATTR_RE = /\bmainSocketGroup="(\d+)"/i;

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
  for (const gemBlock of scanXmlTagBlocks(body, "Gem", { caseInsensitive: true })) {
    const attrs = gemBlock.header;
    const skillId = (readXmlAttr(attrs, "skillId") ?? "").trim();
    const gemId = (readXmlAttr(attrs, "gemId") ?? "").trim();
    const nameSpec = (readXmlAttr(attrs, "nameSpec") ?? "").trim();
    out.push({
      rawTag: gemBlock.full,
      skillId,
      gemId,
      nameSpec,
      isSupport: isSupportGem(skillId, gemId),
    });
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
  for (const skillBlock of scanXmlTagBlocks(content, "Skill", { caseInsensitive: true })) {
    if (skillBlock.selfClosing) {
      continue;
    }
    const attrs = skillBlock.header;
    const body = skillBlock.inner;
    const gems = parseGemsInBody(body);
    for (const g of gems) {
      if (!g.isSupport && g.nameSpec.length > 0) {
        activeSkillNamesLower.add(g.nameSpec.toLowerCase());
      }
    }
    groups.push({
      fullMatch: skillBlock.full,
      start: skillBlock.start,
      end: skillBlock.end,
      attrs,
      body,
      enabled: (readXmlAttr(attrs, "enabled") ?? "true").toLowerCase() !== "false",
      slot: (readXmlAttr(attrs, "slot") ?? "").trim(),
      source: (readXmlAttr(attrs, "source") ?? "").trim(),
      gems,
    });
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
  const buildTag = scanXmlOpenTags(xml, "Build", { caseInsensitive: true })[0];
  if (buildTag === undefined) {
    return xml;
  }
  const attrMatch = MAIN_SOCKET_GROUP_ATTR_RE.exec(buildTag.header);
  if (attrMatch?.[1] === undefined) {
    return xml;
  }
  const oldIdx = Number.parseInt(attrMatch[1], 10);
  if (!Number.isInteger(oldIdx) || oldIdx < 1) {
    return xml;
  }
  const newIdx = remap(oldIdx);
  if (newIdx === undefined || newIdx === oldIdx) {
    return xml;
  }
  const updatedFull = buildTag.full.replace(
    MAIN_SOCKET_GROUP_ATTR_RE,
    `mainSocketGroup="${newIdx}"`,
  );
  return `${xml.slice(0, buildTag.start)}${updatedFull}${xml.slice(buildTag.end)}`;
}

function sanitizeInvalidItemRunes(
  xml: string,
  activeSkillNamesLower: ReadonlySet<string>,
  warnings: Set<string>,
): string {
  if (activeSkillNamesLower.size === 0 || !xml.includes("Rune:")) {
    return xml;
  }
  const itemBlocks = scanXmlTagBlocks(xml, "Item", { caseInsensitive: true });
  if (itemBlocks.length === 0) {
    return xml;
  }
  let cursor = 0;
  let out = "";
  let anyChanged = false;
  for (const block of itemBlocks) {
    if (block.selfClosing || !block.inner.includes("Rune:")) {
      continue;
    }
    const itemId = (readXmlAttr(block.header, "id") ?? "").trim();
    if (!/^\d+$/.test(itemId)) {
      continue;
    }
    const lines = block.inner.split(/\r?\n/);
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
      continue;
    }
    anyChanged = true;
    out += xml.slice(cursor, block.start);
    out += `${block.openTag}${kept.join("\n")}${block.closeTag}`;
    cursor = block.end;
  }
  if (!anyChanged) {
    return xml;
  }
  return out + xml.slice(cursor);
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
  const skillsAttrs = scanXmlOpenTags(xml, "Skills", { caseInsensitive: true })[0]?.header ?? "";
  const activeSkillSetId = readXmlAttr(skillsAttrs, "activeSkillSet")?.trim();
  let matchedActiveSet = false;
  let activeRemap: MainSocketGroupRemapper | undefined;
  let firstRemap: MainSocketGroupRemapper | undefined;
  let skillSetCount = 0;

  const skillSetBlocks = scanXmlTagBlocks(xml, "SkillSet", { caseInsensitive: true });
  let afterSkills = xml;
  if (skillSetBlocks.length > 0) {
    let cursor = 0;
    let built = "";
    let anySkillSetChanged = false;
    for (const block of skillSetBlocks) {
      if (block.selfClosing) {
        continue;
      }
      skillSetCount += 1;
      const setId = readXmlAttr(block.header, "id")?.trim();
      const sanitized = sanitizeSkillSetContent(block.inner, warnings, activeSkillNamesLower);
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
      if (sanitized.content !== block.inner) {
        anySkillSetChanged = true;
        built += xml.slice(cursor, block.start);
        built += `${block.openTag}${sanitized.content}${block.closeTag}`;
        cursor = block.end;
      }
    }
    if (anySkillSetChanged) {
      afterSkills = built + xml.slice(cursor);
    }
  }
  const effectiveRemap = matchedActiveSet ? activeRemap : firstRemap;
  const afterMainGroup = remapBuildMainSocketGroup(afterSkills, effectiveRemap);
  const afterItems = sanitizeInvalidItemRunes(afterMainGroup, activeSkillNamesLower, warnings);
  return {
    xml: afterItems,
    changed: afterItems !== xml,
    warnings: [...warnings],
  };
}
