// SPDX-License-Identifier: GPL-3.0-only

import { isRecord, isUnknownArray, ownValue, readNumberOr, readStringOr } from "@pob4agents/core";
import { pickLocalizedClassField, pickLocalizedField } from "../../display_lang.js";
import { formatAffinityAuditMarkdown, formatRedTextBanner } from "./audit_format.js";
import { appendReviewBoundaryLine } from "./inspect_format.js";

function formatCompactItemsBlock(rawItems: unknown, lang: string): string {
  if (!isRecord(rawItems)) return "";
  const slots = isUnknownArray(rawItems.slots)
    ? rawItems.slots.filter((s): s is Record<string, unknown> => isRecord(s))
    : [];
  const missing = isUnknownArray(rawItems.missingCoreSlots)
    ? rawItems.missingCoreSlots.filter((s): s is string => typeof s === "string" && s.length > 0)
    : [];
  const occupied2H = isUnknownArray(rawItems.occupiedBy2H)
    ? rawItems.occupiedBy2H.filter((s): s is string => typeof s === "string" && s.length > 0)
    : [];
  const wardActive = rawItems.runicWardActive === true;
  const wardStatus = readStringOr(rawItems, "runicWardModelStatus").trim();
  const wardTag = wardActive
    ? wardStatus.length > 0
      ? ` | Runic Ward (${wardStatus})`
      : " | Runic Ward"
    : "";
  const lines = [`#### Core Gear (${slots.length} equipped${wardTag})`];
  for (const sl of slots) {
    const slotName = readStringOr(sl, "slot", "Slot");
    const itemName = pickLocalizedField(sl, ["nameZh"], ["name"], lang, "Item");
    const tags: string[] = [];
    if (typeof sl.runicWard === "number" && sl.runicWard > 0) {
      tags.push(`Runic Ward ${Math.round(sl.runicWard)}`);
    } else if (sl.hasRunicWard === true) {
      tags.push("Runic Ward");
    }
    if (isUnknownArray(sl.enchants) && sl.enchants.length > 0) {
      const list = sl.enchants.filter((e): e is string => typeof e === "string");
      if (list.length > 0) tags.push(`{enchant} ${list.join("; ")}`);
    }
    if (isUnknownArray(sl.runes) && sl.runes.length > 0) {
      const list = sl.runes.filter((r): r is string => typeof r === "string");
      if (list.length > 0) tags.push(`{rune} ${list.join("; ")}`);
    }
    const suffix = tags.length > 0 ? ` [${tags.join(" | ")}]` : "";
    lines.push(`- [${slotName}] ${itemName}${suffix}`);
  }
  if (missing.length > 0 || occupied2H.length > 0) {
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`missing: ${missing.join(", ")}`);
    if (occupied2H.length > 0) parts.push(`2H-occupied: ${occupied2H.join(", ")}`);
    lines.push(`- Slots: ${parts.join(" | ")}`);
  }
  return lines.join("\n");
}

function formatCompactSkillsBlock(rawSkills: unknown, lang: string): string {
  if (!isRecord(rawSkills)) return "";
  const mainIdx = readNumberOr(rawSkills, "mainSocketGroup", 1);
  const total = readNumberOr(rawSkills, "totalGroups", 0);
  const lines = [`#### Skills (main=#${mainIdx}, total=${total})`];

  const renderGroup = (grp: Readonly<Record<string, unknown>>, isMain: boolean): string => {
    const idx = readNumberOr(grp, "index", 1);
    const label = pickLocalizedField(grp, ["labelZh"], ["label"], lang, `Group #${idx}`);
    const slot = readStringOr(grp, "slot").trim();
    const slotPart = slot.length > 0 ? ` [${slot}]` : "";
    const statSet = readStringOr(grp, "statSetLabel").trim();
    const statSetPart = statSet.length > 0 ? ` (${statSet})` : "";
    const ws = isUnknownArray(grp.weaponSets)
      ? grp.weaponSets.filter((n): n is number => typeof n === "number")
      : [];
    const wsPart = ws.length > 0 ? ` [WS${ws.join("+")}]` : "";
    const gems = isUnknownArray(grp.gems)
      ? grp.gems.filter((g): g is string => typeof g === "string" && g.length > 0)
      : [];
    const gemPart = gems.length > 0 ? ` — ${gems.join(", ")}` : "";
    return `- [${isMain ? "*" : " "}#${idx}] ${label}${slotPart}${statSetPart}${wsPart}${gemPart}`;
  };

  if (isRecord(rawSkills.mainGroup)) {
    lines.push(renderGroup(rawSkills.mainGroup, true));
  }
  const secondaries = isUnknownArray(rawSkills.secondaryGroups)
    ? rawSkills.secondaryGroups.filter((g): g is Record<string, unknown> => isRecord(g))
    : [];
  for (const grp of secondaries) {
    lines.push(renderGroup(grp, false));
  }
  const omitted = readNumberOr(rawSkills, "omittedGroups", 0);
  if (omitted > 0) {
    lines.push(`- ... +${omitted} more enabled skill group(s)`);
  }
  return lines.join("\n");
}

