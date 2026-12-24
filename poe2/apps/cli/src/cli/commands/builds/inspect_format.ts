// SPDX-License-Identifier: GPL-3.0-only

import {
  isRecord,
  isUnknownArray,
  ownValue,
  readBooleanOr,
  readNumberOr,
  readStringOr,
  stripPobColorCodes,
} from "@pob4agents/core";
import { isTwoHandBlockingOffhand, VALID_POE2_EQUIPMENT_SLOTS } from "@pob4agents/game-data";
import {
  isZhDisplayLang,
  pickLocalizedClassField,
  pickLocalizedField,
} from "../../display_lang.js";
import { collectEngineDiagnosticWarningTexts } from "./engine_warnings_format.js";
import { formatSquireItemsSectionMarkdown, formatSquireSummaryLine } from "./squire_format.js";

function readFiniteOptional(obj: Readonly<Record<string, unknown>>, key: string): number | null {
  const v = ownValue(obj, key);
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function formatSingleResist(
  label: string,
  val: number,
  overcap: number | null,
  isCi = false,
): string {
  if (isCi) {
    return `${label} 100% (CI)`;
  }
  if (overcap !== null && overcap > 0) {
    return `${label} ${val}% (+${Math.round(overcap)}%)`;
  }
  return `${label} ${val}%`;
}

/**
 * PoE2 1.0 transition boundary footer, read from the same `versionStamp` the `--json` envelope
 * carries (`buildVersionStamp` in `@pob4agents/analyzer`). A build on the simulated target
 * (`reviewStatus === "ok"`) emits nothing, so `0_5` text output stays byte-identical.
 */
export function formatReviewBoundaryLine(res: Readonly<Record<string, unknown>>): string | null {
  const stamp = isRecord(res.versionStamp) ? res.versionStamp : null;
  if (stamp === null || stamp.reviewStatus !== "[待复核]") {
    return null;
  }
  const reason = readStringOr(stamp, "reviewReason").trim();
  return reason.length > 0 ? `[待复核] ${reason}` : "[待复核]";
}

/** Appends the transition boundary footer as the last text line (no-op when the build is on target). */
export function appendReviewBoundaryLine(
  text: string,
  res: Readonly<Record<string, unknown>>,
): string {
  const line = formatReviewBoundaryLine(res);
  return line === null ? text : `${text}\n\n${line}`;
}

export function formatSummaryMarkdown(
  res: Readonly<Record<string, unknown>>,
  auditContext?: Readonly<Record<string, unknown>>,
  lang = "en",
): string {
  const build = isRecord(res.build) ? res.build : {};
  const def = isRecord(res.defence) ? res.defence : {};
  const cls = pickLocalizedClassField(build, "classNameZh", "className", lang, "Unknown");
  const asc = pickLocalizedClassField(build, "ascendClassNameZh", "ascendClassName", lang, "");
  const lvl = readNumberOr(build, "level", 1);
  const dpsKey = readStringOr(res, "primaryDpsKey", "CombinedDPS");
  const dps = readNumberOr(res, "primaryDps", 0);
  const ehp = readNumberOr(res, "totalEhp", 0);
  const life = readNumberOr(res, "life", 0);
  const spirit = readNumberOr(res, "spirit", 0);
  const energyShield = readNumberOr(def, "EnergyShield", 0);
  const fRes = readNumberOr(def, "FireResist", 0);
  const cRes = readNumberOr(def, "ColdResist", 0);
  const lRes = readNumberOr(def, "LightningResist", 0);
  const chRes = readNumberOr(def, "ChaosResist", 0);

  const auditResists =
    auditContext !== undefined &&
    isRecord(auditContext.resistances) &&
    isRecord(auditContext.resistances.elements)
      ? auditContext.resistances.elements
      : null;
  const auditEsCi =
    auditContext !== undefined && isRecord(auditContext.esChaosCi) ? auditContext.esChaosCi : null;
  const resolveOvercap = (el: "Fire" | "Cold" | "Lightning" | "Chaos"): number | null => {
    const direct = readFiniteOptional(def, `${el}ResistOverCap`);
    if (direct !== null) {
      return direct;
    }
    if (auditResists !== null && isRecord(auditResists[el])) {
      return readFiniteOptional(auditResists[el], "overcapBuffer");
    }
    return null;
  };
  const isCI =
    (auditEsCi !== null && readBooleanOr(auditEsCi, "isCI", false)) ||
    (life <= 1 && (energyShield > 0 || chRes === 100));

  const resistLine = [
    formatSingleResist("Fire", fRes, resolveOvercap("Fire")),
    formatSingleResist("Cold", cRes, resolveOvercap("Cold")),
    formatSingleResist("Lightning", lRes, resolveOvercap("Lightning")),
    formatSingleResist("Chaos", chRes, resolveOvercap("Chaos"), isCI),
  ].join(" / ");

  const armour = readNumberOr(def, "Armour", 0);
  const evasion = readNumberOr(def, "Evasion", 0);
  const evadeChance = readNumberOr(def, "EvadeChance", 0);
  const deflectChance =
    readFiniteOptional(def, "DeflectChance") ?? readFiniteOptional(def, "DeflectionChance") ?? 0;
  const blockChance = readNumberOr(def, "EffectiveBlockChance", 0);
  const defParts: string[] = [];
  if (energyShield > 0) {
    defParts.push(`ES ${Math.round(energyShield)}`);
  }
  if (armour > 0) {
    defParts.push(`Armour ${Math.round(armour)}`);
  }
  if (evasion > 0 || evadeChance > 0) {
    defParts.push(
      evadeChance > 0
        ? `Evasion ${Math.round(evasion)} (${Math.round(evadeChance)}%)`
        : `Evasion ${Math.round(evasion)}`,
    );
  }
  if (deflectChance > 0) {
    defParts.push(`Deflect ${Math.round(deflectChance)}%`);
  }
  if (blockChance > 0) {
    defParts.push(`Block ${Math.round(blockChance)}%`);
  }

  const physHit = readFiniteOptional(def, "PhysicalMaximumHitTaken");
  const fireHit = readFiniteOptional(def, "FireMaximumHitTaken");
  const coldHit = readFiniteOptional(def, "ColdMaximumHitTaken");
  const lightHit = readFiniteOptional(def, "LightningMaximumHitTaken");
  const eleHits = [fireHit, coldHit, lightHit].filter((v): v is number => v !== null && v > 0);
  const eleHit =
    readFiniteOptional(def, "EleMaxHit") ?? (eleHits.length > 0 ? Math.min(...eleHits) : null);
  const explicitChaosImmune =
    readBooleanOr(def, "chaosImmune", false) ||
    (auditEsCi !== null && readBooleanOr(auditEsCi, "chaosImmune", false));
  const chaosHit = readFiniteOptional(def, "ChaosMaximumHitTaken");
  const showChaosImmune = explicitChaosImmune || (isCI && (chaosHit === null || chaosHit <= 0));
  const maxHitParts: string[] = [];
  if (physHit !== null && physHit > 0) {
    maxHitParts.push(`Phys ${Math.round(physHit)}`);
  }
  if (eleHit !== null && eleHit > 0) {
    maxHitParts.push(`Ele ${Math.round(eleHit)}`);
  }
  if (showChaosImmune) {
    maxHitParts.push(isZhDisplayLang(lang) ? "Chaos 免疫 (CI)" : "Chaos Immune (CI)");
  } else if (chaosHit !== null && chaosHit > 0) {
    maxHitParts.push(`Chaos ${Math.round(chaosHit)}`);
  }

  const momPct =
    readFiniteOptional(def, "sharedMindOverMatter") ??
    (auditEsCi !== null ? readFiniteOptional(auditEsCi, "sharedMindOverMatter") : null) ??
    0;
  const mana =
    readFiniteOptional(def, "Mana") ??
    (auditEsCi !== null ? readFiniteOptional(auditEsCi, "mana") : null) ??
    0;
  const manaUnres =
    readFiniteOptional(def, "ManaUnreserved") ??
    (auditEsCi !== null ? readFiniteOptional(auditEsCi, "manaUnreserved") : null) ??
    mana;
  const lifeUnres =
    readFiniteOptional(def, "LifeUnreserved") ??
    (auditEsCi !== null ? readFiniteOptional(auditEsCi, "lifeUnreserved") : null);
  const manaRegen =
    readFiniteOptional(def, "ManaRegenRecovery") ??
    (auditEsCi !== null ? readFiniteOptional(auditEsCi, "manaRegenRecovery") : null);
  const manaRecoup =
    readFiniteOptional(def, "ManaRecoup") ??
    (auditEsCi !== null ? readFiniteOptional(auditEsCi, "manaRecoup") : null) ??
    0;
  const isManaPrimarySurvival =
    momPct > 0 || (mana >= 1500 && mana >= Math.max(life, energyShield) * 1.5);
  const momLineParts: string[] = [];
  if (isManaPrimarySurvival) {
    if (momPct > 0) {
      momLineParts.push(`MoM ${Math.round(momPct)}%`);
    }
    if (mana > 0) {
      momLineParts.push(`Mana ${Math.round(mana)} (unres ${Math.round(manaUnres)})`);
    }
    if (lifeUnres !== null && (momPct > 0 || Math.abs(lifeUnres - life) >= 1)) {
      momLineParts.push(`LifeUnreserved ${Math.round(lifeUnres)}/${Math.round(life)}`);
    }
    if (manaRegen !== null) {
      momLineParts.push(`ManaRegen ${manaRegen.toFixed(1)}/s`);
    }
    if (manaRecoup > 0) {
      momLineParts.push(`ManaRecoup ${Math.round(manaRecoup)}%`);
    }
  }
  const momSummaryLine =
    momLineParts.length > 0
      ? `- ${momPct > 0 ? "MoM Survival" : "Mana Pool"}: ${momLineParts.join(" | ")}`
      : null;

  const lines = [
    `### PoE2 Build Summary — ${cls}${asc ? ` (${asc})` : ""} Lv${lvl}`,
    `- ${dpsKey}: **${dps.toFixed(1)}** | TotalEHP: **${ehp.toFixed(1)}** | Life: **${life.toFixed(0)}** | Spirit: **${spirit.toFixed(0)}**`,
    `- Resists: ${resistLine}`,
    ...(defParts.length > 0 ? [`- Defences: ${defParts.join(" | ")}`] : []),
    ...(momSummaryLine !== null ? [momSummaryLine] : []),
    ...(maxHitParts.length > 0 ? [`- MaxHit: ${maxHitParts.join(" / ")}`] : []),
  ];
  const warns: readonly unknown[] = isUnknownArray(res.warnings) ? res.warnings : [];
  const seenWarns = new Set<string>();
  for (const w of warns) {
    if (typeof w === "string") {
      const text = w.trim();
      if (text.length > 0 && !seenWarns.has(text)) {
        seenWarns.add(text);
        lines.push(`- [warning] ${text}`);
      }
    }
  }
  for (const text of collectEngineDiagnosticWarningTexts(res.engineDiagnostics, seenWarns)) {
    lines.push(`- [engine] ${text}`);
  }
  const erNotice = readStringOr(res, "entwinedRealitiesNotice").trim();
  if (erNotice.length > 0) {
    lines.push(`- [1.0.1 preview] ${erNotice}`);
  }
  const squireLine = formatSquireSummaryLine(res.squire, lang);
  if (squireLine.length > 0) {
    lines.push(squireLine);
  }
  return lines.join("\n");
}

export function formatNodePowerMarkdown(raw: unknown, lang = "en"): string {
  if (!isRecord(raw)) {
    return "";
  }
  const topNodes = isUnknownArray(raw.topNodes)
    ? raw.topNodes
    : isUnknownArray(raw.report)
      ? raw.report.filter((r) => isRecord(r) && r.allocated !== true).slice(0, 10)
      : [];
  const stat = readStringOr(raw, "stat", "CombinedDPS");
  const cls = pickLocalizedClassField(raw, "classNameZh", "className", lang, "");
  const clsSuffix = cls.length > 0 ? ` | ${cls}` : "";
  const lines = [`#### PoE2 Node Power (${stat}${clsSuffix}, top ${topNodes.length})`];
  if (topNodes.length === 0) {
    lines.push("- (no unallocated node power candidates)");
    return lines.join("\n");
  }
  for (let i = 0; i < Math.min(topNodes.length, 10); i += 1) {
    const row = topNodes[i];
    if (!isRecord(row)) continue;
    const nid = Math.trunc(readNumberOr(row, "id", readNumberOr(row, "nodeId", 0)));
    const name = stripPobColorCodes(
      pickLocalizedField(row, ["nameZh"], ["name", "dn"], lang, `Node_${nid}`),
    );
    const powerStr = stripPobColorCodes(
      readStringOr(row, "powerStr").trim() || readNumberOr(row, "power", 0).toFixed(1),
    );
    const pathPowerStr = stripPobColorCodes(readStringOr(row, "pathPowerStr").trim());
    const pathDist = readFiniteOptional(row, "pathDist");
    const distPart =
      pathDist !== null && pathDist > 0
        ? ` | ${Math.trunc(pathDist)} pt${Math.trunc(pathDist) === 1 ? "" : "s"}`
        : "";
    const pathPart = pathPowerStr.length > 0 ? ` | ${pathPowerStr}/pt` : "";
    lines.push(`- #${i + 1} ${name} (#${nid}): ${powerStr}${distPart}${pathPart}`);
  }
  const sockSummary = isRecord(raw.socketSummary) ? raw.socketSummary : null;
  const nearbySockets = isUnknownArray(raw.nearbySockets)
    ? raw.nearbySockets.filter((s): s is Record<string, unknown> => isRecord(s))
    : [];
  if (sockSummary !== null || nearbySockets.length > 0) {
    const emptyIds =
      sockSummary !== null && isUnknownArray(sockSummary.allocatedEmptyIds)
        ? sockSummary.allocatedEmptyIds.filter((x): x is number => typeof x === "number")
        : [];
    const allocTotal = sockSummary !== null ? readNumberOr(sockSummary, "allocatedTotal", 0) : 0;
    const allocOcc = sockSummary !== null ? readNumberOr(sockSummary, "allocatedOccupied", 0) : 0;
    const unallocNearby = nearbySockets.filter((s) => s.allocated !== true).slice(0, 4);
    const nearbySummary = unallocNearby
      .map(
        (s) =>
          `#${Math.trunc(readNumberOr(s, "nodeId", 0))}(${Math.trunc(readNumberOr(s, "cost", 0))}pt)`,
      )
      .join(", ");
    const parts = [
      `allocated ${Math.trunc(allocOcc)}/${Math.trunc(allocTotal)} occupied`,
      ...(emptyIds.length > 0 ? [`empty=[${emptyIds.join(",")}]`] : []),
      ...(nearbySummary.length > 0 ? [`nearby=${nearbySummary}`] : []),
    ];
    lines.push(`- Jewel sockets: ${parts.join(" | ")}`);
  }
  return lines.join("\n");
}

function findMatchingSkillTitleZh(
  g: Readonly<Record<string, unknown>>,
  rawDisplayLabel: string,
  gemsRaw: readonly unknown[],
): string {
  const skillsRaw = isUnknownArray(g.skills) ? g.skills : [];
  for (const sk of skillsRaw) {
    if (!isRecord(sk)) continue;
    const skName = readStringOr(sk, "name").trim();
    const skZh = readStringOr(sk, "nameZh").trim();
    if (skZh.length > 0 && (skName === rawDisplayLabel || skillsRaw.length === 1)) {
      return skZh;
    }
  }
  for (const gem of gemsRaw) {
    if (!isRecord(gem) || gem.enabled === false) continue;
    const enName = readStringOr(gem, "nameSpec").trim() || readStringOr(gem, "name").trim();
    const zhName = readStringOr(gem, "nameZh").trim();
    if (zhName.length > 0 && enName === rawDisplayLabel) {
      return zhName;
    }
  }
  return "";
}

export function resolveSkillGroupLabel(
  g: Readonly<Record<string, unknown>>,
  lang = "en",
): {
  readonly title: string;
  readonly gemSummary: string;
} {
  const gemsRaw = isUnknownArray(g.gems) ? g.gems : isUnknownArray(g.gemList) ? g.gemList : [];
  const enabledNames: string[] = [];
  const detailedGems: string[] = [];
  for (const gem of gemsRaw) {
    if (!isRecord(gem) || gem.enabled === false) continue;
    const nm = pickLocalizedField(gem, ["nameZh"], ["nameSpec", "name"], lang);
    if (nm.length === 0) continue;
    enabledNames.push(nm);
    const lv = readFiniteOptional(gem, "level");
    const qual = readFiniteOptional(gem, "quality");
    if (detailedGems.length === 0 && lv !== null) {
      const qStr = qual !== null && qual > 0 ? `/Q${Math.trunc(qual)}` : "";
      detailedGems.push(`${nm} (L${Math.trunc(lv)}${qStr})`);
    } else {
      detailedGems.push(nm);
    }
  }
  const rawLabel = readStringOr(g, "label").trim();
  const rawDisplayLabel = readStringOr(g, "displayLabel").trim();
  let title = "";
  if (isZhDisplayLang(lang)) {
    title =
      readStringOr(g, "labelZh").trim() ||
      rawLabel ||
      readStringOr(g, "displayLabelZh").trim() ||
      (rawDisplayLabel.length > 0 ? findMatchingSkillTitleZh(g, rawDisplayLabel, gemsRaw) : "");
  }
  if (title.length === 0) {
    title = rawLabel || rawDisplayLabel || enabledNames.join(" + ") || "Skill Group";
  }
  const gemSummary = detailedGems.length > 1 ? detailedGems.join(", ") : "";
  return { title, gemSummary };
}

const OPTIONAL_LIMB_SLOTS: ReadonlySet<string> = new Set(["Arm 1", "Arm 2", "Leg 1", "Leg 2"]);
const STANDARD_EQUIPMENT_SLOTS: ReadonlySet<string> = new Set(
  VALID_POE2_EQUIPMENT_SLOTS.filter((slot) => !OPTIONAL_LIMB_SLOTS.has(slot)),
);
const EMPTY_SLOTS_MAX_BYTES = 120;

function readSlotSelectedItemId(slot: Readonly<Record<string, unknown>>): number {
  return Math.trunc(
    readNumberOr(slot, "selItemId", 0) ||
      readNumberOr(slot, "selectedId", 0) ||
      readNumberOr(slot, "itemId", 0),
  );
}

function formatCompactEmptySlotsLine(
  emptySlots: readonly string[],
  occupiedBy2H: readonly string[],
): string | null {
  if (emptySlots.length === 0 && occupiedBy2H.length === 0) {
    return null;
  }
  const suffix = occupiedBy2H.length > 0 ? ` (${occupiedBy2H.join(", ")} occupied by 2H)` : "";
  if (emptySlots.length === 0) {
    return `Empty slots: none${suffix}`;
  }
  const prefix = "Empty slots: ";
  const fullLine = `${prefix}${emptySlots.join(", ")}${suffix}`;
  if (Buffer.byteLength(fullLine, "utf8") <= EMPTY_SLOTS_MAX_BYTES) {
    return fullLine;
  }
  const kept: string[] = [];
  for (let i = 0; i < emptySlots.length; i += 1) {
    const slot = emptySlots[i];
    if (slot === undefined) continue;
    const remaining = emptySlots.length - (i + 1);
    const tail = remaining > 0 ? `, +${remaining} more` : "";
    const candidate = `${prefix}${[...kept, slot].join(", ")}${tail}${suffix}`;
    if (Buffer.byteLength(candidate, "utf8") > EMPTY_SLOTS_MAX_BYTES) {
      break;
    }
    kept.push(slot);
  }
  const omitted = emptySlots.length - kept.length;
  if (kept.length === 0) {
    return `${prefix}${emptySlots.length} empty${suffix}`;
  }
  return `${prefix}${kept.join(", ")}${omitted > 0 ? `, +${omitted} more` : ""}${suffix}`;
}

export interface FormatItemsMarkdownOptions {
  readonly includeRaw?: boolean | undefined;
  readonly full?: boolean | undefined;
}

export function formatItemsMarkdown(
  res: Readonly<Record<string, unknown>>,
  canonSlot?: string,
  lang = "en",
  options: FormatItemsMarkdownOptions = {},
): string {
  const showRaw = options.includeRaw === true || options.full === true;
  const topLevelRaw = readStringOr(res, "raw").trim();
  const items: readonly unknown[] = isUnknownArray(res.items) ? res.items : [];
  const slots: readonly unknown[] = isUnknownArray(res.slots) ? res.slots : [];
  const itemsById = new Map<number, Readonly<Record<string, unknown>>>();
  for (const it of items) {
    if (!isRecord(it)) continue;
    const id = readNumberOr(it, "id", 0);
    if (id > 0) {
      itemsById.set(Math.trunc(id), it);
    }
  }
  const equippedRows: Array<{
    readonly slotName: string;
    readonly id: number;
    readonly name: string;
    readonly item: Readonly<Record<string, unknown>>;
  }> = [];
  const equippedBySlot = new Map<string, Readonly<Record<string, unknown>>>();
  for (const sl of slots) {
    if (!isRecord(sl) || sl.inactive === true) continue;
    const selId = readSlotSelectedItemId(sl);
    if (selId <= 0) continue;
    const item = itemsById.get(selId);
    if (item === undefined) continue;
    const slotName = readStringOr(sl, "name").trim() || readStringOr(sl, "label").trim() || "Slot";
    const itemName = pickLocalizedField(
      item,
      ["nameZh", "baseNameZh"],
      ["name", "baseName"],
      lang,
      "Item",
    );
    equippedRows.push({ slotName, id: selId, name: itemName, item });
    equippedBySlot.set(slotName, item);
  }
  const lines = [
    `### Equipped PoE2 Items (slot=${canonSlot ?? "all"}, equipped=${equippedRows.length > 0 ? equippedRows.length : items.length})`,
  ];
  if (equippedRows.length > 0) {
    const visibleRows = equippedRows.slice(0, 40);
    for (const row of visibleRows) {
      lines.push(`- [${row.slotName}] #${row.id} ${row.name}`);
      if (showRaw) {
        const rawText =
          readStringOr(row.item, "raw").trim() || (visibleRows.length === 1 ? topLevelRaw : "");
        if (rawText.length > 0) {
          lines.push("```text", rawText, "```");
        }
      }
    }
  } else {
    const visibleItems = items.slice(0, 30);
    for (const it of visibleItems) {
      if (!isRecord(it)) continue;
      const itemName = pickLocalizedField(
        it,
        ["nameZh", "baseNameZh"],
        ["name", "baseName"],
        lang,
        "Item",
      );
      lines.push(`- #${String(it.id ?? "?")} ${itemName}`);
      if (showRaw) {
        const rawText =
          readStringOr(it, "raw").trim() || (visibleItems.length === 1 ? topLevelRaw : "");
        if (rawText.length > 0) {
          lines.push("```text", rawText, "```");
        }
      }
    }
  }

  if (canonSlot === undefined && slots.length > 0) {
    const emptySlots: string[] = [];
    const occupiedBy2H: string[] = [];
    const seen = new Set<string>();
    for (const sl of slots) {
      if (!isRecord(sl) || sl.inactive === true || sl.shown === false) continue;
      const slotName = readStringOr(sl, "name").trim();
      if (!STANDARD_EQUIPMENT_SLOTS.has(slotName) || seen.has(slotName)) continue;
      seen.add(slotName);
      if (equippedBySlot.has(slotName)) continue;
      const pairedMain =
        slotName === "Weapon 2"
          ? "Weapon 1"
          : slotName === "Weapon 2 Swap"
            ? "Weapon 1 Swap"
            : null;
      const engineAllowsOffhand =
        sl.valid === true || (isUnknownArray(sl.valid) && sl.valid.length > 0);
      const pairedItem = pairedMain !== null ? equippedBySlot.get(pairedMain) : undefined;
      if (
        pairedItem !== undefined &&
        !engineAllowsOffhand &&
        isTwoHandBlockingOffhand(readStringOr(pairedItem, "type"))
      ) {
        occupiedBy2H.push(slotName);
      } else {
        emptySlots.push(slotName);
      }
    }
    const summaryLine = formatCompactEmptySlotsLine(emptySlots, occupiedBy2H);
    if (summaryLine !== null) {
      lines.push(summaryLine);
    }
  }

  const itemSets = isUnknownArray(res.itemSets)
    ? res.itemSets.filter((s): s is Record<string, unknown> => isRecord(s))
    : [];
  if (itemSets.length > 1) {
    const parts = itemSets.map((s) => {
      const id = s.id !== undefined ? String(s.id) : "?";
      const title = readStringOr(s, "title").trim() || `#${id}`;
      return `${s.active === true ? "*" : ""}#${id} ${title}`;
    });
    lines.push(`- Item Sets (${itemSets.length}): ${parts.join(" | ")}`);
  }

  const squireSection = formatSquireItemsSectionMarkdown(res.squire, {
    dedicated: false,
    includeRaw: showRaw,
    lang,
  });
  if (squireSection.length > 0) {
    lines.push("", squireSection);
  }

  return lines.join("\n");
}
