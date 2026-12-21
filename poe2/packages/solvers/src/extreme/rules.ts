// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import type { ExtremeCloneRemovalDelta, ExtremeInjectAllocateSpec } from "@pob4agents/schema";

export interface AscendancyLockRule {
  readonly id: string;
  readonly itemOrModPattern: RegExp;
  readonly requiredAscendancy: string;
  readonly requiredAscendancyAliases: readonly string[];
  readonly label: string;
  readonly reason: string;
}

export const POE2_ASCENDANCY_LOCK_RULES: readonly AscendancyLockRule[] = [
  {
    id: "prosperos_coin_assassin_only",
    itemOrModPattern: /prospero'?s\s+coin|普罗斯佩罗|普羅佩羅/i,
    requiredAscendancy: "Assassin",
    requiredAscendancyAliases: ["assassin", "刺客"],
    label: "Prospero's Coin (Assassin exclusive)",
    reason: "Prospero's Coin requires the Assassin ascendancy (Shadow).",
  },
  {
    id: "druid1_oracle_only",
    itemOrModPattern: /\bdruid1\b|oracle\s+exclusive|神谕专属/i,
    requiredAscendancy: "Oracle",
    requiredAscendancyAliases: ["oracle", "druid1", "神谕", "神諭"],
    label: "Druid1 / Oracle exclusive",
    reason: "Druid1 passive/mod pool is restricted to the Oracle ascendancy.",
  },
  {
    id: "shaman_bonded_only",
    itemOrModPattern: /\bbonded:/i,
    requiredAscendancy: "Shaman",
    requiredAscendancyAliases: ["shaman", "萨满", "薩滿"],
    label: "Shaman Bonded: rune lines",
    reason: "Bonded: socketed augment modifiers only activate for the Shaman ascendancy.",
  },
] as const;

export interface ModPoolExclusionRule {
  readonly id: string;
  readonly label: string;
  readonly reason: string;
}

export const POE2_POOL_EXCLUSION_RULES: readonly ModPoolExclusionRule[] = [
  {
    id: "ingenious_belt_only",
    label: "Ingenious (Belt only)",
    reason: "Ingenious modifier only rolls on Belt slots; non-belt placements are illegal.",
  },
  {
    id: "emerald_no_duration",
    label: "Emerald jewel has no Skill Effect Duration mod",
    reason: "Emerald rare jewel pool cannot roll generic Skill Effect Duration.",
  },
  {
    id: "sapphire_no_generic_cdr",
    label: "Sapphire jewel has no generic Cooldown Recovery Rate mod",
    reason: "Sapphire rare jewel pool cannot roll generic Cooldown Recovery Rate.",
  },
  {
    id: "body_armour_three_prefix_cap",
    label: "Rare Body Armour / Vile Robe max 3 prefixes",
    reason:
      "Rare body armours (including Vile Robe) cannot exceed 3 prefixes (no 4-prefix chest or illegal 4th flat Mana prefix).",
  },
] as const;

export const PRESERVED_RAW_TAG_CHECKS: ReadonlyArray<{
  readonly tag: string;
  readonly pattern: RegExp;
}> = [
  { tag: "{enchant}", pattern: /\{enchant\}/i },
  { tag: "{rune}", pattern: /\{rune\}/i },
  { tag: "Catalyst", pattern: /\b(?:Catalyst|Quality\s*\([^)]+\))/i },
  { tag: "Runic Ward", pattern: /\bRunic\s+Ward\b/i },
  { tag: "Twice Corrupted", pattern: /\bTwice\s+Corrupted\b/i },
  { tag: "isSocketBound", pattern: /\bisSocketBound\b|Socket\s+Bound|Cannot\s+be\s+removed/i },
];

export function checkAscendancyLockViolation(
  text: string,
  ascendancyName: string | undefined,
): AscendancyLockRule | null {
  const ascLow = (ascendancyName ?? "").trim().toLowerCase();
  for (const rule of POE2_ASCENDANCY_LOCK_RULES) {
    if (!rule.itemOrModPattern.test(text)) {
      continue;
    }
    const matchesAsc = rule.requiredAscendancyAliases.some((alias) => ascLow.includes(alias));
    if (!matchesAsc) {
      return rule;
    }
  }
  return null;
}