function formatCompactSpiritBlock(rawSpirit: unknown, lang: string): string {
  if (!isRecord(rawSpirit)) return "";
  const total = readNumberOr(rawSpirit, "total", 0);
  const reserved = readNumberOr(rawSpirit, "reserved", 0);
  const unreserved = readNumberOr(rawSpirit, "unreserved", 0);
  const status = rawSpirit.overloaded === true ? "OVERLOADED" : "OK";
  const lines = [
    `#### Spirit (${status}: reserved=${Math.round(reserved)}/${Math.round(total)}, unreserved=${Math.round(unreserved)})`,
  ];
  const reservations = isUnknownArray(rawSpirit.reservations)
    ? rawSpirit.reservations.filter((r): r is Record<string, unknown> => isRecord(r))
    : [];
  if (reservations.length > 0) {
    const items = reservations.map((r) => {
      const nm = pickLocalizedField(r, ["nameZh"], ["name"], lang, "Skill");
      const cost = readNumberOr(r, "spiritCost", 0);
      const slot = readStringOr(r, "sourceSlot").trim();
      const slotTag = slot.length > 0 ? `[${slot}]` : "";
      return r.noReservation === true && cost === 0
        ? `${nm}${slotTag}(0/free)`
        : `${nm}${slotTag}(${Math.round(cost)})`;
    });
    lines.push(`- Active (${reservations.length}): ${items.join(", ")}`);
  } else {
    lines.push("- Active: (none)");
  }
  const hints: string[] = [];
  if (typeof rawSpirit.duplicateFreeCount === "number" && rawSpirit.duplicateFreeCount > 0) {
    hints.push(`${rawSpirit.duplicateFreeCount} duplicate free item-granted group(s)`);
  }
  if (rawSpirit.ws2Populated === true) {
    hints.push("ws2Populated=true");
  }
  if (typeof rawSpirit.missingCampaignSpirit === "number" && rawSpirit.missingCampaignSpirit > 0) {
    hints.push(`missing campaign Spirit +${Math.round(rawSpirit.missingCampaignSpirit)}`);
  }
  if (hints.length > 0) {
    lines.push(`- Notes: ${hints.join(" | ")}`);
  }
  return lines.join("\n");
}

/**
 * Render any attached compact triage sections (`items`, `skills`, `spirit`) from
 * `diagnose --include ...` or `load --intake`.
 */
export function formatIncludedSectionsMarkdown(
  res: Readonly<Record<string, unknown>>,
  lang = "en",
): string {
  const blocks = [
    formatCompactItemsBlock(res.items, lang),
    formatCompactSkillsBlock(res.skills, lang),
    formatCompactSpiritBlock(res.spirit, lang),
  ].filter((b) => b.length > 0);
  return blocks.join("\n\n");
}

function sanitizeIntakeMarkdownGateText(text: string, rawGateKey: string): string {
  let out = text
    .replace(/,\s*gateKey\s*=\s*`?[A-Za-z0-9_-]+`?/gi, "")
    .replace(/\(\s*gateKey\s*=\s*`?[A-Za-z0-9_-]+`?\s*\)/gi, "")
    .replace(/\bgateKey\s*=\s*`?[A-Za-z0-9_-]+`?\s*;\s*/gi, "")
    .replace(/\bgateKey\s*=\s*`?[A-Za-z0-9_-]+`?/gi, "")
    .replace(/;\s*pass\s+(?:--)?red[-_]text[-_]ack[^)]*/gi, "")
    .replace(
      /(?:--red[-_]text[-_]ack|\bred_text_ack\b)(?:(?:\s*=\s*|\s+)(?:<gateKey>|`?[A-Za-z0-9_-]+`?))?/gi,
      "",
    )
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([;,.])/g, "$1")
    .trim();
  if (rawGateKey.length > 0 && out.includes(rawGateKey)) {
    out = out.replaceAll(rawGateKey, "[redacted]");
  }
  return out;
}

