// SPDX-License-Identifier: GPL-3.0-only

import { translatePoe2ClassOrAscendancy } from "@pob4agents/game-data";
import { extractActiveSpecNodeIds } from "./classify.js";
import { extractEquippedItemsFromXml, parseBuildMetaFromXml } from "./fixups/scan.js";
import { readXmlAttr } from "./xml_text.js";

const BUILD_TAG_RE = /<\s*Build\b([^>]*)>/i;
const PLAYER_STAT_RE = /<\s*PlayerStat\b([^>]*)\/?>/gi;
const SKILLS_BLOCK_RE = /<\s*Skills\b([^>]*)>([\s\S]*?)<\s*\/\s*Skills\s*>/i;
const SKILL_SET_RE = /<\s*SkillSet\b([^>]*)>([\s\S]*?)<\s*\/\s*SkillSet\s*>/gi;
const SKILL_BLOCK_RE = /<\s*Skill\b([^>]*)>([\s\S]*?)<\s*\/\s*Skill\s*>/gi;
const GEM_TAG_RE = /<\s*Gem\b([^>]*)\/?>/gi;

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
  const skillsMatch = SKILLS_BLOCK_RE.exec(xml);
  if (skillsMatch === null) {
    return { skillGroupsCount: 0, mainSkillLabel: "" };
  }
  const skillsAttrs = skillsMatch[1] ?? "";
  let region = skillsMatch[2] ?? "";
  const activeSetId = (readXmlAttr(skillsAttrs, "activeSkillSet") ?? "1").trim();

  const sets: Array<{ readonly id: string; readonly body: string }> = [];
  SKILL_SET_RE.lastIndex = 0;
  let setMatch = SKILL_SET_RE.exec(region);
  while (setMatch !== null) {
    sets.push({
      id: (readXmlAttr(setMatch[1] ?? "", "id") ?? "").trim(),
      body: setMatch[2] ?? "",
    });
    setMatch = SKILL_SET_RE.exec(region);
  }
  if (sets.length > 0) {
    const chosen = sets.find((s) => s.id === activeSetId) ?? sets[0];
    if (chosen !== undefined) {
      region = chosen.body;
    }
  }

  const labels: string[] = [];
  SKILL_BLOCK_RE.lastIndex = 0;
  let sm = SKILL_BLOCK_RE.exec(region);
  while (sm !== null) {
    const sAttrs = sm[1] ?? "";
    const sBody = sm[2] ?? "";
    let label = (readXmlAttr(sAttrs, "label") ?? "").trim();
    if (label.length === 0) {
      GEM_TAG_RE.lastIndex = 0;
      let gm = GEM_TAG_RE.exec(sBody);
      while (gm !== null) {
        const gAttrs = gm[1] ?? "";
        const enabled = (readXmlAttr(gAttrs, "enabled") ?? "true").trim().toLowerCase() !== "false";
        const gemName = (
          readXmlAttr(gAttrs, "nameSpec") ??
          readXmlAttr(gAttrs, "skillId") ??
          ""
        ).trim();
        if (enabled && gemName.length > 0) {
          label = gemName;
          break;
        }
        gm = GEM_TAG_RE.exec(sBody);
      }
    }
    labels.push(label);
    sm = SKILL_BLOCK_RE.exec(region);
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
  const buildAttrs = BUILD_TAG_RE.exec(xml)?.[1] ?? "";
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
  PLAYER_STAT_RE.lastIndex = 0;
  let pm = PLAYER_STAT_RE.exec(xml);
  while (pm !== null) {
    const attrs = pm[1] ?? "";
    const statKey = (readXmlAttr(attrs, "stat") ?? "").trim();
    const rawVal = (readXmlAttr(attrs, "value") ?? "").trim();
    if (statKey.length > 0 && rawVal.length > 0) {
      const asNum = Number(rawVal);
      stats[statKey] = Number.isFinite(asNum) ? asNum : rawVal;
    }
    pm = PLAYER_STAT_RE.exec(xml);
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
