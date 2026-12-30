// SPDX-License-Identifier: GPL-3.0-only
import type { TreeAttrOverrideKind, TreeConqueredNodeInfo } from "@pob4agents/analyzer";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import { callDaemon } from "../../../daemon/index.js";
import type { CliCommandContext } from "../../types.js";
import type { SerializableTreeSceneInput } from "./tree_viz_store.js";

export interface LiveTreeContext {
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
  readonly classId?: number | undefined;
  readonly ascendClassId?: number | undefined;
  readonly allocated: readonly number[];
  readonly weaponSets?:
    | {
        readonly ws1: readonly number[];
        readonly ws2: readonly number[];
        readonly ws3: readonly number[];
      }
    | undefined;
  readonly attrOverrides?: Record<string, TreeAttrOverrideKind> | undefined;
  readonly variantOverrides?: Record<string, number> | undefined;
  readonly conqueredNodes?: readonly TreeConqueredNodeInfo[] | undefined;
  readonly timelessGuardWarning?: string | undefined;
}

export function readIntList(raw: unknown): number[] {
  if (!isUnknownArray(raw)) return [];
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item === "number" && Number.isFinite(item)) {
      const id = Math.trunc(item);
      if (id > 0) out.push(id);
    }
  }
  return out;
}

function parseLiveWeaponSets(
  wsRaw: unknown,
): { readonly ws1: number[]; readonly ws2: number[]; readonly ws3: number[] } | undefined {
  if (!isRecord(wsRaw)) return undefined;
  const nodeModes = isRecord(wsRaw.nodeModes) ? wsRaw.nodeModes : undefined;
  const ws1: number[] = [];
  const ws2: number[] = [];
  const ws3: number[] = [];
  if (nodeModes !== undefined) {
    for (const [k, v] of Object.entries(nodeModes)) {
      const id = Number.parseInt(k, 10);
      const mode = typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0;
      if (Number.isSafeInteger(id) && id > 0) {
        if (mode === 1) ws1.push(id);
        else if (mode === 2) ws2.push(id);
        else if (mode === 3) ws3.push(id);
      }
    }
  } else {
    ws1.push(...readIntList(ownValue(wsRaw, "ws1")));
    ws2.push(...readIntList(ownValue(wsRaw, "ws2")));
    ws3.push(...readIntList(ownValue(wsRaw, "ws3")));
  }
  if (ws1.length === 0 && ws2.length === 0 && ws3.length === 0) return undefined;
  return { ws1, ws2, ws3 };
}

