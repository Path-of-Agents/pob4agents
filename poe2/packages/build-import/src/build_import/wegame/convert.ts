// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  isRecord,
  ownValue,
  readNonBlankString,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import {
  isPaleSovereignItem,
  isSquireSkillGemIdentity,
  SQUIRE_ASCENDANCY_NODE_ID,
  SQUIRE_SKILL_NAME,
  validateBuildXml,
} from "@pob4agents/game-data";
import { MAX_CHARACTER_LEVEL } from "@pob4agents/schema";
import type { WeGameBaseItemProfile } from "./base_disambig.js";
import { buildWeGameCompletionChecklist, type WeGameCompletionChecklistItem } from "./checklist.js";
import { formatWeGamePob2Xml } from "./convert_xml.js";
import { extractEquipmentJewelBindings } from "./equipment_jewels.js";
import type { FixedUniqueTagMap } from "./fixed_unique_tags.js";
import {
  extractWeGameItemGrantedSkills,
  renderWeGameItemText,
  resolveWeGameItemDisplayName,
  type WeGameModFidelityCounter,
  type WeGameTagRestoreCounter,
} from "./item_render.js";
import {
  parseJewelDataString,
  resolveJewelNodeId,
  resolveJewelSlotMeta,
  synthesizeWeGameJewelItem,
} from "./jewel_extract.js";
import { PASSIVE_JEWEL_SLOTS_1_0 } from "./jewel_slots_1_0.js";
import type { QuestRewardSpecInput } from "./quest_config.js";
import {
  parseWeGameTreeSection,
  resolveWeGameQuestConfig,
  type WeGameQuestAbi,
  type WeGameTreeQuestNodeInput,
} from "./quest_passives.js";
import {
  buildBoundWeGameSkillGroups,
  type EquippedGrantedSkillRef,
  type TreeGrantedSkillRef,
} from "./skill_binding.js";
import {
  CHARACTER_RUNE_SLOTS,
  type ClassSpec,
  DEFAULT_QUEST_BOOLEAN_KEYS,
  DEFAULT_QUEST_OPTION_KEYS,
  EQUIPMENT_SLOT_MAP,
  PASSIVE_JEWEL_SLOTS,
  resolveClassSpecPure,
} from "./tables.js";
import { WeGameTranslator } from "./translate.js";
import type { TreeVariantNodeSpec } from "./variant_nodes.js";

export interface WeGameImportResult {
  readonly xml: string;
  readonly className: string;
  readonly ascendancyName: string;
  readonly level: number;
  readonly warnings: readonly string[];
  readonly checklist: readonly WeGameCompletionChecklistItem[];
  readonly stats: Readonly<Record<string, number>>;
}

export interface WeGameConvertOptions {
  readonly translator?: WeGameTranslator | undefined;
  readonly treeVersion?: string | undefined;
  readonly extraClassSpecs?: readonly ClassSpec[] | undefined;
  readonly jewelSlots?: Readonly<Record<number, number>> | undefined;
  readonly questAbi?: WeGameQuestAbi | undefined;
  readonly treeQuestNodes?: readonly WeGameTreeQuestNodeInput[] | undefined;
  readonly treeVariantNodes?: readonly TreeVariantNodeSpec[] | undefined;
  readonly questBooleanKeys?: readonly string[] | undefined;
  readonly questOptionKeys?: readonly string[] | undefined;
  readonly questRewards?: readonly QuestRewardSpecInput[] | undefined;
  readonly treeGrantedSkills?: readonly TreeGrantedSkillRef[] | undefined;
  readonly treeGrantedSkillsVersion?: string | undefined;
  readonly fixedUniqueTags?: FixedUniqueTagMap | undefined;
  readonly baseProfiles?: ReadonlyMap<string, WeGameBaseItemProfile> | undefined;
  readonly existingNotes?: string | undefined;
}

function mapEquipmentSlot(item: Readonly<Record<string, unknown>>): string | null {
  const inv = readOptionalString(item, "inventoryId") ?? "";
  if (inv === "Flask") {
    const x = readOptionalNumber(item, "x");
    if (x !== undefined && Number.isInteger(x) && x >= 0 && x <= 7) {
      return x < 2 ? `Flask ${x + 1}` : `Charm ${x - 1}`;
    }
    return null;
  }
  return ownValue(EQUIPMENT_SLOT_MAP, inv) ?? null;
}

