// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  escapeRegExp,
  extractLuaTableBody,
  isRecord,
  luaTopLevelFields,
  matchingBraceEnd,
  readOptionalBoolean,
  readStringOr,
  splitTopLevelLuaEntries,
  stripLuaComments,
  stripPobColorCodes,
} from "@pob4agents/core";
import { resolveGameDir } from "@pob4agents/lua-bridge";
import type { RedTextModEntry, RedTextNativeConfigHint } from "@pob4agents/schema";
import { readRecordArray } from "../worker_adapter.js";

export interface NativeConfigOptionMeta {
  readonly var: string;
  readonly type: string;
  readonly label: string;
  readonly tooltip?: string | undefined;
  readonly conditions: readonly string[];
  readonly skills: readonly string[];
  readonly nodes: readonly string[];
  readonly flags: readonly string[];
  readonly mults: readonly string[];
}

export interface LoadConfigOptionsParams {
  readonly engineDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

interface CachedConfigOptionsEntry {
  readonly mtimeMs: number;
  readonly size: number;
  readonly options: readonly NativeConfigOptionMeta[];
}

const configOptionsFileCache = new Map<string, CachedConfigOptionsEntry>();
const LUA_FN_SCAN_RE =
  /\[(=*)\[[\s\S]*?\]\1\]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\b(?:function|if|do|end)\b/g;
const LEADING_TAGS_RE = /^(?:\{[^{}]*\}\s*)+/;

const GENERIC_PHRASE_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "attack",
  "be",
  "been",
  "boss",
  "by",
  "can",
  "cast",
  "chaos",
  "cold",
  "condition",
  "crit",
  "critical",
  "damage",
  "do",
  "does",
  "effect",
  "enemies",
  "enemy",
  "energy",
  "fire",
  "for",
  "from",
  "full",
  "gain",
  "has",
  "have",
  "hit",
  "in",
  "is",
  "kill",
  "killed",
  "life",
  "lightning",
  "low",
  "mana",
  "max",
  "maximum",
  "minion",
  "minions",
  "more",
  "moving",
  "nearby",
  "of",
  "on",
  "or",
  "physical",
  "player",
  "presence",
  "recently",
  "shield",
  "skill",
  "skills",
  "spell",
  "stationary",
  "target",
  "the",
  "to",
  "totem",
  "used",
  "uses",
  "with",
  "you",
  "your",
]);

function unescapeLuaLiteral(raw: string): string {
  return raw
    .replaceAll("\\n", "\n")
    .replaceAll("\\t", " ")
    .replaceAll('\\"', '"')
    .replaceAll("\\\\", "\\");
}

function cleanConfigText(raw: string): string {
  return stripPobColorCodes(unescapeLuaLiteral(raw)).replace(/\s+/g, " ").trim();
}

function matchTopLevelStringField(header: string, field: string): string | undefined {
  const re = new RegExp(`\\b${field}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const m = re.exec(header);
  return m?.[1] !== undefined ? cleanConfigText(m[1]) : undefined;
}

function matchStringOrListField(header: string, field: string): string[] {
  const singleRe = new RegExp(`\\b${field}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const single = singleRe.exec(header);
  if (single?.[1] !== undefined) {
    const val = cleanConfigText(single[1]);
    return val.length > 0 ? [val] : [];
  }
  const listRe = new RegExp(`\\b${field}\\s*=\\s*\\{`);
  const listMatch = listRe.exec(header);
  if (listMatch === null) {
    return [];
  }
  const openIdx = listMatch.index + listMatch[0].length - 1;
  const closeIdx = matchingBraceEnd(header, openIdx);
  if (closeIdx <= openIdx) {
    return [];
  }
  const inner = header.slice(openIdx + 1, closeIdx);
  const out: string[] = [];
  const strRe = /"((?:[^"\\]|\\.)+)"/g;
  let m = strRe.exec(inner);
  while (m !== null) {
    if (m[1] !== undefined) {
      const val = cleanConfigText(m[1]);
      if (val.length > 0) {
        out.push(val);
      }
    }
    m = strRe.exec(inner);
  }
  return out;
}

