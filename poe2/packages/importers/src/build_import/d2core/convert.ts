// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  isRecord,
  isUnknownArray,
  ownValue,
  readNumberOr,
  readOptionalString,
  validateBuildXml,
  xmlToShareCode,
} from "@pob4agents/core";
import type { SquireEquipmentSlotName } from "@pob4agents/schema";
import type { GameDataStore } from "../../game_data/store.js";
import { CLASS_SPECS, type ClassSpec } from "../wegame/tables.js";
import { escapeXmlText, pob2XmlAttr } from "../xml_text.js";
import {
  type D2CoreClientOptions,
  type D2CoreCommentsResult,
  type D2CorePlanDetail,
  fetchD2CoreComments,
  fetchD2CorePlanDetail,
} from "./client.js";
import { type D2CoreEngineTables, loadD2CoreEngineTables } from "./engine_tables.js";
import { D2CORE_SLOT_MAP, type D2CoreItemGrantedSkill, renderD2CoreItem } from "./items.js";
import { formatD2CoreNotesForPob2Xml } from "./notes.js";
import { type ParsedD2CorePassives, parseD2CorePassives } from "./passives.js";
import {
  buildD2CoreSkillGroups,
  type D2CoreRenderedSkillGroup,
  extractD2CoreFromItemSkillLevels,
} from "./skills.js";
import {
  applyD2CoreVariantSquire,
  formatD2CoreSquireItemSetsXml,
  selectD2CoreMainSocketGroup,
} from "./squire.js";
import type { ParsedD2CoreUrl } from "./url.js";

const STORY_REWARD_OPTIONS: Readonly<
  Record<string, Readonly<Record<string, readonly [string, string]>>>
> = {
  "titan-medallion": {
    charges: [
      "questAct 2Valley of the TitansMedallion",
      "30% increased Charm Charges Gained\n\t+1 Charm Slot",
    ],
    duration: [
      "questAct 2Valley of the TitansMedallion",
      "30% increased Charm Effect Duration\n\t+1 Charm Slot",
    ],
  },
  "venom-draught": {
    stun: ["questAct 3Venom CryptsVenom Draught", "25% increased Stun Threshold"],
    ailments: ["questAct 3Venom CryptsVenom Draught", "30% increased Elemental Ailment Threshold"],
    ailment: ["questAct 3Venom CryptsVenom Draught", "30% increased Elemental Ailment Threshold"],
    mana: ["questAct 3Venom CryptsVenom Draught", "25% increased Mana Regeneration Rate"],
  },
  "great-white-one": {
    kaom: [
      "questAct 4Eye of HinekoraTribal Medicine",
      "30% increased Global Armour, Evasion and Energy Shield",
    ],
    rakiata: [
      "questAct 4Eye of HinekoraTribal Medicine",
      "+15% of Armour also applies to Elemental Damage\n\tGain Deflection Rating equal to 12% of Evasion Rating\n\t12% faster start of Energy Shield Recharge",
    ],
  },
  "tawhoa-tattoo": {
    dex: ["questAct 4Halls Of The DeadTawhoa's Test", "+5 to Dexterity"],
    dexterity: ["questAct 4Halls Of The DeadTawhoa's Test", "+5 to Dexterity"],
    lightning: ["questAct 4Halls Of The DeadTawhoa's Test", "+5% to Lightning Resistance"],
  },
  "tasalio-tattoo": {
    int: ["questAct 4Halls Of The DeadTasalio's Test", "+5 to Intelligence"],
    intelligence: ["questAct 4Halls Of The DeadTasalio's Test", "+5 to Intelligence"],
    cold: ["questAct 4Halls Of The DeadTasalio's Test", "+5% to Cold Resistance"],
  },
  "ngamahu-tattoo": {
    str: ["questAct 4Halls Of The DeadNgamahu's Test", "+5 to Strength"],
    strength: ["questAct 4Halls Of The DeadNgamahu's Test", "+5 to Strength"],
    fire: ["questAct 4Halls Of The DeadNgamahu's Test", "+5% to Fire Resistance"],
  },
  "goddess-of-justice": {
    life: [
      "questAct 4Abandoned PrisonGoddess of Justice",
      "30% increased Life Recovery from Flasks",
    ],
    mana: [
      "questAct 4Abandoned PrisonGoddess of Justice",
      "30% increased Mana Recovery from Flasks",
    ],
  },
  "seven-pillars": {
    resistances: ["questInterlude 2QimahSeven Pillars", "+5% to all Elemental Resistances"],
    movement: ["questInterlude 2QimahSeven Pillars", "3% increased Movement Speed"],
    speed: ["questInterlude 2QimahSeven Pillars", "3% increased Movement Speed"],
    defences: [
      "questInterlude 2QimahSeven Pillars",
      "15% increased Global Armour, Evasion and Energy Shield",
    ],
    defence: [
      "questInterlude 2QimahSeven Pillars",
      "15% increased Global Armour, Evasion and Energy Shield",
    ],
    presence: ["questInterlude 2QimahSeven Pillars", "20% increased Presence Area Of Effect"],
    aoe: ["questInterlude 2QimahSeven Pillars", "20% increased Presence Area Of Effect"],
    cooldown: ["questInterlude 2QimahSeven Pillars", "12% increased Cooldown Recovery Rate"],
    attributes: ["questInterlude 2QimahSeven Pillars", "+5 to all Attributes"],
    experience: [
      "questInterlude 2QimahSeven Pillars",
      "5% increased Experience Gain\n\t-5% to all Elemental Resistances\n\t3% reduced Movement Speed\n\t15% reduced Global Armour, Evasion and Energy Shield\n\t20% reduced Presence Area Of Effect\n\t12% reduced Cooldown Recovery Rate\n\t5% reduced Attributes",
    ],
  },
};

