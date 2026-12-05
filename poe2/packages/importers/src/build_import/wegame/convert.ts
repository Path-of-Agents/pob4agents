// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  ownValue,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  validateBuildXml,
} from "@pob4agents/core";
import { isRecord } from "../../shared/guards.js";
import {
  extractWeGameItemGrantedSkills,
  renderWeGameItemText,
  resolveWeGameItemDisplayName,
} from "./item_render.js";
import { type QuestRewardSpecInput, resolveWeGameQuestConfig } from "./quest_config.js";
import {
  buildBoundWeGameSkillGroups,
  type EquippedGrantedSkillRef,
  type RenderedSkillGroup,
  type TreeGrantedSkillRef,
} from "./skill_binding.js";
import {
  type ClassSpec,
  DEFAULT_QUEST_BOOLEAN_KEYS,
  DEFAULT_QUEST_OPTION_KEYS,
  EQUIPMENT_SLOT_MAP,
  PASSIVE_JEWEL_SLOTS,
  resolveClassSpecPure,
  resolveJewelBaseFromMetadataId,
} from "./tables.js";
import { isProgressCounterStat, WeGameTranslator } from "./translate.js";

const PASSIVE_JEWEL_RE = /^PassiveJewel_(\d+)$/;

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
  readonly questBooleanKeys?: readonly string[] | undefined;
  readonly questOptionKeys?: readonly string[] | undefined;
  readonly questRewards?: readonly QuestRewardSpecInput[] | undefined;
  readonly treeGrantedSkills?: readonly TreeGrantedSkillRef[] | undefined;
  readonly treeGrantedSkillsVersion?: string | undefined;
}

function escapeXmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function pob2XmlAttr(value: string): string {
  const escaped = value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
  return `"${escaped}"`;
}

function mapEquipmentSlot(item: Readonly<Record<string, unknown>>): string | null {
  const inv = readOptionalString(item, "inventoryId") ?? "";
  if (inv === "Flask") {
    const x = readOptionalNumber(item, "x");
    if (x !== undefined && Number.isInteger(x) && x >= 0 && x <= 4) {
      return x < 2 ? `Flask ${x + 1}` : `Charm ${x - 1}`;
    }
    return null;
  }
  return ownValue(EQUIPMENT_SLOT_MAP, inv) ?? null;
}

