// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  CrossGameError,
  EXIT_CODES,
  echoArg,
  echoUrl,
  redactSecrets,
} from "@pob4agents/core";
import { getValidPoe2ClassNames } from "../classes/class_table.js";
import { readXmlTagAttr, scanXmlOpenTags, scanXmlTagBlocks } from "./xml_tag_scan.js";

const XML_ROOT_TAG_RE = /<\s*(PathOfBuilding2?)\b/;
const XML_TREE_VER_RE = /\btreeVersion\s*=\s*["']([^"']+)["']/g;
const XML_TARGET_VER_RE = /\btargetVersion\s*=\s*["']([^"']+)["']/g;
const POE1_TREE_VER_RE = /^(?:2|3)_\d+/;
const POE2_TREE_VER_RE = /^(?:0|1)_\d+/;
const POE2_1_0_TREE_RE = /^1_\d+/;

function stripNotesBlocks(xml: string): string {
  const blocks = scanXmlTagBlocks(xml, "Notes", { caseInsensitive: true });
  if (blocks.length === 0) {
    return xml;
  }
  let out = "";
  let cursor = 0;
  for (const block of blocks) {
    if (block.start >= cursor) {
      out += xml.slice(cursor, block.start);
      cursor = block.end;
    }
  }
  out += xml.slice(cursor);
  return out;
}

export const POE1_ONLY_CLASSES: ReadonlySet<string> = new Set(["marauder", "templar", "scion"]);
export const POE2_1_0_SHARED_CLASSES: ReadonlySet<string> = new Set(["duelist", "shadow"]);
export const POE2_ONLY_CLASSES: ReadonlySet<string> = new Set([
  "warrior",
  "monk",
  "mercenary",
  "sorceress",
  "huntress",
  "druid",
]);

function collectMatches(text: string, regex: RegExp): string[] {
  const out: string[] = [];
  regex.lastIndex = 0;
  let match = regex.exec(text);
  while (match !== null) {
    if (match[1] !== undefined) {
      out.push(match[1]);
    }
    match = regex.exec(text);
  }
  return out;
}

export interface ValidateBuildXmlOptions {
  readonly expectedGame?: "poe2" | "poe1";
  readonly sourceHint?: string | undefined;
  readonly dynamicPoe2Classes?: ReadonlySet<string> | undefined;
}

/**
 * Hard-block cross-game PoB1 `<PathOfBuilding>` vs PoB2 `<PathOfBuilding2>` XML builds (`exit 1`, `POE2-CROSS-GAME-BLOCK`).
 */