export interface D2CoreConvertOptions {
  readonly tables: D2CoreEngineTables;
  readonly activeVariant?: number | undefined;
  readonly canonicalUrl?: string | undefined;
  readonly comments?: D2CoreCommentsResult | null | undefined;
}

export interface D2CoreConvertedVariantSummary {
  readonly index: number;
  readonly name: string;
  readonly level: number;
  readonly passiveNodes: number;
  readonly skillGroups: number;
  readonly equippedItems: number;
}

export interface D2CoreConvertResult {
  readonly xml: string;
  readonly className: string;
  readonly ascendancyName: string;
  readonly level: number;
  readonly activeVariantIndex: number;
  readonly activeVariantName: string;
  readonly variants: readonly D2CoreConvertedVariantSummary[];
  readonly warnings: readonly string[];
  readonly stats: Readonly<Record<string, number>>;
}

interface BuiltVariantData {
  readonly index: number;
  readonly name: string;
  readonly level: number;
  readonly spec: ClassSpec;
  readonly treeVersion: string;
  readonly passives: ParsedD2CorePassives;
  readonly slotBindings: readonly (readonly [string, number])[];
  readonly squireSlotBindings: readonly (readonly [SquireEquipmentSlotName, number])[];
  readonly jewelSockets: readonly (readonly [number, number])[];
  readonly skillGroups: readonly D2CoreRenderedSkillGroup[];
  readonly questOptions: readonly (readonly [string, string])[];
}

function mapStoryRewards(rawStory: unknown): Array<readonly [string, string]> {
  if (!isRecord(rawStory)) return [];
  const out: Array<readonly [string, string]> = [];
  for (const [questKey, choiceVal] of Object.entries(rawStory)) {
    if (typeof choiceVal !== "string") continue;
    const questTable = ownValue(STORY_REWARD_OPTIONS, questKey.trim().toLowerCase());
    if (questTable === undefined) continue;
    const mapped = ownValue(questTable, choiceVal.trim().toLowerCase());
    if (mapped !== undefined) {
      out.push(mapped);
    }
  }
  return out;
}

