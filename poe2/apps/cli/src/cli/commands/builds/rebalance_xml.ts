// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { parseBuildInfoFromXml } from "@pob4agents/analyzer";
import { decodeXmlEntities, readXmlAttr } from "@pob4agents/build-import/pure";
import {
  AppError,
  EXIT_CODES,
  echoPath,
  isChaosInoculationFromStats,
  isRecord,
  shareCodeToXml,
} from "@pob4agents/core";
import { scanXmlOpenTags, scanXmlTagBlocks, validateBuildXml } from "@pob4agents/game-data";
import {
  type EquippedSlotAudit,
  isUnknownArray,
  type RuneInstillCatalog,
  resolveItemAugmentTypes,
  type StatSnapshot,
} from "@pob4agents/solvers";

const CATALYST_SLOTS: ReadonlySet<string> = new Set(["amulet", "ring 1", "ring 2"]);
const WEAPON_SLOT_NAMES: ReadonlySet<string> = new Set([
  "weapon 1",
  "weapon 2",
  "weapon 1 swap",
  "weapon 2 swap",
]);

function parsePlayerStats(xml: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const tag of scanXmlOpenTags(xml, "PlayerStat", { caseInsensitive: true })) {
    const key = readXmlAttr(tag.header, "stat")?.trim();
    const rawVal = readXmlAttr(tag.header, "value")?.trim();
    if (key !== undefined && key.length > 0 && rawVal !== undefined && rawVal.length > 0) {
      const num = Number(rawVal);
      if (Number.isFinite(num)) {
        out.set(key, num);
      }
    }
  }
  return out;
}

function extractItemMeta(raw: string): {
  readonly rarity: string;
  readonly name: string;
  readonly baseName: string;
  readonly itemType: string;
} {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0);
  let rarity = "Rare";
  let itemType = "";
  const headerNames: string[] = [];
  for (const ln of lines) {
    if (ln.startsWith("--------")) {
      break;
    }
    const rarM = /^Rarity:\s*(.+)$/i.exec(ln);
    if (rarM?.[1] !== undefined) {
      rarity = rarM[1].trim();
      continue;
    }
    const clsM = /^Item Class:\s*(.+)$/i.exec(ln);
    if (clsM?.[1] !== undefined) {
      itemType = clsM[1].trim();
      continue;
    }
    if (
      /^(?:Unique ID|Item Level|Quality|Sockets|Rune|LevelReq|Implicits|Crafted|Prefix|Suffix|Radius|Limited|Mirrored|Corrupted|Sanctified|Variant|Selected Variant):/i.test(
        ln,
      )
    ) {
      continue;
    }
    headerNames.push(ln);
  }
  const name = headerNames[0] ?? "";
  const baseName = headerNames.length >= 2 ? (headerNames[1] ?? name) : name;
  return { rarity, name, baseName, itemType };
}

