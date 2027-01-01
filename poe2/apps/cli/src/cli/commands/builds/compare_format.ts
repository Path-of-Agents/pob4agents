// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readNumberOr, readStringOr } from "@pob4agents/core";
import {
  isZhDisplayLang,
  pickLocalizedClassField,
  pickLocalizedField,
} from "../../display_lang.js";

function formatRatio(val: unknown): string {
  return typeof val === "number" && Number.isFinite(val) ? `${val.toFixed(2)}x` : "n/a";
}

function formatSignedInt(val: number): string {
  return val > 0 ? `+${val}` : String(val);
}

function formatSignedPct(val: number): string {
  return `${val >= 0 ? "+" : ""}${val.toFixed(1)}%`;
}

function appendConfigNormalizationMarkdown(
  lines: string[],
  norm: Readonly<Record<string, unknown>>,
): void {
  const dps = isRecord(norm.dps) ? norm.dps : {};
  const ehp = isRecord(norm.ehp) ? norm.ehp : {};
  const mainSide = isRecord(norm.main) ? norm.main : {};
  const refSide = isRecord(norm.ref) ? norm.ref : {};
  lines.push("");
  lines.push(`#### Config Normalization (${readStringOr(norm, "preset", "PinnacleSustained")})`);
  lines.push(
    `- DPS ratio: raw ${formatRatio(dps.rawRatio)} = config inflation ${formatRatio(dps.configInflationRatio)} x real build gap ${formatRatio(dps.normalizedRatio)} (Main ${readNumberOr(dps, "mainNormalized", 0).toFixed(1)} vs Ref ${readNumberOr(dps, "refNormalized", 0).toFixed(1)})`,
  );
  lines.push(
    `- EHP ratio: raw ${formatRatio(ehp.rawRatio)} = config inflation ${formatRatio(ehp.configInflationRatio)} x real build gap ${formatRatio(ehp.normalizedRatio)} (Main ${readNumberOr(ehp, "mainNormalized", 0).toFixed(1)} vs Ref ${readNumberOr(ehp, "refNormalized", 0).toFixed(1)})`,
  );
  const mainDiffs = Array.isArray(mainSide.strippedConfigDiffs)
    ? mainSide.strippedConfigDiffs.filter((s): s is string => typeof s === "string")
    : [];
  const refDiffs = Array.isArray(refSide.strippedConfigDiffs)
    ? refSide.strippedConfigDiffs.filter((s): s is string => typeof s === "string")
    : [];
  if (mainDiffs.length > 0) {
    lines.push(`- Main stripped config: ${mainDiffs.join("; ")}`);
  }
  if (refDiffs.length > 0) {
    lines.push(`- Ref stripped config: ${refDiffs.join("; ")}`);
  }
}

function appendSlotAttributionMarkdown(
  lines: string[],
  slotAttr: Readonly<Record<string, unknown>>,
): void {
  const topGaps = Array.isArray(slotAttr.topGaps) ? slotAttr.topGaps : [];
  const blocked = Array.isArray(slotAttr.blockedByRequirements)
    ? slotAttr.blockedByRequirements
    : [];
  const skippedWs = Array.isArray(slotAttr.skippedInactiveWeaponSet)
    ? slotAttr.skippedInactiveWeaponSet
    : [];
  lines.push("");
  lines.push(
    `#### Per-Slot Gear Attribution Top ${Math.max(topGaps.length, 3)} (WS${readNumberOr(slotAttr, "mainActiveWeaponSet", 1)}${slotAttr.normalizedConfig === true ? ", PinnacleSustained" : ""})`,
  );
  if (topGaps.length > 0) {
    lines.push("| Rank | Slot | Ref Gear | dDPS % | dEHP % | Notes |");
    lines.push("|---:|---|---|---:|---:|---|");
    for (const row of topGaps) {
      if (!isRecord(row)) continue;
      const refNames = Array.isArray(row.refItemNames)
        ? row.refItemNames.filter((s): s is string => typeof s === "string").join(" + ")
        : "";
      const notes: string[] = [];
      if (row.atomicWeaponPair === true) notes.push("atomic weapon pair");
      if (Array.isArray(row.carriedGrantedSkills) && row.carriedGrantedSkills.length > 0) {
        notes.push("granted-skill supports carried");
      }
      lines.push(
        `| ${readNumberOr(row, "rank", 0)} | ${readStringOr(row, "slot", "")} | ${refNames || "-"} | ${formatSignedPct(readNumberOr(row, "deltaDpsPct", 0))} | ${formatSignedPct(readNumberOr(row, "deltaEhpPct", 0))} | ${notes.join("; ") || "-"} |`,
      );
    }
  } else {
    lines.push("- No equipable slot upgrades found in active weapon set.");
  }
  if (blocked.length > 0) {
    lines.push("- Blocked by unmet requirements (excluded from equipable Top 3):");
    for (const row of blocked) {
      if (!isRecord(row)) continue;
      const reqs = Array.isArray(row.unmetRequirements)
        ? row.unmetRequirements
            .filter(isRecord)
            .map(
              (r) =>
                `${readStringOr(r, "stat")} ${readNumberOr(r, "current", 0)}/${readNumberOr(r, "required", 0)}`,
            )
            .join(", ")
        : "";
      const refNames = Array.isArray(row.refItemNames)
        ? row.refItemNames.filter((s): s is string => typeof s === "string").join(" + ")
        : "";
      lines.push(`  - ${readStringOr(row, "slot", "")} (${refNames}): unmet [${reqs}]`);
    }
  }
  if (skippedWs.length > 0) {
    const names = skippedWs
      .filter(isRecord)
      .map((s) => `${readStringOr(s, "slot")} (WS${readNumberOr(s, "weaponSet", 2)})`)
      .join(", ");
    if (names.length > 0) {
      lines.push(`- Skipped inactive weapon-set slots: ${names}`);
    }
  }
}

