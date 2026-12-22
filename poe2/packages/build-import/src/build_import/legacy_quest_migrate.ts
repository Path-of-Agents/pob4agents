// SPDX-License-Identifier: GPL-3.0-only
import { isExpeditionLogbookQuestReward } from "@pob4agents/core";
import { parseTreeVersionTuple } from "@pob4agents/game-data";
import {
  matchChoiceQuestEffectId,
  WEGAME_QUEST_PASSIVE_ENTRIES,
  type WeGameQuestPassiveSpec,
} from "./wegame/quest_passive_table.js";
import { readXmlAttr } from "./xml_text.js";

export interface MigratedLegacyQuestNode {
  readonly nodeId: number;
  readonly name: string;
  readonly source: "explicit_boolean" | "explicit_choice" | "legacy_default_on";
  readonly effectId?: number | undefined;
}

export interface LegacyQuestMigrationResult {
  readonly xml: string;
  readonly changed: boolean;
  readonly migratedNodes: readonly MigratedLegacyQuestNode[];
  readonly unmappedInputs: readonly string[];
  readonly warnings: readonly string[];
}

const BUILD_TAG_RE = /<\s*Build\b([^>]*)>/i;
const CONFIG_BLOCK_RE = /<\s*Config\b([^>]*)>([\s\S]*?)<\/\s*Config\s*>/i;
const CONFIG_SET_BLOCK_RE = /<\s*ConfigSet\b([^>]*)>([\s\S]*?)<\/\s*ConfigSet\s*>/gi;
const INPUT_TAG_RE = /<\s*Input\b([^>]*?)\/?\s*>/gi;
const TREE_BLOCK_RE = /<\s*Tree\b([^>]*)>([\s\S]*?)<\/\s*Tree\s*>/i;
const SPEC_BLOCK_RE = /<\s*Spec\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\s*Spec\s*>)/gi;
const VARIANT_OVERRIDE_RE = /<\s*VariantOverride\b([^>]*?)\/?\s*>/gi;
const OVERRIDES_BLOCK_RE = /<\s*Overrides\b[^>]*>([\s\S]*?)<\/\s*Overrides\s*>/i;
const OVERRIDES_EMPTY_RE = /<\s*Overrides\b[^>]*\/>/i;
const NODES_ATTR_RE = /(\bnodes\s*=\s*)(["'])([^"']*)\2/i;

const KNOWN_QUEST_NODE_IDS: ReadonlySet<number> = new Set(
  WEGAME_QUEST_PASSIVE_ENTRIES.map((entry) => entry.hash),
);

function normalizeQuestConfigKey(key: string): string {
  return key.trim().toLowerCase().replace(/\s+/g, " ");
}

function buildLegacyConfigKeyLookup(): ReadonlyMap<string, WeGameQuestPassiveSpec> {
  const map = new Map<string, WeGameQuestPassiveSpec>();
  for (const entry of WEGAME_QUEST_PASSIVE_ENTRIES) {
    if (entry.configKey === null || isExpeditionLogbookQuestReward(entry.passiveId)) {
      continue;
    }
    map.set(normalizeQuestConfigKey(entry.configKey), entry);
  }
  const act1Spirit = map.get(normalizeQuestConfigKey("questAct 1FreythornKing In The Mists"));
  if (act1Spirit !== undefined) {
    map.set(normalizeQuestConfigKey("questAct 1FreythornThe King in the Mists"), act1Spirit);
  }
  return map;
}

const LEGACY_QUEST_BY_CONFIG_KEY = buildLegacyConfigKeyLookup();

function stripXmlComments(text: string): string {
  if (!text.includes("<!--")) {
    return text;
  }
  let out = "";
  let cursor = 0;
  while (cursor < text.length) {
    const open = text.indexOf("<!--", cursor);
    if (open < 0) {
      out += text.slice(cursor);
      break;
    }
    out += text.slice(cursor, open);
    const close = text.indexOf("-->", open + 4);
    if (close < 0) {
      break;
    }
    cursor = close + 3;
  }
  return out;
}

function extractActiveConfigBody(xmlNoComments: string): string | null {
  const cfgMatch = CONFIG_BLOCK_RE.exec(xmlNoComments);
  if (cfgMatch === null) {
    return null;
  }
  const cfgAttrs = cfgMatch[1] ?? "";
  const cfgBody = cfgMatch[2] ?? "";
  const activeSetId = readXmlAttr(cfgAttrs, "activeConfigSet")?.trim();
  CONFIG_SET_BLOCK_RE.lastIndex = 0;
  let firstSetBody: string | null = null;
  for (
    let m = CONFIG_SET_BLOCK_RE.exec(cfgBody);
    m !== null;
    m = CONFIG_SET_BLOCK_RE.exec(cfgBody)
  ) {
    const attrs = m[1] ?? "";
    const body = m[2] ?? "";
    if (firstSetBody === null) {
      firstSetBody = body;
    }
    if (
      activeSetId !== undefined &&
      activeSetId.length > 0 &&
      readXmlAttr(attrs, "id")?.trim() === activeSetId
    ) {
      return body;
    }
  }
  return firstSetBody ?? cfgBody;
}

interface ParsedLegacyQuestInput {
  readonly name: string;
  readonly boolVal?: string | undefined;
  readonly stringVal?: string | undefined;
}

function extractLegacyQuestConfigInputs(configBody: string): readonly ParsedLegacyQuestInput[] {
  const out: ParsedLegacyQuestInput[] = [];
  INPUT_TAG_RE.lastIndex = 0;
  for (let m = INPUT_TAG_RE.exec(configBody); m !== null; m = INPUT_TAG_RE.exec(configBody)) {
    const attrs = m[1] ?? "";
    const name = readXmlAttr(attrs, "name")?.trim();
    if (name === undefined || !/^quest/i.test(name)) {
      continue;
    }
    const boolVal = readXmlAttr(attrs, "boolean")?.trim();
    const stringVal = readXmlAttr(attrs, "string");
    out.push({
      name,
      ...(boolVal !== undefined ? { boolVal } : {}),
      ...(stringVal !== undefined ? { stringVal } : {}),
    });
  }
  return out;
}

interface ActiveSpecSlice {
  readonly start: number;
  readonly end: number;
  readonly rawTag: string;
  readonly attrs: string;
  readonly body: string | undefined;
  readonly isSelfClosing: boolean;
}

function maskXmlCommentsWithSpaces(text: string): string {
  if (!text.includes("<!--")) {
    return text;
  }
  let out = "";
  let cursor = 0;
  while (cursor < text.length) {
    const open = text.indexOf("<!--", cursor);
    if (open < 0) {
      out += text.slice(cursor);
      break;
    }
    out += text.slice(cursor, open);
    const close = text.indexOf("-->", open + 4);
    if (close < 0) {
      out += " ".repeat(text.length - open);
      break;
    }
    out += " ".repeat(close + 3 - open);
    cursor = close + 3;
  }
  return out;
}

function locateActiveSpecSlice(xml: string, xmlMasked: string): ActiveSpecSlice | null {
  const treeMatch = TREE_BLOCK_RE.exec(xmlMasked);
  if (treeMatch === null) {
    return null;
  }
  const treeStart = treeMatch.index;
  const treeAttrs = treeMatch[1] ?? "";
  const treeBody = treeMatch[2] ?? "";
  const treeBodyOffset = treeStart + treeMatch[0].indexOf(treeBody);
  const rawActive = readXmlAttr(treeAttrs, "activeSpec")?.trim();
  const activeIdx =
    rawActive !== undefined && /^\d+$/.test(rawActive) ? Number.parseInt(rawActive, 10) : 1;

  const specs: ActiveSpecSlice[] = [];
  SPEC_BLOCK_RE.lastIndex = 0;
  for (let m = SPEC_BLOCK_RE.exec(treeBody); m !== null; m = SPEC_BLOCK_RE.exec(treeBody)) {
    const start = treeBodyOffset + m.index;
    const end = start + m[0].length;
    const rawTag = xml.slice(start, end);
    const attrs = m[1] ?? "";
    const hasBody = m[2] !== undefined;
    const body = hasBody
      ? xml.slice(start + m[0].indexOf(">") + 1, end - m[0].slice(m[0].lastIndexOf("<")).length)
      : undefined;
    specs.push({
      start,
      end,
      rawTag,
      attrs,
      body,
      isSelfClosing: !hasBody,
    });
  }
  if (specs.length === 0) {
    return null;
  }
  return (activeIdx >= 1 && activeIdx <= specs.length ? specs[activeIdx - 1] : specs[0]) ?? null;
}

function parseNodeIdSet(attrs: string): Set<number> {
  const raw = readXmlAttr(attrs, "nodes") ?? "";
  const set = new Set<number>();
  for (const token of raw.split(",")) {
    const trimmed = token.trim();
    if (/^\d+$/.test(trimmed)) {
      const id = Number.parseInt(trimmed, 10);
      if (id > 0) set.add(id);
    }
  }
  return set;
}

function parseVariantOverrideNodeIds(specBody: string | undefined): Set<number> {
  const set = new Set<number>();
  if (specBody === undefined) {
    return set;
  }
  VARIANT_OVERRIDE_RE.lastIndex = 0;
  for (
    let m = VARIANT_OVERRIDE_RE.exec(specBody);
    m !== null;
    m = VARIANT_OVERRIDE_RE.exec(specBody)
  ) {
    const rawId = readXmlAttr(m[1] ?? "", "nodeId")?.trim();
    if (rawId !== undefined && /^\d+$/.test(rawId)) {
      set.add(Number.parseInt(rawId, 10));
    }
  }
  return set;
}

function parseCharLevel(xmlNoComments: string): number {
  const attrs = BUILD_TAG_RE.exec(xmlNoComments)?.[1] ?? "";
  const raw = readXmlAttr(attrs, "level")?.trim();
  if (raw === undefined || !/^\d+$/.test(raw)) {
    return 0;
  }
  return Number.parseInt(raw, 10);
}

function rewriteActiveSpecXml(
  spec: ActiveSpecSlice,
  nodesToAdd: readonly number[],
  overridesToAdd: readonly { readonly nodeId: number; readonly effectId: number }[],
): string {
  let updatedAttrs = spec.attrs;
  if (nodesToAdd.length > 0) {
    const addCsv = nodesToAdd.join(",");
    if (NODES_ATTR_RE.test(updatedAttrs)) {
      updatedAttrs = updatedAttrs.replace(
        NODES_ATTR_RE,
        (_full, prefix: string, quote: string, cur: string) => {
          const trimmed = cur.trim();
          const merged = trimmed.length > 0 ? `${trimmed},${addCsv}` : addCsv;
          return `${prefix}${quote}${merged}${quote}`;
        },
      );
    } else {
      updatedAttrs = `${updatedAttrs} nodes="${addCsv}"`;
    }
  }

  if (overridesToAdd.length === 0) {
    return spec.isSelfClosing
      ? `<Spec${updatedAttrs}/>`
      : `<Spec${updatedAttrs}>${spec.body ?? ""}</Spec>`;
  }

  const overrideLines = overridesToAdd
    .map((ov) => `\t\t\t\t<VariantOverride nodeId="${ov.nodeId}" effectId="${ov.effectId}"/>`)
    .join("\n");

  let updatedBody = spec.body ?? "";
  if (OVERRIDES_BLOCK_RE.test(updatedBody)) {
    updatedBody = updatedBody.replace(OVERRIDES_BLOCK_RE, (full) => {
      const closeIdx = full.toLowerCase().lastIndexOf("</overrides");
      if (closeIdx < 0) return full;
      const before = full.slice(0, closeIdx).trimEnd();
      const after = full.slice(closeIdx);
      return `${before}\n${overrideLines}\n\t\t\t${after}`;
    });
  } else if (OVERRIDES_EMPTY_RE.test(updatedBody)) {
    updatedBody = updatedBody.replace(
      OVERRIDES_EMPTY_RE,
      `<Overrides>\n${overrideLines}\n\t\t\t</Overrides>`,
    );
  } else {
    const trimmed = updatedBody.trimEnd();
    updatedBody = `${trimmed}\n\t\t\t<Overrides>\n${overrideLines}\n\t\t\t</Overrides>\n\t\t`;
  }

  return `<Spec${updatedAttrs}>${updatedBody}</Spec>`;
}

/**
 * Migrate legacy `QuestRewards.lua` `<Config><Input name="quest..."/>` entries (e.g. older
 * `poe.ninja` exports) into PoB2 `v0.27.0+` (`TreeData/1_0`) `isQuestReward` passive nodes
 * and `<VariantOverride>` entries without ever overwriting existing nodes or allocating
 * optional endgame Expedition Logbook boons (`LogbookQuestRune*`).
 */
export function migrateLegacyQuestRewardsXml(xml: string): LegacyQuestMigrationResult {
  const empty: LegacyQuestMigrationResult = {
    xml,
    changed: false,
    migratedNodes: [],
    unmappedInputs: [],
    warnings: [],
  };
  if (!xml.includes("<Config") || !xml.includes("<Spec")) {
    return empty;
  }

  const xmlMasked = maskXmlCommentsWithSpaces(xml);
  const activeSpec = locateActiveSpecSlice(xml, xmlMasked);
  if (activeSpec === null) {
    return empty;
  }
  const treeVer = readXmlAttr(activeSpec.attrs, "treeVersion")?.trim() ?? "";
  const verTuple = parseTreeVersionTuple(treeVer);
  if (verTuple === null || verTuple[0] < 1) {
    return empty;
  }

  const xmlNoComments = stripXmlComments(xml);
  const configBody = extractActiveConfigBody(xmlNoComments);
  if (configBody === null) {
    return empty;
  }
  const legacyInputs = extractLegacyQuestConfigInputs(configBody);
  if (legacyInputs.length === 0) {
    return empty;
  }

  const existingNodes = parseNodeIdSet(activeSpec.attrs);
  const existingOverrides = parseVariantOverrideNodeIds(activeSpec.body);
  const hasAnyExistingQuestNode = [...existingNodes].some((id) => KNOWN_QUEST_NODE_IDS.has(id));

  const nodesToAddSet = new Set<number>();
  const overridesToAdd: Array<{ readonly nodeId: number; readonly effectId: number }> = [];
  const queuedOverrideIds = new Set<number>();
  const migratedNodes: MigratedLegacyQuestNode[] = [];
  const unmappedInputs: string[] = [];
  const explicitBooleanFalseHashes = new Set<number>();
  let hasExplicitBooleanTrue = false;

  for (const inp of legacyInputs) {
    const spec = LEGACY_QUEST_BY_CONFIG_KEY.get(normalizeQuestConfigKey(inp.name));
    if (spec === undefined) {
      const boolLow = inp.boolVal?.toLowerCase();
      const strTrim = inp.stringVal?.trim().toLowerCase() ?? "";
      if (
        boolLow === "false" ||
        (boolLow === undefined && (strTrim.length === 0 || strTrim === "none"))
      ) {
        continue;
      }
      unmappedInputs.push(inp.name);
      continue;
    }

    if (spec.kind === "fixed") {
      const boolLow = inp.boolVal?.toLowerCase();
      if (boolLow === "true") {
        hasExplicitBooleanTrue = true;
        if (!existingNodes.has(spec.hash) && !nodesToAddSet.has(spec.hash)) {
          nodesToAddSet.add(spec.hash);
          migratedNodes.push({
            nodeId: spec.hash,
            name: spec.name,
            source: "explicit_boolean",
          });
        }
      } else if (boolLow === "false") {
        explicitBooleanFalseHashes.add(spec.hash);
      } else {
        unmappedInputs.push(inp.name);
      }
      continue;
    }

    // Choice quest reward
    if (inp.stringVal === undefined) {
      if (inp.boolVal?.toLowerCase() !== "false") {
        unmappedInputs.push(inp.name);
      }
      continue;
    }
    const lines = inp.stringVal
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (lines.length === 0 || (lines.length === 1 && lines[0]?.toLowerCase() === "none")) {
      continue;
    }
    const effectId = matchChoiceQuestEffectId(lines, spec.options);
    if (effectId === null) {
      unmappedInputs.push(inp.name);
      continue;
    }
    const needsNode = !existingNodes.has(spec.hash) && !nodesToAddSet.has(spec.hash);
    const needsOverride = !existingOverrides.has(spec.hash) && !queuedOverrideIds.has(spec.hash);
    if (needsNode) {
      nodesToAddSet.add(spec.hash);
    }
    if (needsOverride) {
      queuedOverrideIds.add(spec.hash);
      overridesToAdd.push({ nodeId: spec.hash, effectId });
    }
    if (needsNode || needsOverride) {
      migratedNodes.push({
        nodeId: spec.hash,
        name: spec.name,
        source: "explicit_choice",
        effectId,
      });
    }
  }

  // Sparse PoB2 v0.26.0 / poe.ninja XMLs omit fixed campaign boolean quests whose defaultState=true.
  // When <Spec> has zero v0.27.0 isQuestReward nodes and no explicit boolean="true" quest inputs,
  // restore non-disabled fixed campaign rewards for endgame (Lv65+) builds, excluding Logbook boons.
  const warnings: string[] = [];
  const charLevel = parseCharLevel(xmlNoComments);
  if (!hasAnyExistingQuestNode && !hasExplicitBooleanTrue) {
    if (charLevel >= 65) {
      for (const entry of WEGAME_QUEST_PASSIVE_ENTRIES) {
        if (
          entry.kind !== "fixed" ||
          entry.configKey === null ||
          isExpeditionLogbookQuestReward(entry.passiveId)
        ) {
          continue;
        }
        if (
          explicitBooleanFalseHashes.has(entry.hash) ||
          existingNodes.has(entry.hash) ||
          nodesToAddSet.has(entry.hash)
        ) {
          continue;
        }
        nodesToAddSet.add(entry.hash);
        migratedNodes.push({
          nodeId: entry.hash,
          name: entry.name,
          source: "legacy_default_on",
        });
      }
    } else {
      warnings.push(
        `[legacy-quest-xml] Detected legacy <Config> quest reward inputs on a Lv${charLevel || "?"} TreeData/${treeVer} build without v0.27.0 quest tree nodes; fixed campaign rewards were not auto-assumed—verify campaign quest nodes on the Passive Tree.`,
      );
    }
  }

  const nodesToAdd = [...nodesToAddSet].sort((a, b) => a - b);
  overridesToAdd.sort((a, b) => a.nodeId - b.nodeId || a.effectId - b.effectId);

  let nextXml = xml;
  if (nodesToAdd.length > 0 || overridesToAdd.length > 0) {
    const rewrittenSpec = rewriteActiveSpecXml(activeSpec, nodesToAdd, overridesToAdd);
    nextXml = `${xml.slice(0, activeSpec.start)}${rewrittenSpec}${xml.slice(activeSpec.end)}`;
    const explicitCount = migratedNodes.filter((n) => n.source !== "legacy_default_on").length;
    const defaultCount = migratedNodes.filter((n) => n.source === "legacy_default_on").length;
    const names = migratedNodes.map((n) => `${n.name} (#${n.nodeId})`).join(", ");
    const breakdown =
      defaultCount > 0
        ? `${explicitCount} explicit + ${defaultCount} v0.26.0 default-ON fixed campaign`
        : `${explicitCount} explicit`;
    warnings.push(
      `[legacy-quest-migrated] Migrated ${migratedNodes.length} legacy <Config> quest reward(s) (${breakdown}) into TreeData/${treeVer} passive nodes (${names}); Expedition Logbook boons were not auto-allocated.`,
    );
  }

  if (unmappedInputs.length > 0) {
    const uniqueUnmapped = [...new Set(unmappedInputs)];
    warnings.push(
      `[legacy-quest-xml] Legacy <Config> quest input(s) could not be uniquely mapped to TreeData/${treeVer} passive nodes (${uniqueUnmapped.join(", ")}); verify campaign quest reward nodes on the Passive Tree in PoB2 or in-game.`,
    );
  }

  return {
    xml: nextXml,
    changed: nextXml !== xml,
    migratedNodes,
    unmappedInputs: [...new Set(unmappedInputs)],
    warnings,
  };
}