export function checkPoolExclusionViolation(input: {
  readonly slot?: string | undefined;
  readonly baseName?: string | undefined;
  readonly label: string;
  readonly modLines?: readonly string[] | undefined;
  readonly prefixCount?: number | undefined;
}): ModPoolExclusionRule | null {
  const combined = `${input.label} ${(input.modLines ?? []).join(" ")}`;
  const slotLow = (input.slot ?? "").trim().toLowerCase();
  const baseLow = (input.baseName ?? "").trim().toLowerCase();

  if (/\bingenious\b/i.test(combined) && slotLow.length > 0 && !slotLow.includes("belt")) {
    return POE2_POOL_EXCLUSION_RULES[0] ?? null;
  }
  const isEmerald = baseLow.includes("emerald") || /\bemerald\b/i.test(input.label);
  if (isEmerald && /\bskill\s+effect\s+duration\b/i.test(combined)) {
    return POE2_POOL_EXCLUSION_RULES[1] ?? null;
  }
  const isSapphire = baseLow.includes("sapphire") || /\bsapphire\b/i.test(input.label);
  if (
    isSapphire &&
    /\bcooldown\s+recovery\s+rate\b/i.test(combined) &&
    !/\b(?:travel|warcry|guard|blink)\s+cooldown\b/i.test(combined)
  ) {
    return POE2_POOL_EXCLUSION_RULES[2] ?? null;
  }
  const isChest =
    slotLow.includes("body") ||
    slotLow.includes("chest") ||
    baseLow.includes("vile robe") ||
    /\bvile\s+robe\b/i.test(input.label);
  if (isChest && input.prefixCount !== undefined && input.prefixCount > 3) {
    return POE2_POOL_EXCLUSION_RULES[3] ?? null;
  }
  return null;
}

export function parseInjectAllocatesSpecs(
  rawSpecs: readonly string[],
): readonly ExtremeInjectAllocateSpec[] {
  const out: ExtremeInjectAllocateSpec[] = [];
  for (const raw of rawSpecs) {
    const trimmed = raw.trim();
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0 || colonIdx === trimmed.length - 1) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid --inject-allocates value '${echoArg(raw)}'; expected '<slot>:<node1>,<node2>'.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: "Example: --inject-allocates 'Jewel 1:Heavy Buffer,Lightning Rod'",
        },
      );
    }
    const slot = trimmed.slice(0, colonIdx).trim();
    const allocates = trimmed
      .slice(colonIdx + 1)
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (slot.length === 0 || allocates.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid --inject-allocates value '${echoArg(raw)}'; slot and at least one notable are required.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    out.push({ slot, allocates });
  }
  return out;
}

/**
 * Linear O(n) parser for `N% of Cold/Lightning/Elemental Damage Converted to Fire Damage`
 * (zero regex backtracking / ReDoS-proof).
 */
