// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isUnknownArray,
  ownValue,
  readBooleanOr,
  readNumberOr,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import type { TsAttributeName, TsEditOp } from "../bridge/methods.js";
import {
  isEditIgnoredWarning,
  mapAttributeIdToName,
  mapBuildViewToItems,
  mapBuildViewToTreeState,
  readOptionalFiniteOrBoolean,
} from "./mappers.js";
import { makeTsUnsupportedError } from "./protocol.js";

export interface TsMutationHost {
  requireBuildHandle(): string;
  getBuildView(): Promise<Record<string, unknown>>;
  applyUpstreamEdits(
    edits: ReadonlyArray<Readonly<Record<string, unknown>>>,
    rawSlotUpdates?: { readonly set?: readonly [string, string]; readonly remove?: string },
  ): Promise<{
    readonly handle: string;
    readonly warnings: readonly unknown[];
    readonly unparsedLines: readonly unknown[];
    readonly beyondUpstream: readonly unknown[];
  }>;
  getRawItemsBySlot(): ReadonlyMap<string, string>;
}

function badArgs(message: string): AppError {
  return new AppError("POE2-INVALID-ARGS", "InvalidArgs", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
  });
}

async function handleSetBuildField(
  host: TsMutationHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const field = readStringOr(params, "field");
  if (field !== "level") {
    throw makeTsUnsupportedError(`set_build_field(${field})`, `Only field='level' is supported.`);
  }
  const value = readOptionalNumber(params, "value");
  if (value === undefined || !Number.isInteger(value) || value < 1 || value > 100) {
    throw badArgs("set_build_field(level) requires an integer value between 1 and 100.");
  }
  const view = await host.getBuildView();
  const char = isRecord(view.character) ? view.character : {};
  const prevLevel = readNumberOr(char, "level", -1);
  if (prevLevel === value) {
    return { ok: true, changed: false, noOp: true, level: value };
  }
  await host.applyUpstreamEdits([{ op: "setLevel", level: value }]);
  return { ok: true, changed: true, level: value };
}

async function handleSetConfig(
  host: TsMutationHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const option = readStringOr(params, "var").trim();
  if (option.length === 0) {
    throw badArgs("set_config requires non-empty 'var'.");
  }
  const value = readOptionalFiniteOrBoolean(params, "value");
  if (value === undefined) {
    throw badArgs(`set_config(${option}) requires a finite number, boolean, or string value.`);
  }
  const view = await host.getBuildView();
  const entries = isUnknownArray(view.config) ? view.config : [];
  for (const entry of entries) {
    if (isRecord(entry) && readStringOr(entry, "option") === option && entry.value === value) {
      return { ok: true, changed: false, noOp: true, var: option, value };
    }
  }
  await host.applyUpstreamEdits([{ op: "setConfig", option, value }]);
  return { ok: true, changed: true, var: option, value };
}

async function handleSetGem(
  host: TsMutationHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const group = readOptionalNumber(params, "group");
  const index = readOptionalNumber(params, "index");
  if (
    group === undefined ||
    index === undefined ||
    !Number.isInteger(group) ||
    !Number.isInteger(index) ||
    group < 1 ||
    index < 1
  ) {
    throw badArgs("set_gem requires positive integer 'group' and 'index'.");
  }
  const view = await host.getBuildView();
  const skills = isRecord(view.skills) ? view.skills : {};
  const groups = isUnknownArray(skills.groups) ? skills.groups : [];
  const rawGroup = groups[group - 1];
  if (!isRecord(rawGroup) || !isUnknownArray(rawGroup.gems)) {
    throw badArgs(`No socket group #${group} found in build.`);
  }
  const rawGem = rawGroup.gems[index - 1];
  if (!isRecord(rawGem)) {
    throw badArgs(`No gem #${index} found in socket group #${group}.`);
  }
  const gemId = readStringOr(rawGem, "gem");
  const curLevel = readNumberOr(rawGem, "level", 1);
  const curQuality = readNumberOr(rawGem, "quality", 0);
  const curEnabled = readBooleanOr(rawGem, "enabled", true);
  const levelRaw = ownValue(params, "level");
  const qualityRaw = ownValue(params, "quality");
  let level = curLevel;
  if (levelRaw !== undefined) {
    if (
      typeof levelRaw !== "number" ||
      !Number.isInteger(levelRaw) ||
      levelRaw < 1 ||
      levelRaw > 40
    ) {
      throw badArgs("set_gem 'level' must be an integer between 1 and 40.");
    }
    level = levelRaw;
  }
  let quality = curQuality;
  if (qualityRaw !== undefined) {
    if (
      typeof qualityRaw !== "number" ||
      !Number.isInteger(qualityRaw) ||
      qualityRaw < 0 ||
      qualityRaw > 100
    ) {
      throw badArgs("set_gem 'quality' must be an integer between 0 and 100.");
    }
    quality = qualityRaw;
  }
  const enabled = readOptionalBoolean(params, "enabled") ?? curEnabled;

  if (level === curLevel && quality === curQuality && enabled === curEnabled) {
    return { ok: true, changed: false, noOp: true, group, index };
  }
  const res = await host.applyUpstreamEdits([
    { op: "setGem", group, index, gem: gemId, level, quality, enabled },
  ]);
  const ignored = isEditIgnoredWarning(res.warnings);
  if (ignored !== null) {
    return {
      ok: true,
      changed: false,
      noOp: true,
      blocked: ignored,
      group,
      index,
      gem: gemId,
      level,
      quality,
      enabled,
    };
  }
  return { ok: true, changed: true, group, index, gem: gemId, level, quality, enabled };
}

