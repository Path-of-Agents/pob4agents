// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, readNumberOr, readStringOr } from "@pob4agents/core";

function pickLocalizedField(
  rec: Readonly<Record<string, unknown>>,
  zhKeys: readonly string[],
  enKeys: readonly string[],
  lang: string,
  fallback: string,
): string {
  const keys = lang.toLowerCase().startsWith("zh") ? [...zhKeys, ...enKeys] : enKeys;
  for (const k of keys) {
    const val = readStringOr(rec, k).trim();
    if (val.length > 0) {
      return val;
    }
  }
  return fallback;
}

function formatSkillGemLabel(gem: Readonly<Record<string, unknown>>, lang: string): string {
  const name = pickLocalizedField(gem, ["nameZh"], ["name"], lang, "Skill");
  const lvl = Math.trunc(readNumberOr(gem, "level", 0));
  const qual = Math.trunc(readNumberOr(gem, "quality", 0));
  if (lvl <= 0) {
    return name;
  }
  const qPart = qual > 0 ? `/Q${qual}` : "";
  return `${name} (L${lvl}${qPart})`;
}

function summarizeSquireSkillsCompact(rawGroups: readonly unknown[], lang: string): string {
  const actives: string[] = [];
  let supportCount = 0;
  for (const g of rawGroups) {
    if (!isRecord(g)) continue;
    const rawActives = isUnknownArray(g.activeSkills) ? g.activeSkills : [];
    for (const a of rawActives) {
      if (isRecord(a)) {
        actives.push(pickLocalizedField(a, ["nameZh"], ["name"], lang, "Skill"));
      }
    }
    if (isUnknownArray(g.supports)) {
      supportCount += g.supports.length;
    }
  }
  if (actives.length === 0 && supportCount === 0) {
    return "no nested gems";
  }
  const activePart = actives.length > 0 ? actives.join(", ") : "(no nested melee active)";
  return supportCount > 0
    ? `${activePart} (+${supportCount} support${supportCount === 1 ? "" : "s"})`
    : activePart;
}

export function formatSquireSummaryLine(rawSquire: unknown, lang = "en"): string {
  if (!isRecord(rawSquire) || rawSquire.present !== true) {
    return "";
  }
  const status = readStringOr(rawSquire, "equipmentStatus", "unavailable_from_source");
  const equippedCount = Math.trunc(readNumberOr(rawSquire, "equippedSlotCount", 0));
  const itemSetId = rawSquire.itemSetId;
  const setLabel = itemSetId !== undefined ? `ItemSet #${String(itemSetId)}` : "";
  let gearText: string;
  if (status === "equipped") {
    gearText = `${equippedCount}/6 gear slots${setLabel.length > 0 ? ` (${setLabel})` : ""}`;
  } else if (status === "empty_in_source") {
    gearText = `0/6 gear slots${setLabel.length > 0 ? ` (${setLabel})` : ""}`;
  } else {
    gearText = "gear unavailable from import source";
  }
  const skillGroups = isUnknownArray(rawSquire.skillGroups) ? rawSquire.skillGroups : [];
  const skillsText = summarizeSquireSkillsCompact(skillGroups, lang);
  const risk = isRecord(rawSquire.defensiveOffhandRisk) ? rawSquire.defensiveOffhandRisk : null;
  const riskSuffix =
    risk !== null && risk.detected === true
      ? ` | [AI risk: ${readStringOr(risk, "kind", "offhand")} in Weapon 2]`
      : "";
  return `- Squire (Summon Squire): ${gearText} | Skills: ${skillsText}${riskSuffix} | Phase 1 import only (Squire DPS not independently simulated)`;
}