export function validateBuildXml(xmlText: string, options: ValidateBuildXmlOptions = {}): void {
  const expectedGame = options.expectedGame ?? "poe2";
  const trimmed = xmlText.replace(/^\ufeff/, "").trim();
  if (!trimmed.startsWith("<")) {
    return;
  }
  const cleaned = stripNotesBlocks(trimmed);

  const rootMatch = XML_ROOT_TAG_RE.exec(cleaned.slice(0, 1024));
  const rootTag = rootMatch?.[1] ?? null;
  const treeVersions = collectMatches(cleaned, XML_TREE_VER_RE);
  const targetVersions = collectMatches(cleaned, XML_TARGET_VER_RE);
  const buildHeader = scanXmlOpenTags(cleaned, "Build", { caseInsensitive: true })[0]?.header ?? "";
  const className = (readXmlTagAttr(buildHeader, "className") ?? "").trim().toLowerCase();
  const slots: string[] = [];
  for (const slotTag of scanXmlOpenTags(cleaned, "Slot", { caseInsensitive: true })) {
    const val = readXmlTagAttr(slotTag.header, "name");
    if (val !== undefined) {
      slots.push(val);
    }
  }
  const srcArg =
    options.sourceHint !== undefined && options.sourceHint.length > 0
      ? ` "${options.sourceHint}"`
      : " <source>";

  if (expectedGame === "poe2") {
    if (rootTag === "PathOfBuilding") {
      const tv = treeVersions[0] !== undefined ? ` (treeVersion='${treeVersions[0]}')` : "";
      throw new CrossGameError({
        game: "poe2",
        detectedGame: "poe1",
        trigger: `<PathOfBuilding>${tv}`,
        error: `Build XML uses PoE1 root '<PathOfBuilding>'${tv}; PoB2 strictly requires '<PathOfBuilding2>'.`,
        remediation: "Export the build from Path of Building (PoE2) as '<PathOfBuilding2>'.",
        ruleId: "XML_POE1_ROOT_IN_POB2",
      });
    }
    for (const tv of treeVersions) {
      if (POE1_TREE_VER_RE.test(tv.trim())) {
        throw new CrossGameError({
          game: "poe2",
          detectedGame: "poe1",
          trigger: `treeVersion="${tv}"`,
          error: `Build spec uses PoE1 passive tree version '${tv}' (PoE2 uses '0_x' / '1_x').`,
          remediation: "Load a PoE2 build (treeVersion '0_x' / '1_x').",
          ruleId: "XML_POE1_TREE_IN_POB2",
        });
      }
    }
    if (className.length > 0) {
      const dynamicClasses = options.dynamicPoe2Classes ?? getValidPoe2ClassNames();
      const has10Tree = treeVersions.some((tv) => POE2_1_0_TREE_RE.test(tv.trim()));
      const isPoe1Class =
        POE1_ONLY_CLASSES.has(className) || POE2_1_0_SHARED_CLASSES.has(className);
      const allowedIn10 =
        rootTag === "PathOfBuilding2" && has10Tree && POE2_1_0_SHARED_CLASSES.has(className);
      if (isPoe1Class && !dynamicClasses.has(className) && !allowedIn10) {
        throw new CrossGameError({
          game: "poe2",
          detectedGame: "poe1",
          trigger: `className="${className}"`,
          error: `Build uses PoE1-only class '${className}' (not in active PoE2 TreeData).`,
          remediation: "Use a playable PoE2 class.",
          ruleId: "XML_POE1_CLASS_IN_POB2",
        });
      }
    }
    for (const slot of slots) {
      if (
        slot === "Flask 3" ||
        slot === "Flask 4" ||
        slot === "Flask 5" ||
        slot === "Graft 1" ||
        slot === "Graft 2" ||
        slot.includes("Abyssal Socket")
      ) {
        throw new CrossGameError({
          game: "poe2",
          detectedGame: "poe1",
          trigger: `Slot name="${slot}"`,
          error: `Build XML contains PoE1-only equipment slot '${slot}'.`,
          remediation: "PoE2 has Flask 1..2 and Charm 1..3; load a PoE2 build.",
          ruleId: "XML_POE1_SLOT_IN_POB2",
        });
      }
    }
    return;
  }

  if (rootTag === "PathOfBuilding2") {
    const tv = treeVersions[0] !== undefined ? ` (treeVersion='${treeVersions[0]}')` : "";
    throw new CrossGameError({
      game: "poe1",
      detectedGame: "poe2",
      trigger: `<PathOfBuilding2>${tv}`,
      error: `Build XML uses PoE2 root '<PathOfBuilding2>'${tv}; 'pob' only supports PoE1 '<PathOfBuilding>'.`,
      remediation: "Load PoE2 builds with 'pob2'.",
      equivalentCommand: `pob2 import${srcArg}`,
      ruleId: "XML_POE2_ROOT_IN_POB1",
    });
  }
  for (const tv of [...treeVersions, ...targetVersions]) {
    if (POE2_TREE_VER_RE.test(tv.trim())) {
      throw new CrossGameError({
        game: "poe1",
        detectedGame: "poe2",
        trigger: `treeVersion="${tv}"`,
        error: `Build uses PoE2 version '${tv}' (PoE1 uses '2_*' / '3_*').`,
        remediation: "Load PoE2 builds with 'pob2'.",
        equivalentCommand: `pob2 import${srcArg}`,
        ruleId: "XML_POE2_TREE_IN_POB1",
      });
    }
  }
  if (POE2_ONLY_CLASSES.has(className)) {
    throw new CrossGameError({
      game: "poe1",
      detectedGame: "poe2",
      trigger: `className="${className}"`,
      error: `Build uses PoE2-only class '${className}'.`,
      remediation: "Load PoE2 builds with 'pob2'.",
      equivalentCommand: `pob2 import${srcArg}`,
      ruleId: "XML_POE2_CLASS_IN_POB1",
    });
  }
  for (const slot of slots) {
    if (slot === "Charm 1" || slot === "Charm 2" || slot === "Charm 3") {
      throw new CrossGameError({
        game: "poe1",
        detectedGame: "poe2",
        trigger: `Slot name="${slot}"`,
        error: `Build XML contains PoE2 belt slot '${slot}'.`,
        remediation: "Load PoE2 builds with 'pob2'.",
        equivalentCommand: `pob2 import${srcArg}`,
        ruleId: "XML_POE2_SLOT_IN_POB1",
      });
    }
  }
}