function sanitizeProjectedValue(val: unknown, rawGateKey: string): unknown {
  if (typeof val === "string") {
    return sanitizeIntakeMarkdownGateText(val, rawGateKey);
  }
  if (isUnknownArray(val)) {
    return val.map((item) => sanitizeProjectedValue(item, rawGateKey));
  }
  if (isRecord(val)) {
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === "gateKey" || k === "__proto__") {
        continue;
      }
      next[k] = sanitizeProjectedValue(v, rawGateKey);
    }
    return next;
  }
  return val;
}

/**
 * Redact raw `gateKey` hashes and `--red-text-ack` / `red_text_ack` snippets from
 * non-JSON projected `load --intake --section/--fields` Markdown payloads while leaving
 * `--json` output untouched.
 */
export function sanitizeIntakeProjectedPayload(
  projected: Readonly<Record<string, unknown>>,
  original: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const rawGateKey = isRecord(original.redTextGate)
    ? readStringOr(original.redTextGate, "gateKey", "")
    : isRecord(projected.redTextGate)
      ? readStringOr(projected.redTextGate, "gateKey", "")
      : "";
  const sanitized = sanitizeProjectedValue(projected, rawGateKey);
  return isRecord(sanitized) ? sanitized : projected;
}

export function formatLoadIntakeMarkdown(
  res: Readonly<Record<string, unknown>>,
  target: string,
  lang = "en",
): string {
  const build = isRecord(res.build) ? res.build : isRecord(res.buildInfo) ? res.buildInfo : {};
  const cls = pickLocalizedClassField(build, "classNameZh", "className", lang, "?");
  const asc = pickLocalizedClassField(build, "ascendClassNameZh", "ascendClassName", lang, "None");
  const lvl = typeof build.level === "number" ? String(build.level) : "?";
  const srcKind = readStringOr(res, "sourceKind", "build");
  const rawGateKey = isRecord(res.redTextGate) ? readStringOr(res.redTextGate, "gateKey", "") : "";
  const redText = isRecord(res.redText) ? res.redText : null;
  const coreSuspects =
    redText !== null && isUnknownArray(redText.coreSuspects)
      ? redText.coreSuspects.filter((c): c is Record<string, unknown> => isRecord(c))
      : [];
  const hasDetailList = res.intakeDegraded !== true && coreSuspects.length > 0;
  const blocks: string[] = [];

  const banner = formatRedTextBanner(res.redTextGate, { redactGateKey: true, hasDetailList });
  if (banner !== null) blocks.push(banner);

  if (res.intakeDegraded === true) {
    const revStr = typeof res.rev === "number" ? ` (rev ${res.rev})` : "";
    const lines = [
      `### PoE2 Intake (Degraded) — slot \`${target}\` (${srcKind}): ${cls} / ${asc} Lv${lvl}`,
      `- Build loaded into slot \`${target}\`${revStr}, but composite intake diagnostics failed.`,
    ];
    const warns = isUnknownArray(res.warnings)
      ? res.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
      : [];
    for (const w of warns) {
      const cleaned = sanitizeIntakeMarkdownGateText(w, rawGateKey);
      if (cleaned.length > 0) {
        lines.push(`- ${cleaned}`);
      }
    }
    blocks.push(lines.join("\n"));
    return appendReviewBoundaryLine(blocks.join("\n\n"), res);
  }

  const panel = isRecord(res.panel) ? res.panel : {};
  const dpsKey = readStringOr(panel, "dpsKey", "CombinedDPS");
  const dps = readNumberOr(panel, "dps", 0);
  const pinDps = typeof panel.pinnacleDps === "number" ? panel.pinnacleDps : undefined;
  const ehp = readNumberOr(panel, "totalEhp", 0);
  const pinEhp = typeof panel.pinnacleEhp === "number" ? panel.pinnacleEhp : undefined;
  const life = readNumberOr(panel, "life", 0);
  const es = readNumberOr(panel, "energyShield", 0);
  const mana = readNumberOr(panel, "mana", 0);
  const sp = readNumberOr(panel, "spirit", 0);
  const spUnres = readNumberOr(panel, "spiritUnreserved", 0);

  const dpsText =
    pinDps !== undefined && pinDps !== dps
      ? `${dpsKey}: **${dps}** (Pinnacle **${pinDps}**)`
      : `${dpsKey}: **${dps}**`;
  const ehpText =
    pinEhp !== undefined && pinEhp !== ehp
      ? `EHP: **${ehp}** (Pinnacle **${pinEhp}**)`
      : `EHP: **${ehp}**`;
  const poolParts = [`Life **${life}**`];
  if (es > 0) poolParts.push(`ES **${es}**`);
  if (mana > 0) poolParts.push(`Mana **${mana}**`);
  poolParts.push(`Spirit **${spUnres}/${sp}**`);

  const headerLines = [
    `### PoE2 Intake — slot \`${target}\` (${srcKind}): ${cls} / ${asc} Lv${lvl}`,
    `- ${dpsText} | ${ehpText}`,
    `- Pools: ${poolParts.join(" | ")}`,
  ];

  const resists = isRecord(panel.resists) ? panel.resists : null;
  if (resists !== null) {
    const rParts = (["Fire", "Cold", "Lightning", "Chaos"] as const)
      .map((el) => {
        const val = ownValue(resists, el);
        return typeof val === "string" && val.length > 0 ? `${el} ${val}` : "";
      })
      .filter((s) => s.length > 0);
    if (rParts.length > 0) headerLines.push(`- Resists: ${rParts.join(" / ")}`);
  }

  const deficits = isRecord(panel.attrDeficits) ? panel.attrDeficits : null;
  if (deficits !== null) {
    const dParts: string[] = [];
    for (const attr of ["Str", "Dex", "Int"] as const) {
      const entry = ownValue(deficits, attr);
      if (isRecord(entry)) {
        dParts.push(
          `${attr} ${readNumberOr(entry, "current", 0)}/${readNumberOr(entry, "required", 0)} (${readNumberOr(entry, "deficit", 0)})`,
        );
      }
    }
    if (dParts.length > 0) headerLines.push(`- Attr Deficits: ${dParts.join(" | ")}`);
  }
  blocks.push(headerLines.join("\n"));

  if (redText !== null && coreSuspects.length > 0) {
    const rtLines = [
      `#### Core Red-Text (${coreSuspects.length} core / ${readNumberOr(redText, "impactfulCount", 0)} impactful)`,
    ];
    for (const c of coreSuspects) {
      const slot = readStringOr(c, "slot");
      const src = pickLocalizedField(c, ["sourceNameZh"], ["sourceName"], lang, "Unknown");
      const lbl = slot.length > 0 ? `${slot}/${src}` : src;
      const q = readStringOr(c, "gateQuestionZh");
      rtLines.push(`- [CORE] ${lbl}: ${readStringOr(c, "line")}${q ? ` | 待确认: ${q}` : ""}`);
    }
    blocks.push(rtLines.join("\n"));
  }

  const affBlock = formatAffinityAuditMarkdown(res.affinity, lang, { compact: true });
  if (affBlock.length > 0) blocks.push(affBlock);

  const includedMd = formatIncludedSectionsMarkdown(res, lang);
  if (includedMd.length > 0) blocks.push(includedMd);

  const findings = isUnknownArray(res.findings)
    ? res.findings.filter((f): f is Record<string, unknown> => isRecord(f))
    : [];
  if (findings.length > 0) {
    const fLines = [`#### Top Findings (${findings.length})`];
    for (const f of findings) {
      const cleanedMsg = sanitizeIntakeMarkdownGateText(readStringOr(f, "message"), rawGateKey);
      fLines.push(
        `- [${readStringOr(f, "severity", "info").toUpperCase()} ${readStringOr(f, "category", "audit")}] ${cleanedMsg}`,
      );
    }
    blocks.push(fLines.join("\n"));
  }

  return appendReviewBoundaryLine(blocks.join("\n\n"), res);
}