function accumulateTextStats(
  raw: string,
  acc: {
    fire: number;
    cold: number;
    lightning: number;
    chaos: number;
    str: number;
    dex: number;
    int: number;
    reqStr: number;
    reqDex: number;
    reqInt: number;
    spirit: number;
  },
): void {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  for (const rawLine of lines) {
    const ln = rawLine.replace(/^\{[^}]+\}/g, "").trim();
    if (ln.length === 0) continue;

    const allEle = /\+(\d+)%\s+to\s+all\s+Elemental\s+Resistances?/i.exec(ln);
    if (allEle?.[1] !== undefined) {
      const v = Number.parseInt(allEle[1], 10);
      acc.fire += v;
      acc.cold += v;
      acc.lightning += v;
      continue;
    }
    const allRes = /\+(\d+)%\s+to\s+all\s+Resistances?/i.exec(ln);
    if (allRes?.[1] !== undefined) {
      const v = Number.parseInt(allRes[1], 10);
      acc.fire += v;
      acc.cold += v;
      acc.lightning += v;
      acc.chaos += v;
      continue;
    }
    const dualRes =
      /\+(\d+)%\s+to\s+(Fire|Cold|Lightning|Chaos)\s+and\s+(Fire|Cold|Lightning|Chaos)\s+Resistances?/i.exec(
        ln,
      );
    if (dualRes?.[1] !== undefined && dualRes[2] !== undefined && dualRes[3] !== undefined) {
      const v = Number.parseInt(dualRes[1], 10);
      for (const ele of [dualRes[2].toLowerCase(), dualRes[3].toLowerCase()]) {
        if (ele === "fire") acc.fire += v;
        if (ele === "cold") acc.cold += v;
        if (ele === "lightning") acc.lightning += v;
        if (ele === "chaos") acc.chaos += v;
      }
      continue;
    }
    const singleRes = /([+-]\d+)%\s+to\s+(Fire|Cold|Lightning|Chaos)\s+Resistance/i.exec(ln);
    if (singleRes?.[1] !== undefined && singleRes[2] !== undefined) {
      const v = Number.parseInt(singleRes[1], 10);
      const ele = singleRes[2].toLowerCase();
      if (ele === "fire") acc.fire += v;
      if (ele === "cold") acc.cold += v;
      if (ele === "lightning") acc.lightning += v;
      if (ele === "chaos") acc.chaos += v;
      continue;
    }
    const allAttr = /\+(\d+)\s+to\s+all\s+Attributes/i.exec(ln);
    if (allAttr?.[1] !== undefined) {
      const v = Number.parseInt(allAttr[1], 10);
      acc.str += v;
      acc.dex += v;
      acc.int += v;
      continue;
    }
    const singleAttr = /\+(\d+)\s+to\s+(Strength|Dexterity|Intelligence)/i.exec(ln);
    if (singleAttr?.[1] !== undefined && singleAttr[2] !== undefined) {
      const v = Number.parseInt(singleAttr[1], 10);
      const attr = singleAttr[2].toLowerCase();
      if (attr === "strength") acc.str += v;
      if (attr === "dexterity") acc.dex += v;
      if (attr === "intelligence") acc.int += v;
      continue;
    }
    const spiritM = /\+(\d+)\s+to\s+Spirit/i.exec(ln);
    if (spiritM?.[1] !== undefined) {
      acc.spirit += Number.parseInt(spiritM[1], 10);
    }
    const reqStrM = /^Str:\s*(\d+)/i.exec(ln);
    if (reqStrM?.[1] !== undefined)
      acc.reqStr = Math.max(acc.reqStr, Number.parseInt(reqStrM[1], 10));
    const reqDexM = /^Dex:\s*(\d+)/i.exec(ln);
    if (reqDexM?.[1] !== undefined)
      acc.reqDex = Math.max(acc.reqDex, Number.parseInt(reqDexM[1], 10));
    const reqIntM = /^Int:\s*(\d+)/i.exec(ln);
    if (reqIntM?.[1] !== undefined)
      acc.reqInt = Math.max(acc.reqInt, Number.parseInt(reqIntM[1], 10));
  }
}

export interface OfflineBuildLoadResult {
  readonly kind: "json" | "xml";
  readonly rawText: string;
  readonly sourceLabel: string;
}