interface CollectedWeGameGear {
  readonly items: ReadonlyArray<readonly [number, string]>;
  readonly slotBindings: ReadonlyArray<readonly [string, number]>;
  readonly runeSlots: ReadonlyArray<readonly [string, string]>;
  readonly jewelSockets: ReadonlyArray<readonly [number, number]>;
  readonly equippedGrantedSkills: readonly EquippedGrantedSkillRef[];
  readonly equippedItemsCount: number;
  readonly hasWs2Weapon: boolean;
  readonly hasWs3Weapon: boolean;
  readonly hasSwapWeapon: boolean;
  readonly resolvedRawRunes: ReadonlySet<string>;
  readonly ambiguousBases: readonly string[];
}

function collectWeGameGear(
  rawBundle: Readonly<Record<string, unknown>>,
  treeObj: Readonly<Record<string, unknown>>,
  jewelSlots: Readonly<Record<number, number>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
  isShaman: boolean,
  treeVersion: string,
  fidelity: WeGameModFidelityCounter,
  fixedUniqueTags?: FixedUniqueTagMap | undefined,
  tagRestoreCounter?: WeGameTagRestoreCounter | undefined,
  baseProfiles?: ReadonlyMap<string, WeGameBaseItemProfile> | undefined,
): CollectedWeGameGear {
  const items: Array<readonly [number, string]> = [];
  const slotBindings: Array<readonly [string, number]> = [];
  const rawRuneSlots: Array<{
    readonly x: number;
    readonly slotName: string;
    readonly runeName: string;
  }> = [];
  const equippedGrantedSkills: EquippedGrantedSkillRef[] = [];
  const resolvedRawRunes = new Set<string>();
  const ambiguousBases: string[] = [];
  let nextItemId = 1;
  let equippedItemsCount = 0;
  let hasWs2Weapon = false;
  let hasWs3Weapon = false;
  let hasSwapWeapon = false;

  for (const rawItem of Array.isArray(rawBundle.equipments) ? rawBundle.equipments : []) {
    if (!isRecord(rawItem)) {
      continue;
    }
    if (readOptionalString(rawItem, "inventoryId") === "Chakra") {
      const x = readOptionalNumber(rawItem, "x");
      const runeSlotName =
        x !== undefined && Number.isInteger(x)
          ? ownValue(CHARACTER_RUNE_SLOTS, String(x))
          : undefined;
      if (runeSlotName === undefined || x === undefined) {
        warnings.add(`Character rune slot omitted: Chakra x=${String(x ?? "")}`);
        continue;
      }
      const rawRune =
        readNonBlankString(rawItem, "baseType") ?? readNonBlankString(rawItem, "typeLine") ?? "";
      const runeRes = translator.translateRune(rawRune);
      if (runeRes.matched && runeRes.translated.length > 0) {
        resolvedRawRunes.add(rawRune.trim());
        resolvedRawRunes.add(runeRes.translated.trim());
      } else if (!runeRes.matched) {
        warnings.add(`Untranslated rune preserved: ${runeRes.translated}`);
      }
      if (runeRes.translated.length > 0) {
        rawRuneSlots.push({ x, slotName: runeSlotName, runeName: runeRes.translated });
      }
      continue;
    }
    const slotName = mapEquipmentSlot(rawItem);
    if (slotName === null) {
      warnings.add(`Equipment slot omitted: '${readOptionalString(rawItem, "inventoryId") ?? ""}'`);
      continue;
    }
    if (slotName === "Weapon 1 Swap" || slotName === "Weapon 2 Swap") {
      hasWs2Weapon = true;
      hasSwapWeapon = true;
    } else if (slotName === "Weapon 1 Set 3" || slotName === "Weapon 2 Set 3") {
      hasWs3Weapon = true;
      hasSwapWeapon = true;
    }
    const itemId = nextItemId;
    items.push([
      itemId,
      renderWeGameItemText(
        rawItem,
        translator,
        warnings,
        isShaman,
        fidelity,
        resolvedRawRunes,
        fixedUniqueTags,
        tagRestoreCounter,
        baseProfiles,
        ambiguousBases,
      ),
    ]);
    slotBindings.push([slotName, itemId]);
    equippedItemsCount += 1;
    const itemDisplayName = resolveWeGameItemDisplayName(rawItem, translator, baseProfiles);
    for (const gs of extractWeGameItemGrantedSkills(rawItem, translator)) {
      equippedGrantedSkills.push({
        itemId,
        itemName: itemDisplayName,
        slotName,
        skillId: gs.skillId,
        name: gs.name,
        grantName: gs.grantName,
        level: gs.level,
        hasGemEntry: gs.hasGemEntry,
      });
    }
    nextItemId += 1;

    for (const eqJewel of extractEquipmentJewelBindings(rawItem, slotName, translator, warnings)) {
      const jewelId = nextItemId;
      items.push([
        jewelId,
        renderWeGameItemText(
          eqJewel.item,
          translator,
          warnings,
          isShaman,
          fidelity,
          resolvedRawRunes,
          fixedUniqueTags,
          tagRestoreCounter,
        ),
      ]);
      slotBindings.push([eqJewel.slotName, jewelId]);
      nextItemId += 1;
    }
  }

  const jewelRadiusMeta = isRecord(treeObj.jewel_radius_meta)
    ? treeObj.jewel_radius_meta
    : isRecord(treeObj.jewel_data)
      ? treeObj.jewel_data
      : null;
  const jewelsParsed = parseJewelDataString(readOptionalString(rawBundle, "jewel_data") ?? "");
  const jewelSockets: Array<readonly [number, number]> = [];
  for (const entry of jewelsParsed) {
    if (!isRecord(entry.jewel)) {
      continue;
    }
    const sockId = readOptionalString(entry, "socket_id") ?? "";
    const nodeId = resolveJewelNodeId(sockId, jewelSlots);
    if (nodeId === null) {
      warnings.add(`Unknown jewel socket: ${sockId}`);
      continue;
    }
    const slotMeta = resolveJewelSlotMeta(sockId, jewelRadiusMeta);
    const synthItem = synthesizeWeGameJewelItem(entry.jewel, slotMeta, translator, treeVersion);
    const renderedJewel = renderWeGameItemText(
      synthItem,
      translator,
      warnings,
      isShaman,
      fidelity,
      resolvedRawRunes,
      fixedUniqueTags,
      tagRestoreCounter,
    );
    const rawDisp = (readOptionalString(entry.jewel, "display_name") ?? "").trim();
    const enDisp = rawDisp.length > 0 ? translator.translateItemName(rawDisp, true).translated : "";
    const isMegalomaniac =
      rawDisp === "妄想症" || enDisp === "Megalomaniac" || enDisp === "The Megalomaniac";
    const hasAnyMod = [
      "explicitMods",
      "implicitMods",
      "enchantMods",
      "craftedMods",
      "fracturedMods",
      "desecratedMods",
      "mutatedMods",
    ].some((k) => Array.isArray(synthItem[k]) && synthItem[k].length > 0);
    if (isMegalomaniac && !hasAnyMod) {
      warnings.add(
        `WeGame GetJewels omitted Allocates modifiers (mod_descriptions=[]) for Megalomaniac at socket ${nodeId}; add its Allocates <Notable> lines manually.`,
      );
    }
    items.push([nextItemId, renderedJewel]);
    jewelSockets.push([nodeId, nextItemId]);
    nextItemId += 1;
  }

  rawRuneSlots.sort((a, b) => a.x - b.x);
  const runeSlots: Array<readonly [string, string]> = rawRuneSlots.map((r) => [
    r.slotName,
    r.runeName,
  ]);
  return {
    items,
    slotBindings,
    runeSlots,
    jewelSockets,
    equippedGrantedSkills,
    equippedItemsCount,
    hasWs2Weapon,
    hasWs3Weapon,
    hasSwapWeapon,
    resolvedRawRunes,
    ambiguousBases,
  };
}