async function handleAddItem(
  host: TsMutationHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const raw = readStringOr(params, "raw").trim();
  const slotName = readOptionalString(params, "slotName")?.trim();
  if (raw.length === 0) {
    throw badArgs("add_item requires non-empty 'raw' item text.");
  }
  if (slotName === undefined || slotName.length === 0) {
    throw badArgs("TS engine add_item requires an explicit 'slotName' (no auto-slot inference).");
  }
  const res = await host.applyUpstreamEdits([{ op: "setItem", slot: slotName, itemText: raw }], {
    set: [slotName, raw],
  });
  const ignored = isEditIgnoredWarning(res.warnings);
  if (ignored !== null) {
    return {
      ok: true,
      changed: false,
      noOp: true,
      blocked: ignored,
      slotName,
      unparsedLines: res.unparsedLines,
    };
  }
  const nextView = await host.getBuildView();
  const mapped = mapBuildViewToItems(nextView, host.getRawItemsBySlot());
  const slots = isUnknownArray(mapped.payload.slots) ? mapped.payload.slots : [];
  const items = isUnknownArray(mapped.payload.items) ? mapped.payload.items : [];
  const matched = items.find((it) => isRecord(it) && readStringOr(it, "slot") === slotName);
  const itemId = isRecord(matched) ? readNumberOr(matched, "id", 1) : 1;
  return {
    ok: true,
    changed: true,
    id: itemId,
    item: isRecord(matched) ? matched : { id: itemId, slot: slotName, raw },
    slots,
    unparsedLines: res.unparsedLines,
  };
}

async function handleUnequipSlot(
  host: TsMutationHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const slotName = readStringOr(params, "slotName").trim();
  if (slotName.length === 0) {
    throw badArgs("unequip_slot requires non-empty 'slotName'.");
  }
  const view = await host.getBuildView();
  const items = isUnknownArray(view.items) ? view.items : [];
  const hasSlot = items.some((it) => isRecord(it) && readStringOr(it, "slot") === slotName);
  if (!hasSlot) {
    return { ok: true, changed: false, noOp: true, slotName };
  }
  await host.applyUpstreamEdits([{ op: "removeItem", slot: slotName }], { remove: slotName });
  return { ok: true, changed: true, slotName };
}

