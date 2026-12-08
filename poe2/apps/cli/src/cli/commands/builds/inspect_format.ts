// SPDX-License-Identifier: GPL-3.0-only

import {
  isRecord,
  isUnknownArray,
  readBooleanOr,
  readNumberOr,
  readStringOr,
  VALID_POE2_EQUIPMENT_SLOTS,
} from "@pob4agents/core";
import { isZhDisplayLang, pickLocalizedField } from "../../display_lang.js";
import { collectEngineDiagnosticWarningTexts } from "./engine_warnings_format.js";

function readFiniteOptional(obj: Readonly<Record<string, unknown>>, key: string): number | null {
  const v = obj[key];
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

export function formatSummaryMarkdown(
  res: Readonly<Record<string, unknown>>,
  auditContext?: Readonly<Record<string, unknown>>,
  lang = "en",
): string {
  const build = isRecord(res.build) ? res.build : {};
  const def = isRecord(res.defence) ? res.defence : {};
  const cls = pickLocalizedField(build, ["classNameZh"], ["className"], lang, "Unknown");
  const asc = pickLocalizedField(build, ["ascendClassNameZh"], ["ascendClassName"], lang, "");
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
  const chaosHit = readFiniteOptional(def, "ChaosMaximumHitTaken");
  const maxHitParts: string[] = [];
  if (physHit !== null && physHit > 0) {
    maxHitParts.push(`Phys ${Math.round(physHit)}`);
  }
  if (eleHit !== null && eleHit > 0) {
    maxHitParts.push(`Ele ${Math.round(eleHit)}`);
  }
  if (chaosHit !== null && chaosHit > 0) {
    maxHitParts.push(`Chaos ${Math.round(chaosHit)}`);
  }

  const lines = [
    `### PoE2 Build Summary — ${cls}${asc ? ` (${asc})` : ""} Lv${lvl}`,
    `- ${dpsKey}: **${dps.toFixed(1)}** | TotalEHP: **${ehp.toFixed(1)}** | Life: **${life.toFixed(0)}** | Spirit: **${spirit.toFixed(0)}**`,
    `- Resists: ${resistLine}`,
    ...(defParts.length > 0 ? [`- Defences: ${defParts.join(" | ")}`] : []),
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
  return lines.join("\n");
}

export function formatRedTextBanner(rawGate: unknown): string | null {
  if (!isRecord(rawGate) || readBooleanOr(rawGate, "required", false) !== true) {
    return null;
  }
  const coreCount = readNumberOr(rawGate, "coreCount", 0);
  const gateKey = readStringOr(rawGate, "gateKey", "");
  if (coreCount <= 0 || gateKey.length === 0) {
    return null;
  }
  return `> **[RED-TEXT-GATE]** 检测到 ${coreCount} 条核心红字/未模拟机制未计入 PoB2 面板（gateKey=\`${gateKey}\`）；优化/换装/改天赋/市集推荐前请先向用户确认保护范围（详见下方红字清单）；未获用户明确回复前严禁跑下游优化或自填 \`--red-text-ack\`。`;
}

function formatRedTextEntryLine(entry: unknown, tag: string, lang: string): string | null {
  if (!isRecord(entry)) {
    return null;
  }
  const slot = readStringOr(entry, "slot");
  const sourceName = pickLocalizedField(entry, ["sourceNameZh"], ["sourceName"], lang, "Unknown");
  const label = slot.length > 0 ? `${slot} / ${sourceName}` : sourceName;
  const line = readStringOr(entry, "line");
  const summary = readStringOr(entry, "impactSummary");
  const extraFlags: string[] = [];
  if (readBooleanOr(entry, "demotedFromCore", false)) {
    extraFlags.push("溢出降级");
  }
  const untranslatedCount = readNumberOr(entry, "untranslatedLineCount", 0);
  if (untranslatedCount > 0) {
    extraFlags.push(`${untranslatedCount}条未译`);
  }
  const configHints = isUnknownArray(entry.nativeConfigHints)
    ? entry.nativeConfigHints
        .filter((h): h is Record<string, unknown> => isRecord(h))
        .map((h) => readStringOr(h, "var").trim())
        .filter((v) => v.length > 0)
    : [];
  if (configHints.length > 0) {
    extraFlags.push(`PoB2原生开关: ${configHints.join(", ")}`);
  }
  const flagSuffix = extraFlags.length > 0 ? ` [${extraFlags.join(" / ")}]` : "";
  return `- [${tag}] ${label}${flagSuffix}: ${line}${summary.length > 0 ? ` — ${summary}` : ""}`;
}

function formatUnsupportedModsMarkdown(raw: unknown, lang: string): string {
  if (!isRecord(raw)) {
    return "";
  }
  const core = isUnknownArray(raw.coreSuspects) ? raw.coreSuspects : [];
  const impactful = isUnknownArray(raw.impactful) ? raw.impactful : [];
  const lowRel = isUnknownArray(raw.lowRelevance) ? raw.lowRelevance : null;
  const lowCount = readNumberOr(raw, "lowRelevanceCount", 0);
  const filteredCount = readNumberOr(raw, "filteredLowNoiseCount", 0);

  if (core.length === 0 && impactful.length === 0 && lowCount === 0) {
    return "";
  }

  const lines = [
    "#### PoB2 红字 / 未模拟影响清单",
    `- 核心待确认: **${core.length}** | 中度影响: **${impactful.length}** | 低相关（非激活武器组）: **${lowCount}** | 已过滤低噪: ${filteredCount}`,
  ];
  for (const item of core) {
    const formatted = formatRedTextEntryLine(item, "CORE", lang);
    if (formatted !== null) {
      lines.push(formatted);
    }
  }
  for (const item of impactful.slice(0, 15)) {
    const formatted = formatRedTextEntryLine(item, "IMPACT", lang);
    if (formatted !== null) {
      lines.push(formatted);
    }
  }
  if (impactful.length > 15) {
    lines.push(`- ... 其余 ${impactful.length - 15} 条中度红字请用 \`--json\` 查看`);
  }
  if (lowRel !== null && lowRel.length > 0) {
    for (const item of lowRel.slice(0, 15)) {
      const formatted = formatRedTextEntryLine(item, "LOW", lang);
      if (formatted !== null) {
        lines.push(formatted);
      }
    }
  } else if (lowCount > 0) {
    lines.push(`- 另有 ${lowCount} 条非激活武器组低相关词条已折叠（传 \`--all-red\` 展开）。`);
  }
  const prompts = isUnknownArray(raw.confirmPrompts) ? raw.confirmPrompts : [];
  for (const p of prompts) {
    if (typeof p === "string" && p.length > 0) {
      lines.push(`- [待确认] ${p}`);
    }
  }
  const guardrail = readStringOr(raw, "guardrailNotice");
  if (guardrail.length > 0) {
    lines.push(`- [红线] ${guardrail}`);
  }
  return lines.join("\n");
}

export function formatAuditMarkdown(
  res: Readonly<Record<string, unknown>>,
  options: { readonly includeBanner?: boolean; readonly lang?: string | undefined } = {},
): string {
  const lang = options.lang ?? "en";
  const resAudit = isRecord(res.resistances) ? res.resistances : {};
  const policy = readStringOr(resAudit, "policy", "cap_plus_overcap_buffer_no_equalization");
  const findings: readonly unknown[] = isUnknownArray(res.findings) ? res.findings : [];
  const sections: string[] = [];
  if (options.includeBanner !== false) {
    const banner = formatRedTextBanner(res.redTextGate);
    if (banner !== null) {
      sections.push(banner);
    }
  }
  const lines = [
    `### PoE2 Deep Audit | Resistance Policy: \`${policy}\` | Findings: ${findings.length}`,
  ];
  const redTextSection = formatUnsupportedModsMarkdown(res.unsupportedMods, lang);
  if (redTextSection.length > 0) {
    lines.push("", redTextSection, "");
  }
  for (const item of findings.slice(0, 25)) {
    if (!isRecord(item)) continue;
    const sev = readStringOr(item, "severity", "info").toUpperCase();
    const cat = readStringOr(item, "category", "audit");
    const msg = readStringOr(item, "message", "");
    lines.push(`- [${sev} ${cat}] ${msg}`);
  }
  const quest = isRecord(res.questRewards) ? res.questRewards : null;
  if (quest !== null && isUnknownArray(quest.missedRewards) && quest.missedRewards.length > 0) {
    lines.push(`- Missed campaign quest rewards: ${quest.missedRewards.length}`);
  }
  const mana = isRecord(res.manaSustainability) ? res.manaSustainability : null;
  if (mana !== null && typeof mana.firstOomLevelDelta === "number") {
    lines.push(`- Mana OOM curve: first OOM at +${mana.firstOomLevelDelta} gem level(s)`);
  }
  sections.push(lines.join("\n"));
  return sections.join("\n\n");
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
  const cls = pickLocalizedField(raw, ["classNameZh"], ["className"], lang, "");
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
    const name = pickLocalizedField(row, ["nameZh"], ["name", "dn"], lang, `Node_${nid}`);
    const powerStr =
      readStringOr(row, "powerStr").trim() || readNumberOr(row, "power", 0).toFixed(1);
    const pathPowerStr = readStringOr(row, "pathPowerStr").trim();
    const pathDist = readFiniteOptional(row, "pathDist");
    const distPart =
      pathDist !== null && pathDist > 0
        ? ` | ${Math.trunc(pathDist)} pt${Math.trunc(pathDist) === 1 ? "" : "s"}`
        : "";
    const pathPart = pathPowerStr.length > 0 ? ` | ${pathPowerStr}/pt` : "";
    lines.push(`- #${i + 1} ${name} (#${nid}): ${powerStr}${distPart}${pathPart}`);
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
const TWO_HAND_OFFHAND_BLOCKING_TYPES: ReadonlySet<string> = new Set([
  "crossbow",
  "quarterstaff",
  "warstaff",
  "staff",
  "talisman",
  "fishing rod",
  "two hand axe",
  "two hand mace",
  "two hand sword",
  "two handed axe",
  "two handed mace",
  "two handed sword",
]);
const EMPTY_SLOTS_MAX_BYTES = 120;

function readSlotSelectedItemId(slot: Readonly<Record<string, unknown>>): number {
  return Math.trunc(
    readNumberOr(slot, "selItemId", 0) ||
      readNumberOr(slot, "selectedId", 0) ||
      readNumberOr(slot, "itemId", 0),
  );
}

/**
 * Fallback check for whether an equipped mainhand weapon blocks the paired offhand slot.
 * Callers prefer engine `slots[].valid` (when non-empty, the engine confirms an offhand item
 * can be equipped under keystones such as Giant's Blood, Instruments of Power, or Lord of the
 * Wilds) and skip this check whenever an offhand is already equipped. When `valid` is absent or
 * empty, standard PoE2 two-handed occupancy rules apply (Bow allows Quiver and is excluded).
 */
function occupiesOffhandWithTwoHander(
  item: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (item === undefined) {
    return false;
  }
  const typeLow = readStringOr(item, "type").trim().toLowerCase();
  if (typeLow.length === 0) {
    return false;
  }
  return (
    TWO_HAND_OFFHAND_BLOCKING_TYPES.has(typeLow) ||
    typeLow.startsWith("two hand") ||
    typeLow.startsWith("two-hand")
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

export function formatItemsMarkdown(
  res: Readonly<Record<string, unknown>>,
  canonSlot?: string,
  lang = "en",
): string {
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
    equippedRows.push({ slotName, id: selId, name: itemName });
    equippedBySlot.set(slotName, item);
  }
  const lines = [
    `### Equipped PoE2 Items (slot=${canonSlot ?? "all"}, equipped=${equippedRows.length > 0 ? equippedRows.length : items.length})`,
  ];
  if (equippedRows.length > 0) {
    for (const row of equippedRows.slice(0, 40)) {
      lines.push(`- [${row.slotName}] #${row.id} ${row.name}`);
    }
  } else {
    for (const it of items.slice(0, 30)) {
      if (!isRecord(it)) continue;
      const itemName = pickLocalizedField(
        it,
        ["nameZh", "baseNameZh"],
        ["name", "baseName"],
        lang,
        "Item",
      );
      lines.push(`- #${String(it.id ?? "?")} ${itemName}`);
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
      if (
        pairedMain !== null &&
        !engineAllowsOffhand &&
        occupiesOffhandWithTwoHander(equippedBySlot.get(pairedMain))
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

  return lines.join("\n");
}
