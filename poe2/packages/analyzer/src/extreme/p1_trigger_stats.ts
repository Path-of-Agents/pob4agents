// SPDX-License-Identifier: GPL-3.0-only
import { readOptionalNumber, readStringOr } from "@pob4agents/core";
import { scanXmlOpenTags } from "@pob4agents/game-data";
import type { TreeGraph } from "@pob4agents/solvers";
import type { EquippedItemsResult } from "../inspect.js";
import { roundTo } from "../worker_adapter.js";
import { type EngineSkillIntervalMetadata, resolveEquippedSlotItems } from "./p1_skill_probe.js";

const RESTRICTED_CDR_SCOPE_RE =
  /\b(?:warcry|warcries|travel|movement|guard|blink|charm|flask|mark|curse|minion|totem|brand|dodge|parry|banner|offering|trap|traps|mine|mines|shapeshift|companion|grenade|ballista|channel(?:ling|ing)|slam|strike|stance|link)\b/i;
const ATTACK_OR_WEAPON_CDR_RE =
  /\b(?:attack|attacks|melee|bow|bows|crossbow|crossbows|spear|spears|mace|maces|axe|axes|sword|swords|quarterstaff|quarterstaves|flail|flails|dagger|daggers|claw|claws|unarmed|weapon)\b/i;
const CDR_INC_RE = /(\d+(?:\.\d+)?)%\s+increased\s+cooldown\s+recovery\s+rate/i;
const CDR_RED_RE = /(\d+(?:\.\d+)?)%\s+reduced\s+cooldown\s+recovery\s+rate/i;
const XML_WEAPON_SET_ATTR_RE = /\bweaponSet\s*=\s*["']([123])["']/i;
const XML_ID_ATTR_RE = /\bid\s*=\s*["']([^"']+)["']/i;

function sumCdrPctFromModLines(
  lines: readonly string[],
  opts: { readonly isSpell: boolean; readonly isTriggered: boolean },
): number {
  let total = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || RESTRICTED_CDR_SCOPE_RE.test(line)) {
      continue;
    }
    const low = line.toLowerCase();
    if (ATTACK_OR_WEAPON_CDR_RE.test(line) && !low.includes("spell") && opts.isSpell) {
      continue;
    }
    if ((low.includes("spells have") || /\bfor\s+spells?\b/i.test(line)) && !opts.isSpell) {
      continue;
    }
    if (low.includes("triggered") && !opts.isTriggered) {
      continue;
    }
    if (low.includes("while ") || low.includes("if you ")) {
      continue;
    }
    const inc = CDR_INC_RE.exec(line);
    if (inc?.[1] !== undefined) {
      const val = Number.parseFloat(inc[1]);
      if (Number.isFinite(val)) {
        total += val;
      }
      continue;
    }
    const red = CDR_RED_RE.exec(line);
    if (red?.[1] !== undefined) {
      const val = Number.parseFloat(red[1]);
      if (Number.isFinite(val)) {
        total -= val;
      }
    }
  }
  return total;
}

function slotWeaponSetIndex(slotLow: string): 1 | 2 | 3 | null {
  if (slotLow.includes("set 3")) return 3;
  if (slotLow.includes("swap")) return 2;
  if (
    slotLow === "weapon 1" ||
    slotLow === "weapon 2" ||
    slotLow === "weapon1" ||
    slotLow === "weapon2"
  ) {
    return 1;
  }
  return null;
}

function resolveActiveWeaponSetForCdr(
  items: EquippedItemsResult,
  explicitWs: 1 | 2 | 3 | undefined,
  shadowXml: string | undefined,
): 1 | 2 | 3 {
  if (explicitWs !== undefined) {
    return explicitWs;
  }
  if (shadowXml !== undefined && shadowXml.length > 0) {
    const activeId = items.activeItemSetId !== null ? String(items.activeItemSetId) : undefined;
    let fallbackWs: 1 | 2 | 3 | undefined;
    for (const itemSetTag of scanXmlOpenTags(shadowXml, "ItemSet", { caseInsensitive: true })) {
      const tag = itemSetTag.header;
      const wsM = XML_WEAPON_SET_ATTR_RE.exec(tag);
      if (wsM?.[1] === undefined) continue;
      const wsNum = Number.parseInt(wsM[1], 10);
      if (wsNum !== 1 && wsNum !== 2 && wsNum !== 3) continue;
      const idM = XML_ID_ATTR_RE.exec(tag);
      if (activeId !== undefined && idM?.[1] === activeId) {
        return wsNum;
      }
      fallbackWs ??= wsNum;
    }
    if (fallbackWs !== undefined) {
      return fallbackWs;
    }
  }
  return 1;
}

/**
 * Extract real computed `durationSec` and `cdrPct` for `triggerModel` from live PoB2 `get_stats`
 * outputs (`Duration`, `SkillDuration`, `DurationMod`, `CooldownRecovery`, `CooldownRecoveryMod`,
 * `Cooldown` / `BaseCooldown`), falling back to active equipped item + allocated tree CDR lines
 * only when PoB2 omits cooldown output stats.
 */