function selectActiveVariantIndex(
  variants: readonly BuiltVariantData[],
  explicitOneBased?: number | undefined,
): number {
  if (explicitOneBased !== undefined) {
    if (
      !Number.isInteger(explicitOneBased) ||
      explicitOneBased < 1 ||
      explicitOneBased > variants.length
    ) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `d2core variant index ${explicitOneBased} is out of range (build has ${variants.length} variant(s)).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return explicitOneBased - 1;
  }
  // Prefer the LAST non-empty variant that has BOTH passives and skills (skips pure Twink uniques stubs).
  for (let i = variants.length - 1; i >= 0; i -= 1) {
    const v = variants[i];
    if (v !== undefined && v.passives.nodes.length > 0 && v.skillGroups.length > 0) {
      return i;
    }
  }
  for (let i = variants.length - 1; i >= 0; i -= 1) {
    const v = variants[i];
    if (v !== undefined && (v.passives.nodes.length > 0 || v.skillGroups.length > 0)) {
      return i;
    }
  }
  return 0;
}

function buildVariantGearAndJewels(
  rawGear: unknown,
  passives: ParsedD2CorePassives,
  tables: D2CoreEngineTables,
  allItems: Array<readonly [number, string]>,
  nextItemIdBox: { value: number },
  warnings: Set<string>,
  season: string,
  planHasModernGear: boolean,
  fromItemSkillLevels: ReadonlyMap<string, number>,
): {
  readonly slotBindings: Array<readonly [string, number]>;
  readonly jewelSockets: Array<readonly [number, number]>;
  readonly equippedGrantedSkills: D2CoreItemGrantedSkill[];
} {
  const slotBindings: Array<readonly [string, number]> = [];
  const jewelSockets: Array<readonly [number, number]> = [];
  const equippedGrantedSkills: D2CoreItemGrantedSkill[] = [];

  if (isRecord(rawGear)) {
    const schemaVer = readNumberOr(rawGear, "schemaVersion", 0);
    const itemsMap = isRecord(rawGear.items) ? rawGear.items : null;
    const sets = isUnknownArray(rawGear.sets) ? rawGear.sets : [];
    const activeSetIdx = Math.max(0, Math.trunc(readNumberOr(rawGear, "active", 0)));
    const activeSet = isRecord(sets[activeSetIdx])
      ? sets[activeSetIdx]
      : isRecord(sets[0])
        ? sets[0]
        : null;
    const slotsObj = activeSet !== null && isRecord(activeSet.slots) ? activeSet.slots : null;

    if (schemaVer >= 1 && itemsMap !== null && slotsObj !== null) {
      for (const [rawSlot, rawItemId] of Object.entries(slotsObj)) {
        if (typeof rawItemId !== "string") continue;
        const slotName = ownValue(D2CORE_SLOT_MAP, rawSlot);
        if (slotName === undefined) {
          warnings.add(`Unknown d2core equipment slot skipped: ${rawSlot}`);
          continue;
        }
        const rawItem = ownValue(itemsMap, rawItemId);
        if (!isRecord(rawItem)) continue;
        const rendered = renderD2CoreItem(rawItem, tables, warnings, fromItemSkillLevels);
        if (rendered === null) continue;
        const itemId = nextItemIdBox.value;
        nextItemIdBox.value += 1;
        allItems.push([itemId, rendered.text]);
        slotBindings.push([slotName, itemId]);
        if (rendered.grantedSkill !== undefined) {
          equippedGrantedSkills.push({
            itemId,
            slotName,
            ...rendered.grantedSkill,
          });
        }
      }
    } else if (schemaVer === 0 && !planHasModernGear) {
      warnings.add(
        `Legacy d2core season '${season || "unknown"}' has no schemaVersion=1 gear; imported passives, skills, and notes only.`,
      );
    }
  } else if (!planHasModernGear) {
    warnings.add(
      `Legacy d2core season '${season || "unknown"}' has empty gear; imported passives, skills, and notes only.`,
    );
  }

  for (const [nodeId, rawJewel] of passives.jewels.entries()) {
    const rendered = renderD2CoreItem(rawJewel, tables, warnings);
    if (rendered === null) continue;
    const itemId = nextItemIdBox.value;
    nextItemIdBox.value += 1;
    allItems.push([itemId, rendered.text]);
    jewelSockets.push([nodeId, itemId]);
  }

  return { slotBindings, jewelSockets, equippedGrantedSkills };
}

function formatMultiVariantPob2Xml(params: {
  readonly active: BuiltVariantData;
  readonly activeIdx: number;
  readonly variants: readonly BuiltVariantData[];
  readonly allItems: ReadonlyArray<readonly [number, string]>;
  readonly notesText: string;
}): string {
  const csv = (nums: readonly number[]): string => nums.join(",");
  const activeOneBased = params.activeIdx + 1;
  const mainGroupNum = selectD2CoreMainSocketGroup(params.active.skillGroups);

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    `\t<Build level="${params.active.level}" targetVersion="0_1" mainSocketGroup="${mainGroupNum}" className=${pob2XmlAttr(params.active.spec.className)} ascendClassName=${pob2XmlAttr(params.active.spec.ascendancyName)} characterLevelAutoMode="false"/>`,
    `\t<Tree activeSpec="${activeOneBased}">`,
  ];

  for (const v of params.variants) {
    const ascInternal = v.spec.ascendancyInternalId || "nil";
    lines.push(
      `\t\t<Spec title=${pob2XmlAttr(v.name)} treeVersion=${pob2XmlAttr(v.treeVersion)} classId="${v.spec.classId}" classInternalId="${v.spec.classId}" ascendClassId="${v.spec.ascendId}" secondaryAscendClassId="nil" ascendancyInternalId=${pob2XmlAttr(ascInternal)} nodes="${csv(v.passives.nodes)}" masteryEffects="">`,
      `\t\t\t<WeaponSet1 nodes="${csv(v.passives.ws1)}"/>`,
      `\t\t\t<WeaponSet2 nodes="${csv(v.passives.ws2)}"/>`,
      ...(v.passives.ws3.length > 0 ? [`\t\t\t<WeaponSet3 nodes="${csv(v.passives.ws3)}"/>`] : []),
      "\t\t\t<Sockets>",
      ...v.jewelSockets.map(([nid, iid]) => `\t\t\t\t<Socket nodeId="${nid}" itemId="${iid}"/>`),
      "\t\t\t</Sockets>",
      "\t\t\t<Overrides>",
      `\t\t\t\t<AttributeOverride strNodes="${csv(v.passives.attrNodes.str)}" dexNodes="${csv(v.passives.attrNodes.dex)}" intNodes="${csv(v.passives.attrNodes.int)}"/>`,
      "\t\t\t</Overrides>",
      "\t\t</Spec>",
    );
  }

  lines.push(
    "\t</Tree>",
    `\t<Skills activeSkillSet="${activeOneBased}" defaultGemLevel="normalMaximum" defaultGemQuality="0">`,
  );
  for (const v of params.variants) {
    lines.push(`\t\t<SkillSet id="${v.index}" title=${pob2XmlAttr(v.name)}>`);
    for (let gi = 0; gi < v.skillGroups.length; gi += 1) {
      const grp = v.skillGroups[gi];
      if (grp === undefined) continue;
      const mainAttr =
        gi === mainGroupNum - 1
          ? ' mainActiveSkill="1" mainActiveSkillCalcs="1"'
          : ' mainActiveSkill="nil"';
      const slotAttr = grp.slot !== undefined ? ` slot=${pob2XmlAttr(grp.slot)}` : "";
      const sourceAttr = grp.source !== undefined ? ` source=${pob2XmlAttr(grp.source)}` : "";
      const labelAttr = ` label=${pob2XmlAttr(grp.label ?? "")}`;
      lines.push(
        `\t\t\t<Skill enabled="${grp.enabled ? "true" : "false"}" set1="${grp.set1 ? "true" : "false"}" set2="${grp.set2 ? "true" : "false"}" set3="${grp.set3 ? "true" : "false"}"${mainAttr} includeInFullDPS="nil"${labelAttr}${slotAttr}${sourceAttr}>`,
      );
      for (const gem of grp.gems) {
        lines.push(
          `\t\t\t\t<Gem count="1" skillId=${pob2XmlAttr(gem.meta.skillId)} gemId=${pob2XmlAttr(gem.meta.gemId)} variantId=${pob2XmlAttr(gem.meta.variantId)} nameSpec=${pob2XmlAttr(gem.meta.name)} level="${gem.level}" quality="${gem.quality}" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>`,
        );
      }
      lines.push("\t\t\t</Skill>");
    }
    lines.push("\t\t</SkillSet>");
  }

  lines.push("\t</Skills>", `\t<Config activeConfigSet="${activeOneBased}">`);
  for (const v of params.variants) {
    lines.push(`\t\t<ConfigSet id="${v.index}" title=${pob2XmlAttr(v.name)}>`);
    for (const [qKey, qVal] of v.questOptions) {
      lines.push(`\t\t\t<Input name=${pob2XmlAttr(qKey)} string=${pob2XmlAttr(qVal)}/>`);
    }
    lines.push("\t\t</ConfigSet>");
  }

  lines.push(
    "\t</Config>",
    `\t<Items activeItemSet="${activeOneBased}" useSecondWeaponSet="false" weaponSet="1" showStatDifferences="true">`,
  );
  for (const [iid, body] of params.allItems) {
    lines.push(`\t\t<Item id="${iid}">`, escapeXmlText(body), "\t\t</Item>");
  }
  for (const v of params.variants) {
    lines.push(
      `\t\t<ItemSet id="${v.index}" useSecondWeaponSet="false" weaponSet="1" title=${pob2XmlAttr(v.name)}>`,
    );
    for (const [sname, iid] of v.slotBindings) {
      lines.push(`\t\t\t<Slot name=${pob2XmlAttr(sname)} itemId="${iid}"/>`);
    }
    for (const [nid] of v.jewelSockets) {
      lines.push(`\t\t\t<SocketIdURL nodeId="${nid}" name="Jewel ${nid}" itemPbURL=""/>`);
    }
    lines.push("\t\t</ItemSet>");
  }
  lines.push(...formatD2CoreSquireItemSetsXml(params.variants, params.variants.length + 1));
  lines.push(
    "\t</Items>",
    `\t<Notes>${escapeXmlText(params.notesText)}</Notes>`,
    "</PathOfBuilding2>",
  );
  return `${lines.join("\n")}\n`;
}

/**
 * Pure multi-variant converter transforming a `D2CorePlanDetail` into validated `<PathOfBuilding2>` XML.
 */
export function convertD2CorePlanToPob2Xml(
  plan: D2CorePlanDetail,
  options: D2CoreConvertOptions,
): D2CoreConvertResult {
  const { tables } = options;
  const warnings = new Set<string>();
  const rawVariants =
    plan.variants.length > 0
      ? plan.variants
      : [
          {
            name: plan.title || "Default",
            level: 1,
            passives: plan.rawPassives,
            skill: plan.rawSkill,
            gear: plan.rawGear,
          },
        ];

  const planHasModernGear =
    (isRecord(plan.rawGear) && readNumberOr(plan.rawGear, "schemaVersion", 0) >= 1) ||
    rawVariants.some((rv) => isRecord(rv.gear) && readNumberOr(rv.gear, "schemaVersion", 0) >= 1);
  const allItems: Array<readonly [number, string]> = [];
  const nextItemIdBox = { value: 1 };
  const builtVariants: BuiltVariantData[] = [];
  const defaultFallbackSpec: ClassSpec = CLASS_SPECS[0] ?? {
    className: "Ranger",
    ascendancyName: "",
    classId: 2,
    ascendId: 0,
    ascendancyInternalId: "",
  };

  for (let i = 0; i < rawVariants.length; i += 1) {
    const rawVar = rawVariants[i];
    if (rawVar === undefined) continue;
    const name = (readOptionalString(rawVar, "name") ?? "").trim() || `Variant ${i + 1}`;
    const rawLevel = readNumberOr(rawVar, "level", 1);
    const level = Math.min(100, Math.max(1, Math.trunc(rawLevel)));
    const rawPassives = rawVar.passives ?? (i === 0 ? plan.rawPassives : undefined);
    const passives = parseD2CorePassives(
      rawPassives,
      plan.charClass,
      plan.ascendancy,
      tables.classSpecs,
    );
    const spec = passives.classSpec ?? defaultFallbackSpec;
    if (passives.classSpec === null) {
      warnings.add(
        `Unknown d2core class/ascendancy in variant '${name}'; defaulted to ${spec.className}.`,
      );
    }
    const rawSkill = rawVar.skill ?? (i === 0 ? plan.rawSkill : undefined);
    const fromItemSkillLevels = extractD2CoreFromItemSkillLevels(rawSkill, tables);
    const rawGear = rawVar.gear ?? (i === 0 ? plan.rawGear : undefined);
    const gear = buildVariantGearAndJewels(
      rawGear,
      passives,
      tables,
      allItems,
      nextItemIdBox,
      warnings,
      plan.season,
      planHasModernGear,
      fromItemSkillLevels,
    );
    const rawSkillGroups = buildD2CoreSkillGroups(
      rawSkill,
      rawVar.skillGroupOrder,
      tables,
      gear.equippedGrantedSkills,
      warnings,
    );
    const squire = applyD2CoreVariantSquire({
      variantName: name,
      rawSquireGear: rawVar.squireGear ?? (i === 0 ? plan.rawSquireGear : undefined),
      passivesNodes: passives.nodes,
      skillGroups: rawSkillGroups,
      tables,
      allItems,
      nextItemIdBox,
      warnings,
    });
    const questOptions = mapStoryRewards(rawVar.storyRewards);
    builtVariants.push({
      index: i + 1,
      name,
      level,
      spec,
      treeVersion: passives.treeVersionHint ?? tables.treeVersion,
      passives,
      slotBindings: gear.slotBindings,
      squireSlotBindings: squire.squireSlotBindings,
      jewelSockets: gear.jewelSockets,
      skillGroups: squire.skillGroups,
      questOptions,
    });
  }

  const activeIdx = selectActiveVariantIndex(builtVariants, options.activeVariant);
  const active = builtVariants[activeIdx];
  if (active === undefined) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "d2core plan contained no usable variants.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }

  const sortedWarnings = [...warnings].sort();
  const notesText = formatD2CoreNotesForPob2Xml(
    plan,
    options.comments ?? null,
    activeIdx,
    sortedWarnings,
    options.canonicalUrl,
  );
  const xml = formatMultiVariantPob2Xml({
    active,
    activeIdx,
    variants: builtVariants,
    allItems,
    notesText,
  });
  validateBuildXml(xml, { expectedGame: "poe2" });

  return {
    xml,
    className: active.spec.className,
    ascendancyName: active.spec.ascendancyName,
    level: active.level,
    activeVariantIndex: active.index,
    activeVariantName: active.name,
    variants: builtVariants.map((v) => ({
      index: v.index,
      name: v.name,
      level: v.level,
      passiveNodes: v.passives.nodes.length,
      skillGroups: v.skillGroups.length,
      equippedItems: v.slotBindings.length,
    })),
    warnings: sortedWarnings,
    stats: {
      variants: builtVariants.length,
      activeVariantIndex: active.index,
      equipments: active.slotBindings.length,
      jewels: active.jewelSockets.length,
      skillGroups: active.skillGroups.length,
      gems: active.skillGroups.reduce((acc, g) => acc + g.gems.length, 0),
      passiveNodes: active.passives.nodes.length,
      weaponSet1Nodes: active.passives.ws1.length,
      weaponSet2Nodes: active.passives.ws2.length,
      weaponSet3Nodes: active.passives.ws3.length,
      storyRewards: active.questOptions.length,
    },
  };
}

export interface ResolveD2CoreBuildOptions extends D2CoreClientOptions {
  readonly engineDir?: string | undefined;
  readonly store?: GameDataStore | undefined;
  readonly soulCoreMetadataToEn?: ReadonlyMap<string, string> | undefined;
}

export interface D2CoreResolvedBuild {
  readonly xml: string;
  readonly code: string;
  readonly sourceKind: string;
  readonly sourceLabel: string;
  readonly downloadUrl?: string | undefined;
  readonly warnings: readonly string[];
  readonly stats: Readonly<Record<string, number>>;
  readonly summary: Readonly<Record<string, unknown>>;
}

/**
 * End-to-end d2core build resolver for `resolvePoe2BuildSource`.
 */
export async function resolveD2CoreBuild(
  rawUrl: string,
  parsed: ParsedD2CoreUrl,
  options: ResolveD2CoreBuildOptions = {},
): Promise<D2CoreResolvedBuild> {
  const plan = await fetchD2CorePlanDetail(parsed.id, options);
  let comments: D2CoreCommentsResult | null = null;
  const fetchWarnings: string[] = [];
  try {
    comments = await fetchD2CoreComments(parsed.id, { ...options, commentPages: 1 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    fetchWarnings.push(`Comments fetch skipped during import: ${msg}`);
  }
  const tables = loadD2CoreEngineTables({
    engineDir: options.engineDir,
    store: options.store,
    env: options.env,
    soulCoreMetadataToEn: options.soulCoreMetadataToEn,
  });
  const converted = convertD2CorePlanToPob2Xml(plan, {
    tables,
    activeVariant: parsed.variant,
    canonicalUrl: parsed.canonicalUrl,
    comments,
  });
  const mergedWarnings = [...fetchWarnings, ...converted.warnings];
  return {
    xml: converted.xml,
    code: xmlToShareCode(converted.xml),
    sourceKind: "d2core_url",
    sourceLabel: rawUrl.trim(),
    downloadUrl: parsed.canonicalUrl,
    warnings: mergedWarnings,
    stats: converted.stats,
    summary: {
      provider: "d2core",
      id: plan.id,
      title: plan.title,
      author: plan.ownerNick,
      season: plan.season,
      className: converted.className,
      ascendancyName: converted.ascendancyName,
      level: converted.level,
      activeVariantIndex: converted.activeVariantIndex,
      activeVariantName: converted.activeVariantName,
      variants: converted.variants,
      commentCount: comments?.total ?? plan.commentCount,
    },
  };
}
