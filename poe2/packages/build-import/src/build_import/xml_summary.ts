// SPDX-License-Identifier: GPL-3.0-only

import {
  scanXmlOpenTags,
  scanXmlTagBlocks,
  translatePoe2ClassOrAscendancy,
} from "@pob4agents/game-data";
import { extractActiveSpecNodeIds } from "./classify.js";
import { extractEquippedItemsFromXml, parseBuildMetaFromXml } from "./fixups/scan.js";
import { readXmlAttr } from "./xml_text.js";

export interface XmlImportSummary {
  readonly level: number;
  readonly className: string;
  readonly ascendClassName: string;
  readonly classNameZh: string;
  readonly ascendClassNameZh: string;
  readonly treeVersion: string;
  readonly mainSocketGroup: number;
  readonly mainSkillLabel: string;
  readonly allocatedNodesCount: number;
  readonly equippedItemsCount: number;
  readonly skillGroupsCount: number;
}

export interface XmlImportSummaryAndStats {
  readonly summary: XmlImportSummary;
  readonly stats: Readonly<Record<string, number | string>>;
  readonly statsSource: "xml_player_stat" | "none";
}

function parseSkillsSummary(
  xml: string,
  mainSocketGroup: number,
): { readonly skillGroupsCount: number; readonly mainSkillLabel: string } {
  const skillsBlock = scanXmlTagBlocks(xml, "Skills", { caseInsensitive: true })[0];
  if (skillsBlock === undefined || skillsBlock.selfClosing) {
    return { skillGroupsCount: 0, mainSkillLabel: "" };
  }
  const skillsAttrs = skillsBlock.header;
  let region = skillsBlock.inner;
  const activeSetId = (readXmlAttr(skillsAttrs, "activeSkillSet") ?? "1").trim();

  const sets = scanXmlTagBlocks(region, "SkillSet", { caseInsensitive: true }).map((b) => ({
    id: (readXmlAttr(b.header, "id") ?? "").trim(),
    body: b.inner,
  }));
  if (sets.length > 0) {
    const chosen = sets.find((s) => s.id === activeSetId) ?? sets[0];
    if (chosen !== undefined) {
      region = chosen.body;
    }
  }

  const labels: string[] = [];
  for (const skillBlock of scanXmlTagBlocks(region, "Skill", { caseInsensitive: true })) {
    let label = (readXmlAttr(skillBlock.header, "label") ?? "").trim();
    if (label.length === 0 && !skillBlock.selfClosing) {
      for (const gemTag of scanXmlOpenTags(skillBlock.inner, "Gem", { caseInsensitive: true })) {
        const enabled =
          (readXmlAttr(gemTag.header, "enabled") ?? "true").trim().toLowerCase() !== "false";
        const gemName = (
          readXmlAttr(gemTag.header, "nameSpec") ??
          readXmlAttr(gemTag.header, "skillId") ??
          ""
        ).trim();
        if (enabled && gemName.length > 0) {
          label = gemName;
          break;
        }
      }
    }
    labels.push(label);
  }

  const idx = Math.max(0, mainSocketGroup - 1);
  const mainSkillLabel = labels[idx] ?? labels.find((l) => l.length > 0) ?? "";
  return { skillGroupsCount: labels.length, mainSkillLabel };
}

/**
 * Parse compact summary metadata + `<PlayerStat>` entries directly from PoB2 XML
 * for `pob2 import --format summary` (stays well under 4 KB JSON).
 */
export function extractXmlImportSummaryAndStats(xml: string): XmlImportSummaryAndStats {
  const meta = parseBuildMetaFromXml(xml);
  const buildAttrs = scanXmlOpenTags(xml, "Build", { caseInsensitive: true })[0]?.header ?? "";
  const rawMainGroup = readXmlAttr(buildAttrs, "mainSocketGroup");
  const parsedMainGroup =
    rawMainGroup !== undefined && /^\d+$/.test(rawMainGroup.trim())
      ? Number.parseInt(rawMainGroup.trim(), 10)
      : 1;
  const mainSocketGroup = Math.max(1, parsedMainGroup);

  const className = meta.className || "Unknown";
  const ascendClassName = meta.ascendClassName || "";
  const classNameZh = translatePoe2ClassOrAscendancy(className, "cn") ?? "";
  const ascendClassNameZh =
    ascendClassName.length > 0 ? (translatePoe2ClassOrAscendancy(ascendClassName, "cn") ?? "") : "";

  const allocatedNodesCount = extractActiveSpecNodeIds(xml).length;
  const equippedItemsCount = extractEquippedItemsFromXml(xml).length;
  const { skillGroupsCount, mainSkillLabel } = parseSkillsSummary(xml, mainSocketGroup);

  const stats: Record<string, number | string> = {};
  for (const statTag of scanXmlOpenTags(xml, "PlayerStat", { caseInsensitive: true })) {
    const statKey = (readXmlAttr(statTag.header, "stat") ?? "").trim();
    const rawVal = (readXmlAttr(statTag.header, "value") ?? "").trim();
    if (statKey.length > 0 && rawVal.length > 0) {
      const asNum = Number(rawVal);
      stats[statKey] = Number.isFinite(asNum) ? asNum : rawVal;
    }
  }

  const statsSource = Object.keys(stats).length > 0 ? "xml_player_stat" : "none";
  return {
    summary: {
      level: meta.level ?? 1,
      className,
      ascendClassName,
      classNameZh,
      ascendClassNameZh,
      treeVersion: meta.treeVersion ?? "1_0",
      mainSocketGroup,
      mainSkillLabel,
      allocatedNodesCount,
      equippedItemsCount,
      skillGroupsCount,
    },
    stats,
    statsSource,
  };
}
