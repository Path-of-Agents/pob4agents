// SPDX-License-Identifier: GPL-3.0-only
import { isExpeditionLogbookQuestReward } from "@pob4agents/core";
import { parseTreeVersionTuple } from "@pob4agents/game-data";
import {
  applyDisjointXmlEdits,
  buildTagRemovalEdit,
  findLeafElementEnd,
  findOpenTags,
  findTagBlocks,
  maskXmlCommentsAsciiLower,
  updateNodesAttr,
  type XmlBlockSpan,
  type XmlTextEdit,
} from "./legacy_quest_xml_scan.js";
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

interface ParsedLegacyQuestInput {
  readonly name: string;
  readonly start: number;
  readonly removalEnd: number | null;
  readonly boolVal?: string | undefined;
  readonly stringVal?: string | undefined;
}

interface ClassifiedLegacyInputs {
  readonly nodesToAddSet: Set<number>;
  readonly overridesToAdd: Array<{ readonly nodeId: number; readonly effectId: number }>;
  readonly migratedNodes: MigratedLegacyQuestNode[];
  readonly unmappedInputs: string[];
  readonly consumedInputs: ParsedLegacyQuestInput[];
  readonly explicitBooleanFalseHashes: Set<number>;
  readonly hasExplicitBooleanTrue: boolean;
  readonly recognizedCampaignCount: number;
}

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

function locateActiveConfigBodyRange(
  xml: string,
  maskedLower: string,
): { readonly start: number; readonly end: number } | null {
  const cfg = findTagBlocks(maskedLower, "config", 0, maskedLower.length)[0];
  if (cfg === undefined || cfg.isSelfClosing) {
    return null;
  }
  const activeSetId = readXmlAttr(
    xml.slice(cfg.attrsStart, cfg.attrsEnd),
    "activeConfigSet",
  )?.trim();
  const sets = findTagBlocks(maskedLower, "configset", cfg.bodyStart, cfg.bodyEnd);
  let firstSet: XmlBlockSpan | undefined;
  for (const cfgSet of sets) {
    if (cfgSet.isSelfClosing) {
      continue;
    }
    if (firstSet === undefined) {
      firstSet = cfgSet;
    }
    if (
      activeSetId !== undefined &&
      activeSetId.length > 0 &&
      readXmlAttr(xml.slice(cfgSet.attrsStart, cfgSet.attrsEnd), "id")?.trim() === activeSetId
    ) {
      return { start: cfgSet.bodyStart, end: cfgSet.bodyEnd };
    }
  }
  return firstSet !== undefined
    ? { start: firstSet.bodyStart, end: firstSet.bodyEnd }
    : { start: cfg.bodyStart, end: cfg.bodyEnd };
}

function extractLegacyQuestConfigInputs(
  xml: string,
  maskedLower: string,
  range: { readonly start: number; readonly end: number },
): readonly ParsedLegacyQuestInput[] {
  const out: ParsedLegacyQuestInput[] = [];
  const tags = findOpenTags(maskedLower, "input", range.start, range.end);
  for (let i = 0; i < tags.length; i += 1) {
    const tag = tags[i];
    if (tag === undefined) {
      continue;
    }
    const attrs = xml.slice(tag.attrsStart, tag.attrsEnd);
    const name = readXmlAttr(attrs, "name")?.trim();
    if (name === undefined || !name.toLowerCase().startsWith("quest")) {
      continue;
    }
    const searchLimit = tags[i + 1]?.start ?? range.end;
    const removalEnd = findLeafElementEnd(maskedLower, "input", tag, searchLimit);
    const boolVal = readXmlAttr(attrs, "boolean")?.trim();
    const stringVal = readXmlAttr(attrs, "string");
    out.push({
      name,
      start: tag.start,
      removalEnd,
      ...(boolVal !== undefined ? { boolVal } : {}),
      ...(stringVal !== undefined ? { stringVal } : {}),
    });
  }
  return out;
}

