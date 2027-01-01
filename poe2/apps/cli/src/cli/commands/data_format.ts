// SPDX-License-Identifier: GPL-3.0-only
import { echoArg, isRecord, ownValue, readOptionalNumber, readStringOr } from "@pob4agents/core";
import { type FilteredUnobtainableGemSummary, UNOBTAINABLE_1_0_LABEL } from "@pob4agents/game-data";
import type { DataQueryKind, queryGameData } from "@pob4agents/game-store";

function readStrArray(obj: Readonly<Record<string, unknown>>, key: string): string[] {
  const raw = obj[key];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

function formatUnlockConstraintTag(raw: unknown): string {
  if (!isRecord(raw)) {
    return "";
  }
  const parts: string[] = [];
  const asc = readStringOr(raw, "ascendancy");
  if (asc.length > 0) {
    parts.push(asc);
  }
  const reqNodes = Array.isArray(raw.nodes)
    ? raw.nodes.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n > 0)
    : [];
  if (asc.length === 0 && reqNodes.length > 0) {
    parts.push(reqNodes.map((n) => `#${n}`).join("+"));
  }
  const vr = isRecord(raw.variantRequirement) ? raw.variantRequirement : null;
  const vrNodeId = vr !== null ? readOptionalNumber(vr, "nodeId") : undefined;
  if (vrNodeId !== undefined && Number.isInteger(vrNodeId) && vrNodeId > 0) {
    const vrEff = vr !== null ? readOptionalNumber(vr, "effectId") : undefined;
    const effSuffix =
      vrEff !== undefined && Number.isInteger(vrEff) && vrEff > 0 ? `@${vrEff}` : "";
    parts.push(`variant #${vrNodeId}${effSuffix}`);
  }
  return parts.length > 0 ? ` · Unlock: ${parts.join(", ")}` : "";
}

