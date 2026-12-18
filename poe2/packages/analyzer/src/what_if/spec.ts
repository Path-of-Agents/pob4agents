// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  isRecord,
  normalizePoe2EquipmentSlot,
  ownValue,
} from "@pob4agents/core";

import { makeNoOpError } from "../worker_adapter.js";
import type { WhatIfTreeReplaceSpec } from "./tree_replace.js";

export type { WhatIfTreeReplaceSpec };

export interface WhatIfModEdit {
  readonly target?: "item" | "custom_mods" | undefined;
  readonly slot?: string | undefined;
  readonly match: string;
  readonly replace?: string | undefined;
  readonly remove?: boolean | undefined;
}

export interface WhatIfMutationSpec {
  readonly apply?: boolean | undefined;
  readonly level?: number | undefined;
  readonly slot?: string | undefined;
  readonly itemText?: string | undefined;
  readonly unequipSlot?: string | undefined;
  readonly weaponSwap?: boolean | undefined;
  readonly allocMode?: number | undefined;
  readonly treeNode?: number | undefined;
  readonly addNodes?: readonly number[] | undefined;
  readonly removeNodes?: readonly number[] | undefined;
  readonly treeReplace?: WhatIfTreeReplaceSpec | undefined;
  readonly treeAction?: "add" | "remove" | undefined;
  readonly anointPreview?: boolean | undefined;
  readonly attributeNode?: number | undefined;
  readonly attribute?: string | number | undefined;
  readonly gemGroup?: number | undefined;
  readonly gemIndex?: number | undefined;
  readonly gemLevel?: number | undefined;
  readonly gemQuality?: number | undefined;
  readonly gemEnabled?: boolean | undefined;
  readonly set1?: boolean | undefined;
  readonly set2?: boolean | undefined;
  readonly set3?: boolean | undefined;
  readonly mainSocketGroup?: number | undefined;
  readonly mainActiveSkill?: number | undefined;
  readonly configKey?: string | undefined;
  readonly configValue?: unknown;
  readonly configVars?: Readonly<Record<string, unknown>> | undefined;
  readonly customMods?: string | undefined;
  readonly modEdits?: readonly WhatIfModEdit[] | undefined;
  readonly ops?: readonly WhatIfMutationSpec[] | undefined;
  readonly variants?: readonly WhatIfMutationSpec[] | undefined;
}

export function parseConfigValue(raw: unknown): unknown {
  if (typeof raw !== "string") {
    return raw;
  }
  const low = raw.trim().toLowerCase();
  if (low === "true") return true;
  if (low === "false") return false;
  if (/^-?\d+$/.test(raw.trim())) {
    return Number.parseInt(raw.trim(), 10);
  }
  if (/^-?\d+\.\d+$/.test(raw.trim())) {
    return Number.parseFloat(raw.trim());
  }
  return raw;
}

const FLAT_KEY_MAP: Readonly<Record<string, string>> = {
  apply: "apply",
  level: "level",
  slot: "slot",
  item_text: "itemText",
  itemText: "itemText",
  unequip: "unequipSlot",
  unequip_slot: "unequipSlot",
  unequipSlot: "unequipSlot",
  weapon_swap: "weaponSwap",
  weaponSwap: "weaponSwap",
  alloc_mode: "allocMode",
  allocMode: "allocMode",
  tree_node: "treeNode",
  treeNode: "treeNode",
  node: "treeNode",
  add_nodes: "addNodes",
  addNodes: "addNodes",
  add: "addNodes",
  remove_nodes: "removeNodes",
  removeNodes: "removeNodes",
  remove: "removeNodes",
  replace: "treeReplace",
  tree_replace: "treeReplace",
  treeReplace: "treeReplace",
  tree_action: "treeAction",
  treeAction: "treeAction",
  anoint_preview: "anointPreview",
  anointPreview: "anointPreview",
  isolated_node: "anointPreview",
  isolatedNode: "anointPreview",
  attribute_node: "attributeNode",
  attributeNode: "attributeNode",
  attribute: "attribute",
  gem_group: "gemGroup",
  gemGroup: "gemGroup",
  gem_index: "gemIndex",
  gemIndex: "gemIndex",
  gem_level: "gemLevel",
  gemLevel: "gemLevel",
  gem_quality: "gemQuality",
  gemQuality: "gemQuality",
  gem_enabled: "gemEnabled",
  gemEnabled: "gemEnabled",
  set1: "set1",
  set2: "set2",
  set3: "set3",
  main_socket_group: "mainSocketGroup",
  mainSocketGroup: "mainSocketGroup",
  main_active_skill: "mainActiveSkill",
  mainActiveSkill: "mainActiveSkill",
  main_skill: "mainActiveSkill",
  mainSkill: "mainActiveSkill",
  config_key: "configKey",
  configKey: "configKey",
  config_value: "configValue",
  configValue: "configValue",
  config_vars: "configVars",
  configVars: "configVars",
  custom_mods: "customMods",
  customMods: "customMods",
  mod_edits: "modEdits",
  modEdits: "modEdits",
  ops: "ops",
  variants: "variants",
};