function appendWeGameConversionWarnings(params: {
  readonly warnings: Set<string>;
  readonly level: number;
  readonly treeWs2Len: number;
  readonly treeWs3Len: number;
  readonly gear: CollectedWeGameGear;
  readonly fidelity: WeGameModFidelityCounter;
  readonly hasSquire: boolean;
}): number {
  const { warnings, level, treeWs2Len, treeWs3Len, gear, fidelity, hasSquire } = params;
  warnings.add(
    "Check main skill, combat configuration, and resistance cap/overcap buffer penalty before comparing upgrades.",
  );
  warnings.add(
    "WeGame API 不导出常驻精魂开关态，请核对已启用光环 (WeGame API does not export persistent Spirit aura toggle states; verify enabled auras).",
  );
  if (gear.hasSwapWeapon || treeWs2Len > 0 || treeWs3Len > 0) {
    warnings.add(
      "WeGame does not export skill weapon-set bindings; assign WS1/WS2/WS3 bindings on the Skills tab.",
    );
  }
  const missingSwapSets: string[] = [];
  if (treeWs2Len > 0 && !gear.hasWs2Weapon) {
    missingSwapSets.push("WS2");
  }
  if (treeWs3Len > 0 && !gear.hasWs3Weapon) {
    missingSwapSets.push("WS3");
  }
  if (missingSwapSets.length > 0) {
    warnings.add(
      `Passive tree allocates ${missingSwapSets.join("/")} weapon-set nodes without equipped ${missingSwapSets.join("/")} weapon items (character may lock a single weapon across multiple weapon sets or WeGame omitted swap weapon slots).`,
    );
  }
  const unresolvedRate =
    fidelity.totalMods > 0
      ? Number((fidelity.untranslatedMods / fidelity.totalMods).toFixed(4))
      : 0;
  if (fidelity.untranslatedMods > 0) {
    warnings.add(
      `[wegame-fidelity] ${fidelity.untranslatedMods}/${fidelity.totalMods} item/jewel mod line(s) remained untranslated (unresolvedRate=${(unresolvedRate * 100).toFixed(1)}%).`,
    );
  }
  if (level >= 40 && gear.equippedItemsCount === 0) {
    warnings.add(
      `[wegame-empty-equipment] Lv${level} character imported with 0 equipped items (WeGame GetEquipments API sporadically returns an empty array; retry import if character has gear).`,
    );
  }
  if (hasSquire) {
    warnings.add(
      "WeGame API 不导出骑士侍从 6 槽装备，仅还原「召唤侍从」技能组 (CN WeGame API does not export Knight Squire's 6-slot equipment; only the Summon Squire skill group was imported).",
    );
  }
  return unresolvedRate;
}