function formatTreeDataItemLines(item: Readonly<Record<string, unknown>>): string[] {
  const entryType = readStringOr(item, "entryType");
  if (entryType === "jewel_sockets") {
    const rawIds = Array.isArray(item.nodeIds)
      ? item.nodeIds.filter((n): n is number => typeof n === "number" && Number.isFinite(n))
      : [];
    const count = readOptionalNumber(item, "count") ?? rawIds.length;
    const idsText = rawIds
      .slice(0, 12)
      .map((n) => `#${Math.trunc(n)}`)
      .join(", ");
    const more = rawIds.length > 12 ? ", ..." : "";
    return [`- **Jewel Sockets** (${Math.trunc(count)})${idsText ? `: ${idsText}${more}` : ""}`];
  }
  if (entryType === "class_spec") {
    const cls = readStringOr(item, "className");
    const asc = readStringOr(item, "ascendancyName");
    const classId = readOptionalNumber(item, "classId");
    const title = asc ? `${asc} (${cls})` : cls || "Class";
    const idTag = classId !== undefined ? ` [classId=${Math.trunc(classId)}]` : "";
    return [`- **${title}**${idTag}`];
  }
  const name = readStringOr(item, "name") || entryType || "node";
  const nodeId = readOptionalNumber(item, "nodeId");
  const idTag = nodeId !== undefined && nodeId > 0 ? ` (#${Math.trunc(nodeId)})` : "";
  const zh = readStringOr(item, "zhCn") || readStringOr(item, "localizedName");
  const zhPart = zh && zh !== name ? ` — ${zh}` : "";
  const ascName = readStringOr(item, "ascendancyName");
  const unlockTag = formatUnlockConstraintTag(item.unlockConstraint);

  let kindTag = "";
  if (entryType === "class_start") {
    const classesStart = readStrArray(item, "classesStart");
    if (classesStart.length > 1) {
      kindTag = ` [Class Start (shared: ${classesStart.join(" / ")})]`;
    } else if (classesStart.length === 1) {
      kindTag = ` [Class Start: ${classesStart[0]}]`;
    } else {
      kindTag = " [Class Start]";
    }
  } else if (entryType === "ascendancy_start") {
    kindTag = ` [Ascendancy Start${ascName ? `: ${ascName}` : ""}]`;
  } else if (entryType === "jewel_socket") {
    kindTag = " [Jewel Socket]";
  } else if (entryType === "mastery") {
    kindTag = " [Mastery]";
  } else if (entryType === "keystone") {
    kindTag = ` [Keystone${unlockTag}]`;
  } else if (entryType === "ascendancy_notable") {
    kindTag = ` [Ascendancy${ascName ? `: ${ascName}` : ""}]`;
  } else if (entryType === "notable") {
    kindTag = ` [Notable${unlockTag}]`;
  } else if (entryType === "ascendancy_passive") {
    kindTag = ` [Ascendancy Passive${ascName ? `: ${ascName}` : ""}]`;
  } else if (entryType === "passive_node") {
    kindTag = ` [Passive${unlockTag}]`;
  } else if (unlockTag.length > 0) {
    kindTag = ` [${unlockTag.slice(3)}]`;
  }

  const resolvedClass = readStringOr(item, "resolvedClass");
  const classTag = resolvedClass.length > 0 ? ` [Class: ${resolvedClass}]` : "";
  const matchedVariants = readStrArray(item, "matchedSwitchVariants");
  const matchedVariantTag =
    matchedVariants.length > 0 ? ` [matched variant: ${matchedVariants.join(", ")}]` : "";
  const wsTag =
    typeof item.weaponSetEligible === "boolean"
      ? item.weaponSetEligible
        ? " [WS: eligible]"
        : ` [WS: blocked${readStringOr(item, "weaponSetIneligibleReason") ? `:${readStringOr(item, "weaponSetIneligibleReason")}` : ""}]`
      : "";

  const lines = [`- **${name}**${idTag}${zhPart}${kindTag}${classTag}${matchedVariantTag}${wsTag}`];
  for (const st of readStrArray(item, "stats").slice(0, 8)) {
    lines.push(`  - ${st}`);
  }
  const rawSwitchVariants = ownValue(item, "switchVariants");
  if (isRecord(rawSwitchVariants)) {
    const parts: string[] = [];
    for (const [variantKey, rawVar] of Object.entries(rawSwitchVariants)) {
      if (!isRecord(rawVar)) continue;
      const vName = readStringOr(rawVar, "name") || name;
      const vAsc = readStringOr(rawVar, "ascendancyName");
      const vStats = readStrArray(rawVar, "stats");
      const ascPart = vAsc.length > 0 && vAsc !== ascName ? ` [Ascendancy: ${vAsc}]` : "";
      const statSnippet =
        vStats.length > 0 && (vName !== name || ascPart.length === 0)
          ? ` (${vStats.slice(0, 3).join("; ")}${vStats.length > 3 ? "; ..." : ""})`
          : "";
      parts.push(`${variantKey} -> **${vName}**${ascPart}${statSnippet}`);
    }
    if (parts.length > 0) {
      lines.push(`  - Switch variants: ${parts.join(" | ")}`);
    }
  }
  if (Array.isArray(item.neighbors)) {
    const nbParts: string[] = [];
    for (const rawNb of item.neighbors) {
      if (!isRecord(rawNb)) continue;
      const nbId = readOptionalNumber(rawNb, "nodeId");
      if (nbId === undefined) continue;
      const nbName = readStringOr(rawNb, "name") || `#${Math.trunc(nbId)}`;
      const nbZh = readStringOr(rawNb, "zhCn");
      const nbLabel = nbZh && nbZh !== nbName ? `${nbName}/${nbZh}` : nbName;
      nbParts.push(`#${Math.trunc(nbId)} ${nbLabel}`);
    }
    if (nbParts.length > 0) {
      lines.push(`  - Neighbors (${nbParts.length}): ${nbParts.join(", ")}`);
    }
  }
  return lines;
}