function extractConfigOptionsTableBody(source: string): string {
  const byVar = extractLuaTableBody(source, "configSettings");
  if (byVar !== null) {
    return byVar;
  }
  const retMatch = /\breturn\s*\{/.exec(source);
  if (retMatch !== null) {
    const openIdx = retMatch.index + retMatch[0].length - 1;
    const closeIdx = matchingBraceEnd(source, openIdx);
    if (closeIdx > openIdx) {
      return source.slice(openIdx + 1, closeIdx);
    }
  }
  return source;
}

function stripLuaFunctionBodies(commentFree: string): string {
  const scan = new RegExp(LUA_FN_SCAN_RE.source, "g");
  let out = "";
  let copyFrom = 0;
  let fnDepth = 0;
  for (let m = scan.exec(commentFree); m !== null; m = scan.exec(commentFree)) {
    const tok = m[0];
    if (tok === "function") {
      if (fnDepth === 0) {
        out += `${commentFree.slice(copyFrom, m.index)}nil`;
      }
      fnDepth += 1;
    } else if (fnDepth > 0 && (tok === "if" || tok === "do")) {
      fnDepth += 1;
    } else if (fnDepth > 0 && tok === "end") {
      fnDepth -= 1;
      if (fnDepth === 0) {
        copyFrom = m.index + tok.length;
      }
    }
  }
  return fnDepth === 0 ? out + commentFree.slice(copyFrom) : out;
}

/**
 * Pure parser for PoB2 `Modules/ConfigOptions.lua`.
 * Strips Lua comments and `function ... end` bodies so all top-level entry metadata is
 * preserved regardless of field order (including fields placed after `apply = function(...)`).
 */
export function parseConfigOptionsLuaText(source: string): NativeConfigOptionMeta[] {
  const out: NativeConfigOptionMeta[] = [];
  const seen = new Set<string>();
  const cleanSource = stripLuaComments(source);
  const tableBody = extractConfigOptionsTableBody(cleanSource);

  for (const block of splitTopLevelLuaEntries(tableBody)) {
    const cleanBlock = stripLuaFunctionBodies(block);
    const topFields = luaTopLevelFields(cleanBlock);
    const varName = matchTopLevelStringField(topFields, "var")?.trim() ?? "";
    if (varName.length === 0 || seen.has(varName)) {
      continue;
    }

    const optType = matchTopLevelStringField(topFields, "type") ?? "check";
    const label = matchTopLevelStringField(topFields, "label") ?? varName;
    const tooltip = matchTopLevelStringField(topFields, "tooltip");
    const conditions = [
      ...matchStringOrListField(cleanBlock, "ifCond"),
      ...matchStringOrListField(cleanBlock, "ifEnemyCond"),
      ...matchStringOrListField(cleanBlock, "ifMinionCond"),
    ];
    const flags = [
      ...matchStringOrListField(cleanBlock, "ifFlag"),
      ...matchStringOrListField(cleanBlock, "ifEnemyFlag"),
    ];
    const skills = matchStringOrListField(cleanBlock, "ifSkill");
    const nodes = matchStringOrListField(cleanBlock, "ifNode");
    const mults = matchStringOrListField(cleanBlock, "ifMult");

    seen.add(varName);
    out.push({
      var: varName,
      type: optType,
      label,
      ...(tooltip !== undefined && tooltip.length > 0 ? { tooltip } : {}),
      conditions,
      skills,
      nodes,
      flags,
      mults,
    });
  }

  return out;
}

export function resolveConfigOptionsLuaPath(options: LoadConfigOptionsParams = {}): string | null {
  const env = options.env ?? process.env;
  const candidates: string[] = [];

  const engineDir = options.engineDir?.trim() || env.POB2_ENGINE_DIR?.trim() || "";
  if (engineDir.length > 0) {
    candidates.push(path.join(resolveGameDir(engineDir), "Modules", "ConfigOptions.lua"));
  }

  const dataDir = options.dataDir?.trim() || env.POB2_DATA_DIR?.trim() || "";
  if (dataDir.length > 0) {
    const resolvedData = path.resolve(dataDir);
    candidates.push(path.join(path.dirname(resolvedData), "Modules", "ConfigOptions.lua"));
    candidates.push(path.join(resolvedData, "Modules", "ConfigOptions.lua"));
  }

  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        return cand;
      }
    } catch {
      // Ignore unreadable candidates and continue graceful fallback.
    }
  }
  return null;
}

