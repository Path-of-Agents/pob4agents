// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  MAX_SHARE_XML_BYTES,
  POB2_ENV_KEYS,
  parseChangelogLang,
  shareCodeToXml,
  stripUtf8Bom,
} from "@pob4agents/core";
import { validateBuildXml } from "@pob4agents/game-data";
import { getGameDataStore } from "@pob4agents/game-store";
import { sanitizeBuildPlannerFilename } from "./build_planner_gamedir.js";
import {
  assertValidInventorySlot,
  buildPlannerInventorySlotsFromXml,
} from "./build_planner_items.js";
import { buildPlannerSkillsFromXml } from "./build_planner_skills.js";
import {
  assertValidWeaponSet,
  buildPlannerPassivesFromSpecs,
  loadBundledTree10Index,
} from "./build_planner_tree.js";
import type {
  BuildPlannerDocument,
  BuildPlannerLang,
  ExportPoe2BuildOptions,
  ExportPoe2BuildResult,
} from "./build_planner_types.js";
import {
  parseBuildHeaderMeta,
  parseItemsSection,
  parseSkillsSection,
  parseTreeSpecs,
  stripXmlCommentsLinear,
} from "./build_planner_xml.js";

const POE2_ROOT_RE = /^<PathOfBuilding2(?:\s|>|\/)/i;
const DIGITS_ONLY_RE = /^\d+$/;

function normalizeBuildPlannerLang(
  rawLang: string | null | undefined,
  env: Readonly<NodeJS.ProcessEnv>,
): BuildPlannerLang {
  const candidate =
    rawLang !== undefined && rawLang !== null && rawLang.trim().length > 0
      ? rawLang
      : env[POB2_ENV_KEYS.LANG];
  if (candidate === undefined || candidate.trim().length === 0) {
    return "zh-CN";
  }
  const parsed = parseChangelogLang(candidate);
  if (parsed === null) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported --lang '${echoArg(candidate)}' for .build export (expected en, zh-CN, or zh-TW).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return parsed;
}

function hasPoe2RootElement(cleanXml: string): boolean {
  let cursor = stripUtf8Bom(cleanXml).trimStart();
  if (cursor.startsWith("<?xml")) {
    const end = cursor.indexOf("?>", 5);
    if (end >= 0) {
      cursor = cursor.slice(end + 2).trimStart();
    }
  }
  return POE2_ROOT_RE.test(cursor);
}

function deriveDefaultBuildName(
  className: string,
  ascendClassName: string,
  level: number,
  activeSpecTitle: string,
): string {
  const cleanTitle = activeSpecTitle.trim();
  const cleanClass = className.trim();
  const cleanAsc = ascendClassName.trim();
  const hasAsc = cleanAsc.length > 0 && cleanAsc.toLowerCase() !== "none";
  if (cleanClass.length > 0 && hasAsc) {
    return `${cleanClass} - ${cleanAsc} (Lv${level})`;
  }
  if (cleanClass.length > 0) {
    return `${cleanClass} (Lv${level})`;
  }
  if (cleanTitle.length > 0) {
    return cleanTitle;
  }
  return `PoE2 Build (Lv${level})`;
}