export function formatSquireItemsSectionMarkdown(
  rawSquire: unknown,
  options: {
    readonly dedicated?: boolean | undefined;
    readonly slot?: string | undefined;
    readonly includeRaw?: boolean | undefined;
    readonly lang?: string | undefined;
  } = {},
): string {
  const dedicated = options.dedicated === true;
  const lang = options.lang ?? "en";
  if (!isRecord(rawSquire) || rawSquire.present !== true) {
    return dedicated
      ? "### Knight Squire Equipment\n- No Knight Summon Squire (Esteemed Mentor) detected in this build."
      : "";
  }

  const status = readStringOr(rawSquire, "equipmentStatus", "unavailable_from_source");
  const equippedCount = Math.trunc(readNumberOr(rawSquire, "equippedSlotCount", 0));
  const itemSetId = rawSquire.itemSetId;
  const itemSetTitle = readStringOr(rawSquire, "itemSetTitle").trim();
  const headingPrefix = dedicated ? "###" : "####";
  const setInfo =
    itemSetId !== undefined
      ? `ItemSet #${String(itemSetId)}${itemSetTitle.length > 0 ? ` ${itemSetTitle}` : ""}, ${equippedCount}/6`
      : status === "unavailable_from_source"
        ? "unavailable from import source"
        : `${equippedCount}/6`;
  const slotFilterLabel =
    options.slot !== undefined && options.slot.length > 0 ? `, slot=${options.slot}` : "";

  const lines: string[] = [
    `${headingPrefix} Knight Squire Equipment (${setInfo}${slotFilterLabel})`,
  ];
  const slots = isUnknownArray(rawSquire.slots) ? rawSquire.slots : [];
  if (slots.length > 0) {
    for (const entry of slots) {
      if (!isRecord(entry)) continue;
      const slotName = readStringOr(entry, "slot", "Slot");
      const itemId = Math.trunc(readNumberOr(entry, "itemId", 0));
      const itemName = pickLocalizedField(
        entry,
        ["nameZh", "baseNameZh"],
        ["name", "baseName"],
        lang,
        "Item",
      );
      const offhandKind = readStringOr(entry, "defensiveOffhandKind").trim();
      const offhandTag = offhandKind.length > 0 ? ` [${offhandKind} AI loop risk]` : "";
      lines.push(`- [${slotName}] #${itemId} ${itemName}${offhandTag}`);
      if (options.includeRaw === true) {
        const rawText = readStringOr(entry, "raw").trim();
        if (rawText.length > 0) {
          lines.push("```text", rawText, "```");
        }
      }
    }
  } else if (options.slot !== undefined && options.slot.length > 0 && status === "equipped") {
    lines.push(`- [${options.slot}] (empty)`);
  }

  const hint = readStringOr(rawSquire, "equipmentSourceHint").trim();
  if (hint.length > 0) {
    lines.push(`- [notice] ${hint}`);
  }
  const missingSlots = isUnknownArray(rawSquire.missingSlots)
    ? rawSquire.missingSlots.filter((s): s is string => typeof s === "string" && s.length > 0)
    : [];
  if (status === "equipped" && missingSlots.length > 0 && options.slot === undefined) {
    lines.push(`- Empty Squire slots: ${missingSlots.join(", ")}`);
  }
  const risk = isRecord(rawSquire.defensiveOffhandRisk) ? rawSquire.defensiveOffhandRisk : null;
  if (risk !== null && risk.detected === true) {
    lines.push(`- [advisory] ${readStringOr(risk, "reason")}`);
  }
  if (dedicated) {
    lines.push(
      "- Note: Phase 1 restores Squire 6-slot equipment and nested skills without polluting player stats; independent Squire DPS simulation is not yet modeled.",
    );
  }
  return lines.join("\n");
}

export function formatSquireSkillsSectionMarkdown(rawSquire: unknown, lang = "en"): string {
  if (!isRecord(rawSquire) || rawSquire.present !== true) {
    return "";
  }
  const groups = isUnknownArray(rawSquire.skillGroups) ? rawSquire.skillGroups : [];
  if (groups.length === 0) {
    return "";
  }
  const lines: string[] = ["#### Knight Squire Skill Group(s)"];
  for (const g of groups) {
    if (!isRecord(g)) continue;
    const idx = Math.trunc(readNumberOr(g, "groupIndex", 1));
    const sqGem = isRecord(g.squireGem) ? formatSkillGemLabel(g.squireGem, lang) : "Summon Squire";
    const actives = (isUnknownArray(g.activeSkills) ? g.activeSkills : [])
      .filter((a): a is Record<string, unknown> => isRecord(a))
      .map((a) => formatSkillGemLabel(a, lang));
    const supports = (isUnknownArray(g.supports) ? g.supports : [])
      .filter((s): s is Record<string, unknown> => isRecord(s))
      .map((s) => formatSkillGemLabel(s, lang));
    const activeText = actives.length > 0 ? actives.join(", ") : "(none)";
    const supportText = supports.length > 0 ? supports.join(", ") : "(none)";
    lines.push(
      `- [G#${idx}] ${sqGem} (Meta, enabled=${String(g.enabled ?? true)}) -> Active: ${activeText} | Supports: ${supportText}`,
    );
  }
  return lines.join("\n");
}

export function formatSquireAuditSectionMarkdown(rawSquire: unknown, lang = "en"): string {
  if (!isRecord(rawSquire) || rawSquire.present !== true) {
    return "";
  }
  const lines = [
    "#### Knight Squire (Phase 1 Import Summary)",
    formatSquireSummaryLine(rawSquire, lang),
  ];
  const hint = readStringOr(rawSquire, "equipmentSourceHint").trim();
  if (hint.length > 0) {
    lines.push(`- Equipment notice: ${hint}`);
  }
  return lines.join("\n");
}