export interface UrlGateRule {
  readonly ruleId: string;
  readonly belongsTo: "poe1" | "poe2";
  readonly pattern: RegExp;
  readonly label: string;
  readonly counterpartHint: string;
  readonly sourceRef: string;
}

export const URL_GATE_RULES: readonly UrlGateRule[] = [
  {
    ruleId: "URL_POE1_POEDB",
    belongsTo: "poe1",
    pattern: /^(?:https?:\/\/)?(?:www\.|cdn\.)?poedb\.tw(?=[/?#:]|$)/i,
    label: "poedb.tw (PoE1 Database)",
    counterpartHint: "Use 'https://poe2db.tw/...' for PoE2.",
    sourceRef: "poe2db.tw",
  },
  {
    ruleId: "URL_POE1_NINJA",
    belongsTo: "poe1",
    pattern:
      /^(?:https?:\/\/)?(?:www\.)?poe\.ninja\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:poe1|builds|pob|economy|api\/data|profile)(?=[/?#]|$)/i,
    label: "poe.ninja PoE1 endpoint",
    counterpartHint: "Use 'https://poe.ninja/poe2/...' for PoE2.",
    sourceRef: "poe.ninja/poe2",
  },
  {
    ruleId: "URL_POE1_TRADE",
    belongsTo: "poe1",
    pattern:
      /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?pathofexile\.com\/(?:api\/trade|trade|api\/leagues)(?=[/?#]|$)/i,
    label: "pathofexile.com/trade or /api/leagues (PoE1)",
    counterpartHint:
      "PoE2 uses '/trade2/', '/api/trade2/search/poe2/<league>', and '/api/trade2/data/leagues'.",
    sourceRef: "pathofexile.com/trade2",
  },
  {
    ruleId: "URL_POE1_WIKI",
    belongsTo: "poe1",
    pattern: /^(?:https?:\/\/)?(?:www\.)?(?:poewiki\.net|pathofexile\.fandom\.com)(?=[/?#:]|$)/i,
    label: "poewiki.net (PoE1 Wiki)",
    counterpartHint: "Use 'https://www.poe2wiki.net' for PoE2.",
    sourceRef: "poe2wiki.net",
  },
  {
    ruleId: "URL_POE1_MAXROLL",
    belongsTo: "poe1",
    pattern: /^(?:https?:\/\/)?(?:www\.)?maxroll\.gg\/poe(?=[/?#]|$)/i,
    label: "maxroll.gg/poe (PoE1)",
    counterpartHint: "PoE2 Maxroll URLs use 'https://maxroll.gg/poe2/...'.",
    sourceRef: "maxroll.gg/poe2",
  },
  {
    ruleId: "URL_POE1_MOBALYTICS",
    belongsTo: "poe1",
    pattern: /^(?:https?:\/\/)?(?:www\.)?mobalytics\.gg\/poe(?=[/?#]|$)/i,
    label: "mobalytics.gg/poe (PoE1)",
    counterpartHint: "PoE2 Mobalytics URLs use 'https://mobalytics.gg/poe-2/...'.",
    sourceRef: "mobalytics.gg/poe-2",
  },
  {
    ruleId: "URL_POE1_URI_SCHEME",
    belongsTo: "poe1",
    pattern: /^pob:(?:\/\/|[/\\])/i,
    label: "pob:// protocol URI (PoE1)",
    counterpartHint: "PoE2 uses 'pob2://'.",
    sourceRef: "PoE2/Modules/BuildSiteTools.lua",
  },
  {
    ruleId: "URL_POE1_PASSIVE_TREE",
    belongsTo: "poe1",
    pattern:
      /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?pathofexile\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:fullscreen-)?passive-skill-tree\/(?:2|3)\.\d+(?:\.\d+)?(?=[/?#]|$)/i,
    label: "pathofexile.com/passive-skill-tree (PoE1 tree version 2.x/3.x)",
    counterpartHint:
      "Use a PoE2 passive tree URL (unversioned or 0.x/1.x on pathofexile.com, pathofexile2.com, or poe2db.tw).",
    sourceRef: "pathofexile.com/passive-skill-tree",
  },
  {
    ruleId: "URL_POE2_POE2DB",
    belongsTo: "poe2",
    pattern: /^(?:https?:\/\/)?(?:www\.|cdn\.)?poe2db\.tw(?=[/?#:]|$)/i,
    label: "poe2db.tw (PoE2 Database)",
    counterpartHint: "Use 'pob2' for PoE2DB links or 'poedb.tw' for PoE1.",
    sourceRef: "poe2db.tw",
  },
  {
    ruleId: "URL_POE2_NINJA",
    belongsTo: "poe2",
    pattern:
      /^(?:https?:\/\/)?(?:www\.)?(?:poe\.ninja\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?poe2|poe2\.ninja)(?=[/?#:]|$)/i,
    label: "poe.ninja/poe2 (PoE2)",
    counterpartHint: "Use 'pob2' for PoE2 ninja links.",
    sourceRef: "poe.ninja/poe2",
  },
  {
    ruleId: "URL_POE2_TRADE2",
    belongsTo: "poe2",
    pattern: /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?pathofexile\.com\/(?:api\/)?trade2(?=[/?#]|$)/i,
    label: "pathofexile.com/trade2 (PoE2 Trade)",
    counterpartHint: "Use 'pob2' for PoE2 '/trade2/'.",
    sourceRef: "pathofexile.com/trade2",
  },
  {
    ruleId: "URL_POE2_WEGAME",
    belongsTo: "poe2",
    pattern: /^(?:https?:\/\/)?www\.wegame\.com\.cn\/helper\/poe2(?=[/?#]|$)/i,
    label: "wegame.com.cn/helper/poe2 (PoE2 CN WeGame Share)",
    counterpartHint: "Use 'pob2 import <wegame-url>' for PoE2 CN builds.",
    sourceRef: "wegame.com.cn/helper/poe2",
  },
  {
    ruleId: "URL_POE2_URI_SCHEME",
    belongsTo: "poe2",
    pattern: /^pob2:(?:\/\/|[/\\])/i,
    label: "pob2:// protocol URI (PoE2)",
    counterpartHint: "Use 'pob2' for 'pob2://' URIs.",
    sourceRef: "PoE2/Modules/BuildSiteTools.lua",
  },
] as const;

export function validateUrl(
  text: string,
  options: { readonly expectedGame?: "poe2" | "poe1"; readonly cliSubcommand?: string } = {},
): void {
  const expectedGame = options.expectedGame ?? "poe2";
  const cliSubcommand = options.cliSubcommand ?? "import";
  const cand = text.trim();
  if (cand.length === 0) {
    return;
  }
  const matchTarget = cand.replace(/:\/\/[^/?#\s]+@/, "://");
  const safeTrigger = echoUrl(redactSecrets(cand));
  for (const rule of URL_GATE_RULES) {
    if (rule.belongsTo !== expectedGame && rule.pattern.test(matchTarget)) {
      // PoE1 input gets no `pob ...` command: poe1Redirect names the PoE1 product instead.
      const mappedSub = cliSubcommand === "profile" ? "import" : cliSubcommand;
      throw new CrossGameError({
        game: expectedGame,
        detectedGame: rule.belongsTo,
        trigger: safeTrigger,
        error: `URL matches ${rule.label}, which belongs to ${rule.belongsTo.toUpperCase()}.`,
        remediation: rule.counterpartHint,
        ...(expectedGame === "poe1"
          ? { equivalentCommand: `pob2 ${mappedSub} "${safeTrigger}"` }
          : {}),
        ruleId: rule.ruleId,
      });
    }
  }
}

interface Poe1OnlyCmdRule {
  readonly ruleId: string;
  readonly pattern: RegExp;
  readonly error: string;
  readonly equivalentCommand: string;
}

const POE1_ONLY_CMD_RULES: readonly Poe1OnlyCmdRule[] = [
  {
    ruleId: "CMD_POE1_BENCH",
    pattern: /(?:^|\s)(?:pob2?\s+)?bench(?:\s|$)/i,
    error: "PoE2 has no Hideout Crafting Bench ('bench' is PoE1-only).",
    equivalentCommand: "pob2 craft plan --base <base> --want <mod>",
  },
  {
    ruleId: "CMD_POE1_MAP_REGEX",
    pattern: /(?:^|\s)(?:pob2?\s+)?map-regex(?:\s|$)/i,
    error: "'map-regex' is PoE1-only (PoE2 endgame uses Waystones, not PoE1 Maps).",
    equivalentCommand: "pob2 regex waystone --avoid <bricks>",
  },
  {
    ruleId: "CMD_POE1_TATTOO",
    pattern: /(?:^|\s)(?:pob2?\s+)?tattoo(?:\s|$)/i,
    error: "Passive-tree 'tattoo' commands belong to PoE1 (PoE2 uses Runes/Soul Cores).",
    equivalentCommand: "pob2 ground runes",
  },
  {
    ruleId: "CMD_POE1_ANOINT",
    pattern: /(?:^|\s)(?:pob2?\s+)?(?:item\s+)?anoint(?:\s|$)/i,
    error:
      "PoE1 Blight Oil 'anoint' does not exist in PoE2 (PoE2 uses Liquid Emotions to Instill).",
    equivalentCommand: "pob2 ground liquid emotions",
  },
] as const;

export function validateCommand(commandText: string, expectedGame: "poe2" | "poe1" = "poe2"): void {
  if (expectedGame !== "poe2" || commandText.trim().length === 0) {
    return;
  }
  const trimmed = commandText.trim();
  for (const rule of POE1_ONLY_CMD_RULES) {
    const match = rule.pattern.exec(trimmed);
    if (match !== null) {
      throw new CrossGameError({
        game: "poe2",
        detectedGame: "poe1",
        trigger: match[0].trim(),
        error: rule.error,
        remediation: `Use the PoE2 workflow instead: '${rule.equivalentCommand}'.`,
        equivalentCommand: rule.equivalentCommand,
        ruleId: rule.ruleId,
      });
    }
  }
}

export const VALID_POE2_EQUIPMENT_SLOTS: readonly string[] = [
  "Weapon 1",
  "Weapon 2",
  "Weapon 1 Swap",
  "Weapon 2 Swap",
  "Weapon 1 Set 3",
  "Weapon 2 Set 3",
  "Helmet",
  "Body Armour",
  "Gloves",
  "Boots",
  "Amulet",
  "Ring 1",
  "Ring 2",
  "Ring 3",
  "Belt",
  "Flask 1",
  "Flask 2",
  "Charm 1",
  "Charm 2",
  "Charm 3",
  "Arm 1",
  "Arm 2",
  "Leg 1",
  "Leg 2",
] as const;

const JEWEL_SOCKET_PARENTS: ReadonlySet<string> = new Set([
  "Weapon 1",
  "Weapon 2",
  "Weapon 1 Swap",
  "Weapon 2 Swap",
  "Weapon 1 Set 3",
  "Weapon 2 Set 3",
  "Helmet",
  "Gloves",
  "Body Armour",
  "Boots",
  "Belt",
  "Ring 1",
  "Ring 2",
  "Ring 3",
]);

const PASSIVE_JEWEL_SLOT_RE = /^jewel\s+(\d+)$/i;
const EQUIP_JEWEL_SOCKET_RE = /^(.+?)\s+jewel\s+socket\s+([1-6])$/i;

function buildSlotLookup(): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const slot of VALID_POE2_EQUIPMENT_SLOTS) {
    map.set(slot.toLowerCase(), slot);
    map.set(slot.toLowerCase().replaceAll(" ", ""), slot);
  }
  const aliases: Readonly<Record<string, string>> = {
    weapon: "Weapon 1",
    mainhand: "Weapon 1",
    "main hand": "Weapon 1",
    offhand: "Weapon 2",
    "off hand": "Weapon 2",
    "weapon swap 1": "Weapon 1 Swap",
    weaponswap1: "Weapon 1 Swap",
    "weapon swap 2": "Weapon 2 Swap",
    weaponswap2: "Weapon 2 Swap",
    "offhand swap": "Weapon 2 Swap",
    "weapon 1 set3": "Weapon 1 Set 3",
    "weapon1 set 3": "Weapon 1 Set 3",
    "weapon1 set3": "Weapon 1 Set 3",
    "weapon 2 set3": "Weapon 2 Set 3",
    "weapon2 set 3": "Weapon 2 Set 3",
    "weapon2 set3": "Weapon 2 Set 3",
    "weapon 1 ws3": "Weapon 1 Set 3",
    weapon1ws3: "Weapon 1 Set 3",
    "weapon 2 ws3": "Weapon 2 Set 3",
    weapon2ws3: "Weapon 2 Set 3",
    "weapon 3": "Weapon 1 Set 3",
    weapon3: "Weapon 1 Set 3",
    "main hand 3": "Weapon 1 Set 3",
    "mainhand 3": "Weapon 1 Set 3",
    mainhand3: "Weapon 1 Set 3",
    "off hand 3": "Weapon 2 Set 3",
    "offhand 3": "Weapon 2 Set 3",
    offhand3: "Weapon 2 Set 3",
    helm: "Helmet",
    body: "Body Armour",
    chest: "Body Armour",
    glove: "Gloves",
    boot: "Boots",
    ring: "Ring 1",
    flask: "Flask 1",
    charm: "Charm 1",
    主手: "Weapon 1",
    副手: "Weapon 2",
    主手3: "Weapon 1 Set 3",
    "主手 3": "Weapon 1 Set 3",
    副手3: "Weapon 2 Set 3",
    "副手 3": "Weapon 2 Set 3",
    武器1组3: "Weapon 1 Set 3",
    "武器 1 组 3": "Weapon 1 Set 3",
    "武器1 组3": "Weapon 1 Set 3",
    武器2组3: "Weapon 2 Set 3",
    "武器 2 组 3": "Weapon 2 Set 3",
    "武器2 组3": "Weapon 2 Set 3",
    第3套主手: "Weapon 1 Set 3",
    第三套主手: "Weapon 1 Set 3",
    第3套副手: "Weapon 2 Set 3",
    第三套副手: "Weapon 2 Set 3",
    头盔: "Helmet",
    胸甲: "Body Armour",
    手套: "Gloves",
    鞋子: "Boots",
    项链: "Amulet",
    护身符: "Amulet",
    戒指: "Ring 1",
    戒指1: "Ring 1",
    "戒指 1": "Ring 1",
    戒指2: "Ring 2",
    "戒指 2": "Ring 2",
    戒指3: "Ring 3",
    "戒指 3": "Ring 3",
    腰带: "Belt",
    药剂: "Flask 1",
    药剂1: "Flask 1",
    "药剂 1": "Flask 1",
    药剂2: "Flask 2",
    "药剂 2": "Flask 2",
    护符: "Charm 1",
    咒符: "Charm 1",
    护符1: "Charm 1",
    "护符 1": "Charm 1",
    咒符1: "Charm 1",
    "咒符 1": "Charm 1",
    护符2: "Charm 2",
    "护符 2": "Charm 2",
    咒符2: "Charm 2",
    "咒符 2": "Charm 2",
    护符3: "Charm 3",
    "护符 3": "Charm 3",
    咒符3: "Charm 3",
    "咒符 3": "Charm 3",
  };
  for (const [k, v] of Object.entries(aliases)) {
    map.set(k, v);
  }
  return map;
}

const POE2_SLOT_LOOKUP = buildSlotLookup();

export function resolvePoe2SlotName(rawSlot: string): string | null {
  const trimmed = rawSlot.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const norm = trimmed
    .toLowerCase()
    .replaceAll("-", " ")
    .replaceAll("_", " ")
    .replace(/\s+/g, " ")
    .trim();
  const hit = POE2_SLOT_LOOKUP.get(norm) ?? POE2_SLOT_LOOKUP.get(norm.replaceAll(" ", ""));
  if (hit !== undefined) {
    return hit;
  }
  const jm = PASSIVE_JEWEL_SLOT_RE.exec(norm);
  if (jm !== null && jm[1] !== undefined) {
    const id = Number.parseInt(jm[1], 10);
    if (id >= 100) {
      return `Jewel ${id}`;
    }
  }
  const em = EQUIP_JEWEL_SOCKET_RE.exec(norm);
  if (em !== null && em[1] !== undefined && em[2] !== undefined) {
    const parentRaw = em[1].trim();
    const parent =
      POE2_SLOT_LOOKUP.get(parentRaw) ?? POE2_SLOT_LOOKUP.get(parentRaw.replaceAll(" ", ""));
    if (parent !== undefined && JEWEL_SOCKET_PARENTS.has(parent)) {
      return `${parent} Jewel Socket ${em[2]}`;
    }
  }
  return null;
}

export function normalizePoe2EquipmentSlot(
  rawSlot: string | null | undefined,
  options: { readonly command?: string; readonly allowEmpty?: boolean } = {},
): string {
  const command = options.command ?? "uniques";
  const raw = (rawSlot ?? "").trim();
  if (raw.length === 0) {
    if (options.allowEmpty === true) {
      return "";
    }
    throw new AppError(
      "POE2-INVALID-SLOT",
      "InvalidSlot",
      `'${command}' requires --slot <slot> (e.g. Ring 1, Amulet, Body Armour, Flask 1, Charm 1).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const canon = resolvePoe2SlotName(raw);
  if (canon === null) {
    throw new AppError(
      "POE2-INVALID-SLOT",
      "InvalidSlot",
      `[POE2-INVALID-SLOT] Invalid PoE2 equipment slot '${echoArg(raw)}' for '${command}'. Valid slots: ${VALID_POE2_EQUIPMENT_SLOTS.join(", ")}.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: { slot: echoArg(raw), validSlots: VALID_POE2_EQUIPMENT_SLOTS },
      },
    );
  }
  return canon;
}