export function extractBlueflameConversionPctLinear(text: string): number | null {
  const suffixes = [
    "% of cold damage converted to fire",
    "% of lightning damage converted to fire",
    "% of elemental damage converted to fire",
  ] as const;
  for (const rawLine of text.split(/\r?\n/)) {
    const low = rawLine.trim().toLowerCase().replace(/\s+/g, " ");
    for (const suffix of suffixes) {
      const idx = low.indexOf(suffix);
      if (idx <= 0) {
        continue;
      }
      let start = idx;
      while (start > 0) {
        const code = low.charCodeAt(start - 1);
        if (code >= 48 && code <= 57) {
          start -= 1;
        } else {
          break;
        }
      }
      if (start < idx) {
        const parsed = Number.parseInt(low.slice(start, idx), 10);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
    }
  }
  return null;
}

export interface ParsedXmlHygieneSummary {
  readonly cloneGroupsDetected: readonly ExtremeCloneRemovalDelta[];
  readonly cleanedXml: string;
  readonly customModifierBlocks: readonly string[];
  readonly missingUniqueMetadata: ReadonlyArray<{
    readonly slot: string;
    readonly itemName: string;
    readonly missingField: string;
  }>;
  readonly preservedRawTags: readonly string[];
  readonly verisiumAnvilAlerts: readonly string[];
  readonly hasRunicWard: boolean;
  readonly hasUhtredsChalice: boolean;
  readonly hasKalandrasTouch: boolean;
  readonly blueflameConversionPct: number | null;
}

interface ParsedSkillXmlBlock {
  readonly start: number;
  readonly end: number;
  readonly groupIndex: number;
  readonly attrs: string;
  readonly body: string;
  readonly label: string;
  readonly hasSlotOrSource: boolean;
  readonly isRemovedFlag: boolean;
  readonly isSupportsSuffix: boolean;
  readonly gemSignature: string;
}

function readXmlAttrSimple(attrs: string, attrName: string): string {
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

function extractGemSignatureLinear(body: string): string {
  const names: string[] = [];
  const low = body.toLowerCase();
  let cursor = 0;
  while (cursor < low.length) {
    const idx = low.indexOf('namespec="', cursor);
    if (idx < 0) {
      break;
    }
    const valStart = idx + 'namespec="'.length;
    const valEnd = body.indexOf('"', valStart);
    if (valEnd < 0) {
      break;
    }
    const nm = body.slice(valStart, valEnd).trim().toLowerCase();
    if (nm.length > 0) {
      names.push(nm);
    }
    cursor = valEnd + 1;
  }
  names.sort();
  return names.join("|");
}

function scanSkillBlocksLinear(xml: string): ParsedSkillXmlBlock[] {
  const blocks: ParsedSkillXmlBlock[] = [];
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
    const attrs = xml.slice(openIdx + 6, gtIdx);
    const body = xml.slice(gtIdx + 1, closeIdx);
    const label = readXmlAttrSimple(attrs, "label") || `Group #${groupIndex}`;
    const slotAttr = readXmlAttrSimple(attrs, "slot").trim();
    const sourceAttr = readXmlAttrSimple(attrs, "source").trim();
    const removedAttr = readXmlAttrSimple(attrs, "removed").trim().toLowerCase();
    blocks.push({
      start: openIdx,
      end: closeIdx + "</skill>".length,
      groupIndex,
      attrs,
      body,
      label,
      hasSlotOrSource: slotAttr.length > 0 || sourceAttr.length > 0,
      isRemovedFlag: removedAttr === "true",
      isSupportsSuffix: label.trim().toLowerCase().endsWith("(supports)"),
      gemSignature: extractGemSignatureLinear(body),
    });
    cursor = closeIdx + "</skill>".length;
  }
  return blocks;
}

/**
 * Strip ONLY true synthetic clone skill groups:
 * - `removed="true"` groups, OR
 * - Orphan `*(Supports)` groups with NO legitimate `slot=` / `source=` (Item:/Tree:) binding
 *   that duplicate another active group's gem set or carry synthetic clone markers.
 * Legal item/tree-granted companion groups (e.g. `slot="Weapon 1" label="Gemini Surge (Supports)"`)
 * are strictly preserved!
 */
export function detectAndStripCloneSkillGroups(xml: string): {
  readonly cleanedXml: string;
  readonly detected: readonly ExtremeCloneRemovalDelta[];
} {
  const blocks = scanSkillBlocksLinear(xml);
  if (blocks.length === 0) {
    return { cleanedXml: xml, detected: [] };
  }

  const activeNonOrphanSignatures = new Set<string>();
  const activeNonOrphanBaseLabels = new Set<string>();
  for (const blk of blocks) {
    if (!blk.isRemovedFlag && !blk.isSupportsSuffix) {
      if (blk.gemSignature.length > 0) {
        activeNonOrphanSignatures.add(blk.gemSignature);
      }
      activeNonOrphanBaseLabels.add(blk.label.trim().toLowerCase());
    }
  }

  const detected: ExtremeCloneRemovalDelta[] = [];
  const toRemove: ParsedSkillXmlBlock[] = [];
  for (const blk of blocks) {
    if (blk.isRemovedFlag) {
      toRemove.push(blk);
      const hasGemHint = `${blk.label} ${blk.body}`.toLowerCase().includes("gem enthusiast");
      detected.push({
        groupIndex: blk.groupIndex,
        label: blk.label,
        reason: "removed_flag",
        ...(hasGemHint
          ? {
              suspectedFalseActivation:
                "Gem Enthusiast (inflated support gem count via removed group)",
            }
          : {}),
      });
      continue;
    }
    if (!blk.isSupportsSuffix || blk.hasSlotOrSource) {
      continue;
    }
    const baseLabel = blk.label.trim().slice(0, -"(supports)".length).trim().toLowerCase();
    const duplicatesActiveGems =
      blk.gemSignature.length > 0 && activeNonOrphanSignatures.has(blk.gemSignature);
    const duplicatesActiveLabel = baseLabel.length > 0 && activeNonOrphanBaseLabels.has(baseLabel);
    const hasGemEnthusiast = `${blk.label} ${blk.body}`.toLowerCase().includes("gem enthusiast");
    if (duplicatesActiveGems || duplicatesActiveLabel || hasGemEnthusiast) {
      toRemove.push(blk);
      detected.push({
        groupIndex: blk.groupIndex,
        label: blk.label,
        reason: "synthetic_supports_clone",
        ...(hasGemEnthusiast || duplicatesActiveGems
          ? {
              suspectedFalseActivation:
                "Gem Enthusiast (inflated support gem count via clone group)",
            }
          : {}),
      });
    }
  }

  if (toRemove.length === 0) {
    return { cleanedXml: xml, detected: [] };
  }

  let out = "";
  let pos = 0;
  for (const blk of toRemove) {
    out += xml.slice(pos, blk.start);
    pos = blk.end;
  }
  out += xml.slice(pos);
  return { cleanedXml: out, detected };
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Pure linear XML helper to append a support `<Gem .../>` inside a specific 1-based `<Skill>` group
 * (used by P5 live CoW stacking so exported `extreme-cand-<tier>.xml` holds real support changes).
 */
export function insertSupportGemIntoSkillGroupXml(
  xml: string,
  groupIndex: number,
  gem: {
    readonly nameSpec: string;
    readonly gemId?: string | undefined;
    readonly skillId?: string | undefined;
    readonly level?: number | undefined;
    readonly quality?: number | undefined;
  },
): { readonly xml: string; readonly inserted: boolean } {
  const blocks = scanSkillBlocksLinear(xml);
  const target = blocks[groupIndex - 1];
  if (target === undefined) {
    return { xml, inserted: false };
  }
  const needle = `namespec="${gem.nameSpec.trim().toLowerCase()}"`;
  if (target.body.toLowerCase().includes(needle)) {
    return { xml, inserted: false };
  }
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
  const insertAt = target.end - "</Skill>".length;
  const gemTag = `\n\t\t\t\t<Gem ${attrs.join(" ")}/>\n\t\t\t`;
  return {
    xml: `${xml.slice(0, insertAt)}${gemTag}${xml.slice(insertAt)}`,
    inserted: true,
  };
}

function escapeXmlRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Inject `Allocates <Notable>` lines into matching jewel item blocks in XML (used only on
 * isolated `__shadow` XML, never mutating `--target`).
 */
export function applyInjectAllocatesToXml(
  xml: string,
  specs: readonly ExtremeInjectAllocateSpec[],
): { readonly xml: string; readonly appliedCount: number } {
  if (specs.length === 0) {
    return { xml, appliedCount: 0 };
  }
  let outXml = xml;
  let appliedCount = 0;

  for (const spec of specs) {
    const slotPattern = new RegExp(
      `<Slot\\b[^>]*\\bname="${escapeXmlRegex(spec.slot)}"[^>]*\\bitemId="(\\d+)"[^>]*/?>`,
      "i",
    );
    const slotMatch = slotPattern.exec(outXml);
    const itemId = slotMatch?.[1];
    if (itemId === undefined) {
      continue;
    }
    const itemPattern = new RegExp(
      `(<Item\\b[^>]*\\bid="${itemId}"[^>]*>)([\\s\\S]*?)(</Item>)`,
      "i",
    );
    outXml = outXml.replace(itemPattern, (_m, open: string, body: string, close: string) => {
      const existingLow = body.toLowerCase();
      const linesToAdd = spec.allocates
        .filter((name) => !existingLow.includes(`allocates ${name.toLowerCase()}`))
        .map((name) => `Allocates ${name}`);
      if (linesToAdd.length === 0) {
        return `${open}${body}${close}`;
      }
      appliedCount += linesToAdd.length;
      const trimmedEnd = body.endsWith("\n") ? body : `${body}\n`;
      return `${open}${trimmedEnd}${linesToAdd.join("\n")}\n${close}`;
    });
  }

  return { xml: outXml, appliedCount };
}

function collectSlotItemIdMap(xml: string): ReadonlyMap<string, string> {
  const itemIdToSlot = new Map<string, string>();
  const slotRe = /<Slot\b([^>]*?)\/?>/gi;
  let m = slotRe.exec(xml);
  while (m !== null) {
    const attrs = m[1] ?? "";
    const name = readXmlAttrSimple(attrs, "name");
    const id = readXmlAttrSimple(attrs, "itemId");
    if (name.length > 0 && id.length > 0 && id !== "0" && !itemIdToSlot.has(id)) {
      itemIdToSlot.set(id, name);
    }
    m = slotRe.exec(xml);
  }
  return itemIdToSlot;
}

/**
 * Pure XML hygiene & metadata audit for Phase P0.
 */
export function inspectXmlHygiene(xml: string): ParsedXmlHygieneSummary {
  const cloneRes = detectAndStripCloneSkillGroups(xml);
  const customModifierBlocks: string[] = [];
  const customRe = /<Input\b[^>]*\bname="customMods"[^>]*\bstring="([^"]*)"[^>]*/gi;
  let cm = customRe.exec(xml);
  while (cm !== null) {
    const val = (cm[1] ?? "").trim();
    if (val.length > 0) {
      customModifierBlocks.push(val.slice(0, 200));
    }
    cm = customRe.exec(xml);
  }

  const preservedRawTags: string[] = [];
  for (const check of PRESERVED_RAW_TAG_CHECKS) {
    if (check.pattern.test(xml)) {
      preservedRawTags.push(check.tag);
    }
  }

  const itemIdToSlot = collectSlotItemIdMap(xml);
  const missingUniqueMetadata: Array<{
    readonly slot: string;
    readonly itemName: string;
    readonly missingField: string;
  }> = [];
  const verisiumAnvilAlerts: string[] = [];
  let hasRunicWard = /\bRunic\s+Ward\b/i.test(xml);
  let hasUhtredsChalice = false;
  let hasKalandrasTouch = false;
  let blueflameConversionPct: number | null = null;

  const itemRe = /<Item\b[^>]*\bid="(\d+)"[^>]*>([\s\S]*?)<\/Item>/gi;
  let im = itemRe.exec(xml);
  while (im !== null) {
    const itemId = im[1] ?? "";
    const body = im[2] ?? "";
    const slot = itemIdToSlot.get(itemId) ?? `Item#${itemId}`;
    const bodyLow = body.toLowerCase();

    if (bodyLow.includes("megalomaniac") && !/\ballocates\s+\S+/i.test(body)) {
      missingUniqueMetadata.push({
        slot,
        itemName: "Megalomaniac",
        missingField: "Allocates (missing notables; pass --inject-allocates)",
      });
    }
    if (bodyLow.includes("uhtred's chalice") || bodyLow.includes("uhtreds chalice")) {
      hasUhtredsChalice = true;
    }
    if (bodyLow.includes("kalandra's touch") || bodyLow.includes("kalandras touch")) {
      hasKalandrasTouch = true;
    }
    if (bodyLow.includes("runic ward")) {
      hasRunicWard = true;
    }
    if (bodyLow.includes("blueflame")) {
      const pct = extractBlueflameConversionPctLinear(body);
      if (pct !== null) {
        blueflameConversionPct = pct;
      }
    }

    const reqLvlMatch = /LevelReq:\s*(\d+)/i.exec(body);
    const reqLvl = reqLvlMatch?.[1] !== undefined ? Number.parseInt(reqLvlMatch[1], 10) : null;
    const isUnique = /Rarity:\s*UNIQUE/i.test(body);
    if (isUnique && reqLvl !== null && reqLvl <= 55 && !bodyLow.includes("runic ward")) {
      const lines = body
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith("Rarity:"));
      const itemTitle = lines[0] ?? slot;
      if (
        !slot.toLowerCase().includes("jewel") &&
        !slot.toLowerCase().includes("flask") &&
        !slot.toLowerCase().includes("charm")
      ) {
        verisiumAnvilAlerts.push(
          `${slot} (${itemTitle}, LevelReq ${reqLvl} <= 55): eligible for Verisium Anvil free Runic Ward upgrade; verify 1.0 Anvil base does not downgrade item mods.`,
        );
      }
    }

    im = itemRe.exec(xml);
  }

  return {
    cloneGroupsDetected: cloneRes.detected,
    cleanedXml: cloneRes.cleanedXml,
    customModifierBlocks,
    missingUniqueMetadata,
    preservedRawTags,
    verisiumAnvilAlerts,
    hasRunicWard,
    hasUhtredsChalice,
    hasKalandrasTouch,
    blueflameConversionPct,
  };
}