const EQUIP_KEYS: ReadonlySet<string> = new Set([
  "slot",
  "item_text",
  "itemText",
  "unequip",
  "unequip_slot",
  "unequipSlot",
  "weapon_swap",
  "weaponSwap",
  "mod_edits",
  "modEdits",
]);

const TREE_KEYS: ReadonlySet<string> = new Set([
  "tree_node",
  "treeNode",
  "node",
  "add_nodes",
  "addNodes",
  "add",
  "remove_nodes",
  "removeNodes",
  "remove",
  "replace",
  "tree_replace",
  "treeReplace",
  "tree_action",
  "treeAction",
  "alloc_mode",
  "allocMode",
  "anoint_preview",
  "anointPreview",
  "isolated_node",
  "isolatedNode",
  "attribute_node",
  "attributeNode",
  "attribute",
]);

const SKILL_KEYS: ReadonlySet<string> = new Set([
  "gem_group",
  "gemGroup",
  "group",
  "gem_index",
  "gemIndex",
  "index",
  "gem_level",
  "gemLevel",
  "level",
  "gem_quality",
  "gemQuality",
  "quality",
  "gem_enabled",
  "gemEnabled",
  "enabled",
  "set1",
  "set2",
  "set3",
  "main_socket_group",
  "mainSocketGroup",
  "main_active_skill",
  "mainActiveSkill",
  "main_skill",
  "mainSkill",
]);

function invalidArgs(message: string): AppError {
  return new AppError("POE2-INVALID-ARGS", "InvalidArgs", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
  });
}

function rejectUnknownKeys(domain: string, badKeys: readonly string[]): never {
  throw invalidArgs(
    `Unknown \`${domain}\` what-if spec key(s): ${[...badKeys].sort().join(", ")}.`,
  );
}

function parseModEdits(raw: unknown): WhatIfModEdit[] {
  if (!Array.isArray(raw)) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "`modEdits` must be an array.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  if (raw.length === 0) {
    throw makeNoOpError("`modEdits` array is empty; no mutation specified (POE2-NO-OP).");
  }
  const out: WhatIfModEdit[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.match !== "string" || item.match.trim().length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Each `modEdits` entry requires a non-empty string `match`.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const slotRaw = typeof item.slot === "string" ? item.slot.trim() : undefined;
    const slot =
      slotRaw && slotRaw.length > 0
        ? normalizePoe2EquipmentSlot(slotRaw, { command: "what-if" })
        : undefined;
    const target =
      item.target === "item" || item.target === "custom_mods" ? item.target : undefined;
    out.push({
      ...(target !== undefined ? { target } : {}),
      ...(slot !== undefined ? { slot } : {}),
      match: item.match,
      ...(typeof item.replace === "string" ? { replace: item.replace } : {}),
      ...(typeof item.remove === "boolean" ? { remove: item.remove } : {}),
    });
  }
  return out;
}

const FORBIDDEN_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function setSafeConfigVar(target: Record<string, unknown>, key: string, value: unknown): void {
  if (FORBIDDEN_CONFIG_KEYS.has(key)) {
    throw invalidArgs(`Forbidden prototype key '${key}' in what-if configVars.`);
  }
  target[key] = parseConfigValue(value);
}

