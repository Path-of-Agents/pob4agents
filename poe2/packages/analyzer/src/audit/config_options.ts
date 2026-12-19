// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { isRecord, readOptionalBoolean, readStringOr, stripPobColorCodes } from "@pob4agents/core";
import {
  extractLuaTableBody,
  luaTopLevelFields,
  matchingBraceEnd,
  splitTopLevelLuaEntries,
  stripLuaComments,
} from "@pob4agents/game-data";
import { resolveGameDir } from "@pob4agents/lua-bridge";
import { readRecordArray } from "../worker_adapter.js";
import type { NativeConfigOptionMeta } from "./config_options_aliases.js";

export {
  matchRedTextToNativeConfigHints,
  type NativeConfigOptionMeta,
} from "./config_options_aliases.js";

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