export function formatDataItemLines(
  kind: DataQueryKind,
  item: Readonly<Record<string, unknown>>,
): string[] {
  if (kind === "tree") {
    return formatTreeDataItemLines(item);
  }

  if (kind === "unique") {
    const name = readStringOr(item, "name") || "Unique";
    const baseType = readStringOr(item, "baseType");
    const itemClass = readStringOr(item, "itemClass");
    const local = readStringOr(item, "localizedName");
    const header = `- **${name}**${local && local !== name ? ` (${local})` : ""}${baseType ? ` — ${baseType}` : ""}${itemClass ? ` [${itemClass}]` : ""}`;
    const lines = [header];
    const implicits = readStrArray(item, "implicits");
    const impSet = new Set(implicits);
    for (const imp of implicits) {
      lines.push(`  - [implicit] ${imp}`);
    }
    for (const mod of readStrArray(item, "mods")) {
      if (!impSet.has(mod)) {
        lines.push(`  - ${mod}`);
      }
    }
    const note = readStringOr(item, "note");
    if (item.modsMissingInEngine === true && note.length > 0) {
      lines.push(`  - [note] ${note}`);
    }
    return lines;
  }

  if (kind === "gem") {
    const name = readStringOr(item, "name") || "Gem";
    const variantLabel = readStringOr(item, "variantLabel");
    const variantPart = variantLabel.length > 0 ? ` [${variantLabel}]` : "";
    const zh = readStringOr(item, "zhCn") || readStringOr(item, "zhTw");
    const kindLabel = item.isSupport === true ? "Support" : "Active";
    const unobtainableTag =
      item.obtainable === false
        ? ` ${readStringOr(item, "obtainabilityLabel") || UNOBTAINABLE_1_0_LABEL}`
        : "";
    const lines = [
      `- **${name}**${variantPart}${zh ? ` (${zh})` : ""} [${kindLabel}]${unobtainableTag}`,
    ];
    const unobtainableNote = readStringOr(item, "unobtainableNote");
    if (item.obtainable === false && unobtainableNote.length > 0) {
      lines.push(`  - Obtainability: ${unobtainableNote}`);
    }
    const tags = readStrArray(item, "tags");
    if (tags.length > 0) {
      lines.push(`  - Tags: ${tags.join(", ")}`);
    }
    const metaParts: string[] = [];
    const maxLv = readOptionalNumber(item, "naturalMaxLevel");
    if (maxLv !== undefined) metaParts.push(`Max Lv ${maxLv}`);
    const reqLv = readOptionalNumber(item, "levelRequirement");
    if (reqLv !== undefined && reqLv > 0) metaParts.push(`Req Lv ${reqLv}`);
    const spiritCost = readOptionalNumber(item, "spiritCost");
    if (spiritCost !== undefined && spiritCost > 0) metaParts.push(`Spirit ${spiritCost}`);
    const manaCost = readOptionalNumber(item, "manaCost");
    if (manaCost !== undefined && manaCost > 0) metaParts.push(`Mana ${manaCost}`);
    const castTime = readOptionalNumber(item, "castTime");
    if (castTime !== undefined && castTime > 0) metaParts.push(`Cast ${castTime}s`);
    if (metaParts.length > 0) {
      lines.push(`  - Meta: ${metaParts.join(" | ")}`);
    }
    const qualityStats = readStrArray(item, "qualityStats");
    if (qualityStats.length > 0) {
      lines.push(`  - Quality (inherent): ${qualityStats.join("; ")}`);
    }
    const gemlingAltQualityStats = readStrArray(item, "gemlingAltQualityStats");
    if (gemlingAltQualityStats.length > 0) {
      lines.push(
        `  - Gemling Alt Quality (requires Advanced Thaumaturgy): ${gemlingAltQualityStats.join("; ")}`,
      );
    }
    const desc = readStringOr(item, "description");
    if (desc.length > 0) {
      lines.push(`  - ${desc}`);
    }
    for (const st of readStrArray(item, "stats").slice(0, 8)) {
      lines.push(`  - ${st}`);
    }
    return lines;
  }

  if (kind === "mod") {
    const name = readStringOr(item, "name") || readStringOr(item, "modId") || "mod";
    const slug = readStringOr(item, "itemClassSlug");
    const affix = readStringOr(item, "affix");
    const ilvl = readOptionalNumber(item, "ilvl");
    const metaParts: string[] = [];
    if (slug.length > 0) metaParts.push(slug);
    if (affix.length > 0) metaParts.push(affix);
    if (ilvl !== undefined && ilvl > 0) metaParts.push(`iLvl ${Math.trunc(ilvl)}`);
    const metaTag = metaParts.length > 0 ? ` [${metaParts.join(" · ")}]` : "";
    const text = readStringOr(item, "text").replace(/\s*\n\s*/g, " / ");
    const statId = readStringOr(item, "statId");
    const unlockNote = readStringOr(item, "unlockNote");
    const suffixParts: string[] = [];
    if (statId.length > 0) suffixParts.push(`\`${statId}\``);
    if (unlockNote.length > 0) suffixParts.push(unlockNote);
    const suffix = suffixParts.length > 0 ? ` (${suffixParts.join(" · ")})` : "";
    return [`- **${name}**${metaTag}${text ? ` — ${text}` : ""}${suffix}`];
  }

  if (kind === "rune") {
    const name = readStringOr(item, "name") || "Rune";
    const zh = readStringOr(item, "zhCn") || readStringOr(item, "zhTw");
    const runeKind = readStringOr(item, "kind");
    const reqLv = readOptionalNumber(item, "reqLevel");
    const metaParts: string[] = [];
    if (runeKind.length > 0) metaParts.push(runeKind);
    if (reqLv !== undefined && reqLv > 0) metaParts.push(`ReqLv ${Math.trunc(reqLv)}`);
    if (item.isSocketBound === true) metaParts.push("Socket-Bound");
    const metaTag = metaParts.length > 0 ? ` [${metaParts.join(" · ")}]` : "";
    const lines = [`- **${name}**${zh && zh !== name ? ` (${zh})` : ""}${metaTag}`];
    if (isRecord(item.slots)) {
      for (const [slotKey, rawEffect] of Object.entries(item.slots)) {
        if (Array.isArray(rawEffect)) {
          const mods = rawEffect.filter(
            (m): m is string => typeof m === "string" && m.trim().length > 0,
          );
          if (mods.length > 0) {
            lines.push(`  - [${slotKey}] ${mods.join("; ")}`);
          }
        } else if (isRecord(rawEffect)) {
          const stats = readStrArray(rawEffect, "stats");
          const bonded = readStrArray(rawEffect, "bonded");
          const parts: string[] = [];
          if (stats.length > 0) parts.push(stats.join("; "));
          if (bonded.length > 0) parts.push(`Bonded: ${bonded.join("; ")}`);
          if (parts.length > 0) {
            lines.push(`  - [${slotKey}] ${parts.join(" | ")}`);
          }
        }
      }
    }
    return lines;
  }

  if (kind === "translate") {
    const en = readStringOr(item, "en") || readStringOr(item, "name") || "term";
    const domain = readStringOr(item, "domain");
    const disamb = readStringOr(item, "disambiguation");
    const id = readStringOr(item, "id");
    const tag = disamb || domain;
    const idSuffix = id.length > 0 && !tag.includes(id) ? ` · \`${id}\`` : "";
    const targetVal =
      readStringOr(item, "targetRealmValue") ||
      readStringOr(item, "localized") ||
      readStringOr(item, "cn") ||
      readStringOr(item, "tw");
    const cn = readStringOr(item, "cn");
    const tw = readStringOr(item, "tw");
    const cnStatus = readStringOr(item, "cnStatus");
    const matchedVia = readStringOr(item, "matchedVia");
    const unobtainableTag =
      item.obtainable === false
        ? ` ${readStringOr(item, "obtainabilityLabel") || UNOBTAINABLE_1_0_LABEL}`
        : "";
    const crossRealmTag =
      matchedVia === "tw_cross_realm" && cn.length > 0
        ? ` [TW名命中，国服官译: ${cn}]`
        : matchedVia === "cn_cross_realm" && tw.length > 0
          ? ` [CN名命中，台服官译: ${tw}]`
          : "";
    const detail =
      targetVal === "NO_CN" || (cnStatus === "NO_CN" && cn.length === 0 && targetVal === "NO_CN")
        ? `NO_CN (无国服官译，保留英文${tw ? ` | TW: ${tw}` : ""})`
        : cn && tw && cn !== tw
          ? `${targetVal} (CN: ${cn} | TW: ${tw})`
          : targetVal || en;
    return [
      `- ${en}${tag ? ` [${tag}${idSuffix}]` : ""}${unobtainableTag} — ${detail}${crossRealmTag}`,
    ];
  }

  const label =
    readStringOr(item, "name") ||
    readStringOr(item, "en") ||
    readStringOr(item, "modId") ||
    readStringOr(item, "id") ||
    readStringOr(item, "entryType") ||
    "entry";
  const extra =
    readStringOr(item, "zhCn") ||
    readStringOr(item, "localizedName") ||
    readStringOr(item, "baseType") ||
    readStringOr(item, "slug") ||
    readStringOr(item, "text");
  return [`- ${label}${extra ? ` — ${extra}` : ""}`];
}