function parseLiveAttrOverrides(raw: unknown): Record<string, TreeAttrOverrideKind> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, TreeAttrOverrideKind> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    const id = Number.parseInt(k, 10);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    let kind: TreeAttrOverrideKind | undefined;
    if (typeof v === "string") {
      const low = v.trim().toLowerCase();
      if (low === "str" || low.includes("strength")) kind = "str";
      else if (low === "dex" || low.includes("dexterity")) kind = "dex";
      else if (low === "int" || low.includes("intelligence")) kind = "int";
    } else if (isRecord(v)) {
      const nm = readStringOr(v, "name").trim().toLowerCase();
      if (nm.includes("strength")) kind = "str";
      else if (nm.includes("dexterity")) kind = "dex";
      else if (nm.includes("intelligence")) kind = "int";
    }
    if (kind !== undefined) {
      out[String(id)] = kind;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function parseLiveVariantOverrides(raw: unknown): Record<string, number> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, number> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    const id = Number.parseInt(k, 10);
    if (
      Number.isSafeInteger(id) &&
      id > 0 &&
      typeof v === "number" &&
      Number.isSafeInteger(v) &&
      v >= 0
    ) {
      out[String(id)] = v;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function parseLiveConqueredNodes(raw: unknown): readonly TreeConqueredNodeInfo[] | undefined {
  if (!isRecord(raw)) return undefined;
  const out: TreeConqueredNodeInfo[] = [];
  for (const [k, v] of Object.entries(raw)) {
    const id = Number.parseInt(k, 10);
    if (!Number.isSafeInteger(id) || id <= 0 || !isRecord(v)) continue;
    if (readStringOr(v, "why") !== "conquered") continue;
    const nodeType = readStringOr(v, "nodeType").trim();
    if (nodeType.length > 0 && nodeType !== "Notable") continue;
    const name = readStringOr(v, "name").trim();
    if (name.length === 0) continue;
    const nameZh = readStringOr(v, "nameZh").trim();
    const originalName = readStringOr(v, "originalName").trim();
    const conquerorType = readStringOr(v, "conquerorType").trim();
    const desecrated = ownValue(v, "desecrated") === true;
    out.push({
      nodeId: id,
      name,
      ...(nameZh.length > 0 ? { nameZh } : {}),
      ...(originalName.length > 0 ? { originalName } : {}),
      ...(conquerorType.length > 0 ? { conquerorType } : {}),
      ...(desecrated ? { desecrated: true } : {}),
    });
  }
  out.sort((a, b) => (a.desecrated ? 0 : 1) - (b.desecrated ? 0 : 1) || a.nodeId - b.nodeId);
  return out.length > 0 ? out : undefined;
}

function parseTimelessGuardWarning(raw: unknown): string | undefined {
  if (!isUnknownArray(raw)) return undefined;
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (readStringOr(item, "code") === "timeless_tree_fingerprint_mismatch") {
      return readStringOr(item, "message").trim() || "Timeless tree fingerprint mismatch";
    }
  }
  return undefined;
}

export function extractLiveTreeContext(
  res: Readonly<Record<string, unknown>>,
): LiveTreeContext | null {
  const allocated = readIntList(ownValue(res, "allocatedNodes"));
  const rawClass = readStringOr(res, "className").trim();
  const className = rawClass.length > 0 && rawClass.toLowerCase() !== "none" ? rawClass : undefined;
  const rawAsc = readStringOr(res, "ascendClassName").trim();
  const ascendClassName = rawAsc.length > 0 && rawAsc.toLowerCase() !== "none" ? rawAsc : undefined;
  const classIdRaw = readOptionalNumber(res, "classId");
  const classId = classIdRaw !== undefined && classIdRaw >= 0 ? Math.trunc(classIdRaw) : undefined;
  const ascIdRaw = readOptionalNumber(res, "ascendClassId");
  const ascendClassId = ascIdRaw !== undefined && ascIdRaw >= 0 ? Math.trunc(ascIdRaw) : undefined;
  if (allocated.length === 0 && className === undefined) {
    return null;
  }
  const weaponSets = parseLiveWeaponSets(ownValue(res, "weaponSetState"));
  const overridesRaw = ownValue(res, "overrides");
  const attrOverrides = parseLiveAttrOverrides(overridesRaw);
  const variantOverrides = parseLiveVariantOverrides(ownValue(res, "variantOverrides"));
  const conqueredNodes = parseLiveConqueredNodes(overridesRaw);
  const timelessGuardWarning = parseTimelessGuardWarning(ownValue(res, "engineWarnings"));
  return {
    ...(className !== undefined ? { className } : {}),
    ...(ascendClassName !== undefined ? { ascendClassName } : {}),
    ...(classId !== undefined ? { classId } : {}),
    ...(ascendClassId !== undefined ? { ascendClassId } : {}),
    allocated,
    ...(weaponSets !== undefined ? { weaponSets } : {}),
    ...(attrOverrides !== undefined ? { attrOverrides } : {}),
    ...(variantOverrides !== undefined ? { variantOverrides } : {}),
    ...(conqueredNodes !== undefined ? { conqueredNodes } : {}),
    ...(timelessGuardWarning !== undefined ? { timelessGuardWarning } : {}),
  };
}

export async function fetchLiveTreeContextBestEffort(
  ctx: CliCommandContext,
  target: string,
): Promise<LiveTreeContext | null> {
  try {
    const res = await callDaemon(
      "tree",
      { target, full: true },
      {
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
        timeoutMs: 8_000,
      },
    );
    return extractLiveTreeContext(res);
  } catch {
    return null;
  }
}

export function baseFieldsFromLive(
  live: LiveTreeContext | null,
): Partial<SerializableTreeSceneInput> {
  if (live === null) return {};
  return {
    ...(live.className !== undefined ? { className: live.className } : {}),
    ...(live.ascendClassName !== undefined ? { ascendClassName: live.ascendClassName } : {}),
    ...(live.classId !== undefined ? { classId: live.classId } : {}),
    ...(live.ascendClassId !== undefined ? { ascendClassId: live.ascendClassId } : {}),
    ...(live.allocated.length > 0 ? { allocated: [...live.allocated] } : {}),
    ...(live.weaponSets !== undefined
      ? {
          weaponSets: {
            ws1: [...live.weaponSets.ws1],
            ws2: [...live.weaponSets.ws2],
            ws3: [...live.weaponSets.ws3],
          },
        }
      : {}),
    ...(live.attrOverrides !== undefined ? { attrOverrides: live.attrOverrides } : {}),
    ...(live.variantOverrides !== undefined ? { variantOverrides: live.variantOverrides } : {}),
  };
}