export function extractComputedTriggerStats(params: {
  readonly statsMap: Readonly<Record<string, unknown>>;
  readonly intervalMeta: EngineSkillIntervalMetadata;
  readonly items: EquippedItemsResult;
  readonly treeGraph: TreeGraph | null;
  readonly allocatedNodes: readonly number[];
  readonly isSpell: boolean;
  readonly isTriggered: boolean;
  readonly activeWeaponSet?: 1 | 2 | 3 | undefined;
  readonly shadowXml?: string | undefined;
  readonly hasTemporalis?: boolean | undefined;
}): {
  readonly durationSec?: number | undefined;
  readonly cdrPct?: number | undefined;
} {
  const { statsMap, intervalMeta } = params;

  const directDuration =
    readOptionalNumber(statsMap, "Duration") ?? readOptionalNumber(statsMap, "SkillDuration");
  const durationMod = readOptionalNumber(statsMap, "DurationMod");
  let durationSec: number | undefined;
  if (directDuration !== undefined && directDuration > 0) {
    durationSec = roundTo(directDuration, 3);
  } else if (
    durationMod !== undefined &&
    durationMod > 0 &&
    intervalMeta.durationSec !== undefined &&
    intervalMeta.durationSec > 0
  ) {
    durationSec = roundTo(intervalMeta.durationSec * durationMod, 3);
  } else if (intervalMeta.durationSec !== undefined && intervalMeta.durationSec > 0) {
    durationSec = roundTo(intervalMeta.durationSec, 3);
  }

  let cdrPct: number | undefined;
  const directMod = readOptionalNumber(statsMap, "CooldownRecoveryMod");
  const directRec = readOptionalNumber(statsMap, "CooldownRecovery");
  const effectiveCooldown = readOptionalNumber(statsMap, "Cooldown");
  const baseCooldown = readOptionalNumber(statsMap, "BaseCooldown") ?? intervalMeta.cooldownSec;
  const cooldownOverride = readOptionalNumber(statsMap, "CooldownOverride");
  const temporalisCooldown = readOptionalNumber(statsMap, "CooldownRecoveryFromTemporalis");
  const addedBaseCooldown = readOptionalNumber(statsMap, "CooldownAddedBase");
  const hasTemporalisMod =
    params.hasTemporalis === true ||
    (temporalisCooldown !== undefined && temporalisCooldown !== 0) ||
    params.shadowXml?.toLowerCase().includes("temporalis") === true ||
    resolveEquippedSlotItems(params.items).some((eq) =>
      eq.raw.toLowerCase().includes("temporalis"),
    );

  if (directMod !== undefined && directMod >= 0) {
    cdrPct = roundTo((directMod - 1) * 100, 2);
  } else if (directRec !== undefined) {
    const normalized = directRec > 0 && directRec <= 4 ? (directRec - 1) * 100 : directRec;
    cdrPct = roundTo(normalized, 2);
  } else {
    let canBackCalcFromCooldown =
      effectiveCooldown !== undefined &&
      effectiveCooldown > 0 &&
      baseCooldown !== undefined &&
      baseCooldown > 0 &&
      !(cooldownOverride !== undefined && cooldownOverride > 0);
    let adjustedBaseCooldown = baseCooldown ?? 0;
    if (canBackCalcFromCooldown) {
      if (addedBaseCooldown !== undefined && addedBaseCooldown !== 0) {
        adjustedBaseCooldown += addedBaseCooldown;
      }
      if (temporalisCooldown !== undefined && temporalisCooldown !== 0) {
        adjustedBaseCooldown += temporalisCooldown;
        if (adjustedBaseCooldown <= 0.1 || (effectiveCooldown ?? 0) <= 0.1001) {
          canBackCalcFromCooldown = false;
        }
      } else if (hasTemporalisMod) {
        // Without engine CooldownRecoveryMod or exact Temporalis flat delta, never misread
        // Temporalis's flat base cooldown reduction (e.g. 1.0s -> 0.1s) as +900% CDR.
        canBackCalcFromCooldown = false;
      }
    }

    if (canBackCalcFromCooldown && effectiveCooldown !== undefined && adjustedBaseCooldown > 0) {
      cdrPct = roundTo((adjustedBaseCooldown / effectiveCooldown - 1) * 100, 2);
    } else {
      const activeWs = resolveActiveWeaponSetForCdr(
        params.items,
        params.activeWeaponSet,
        params.shadowXml,
      );
      const inactiveSlots = new Set<string>();
      for (const sl of params.items.slots) {
        if (sl.inactive === true || sl.active === false) {
          const sn = readStringOr(sl, "name").trim().toLowerCase();
          if (sn.length > 0) inactiveSlots.add(sn);
        }
      }
      let summedCdr = 0;
      for (const eq of resolveEquippedSlotItems(params.items)) {
        const slotLow = eq.slot.toLowerCase();
        if (inactiveSlots.has(slotLow) || slotLow.includes("flask") || slotLow.includes("charm")) {
          continue;
        }
        const slotWs = slotWeaponSetIndex(slotLow);
        if (slotWs !== null && slotWs !== activeWs) {
          continue;
        }
        summedCdr += sumCdrPctFromModLines(eq.raw.split(/\r?\n/), {
          isSpell: params.isSpell,
          isTriggered: params.isTriggered,
        });
      }
      if (params.treeGraph !== null) {
        for (const nid of params.allocatedNodes) {
          const nd = params.treeGraph.nodes.get(nid);
          if (nd !== undefined) {
            summedCdr += sumCdrPctFromModLines(nd.stats, {
              isSpell: params.isSpell,
              isTriggered: params.isTriggered,
            });
          }
        }
      }
      if (summedCdr !== 0) {
        cdrPct = roundTo(summedCdr, 2);
      }
    }
  }

  return {
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(cdrPct !== undefined ? { cdrPct } : {}),
  };
}