export function loadConfigOptionsFromEngine(
  options: LoadConfigOptionsParams = {},
): readonly NativeConfigOptionMeta[] {
  const filePath = resolveConfigOptionsLuaPath(options);
  if (filePath === null) {
    return [];
  }
  try {
    const stat = fs.statSync(filePath);
    const cached = configOptionsFileCache.get(filePath);
    if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.options;
    }
    const parsed = parseConfigOptionsLuaText(fs.readFileSync(filePath, "utf8"));
    configOptionsFileCache.set(filePath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      options: parsed,
    });
    return parsed;
  } catch {
    return [];
  }
}

export function extractConfigOptionsFromSections(
  sections: readonly Readonly<Record<string, unknown>>[],
): {
  readonly options: readonly NativeConfigOptionMeta[];
  readonly visibleByVar: ReadonlyMap<string, boolean>;
} {
  const options: NativeConfigOptionMeta[] = [];
  const visibleByVar = new Map<string, boolean>();
  const seen = new Set<string>();

  for (const sec of sections) {
    for (const item of readRecordArray(sec, "items")) {
      const varName = readStringOr(item, "var").trim();
      if (varName.length === 0) {
        continue;
      }
      const visible = readOptionalBoolean(item, "visible");
      if (visible !== undefined) {
        visibleByVar.set(varName, visible);
      }
      if (seen.has(varName)) {
        continue;
      }
      seen.add(varName);
      const label = cleanConfigText(readStringOr(item, "label") || varName);
      const tooltipRaw = readStringOr(item, "tooltip").trim();
      options.push({
        var: varName,
        type: readStringOr(item, "type") || "check",
        label,
        ...(tooltipRaw.length > 0 ? { tooltip: cleanConfigText(tooltipRaw) } : {}),
        conditions: [],
        skills: [],
        nodes: [],
        flags: [],
        mults: [],
      });
    }
  }

  return { options, visibleByVar };
}

interface PhrasingBridgeRule {
  readonly pattern: RegExp;
  readonly vars: readonly string[];
  readonly requirePresence?: RegExp | undefined;
}

/**
 * Verified phrasing bridges for PoE2 mechanics whose red-text wording differs slightly
 * from the ConfigOptions.lua label/condition identifier (e.g. "Reveal Weaknesses" on
 * Predatory Instinct -> `conditionEnemyHasOpenWeakness`). Every target `var` is strictly
 * validated against the loaded `ConfigOptions.lua` catalog before emission.
 */
