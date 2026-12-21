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
  isSquireSkillGemIdentity,
  SQUIRE_ASCENDANCY_NODE_ID,
  SQUIRE_SKILL_NAME,
  validateBuildXml,
} from "@pob4agents/game-data";
import { MAX_CHARACTER_LEVEL } from "@pob4agents/schema";
import { escapeXmlText, pob2XmlAttr } from "../xml_text.js";
import { extractEquipmentJewelBindings } from "./equipment_jewels.js";
import {
  extractWeGameItemGrantedSkills,
  renderWeGameItemText,
  resolveWeGameItemDisplayName,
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
  type ParsedWeGameTree,
  parseWeGameTreeSection,
  resolveWeGameQuestConfig,
  type WeGameQuestAbi,
  type WeGameTreeQuestNodeInput,
} from "./quest_passives.js";
import {
  buildBoundWeGameSkillGroups,
  type EquippedGrantedSkillRef,
  type RenderedSkillGroup,
  type TreeGrantedSkillRef,
} from "./skill_binding.js";
import { buildWeGameNotesText } from "./skill_notes.js";
import { selectDefaultMainSocketGroup } from "./skill_selection.js";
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

export interface WeGameImportResult {
  readonly xml: string;
  readonly className: string;
  readonly ascendancyName: string;
  readonly level: number;
  readonly warnings: readonly string[];
  readonly stats: Readonly<Record<string, number>>;
}

export interface WeGameConvertOptions {
  readonly translator?: WeGameTranslator | undefined;
  readonly treeVersion?: string | undefined;
  readonly extraClassSpecs?: readonly ClassSpec[] | undefined;
  readonly jewelSlots?: Readonly<Record<number, number>> | undefined;
  readonly questAbi?: WeGameQuestAbi | undefined;
  readonly treeQuestNodes?: readonly WeGameTreeQuestNodeInput[] | undefined;
  readonly questBooleanKeys?: readonly string[] | undefined;
  readonly questOptionKeys?: readonly string[] | undefined;
  readonly questRewards?: readonly QuestRewardSpecInput[] | undefined;
  readonly treeGrantedSkills?: readonly TreeGrantedSkillRef[] | undefined;
  readonly treeGrantedSkillsVersion?: string | undefined;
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

function formatPob2Xml(params: {
  readonly spec: ClassSpec;
  readonly level: number;
  readonly treeVersion: string;
  readonly tree: ParsedWeGameTree;
  readonly jewelSockets: ReadonlyArray<readonly [number, number]>;
  readonly items: ReadonlyArray<readonly [number, string]>;
  readonly slotBindings: ReadonlyArray<readonly [string, number]>;
  readonly runeSlots: ReadonlyArray<readonly [string, string]>;
  readonly skillGroups: readonly RenderedSkillGroup[];
  readonly questBoolEntries: ReadonlyArray<readonly [string, boolean]>;
  readonly questOptEntries: ReadonlyArray<readonly [string, string]>;
  readonly customMods: readonly string[];
  readonly warnings: readonly string[];
  readonly existingNotes?: string | undefined;
  readonly preservedSkillNotes: readonly string[];
}): string {
  const csv = (nums: readonly number[]): string => nums.join(",");
  const ascInternal = params.spec.ascendancyInternalId || "nil";
  const mainGroupNum = selectDefaultMainSocketGroup(params.skillGroups);
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    `\t<Build level="${params.level}" targetVersion="0_1" mainSocketGroup="${mainGroupNum}" className=${pob2XmlAttr(params.spec.className)} ascendClassName=${pob2XmlAttr(params.spec.ascendancyName)} characterLevelAutoMode="false"/>`,
    '\t<Tree activeSpec="1">',
    `\t\t<Spec treeVersion=${pob2XmlAttr(params.treeVersion)} classId="${params.spec.classId}" classInternalId="${params.spec.classId}" ascendClassId="${params.spec.ascendId}" secondaryAscendClassId="nil" ascendancyInternalId=${pob2XmlAttr(ascInternal)} nodes="${csv(params.tree.nodes)}" masteryEffects="">`,
    `\t\t\t<WeaponSet1 nodes="${csv(params.tree.ws1)}"/>`,
    `\t\t\t<WeaponSet2 nodes="${csv(params.tree.ws2)}"/>`,
    ...(params.tree.ws3.length > 0 ? [`\t\t\t<WeaponSet3 nodes="${csv(params.tree.ws3)}"/>`] : []),
    "\t\t\t<Sockets>",
    ...params.jewelSockets.map(([nid, iid]) => `\t\t\t\t<Socket nodeId="${nid}" itemId="${iid}"/>`),
    "\t\t\t</Sockets>",
    "\t\t\t<Overrides>",
    `\t\t\t\t<AttributeOverride strNodes="${csv(params.tree.attrNodes.str)}" dexNodes="${csv(params.tree.attrNodes.dex)}" intNodes="${csv(params.tree.attrNodes.int)}"/>`,
    ...params.tree.variantOverrides.map(
      (ov) => `\t\t\t\t<VariantOverride nodeId="${ov.nodeId}" effectId="${ov.effectId}"/>`,
    ),
    "\t\t\t</Overrides>",
    "\t\t</Spec>",
    "\t</Tree>",
    '\t<Skills activeSkillSet="1" defaultGemLevel="normalMaximum" defaultGemQuality="0">',
    '\t\t<SkillSet id="1">',
  ];

