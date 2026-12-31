// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { CraftL10nDocSchema, EnBasesDocSchema, WegameCnStatPatchDocSchema } from "./schemas.js";

export interface VerifiedCnBaseOverrideEntry {
  readonly canonicalEn: string;
  readonly cn: string;
  readonly tw: string;
}

/**
 * Verified official PoE2 1.0 CN/TW item base pairs (`poe2db.tw/cn` + `poe2db.tw/tw`) whose
 * TW names contain zero strict-Traditional Han characters and therefore cannot be distinguished
 * from Simplified CN by script-only heuristics (`hasStrictTraditionalHan`).
 *
 * Consumed across SSOT compilation, Trade2 CN refresh, PoE2DB overlay, and drift checks so
 * every regeneration path deterministically preserves both CN names and TW aliases.
 */
export const VERIFIED_CN_TW_BASE_OVERRIDES: readonly VerifiedCnBaseOverrideEntry[] = [
  { canonicalEn: "Amphora Trap", cn: "土罐陷阱", tw: "陶罐陷阱" },
  { canonicalEn: "Cultist Tower Shield", cn: "密会塔盾", tw: "教徒塔盾" },
  { canonicalEn: "Defiant Tower Shield", cn: "无畏塔盾", tw: "忤逆塔盾" },
  { canonicalEn: "Phantom Kris", cn: "幻影匕首", tw: "幻影曲刃" },
  { canonicalEn: "Plate Piercer", cn: "破甲刺刃", tw: "穿甲匕首" },
  { canonicalEn: "Plumed Cap", cn: "羽饰便帽", tw: "羽毛便帽" },
  { canonicalEn: "Primed Quiver", cn: "精工箭袋", tw: "灌注箭袋" },
  { canonicalEn: "Reckoner Jacket", cn: "清算外衣", tw: "制裁者外衣" },
  { canonicalEn: "Volant Quiver", cn: "飞矢箭袋", tw: "速射箭袋" },
  { canonicalEn: "Winged Dagger", cn: "翼形匕首", tw: "羽翼匕首" },
] as const;

export function applyVerifiedCnBaseOverridesToRecord(
  zhToBase: Record<string, string>,
  validBases?: ReadonlySet<string>,
): void {
  for (const entry of VERIFIED_CN_TW_BASE_OVERRIDES) {
    if (validBases !== undefined && !validBases.has(entry.canonicalEn)) {
      continue;
    }
    if (!Object.hasOwn(zhToBase, entry.tw)) {
      zhToBase[entry.tw] = entry.canonicalEn;
    }
    if (!Object.hasOwn(zhToBase, entry.cn)) {
      zhToBase[entry.cn] = entry.canonicalEn;
    }
  }
}

export function applyVerifiedCnBaseOverridesToMap(
  zhToBase: Map<string, string>,
  validBases?: ReadonlySet<string>,
): number {
  let added = 0;
  for (const entry of VERIFIED_CN_TW_BASE_OVERRIDES) {
    if (validBases !== undefined && !validBases.has(entry.canonicalEn)) {
      continue;
    }
    if (!zhToBase.has(entry.tw)) {
      zhToBase.set(entry.tw, entry.canonicalEn);
      added += 1;
    }
    if (!zhToBase.has(entry.cn)) {
      zhToBase.set(entry.cn, entry.canonicalEn);
      added += 1;
    }
  }
  return added;
}

export function mergeVerifiedCnBaseEnToCn(
  alignedBases: ReadonlyMap<string, string>,
  validBases?: ReadonlySet<string>,
): Map<string, string> {
  const out = new Map<string, string>(alignedBases);
  for (const entry of VERIFIED_CN_TW_BASE_OVERRIDES) {
    if (validBases !== undefined && !validBases.has(entry.canonicalEn)) {
      continue;
    }
    if (!out.has(entry.canonicalEn)) {
      out.set(entry.canonicalEn, entry.cn);
    }
  }
  return out;
}

export interface VerifyCnBaseOverridesResult {
  readonly ok: boolean;
  readonly checkedCount: number;
  readonly totalCount: number;
  readonly violations: readonly string[];
}

function readGzJsonUnknown(filePath: string): unknown {
  return JSON.parse(gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
}

/**
 * Offline drift check verifying every entry in `VERIFIED_CN_TW_BASE_OVERRIDES` (present in
 * `poe2_en_bases.json.gz`) survives in `poe2_craft_l10n.json.gz` (both CN & TW keys) and
 * `wegame_cn_stat_patch.json.gz` (`base_en_to_cn[en] === cn`).
 */
export function verifyCnBaseOverridesInSsot(dataDir: string): VerifyCnBaseOverridesResult {
  const enBasesPath = path.join(dataDir, "poe2_en_bases.json.gz");
  const craftPath = path.join(dataDir, "poe2_craft_l10n.json.gz");
  const patchPath = path.join(dataDir, "wegame_cn_stat_patch.json.gz");
  const enBases = EnBasesDocSchema.parse(readGzJsonUnknown(enBasesPath));
  const craft = CraftL10nDocSchema.parse(readGzJsonUnknown(craftPath));
  const patch = WegameCnStatPatchDocSchema.parse(readGzJsonUnknown(patchPath));
  const baseEnToCn = patch.base_en_to_cn ?? {};

  const violations: string[] = [];
  let checkedCount = 0;

  for (const entry of VERIFIED_CN_TW_BASE_OVERRIDES) {
    if (!Object.hasOwn(enBases, entry.canonicalEn)) {
      continue;
    }
    checkedCount += 1;
    const cnTarget = Object.hasOwn(craft.zh_to_base, entry.cn)
      ? craft.zh_to_base[entry.cn]
      : undefined;
    if (cnTarget !== entry.canonicalEn) {
      violations.push(
        `poe2_craft_l10n.zh_to_base['${entry.cn}'] expected '${entry.canonicalEn}', got '${String(cnTarget)}'`,
      );
    }
    const twTarget = Object.hasOwn(craft.zh_to_base, entry.tw)
      ? craft.zh_to_base[entry.tw]
      : undefined;
    if (twTarget !== entry.canonicalEn) {
      violations.push(
        `poe2_craft_l10n.zh_to_base['${entry.tw}'] expected '${entry.canonicalEn}', got '${String(twTarget)}'`,
      );
    }
    const patchCn = Object.hasOwn(baseEnToCn, entry.canonicalEn)
      ? baseEnToCn[entry.canonicalEn]
      : undefined;
    if (patchCn !== entry.cn) {
      violations.push(
        `wegame_cn_stat_patch.base_en_to_cn['${entry.canonicalEn}'] expected '${entry.cn}', got '${String(patchCn)}'`,
      );
    }
  }

  return {
    ok: violations.length === 0,
    checkedCount,
    totalCount: VERIFIED_CN_TW_BASE_OVERRIDES.length,
    violations,
  };
}