function parseJewelDataString(raw: string): Record<string, unknown>[] {
  const text = raw.trim();
  if (text.length === 0) {
    return [];
  }
  let parsed: unknown = null;
  for (const cand of [text, text.replaceAll('\\"', '"')]) {
    try {
      parsed = JSON.parse(cand);
      break;
    } catch {
      // Try unescaped fallback.
    }
  }
  if (!Array.isArray(parsed)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Invalid WeGame GetJewels.jewel_data JSON payload.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return parsed.filter((e): e is Record<string, unknown> => isRecord(e));
}

const JEWEL_RADIUS_BY_OUTER: ReadonlyMap<number, string> = new Map([
  [1000, "Small"],
  [1150, "Medium"],
  [1300, "Large"],
  [1500, "Very Large"],
]);

const VALID_JEWEL_RADIUS_LABELS: ReadonlyMap<string, string> = new Map([
  ["small", "Small"],
  ["medium", "Medium"],
  ["large", "Large"],
  ["very large", "Very Large"],
  ["variable", "Variable"],
]);

function resolveJewelRadiusLabel(meta: Readonly<Record<string, unknown>> | null): string | null {
  if (meta === null) {
    return null;
  }
  const radiusMin = readOptionalNumber(meta, "radiusMin");
  if (radiusMin !== undefined && radiusMin > 0) {
    return "Variable";
  }
  const radiusNum = readOptionalNumber(meta, "radius");
  if (radiusNum !== undefined) {
    return JEWEL_RADIUS_BY_OUTER.get(radiusNum) ?? null;
  }
  const radiusStr = (readOptionalString(meta, "radius") ?? "").trim().toLowerCase();
  return radiusStr.length > 0 ? (VALID_JEWEL_RADIUS_LABELS.get(radiusStr) ?? null) : null;
}

function resolveJewelSlotMeta(
  socketId: string,
  radiusMetaMap: Readonly<Record<string, unknown>> | null,
): Readonly<Record<string, unknown>> | null {
  if (radiusMetaMap === null) {
    return null;
  }
  const s = socketId.trim();
  const m = PASSIVE_JEWEL_RE.exec(s);
  const slotKey = m?.[1] ?? s;
  const raw = ownValue(radiusMetaMap, slotKey);
  return isRecord(raw) ? raw : null;
}

function resolveJewelNodeId(
  socketId: string,
  jewelSlots: Readonly<Record<number, number>>,
): number | null {
  const s = socketId.trim();
  const m = PASSIVE_JEWEL_RE.exec(s);
  if (m?.[1] !== undefined) {
    return jewelSlots[Number.parseInt(m[1], 10)] ?? null;
  }
  return /^\d+$/.test(s) ? Number.parseInt(s, 10) : null;
}

interface ParsedTree {
  readonly nodes: number[];
  readonly ws1: number[];
  readonly ws2: number[];
  readonly attrNodes: { readonly str: number[]; readonly dex: number[]; readonly int: number[] };
  readonly questMods: string[];
}

function parseTreeSection(
  tree: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
): ParsedTree {
  const baseNodes = new Set<number>();
  if (Array.isArray(tree.hashes)) {
    for (const n of tree.hashes) {
      if (typeof n === "number" && Number.isInteger(n)) {
        baseNodes.add(n);
      }
    }
  }
  let ws1: number[] = [];
  let ws2: number[] = [];
  if (isRecord(tree.specialisations)) {
    for (const [setName, ids] of Object.entries(tree.specialisations)) {
      const nums = Array.isArray(ids)
        ? ids.filter((n): n is number => typeof n === "number" && Number.isInteger(n))
        : [];
      if (setName === "set1") {
        ws1 = [...new Set(nums)].sort((a, b) => a - b);
        for (const n of ws1) {
          baseNodes.add(n);
        }
      } else if (setName === "set2") {
        ws2 = [...new Set(nums)].sort((a, b) => a - b);
        for (const n of ws2) {
          baseNodes.add(n);
        }
      } else if (nums.length > 0) {
        warnings.add(`Inactive passive specialisation omitted: ${setName}`);
      }
    }
  }

  const strSet = new Set<number>();
  const dexSet = new Set<number>();
  const intSet = new Set<number>();
  if (isRecord(tree.skill_overrides)) {
    for (const [k, v] of Object.entries(tree.skill_overrides)) {
      if (!isRecord(v) || !/^\d+$/.test(k)) {
        continue;
      }
      const nid = Number.parseInt(k, 10);
      if ((readOptionalNumber(v, "grantedStrength") ?? 0) > 0) {
        strSet.add(nid);
      } else if ((readOptionalNumber(v, "grantedDexterity") ?? 0) > 0) {
        dexSet.add(nid);
      } else if ((readOptionalNumber(v, "grantedIntelligence") ?? 0) > 0) {
        intSet.add(nid);
      }
    }
  }

  const questMods: string[] = [];
  if (Array.isArray(tree.quest_stats)) {
    for (const rawQ of tree.quest_stats) {
      if (typeof rawQ !== "string") {
        continue;
      }
      for (const part of rawQ.split(/\r?\n/)) {
        const trimmed = part.trim();
        if (trimmed.length === 0 || isProgressCounterStat(trimmed)) {
          continue;
        }
        const res = translator.translateStatLine(trimmed);
        if (!res.matched) {
          warnings.add(`Untranslated quest_stat preserved: ${res.translated}`);
        }
        if (res.translated.length > 0) {
          questMods.push(res.translated);
        }
      }
    }
  }

  return {
    nodes: [...baseNodes].sort((a, b) => a - b),
    ws1,
    ws2,
    attrNodes: {
      str: [...strSet].sort((a, b) => a - b),
      dex: [...dexSet].sort((a, b) => a - b),
      int: [...intSet].sort((a, b) => a - b),
    },
    questMods,
  };
}

function formatPob2Xml(params: {
  readonly spec: ClassSpec;
  readonly level: number;
  readonly treeVersion: string;
  readonly tree: ParsedTree;
  readonly jewelSockets: ReadonlyArray<readonly [number, number]>;
  readonly items: ReadonlyArray<readonly [number, string]>;
  readonly slotBindings: ReadonlyArray<readonly [string, number]>;
  readonly skillGroups: readonly RenderedSkillGroup[];
  readonly questBoolEntries: ReadonlyArray<readonly [string, boolean]>;
  readonly questOptEntries: ReadonlyArray<readonly [string, string]>;
  readonly customMods: readonly string[];
  readonly warnings: readonly string[];
}): string {
  const csv = (nums: readonly number[]): string => nums.join(",");
  const ascInternal = params.spec.ascendancyInternalId || "nil";
  const firstActiveIdx = params.skillGroups.findIndex(
    (g) => g.enabled !== false && g.gems.some((gem) => !gem.cand.isSupport),
  );
  const firstEnabledIdx =
    firstActiveIdx >= 0 ? firstActiveIdx : params.skillGroups.findIndex((g) => g.enabled !== false);
  const mainGroupNum = firstEnabledIdx >= 0 ? firstEnabledIdx + 1 : 1;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    `\t<Build level="${params.level}" targetVersion="0_1" mainSocketGroup="${mainGroupNum}" className=${pob2XmlAttr(params.spec.className)} ascendClassName=${pob2XmlAttr(params.spec.ascendancyName)} characterLevelAutoMode="false"/>`,
    '\t<Tree activeSpec="1">',
    `\t\t<Spec treeVersion=${pob2XmlAttr(params.treeVersion)} classId="${params.spec.classId}" classInternalId="${params.spec.classId}" ascendClassId="${params.spec.ascendId}" secondaryAscendClassId="nil" ascendancyInternalId=${pob2XmlAttr(ascInternal)} nodes="${csv(params.tree.nodes)}" masteryEffects="">`,
    `\t\t\t<WeaponSet1 nodes="${csv(params.tree.ws1)}"/>`,
    `\t\t\t<WeaponSet2 nodes="${csv(params.tree.ws2)}"/>`,
    "\t\t\t<Sockets>",
    ...params.jewelSockets.map(([nid, iid]) => `\t\t\t\t<Socket nodeId="${nid}" itemId="${iid}"/>`),
    "\t\t\t</Sockets>",
    "\t\t\t<Overrides>",
    `\t\t\t\t<AttributeOverride strNodes="${csv(params.tree.attrNodes.str)}" dexNodes="${csv(params.tree.attrNodes.dex)}" intNodes="${csv(params.tree.attrNodes.int)}"/>`,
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
      lines.push(
        `\t\t\t\t<Gem count="1" skillId=${pob2XmlAttr(g.cand.skillId)} gemId=${pob2XmlAttr(xmlGemId)} variantId=${pob2XmlAttr(g.cand.variantId)} nameSpec=${pob2XmlAttr(g.cand.name)} level="${g.level}" quality="${g.quality}" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="${corr}"/>`,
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
    '\t<Items activeItemSet="1" useSecondWeaponSet="false" showStatDifferences="true">',
  );
  for (const [iid, body] of params.items) {
    lines.push(`\t\t<Item id="${iid}">`, escapeXmlText(body), "\t\t</Item>");
  }
  lines.push('\t\t<ItemSet id="1" useSecondWeaponSet="false" title="Default">');
  for (const [sname, iid] of params.slotBindings) {
    lines.push(`\t\t\t<Slot name=${pob2XmlAttr(sname)} itemId="${iid}"/>`);
  }
  for (const [nid] of params.jewelSockets) {
    lines.push(`\t\t\t<SocketIdURL nodeId="${nid}" name="Jewel ${nid}" itemPbURL=""/>`);
  }
  lines.push(
    "\t\t</ItemSet>",
    "\t</Items>",
    `\t<Notes>${escapeXmlText(["WeGame PoE2 CN Import", ...params.warnings.map((w) => `[import] ${w}`)].join("\n"))}</Notes>`,
    "</PathOfBuilding2>",
  );
  return `${lines.join("\n")}\n`;
}

interface CollectedWeGameGear {
  readonly items: ReadonlyArray<readonly [number, string]>;
  readonly slotBindings: ReadonlyArray<readonly [string, number]>;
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
): CollectedWeGameGear {
  const items: Array<readonly [number, string]> = [];
  const slotBindings: Array<readonly [string, number]> = [];
  const equippedGrantedSkills: EquippedGrantedSkillRef[] = [];
  let nextItemId = 1;
  let hasSwapWeapon = false;

  for (const rawItem of Array.isArray(rawBundle.equipments) ? rawBundle.equipments : []) {
    if (!isRecord(rawItem)) {
      continue;
    }
    const slotName = mapEquipmentSlot(rawItem);
    if (slotName === null) {
      warnings.add(`Equipment slot omitted: '${readOptionalString(rawItem, "inventoryId") ?? ""}'`);
      continue;
    }
    if (slotName === "Weapon 1 Swap" || slotName === "Weapon 2 Swap") {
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
      });
    }
    nextItemId += 1;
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
    const modLines: unknown[] = [];
    if (Array.isArray(entry.jewel.mod_descriptions)) {
      for (const grp of entry.jewel.mod_descriptions) {
        if (isRecord(grp) && Array.isArray(grp.values)) {
          modLines.push(...grp.values);
        }
      }
    }
    const metaTypeRaw = slotMeta !== null ? (readOptionalString(slotMeta, "type") ?? "") : "";
    const metaTypeBase =
      metaTypeRaw.length > 0
        ? resolveJewelBaseFromMetadataId(`metadata/items/jewels/${metaTypeRaw}`)
        : null;
    const rawJewelId = (readOptionalString(entry.jewel, "id") ?? "").trim();
    const rawJewelName = (readOptionalString(entry.jewel, "name") ?? "").trim();
    // Never fall back to opaque hex `entry.jewel.id` hashes as an item base type.
    const jewelBase =
      resolveJewelBaseFromMetadataId(rawJewelId) ??
      (rawJewelName.length > 0 ? rawJewelName : null) ??
      metaTypeBase ??
      "Ruby";
    const jewelLevel = readOptionalNumber(entry.jewel, "level");
    const jewelRadiusLabel = resolveJewelRadiusLabel(slotMeta);
    const jewelCorrupted = readOptionalBoolean(entry.jewel, "corrupted") === true;
    const synthItem: Record<string, unknown> = {
      baseType: jewelBase,
      name: readOptionalString(entry.jewel, "display_name") ?? "",
      frameType: readOptionalNumber(entry.jewel, "rarity") ?? 2,
      ...(jewelLevel !== undefined && Number.isInteger(jewelLevel) && jewelLevel > 0
        ? { ilvl: jewelLevel }
        : {}),
      ...(jewelRadiusLabel !== null ? { jewelRadiusLabel } : {}),
      ...(jewelCorrupted ? { corrupted: true } : {}),
      explicitMods: modLines,
    };
    items.push([nextItemId, renderWeGameItemText(synthItem, translator, warnings, isShaman)]);
    jewelSockets.push([nodeId, nextItemId]);
    nextItemId += 1;
  }

  return { items, slotBindings, jewelSockets, equippedGrantedSkills, hasSwapWeapon };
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
  if (level === undefined || !Number.isInteger(level) || level < 1 || level > 100) {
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
  const effTreeVersion =
    options.treeVersion?.trim() ||
    readOptionalString(treeObj, "tree_version")?.trim() ||
    readOptionalString(rawBundle, "tree_version")?.trim() ||
    "0_5";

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

  const translator = options.translator ?? new WeGameTranslator();
  const isShaman = classSpec.ascendancyName === "Shaman";
  const warnings = new Set<string>();
  const tree = parseTreeSection(treeObj, translator, warnings);
  const jewelSlots = options.jewelSlots ?? PASSIVE_JEWEL_SLOTS;
  const gear = collectWeGameGear(rawBundle, treeObj, jewelSlots, translator, warnings, isShaman);

  const allocatedNodeSet = new Set(tree.nodes);
  const treeGrantedSkillsMatchVersion =
    options.treeGrantedSkillsVersion === undefined ||
    options.treeGrantedSkillsVersion.trim().length === 0 ||
    options.treeGrantedSkillsVersion.trim() === effTreeVersion;
  const allocatedTreeGrantedSkills = treeGrantedSkillsMatchVersion
    ? (options.treeGrantedSkills ?? []).filter((entry) => allocatedNodeSet.has(entry.nodeId))
    : [];
  const rawSkills = Array.isArray(rawBundle.skills)
    ? rawBundle.skills.filter((s): s is Record<string, unknown> => isRecord(s))
    : [];
  const skillGroups = buildBoundWeGameSkillGroups(
    rawSkills,
    translator,
    warnings,
    gear.equippedGrantedSkills,
    allocatedTreeGrantedSkills,
  );

  const questCfg = resolveWeGameQuestConfig(tree.questMods, {
    questRewards: options.questRewards,
    fallbackBoolKeys: options.questBooleanKeys ?? DEFAULT_QUEST_BOOLEAN_KEYS,
    fallbackOptKeys: options.questOptionKeys ?? DEFAULT_QUEST_OPTION_KEYS,
  });

  warnings.add(
    "Check main skill, combat configuration, and resistance cap/overcap buffer penalty before comparing upgrades.",
  );
  warnings.add(
    "WeGame API 不导出常驻精魂开关态，请核对已启用光环 (WeGame API does not export persistent Spirit aura toggle states; verify enabled auras).",
  );
  if (gear.hasSwapWeapon || tree.ws2.length > 0) {
    warnings.add(
      "WeGame does not export skill weapon-set bindings; assign WS1/WS2 bindings on the Skills tab.",
    );
  }

  const sortedWarnings = [...warnings].sort();
  const xml = formatPob2Xml({
    spec: classSpec,
    level,
    treeVersion: effTreeVersion,
    tree,
    jewelSockets: gear.jewelSockets,
    items: gear.items,
    slotBindings: gear.slotBindings,
    skillGroups,
    questBoolEntries: questCfg.questBoolEntries,
    questOptEntries: questCfg.questOptEntries,
    customMods: questCfg.customMods,
    warnings: sortedWarnings,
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
      attributeOverrides:
        tree.attrNodes.str.length + tree.attrNodes.dex.length + tree.attrNodes.int.length,
      questStats: tree.questMods.length,
    },
  };
}