const VERIFIED_PHRASING_BRIDGES: readonly PhrasingBridgeRule[] = [
  {
    pattern: /\b(?:reveal\s+weakness(?:es)?|open\s+weakness(?:es)?)\b/i,
    vars: ["conditionEnemyHasOpenWeakness"],
  },
  {
    pattern: /\bopen\s+weakness(?:es)?\b/i,
    requirePresence: /\b(?:presence|nearby)\b/i,
    vars: ["conditionOpenWeaknessEnemyPresence"],
  },
  {
    pattern: /\bcritical\s+weakness\b/i,
    vars: ["conditionEnemyCriticalWeakness"],
  },
  {
    pattern: /\b(?:armour\s+break|broken\s+armour|fully\s+broken)\b/i,
    vars: ["conditionEnemyArmourBroken"],
  },
  {
    pattern: /\bheavy\s+stun(?:ned|ning|s)?\b/i,
    vars: ["conditionEnemyHeavyStunned"],
  },
  {
    pattern: /\bparr(?:y|ied|ying)\b/i,
    vars: ["parryActive", "conditionParriedRecently"],
  },
  {
    pattern: /\bdodge\s+roll(?:ed|ing|s)?\b/i,
    vars: ["conditionInDodgeRoll", "conditionDodgeRolledRecently"],
  },
  {
    pattern: /\bconsecrated\s+ground\b/i,
    vars: ["conditionOnConsecratedGround", "conditionEnemyOnConsecratedGround"],
  },
  {
    pattern: /\bcovered\s+in\s+ash\b/i,
    vars: ["conditionEnemyCoveredInAsh"],
  },
  {
    pattern: /\bcovered\s+in\s+frost\b/i,
    vars: ["conditionEnemyCoveredInFrost"],
  },
  {
    pattern: /\bunnerve[ds]?\b/i,
    vars: ["conditionEnemyUnnerved"],
  },
  {
    pattern: /\bunravelling\b/i,
    vars: ["conditionUnravelling"],
  },
  {
    pattern: /\beldritch\s+empowerment\b/i,
    vars: ["eldritchEmpowermentSacrifice"],
  },
  {
    pattern: /\bunwilling\s+offering\b/i,
    vars: ["unwillingOfferingPower"],
  },
  {
    pattern: /\beverlasting\s+sacrifice\b/i,
    vars: ["EverlastingSacrifice"],
  },
  {
    pattern: /\bscavenged\s+plating\b/i,
    vars: ["scavengedPlatingStacks"],
  },
  {
    pattern: /\bwarcry\s+power\b/i,
    vars: ["multiplierWarcryPower"],
  },
  {
    pattern: /\bunbound\s+avatar\b|\bare\s+you\s+unbound\b|\bwhile\s+unbound\b/i,
    vars: ["Unbound"],
  },
  {
    pattern:
      /\b(?:combo\s+stacks?|consume(?:s|d)?\s+(?:all\s+)?combo|at\s+maximum\s+combo|per\s+combo)\b/i,
    vars: ["multiplierCombo"],
  },
  {
    pattern:
      /\b(?:infusion\s+consumed|consume(?:s|d)?\s+(?:an?\s+)?(?:cold|fire|lightning|elemental)?\s*infusion)\b/i,
    vars: ["conditionInfusionConsumedRecently"],
  },
];