function locateActiveSpecBlock(xml: string, maskedLower: string): XmlBlockSpan | null {
  const tree = findTagBlocks(maskedLower, "tree", 0, maskedLower.length)[0];
  if (tree === undefined || tree.isSelfClosing) {
    return null;
  }
  const rawActive = readXmlAttr(xml.slice(tree.attrsStart, tree.attrsEnd), "activeSpec")?.trim();
  const activeIdx =
    rawActive !== undefined && /^\d+$/.test(rawActive) ? Number.parseInt(rawActive, 10) : 1;
  const specs = findTagBlocks(maskedLower, "spec", tree.bodyStart, tree.bodyEnd);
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

function parseVariantOverrideNodeIds(
  xml: string,
  maskedLower: string,
  spec: XmlBlockSpan,
): Set<number> {
  const set = new Set<number>();
  if (spec.isSelfClosing) {
    return set;
  }
  for (const tag of findOpenTags(maskedLower, "variantoverride", spec.bodyStart, spec.bodyEnd)) {
    const rawId = readXmlAttr(xml.slice(tag.attrsStart, tag.attrsEnd), "nodeId")?.trim();
    if (rawId !== undefined && /^\d+$/.test(rawId)) {
      set.add(Number.parseInt(rawId, 10));
    }
  }
  return set;
}

function parseCharLevel(xml: string, maskedLower: string): number {
  const buildTag = findOpenTags(maskedLower, "build", 0, maskedLower.length)[0];
  if (buildTag === undefined) {
    return 0;
  }
  const raw = readXmlAttr(xml.slice(buildTag.attrsStart, buildTag.attrsEnd), "level")?.trim();
  if (raw === undefined || !/^\d+$/.test(raw)) {
    return 0;
  }
  return Number.parseInt(raw, 10);
}

function rewriteActiveSpecXml(
  xml: string,
  maskedLower: string,
  spec: XmlBlockSpan,
  nodesToAdd: readonly number[],
  overridesToAdd: readonly { readonly nodeId: number; readonly effectId: number }[],
): string {
  const updatedAttrs = updateNodesAttr(xml.slice(spec.attrsStart, spec.attrsEnd), nodesToAdd);
  if (overridesToAdd.length === 0) {
    return spec.isSelfClosing
      ? `<Spec${updatedAttrs}/>`
      : `<Spec${updatedAttrs}>${xml.slice(spec.bodyStart, spec.bodyEnd)}</Spec>`;
  }

  const overrideLines = overridesToAdd
    .map((ov) => `\t\t\t\t<VariantOverride nodeId="${ov.nodeId}" effectId="${ov.effectId}"/>`)
    .join("\n");

  const ovBlock = spec.isSelfClosing
    ? undefined
    : findTagBlocks(maskedLower, "overrides", spec.bodyStart, spec.bodyEnd)[0];
  let updatedBody: string;
  if (ovBlock !== undefined && !ovBlock.isSelfClosing) {
    const before = xml.slice(spec.bodyStart, ovBlock.bodyEnd).trimEnd();
    const after = xml.slice(ovBlock.bodyEnd, spec.bodyEnd);
    updatedBody = `${before}\n${overrideLines}\n\t\t\t${after}`;
  } else if (ovBlock?.isSelfClosing) {
    const before = xml.slice(spec.bodyStart, ovBlock.start);
    const after = xml.slice(ovBlock.end, spec.bodyEnd);
    updatedBody = `${before}<Overrides>\n${overrideLines}\n\t\t\t</Overrides>${after}`;
  } else {
    const trimmed = spec.isSelfClosing ? "" : xml.slice(spec.bodyStart, spec.bodyEnd).trimEnd();
    updatedBody = `${trimmed}\n\t\t\t<Overrides>\n${overrideLines}\n\t\t\t</Overrides>\n\t\t`;
  }
  return `<Spec${updatedAttrs}>${updatedBody}</Spec>`;
}

function classifyLegacyQuestInputs(
  legacyInputs: readonly ParsedLegacyQuestInput[],
  existingNodes: ReadonlySet<number>,
  existingOverrides: ReadonlySet<number>,
): ClassifiedLegacyInputs {
  const nodesToAddSet = new Set<number>();
  const overridesToAdd: Array<{ readonly nodeId: number; readonly effectId: number }> = [];
  const queuedOverrideIds = new Set<number>();
  const migratedNodes: MigratedLegacyQuestNode[] = [];
  const unmappedInputs: string[] = [];
  const consumedInputs: ParsedLegacyQuestInput[] = [];
  const explicitBooleanFalseHashes = new Set<number>();
  let hasExplicitBooleanTrue = false;
  let recognizedCampaignCount = 0;

  for (const inp of legacyInputs) {
    if (isExpeditionLogbookQuestReward(inp.name)) {
      continue;
    }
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

    recognizedCampaignCount += 1;
    if (spec.kind === "fixed") {
      const boolLow = inp.boolVal?.toLowerCase();
      if (boolLow === "true") {
        hasExplicitBooleanTrue = true;
        consumedInputs.push(inp);
        if (!existingNodes.has(spec.hash) && !nodesToAddSet.has(spec.hash)) {
          nodesToAddSet.add(spec.hash);
          migratedNodes.push({ nodeId: spec.hash, name: spec.name, source: "explicit_boolean" });
        }
      } else if (boolLow === "false") {
        explicitBooleanFalseHashes.add(spec.hash);
        consumedInputs.push(inp);
      } else {
        unmappedInputs.push(inp.name);
      }
      continue;
    }

    if (inp.stringVal === undefined) {
      if (inp.boolVal?.toLowerCase() !== "false") {
        unmappedInputs.push(inp.name);
      } else {
        consumedInputs.push(inp);
      }
      continue;
    }
    const lines = inp.stringVal
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (lines.length === 0 || (lines.length === 1 && lines[0]?.toLowerCase() === "none")) {
      consumedInputs.push(inp);
      continue;
    }
    const effectId = matchChoiceQuestEffectId(lines, spec.options);
    if (effectId === null) {
      unmappedInputs.push(inp.name);
      continue;
    }
    consumedInputs.push(inp);
    const needsNode = !existingNodes.has(spec.hash) && !nodesToAddSet.has(spec.hash);
    const needsOverride = !existingOverrides.has(spec.hash) && !queuedOverrideIds.has(spec.hash);
    if (needsNode) nodesToAddSet.add(spec.hash);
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

  return {
    nodesToAddSet,
    overridesToAdd,
    migratedNodes,
    unmappedInputs,
    consumedInputs,
    explicitBooleanFalseHashes,
    hasExplicitBooleanTrue,
    recognizedCampaignCount,
  };
}

function appendDefaultFixedCampaignQuests(
  classified: ClassifiedLegacyInputs,
  existingNodes: ReadonlySet<number>,
  charLevel: number,
  treeVer: string,
  warnings: string[],
): void {
  if (classified.hasExplicitBooleanTrue || classified.recognizedCampaignCount === 0) {
    return;
  }
  if (charLevel < 65) {
    warnings.push(
      `[legacy-quest-xml] Detected legacy <Config> quest reward inputs on a Lv${charLevel || "?"} TreeData/${treeVer} build without v0.27.0 quest tree nodes; fixed campaign rewards were not auto-assumed—verify campaign quest nodes on the Passive Tree.`,
    );
    return;
  }
  for (const entry of WEGAME_QUEST_PASSIVE_ENTRIES) {
    if (
      entry.kind !== "fixed" ||
      entry.configKey === null ||
      isExpeditionLogbookQuestReward(entry.passiveId)
    ) {
      continue;
    }
    if (
      classified.explicitBooleanFalseHashes.has(entry.hash) ||
      existingNodes.has(entry.hash) ||
      classified.nodesToAddSet.has(entry.hash)
    ) {
      continue;
    }
    classified.nodesToAddSet.add(entry.hash);
    classified.migratedNodes.push({
      nodeId: entry.hash,
      name: entry.name,
      source: "legacy_default_on",
    });
  }
}

/**
 * Migrate legacy `QuestRewards.lua` `<Config><Input name="quest..."/>` entries (e.g. older
 * `poe.ninja` exports) into PoB2 `v0.27.0+` (`TreeData/1_0`) `isQuestReward` passive nodes
 * and `<VariantOverride>` entries without overwriting modern v0.27.0 quest allocations or
 * allocating optional endgame Expedition Logbook boons (`LogbookQuestRune*`).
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

  const maskedLower = maskXmlCommentsAsciiLower(xml);
  const activeSpec = locateActiveSpecBlock(xml, maskedLower);
  if (activeSpec === null) {
    return empty;
  }
  const specAttrs = xml.slice(activeSpec.attrsStart, activeSpec.attrsEnd);
  const treeVer = readXmlAttr(specAttrs, "treeVersion")?.trim() ?? "";
  const verTuple = parseTreeVersionTuple(treeVer);
  if (verTuple === null || verTuple[0] < 1) {
    return empty;
  }

  const configRange = locateActiveConfigBodyRange(xml, maskedLower);
  if (configRange === null) {
    return empty;
  }
  const legacyInputs = extractLegacyQuestConfigInputs(xml, maskedLower, configRange);
  if (legacyInputs.length === 0) {
    return empty;
  }

  const existingNodes = parseNodeIdSet(specAttrs);
  if ([...existingNodes].some((id) => KNOWN_QUEST_NODE_IDS.has(id))) {
    return empty;
  }

  const existingOverrides = parseVariantOverrideNodeIds(xml, maskedLower, activeSpec);
  const classified = classifyLegacyQuestInputs(legacyInputs, existingNodes, existingOverrides);

  const warnings: string[] = [];
  const charLevel = parseCharLevel(xml, maskedLower);
  appendDefaultFixedCampaignQuests(classified, existingNodes, charLevel, treeVer, warnings);

  const nodesToAdd = [...classified.nodesToAddSet].sort((a, b) => a - b);
  classified.overridesToAdd.sort((a, b) => a.nodeId - b.nodeId || a.effectId - b.effectId);

  let nextXml = xml;
  if (nodesToAdd.length > 0 || classified.overridesToAdd.length > 0) {
    const rewrittenSpec = rewriteActiveSpecXml(
      xml,
      maskedLower,
      activeSpec,
      nodesToAdd,
      classified.overridesToAdd,
    );
    const edits: XmlTextEdit[] = [
      { start: activeSpec.start, end: activeSpec.end, replacement: rewrittenSpec },
    ];
    for (const inp of classified.consumedInputs) {
      if (inp.removalEnd !== null) {
        edits.push(buildTagRemovalEdit(xml, inp.start, inp.removalEnd));
      }
    }
    nextXml = applyDisjointXmlEdits(xml, edits);

    const explicitCount = classified.migratedNodes.filter(
      (n) => n.source !== "legacy_default_on",
    ).length;
    const defaultCount = classified.migratedNodes.filter(
      (n) => n.source === "legacy_default_on",
    ).length;
    const names = classified.migratedNodes.map((n) => `${n.name} (#${n.nodeId})`).join(", ");
    const breakdown =
      defaultCount > 0
        ? `${explicitCount} explicit + ${defaultCount} v0.26.0 default-ON fixed campaign`
        : `${explicitCount} explicit`;
    warnings.push(
      `[legacy-quest-migrated] Migrated ${classified.migratedNodes.length} legacy <Config> quest reward(s) (${breakdown}) into TreeData/${treeVer} passive nodes (${names}); Expedition Logbook boons were not auto-allocated.`,
    );
  }

  const uniqueUnmapped = [...new Set(classified.unmappedInputs)];
  if (uniqueUnmapped.length > 0) {
    warnings.push(
      `[legacy-quest-xml] Legacy <Config> quest input(s) could not be uniquely mapped to TreeData/${treeVer} passive nodes (${uniqueUnmapped.join(", ")}); verify campaign quest reward nodes on the Passive Tree in PoB2 or in-game.`,
    );
  }

  return {
    xml: nextXml,
    changed: nextXml !== xml,
    migratedNodes: classified.migratedNodes,
    unmappedInputs: uniqueUnmapped,
    warnings,
  };
}
