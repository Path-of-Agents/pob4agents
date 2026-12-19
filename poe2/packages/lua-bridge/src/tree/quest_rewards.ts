// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  extractLuaReturnTableBody,
  luaTopLevelFields,
  splitTopLevelLuaEntries,
  stripLuaComments,
} from "@pob4agents/game-data";
import { resolveGameDir } from "../paths.js";

const LUA_OWN_FIELD_SCAN_RE =
  /(?:\[\s*(?:"([^"\\]*)"|'([^'\\]*)')\s*\]|\b([A-Za-z_][A-Za-z0-9_]*)\b)\s*=\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'|\[(=*)\[[\s\S]*?\]\6\]|(\d+(?:\.\d+)?)|\b(true|false)\b|(\{))|\[(=*)\[[\s\S]*?\]\10\]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g;
const MAX_QUEST_TABLE_DEPTH = 16;

export interface QuestRewardKeys {
  readonly booleanKeys: readonly string[];
  readonly optionKeys: readonly string[];
}

interface ParsedOwnQuestFields {
  readonly useConfig: boolean;
  readonly hasOptions: boolean;
  readonly scalars: ReadonlyMap<string, string>;
}

function unescapeLuaQuotedString(raw: string): string {
  return raw.replace(/\\([\s\S])/g, (_m, ch: string) => {
    if (ch === "n") {
      return "\n";
    }
    if (ch === "t") {
      return "\t";
    }
    if (ch === "r") {
      return "\r";
    }
    return ch;
  });
}

function parseLuaOwnQuestFields(ownFields: string): ParsedOwnQuestFields {
  const scalars = new Map<string, string>();
  let useConfig = false;
  let hasOptions = false;
  const scan = new RegExp(LUA_OWN_FIELD_SCAN_RE.source, "g");
  for (let m = scan.exec(ownFields); m !== null; m = scan.exec(ownFields)) {
    const key = m[1] ?? m[2] ?? m[3];
    if (key === undefined) {
      continue;
    }
    const strRaw = m[4] ?? m[5];
    if (strRaw !== undefined) {
      if (!scalars.has(key)) {
        scalars.set(key, unescapeLuaQuotedString(strRaw).trim());
      }
      continue;
    }
    const numRaw = m[7];
    if (numRaw !== undefined) {
      if (!scalars.has(key)) {
        scalars.set(key, numRaw.trim());
      }
      continue;
    }
    const boolRaw = m[8];
    if (boolRaw !== undefined && (key === "useConfig" || key === "UseConfig")) {
      useConfig = boolRaw === "true";
      continue;
    }
    if (m[9] === "{" && key === "Options") {
      hasOptions = true;
    }
  }
  return { useConfig, hasOptions, scalars };
}

function collectQuestRewardKeys(
  tableBody: string,
  depth: number,
  booleanKeys: string[],
  optionKeys: string[],
  seenBoolean: Set<string>,
  seenOption: Set<string>,
): void {
  if (depth > MAX_QUEST_TABLE_DEPTH) {
    return;
  }
  for (const entry of splitTopLevelLuaEntries(tableBody)) {
    const ownFields = luaTopLevelFields(entry);
    const parsed = parseLuaOwnQuestFields(ownFields);
    if (parsed.useConfig) {
      const descVal = parsed.scalars.get("Description") ?? "";
      const infoVal = parsed.scalars.get("Info") ?? "";
      const typeVal = parsed.scalars.get("Type") ?? "";
      const areaVal = parsed.scalars.get("Area") ?? "";
      const actVal = parsed.scalars.get("Act") ?? "";
      let qKey = "";
      if (descVal && areaVal && infoVal) {
        // Exact PoB2 Modules/ConfigOptions.lua:72 formula: "quest" .. Description .. Area .. Info
        qKey = `quest${descVal}${areaVal}${infoVal}`;
      } else if (actVal && typeVal && areaVal) {
        qKey = `questAct${actVal}${typeVal}${areaVal}`;
      }
      if (qKey) {
        if (parsed.hasOptions) {
          if (!seenOption.has(qKey)) {
            seenOption.add(qKey);
            optionKeys.push(qKey);
          }
        } else if (!seenBoolean.has(qKey)) {
          seenBoolean.add(qKey);
          booleanKeys.push(qKey);
        }
      }
      continue;
    }
    if (entry.includes("{")) {
      collectQuestRewardKeys(entry, depth + 1, booleanKeys, optionKeys, seenBoolean, seenOption);
    }
  }
}

export function parseQuestRewardKeysFromLua(questLuaText: string): QuestRewardKeys {
  const rawRootBody = extractLuaReturnTableBody(questLuaText, { allowBareTable: true });
  if (rawRootBody === null) {
    return { booleanKeys: [], optionKeys: [] };
  }
  const rootBody = stripLuaComments(rawRootBody);
  const booleanKeys: string[] = [];
  const optionKeys: string[] = [];
  collectQuestRewardKeys(
    rootBody,
    0,
    booleanKeys,
    optionKeys,
    new Set<string>(),
    new Set<string>(),
  );
  return { booleanKeys, optionKeys };
}

export function loadQuestKeysFromLua(engineDir: string): QuestRewardKeys | null {
  const qrPath = path.join(resolveGameDir(engineDir), "Data", "QuestRewards.lua");
  if (!fs.existsSync(qrPath)) {
    return null;
  }
  const keys = parseQuestRewardKeysFromLua(fs.readFileSync(qrPath, "utf8"));
  return keys.booleanKeys.length > 0 || keys.optionKeys.length > 0 ? keys : null;
}