function mergeNestedDomains(raw: Readonly<Record<string, unknown>>): {
  readonly flat: Record<string, unknown>;
  readonly configVars: Record<string, unknown>;
} {
  const flat: Record<string, unknown> = {};
  const configVars: Record<string, unknown> = Object.create(null);

  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    if (k === "config") {
      if (!isRecord(v)) throw invalidArgs("`config` section must be an object.");
      for (const [ck, cv] of Object.entries(v)) {
        if (ck === "level") flat.level = cv;
        else if (ck === "custom_mods" || ck === "customMods") flat.customMods = cv;
        else if (ck === "config_key" || ck === "configKey" || ck === "key") flat.configKey = cv;
        else if (ck === "config_value" || ck === "configValue" || ck === "value") {
          flat.configValue = parseConfigValue(cv);
        } else {
          setSafeConfigVar(configVars, ck, cv);
        }
      }
    } else if (k === "equip") {
      if (!isRecord(v)) throw invalidArgs("`equip` section must be an object.");
      const bad = Object.keys(v).filter((ek) => !EQUIP_KEYS.has(ek));
      if (bad.length > 0) rejectUnknownKeys("equip", bad);
      for (const [ek, ev] of Object.entries(v)) {
        if ((ek === "unequip" || ek === "unequip_slot" || ek === "unequipSlot") && ev === true) {
          if (typeof v.slot === "string" && v.slot.trim().length > 0) {
            flat.unequipSlot = v.slot;
          } else {
            throw invalidArgs("`equip.unequip: true` requires `equip.slot`.");
          }
        } else if (ev !== undefined && ev !== null) {
          const mapped = ownValue(FLAT_KEY_MAP, ek);
          if (mapped !== undefined) flat[mapped] = ev;
        }
      }
      if (flat.unequipSlot !== undefined && flat.slot === flat.unequipSlot && !flat.itemText) {
        delete flat.slot;
      }
    } else if (k === "tree") {
      if (!isRecord(v)) throw invalidArgs("`tree` section must be an object.");
      const bad = Object.keys(v).filter((tk) => !TREE_KEYS.has(tk));
      if (bad.length > 0) rejectUnknownKeys("tree", bad);
      for (const [tk, tv] of Object.entries(v)) {
        const mapped = ownValue(FLAT_KEY_MAP, tk);
        if (mapped !== undefined && tv !== undefined && tv !== null) flat[mapped] = tv;
      }
    } else if (k === "skill") {
      if (!isRecord(v)) throw invalidArgs("`skill` section must be an object.");
      const bad = Object.keys(v).filter((sk) => !SKILL_KEYS.has(sk));
      if (bad.length > 0) rejectUnknownKeys("skill", bad);
      const skillMap: Readonly<Record<string, string>> = {
        group: "gemGroup",
        index: "gemIndex",
        level: "gemLevel",
        quality: "gemQuality",
        enabled: "gemEnabled",
      };
      for (const [sk, sv] of Object.entries(v)) {
        const mapped = ownValue(skillMap, sk) ?? ownValue(FLAT_KEY_MAP, sk);
        if (mapped !== undefined && sv !== undefined && sv !== null) flat[mapped] = sv;
      }
    } else {
      const mapped = ownValue(FLAT_KEY_MAP, k);
      if (mapped === undefined) rejectUnknownKeys("what-if", [k]);
      flat[mapped] = v;
    }
  }
  return { flat, configVars };
}

function readOptNum(rec: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const v = rec[key];
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === "string" && /^[+-]?\d+$/.test(v.trim())) return Number.parseInt(v.trim(), 10);
  return undefined;
}