async function handleTreeClick(
  host: TsMutationHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const rawId = readOptionalNumber(params, "id");
  if (rawId === undefined || !Number.isInteger(rawId) || rawId < 1) {
    throw badArgs("tree_click requires a positive integer node 'id'.");
  }
  const nodeId = Math.trunc(rawId);
  const beforeView = await host.getBuildView();
  const beforeState = mapBuildViewToTreeState(beforeView);
  const beforeList = isUnknownArray(beforeState.allocatedNodes)
    ? beforeState.allocatedNodes.filter((n): n is number => typeof n === "number")
    : [];
  const isAllocated = beforeList.includes(nodeId);
  const op = isAllocated ? { op: "deallocateNode", nodeId } : { op: "allocateNode", nodeId };
  const res = await host.applyUpstreamEdits([op]);
  const ignored = isEditIgnoredWarning(res.warnings);
  const afterView = await host.getBuildView();
  const afterState = mapBuildViewToTreeState(afterView);
  const afterList = isUnknownArray(afterState.allocatedNodes)
    ? afterState.allocatedNodes.filter((n): n is number => typeof n === "number")
    : [];
  const changed =
    ignored === null &&
    (afterList.length !== beforeList.length ||
      afterList.some((n) => !beforeList.includes(n)) ||
      beforeList.some((n) => !afterList.includes(n)));

  return {
    ok: true,
    changed,
    noOp: !changed,
    ...(ignored !== null ? { blocked: ignored } : {}),
    ...afterState,
  };
}

async function handleTreeAttribute(
  host: TsMutationHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const rawId = readOptionalNumber(params, "id");
  const rawAttr = readOptionalNumber(params, "attribute");
  if (rawId === undefined || !Number.isInteger(rawId) || rawId < 1) {
    throw badArgs("tree_attribute requires a positive integer node 'id'.");
  }
  const attrName = rawAttr !== undefined ? mapAttributeIdToName(Math.trunc(rawAttr)) : undefined;
  if (attrName === undefined) {
    throw badArgs("tree_attribute requires attribute 1 (str), 2 (dex), or 3 (int).");
  }
  const res = await host.applyUpstreamEdits([
    { op: "setAttribute", nodeId: Math.trunc(rawId), attribute: attrName },
  ]);
  const ignored = isEditIgnoredWarning(res.warnings);
  if (ignored !== null) {
    return {
      ok: true,
      changed: false,
      noOp: true,
      blocked: ignored,
      id: Math.trunc(rawId),
      attribute: rawAttr,
    };
  }
  return { ok: true, changed: true, id: Math.trunc(rawId), attribute: rawAttr };
}

function reqIntInRange(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  min: number,
  max: number,
  op: string,
): number {
  const val = ownValue(obj, key);
  if (typeof val !== "number" || !Number.isInteger(val) || val < min || val > max) {
    throw badArgs(`ts_apply_edits(${op}) requires integer '${key}' in [${min}, ${max}].`);
  }
  return val;
}

function optIntInRange(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  min: number,
  max: number,
  op: string,
): number | undefined {
  const val = ownValue(obj, key);
  if (val === undefined) return undefined;
  if (typeof val !== "number" || !Number.isInteger(val) || val < min || val > max) {
    throw badArgs(
      `ts_apply_edits(${op}) optional '${key}' must be an integer in [${min}, ${max}].`,
    );
  }
  return val;
}

function reqNonEmptyStr(obj: Readonly<Record<string, unknown>>, key: string, op: string): string {
  const val = ownValue(obj, key);
  if (typeof val !== "string" || val.trim().length === 0) {
    throw badArgs(`ts_apply_edits(${op}) requires non-empty string '${key}'.`);
  }
  return val;
}

function optWeaponSet(obj: Readonly<Record<string, unknown>>, op: string): 1 | 2 | undefined {
  const val = ownValue(obj, "weaponSet");
  if (val === undefined) return undefined;
  if (val === 1 || val === 2) return val;
  throw badArgs(`ts_apply_edits(${op}) optional 'weaponSet' must be 1 or 2.`);
}

function parseTsAttribute(val: unknown): TsAttributeName | undefined {
  if (val === "str" || val === "dex" || val === "int") return val;
  return undefined;
}