  for (let idx = 0; idx < params.skillGroups.length; idx += 1) {
    const grp = params.skillGroups[idx];
    if (grp === undefined) {
      continue;
    }
    const isEnabled = grp.enabled !== false;
    const mainAttr =
      idx === mainGroupNum - 1
        ? ' mainActiveSkill="1" mainActiveSkillCalcs="1"'
        : ' mainActiveSkill="nil"';
    const slotAttr = grp.slot !== undefined ? ` slot=${pob2XmlAttr(grp.slot)}` : "";
    const sourceAttr = grp.source !== undefined ? ` source=${pob2XmlAttr(grp.source)}` : "";
    const labelAttr = ` label=${pob2XmlAttr(grp.label ?? "")}`;
    lines.push(
      `\t\t\t<Skill enabled="${isEnabled ? "true" : "false"}"${mainAttr} includeInFullDPS="nil"${labelAttr}${slotAttr}${sourceAttr}>`,
    );
    for (const g of grp.gems) {
      const corr = g.corrupted ? "true" : "nil";
      const xmlGemId = g.cand.gameId ?? g.cand.gemId;
      // PoB2 SkillsTab.lua checks `if child.attrib.gemId` (empty string is truthy in Lua!) before
      // falling back to `elseif child.attrib.skillId`; omit empty gemId/variantId so engine-only
      // `Data/Skills/other.lua` skills resolve directly via `data.skills[skillId]`.
      const gemIdAttr = xmlGemId.length > 0 ? ` gemId=${pob2XmlAttr(xmlGemId)}` : "";
      const variantIdAttr =
        g.cand.variantId.length > 0 ? ` variantId=${pob2XmlAttr(g.cand.variantId)}` : "";
      lines.push(
        `\t\t\t\t<Gem count="1" skillId=${pob2XmlAttr(g.cand.skillId)}${gemIdAttr}${variantIdAttr} nameSpec=${pob2XmlAttr(g.cand.name)} level="${g.level}" quality="${g.quality}" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="${corr}"/>`,
      );
    }
    lines.push("\t\t\t</Skill>");
  }
  lines.push(
    "\t\t</SkillSet>",
    "\t</Skills>",
    '\t<Config activeConfigSet="1">',
    '\t\t<ConfigSet id="1" title="Default">',
  );
  for (const [qKey, qVal] of params.questBoolEntries) {
    lines.push(`\t\t\t<Input name=${pob2XmlAttr(qKey)} boolean="${qVal ? "true" : "false"}"/>`);
  }
  for (const [qKey, qVal] of params.questOptEntries) {
    lines.push(`\t\t\t<Input name=${pob2XmlAttr(qKey)} string=${pob2XmlAttr(qVal)}/>`);
  }
  if (params.customMods.length > 0) {
    lines.push(
      `\t\t\t<Input name="customMods" string=${pob2XmlAttr(params.customMods.join("\n"))}/>`,
    );
  }
  lines.push(
    "\t\t</ConfigSet>",
    "\t</Config>",
    '\t<Items activeItemSet="1" useSecondWeaponSet="false" weaponSet="1" showStatDifferences="true">',
  );
  for (const [iid, body] of params.items) {
    lines.push(`\t\t<Item id="${iid}">`, escapeXmlText(body), "\t\t</Item>");
  }
  lines.push('\t\t<ItemSet id="1" useSecondWeaponSet="false" weaponSet="1" title="Default">');
  for (const [sname, iid] of params.slotBindings) {
    lines.push(`\t\t\t<Slot name=${pob2XmlAttr(sname)} itemId="${iid}"/>`);
  }
  for (const [sname, rname] of params.runeSlots) {
    lines.push(`\t\t\t<RuneSlot slotName=${pob2XmlAttr(sname)} runeName=${pob2XmlAttr(rname)}/>`);
  }
  for (const [nid] of params.jewelSockets) {
    lines.push(`\t\t\t<SocketIdURL nodeId="${nid}" name="Jewel ${nid}" itemPbURL=""/>`);
  }
  const notesText = buildWeGameNotesText({
    existingNotes: params.existingNotes,
    warnings: params.warnings,
    preservedSkillNotes: params.preservedSkillNotes,
  });
  lines.push(
    "\t\t</ItemSet>",
    "\t</Items>",
    `\t<Notes>${escapeXmlText(notesText)}</Notes>`,
    "</PathOfBuilding2>",
  );
  return `${lines.join("\n")}\n`;
}

interface CollectedWeGameGear {
  readonly items: ReadonlyArray<readonly [number, string]>;
  readonly slotBindings: ReadonlyArray<readonly [string, number]>;
  readonly runeSlots: ReadonlyArray<readonly [string, string]>;
  readonly jewelSockets: ReadonlyArray<readonly [number, number]>;
  readonly equippedGrantedSkills: readonly EquippedGrantedSkillRef[];
  readonly hasSwapWeapon: boolean;
}

