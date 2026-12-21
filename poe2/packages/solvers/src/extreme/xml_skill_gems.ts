// SPDX-License-Identifier: GPL-3.0-only

export const MAX_SUPPORTS_PER_ACTIVE_GROUP = 5;
const MAX_GEMS_PER_ACTIVE_GROUP = MAX_SUPPORTS_PER_ACTIVE_GROUP + 1;

export interface ParsedGemTagSpan {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly attrs: string;
  readonly nameSpec: string;
  readonly gemId: string;
  readonly skillId: string;
  readonly variantId: string;
  readonly enabled: boolean;
  readonly isSupport: boolean;
}

export interface ParsedSkillBlockSpan {
  readonly start: number;
  readonly end: number;
  readonly bodyStart: number;
  readonly bodyEnd: number;
  readonly groupIndex: number;
  readonly attrs: string;
  readonly body: string;
}

export interface SupportGemXmlSpec {
  readonly nameSpec: string;
  readonly gemId?: string | undefined;
  readonly skillId?: string | undefined;
  readonly level?: number | undefined;
  readonly quality?: number | undefined;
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
  const needle = `${attrName.toLowerCase()}="`;
  const low = attrs.toLowerCase();
  const idx = low.indexOf(needle);
  if (idx < 0) {
    return "";
  }
  const valStart = idx + needle.length;
  const valEnd = attrs.indexOf('"', valStart);
  return valEnd > valStart ? attrs.slice(valStart, valEnd) : "";
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function decodeBasicXmlEntities(text: string): string {
  return text
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function looksLikeSupportGem(gemId: string, skillId: string, variantId: string): boolean {
  const gLow = gemId.toLowerCase();
  const sLow = skillId.toLowerCase();
  const vLow = variantId.toLowerCase();
  if (gLow.includes("/supportgem") || gLow.includes("supportgem")) {
    return true;
  }
  if (sLow.startsWith("support")) {
    return true;
  }
  if (vLow.endsWith("support") || vLow.includes("support")) {
    return true;
  }
  return false;
}

export function scanSkillBlockSpansLinear(xml: string): readonly ParsedSkillBlockSpan[] {
  const blocks: ParsedSkillBlockSpan[] = [];
  const low = xml.toLowerCase();
  let cursor = 0;
  let groupIndex = 0;
  while (cursor < low.length) {
    const openIdx = low.indexOf("<skill", cursor);
    if (openIdx < 0) {
      break;
    }
    const afterTag = low.charCodeAt(openIdx + 6);
    if (
      afterTag !== 32 &&
      afterTag !== 9 &&
      afterTag !== 10 &&
      afterTag !== 13 &&
      afterTag !== 62
    ) {
      cursor = openIdx + 6;
      continue;
    }
    const gtIdx = xml.indexOf(">", openIdx + 6);
    if (gtIdx < 0) {
      break;
    }
    if (xml.charCodeAt(gtIdx - 1) === 47) {
      cursor = gtIdx + 1;
      continue;
    }
    const closeIdx = low.indexOf("</skill>", gtIdx + 1);
    if (closeIdx < 0) {
      break;
    }
    groupIndex += 1;
    blocks.push({
      start: openIdx,
      end: closeIdx + "</skill>".length,
      bodyStart: gtIdx + 1,
      bodyEnd: closeIdx,
      groupIndex,
      attrs: xml.slice(openIdx + 6, gtIdx),
      body: xml.slice(gtIdx + 1, closeIdx),
    });
    cursor = closeIdx + "</skill>".length;
  }
  return blocks;
}

export function scanGemTagsInSkillBody(body: string): readonly ParsedGemTagSpan[] {
  const gems: ParsedGemTagSpan[] = [];
  const low = body.toLowerCase();
  let cursor = 0;
  let index = 0;
  while (cursor < low.length) {
    const openIdx = low.indexOf("<gem", cursor);
    if (openIdx < 0) {
      break;
    }
    if (!isTagBoundary(low.charCodeAt(openIdx + 4))) {
      cursor = openIdx + 4;
      continue;
    }
    const gtIdx = body.indexOf(">", openIdx + 4);
    if (gtIdx < 0) {
      break;
    }
    const isSelfClosing = body.charCodeAt(gtIdx - 1) === 47;
    let end = gtIdx + 1;
    if (!isSelfClosing) {
      const closeIdx = low.indexOf("</gem>", gtIdx + 1);
      if (closeIdx >= 0) {
        end = closeIdx + "</gem>".length;
      }
    }
    index += 1;
    const attrs = body.slice(openIdx + 4, isSelfClosing ? gtIdx - 1 : gtIdx);
    const nameSpec = decodeBasicXmlEntities(readAttrLinear(attrs, "nameSpec")).trim();
    const gemId = readAttrLinear(attrs, "gemId").trim();
    const skillId = readAttrLinear(attrs, "skillId").trim();
    const variantId = readAttrLinear(attrs, "variantId").trim();
    const enabledRaw = readAttrLinear(attrs, "enabled").trim().toLowerCase();
    const enabled = enabledRaw !== "false";
    const hasMetadata = gemId.length > 0 || skillId.length > 0 || variantId.length > 0;
    const isSupport = hasMetadata ? looksLikeSupportGem(gemId, skillId, variantId) : index > 1;
    gems.push({
      index,
      start: openIdx,
      end,
      attrs,
      nameSpec,
      gemId,
      skillId,
      variantId,
      enabled,
      isSupport,
    });
    cursor = end;
  }
  return gems;
}

function buildSupportGemTag(gem: SupportGemXmlSpec): string {
  const attrs: string[] = [
    `count="1"`,
    `nameSpec="${escapeXmlAttr(gem.nameSpec.trim())}"`,
    ...(gem.gemId !== undefined && gem.gemId.length > 0
      ? [`gemId="${escapeXmlAttr(gem.gemId)}"`]
      : []),
    ...(gem.skillId !== undefined && gem.skillId.length > 0
      ? [`skillId="${escapeXmlAttr(gem.skillId)}"`]
      : []),
    `level="${Math.trunc(gem.level ?? 20)}"`,
    `quality="${Math.trunc(gem.quality ?? 20)}"`,
    `enabled="true"`,
    `enableGlobal1="true"`,
    `enableGlobal2="true"`,
  ];
  return `<Gem ${attrs.join(" ")}/>`;
}

/**
 * Pure linear XML helper to append a support `<Gem .../>` inside a specific 1-based `<Skill>`
 * group, strictly enforcing PoE2's 5-support (6-link) hard cap.
 */
export function insertSupportGemIntoSkillGroupXml(
  xml: string,
  groupIndex: number,
  gem: SupportGemXmlSpec,
): { readonly xml: string; readonly inserted: boolean } {
  const blocks = scanSkillBlockSpansLinear(xml);
  const target = blocks[groupIndex - 1];
  if (target === undefined) {
    return { xml, inserted: false };
  }
  const existingGems = scanGemTagsInSkillBody(target.body);
  const targetNameLow = gem.nameSpec.trim().toLowerCase();
  if (existingGems.some((g) => g.nameSpec.toLowerCase() === targetNameLow)) {
    return { xml, inserted: false };
  }
  const enabledGems = existingGems.filter((g) => g.enabled);
  const enabledSupportCount = enabledGems.filter((g) => g.isSupport).length;
  if (
    enabledSupportCount >= MAX_SUPPORTS_PER_ACTIVE_GROUP ||
    enabledGems.length >= MAX_GEMS_PER_ACTIVE_GROUP
  ) {
    return { xml, inserted: false };
  }
  const insertAt = target.bodyEnd;
  const gemTag = `\n\t\t\t\t${buildSupportGemTag(gem)}\n\t\t\t`;
  return {
    xml: `${xml.slice(0, insertAt)}${gemTag}${xml.slice(insertAt)}`,
    inserted: true,
  };
}

/**
 * Pure linear XML helper to replace an existing support `<Gem .../>` in-place inside a 1-based
 * `<Skill>` group so full 5-support (6-link) groups never exceed 6 total gems.
 */
export function replaceSupportGemInSkillGroupXml(
  xml: string,
  groupIndex: number,
  replaceGemIndex: number,
  gem: SupportGemXmlSpec,
  expectedReplaceName?: string,
): { readonly xml: string; readonly replaced: boolean } {
  const blocks = scanSkillBlockSpansLinear(xml);
  const target = blocks[groupIndex - 1];
  if (target === undefined) {
    return { xml, replaced: false };
  }
  const existingGems = scanGemTagsInSkillBody(target.body);
  const newNameLow = gem.nameSpec.trim().toLowerCase();
  if (existingGems.some((g) => g.nameSpec.toLowerCase() === newNameLow)) {
    return { xml, replaced: false };
  }
  let targetGem = existingGems[replaceGemIndex - 1];
  if (
    expectedReplaceName !== undefined &&
    expectedReplaceName.trim().length > 0 &&
    (targetGem === undefined ||
      targetGem.nameSpec.toLowerCase() !== expectedReplaceName.trim().toLowerCase())
  ) {
    const byName = existingGems.find(
      (g) => g.isSupport && g.nameSpec.toLowerCase() === expectedReplaceName.trim().toLowerCase(),
    );
    if (byName !== undefined) {
      targetGem = byName;
    }
  }
  if (targetGem === undefined || !targetGem.isSupport) {
    return { xml, replaced: false };
  }
  const absStart = target.bodyStart + targetGem.start;
  const absEnd = target.bodyStart + targetGem.end;
  return {
    xml: `${xml.slice(0, absStart)}${buildSupportGemTag(gem)}${xml.slice(absEnd)}`,
    replaced: true,
  };
}

/**
 * Pure linear O(n) helper to update `mainSocketGroup="N"` on `<Build ...>` in shadow XML.
 */
export function updateBuildMainSocketGroupXml(xml: string, groupIndex: number): string {
  const safeIdx = Math.max(1, Math.trunc(groupIndex));
  const low = xml.toLowerCase();
  const buildOpen = low.indexOf("<build");
  if (buildOpen < 0) {
    return xml;
  }
  const gtIdx = xml.indexOf(">", buildOpen + 6);
  if (gtIdx < 0) {
    return xml;
  }
  const tagText = xml.slice(buildOpen, gtIdx);
  const tagLow = tagText.toLowerCase();
  const attrNeedle = 'mainsocketgroup="';
  const attrPos = tagLow.indexOf(attrNeedle);
  if (attrPos >= 0) {
    const valStart = attrPos + attrNeedle.length;
    const valEnd = tagText.indexOf('"', valStart);
    if (valEnd > valStart) {
      const updatedTag = `${tagText.slice(0, valStart)}${safeIdx}${tagText.slice(valEnd)}`;
      return `${xml.slice(0, buildOpen)}${updatedTag}${xml.slice(gtIdx)}`;
    }
  }
  const insertPos = tagText.endsWith("/") ? gtIdx - 1 : gtIdx;
  return `${xml.slice(0, insertPos)} mainSocketGroup="${safeIdx}"${xml.slice(insertPos)}`;
}