export function formatFilteredUnobtainableGemsLines(
  filteredCount: number,
  summaries: readonly FilteredUnobtainableGemSummary[],
): string[] {
  if (filteredCount <= 0) {
    return [];
  }
  const shown = summaries.slice(0, 20);
  const lines = [
    `> ${UNOBTAINABLE_1_0_LABEL} 已默认过滤 ${filteredCount} 个不可获取宝石（使用 \`--include-unobtainable\` 可包含并标注查看）：`,
  ];
  for (const s of shown) {
    const zh = s.zhCn || s.zhTw;
    const zhPart = zh && zh !== s.name ? ` (${zh})` : "";
    const notePart = s.note !== undefined && s.note.length > 0 ? ` — ${s.note}` : "";
    lines.push(`> - ${s.label} **${s.name}**${zhPart}${notePart}`);
  }
  if (filteredCount > shown.length) {
    lines.push(`> - ... 及另外 ${filteredCount - shown.length} 个不可获取宝石`);
  }
  return lines;
}

export function renderSingleDataMarkdown(
  res: ReturnType<typeof queryGameData>,
  options: {
    readonly full?: boolean | undefined;
    readonly payload?: Readonly<Record<string, unknown>> | undefined;
  } = {},
): string {
  const full = options.full === true;
  const rawDisplayItems =
    options.payload !== undefined && Array.isArray(options.payload.items)
      ? options.payload.items.filter((it): it is Record<string, unknown> => isRecord(it))
      : res.items;
  const defaultOmitted =
    !full &&
    options.payload !== undefined &&
    typeof options.payload.truncatedCount === "number" &&
    options.payload.truncatedCount > 0
      ? Math.trunc(options.payload.truncatedCount)
      : 0;
  const nativeTotal =
    options.payload !== undefined && typeof options.payload.totalMatched === "number"
      ? options.payload.totalMatched
      : res.totalMatched;
  const displayTotal =
    nativeTotal !== undefined
      ? nativeTotal
      : defaultOmitted > 0
        ? rawDisplayItems.length + defaultOmitted
        : undefined;
  const countLabel =
    displayTotal !== undefined && displayTotal > rawDisplayItems.length
      ? `${rawDisplayItems.length}/${displayTotal}`
      : String(rawDisplayItems.length);
  const classPart = res.resolvedClass !== undefined ? `, class=${res.resolvedClass}` : "";
  const lines = [
    `### PoE2 Offline Data — \`${res.kind}\` (query=\`${echoArg(res.query) || "*"}\`, realm=${res.realm}${classPart}, count=${countLabel})`,
  ];
  const MAX_DATA_MD_CHARS = 14_000;
  let renderedChars = lines[0]?.length ?? 0;
  let renderedCount = 0;
  for (const item of rawDisplayItems) {
    const itemLines = formatDataItemLines(res.kind, item);
    const itemChars = itemLines.reduce((sum, ln) => sum + ln.length + 1, 0);
    if (!full && renderedCount > 0 && renderedChars + itemChars > MAX_DATA_MD_CHARS) {
      break;
    }
    lines.push(...itemLines);
    renderedChars += itemChars;
    renderedCount += 1;
  }
  if (renderedCount < rawDisplayItems.length) {
    lines.push(
      `- ... omitted ${rawDisplayItems.length - renderedCount} additional item(s) from Markdown output (use \`--full\`, \`--json\`, narrow your query, or lower \`--limit\`).`,
    );
  }
  if (nativeTotal !== undefined && nativeTotal > rawDisplayItems.length) {
    lines.push(
      `- Showing ${rawDisplayItems.length} of ${nativeTotal} matches; pass \`--limit <N>\` or narrow your query to see more.`,
    );
  } else if (defaultOmitted > 0) {
    lines.push(
      `- ... (+${defaultOmitted} more match(es) omitted; pass \`--full\` or \`--limit <N>\` to see more).`,
    );
  }
  if (
    res.kind === "gem" &&
    res.filteredUnobtainableCount !== undefined &&
    res.filteredUnobtainableCount > 0
  ) {
    lines.push(
      ...formatFilteredUnobtainableGemsLines(
        res.filteredUnobtainableCount,
        res.filteredUnobtainable ?? [],
      ),
    );
  }
  if (res.r05Disclosure !== undefined) {
    lines.push(`- ${res.r05Disclosure}`);
  }
  if (res.missingNodeIds !== undefined && res.missingNodeIds.length > 0) {
    lines.push(`- Missing node IDs: [${res.missingNodeIds.join(", ")}]`);
  }
  for (const w of res.warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return lines.join("\n");
}