function buildWeGameImportStats(params: {
  readonly gear: CollectedWeGameGear;
  readonly skillGroupsCount: number;
  readonly totalGems: number;
  readonly tree: ReturnType<typeof parseWeGameTreeSection>;
  readonly fidelity: WeGameModFidelityCounter;
  readonly unresolvedRate: number;
  readonly fixedUniqueTagsRestored: number;
}): Readonly<Record<string, number>> {
  const { gear, tree, fidelity } = params;
  return {
    equipments: gear.slotBindings.length,
    equippedItemsCount: gear.equippedItemsCount,
    jewels: gear.jewelSockets.length,
    skillGroups: params.skillGroupsCount,
    gems: params.totalGems,
    passiveNodes: tree.nodes.length,
    weaponSet1Nodes: tree.ws1.length,
    weaponSet2Nodes: tree.ws2.length,
    weaponSet3Nodes: tree.ws3.length,
    attributeOverrides:
      tree.attrNodes.str.length + tree.attrNodes.dex.length + tree.attrNodes.int.length,
    variantOverrides: tree.variantOverrides.length,
    questStats: tree.questMods.length,
    questPassives: tree.questPassiveCount,
    totalMods: fidelity.totalMods,
    untranslatedMods: fidelity.untranslatedMods,
    unresolvedRate: params.unresolvedRate,
    fixedUniqueTagsRestored: params.fixedUniqueTagsRestored,
  };
}

interface ParsedWeGameBundleHeader {
  readonly bundle: Readonly<Record<string, unknown>>;
  readonly level: number;
  readonly treeObj: Readonly<Record<string, unknown>>;
  readonly classSpec: ClassSpec;
  readonly explicitTreeVersion: string;
  readonly isPatch10Class: boolean;
  readonly effTreeVersion: string;
}