function appendPrereqDiffMarkdown(
  lines: string[],
  prereq: Readonly<Record<string, unknown>>,
): void {
  const mainSkill = isRecord(prereq.mainSkill) ? prereq.mainSkill : {};
  const prog = isRecord(prereq.progression) ? prereq.progression : {};
  const lv = isRecord(prog.level) ? prog.level : {};
  const passives = isRecord(prog.passivePoints) ? prog.passivePoints : {};
  const asc = isRecord(prog.ascendancyPoints) ? prog.ascendancyPoints : {};
  const spirit = isRecord(prereq.spirit) ? prereq.spirit : {};
  const missingUtil = Array.isArray(prereq.missingUtilityGroups) ? prereq.missingUtilityGroups : [];
  const stale = isRecord(prereq.staleBuild) ? prereq.staleBuild : {};

  lines.push("");
  lines.push("#### Prerequisites & Hard-Threshold Diff");
  lines.push(
    `- Main skill: ${readStringOr(mainSkill, "mainActiveName", "?")} (${readNumberOr(mainSkill, "mainLevel", 0)}/${readNumberOr(mainSkill, "mainQuality", 0)}%, ${readNumberOr(mainSkill, "mainSupportCount", 0)} supports) vs ${readStringOr(mainSkill, "refActiveName", "?")} (${readNumberOr(mainSkill, "refLevel", 0)}/${readNumberOr(mainSkill, "refQuality", 0)}%, ${readNumberOr(mainSkill, "refSupportCount", 0)} supports; dLv ${formatSignedInt(readNumberOr(mainSkill, "levelDelta", 0))}, dQ ${formatSignedInt(readNumberOr(mainSkill, "qualityDelta", 0))})`,
  );
  const commonSupportDiffs = Array.isArray(mainSkill.commonSupports)
    ? mainSkill.commonSupports
        .filter(isRecord)
        .filter(
          (s) => readNumberOr(s, "levelDelta", 0) !== 0 || readNumberOr(s, "qualityDelta", 0) !== 0,
        )
        .map(
          (s) =>
            `${readStringOr(s, "name")} (${readNumberOr(s, "mainLevel", 0)}/${readNumberOr(s, "mainQuality", 0)} -> ${readNumberOr(s, "refLevel", 0)}/${readNumberOr(s, "refQuality", 0)}, dLv ${formatSignedInt(readNumberOr(s, "levelDelta", 0))}, dQ ${formatSignedInt(readNumberOr(s, "qualityDelta", 0))})`,
        )
    : [];
  if (commonSupportDiffs.length > 0) {
    lines.push(`- Common support gem diffs: ${commonSupportDiffs.join(", ")}`);
  }
  const missingSupports = Array.isArray(mainSkill.missingSupports)
    ? mainSkill.missingSupports
        .filter(isRecord)
        .map(
          (s) =>
            `${readStringOr(s, "name")} (${readNumberOr(s, "level", 1)}/${readNumberOr(s, "quality", 0)})`,
        )
    : [];
  if (missingSupports.length > 0) {
    lines.push(`- Missing main-skill supports: ${missingSupports.join(", ")}`);
  }
  const ascPart =
    asc.known === true
      ? ` | Ascendancy: ${readNumberOr(asc, "main", 0)} -> ${readNumberOr(asc, "ref", 0)} (${formatSignedInt(readNumberOr(asc, "delta", 0))})`
      : "";
  lines.push(
    `- Progression: Lv ${readNumberOr(lv, "main", 1)} -> ${readNumberOr(lv, "ref", 1)} (${formatSignedInt(readNumberOr(lv, "delta", 0))}) | Passives: ${readNumberOr(passives, "main", 0)} -> ${readNumberOr(passives, "ref", 0)} (${formatSignedInt(readNumberOr(passives, "delta", 0))})${ascPart}`,
  );
  const gearSpDelta = readNumberOr(spirit, "gearSpiritDelta", 0);
  const postEquipSpNote =
    gearSpDelta !== 0
      ? ` (post-equip total ${readNumberOr(spirit, "mainPostEquipTotal", 0)}, net margin ${formatSignedInt(Math.round(readNumberOr(spirit, "netMarginAfterEquip", 0)))})`
      : "";
  const spiritAlert =
    spirit.refReservedExceedsMainTotal === true
      ? ` [SHORTFALL: ref uses ${readNumberOr(spirit, "shortfallForRefSetup", 0)} more than ${gearSpDelta !== 0 ? "Main post-equip total" : "Main total"}]`
      : "";
  lines.push(
    `- Spirit: Main ${readNumberOr(spirit, "mainUsed", 0)}/${readNumberOr(spirit, "mainTotal", 0)} (free ${readNumberOr(spirit, "mainUnreserved", 0)})${postEquipSpNote} vs Ref ${readNumberOr(spirit, "refUsed", 0)}/${readNumberOr(spirit, "refTotal", 0)} (free ${readNumberOr(spirit, "refUnreserved", 0)})${spiritAlert}`,
  );
  if (isRecord(prereq.attributes) && prereq.attributes.hasShortfall === true) {
    const gaps: string[] = [];
    for (const [label, key] of [
      ["Str", "str"],
      ["Dex", "dex"],
      ["Int", "int"],
    ] as const) {
      const entry = isRecord(prereq.attributes[key]) ? prereq.attributes[key] : null;
      const sf = entry !== null ? readNumberOr(entry, "shortfall", 0) : 0;
      if (entry !== null && sf > 0) {
        gaps.push(
          `${label} ${readNumberOr(entry, "mainPostEquip", 0)}/${readNumberOr(entry, "required", 0)} (-${sf})`,
        );
      }
    }
    if (gaps.length > 0) {
      lines.push(`- Attribute shortfall after equipping Ref gear: ${gaps.join(", ")}`);
    }
  }
  if (missingUtil.length > 0) {
    const items = missingUtil
      .filter(isRecord)
      .map(
        (u) =>
          `${readStringOr(u, "name")} [${readStringOr(u, "category")}, ${readStringOr(u, "status")}]`,
      );
    lines.push(`- Missing/disabled utility & buff groups: ${items.join(", ")}`);
  }
  const staleWarnings = Array.isArray(stale.warnings)
    ? stale.warnings.filter((s): s is string => typeof s === "string")
    : [];
  for (const warn of staleWarnings) {
    lines.push(`- Warning: ${warn}`);
  }
}

