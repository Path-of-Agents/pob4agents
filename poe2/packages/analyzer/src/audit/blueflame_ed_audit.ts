// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, readStringOr } from "@pob4agents/core";
import type { DiagnoseFinding, UnsupportedModsAudit } from "@pob4agents/schema";
import { readRecordArray } from "../worker_adapter.js";
import type { EquippedItemDetail } from "./flask_synergy.js";

export const BLUEFLAME_ED_FACT_CARD_SLUGS = [
  "blueflame_bracers_frostflame_elemental_discharge_core_1_0",
  "elemental_discharge_damage_gate_and_blueflame_pipeline_1_0",
  "blueflame_elemental_discharge_deadlocks_and_embitter_traps_1_0",
] as const;

export interface BlueflameEdAuditInput {
  readonly equippedItems: readonly EquippedItemDetail[];
  readonly skillGroups: readonly Readonly<Record<string, unknown>>[];
  readonly unsupportedMods?: UnsupportedModsAudit | undefined;
}

const BLOODMARKED_ED_MOD_RE = /trigger elemental discharge when you consume ignite/i;
const BLOODMARKED_SUFFIX_RE = /\bof blood\b|鲜血印记|鮮血印記/i;

function normalizeFold(raw: string): string {
  return foldHan(raw).toLowerCase();
}

/**
 * Detect the PoE2 1.0 Blueflame Bracers (`蓝焰护腕`) + Elemental Discharge (`元素解放`) interaction
 * (including the PoB2-unmodeled Bloodmarked `of Blood` / `鲜血印记` weapon branch) and emit a
 * concise structured diagnostic finding referencing the official 0.3.0 fact cards.
 */
export function buildBlueflameElementalDischargeFinding(
  input: BlueflameEdAuditInput,
): DiagnoseFinding | null {
  let hasBlueflameBracers = false;
  let hasBloodmarkedOfBlood = false;
  let bloodmarkedSlot: string | undefined;

  for (const item of input.equippedItems) {
    if (item.inactive === true || item.shown === false) {
      continue;
    }
    const headerFold = normalizeFold(`${item.itemName} ${item.nameZh ?? ""}`);
    const rawFold = normalizeFold(item.rawText);
    if (
      headerFold.includes("blueflame bracers") ||
      headerFold.includes("蓝焰护腕") ||
      rawFold.includes("blueflame bracers") ||
      rawFold.includes("蓝焰护腕")
    ) {
      hasBlueflameBracers = true;
    }
    if (
      BLOODMARKED_ED_MOD_RE.test(item.rawText) ||
      (BLOODMARKED_SUFFIX_RE.test(rawFold) &&
        (rawFold.includes("elemental discharge") || rawFold.includes("元素解放")))
    ) {
      hasBloodmarkedOfBlood = true;
      bloodmarkedSlot = item.slotName;
    }
  }

  let hasSupportElementalDischarge = false;
  let hasFrostflame = false;
  let hasEmbitter = false;
  for (const grp of input.skillGroups) {
    if (grp.enabled === false) continue;
    const g1 = readRecordArray(grp, "gems");
    const gems = g1.length > 0 ? g1 : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) continue;
      const gemText = normalizeFold(
        `${readStringOr(gem, "nameSpec")} ${readStringOr(gem, "name")} ${readStringOr(gem, "skillId")}`,
      );
      if (gemText.includes("elemental discharge") || gemText.includes("元素解放")) {
        hasSupportElementalDischarge = true;
      }
      if (gemText.includes("frostflame") || gemText.includes("霜焰")) {
        hasFrostflame = true;
      }
      if (gemText.includes("embitter") || gemText.includes("苦寒之意")) {
        hasEmbitter = true;
      }
    }
  }

  if (input.unsupportedMods !== undefined) {
    const allRed = [...input.unsupportedMods.coreSuspects, ...input.unsupportedMods.impactful];
    for (const entry of allRed) {
      if (entry.inWeaponSetActive === false) {
        continue;
      }
      if (BLOODMARKED_ED_MOD_RE.test(entry.line)) {
        hasBloodmarkedOfBlood = true;
        if (bloodmarkedSlot === undefined && entry.slot !== undefined) {
          bloodmarkedSlot = entry.slot;
        }
      }
    }
  }

  if (!hasBlueflameBracers || (!hasSupportElementalDischarge && !hasBloodmarkedOfBlood)) {
    return null;
  }

  const branchNote = hasBloodmarkedOfBlood
    ? `检测到鲜血印记武器分支 \`of Blood\`（${bloodmarkedSlot ?? "Weapon"}: \`Trigger Elemental Discharge when you Consume Ignite\`），该词条在 PoB2 v0.28.1 \`Data/ModCache.lua\` 中为 \`nil\`（未模拟触发与伤害门禁），切勿将面板 0 触发或虚高/虚低当作实算结果`
    : "若搭配鲜血印记 `of Blood`（`Trigger Elemental Discharge when you Consume Ignite`）分支，注意该分支在 PoB2 v0.28.1 `Data/ModCache.lua` 中仍为 `nil`（未模拟）";
  const embitterNote = hasEmbitter
    ? "；同时检测到 `Embitter`（`DamageGainIsOnlyCold`），在仅消耗 Ignite 窗口会锁死唯一穿透门禁的 Extra Fire 伤害（DEADLOCK-3）"
    : "";

  return {
    category: "blueflame_elemental_discharge",
    severity: hasBloodmarkedOfBlood || hasEmbitter ? "warning" : "advisory",
    code: "POE2-BLUEFLAME-ED-INTERACTION",
    message:
      `[蓝焰护腕 + 元素解放交互提示] Blueflame Bracers (100% Fire->Cold, PoB2 v0.28.1 已模拟 ColdCanIgnite) 与 Elemental Discharge 存在后置最终伤害门禁及 DEADLOCK-1..6 风险；${branchNote}${embitterNote}。` +
      `建议查阅官方事实卡：\`pob2 ground -q "Blueflame Bracers" -q "Elemental Discharge"\` (${BLUEFLAME_ED_FACT_CARD_SLUGS.join(", ")})。`,
    details: {
      factCardSlugs: [...BLUEFLAME_ED_FACT_CARD_SLUGS],
      hasBlueflameBracers,
      hasSupportElementalDischarge,
      hasBloodmarkedOfBlood,
      bloodmarkedUnmodeledInEngine: true,
      ...(bloodmarkedSlot !== undefined ? { bloodmarkedSlot } : {}),
      hasFrostflame,
      hasEmbitter,
    },
  };
}