function validateTsEditOp(raw: unknown): TsEditOp {
  if (!isRecord(raw)) {
    throw badArgs("Each entry in ts_apply_edits 'edits' must be an object.");
  }
  const op = ownValue(raw, "op");
  if (typeof op !== "string") {
    throw badArgs("Each entry in ts_apply_edits 'edits' requires string 'op'.");
  }
  switch (op) {
    case "allocateNode":
    case "deallocateNode": {
      const nodeId = reqIntInRange(raw, "nodeId", 1, 1_000_000, op);
      const weaponSet = optWeaponSet(raw, op);
      return weaponSet !== undefined ? { op, nodeId, weaponSet } : { op, nodeId };
    }
    case "setAttribute": {
      const nodeId = reqIntInRange(raw, "nodeId", 1, 1_000_000, op);
      const attribute = parseTsAttribute(ownValue(raw, "attribute"));
      if (attribute === undefined) {
        throw badArgs(
          "ts_apply_edits(setAttribute) requires 'attribute' of 'str' | 'dex' | 'int'.",
        );
      }
      return { op, nodeId, attribute };
    }
    case "setLevel":
      return { op, level: reqIntInRange(raw, "level", 1, 100, op) };
    case "setClass": {
      const classId = reqIntInRange(raw, "classId", 0, 100, op);
      const ascendancyId = optIntInRange(raw, "ascendancyId", 0, 100, op);
      return ascendancyId !== undefined ? { op, classId, ascendancyId } : { op, classId };
    }
    case "setItem":
      return {
        op,
        slot: reqNonEmptyStr(raw, "slot", op),
        itemText: reqNonEmptyStr(raw, "itemText", op),
      };
    case "removeItem":
      return { op, slot: reqNonEmptyStr(raw, "slot", op) };
    case "setGem": {
      const group = reqIntInRange(raw, "group", 1, 1000, op);
      const index = reqIntInRange(raw, "index", 1, 1000, op);
      const gem = reqNonEmptyStr(raw, "gem", op);
      const level = optIntInRange(raw, "level", 1, 40, op);
      const quality = optIntInRange(raw, "quality", 0, 100, op);
      const enabledRaw = ownValue(raw, "enabled");
      if (enabledRaw !== undefined && typeof enabledRaw !== "boolean") {
        throw badArgs("ts_apply_edits(setGem) optional 'enabled' must be a boolean.");
      }
      return {
        op,
        group,
        index,
        gem,
        ...(level !== undefined ? { level } : {}),
        ...(quality !== undefined ? { quality } : {}),
        ...(enabledRaw !== undefined ? { enabled: enabledRaw } : {}),
      };
    }
    case "removeGem":
      return {
        op,
        group: reqIntInRange(raw, "group", 1, 1000, op),
        index: reqIntInRange(raw, "index", 1, 1000, op),
      };
    case "setMainSkill": {
      const group = reqIntInRange(raw, "group", 1, 1000, op);
      const skill = optIntInRange(raw, "skill", 1, 1000, op);
      const part = optIntInRange(raw, "part", 1, 1000, op);
      return {
        op,
        group,
        ...(skill !== undefined ? { skill } : {}),
        ...(part !== undefined ? { part } : {}),
      };
    }
    case "setConfig": {
      const option = reqNonEmptyStr(raw, "option", op);
      const value = readOptionalFiniteOrBoolean(raw, "value");
      if (value === undefined) {
        throw badArgs(
          "ts_apply_edits(setConfig) requires finite number, boolean, or string 'value'.",
        );
      }
      return { op, option, value };
    }
    default:
      throw badArgs(`Unsupported ts_apply_edits op '${echoArg(op)}'.`);
  }
}

async function handleTsApplyEdits(
  host: TsMutationHost,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const rawEdits = ownValue(params, "edits");
  if (!isUnknownArray(rawEdits) || rawEdits.length === 0) {
    throw badArgs("ts_apply_edits requires a non-empty 'edits' array.");
  }
  const edits: TsEditOp[] = [];
  for (const item of rawEdits) {
    edits.push(validateTsEditOp(item));
  }
  const res = await host.applyUpstreamEdits(edits);
  return {
    ok: true,
    build: res.handle,
    warnings: res.warnings,
    unparsedLines: res.unparsedLines,
    beyondUpstream: res.beyondUpstream,
  };
}

export async function dispatchTsMutationMethod(
  host: TsMutationHost,
  method: string,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown> | null> {
  switch (method) {
    case "set_build_field":
      return handleSetBuildField(host, params);
    case "set_config":
      return handleSetConfig(host, params);
    case "set_gem":
      return handleSetGem(host, params);
    case "add_item":
      return handleAddItem(host, params);
    case "unequip_slot":
      return handleUnequipSlot(host, params);
    case "tree_click":
      return handleTreeClick(host, params);
    case "tree_attribute":
      return handleTreeAttribute(host, params);
    case "ts_apply_edits":
      return handleTsApplyEdits(host, params);
    default:
      return null;
  }
}