function parseWeGameBundleHeader(
  rawBundle: unknown,
  options: WeGameConvertOptions,
): ParsedWeGameBundleHeader {
  if (
    !isRecord(rawBundle) ||
    readOptionalString(rawBundle, "format") !== "wegame" ||
    readOptionalNumber(rawBundle, "version") !== 1
  ) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Unsupported WeGame bundle: expected format='wegame', version=1.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const role = rawBundle.role;
  if (!isRecord(role)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "WeGame bundle is missing role metadata.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const level = readOptionalNumber(role, "level");
  if (level === undefined || !Number.isInteger(level) || level < 1 || level > MAX_CHARACTER_LEVEL) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Unsupported WeGame character level: ${String(level)}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const treeObj = isRecord(rawBundle.talent_tree) ? rawBundle.talent_tree : {};
  const classSpec = resolveClassSpecPure(
    readOptionalString(role, "class_name") ?? "",
    options.extraClassSpecs,
  );
  if (classSpec === null) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Unknown PoE2 class/ascendancy in WeGame bundle: '${readOptionalString(role, "class_name") ?? ""}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const explicitTreeVersion = options.treeVersion?.trim() ?? "";
  const isPatch10Class = classSpec.classId === 3 || classSpec.classId === 4;
  const effTreeVersion =
    explicitTreeVersion ||
    readOptionalString(treeObj, "tree_version")?.trim() ||
    readOptionalString(rawBundle, "tree_version")?.trim() ||
    (isPatch10Class ? "1_0" : "0_5");
  return {
    bundle: rawBundle,
    level,
    treeObj,
    classSpec,
    explicitTreeVersion,
    isPatch10Class,
    effTreeVersion,
  };
}

/**
 * Pure converter transforming a sanitized v1 WeGame bundle into validated `<PathOfBuilding2>` XML,
 * mapping `quest_stats` onto `QuestRewards.lua` config keys when metadata is provided and binding
 * item/tree-granted skills with PoB2 `source`/`slot` semantics.
 */
export function convertWeGameBundleToPob2Xml(
  rawBundle: unknown,
  options: WeGameConvertOptions = {},
): WeGameImportResult {
  const { bundle, level, treeObj, classSpec, explicitTreeVersion, isPatch10Class, effTreeVersion } =
    parseWeGameBundleHeader(rawBundle, options);

  const translator = options.translator ?? new WeGameTranslator();
  const isShaman = classSpec.ascendancyName === "Shaman";
  const warnings = new Set<string>();
  if (explicitTreeVersion === "0_5" && isPatch10Class) {
    warnings.add(
      `Explicit treeVersion '0_5' conflicts with PoE2 1.0 class '${classSpec.className}' (classId=${classSpec.classId}); use treeVersion '1_0' or enable the 1.0 tree overlay for full ascendancy/tree support.`,
    );
  }
  const effQuestAbi: WeGameQuestAbi =
    options.questAbi ??
    (options.treeQuestNodes !== undefined && options.treeQuestNodes.length > 0
      ? "tree_nodes"
      : "quest_rewards_lua");
  const tree = parseWeGameTreeSection(treeObj, translator, warnings, {
    questAbi: effQuestAbi,
    treeQuestNodes: options.treeQuestNodes,
    treeVariantNodes: options.treeVariantNodes,
  });
  const jewelSlots =
    options.jewelSlots ??
    (effTreeVersion === "1_0" ? PASSIVE_JEWEL_SLOTS_1_0 : PASSIVE_JEWEL_SLOTS);
  const fidelity: WeGameModFidelityCounter = { totalMods: 0, untranslatedMods: 0 };
  const tagRestoreCounter: WeGameTagRestoreCounter = { restored: 0 };
  const gear = collectWeGameGear(
    bundle,
    treeObj,
    jewelSlots,
    translator,
    warnings,
    isShaman,
    effTreeVersion,
    fidelity,
    options.fixedUniqueTags,
    tagRestoreCounter,
    options.baseProfiles,
  );

  const allocatedNodeSet = new Set(tree.nodes);
  const treeGrantedSkillsMatchVersion =
    options.treeGrantedSkillsVersion === undefined ||
    options.treeGrantedSkillsVersion.trim().length === 0 ||
    options.treeGrantedSkillsVersion.trim() === effTreeVersion;
  const allocatedTreeGrantedSkills = treeGrantedSkillsMatchVersion
    ? (options.treeGrantedSkills ?? []).filter((entry) => allocatedNodeSet.has(entry.nodeId))
    : [];
  const effectiveTreeGrantedSkills: readonly TreeGrantedSkillRef[] =
    allocatedNodeSet.has(SQUIRE_ASCENDANCY_NODE_ID) &&
    !allocatedTreeGrantedSkills.some((entry) => entry.nodeId === SQUIRE_ASCENDANCY_NODE_ID)
      ? [
          ...allocatedTreeGrantedSkills,
          { nodeId: SQUIRE_ASCENDANCY_NODE_ID, skillName: SQUIRE_SKILL_NAME, level: 1 },
        ]
      : allocatedTreeGrantedSkills;
  const rawSkills = Array.isArray(bundle.skills)
    ? bundle.skills.filter((s): s is Record<string, unknown> => isRecord(s))
    : [];
  const preservedSkillNotes: string[] = [];
  const skillGroups = buildBoundWeGameSkillGroups(
    rawSkills,
    translator,
    warnings,
    gear.equippedGrantedSkills,
    effectiveTreeGrantedSkills,
    preservedSkillNotes,
  );

  const questCfg = resolveWeGameQuestConfig(tree.questMods, {
    questAbi: effQuestAbi,
    allocatedTreeQuestSpecs: tree.allocatedTreeQuestSpecs,
    questRewards: options.questRewards,
    fallbackBoolKeys: options.questBooleanKeys ?? DEFAULT_QUEST_BOOLEAN_KEYS,
    fallbackOptKeys: options.questOptionKeys ?? DEFAULT_QUEST_OPTION_KEYS,
    confirmedBooleanKeys: tree.confirmedQuestBooleanKeys,
  });

  const hasSquire =
    allocatedNodeSet.has(SQUIRE_ASCENDANCY_NODE_ID) ||
    skillGroups.some((g) => g.gems.some((gem) => isSquireSkillGemIdentity(gem.cand)));
  const unresolvedRate = appendWeGameConversionWarnings({
    warnings,
    level,
    treeWs2Len: tree.ws2.length,
    treeWs3Len: tree.ws3.length,
    gear,
    fidelity,
    hasSquire,
  });

  const hasPaleSovereign = gear.items.some(([, body]) => isPaleSovereignItem(body));
  const checklist = buildWeGameCompletionChecklist({
    level,
    questModLines: [...tree.questMods, ...questCfg.customMods],
    hasSwapWeaponOrTreeWs: gear.hasSwapWeapon || tree.ws2.length > 0 || tree.ws3.length > 0,
    skillGroupsCount: skillGroups.length,
    hasPaleSovereign,
    fixedUniqueTagsRestored: tagRestoreCounter.restored,
    ambiguousCnBases: gear.ambiguousBases,
  });

  const sortedWarnings = [...warnings].sort();
  const existingNotes = options.existingNotes ?? readOptionalString(bundle, "notes");
  const xml = formatWeGamePob2Xml({
    spec: classSpec,
    level,
    treeVersion: effTreeVersion,
    tree,
    jewelSockets: gear.jewelSockets,
    items: gear.items,
    slotBindings: gear.slotBindings,
    runeSlots: gear.runeSlots,
    skillGroups,
    questBoolEntries: questCfg.questBoolEntries,
    questOptEntries: questCfg.questOptEntries,
    customMods: questCfg.customMods,
    warnings: sortedWarnings,
    checklist,
    existingNotes,
    preservedSkillNotes,
    resolvedRawRunes: gear.resolvedRawRunes,
    translator,
  });
  validateBuildXml(xml, { expectedGame: "poe2" });

  return {
    xml,
    className: classSpec.className,
    ascendancyName: classSpec.ascendancyName,
    level,
    warnings: sortedWarnings,
    checklist,
    stats: buildWeGameImportStats({
      gear,
      skillGroupsCount: skillGroups.length,
      totalGems: skillGroups.reduce((acc, g) => acc + g.gems.length, 0),
      tree,
      fidelity,
      unresolvedRate,
      fixedUniqueTagsRestored: tagRestoreCounter.restored,
    }),
  };
}