function parseNodeIdList(raw: unknown, fieldName: string): number[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const tokens: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      : [raw];
  if (tokens.length === 0) {
    throw makeNoOpError(`Empty \`${fieldName}\` array provided to \`what-if\` (POE2-NO-OP).`);
  }
  const out: number[] = [];
  for (const tok of tokens) {
    let parsed: number | undefined;
    if (typeof tok === "number" && Number.isFinite(tok)) {
      parsed = Math.abs(Math.trunc(tok));
    } else if (typeof tok === "string" && /^[+-]?\d+$/.test(tok.trim())) {
      parsed = Math.abs(Number.parseInt(tok.trim(), 10));
    }
    if (parsed === undefined || parsed <= 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid passive node ID ${JSON.stringify(tok)} in \`${fieldName}\`.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (!out.includes(parsed)) {
      out.push(parsed);
    }
  }
  return out;
}

function readTreeAction(raw: unknown): "add" | "remove" | undefined {
  if (typeof raw !== "string") return undefined;
  const low = raw.trim().toLowerCase();
  if (low === "add" || low === "alloc" || low === "allocate") return "add";
  if (low === "remove" || low === "dealloc" || low === "deallocate") return "remove";
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Invalid \`treeAction\` ${JSON.stringify(raw)}; expected 'add' or 'remove'.`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function readPositiveIntField(
  rec: Readonly<Record<string, unknown>>,
  key: string,
): number | undefined {
  const v = rec[key];
  if (v === undefined || v === null) {
    return undefined;
  }
  let parsed: number | undefined;
  if (typeof v === "number" && Number.isSafeInteger(v)) {
    parsed = v;
  } else if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    if (Number.isSafeInteger(n)) {
      parsed = n;
    }
  }
  if (parsed === undefined || parsed < 1) {
    throw invalidArgs(
      `Invalid \`${key}\` ${JSON.stringify(v)}; expected a positive 1-based integer (>= 1).`,
    );
  }
  return parsed;
}

function readOptBool(rec: Readonly<Record<string, unknown>>, key: string): boolean | undefined {
  const v = rec[key];
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const low = v.trim().toLowerCase();
    if (low === "true") return true;
    if (low === "false") return false;
  }
  return undefined;
}

function readStrictOptBool(
  rec: Readonly<Record<string, unknown>>,
  key: string,
): boolean | undefined {
  const v = rec[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const low = v.trim().toLowerCase();
    if (low === "true" || low === "1" || low === "yes") return true;
    if (low === "false" || low === "0" || low === "no") return false;
  }
  throw invalidArgs(
    `Invalid \`${key}\` ${JSON.stringify(v)}; expected true|false (or 1|0|yes|no).`,
  );
}

function parseTreeReplaceSpec(raw: unknown): WhatIfTreeReplaceSpec {
  if (!isRecord(raw)) {
    throw invalidArgs(
      "`tree.replace` must be an object with `shared` (and optional `ws1`/`ws2`/`ws3`).",
    );
  }
  const allowed = new Set(["shared", "ws1", "ws2", "ws3"]);
  const bad = Object.keys(raw).filter((k) => !allowed.has(k));
  if (bad.length > 0) rejectUnknownKeys("tree.replace", bad);
  const shared = parseNodeIdList(raw.shared, "tree.replace.shared");
  if (shared === undefined || shared.length === 0) {
    throw invalidArgs("`tree.replace.shared` requires a non-empty list of positive node IDs.");
  }
  const optList = (val: unknown, name: string): number[] | undefined => {
    if (val === undefined || val === null) return undefined;
    if (Array.isArray(val) && val.length === 0) return [];
    return parseNodeIdList(val, name);
  };
  const ws1 = optList(raw.ws1, "tree.replace.ws1");
  const ws2 = optList(raw.ws2, "tree.replace.ws2");
  const ws3 = optList(raw.ws3, "tree.replace.ws3");
  return {
    shared,
    ...(ws1 !== undefined ? { ws1 } : {}),
    ...(ws2 !== undefined ? { ws2 } : {}),
    ...(ws3 !== undefined ? { ws3 } : {}),
  };
}

export function normalizeWhatIfSpec(raw: Readonly<Record<string, unknown>>): WhatIfMutationSpec {
  const { flat, configVars } = mergeNestedDomains(raw);

  if (isRecord(flat.configVars)) {
    for (const [ck, cv] of Object.entries(flat.configVars)) {
      setSafeConfigVar(configVars, ck, cv);
    }
  }

  let ops: WhatIfMutationSpec[] | undefined;
  if (flat.ops !== undefined) {
    if (!Array.isArray(flat.ops)) {
      throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "`ops` must be an array.", {
        exitCode: EXIT_CODES.INVALID_ARGS,
      });
    }
    if (flat.ops.length === 0) {
      throw makeNoOpError(
        "Empty `ops` array provided to `what-if`; refusing silent no-op (POE2-NO-OP).",
      );
    }
    ops = flat.ops.map((entry) => {
      if (!isRecord(entry)) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          "Each entry in `ops` must be an object.",
          {
            exitCode: EXIT_CODES.INVALID_ARGS,
          },
        );
      }
      return normalizeWhatIfSpec(entry);
    });
  }

  let variants: WhatIfMutationSpec[] | undefined;
  if (flat.variants !== undefined) {
    if (!Array.isArray(flat.variants)) {
      throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "`variants` must be an array.", {
        exitCode: EXIT_CODES.INVALID_ARGS,
      });
    }
    if (flat.variants.length === 0) {
      throw makeNoOpError(
        "Empty `variants` array provided to `what-if`; refusing silent no-op (POE2-NO-OP).",
      );
    }
    variants = flat.variants.map((entry) => {
      if (!isRecord(entry)) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          "Each entry in `variants` must be an object.",
          {
            exitCode: EXIT_CODES.INVALID_ARGS,
          },
        );
      }
      return normalizeWhatIfSpec(entry);
    });
  }

  const slotStr =
    typeof flat.slot === "string" && flat.slot.trim().length > 0
      ? normalizePoe2EquipmentSlot(flat.slot, { command: "what-if" })
      : undefined;
  const unequipStr =
    typeof flat.unequipSlot === "string" && flat.unequipSlot.trim().length > 0
      ? normalizePoe2EquipmentSlot(flat.unequipSlot, { command: "what-if" })
      : undefined;
  const modEdits = flat.modEdits !== undefined ? parseModEdits(flat.modEdits) : undefined;

  const rawTreeNode = readOptNum(flat, "treeNode");
  let treeNode: number | undefined;
  let treeAction = readTreeAction(flat.treeAction);
  if (rawTreeNode !== undefined) {
    if (rawTreeNode < 0) {
      treeNode = Math.abs(rawTreeNode);
      treeAction = treeAction ?? "remove";
    } else if (rawTreeNode > 0) {
      treeNode = rawTreeNode;
    }
  }
  const addNodes =
    typeof flat.addNodes === "boolean" ? undefined : parseNodeIdList(flat.addNodes, "addNodes");
  let removeNodes: number[] | undefined;
  if (flat.removeNodes === true) {
    treeAction = "remove";
  } else if (typeof flat.removeNodes !== "boolean") {
    removeNodes = parseNodeIdList(flat.removeNodes, "removeNodes");
  }

  const treeReplace =
    flat.treeReplace !== undefined ? parseTreeReplaceSpec(flat.treeReplace) : undefined;
  const set1 = readStrictOptBool(flat, "set1");
  const set2 = readStrictOptBool(flat, "set2");
  const set3 = readStrictOptBool(flat, "set3");
  const mainSocketGroup = readPositiveIntField(flat, "mainSocketGroup");
  const mainActiveSkill = readPositiveIntField(flat, "mainActiveSkill");

  const spec: WhatIfMutationSpec = {
    ...(readOptBool(flat, "apply") !== undefined ? { apply: readOptBool(flat, "apply") } : {}),
    ...(readOptNum(flat, "level") !== undefined ? { level: readOptNum(flat, "level") } : {}),
    ...(slotStr !== undefined ? { slot: slotStr } : {}),
    ...(typeof flat.itemText === "string" ? { itemText: flat.itemText } : {}),
    ...(unequipStr !== undefined ? { unequipSlot: unequipStr } : {}),
    ...(readOptBool(flat, "weaponSwap") !== undefined
      ? { weaponSwap: readOptBool(flat, "weaponSwap") }
      : {}),
    ...(readOptNum(flat, "allocMode") !== undefined
      ? { allocMode: readOptNum(flat, "allocMode") }
      : {}),
    ...(treeNode !== undefined ? { treeNode } : {}),
    ...(addNodes !== undefined ? { addNodes } : {}),
    ...(removeNodes !== undefined ? { removeNodes } : {}),
    ...(treeReplace !== undefined ? { treeReplace } : {}),
    ...(treeAction !== undefined ? { treeAction } : {}),
    ...(readOptBool(flat, "anointPreview") !== undefined
      ? { anointPreview: readOptBool(flat, "anointPreview") }
      : {}),
    ...(readOptNum(flat, "attributeNode") !== undefined
      ? { attributeNode: readOptNum(flat, "attributeNode") }
      : {}),
    ...(typeof flat.attribute === "string" || typeof flat.attribute === "number"
      ? { attribute: flat.attribute }
      : {}),
    ...(readOptNum(flat, "gemGroup") !== undefined
      ? { gemGroup: readOptNum(flat, "gemGroup") }
      : {}),
    ...(readOptNum(flat, "gemIndex") !== undefined
      ? { gemIndex: readOptNum(flat, "gemIndex") }
      : {}),
    ...(readOptNum(flat, "gemLevel") !== undefined
      ? { gemLevel: readOptNum(flat, "gemLevel") }
      : {}),
    ...(readOptNum(flat, "gemQuality") !== undefined
      ? { gemQuality: readOptNum(flat, "gemQuality") }
      : {}),
    ...(readOptBool(flat, "gemEnabled") !== undefined
      ? { gemEnabled: readOptBool(flat, "gemEnabled") }
      : {}),
    ...(set1 !== undefined ? { set1 } : {}),
    ...(set2 !== undefined ? { set2 } : {}),
    ...(set3 !== undefined ? { set3 } : {}),
    ...(mainSocketGroup !== undefined ? { mainSocketGroup } : {}),
    ...(mainActiveSkill !== undefined ? { mainActiveSkill } : {}),
    ...(typeof flat.configKey === "string" && flat.configKey.trim().length > 0
      ? { configKey: flat.configKey.trim() }
      : {}),
    ...(flat.configValue !== undefined ? { configValue: parseConfigValue(flat.configValue) } : {}),
    ...(Object.keys(configVars).length > 0 ? { configVars } : {}),
    ...(typeof flat.customMods === "string" ? { customMods: flat.customMods } : {}),
    ...(modEdits !== undefined ? { modEdits } : {}),
    ...(ops !== undefined ? { ops } : {}),
    ...(variants !== undefined ? { variants } : {}),
  };

  return spec;
}