export function formatCompareMarkdown(res: Readonly<Record<string, unknown>>, lang = "en"): string {
  const main = isRecord(res.main) ? res.main : {};
  const ref = isRecord(res.ref) ? res.ref : {};
  const gap = isRecord(res.gap) ? res.gap : {};
  const dims = Array.isArray(res.dimensions) ? res.dimensions : [];
  const mainCls = pickLocalizedClassField(main, "classNameZh", "className", lang, "?");
  const refCls = pickLocalizedClassField(ref, "classNameZh", "className", lang, "?");
  const rawBottleneck = readStringOr(res, "topBottleneck", "none");
  let bottleneckLabel = rawBottleneck;
  if (isZhDisplayLang(lang)) {
    const matched = dims.find(
      (row): row is Readonly<Record<string, unknown>> =>
        isRecord(row) && readStringOr(row, "dimension") === rawBottleneck,
    );
    if (matched !== undefined) {
      bottleneckLabel = pickLocalizedField(
        matched,
        ["labelZh"],
        ["label", "dimension"],
        lang,
        rawBottleneck,
      );
    }
  }
  const lines = [
    `### PoE2 5-Dimension Compare Report (vs \`${readStringOr(res, "reference", "ref")}\`)`,
    `- Main: ${mainCls} Lv${readNumberOr(main, "level", 1)} | DPS=${readNumberOr(main, "primaryDps", 0).toFixed(1)} | EHP=${readNumberOr(main, "totalEhp", 0).toFixed(1)}`,
    `- Ref:  ${refCls} Lv${readNumberOr(ref, "level", 1)} | DPS=${readNumberOr(ref, "primaryDps", 0).toFixed(1)} | EHP=${readNumberOr(ref, "totalEhp", 0).toFixed(1)}`,
    `- Gap:  dDPS ${formatSignedPct(readNumberOr(gap, "deltaDpsPct", 0))} | dEHP ${formatSignedPct(readNumberOr(gap, "deltaEhpPct", 0))} | Top bottleneck: \`${bottleneckLabel}\``,
    "",
    "| Rank | Dimension | dDPS % | dEHP % | Impact |",
    "|---:|---|---:|---:|---:|",
  ];
  for (const row of dims) {
    if (!isRecord(row)) continue;
    const dimLabel = pickLocalizedField(row, ["labelZh"], ["label", "dimension"], lang, "");
    lines.push(
      `| ${readNumberOr(row, "rank", 0)} | ${dimLabel} | ${readNumberOr(row, "deltaDpsPct", 0).toFixed(1)}% | ${readNumberOr(row, "deltaEhpPct", 0).toFixed(1)}% | ${readNumberOr(row, "impactScore", 0).toFixed(1)} |`,
    );
  }
  if (isRecord(res.configNormalization)) {
    appendConfigNormalizationMarkdown(lines, res.configNormalization);
  }
  if (isRecord(res.slotAttribution)) {
    appendSlotAttributionMarkdown(lines, res.slotAttribution);
  }
  if (isRecord(res.prereqDiff)) {
    appendPrereqDiffMarkdown(lines, res.prereqDiff);
  }
  const treeDiff = isRecord(res.treeDiff) ? res.treeDiff : null;
  if (treeDiff !== null) {
    lines.push(
      `\n- Tree diff: +${readNumberOr(treeDiff, "addedCount", 0)} / -${readNumberOr(treeDiff, "removedCount", 0)} nodes | Gold respec: ${readNumberOr(treeDiff, "goldRespecTotal", 0)}`,
    );
  }
  const warnings = Array.isArray(res.warnings) ? res.warnings : [];
  for (const w of warnings) {
    if (typeof w === "string" && w.length > 0) {
      lines.push(`- [advisory] ${w}`);
    }
  }
  return lines.join("\n");
}