function collectWeGameGear(
  rawBundle: Readonly<Record<string, unknown>>,
  treeObj: Readonly<Record<string, unknown>>,
  jewelSlots: Readonly<Record<number, number>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
  isShaman: boolean,
  treeVersion: string,
): CollectedWeGameGear {
  const items: Array<readonly [number, string]> = [];
  const slotBindings: Array<readonly [string, number]> = [];
  const rawRuneSlots: Array<{
    readonly x: number;
    readonly slotName: string;
    readonly runeName: string;
  }> = [];
  const equippedGrantedSkills: EquippedGrantedSkillRef[] = [];
  let nextItemId = 1;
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
      if (!runeRes.matched) {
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
    if (
      slotName === "Weapon 1 Swap" ||
      slotName === "Weapon 2 Swap" ||
      slotName === "Weapon 1 Set 3" ||
      slotName === "Weapon 2 Set 3"
    ) {
      hasSwapWeapon = true;
    }
    const itemId = nextItemId;
    items.push([itemId, renderWeGameItemText(rawItem, translator, warnings, isShaman)]);
    slotBindings.push([slotName, itemId]);
    const itemDisplayName = resolveWeGameItemDisplayName(rawItem, translator);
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
      items.push([jewelId, renderWeGameItemText(eqJewel.item, translator, warnings, isShaman)]);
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
    const renderedJewel = renderWeGameItemText(synthItem, translator, warnings, isShaman);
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
  return { items, slotBindings, runeSlots, jewelSockets, equippedGrantedSkills, hasSwapWeapon };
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
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const level = readOptionalNumber(role, "level");
  if (level === undefined || !Number.isInteger(level) || level < 1 || level > MAX_CHARACTER_LEVEL) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Unsupported WeGame character level: ${String(level)}.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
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
  const defaultTreeVersion = isPatch10Class ? "1_0" : "0_5";
  const effTreeVersion =
    explicitTreeVersion ||
    readOptionalString(treeObj, "tree_version")?.trim() ||
    readOptionalString(rawBundle, "tree_version")?.trim() ||
    defaultTreeVersion;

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
  });
  const jewelSlots =
    options.jewelSlots ??
    (effTreeVersion === "1_0" ? PASSIVE_JEWEL_SLOTS_1_0 : PASSIVE_JEWEL_SLOTS);
  const gear = collectWeGameGear(
    rawBundle,
    treeObj,
    jewelSlots,
    translator,
    warnings,
    isShaman,
    effTreeVersion,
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
  const rawSkills = Array.isArray(rawBundle.skills)
    ? rawBundle.skills.filter((s): s is Record<string, unknown> => isRecord(s))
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

  warnings.add(
    "Check main skill, combat configuration, and resistance cap/overcap buffer penalty before comparing upgrades.",
  );
  warnings.add(
    "WeGame API 不导出常驻精魂开关态，请核对已启用光环 (WeGame API does not export persistent Spirit aura toggle states; verify enabled auras).",
  );
  if (gear.hasSwapWeapon || tree.ws2.length > 0 || tree.ws3.length > 0) {
    warnings.add(
      "WeGame does not export skill weapon-set bindings; assign WS1/WS2/WS3 bindings on the Skills tab.",
    );
  }
  const hasSquire =
    allocatedNodeSet.has(SQUIRE_ASCENDANCY_NODE_ID) ||
    skillGroups.some((g) => g.gems.some((gem) => isSquireSkillGemIdentity(gem.cand)));
  if (hasSquire) {
    warnings.add(
      "WeGame API 不导出骑士侍从 6 槽装备，仅还原「召唤侍从」技能组 (CN WeGame API does not export Knight Squire's 6-slot equipment; only the Summon Squire skill group was imported).",
    );
  }

  const sortedWarnings = [...warnings].sort();
  const existingNotes = options.existingNotes ?? readOptionalString(rawBundle, "notes");
  const xml = formatPob2Xml({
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
    existingNotes,
    preservedSkillNotes,
  });
  validateBuildXml(xml, { expectedGame: "poe2" });

  return {
    xml,
    className: classSpec.className,
    ascendancyName: classSpec.ascendancyName,
    level,
    warnings: sortedWarnings,
    stats: {
      equipments: gear.slotBindings.length,
      jewels: gear.jewelSockets.length,
      skillGroups: skillGroups.length,
      gems: skillGroups.reduce((acc, g) => acc + g.gems.length, 0),
      passiveNodes: tree.nodes.length,
      weaponSet1Nodes: tree.ws1.length,
      weaponSet2Nodes: tree.ws2.length,
      weaponSet3Nodes: tree.ws3.length,
      attributeOverrides:
        tree.attrNodes.str.length + tree.attrNodes.dex.length + tree.attrNodes.int.length,
      questStats: tree.questMods.length,
      questPassives: tree.questPassiveCount,
    },
  };
}