export function loadOfflineBuildInput(rawSpec: string, cwd: string): OfflineBuildLoadResult {
  const trimmed = rawSpec.trim();
  const withoutAt = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  if (withoutAt.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "--build requires a non-empty path or payload.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }

  let content = withoutAt;
  let sourceLabel = "inline";
  if (!withoutAt.startsWith("{") && !withoutAt.startsWith("<") && !withoutAt.includes("\n")) {
    const resolved = path.resolve(cwd, withoutAt);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      content = fs.readFileSync(resolved, "utf8");
      sourceLabel = path.basename(resolved);
    } else if (!/^[A-Za-z0-9_-]{32,}$/.test(withoutAt)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Build file not found: '${echoPath(resolved)}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }

  const clean = content.replace(/^\uFEFF/, "").trim();
  if (clean.startsWith("{")) {
    return { kind: "json", rawText: clean, sourceLabel };
  }
  const xml = clean.startsWith("<") ? clean : shareCodeToXml(clean);
  validateBuildXml(xml, { expectedGame: "poe2", sourceHint: sourceLabel });
  return { kind: "xml", rawText: xml, sourceLabel };
}

export interface XmlFixGapsExtraction {
  readonly snap: StatSnapshot;
  readonly slots: readonly EquippedSlotAudit[];
  readonly baselineSource: "xml_player_stats" | "xml_item_estimate";
  readonly warning: string | null;
}

export function parsePlayerStatsFromXml(xml: string): Record<string, number> {
  const map = parsePlayerStats(xml);
  const out: Record<string, number> = {};
  for (const [k, v] of map.entries()) {
    out[k] = v;
  }
  return out;
}

export function extractOfflineFixGapsFromXml(
  xml: string,
  catalog: RuneInstillCatalog,
): XmlFixGapsExtraction {
  const buildInfo = parseBuildInfoFromXml(xml);
  const pstats = parsePlayerStats(xml);
  const itemsBlock = scanXmlTagBlocks(xml, "Items", { caseInsensitive: true })[0]?.inner ?? "";

  const slotById = new Map<number, string>();
  for (const slotTag of scanXmlOpenTags(itemsBlock, "Slot", { caseInsensitive: true })) {
    const sname = readXmlAttr(slotTag.header, "name")?.trim() ?? "";
    const iidRaw = readXmlAttr(slotTag.header, "itemId")?.trim();
    const iid = iidRaw !== undefined && /^\d+$/.test(iidRaw) ? Number.parseInt(iidRaw, 10) : 0;
    if (sname.length > 0 && iid > 0 && !slotById.has(iid)) {
      slotById.set(iid, sname);
    }
  }

  const acc = {
    fire: -50,
    cold: -50,
    lightning: -50,
    chaos: 0,
    str: 20,
    dex: 20,
    int: 20,
    reqStr: 0,
    reqDex: 0,
    reqInt: 0,
    spirit: 100,
  };

  const slots: EquippedSlotAudit[] = [];
  for (const itemBlock of scanXmlTagBlocks(itemsBlock, "Item", { caseInsensitive: true })) {
    if (itemBlock.selfClosing) {
      continue;
    }
    const idRaw = readXmlAttr(itemBlock.header, "id")?.trim();
    const itemId = idRaw !== undefined && /^\d+$/.test(idRaw) ? Number.parseInt(idRaw, 10) : 0;
    const slotName = slotById.get(itemId);
    const rawText = decodeXmlEntities(itemBlock.inner.trim());

    if (slotName === undefined) {
      continue;
    }
    const meta = extractItemMeta(rawText);
    accumulateTextStats(rawText, acc);
    const parity = resolveItemAugmentTypes({
      itemType: meta.itemType || slotName,
      rawText,
      baseName: meta.baseName,
      socketBoundNames: catalog.socketBoundNames,
    });
    const boundRunes = parity.lockedSocketIndices
      .map((idx) => parity.existingRunes[idx])
      .filter((rn): rn is string => typeof rn === "string" && rn.length > 0);
    const editableSocketCount = parity.isMirrored
      ? 0
      : Math.max(0, parity.runeSocketCount - boundRunes.length);
    const slotLow = slotName.toLowerCase();
    slots.push({
      slotName,
      itemId,
      name: meta.name || meta.baseName || slotName,
      baseName: meta.baseName,
      rarity: meta.rarity,
      itemType: meta.itemType || slotName,
      rawText,
      parity,
      editableSocketCount,
      preservedBoundRunes: boundRunes,
      catalystEligible: CATALYST_SLOTS.has(slotLow) && !parity.isMirrored,
      isWeaponSlot: WEAPON_SLOT_NAMES.has(slotLow),
    });
  }

  let customMods: string | undefined;
  for (const inp of scanXmlOpenTags(xml, "Input", { caseInsensitive: true })) {
    if (readXmlAttr(inp.header, "name")?.trim().toLowerCase() === "custommods") {
      customMods = readXmlAttr(inp.header, "string");
      break;
    }
  }
  if (customMods !== undefined && customMods.length > 0) {
    accumulateTextStats(customMods, acc);
  }

  const hasPlayerStats =
    pstats.has("FireResist") || pstats.has("ColdResist") || pstats.has("LightningResist");

  const fireMax = pstats.get("FireResistMax") ?? 75;
  const coldMax = pstats.get("ColdResistMax") ?? 75;
  const lightningMax = pstats.get("LightningResistMax") ?? 75;
  const rawChaosMaxHitInf = scanXmlOpenTags(xml, "PlayerStat", { caseInsensitive: true }).some(
    (tag) =>
      readXmlAttr(tag.header, "stat")?.trim() === "ChaosMaximumHitTaken" &&
      /^inf(?:inity)?$/i.test(readXmlAttr(tag.header, "value")?.trim() ?? ""),
  );
  const xmlLife = pstats.get("Life");
  const xmlEs = pstats.get("EnergyShield") ?? 0;
  const rawChaosTotal = hasPlayerStats ? (pstats.get("ChaosResist") ?? 0) : acc.chaos;
  const chaosImmune =
    rawChaosMaxHitInf ||
    (xmlLife !== undefined && xmlLife > 0 && xmlLife <= 1 && (xmlEs > 0 || rawChaosTotal >= 100));
  const chaosMax = chaosImmune ? 100 : (pstats.get("ChaosResistMax") ?? 75);

  const fireTotal = hasPlayerStats
    ? (pstats.get("FireResist") ?? 0) + Math.max(0, pstats.get("FireOvercap") ?? 0)
    : acc.fire;
  const coldTotal = hasPlayerStats
    ? (pstats.get("ColdResist") ?? 0) + Math.max(0, pstats.get("ColdOvercap") ?? 0)
    : acc.cold;
  const lightningTotal = hasPlayerStats
    ? (pstats.get("LightningResist") ?? 0) + Math.max(0, pstats.get("LightningOvercap") ?? 0)
    : acc.lightning;
  const chaosTotal = chaosImmune ? 100 : rawChaosTotal;

  const spiritTotal = pstats.get("Spirit") ?? acc.spirit;
  const spiritUnreserved = pstats.get("SpiritUnreserved") ?? spiritTotal;

  const snap: StatSnapshot = {
    level: buildInfo.level,
    ascendancy: buildInfo.ascendClassName,
    strVal: pstats.get("Str") ?? acc.str,
    reqStr: pstats.get("ReqStr") ?? acc.reqStr,
    dexVal: pstats.get("Dex") ?? acc.dex,
    reqDex: pstats.get("ReqDex") ?? acc.reqDex,
    intVal: pstats.get("Int") ?? acc.int,
    reqInt: pstats.get("ReqInt") ?? acc.reqInt,
    fireTotal,
    fireMax,
    coldTotal,
    coldMax,
    lightningTotal,
    lightningMax,
    chaosTotal,
    chaosMax,
    ...(chaosImmune ? { chaosImmune: true as const } : {}),
    spiritTotal,
    spiritReserved: Math.max(0, spiritTotal - spiritUnreserved),
    spiritUnreserved,
    combinedDps: pstats.get("CombinedDPS") ?? pstats.get("FullDPS") ?? pstats.get("TotalDPS") ?? 0,
    totalEhp: pstats.get("TotalEHP") ?? 0,
    giantsBlood: false,
    ws2ReqStr: 0,
    ws2ReqDex: 0,
    ws2ReqInt: 0,
    ws2StrVal: null,
    ws2DexVal: null,
    ws2IntVal: null,
  };

  return {
    snap,
    slots,
    baselineSource: hasPlayerStats ? "xml_player_stats" : "xml_item_estimate",
    warning: hasPlayerStats
      ? null
      : "[offline-xml-estimate] Input XML had no cached <PlayerStat> resistance/attribute totals; estimated baseline from equipped items (-50% elemental fallback, 100 Spirit baseline; 1.0 Acts 5-6 campaign rewards/penalties require live engine). Run 'pob2 load <xml> && pob2 fix-gaps' for exact engine-verified stats.",
  };
}

export function pickOptionalSummaryNum(
  root: Readonly<Record<string, unknown>>,
  nested: Readonly<Record<string, unknown>> | undefined,
  keys: readonly string[],
): number | undefined {
  for (const key of keys) {
    if (Object.hasOwn(root, key)) {
      const a = root[key];
      if (typeof a === "number" && Number.isFinite(a)) {
        return a;
      }
    }
    if (nested !== undefined && Object.hasOwn(nested, key)) {
      const b = nested[key];
      if (typeof b === "number" && Number.isFinite(b)) {
        return b;
      }
    }
  }
  return undefined;
}

export function pickSummaryNum(
  root: Readonly<Record<string, unknown>>,
  nested: Readonly<Record<string, unknown>> | undefined,
  keys: readonly string[],
  fallback: number,
): number {
  return pickOptionalSummaryNum(root, nested, keys) ?? fallback;
}

export function statSnapshotFromBuildSummary(raw: unknown): StatSnapshot {
  if (!isRecord(raw)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Build summary JSON must be an object.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const root = isRecord(raw.summary) ? raw.summary : raw;
  const audit = isRecord(raw.audit) ? raw.audit : undefined;
  const auditRes =
    audit !== undefined && isRecord(audit.resistances) && isRecord(audit.resistances.elements)
      ? audit.resistances.elements
      : undefined;
  const build = isRecord(root.build) ? root.build : undefined;
  const def = isRecord(root.defence) ? root.defence : undefined;
  const off = isRecord(root.offence) ? root.offence : undefined;
  const core = isRecord(root.coreStats)
    ? root.coreStats
    : isRecord(root.stats)
      ? root.stats
      : undefined;
  const mergedDef: Record<string, unknown> = { ...(core ?? {}), ...(def ?? {}) };

  const readAuditElem = (
    elem: "Fire" | "Cold" | "Lightning" | "Chaos",
    field: "total" | "cap",
  ): number | undefined => {
    const entry = auditRes?.[elem];
    if (!isRecord(entry)) return undefined;
    const v = entry[field];
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
  };

  const fireMax =
    readAuditElem("Fire", "cap") ??
    pickSummaryNum(root, mergedDef, ["fireMax", "FireResistMax"], 75);
  const coldMax =
    readAuditElem("Cold", "cap") ??
    pickSummaryNum(root, mergedDef, ["coldMax", "ColdResistMax"], 75);
  const lightningMax =
    readAuditElem("Lightning", "cap") ??
    pickSummaryNum(root, mergedDef, ["lightningMax", "LightningResistMax"], 75);
  const chaosMax =
    readAuditElem("Chaos", "cap") ??
    pickSummaryNum(root, mergedDef, ["chaosMax", "ChaosResistMax"], 75);

  const resolveElemTotal = (
    elem: "Fire" | "Cold" | "Lightning",
    totalKeys: readonly string[],
    cappedKeys: readonly string[],
    overcapKeys: readonly string[],
  ): number => {
    const fromAudit = readAuditElem(elem, "total");
    if (fromAudit !== undefined) {
      return fromAudit;
    }
    const directTotal = pickOptionalSummaryNum(root, mergedDef, totalKeys);
    if (directTotal !== undefined) {
      return directTotal;
    }
    const capped = pickOptionalSummaryNum(root, mergedDef, cappedKeys) ?? 75;
    const overcap = pickOptionalSummaryNum(root, mergedDef, overcapKeys) ?? 0;
    return capped + Math.max(0, overcap);
  };

  const fireTotal = resolveElemTotal(
    "Fire",
    ["fireTotal", "FireResistTotal"],
    ["fireResist", "FireResist", "fire"],
    ["fireOvercap", "FireResistOverCap", "FireOvercap"],
  );
  const coldTotal = resolveElemTotal(
    "Cold",
    ["coldTotal", "ColdResistTotal"],
    ["coldResist", "ColdResist", "cold"],
    ["coldOvercap", "ColdResistOverCap", "ColdOvercap"],
  );
  const lightningTotal = resolveElemTotal(
    "Lightning",
    ["lightningTotal", "LightningResistTotal"],
    ["lightningResist", "LightningResist", "lightning"],
    ["lightningOvercap", "LightningResistOverCap", "LightningOvercap"],
  );
  const rawChaosTotal =
    readAuditElem("Chaos", "total") ??
    pickSummaryNum(
      root,
      mergedDef,
      ["chaosTotal", "ChaosResistTotal", "chaosResist", "ChaosResist"],
      0,
    );
  const auditEsCi = audit !== undefined && isRecord(audit.esChaosCi) ? audit.esChaosCi : undefined;
  const summaryLife = pickOptionalSummaryNum(root, mergedDef, ["life", "Life"]);
  const summaryEs = pickOptionalSummaryNum(root, mergedDef, ["energyShield", "EnergyShield", "es"]);
  const chaosImmune = isChaosInoculationFromStats({
    life: summaryLife,
    energyShield: summaryEs,
    chaosResist: Math.min(rawChaosTotal, 100),
    explicitFlag:
      root.isCI === true ||
      root.chaosImmune === true ||
      mergedDef.isCI === true ||
      mergedDef.chaosImmune === true ||
      auditEsCi?.isCI === true ||
      auditEsCi?.chaosImmune === true,
  });
  const chaosTotal = chaosImmune ? 100 : rawChaosTotal;
  const effectiveChaosMax = chaosImmune ? 100 : chaosMax;

  const spiritTotal = pickSummaryNum(root, mergedDef, ["spiritTotal", "Spirit", "spirit"], 100);
  const spiritReserved = pickSummaryNum(root, mergedDef, ["spiritReserved", "SpiritReserved"], 0);
  const spiritUnreserved = pickSummaryNum(
    root,
    mergedDef,
    ["spiritUnreserved", "SpiritUnreserved"],
    spiritTotal - spiritReserved,
  );

  const level = pickSummaryNum(root, build, ["level"], 90);
  const ascendancy =
    (typeof root.ascendancy === "string"
      ? root.ascendancy
      : typeof build?.ascendClassName === "string"
        ? build.ascendClassName
        : "") ?? "";

  let reqStr = pickSummaryNum(root, mergedDef, ["reqStr", "ReqStr"], 0);
  let reqDex = pickSummaryNum(root, mergedDef, ["reqDex", "ReqDex"], 0);
  let reqInt = pickSummaryNum(root, mergedDef, ["reqInt", "ReqInt"], 0);
  const rawHints = isRecord(raw.treeHealthHints) ? raw.treeHealthHints : undefined;
  if (rawHints !== undefined && isUnknownArray(rawHints.attributeDeficits)) {
    for (const d of rawHints.attributeDeficits) {
      if (!isRecord(d) || typeof d.required !== "number") continue;
      if (d.attribute === "Str") reqStr = Math.max(reqStr, d.required);
      if (d.attribute === "Dex") reqDex = Math.max(reqDex, d.required);
      if (d.attribute === "Int") reqInt = Math.max(reqInt, d.required);
    }
  }

  return {
    level,
    ascendancy,
    strVal: pickSummaryNum(root, mergedDef, ["strVal", "Str"], 100),
    reqStr,
    dexVal: pickSummaryNum(root, mergedDef, ["dexVal", "Dex"], 100),
    reqDex,
    intVal: pickSummaryNum(root, mergedDef, ["intVal", "Int"], 100),
    reqInt,
    fireTotal,
    fireMax,
    coldTotal,
    coldMax,
    lightningTotal,
    lightningMax,
    chaosTotal,
    chaosMax: effectiveChaosMax,
    ...(chaosImmune ? { chaosImmune: true as const } : {}),
    spiritTotal,
    spiritReserved,
    spiritUnreserved,
    combinedDps: pickSummaryNum(root, off, ["combinedDps", "primaryDps", "CombinedDPS"], 0),
    totalEhp: pickSummaryNum(root, mergedDef, ["totalEhp", "TotalEHP"], 0),
    giantsBlood: root.giantsBlood === true,
    ws2ReqStr: pickSummaryNum(root, mergedDef, ["ws2ReqStr"], 0),
    ws2ReqDex: pickSummaryNum(root, mergedDef, ["ws2ReqDex"], 0),
    ws2ReqInt: pickSummaryNum(root, mergedDef, ["ws2ReqInt"], 0),
    ws2StrVal: typeof root.ws2StrVal === "number" ? root.ws2StrVal : null,
    ws2DexVal: typeof root.ws2DexVal === "number" ? root.ws2DexVal : null,
    ws2IntVal: typeof root.ws2IntVal === "number" ? root.ws2IntVal : null,
  };
}