export function formatDiffMarkdown(res: Readonly<Record<string, unknown>>, lang = "en"): string {
  const before = isRecord(res.before) ? res.before : {};
  const after = isRecord(res.after) ? res.after : {};
  const treeDiff = isRecord(res.treeDiff) ? res.treeDiff : {};
  const targetLabel = pickLocalizedField(res, ["targetSourceZh"], ["targetSource"], lang, "other");
  const lines = [
    `### PoE2 Build Diff (target=\`${targetLabel}\`)`,
    `- Primary DPS (${readStringOr(before, "primaryDpsKey", "CombinedDPS")}): ${String(before.primaryDps ?? 0)} -> ${String(after.primaryDps ?? 0)}`,
    `- TotalEHP: ${String(before.totalEhp ?? 0)} -> ${String(after.totalEhp ?? 0)} | Life: ${String(before.life ?? 0)} -> ${String(after.life ?? 0)} | Spirit: ${String(before.spirit ?? 0)} -> ${String(after.spirit ?? 0)}`,
    `- Passive Tree: +${readNumberOr(treeDiff, "addedCount", 0)} / -${readNumberOr(treeDiff, "removedCount", 0)} nodes | Gold respec: ${readNumberOr(treeDiff, "goldRespecTotal", 0)}`,
  ];
  return lines.join("\n");
}
