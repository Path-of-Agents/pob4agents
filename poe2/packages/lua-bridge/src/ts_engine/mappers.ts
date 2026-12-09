// SPDX-License-Identifier: GPL-3.0-only
import {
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

const ITEM_BLOCK_RE = /<Item\b([^>]*)>([\s\S]*?)<\/Item>/gi;
const SLOT_TAG_RE = /<Slot\b([^>]*)\/?>/gi;
const ATTR_ID_RE = /\bid\s*=\s*["'](\d+)["']/i;
const ATTR_NAME_RE = /\bname\s*=\s*["']([^"']+)["']/i;
const ATTR_ITEM_ID_RE = /\bitemId\s*=\s*["'](\d+)["']/i;
const NOTES_TAG_RE = /<Notes\b[^>]*>([\s\S]*?)<\/Notes>/i;

const ATTRIBUTE_STRING_TO_ID: Readonly<Record<string, 1 | 2 | 3>> = {
  str: 1,
  dex: 2,
  int: 3,
} as const;

const ATTRIBUTE_ID_TO_STRING: Readonly<Record<string, "str" | "dex" | "int">> = {
  "1": "str",
  "2": "dex",
  "3": "int",
} as const;

export function mapAttributeIdToName(attrId: number): "str" | "dex" | "int" | undefined {
  return ownValue(ATTRIBUTE_ID_TO_STRING, String(attrId));
}

function decodeBasicXmlEntities(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/** Decode an upstream `OutputValue` (`number | boolean | string | { $num }`) for `get_stats`. */
export function decodeOutputValue(raw: unknown): number | string | boolean | undefined {
  if (typeof raw === "number" || typeof raw === "string" || typeof raw === "boolean") {
    return raw;
  }
  if (isRecord(raw)) {
    const tag = readOptionalString(raw, "$num");
    if (tag === "+Inf") return Number.POSITIVE_INFINITY;
    if (tag === "-Inf") return Number.NEGATIVE_INFINITY;
    if (tag === "NaN") return Number.NaN;
  }
  return undefined;
}

/** Map upstream `evaluate.output` 1:1 into `poe2`'s `get_stats.stats` record (zero synthetic math). */
export function mapEvaluateOutputToStats(
  output: Readonly<Record<string, unknown>>,
): Record<string, number | string | boolean> {
  const stats: Record<string, number | string | boolean> = {};
  for (const [key, value] of Object.entries(output)) {
    const decoded = decodeOutputValue(value);
    if (decoded !== undefined) {
      stats[key] = decoded;
    }
  }
  return stats;
}

/** Format upstream `evaluate.warnings` into plain sidebar warning strings. */
export function mapCalcWarningsToStrings(rawWarnings: unknown): string[] {
  if (!isUnknownArray(rawWarnings)) {
    return [];
  }
  const out: string[] = [];
  for (const item of rawWarnings) {
    if (!isRecord(item)) {
      continue;
    }
    const code = readStringOr(item, "code");
    const params = isRecord(item.params) ? item.params : {};
    const pool = readStringOr(params, "pool");
    const skillsRaw = isUnknownArray(params.skills) ? params.skills : [];
    const skills = skillsRaw.filter((s): s is string => typeof s === "string" && s.length > 0);
    if (code === "cost_exceeds_pool" && pool.length > 0 && skills.length > 0) {
      out.push(`Skill ${pool} cost exceeds maximum ${pool}: ${skills.join(", ")}`);
    } else if (code === "percent_cost_exceeds_unreserved" && pool.length > 0 && skills.length > 0) {
      out.push(`Skill percent ${pool} cost exceeds unreserved ${pool}: ${skills.join(", ")}`);
    } else if (code.length > 0) {
      out.push(`${code}: ${JSON.stringify(params)}`);
    }
  }
  return out;
}

/** Map upstream `importBuild` / `applyEdits` structured warnings into plain strings. */
export function mapBuildWarningsToStrings(rawWarnings: unknown): string[] {
  if (!isUnknownArray(rawWarnings)) {
    return [];
  }
  const out: string[] = [];
  for (const item of rawWarnings) {
    if (!isRecord(item)) {
      continue;
    }
    const code = readStringOr(item, "code");
    const params = isRecord(item.params) ? item.params : {};
    if (code.length > 0) {
      out.push(`[ts-engine:${code}] ${JSON.stringify(params)}`);
    }
  }
  return out;
}

export function extractRawItemsBySlotFromXml(xml: string): Map<string, string> {
  const byId = new Map<number, string>();
  ITEM_BLOCK_RE.lastIndex = 0;
  let itemMatch = ITEM_BLOCK_RE.exec(xml);
  while (itemMatch !== null) {
    const attrs = itemMatch[1] ?? "";
    const body = decodeBasicXmlEntities((itemMatch[2] ?? "").trim());
    const idRaw = ATTR_ID_RE.exec(attrs)?.[1];
    if (idRaw !== undefined && body.length > 0) {
      const id = Number.parseInt(idRaw, 10);
      if (Number.isSafeInteger(id) && id > 0) {
        byId.set(id, body);
      }
    }
    itemMatch = ITEM_BLOCK_RE.exec(xml);
  }

  const bySlot = new Map<string, string>();
  SLOT_TAG_RE.lastIndex = 0;
  let slotMatch = SLOT_TAG_RE.exec(xml);
  while (slotMatch !== null) {
    const attrs = slotMatch[1] ?? "";
    const slotName = ATTR_NAME_RE.exec(attrs)?.[1];
    const itemIdRaw = ATTR_ITEM_ID_RE.exec(attrs)?.[1];
    if (slotName !== undefined && itemIdRaw !== undefined) {
      const id = Number.parseInt(itemIdRaw, 10);
      const raw = byId.get(id);
      if (raw !== undefined && !bySlot.has(slotName)) {
        bySlot.set(slotName, raw);
      }
    }
    slotMatch = SLOT_TAG_RE.exec(xml);
  }
  return bySlot;
}

export function extractNotesTextFromXml(xml: string): string {
  const match = NOTES_TAG_RE.exec(xml);
  return match?.[1] !== undefined ? decodeBasicXmlEntities(match[1]) : "";
}

export function mapBuildViewToBuildInfo(
  view: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const char = isRecord(view.character) ? view.character : {};
  const nodes = isUnknownArray(view.nodes) ? view.nodes : [];
  let ws1 = 0;
  let ws2 = 0;
  for (const node of nodes) {
    if (!isRecord(node)) {
      continue;
    }
    const ws = readOptionalNumber(node, "weaponSet");
    if (ws === 1) ws1 += 1;
    else if (ws === 2) ws2 += 1;
  }

  return {
    level: readNumberOr(char, "level", 1),
    classId: readNumberOr(char, "classId", 0),
    className: readStringOr(char, "className") || "Unknown",
    ascendClassName: readStringOr(char, "ascendancyName"),
    treeVersion: readStringOr(view, "treeVersion") || "0_5",
    gameVersion: readStringOr(view, "gameVersion"),
    points: {
      used: nodes.length,
      weaponSet1Used: ws1,
      weaponSet2Used: ws2,
      weaponSets: { set1: ws1, set2: ws2 },
    },
  };
}

export function mapBuildViewToItems(
  view: Readonly<Record<string, unknown>>,
  rawBySlot: ReadonlyMap<string, string>,
): {
  readonly payload: Record<string, unknown>;
  readonly rawByItemId: Map<number, string>;
} {
  const viewItems = isUnknownArray(view.items) ? view.items : [];
  const slots: Record<string, unknown>[] = [];
  const items: Record<string, unknown>[] = [];
  const rawByItemId = new Map<number, string>();

  let nextId = 1;
  for (const rawItem of viewItems) {
    if (!isRecord(rawItem)) {
      continue;
    }
    const id = nextId;
    nextId += 1;
    const slot = readStringOr(rawItem, "slot");
    const name = readStringOr(rawItem, "name");
    const baseName = readStringOr(rawItem, "baseName");
    const rarity = readStringOr(rawItem, "rarity").toUpperCase();
    const corrupted = readBooleanOr(rawItem, "corrupted", false);
    const rawText = rawBySlot.get(slot);
    if (rawText !== undefined) {
      rawByItemId.set(id, rawText);
    }

    slots.push({
      name: slot,
      selItemId: id,
      shown: true,
    });
    items.push({
      id,
      name: name || baseName,
      baseName,
      rarity,
      corrupted,
      slot,
      usedIn: { slot },
      primarySlot: slot,
      ...(rawText !== undefined ? { raw: rawText } : {}),
    });
  }

  return {
    payload: {
      slots,
      items,
      activeItemSetId: 1,
      itemSets: [{ id: 1, title: "Default", active: true }],
    },
    rawByItemId,
  };
}

export function mapBuildViewToSkills(
  view: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const skills = isRecord(view.skills) ? view.skills : {};
  const rawGroups = isUnknownArray(skills.groups) ? skills.groups : [];
  const mainSkill = isRecord(skills.mainSkill) ? skills.mainSkill : {};
  const mainSocketGroup = readNumberOr(mainSkill, "group", 1);

  const groups: Record<string, unknown>[] = [];
  for (const rawGroup of rawGroups) {
    if (!isRecord(rawGroup)) {
      continue;
    }
    const rawGems = isUnknownArray(rawGroup.gems) ? rawGroup.gems : [];
    const gems: Record<string, unknown>[] = [];
    for (const rawGem of rawGems) {
      if (!isRecord(rawGem)) {
        continue;
      }
      const gemId = readStringOr(rawGem, "gem");
      const name = readStringOr(rawGem, "name") || gemId;
      gems.push({
        gemId,
        skillId: gemId,
        nameSpec: name,
        name,
        level: readNumberOr(rawGem, "level", 1),
        quality: readNumberOr(rawGem, "quality", 0),
        enabled: readBooleanOr(rawGem, "enabled", true),
        isSupport: readBooleanOr(rawGem, "support", false),
      });
    }
    const groupIdx = readNumberOr(rawGroup, "group", groups.length + 1);
    const slot = readOptionalString(rawGroup, "slot");
    const label = readOptionalString(rawGroup, "label");
    const firstActive = gems.find((g) => g.isSupport !== true);
    const displayLabel =
      label ??
      (firstActive !== undefined ? readStringOr(firstActive, "name") : "") ??
      `Group #${groupIdx}`;

    groups.push({
      index: groupIdx,
      label: label ?? "",
      displayLabel,
      ...(slot !== undefined ? { slot } : {}),
      enabled: readBooleanOr(rawGroup, "enabled", true),
      mainActiveSkill: groupIdx === mainSocketGroup ? readNumberOr(mainSkill, "skill", 1) : 1,
      gems,
    });
  }

  return {
    mainSocketGroup,
    groups,
    activeSkillSetId: 1,
    skillSets: [{ id: 1, title: "Default", active: true }],
  };
}

export function mapBuildViewToConfig(
  view: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const entries = isUnknownArray(view.config) ? view.config : [];
  const inputs: Record<string, unknown> = {};
  const vars: Record<string, unknown> = {};
  for (const entry of entries) {
    if (!isRecord(entry)) {
      continue;
    }
    const option = readStringOr(entry, "option").trim();
    if (option.length === 0) {
      continue;
    }
    inputs[option] = entry.value;
    vars[option] = entry.value;
  }
  return {
    inputs,
    vars,
    customMods: "",
    activeConfigSetId: 1,
    configSets: [{ id: 1, title: "Default", active: true }],
  };
}

export function mapBuildViewToTreeState(
  view: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const rawNodes = isUnknownArray(view.nodes) ? view.nodes : [];
  const allocatedNodes: number[] = [];
  const overrides: Record<string, number> = {};
  const nodeModes: Record<string, number> = {};
  for (const node of rawNodes) {
    if (!isRecord(node)) {
      continue;
    }
    const nodeId = readOptionalNumber(node, "nodeId");
    if (nodeId === undefined) {
      continue;
    }
    const id = Math.trunc(nodeId);
    allocatedNodes.push(id);
    const ws = readOptionalNumber(node, "weaponSet");
    if (ws === 1 || ws === 2) {
      nodeModes[String(id)] = ws;
    }
    const attr = readOptionalString(node, "attribute");
    const attrNum = attr !== undefined ? ownValue(ATTRIBUTE_STRING_TO_ID, attr) : undefined;
    if (attrNum !== undefined) {
      overrides[String(id)] = attrNum;
    }
  }

  return {
    allocatedNodes,
    overrides,
    nodeModes,
    allocMode: 0,
  };
}

export function mapUnparsedLinesToRedTextProbe(
  unparsedLines: readonly unknown[],
  view: Readonly<Record<string, unknown>>,
  beyondUpstreamLines: readonly unknown[],
): Record<string, unknown> {
  const char = isRecord(view.character) ? view.character : {};
  const ascendClassName = readStringOr(char, "ascendancyName");
  const viewItems = isUnknownArray(view.items) ? view.items : [];
  const itemMetaBySlot = new Map<
    string,
    { readonly id: number; readonly name: string; readonly rarity: string }
  >();
  let idx = 1;
  for (const item of viewItems) {
    if (!isRecord(item)) {
      continue;
    }
    const slot = readStringOr(item, "slot");
    const name = readStringOr(item, "name") || readStringOr(item, "baseName") || slot;
    const rarity = readStringOr(item, "rarity").toUpperCase();
    itemMetaBySlot.set(slot, { id: idx, name, rarity });
    idx += 1;
  }

  const items: Record<string, unknown>[] = [];
  const passives: Record<string, unknown>[] = [];

  for (const raw of unparsedLines) {
    if (!isRecord(raw) || !isRecord(raw.source)) {
      continue;
    }
    const line = readStringOr(raw, "line").trim();
    if (line.length === 0) {
      continue;
    }
    const sourceKind = readStringOr(raw.source, "kind");
    const parseFailure =
      readOptionalString(raw, "kind") === "not_modelled" ? "unsimulated" : "unparsed";

    if (sourceKind === "item") {
      const slot = readStringOr(raw.source, "slot");
      const meta = itemMetaBySlot.get(slot);
      const slotLow = slot.toLowerCase();
      items.push({
        slot,
        itemId: meta?.id ?? 0,
        itemName: meta?.name ?? slot,
        rarity: meta?.rarity ?? "RARE",
        isJewel: slotLow.includes("jewel"),
        isFlaskOrCharm: slotLow.includes("flask") || slotLow.includes("charm"),
        weaponSet: slotLow.includes("swap") ? 2 : null,
        inWeaponSetActive: !slotLow.includes("swap"),
        line,
        parseFailure,
      });
    } else if (sourceKind === "node") {
      const nodeId = readNumberOr(raw.source, "nodeId", 0);
      passives.push({
        nodeId,
        name: `Node ${nodeId}`,
        line,
        parseFailure,
      });
    }
  }

  return {
    ok: true,
    engine: "ts",
    ascendClassName,
    canUseBonded: ascendClassName.trim().toLowerCase() === "shaman",
    items,
    passives,
    customMods: [],
    skills: [],
    foxIdolUnsimulated: [],
    beyondUpstreamCount: beyondUpstreamLines.length,
  };
}

export function mapNodePowerToBridgeResult(
  npResult: Readonly<Record<string, unknown>>,
  view: Readonly<Record<string, unknown>>,
  treeView: Readonly<Record<string, unknown>> | null,
  statKey: string,
  baselineValue: number | undefined,
): Record<string, unknown> {
  const char = isRecord(view.character) ? view.character : {};
  const allocatedSet = new Set<number>();
  if (isUnknownArray(view.nodes)) {
    for (const nd of view.nodes) {
      if (isRecord(nd)) {
        const nid = readOptionalNumber(nd, "nodeId");
        if (nid !== undefined) {
          allocatedSet.add(Math.trunc(nid));
        }
      }
    }
  }

  const nodeNames = new Map<number, string>();
  if (treeView !== null && isUnknownArray(treeView.nodes)) {
    for (const tn of treeView.nodes) {
      if (isRecord(tn)) {
        const id = readOptionalNumber(tn, "id");
        const name = readOptionalString(tn, "name");
        if (id !== undefined && name !== undefined) {
          nodeNames.set(Math.trunc(id), name);
        }
      }
    }
  }

  const rawNodes = isUnknownArray(npResult.nodes) ? npResult.nodes : [];
  const report: Record<string, unknown>[] = [];
  for (const row of rawNodes) {
    if (!isRecord(row)) {
      continue;
    }
    const nodeId = readOptionalNumber(row, "nodeId");
    if (nodeId === undefined) {
      continue;
    }
    const id = Math.trunc(nodeId);
    const cost = readNumberOr(row, "cost", 0);
    const deltas = isRecord(row.deltas) ? row.deltas : {};
    const deltaVal = readOptionalNumber(deltas, statKey);
    const dpsPct =
      deltaVal !== undefined && baselineValue !== undefined && Math.abs(baselineValue) > 1e-6
        ? (deltaVal / Math.abs(baselineValue)) * 100
        : undefined;
    report.push({
      id,
      nodeId: id,
      name: nodeNames.get(id) ?? `Node ${id}`,
      cost,
      allocated: allocatedSet.has(id),
      ...(deltaVal !== undefined ? { power: deltaVal, deltaDps: deltaVal } : {}),
      ...(dpsPct !== undefined ? { dpsPct } : {}),
      deltas,
    });
  }

  return {
    stat: statKey,
    classId: readNumberOr(char, "classId", 0),
    className: readStringOr(char, "className") || "Unknown",
    weaponSet: 0,
    report,
  };
}

export function mapTreeViewToTopology(
  treeView: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const rawNodes = isUnknownArray(treeView.nodes) ? treeView.nodes : [];
  const rawConns = isUnknownArray(treeView.connections) ? treeView.connections : [];
  const adj = new Map<number, Set<number>>();
  for (const c of rawConns) {
    if (!isRecord(c)) {
      continue;
    }
    const from = readOptionalNumber(c, "from");
    const to = readOptionalNumber(c, "to");
    if (from === undefined || to === undefined) {
      continue;
    }
    const f = Math.trunc(from);
    const t = Math.trunc(to);
    const sFrom = adj.get(f) ?? new Set<number>();
    sFrom.add(t);
    adj.set(f, sFrom);
    const sTo = adj.get(t) ?? new Set<number>();
    sTo.add(f);
    adj.set(t, sTo);
  }

  const nodes: Record<string, unknown>[] = [];
  for (const rn of rawNodes) {
    if (!isRecord(rn)) {
      continue;
    }
    const idRaw = readOptionalNumber(rn, "id");
    if (idRaw === undefined) {
      continue;
    }
    const id = Math.trunc(idRaw);
    const kind = readStringOr(rn, "kind");
    const stats = isUnknownArray(rn.stats)
      ? rn.stats.filter((s): s is string => typeof s === "string")
      : [];
    const asc = readOptionalString(rn, "ascendancy");
    nodes.push({
      id,
      name: readStringOr(rn, "name"),
      kind,
      isNotable: kind === "notable",
      isKeystone: kind === "keystone",
      isJewelSocket: kind === "jewel_socket",
      isClassStart: kind === "class_start",
      isAscendancyStart: kind === "ascendancy_start",
      ...(asc !== undefined ? { ascendancyName: asc } : {}),
      x: readNumberOr(rn, "x", 0),
      y: readNumberOr(rn, "y", 0),
      stats,
      out: [...(adj.get(id) ?? [])],
    });
  }

  return {
    treeVersion: readStringOr(treeView, "treeVersion") || "0_5",
    gameVersion: readStringOr(treeView, "gameVersion"),
    classes: isUnknownArray(treeView.classes) ? treeView.classes : [],
    nodes,
  };
}

export function extractEvaluateNotPorted(
  evalRes: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | undefined {
  return isRecord(evalRes.notPorted) ? evalRes.notPorted : undefined;
}

export function readOptionalFiniteOrBoolean(
  params: Readonly<Record<string, unknown>>,
  key: string,
): number | boolean | string | undefined {
  const val = params[key];
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "boolean" || typeof val === "string") return val;
  return undefined;
}

export function isEditIgnoredWarning(rawWarnings: unknown): string | null {
  if (!isUnknownArray(rawWarnings)) {
    return null;
  }
  for (const w of rawWarnings) {
    if (!isRecord(w) || readOptionalString(w, "code") !== "edit_ignored") {
      continue;
    }
    const params = isRecord(w.params) ? w.params : {};
    return readOptionalString(params, "reason") ?? "edit_ignored";
  }
  return null;
}

export function isBoolField(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): boolean | undefined {
  return readOptionalBoolean(obj, key);
}