function splitCamelToPhrase(token: string): string {
  const stripped = token
    .replace(/^Condition:/i, "")
    .replace(/^(?:Can|Has|Uses|Apply|Is|EnemyHas|Condition)/, "");
  return stripped
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isDistinctivePhrase(phrase: string): boolean {
  const words = phrase
    .toLowerCase()
    .split(/[^a-z0-9']+/)
    .filter((w) => w.length > 1);
  if (words.length === 0) {
    return false;
  }
  const meaningful = words.filter((w) => !GENERIC_PHRASE_WORDS.has(w));
  if (meaningful.length >= 2) {
    return true;
  }
  return words.length === 1 && meaningful.length === 1 && (meaningful[0]?.length ?? 0) >= 9;
}

function containsWholePhrase(haystackLower: string, phrase: string): boolean {
  const norm = phrase.trim().toLowerCase();
  if (norm.length < 4 || !haystackLower.includes(norm)) {
    return false;
  }
  const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(norm)}(?![a-z0-9])`, "i");
  return re.test(haystackLower);
}

function buildConfigHintNote(meta: NativeConfigOptionMeta, visible: boolean | undefined): string {
  const visTag = visible === true ? "（当前构筑已在 Configuration 中显示该开关）" : "";
  return `PoB2 ConfigOptions.lua 已有原生条件开关 \`${meta.var}\`（${meta.label}），可直接在 Configuration 中配置模拟，非完全无解红字${visTag}。`;
}

export function matchRedTextToNativeConfigHints(
  entry: Pick<RedTextModEntry, "kind" | "sourceKind" | "sourceName" | "line" | "lines">,
  catalog: readonly NativeConfigOptionMeta[],
  visibleByVar?: ReadonlyMap<string, boolean>,
): readonly RedTextNativeConfigHint[] {
  if (
    catalog.length === 0 ||
    entry.kind === "invalid_custom_mod" ||
    entry.kind === "untranslated_item"
  ) {
    return [];
  }

  const byVar = new Map<string, NativeConfigOptionMeta>();
  for (const opt of catalog) {
    byVar.set(opt.var, opt);
  }

  const allLines = entry.lines !== undefined && entry.lines.length > 0 ? entry.lines : [entry.line];
  const cleanedLines = allLines.map((ln) => ln.trim().replace(LEADING_TAGS_RE, "").trim());
  const sourceShort = entry.sourceName.includes(":")
    ? entry.sourceName.split(":").slice(1).join(":").trim() || entry.sourceName
    : entry.sourceName;
  const searchText = `${sourceShort}\n${cleanedLines.join("\n")}`;
  const searchLower = searchText.toLowerCase();
  const sourceLower = sourceShort.toLowerCase();

  const matchedVars = new Map<string, number>();
  const addMatch = (varName: string, score: number): void => {
    if (!byVar.has(varName)) {
      return;
    }
    const prev = matchedVars.get(varName) ?? 0;
    if (score > prev) {
      matchedVars.set(varName, score);
    }
  };

  // 1. Verified phrasing bridges (strictly gated by presence in parsed ConfigOptions.lua)
  for (const bridge of VERIFIED_PHRASING_BRIDGES) {
    if (!bridge.pattern.test(searchText)) {
      continue;
    }
    if (bridge.requirePresence !== undefined && !bridge.requirePresence.test(searchText)) {
      continue;
    }
    for (const v of bridge.vars) {
      addMatch(v, visibleByVar?.get(v) === true ? 120 : 100);
    }
  }

  // 2. Dynamic anchor discovery directly from parsed ConfigOptions.lua (1.0 forward-compatible)
  for (const opt of catalog) {
    const isVisible = visibleByVar?.get(opt.var) === true;
    for (const nodeName of opt.nodes) {
      if (nodeName.length >= 4 && containsWholePhrase(sourceLower, nodeName)) {
        addMatch(opt.var, isVisible ? 130 : 110);
      }
    }
    for (const skillName of opt.skills) {
      if (
        entry.sourceKind === "skill_loop" &&
        skillName.length >= 4 &&
        containsWholePhrase(sourceLower, skillName)
      ) {
        addMatch(opt.var, isVisible ? 125 : 105);
      }
    }
    for (const rawAnchor of [...opt.flags, ...opt.conditions, ...opt.mults]) {
      const phrase = splitCamelToPhrase(rawAnchor);
      if (isDistinctivePhrase(phrase) && containsWholePhrase(searchLower, phrase)) {
        addMatch(opt.var, isVisible ? 95 : 80);
      }
    }
  }

  if (matchedVars.size === 0) {
    return [];
  }

  const ranked = [...matchedVars.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3);

  const hints: RedTextNativeConfigHint[] = [];
  for (const [varName] of ranked) {
    const meta = byVar.get(varName);
    if (meta === undefined) {
      continue;
    }
    hints.push({
      var: meta.var,
      label: meta.label,
      type: meta.type,
      note: buildConfigHintNote(meta, visibleByVar?.get(meta.var)),
    });
  }
  return hints;
}

export function resolveEffectiveConfigCatalog(options: {
  readonly configOptions?: readonly NativeConfigOptionMeta[] | undefined;
  readonly configSections?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly engineDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}): {
  readonly catalog: readonly NativeConfigOptionMeta[];
  readonly visibleByVar: ReadonlyMap<string, boolean>;
} {
  const fromSections =
    options.configSections !== undefined && options.configSections.length > 0
      ? extractConfigOptionsFromSections(options.configSections)
      : { options: [], visibleByVar: new Map<string, boolean>() };

  if (options.configOptions !== undefined && options.configOptions.length > 0) {
    return { catalog: options.configOptions, visibleByVar: fromSections.visibleByVar };
  }

  const fromLua = loadConfigOptionsFromEngine({
    engineDir: options.engineDir,
    dataDir: options.dataDir,
    env: options.env,
  });
  if (fromLua.length > 0) {
    return { catalog: fromLua, visibleByVar: fromSections.visibleByVar };
  }

  return { catalog: fromSections.options, visibleByVar: fromSections.visibleByVar };
}

export function isConfigSectionArray(
  raw: unknown,
): raw is readonly Readonly<Record<string, unknown>>[] {
  return Array.isArray(raw) && raw.every((el) => isRecord(el));
}