function assertFinalBuildPlannerInvariants(doc: BuildPlannerDocument): void {
  for (const passive of doc.passives ?? []) {
    const id = typeof passive === "string" ? passive : passive.id;
    if (id.trim().length === 0 || id === "?" || DIGITS_ONLY_RE.test(id.trim())) {
      throw new AppError(
        "POE2-SCHEMA-INVARIANT",
        "SchemaValidationError",
        `Invalid emitted passive stringId '${echoArg(id)}' in .build export.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (typeof passive !== "string" && passive.weapon_set !== undefined) {
      assertValidWeaponSet(passive.weapon_set);
    }
  }
  for (const slot of doc.inventory_slots ?? []) {
    assertValidInventorySlot(slot);
  }
}

/**
 * Pure-TS PoB2 `<PathOfBuilding2>` XML -> PoE2 1.0 in-game Build Planner (`.build`) JSON exporter.
 * Enforces all C6 Phase A invariants:
 * - weapon_set strictly `0..3` (`0`/omitted = shared, `1..3` = WS1..3)
 * - ALL flasks + up to 6 charms under `Flask1` (`slot_x` `0..7`, never `Charm1`/`Trinket1`)
 * - 100% passive node ID resolution via bundled `tree_1_0.lua.gz` `stringId` (fail closed on unknown IDs)
 * - omit `unique_name` by default for `zh-CN`/`zh-TW` (include for `en`)
 * - `--merge-stages` multi-`<Spec>` stage merging with `level_interval` spans
 */
export function exportPob2XmlToBuildPlanner(
  rawXml: string,
  options: ExportPoe2BuildOptions = {},
): ExportPoe2BuildResult {
  const env = options.env ?? process.env;
  const trimmed = stripUtf8Bom(rawXml).trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot export .build JSON: build XML is empty.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (Buffer.byteLength(trimmed, "utf8") > MAX_SHARE_XML_BYTES) {
    throw new AppError(
      "POE2-INPUT-TOO-LARGE",
      "InputTooLarge",
      `Cannot export .build JSON: build XML exceeds ${MAX_SHARE_XML_BYTES} byte limit.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  validateBuildXml(trimmed, { expectedGame: "poe2", sourceHint: "build_export" });
  const cleanXml = stripXmlCommentsLinear(trimmed);
  if (!hasPoe2RootElement(cleanXml)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Cannot export .build JSON: input is not valid <PathOfBuilding2> XML.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const lang = normalizeBuildPlannerLang(options.lang, env);
  const includeUniqueName = options.includeUniqueName ?? lang === "en";
  const mergeStages = options.mergeStages === true;

  const treeIndex = loadBundledTree10Index({
    assetsDir: options.assetsDir,
    treeLuaText: options.treeLuaText,
    env,
  });

  const buildMeta = parseBuildHeaderMeta(cleanXml);
  const { activeSpecIndex, specs } = parseTreeSpecs(cleanXml);
  const skillsSection = parseSkillsSection(cleanXml);
  const itemsSection = parseItemsSection(cleanXml);

  const treeResult = buildPlannerPassivesFromSpecs({
    specs,
    activeSpecIndex,
    mergeStages,
    buildMeta,
    treeIndex,
    lang,
  });

  const store =
    options.store ??
    getGameDataStore({
      assetsDir: options.assetsDir,
      env,
    });
  const catalogGems = store.getGems();

  const skillsResult = buildPlannerSkillsFromXml({
    skillsSection,
    catalogGems,
    mergeStages,
    stagePlans: treeResult.stagePlans,
  });

  const itemsResult = buildPlannerInventorySlotsFromXml({
    itemsSection,
    lang,
    includeUniqueName,
    mergeStages,
    stagePlans: treeResult.stagePlans,
  });

  const activeSpecTitle = specs[activeSpecIndex - 1]?.title ?? specs[0]?.title ?? "";
  const buildName =
    options.name?.trim() ||
    deriveDefaultBuildName(
      buildMeta.className,
      buildMeta.ascendClassName,
      buildMeta.level,
      activeSpecTitle,
    );

  const stageDesc =
    mergeStages && treeResult.stageSummaries.length > 1
      ? `Stages: ${treeResult.stageSummaries
          .map((s) => `${s.title} (Lv ${s.levelInterval[0]}-${s.levelInterval[1]})`)
          .join(" -> ")}`
      : undefined;

  const doc: BuildPlannerDocument = {
    name: buildName,
    ...(options.author?.trim() ? { author: options.author.trim() } : {}),
    ...(options.link?.trim() ? { link: options.link.trim() } : {}),
    ...(stageDesc !== undefined ? { description: stageDesc } : {}),
    ...(treeResult.ascendancyInternalId !== undefined
      ? { ascendancy: treeResult.ascendancyInternalId }
      : {}),
    ...(treeResult.passives.length > 0 ? { passives: treeResult.passives } : {}),
    ...(skillsResult.skills.length > 0 ? { skills: skillsResult.skills } : {}),
    ...(itemsResult.inventorySlots.length > 0
      ? { inventory_slots: itemsResult.inventorySlots }
      : {}),
  };

  assertFinalBuildPlannerInvariants(doc);

  const json = `${JSON.stringify(doc, null, 2)}\n`;
  const filename = sanitizeBuildPlannerFilename(buildName);
  const warnings = [...treeResult.warnings, ...skillsResult.warnings, ...itemsResult.warnings];

  return {
    build: doc,
    json,
    filename,
    lang,
    mergeStages,
    stats: {
      stageCount: Math.max(1, treeResult.stageSummaries.length),
      passiveCount: treeResult.passives.length,
      weaponSet1Nodes: treeResult.weaponSet1Nodes,
      weaponSet2Nodes: treeResult.weaponSet2Nodes,
      weaponSet3Nodes: treeResult.weaponSet3Nodes,
      skillCount: skillsResult.skills.length,
      supportCount: skillsResult.supportCount,
      inventorySlotCount: itemsResult.inventorySlots.length,
      flaskAndCharmSlotCount: itemsResult.flaskAndCharmSlotCount,
      uniqueNamesEmitted: itemsResult.uniqueNamesEmitted,
      uniqueNamesOmittedForLocale: itemsResult.uniqueNamesOmittedForLocale,
      treeNodeIndexSize: treeIndex.nodesById.size,
      ...(mergeStages && treeResult.stageSummaries.length > 0
        ? { stages: treeResult.stageSummaries }
        : {}),
      ...(treeResult.parallelVariants !== undefined
        ? { parallelVariants: treeResult.parallelVariants }
        : {}),
    },
    warnings,
  };
}

/**
 * Convenience wrapper decoding a PoB2 share code directly to a PoE2 1.0 `.build` JSON document.
 */
export function exportPob2CodeToBuildPlanner(
  rawCode: string,
  options: ExportPoe2BuildOptions = {},
): ExportPoe2BuildResult {
  const xml = shareCodeToXml(rawCode.trim(), { maxBytes: MAX_SHARE_XML_BYTES });
  return exportPob2XmlToBuildPlanner(xml, options);
}
