// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
import type { SpiritSupportEntry } from "../rune/catalog.js";
import { compareAscii } from "../shared/guards.js";
import type { CurrentSpiritReservation, DuplicateSpiritGroupHint } from "./spirit_breakdown.js";
import type { MissingSpiritQuest, SpiritKnapsackPlan, SpiritOption } from "./types.js";

/**
 * Campaign permanent +Spirit boss rewards (30 + 30 + 40 = +100 Spirit).
 * Preserves 0.5.5 live compatibility including Interlude 3 Lythara (+40) until 1.0 launches and
 * Stage 2 switches to dynamic Act 5-6 QuestRewards.lua parsing (Interludes retire into Acts 5-6).
 */
export const CAMPAIGN_SPIRIT_QUESTS: ReadonlyArray<readonly [string, string, number]> = [
  ["questAct 1FreythornKing In The Mists", "Act 1 Freythorn: King in the Mists", 30],
  ["questAct 3Azak BogIgnagduk", "Act 3 Azak Bog: Ignagduk", 30],
  ["questInterlude 3Kriar VillageLythara", "Interlude 3 Kriar Village: Lythara", 40],
];

/**
 * PoE2 1.0 (`v0.27.0+`) permanent +Spirit passive tree quest reward nodes (30 + 30 + 40 + 10 = +110 Spirit),
 * including Expedition Logbook Uhtred's Boon (`#7753`, +10 Spirit).
 */
export const TREE_SPIRIT_QUEST_NODES: ReadonlyArray<readonly [number, string, string, number]> = [
  [46213, "QuestFlagRewardPassiveSpiritDraught1Used", "Act 1 Freythorn: Gembloom Skull", 30],
  [14354, "QuestFlagRewardPassiveSpiritDraught2Used", "Act 3 Azak Bog: Gemrot Skull", 30],
  [55625, "QuestFlagRewardPassiveGemcrustSkullUsed", "Act 5: Gemcrust Skull", 40],
  [7753, "QuestFlagRewardPassiveLogbookQuestRune3Used", "Expedition Logbook: Uhtred's Boon", 10],
];

export const MAX_CAMPAIGN_SPIRIT_REWARD_LEGACY = 100;
export const MAX_CAMPAIGN_SPIRIT_REWARD_1_0 = 110;

// Heuristic offline Spirit pack fallback presets (pending 1.0 gem/Spirit data unpack).
const OFFLINE_SPIRIT_BUFF_PRESETS: ReadonlyArray<
  readonly [string, string, number, number, number]
> = [
  ["Wind Dancer", "buff_wind_dancer", 30, 8.0, 26.0],
  ["Ghost Dance", "buff_ghost_dance", 30, 0.0, 28.0],
  ["Herald of Ice", "buff_hoi", 30, 22.0, 4.0],
  ["Herald of Thunder", "buff_hot", 30, 24.0, 2.0],
  ["Herald of Ash", "buff_hoa", 30, 18.0, 0.0],
  ["Archmage", "buff_archmage", 100, 75.0, 0.0],
  ["Blasphemy", "buff_blasphemy", 60, 28.0, 18.0],
  ["Cast on Critical", "buff_coc", 100, 68.0, 0.0],
  ["Grim Feast", "buff_grim_feast", 30, 0.0, 32.0],
  ["Charge Regulation", "buff_charge_reg", 30, 20.0, 12.0],
];

interface DeficitDpCell {
  readonly obj: number;
  readonly loss: number;
  readonly freed: number;
  readonly cnt: number;
  readonly picks: readonly SpiritOption[];
}

function isBetterDeficitCell(cand: DeficitDpCell, prev: DeficitDpCell): boolean {
  if (cand.obj < prev.obj - 1e-12) {
    return true;
  }
  if (Math.abs(cand.obj - prev.obj) <= 1e-12) {
    if (cand.freed !== prev.freed) {
      return cand.freed < prev.freed;
    }
    if (cand.loss !== prev.loss) {
      return cand.loss < prev.loss;
    }
    return cand.cnt < prev.cnt;
  }
  return false;
}

export function solveDeficitKnapsack(
  options: readonly SpiritOption[],
  deficit: number,
): { readonly selected: readonly SpiritOption[]; readonly freedSpirit: number } {
  const cap = Math.floor(deficit);
  if (cap <= 0 || options.length === 0) {
    return { selected: [], freedSpirit: 0 };
  }

  const grouped = new Map<string, SpiritOption[]>();
  for (const opt of options) {
    if (opt.spiritDelta > 0) {
      const list = grouped.get(opt.choiceGroup) ?? [];
      list.push(opt);
      grouped.set(opt.choiceGroup, list);
    }
  }
  if (grouped.size === 0) {
    return { selected: [], freedSpirit: 0 };
  }

  const infCell: DeficitDpCell = {
    obj: Number.POSITIVE_INFINITY,
    loss: Number.POSITIVE_INFINITY,
    freed: 0,
    cnt: 0,
    picks: [],
  };
  let dp: DeficitDpCell[] = Array.from({ length: cap + 1 }, () => infCell);
  dp[0] = { obj: 0.0, loss: 0.0, freed: 0, cnt: 0, picks: [] };

  const overshootW = 0.005;
  const groupKeys = [...grouped.keys()].sort(compareAscii);

  for (const gKey of groupKeys) {
    const gOpts = grouped.get(gKey) ?? [];
    const nxt = [...dp];
    for (let curS = 0; curS < cap; curS += 1) {
      const cur = dp[curS];
      if (cur === undefined || !Number.isFinite(cur.loss)) {
        continue;
      }
      for (const opt of gOpts) {
        const newFreed = cur.freed + opt.spiritDelta;
        const ns = Math.min(cap, newFreed);
        const candLoss = cur.loss + Math.max(0.0, opt.lossScore);
        const overshoot = ns === cap ? Math.max(0, newFreed - cap) : 0;
        const cand: DeficitDpCell = {
          obj: candLoss + overshoot * overshootW,
          loss: candLoss,
          freed: newFreed,
          cnt: cur.cnt + 1,
          picks: [...cur.picks, opt],
        };
        const prev = nxt[ns];
        if (prev !== undefined && isBetterDeficitCell(cand, prev)) {
          nxt[ns] = cand;
        }
      }
    }
    dp = nxt;
  }

  const capCell = dp[cap];
  if (capCell !== undefined && Number.isFinite(capCell.loss)) {
    const freed = capCell.picks.reduce((acc, o) => acc + o.spiritDelta, 0);
    return { selected: capCell.picks, freedSpirit: freed };
  }

  for (let s = cap - 1; s >= 1; s -= 1) {
    const cell = dp[s];
    if (cell !== undefined && Number.isFinite(cell.loss)) {
      const freed = cell.picks.reduce((acc, o) => acc + o.spiritDelta, 0);
      return { selected: cell.picks, freedSpirit: freed };
    }
  }
  return { selected: [], freedSpirit: 0 };
}

interface ForwardDpCell {
  readonly val: number;
  readonly picks: readonly SpiritOption[];
}

export function solveForwardSpiritKnapsack(
  options: readonly SpiritOption[],
  budget: number,
): { readonly selected: readonly SpiritOption[]; readonly usedSpirit: number } {
  const cap = Math.floor(budget);
  if (cap <= 0 || options.length === 0) {
    return { selected: [], usedSpirit: 0 };
  }

  const grouped = new Map<string, SpiritOption[]>();
  for (const opt of options) {
    if (opt.spiritDelta > 0 && opt.spiritDelta <= cap && opt.valueScore > 0.0) {
      const list = grouped.get(opt.choiceGroup) ?? [];
      list.push(opt);
      grouped.set(opt.choiceGroup, list);
    }
  }
  if (grouped.size === 0) {
    return { selected: [], usedSpirit: 0 };
  }

  const emptyCell: ForwardDpCell = { val: -1.0, picks: [] };
  let dp: ForwardDpCell[] = Array.from({ length: cap + 1 }, () => emptyCell);
  dp[0] = { val: 0.0, picks: [] };

  const groupKeys = [...grouped.keys()].sort(compareAscii);
  for (const gKey of groupKeys) {
    const gOpts = grouped.get(gKey) ?? [];
    const nxt = [...dp];
    for (let curS = 0; curS <= cap; curS += 1) {
      const cur = dp[curS];
      if (cur === undefined || cur.val < 0.0) {
        continue;
      }
      for (const opt of gOpts) {
        const ns = curS + opt.spiritDelta;
        if (ns <= cap) {
          const candVal = cur.val + opt.valueScore;
          const prev = nxt[ns];
          if (prev !== undefined && candVal > prev.val + 1e-12) {
            nxt[ns] = { val: candVal, picks: [...cur.picks, opt] };
          }
        }
      }
    }
    dp = nxt;
  }

  let bestS = 0;
  let bestVal = dp[0]?.val ?? 0.0;
  for (let s = 1; s <= cap; s += 1) {
    const val = dp[s]?.val ?? -1.0;
    if (val > bestVal + 1e-12) {
      bestVal = val;
      bestS = s;
    }
  }
  if (bestVal <= 0.0) {
    return { selected: [], usedSpirit: 0 };
  }
  const chosen = dp[bestS]?.picks ?? [];
  const used = chosen.reduce((acc, o) => acc + o.spiritDelta, 0);
  return { selected: chosen, usedSpirit: used };
}

export function buildOfflineSpiritPackOptions(
  spiritSupports: readonly SpiritSupportEntry[] = [],
  metric = "CombinedDPS",
): readonly SpiritOption[] {
  const isEhp = ["ehp", "def", "life", "surv"].some((k) => metric.toLowerCase().includes(k));
  const out: SpiritOption[] = [];

  for (const [label, grp, cost, dpsV, ehpV] of OFFLINE_SPIRIT_BUFF_PRESETS) {
    out.push({
      optionId: grp,
      choiceGroup: grp,
      kind: "pack_item",
      label: `${label} (${cost} Spirit)`,
      spiritDelta: cost,
      deltaDps: dpsV,
      deltaEhp: ehpV,
      lossScore: 0,
      valueScore: isEhp ? ehpV : dpsV,
    });
  }

  const byFamily = new Map<string, SpiritSupportEntry[]>();
  for (const sp of spiritSupports) {
    const fam =
      sp.name.endsWith(" I") || sp.name.endsWith(" II") || sp.name.endsWith(" III")
        ? sp.name.slice(0, sp.name.lastIndexOf(" "))
        : sp.name;
    const list = byFamily.get(fam) ?? [];
    list.push(sp);
    byFamily.set(fam, list);
  }

  for (const fam of [...byFamily.keys()].sort(compareAscii)) {
    const tiers = byFamily.get(fam) ?? [];
    for (const sp of tiers) {
      const low = sp.name.toLowerCase();
      let dpsV =
        low.includes("precision") || low.includes("direstrike") || low.includes("herald")
          ? 9.0
          : 3.0;
      let ehpV = ["vitality", "cannibalism", "herbalism", "clarity", "strong", "warm", "cool"].some(
        (k) => low.includes(k),
      )
        ? 11.0
        : 4.0;
      if (sp.name.endsWith(" II")) {
        dpsV *= 1.5;
        ehpV *= 1.5;
      }
      out.push({
        optionId: `sup_${sp.skillId}`,
        choiceGroup: `sup_${fam}`,
        kind: "pack_item",
        label: `${sp.name} (${sp.spiritCost} Spirit)`,
        spiritDelta: sp.spiritCost,
        deltaDps: dpsV,
        deltaEhp: ehpV,
        lossScore: 0,
        valueScore: isEhp ? ehpV : dpsV,
      });
    }
  }
  return out;
}

export function detectMissingCampaignSpiritQuests(
  configFlags: Readonly<Record<string, boolean>>,
): readonly MissingSpiritQuest[] {
  const out: MissingSpiritQuest[] = [];
  for (const [varName, quest, spiritGain] of CAMPAIGN_SPIRIT_QUESTS) {
    if (ownValue(configFlags, varName) === false) {
      out.push({ configVar: varName, quest, spiritGain });
    }
  }
  return out;
}

/**
 * Detect missing PoE2 1.0 (`v0.27.0+`) permanent +Spirit passive tree quest reward nodes
 * (up to +110 Spirit total: +30/+30/+40 skulls + +10 Expedition Logbook Uhtred's Boon `#7753`).
 */
export function detectMissingTreeSpiritQuestNodes(
  allocatedNodeIds: ReadonlySet<number> | readonly number[],
): readonly MissingSpiritQuest[] {
  const allocated =
    allocatedNodeIds instanceof Set ? allocatedNodeIds : new Set<number>(allocatedNodeIds);
  const out: MissingSpiritQuest[] = [];
  for (const [nodeId, stringId, label, spiritGain] of TREE_SPIRIT_QUEST_NODES) {
    if (!allocated.has(nodeId)) {
      out.push({
        configVar: stringId,
        quest: `${label} (#${nodeId})`,
        spiritGain,
      });
    }
  }
  return out;
}

export interface SpiritCompatibilityContext {
  readonly hasBloodMagic?: boolean | undefined;
  /** Patch 1.0.0 keystone Embrace the Night: removes Spirit entirely (replaced by Nightguard). */
  readonly hasEmbraceTheNight?: boolean | undefined;
  readonly mana?: number | undefined;
  readonly life?: number | undefined;
  readonly energyShield?: number | undefined;
  readonly isCI?: boolean | undefined;
  readonly mainSkillIsAttack?: boolean | undefined;
  readonly mainSkillIsSpell?: boolean | undefined;
  readonly currentReservationNames?: readonly string[] | undefined;
}

export interface ExcludedSpiritOption {
  readonly optionId: string;
  readonly label: string;
  readonly reason: string;
}

function normalizeSpiritOptionBaseName(label: string): string {
  const trimmed = label.trim();
  if (trimmed.endsWith(")")) {
    const open = trimmed.lastIndexOf("(");
    if (open >= 0) {
      const inner = trimmed.slice(open + 1, -1);
      if (
        inner.length > "spirit".length &&
        inner.charCodeAt(0) >= 48 &&
        inner.charCodeAt(0) <= 57 &&
        inner.slice(-"spirit".length).toLowerCase() === "spirit"
      ) {
        const digits = inner.slice(0, inner.length - "spirit".length).trimEnd();
        if (digits.length > 0 && /^\d+$/.test(digits)) {
          return trimmed.slice(0, open).trim().toLowerCase();
        }
      }
    }
  }
  return trimmed.toLowerCase();
}

/**
 * Filter Spirit pack candidates against live build pools, keystones, main skill tags,
 * and already-active Spirit reservations.
 */
export function filterCompatibleSpiritOptions(
  options: readonly SpiritOption[],
  context: SpiritCompatibilityContext,
): {
  readonly compatible: readonly SpiritOption[];
  readonly excluded: readonly ExcludedSpiritOption[];
} {
  const noMana =
    context.hasBloodMagic === true || (context.mana !== undefined && context.mana <= 0);
  const noEs = context.energyShield !== undefined && context.energyShield <= 0;
  const nonSpellAttack = context.mainSkillIsAttack === true && context.mainSkillIsSpell !== true;
  const activeNames = new Set(
    (context.currentReservationNames ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean),
  );

  const compatible: SpiritOption[] = [];
  const excluded: ExcludedSpiritOption[] = [];

  for (const opt of options) {
    if (context.hasEmbraceTheNight === true && opt.spiritDelta > 0) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: "incompatible_embrace_the_night_zero_spirit",
      });
      continue;
    }
    const baseName = normalizeSpiritOptionBaseName(opt.label);
    if (activeNames.has(baseName)) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: "already_active_reservation",
      });
      continue;
    }
    if (opt.optionId === "buff_archmage" || baseName === "archmage") {
      if (noMana) {
        excluded.push({
          optionId: opt.optionId,
          label: opt.label,
          reason: context.hasBloodMagic ? "incompatible_blood_magic" : "incompatible_zero_mana",
        });
        continue;
      }
      if (nonSpellAttack) {
        excluded.push({
          optionId: opt.optionId,
          label: opt.label,
          reason: "incompatible_non_spell_main_skill",
        });
        continue;
      }
    }
    if (noMana && (baseName.startsWith("clarity") || baseName === "mana remnants")) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: context.hasBloodMagic ? "incompatible_blood_magic" : "incompatible_zero_mana",
      });
      continue;
    }
    if (noEs && (opt.optionId === "buff_grim_feast" || baseName === "grim feast")) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: "incompatible_zero_energy_shield",
      });
      continue;
    }
    compatible.push(opt);
  }
  return { compatible, excluded };
}

export function buildDeficitOptionsFromReservations(
  reservations: readonly CurrentSpiritReservation[],
  duplicateFreeGroups: readonly DuplicateSpiritGroupHint[] = [],
): readonly SpiritOption[] {
  const dupByGroup = new Map<number, DuplicateSpiritGroupHint>();
  const dupByKey = new Map<string, DuplicateSpiritGroupHint>();
  for (const d of duplicateFreeGroups) {
    if (d.recoverableSpirit <= 0) {
      continue;
    }
    if (d.manualGroupIndex > 0) {
      dupByGroup.set(d.manualGroupIndex, d);
    }
    dupByKey.set(`${d.manualGroupIndex}:${d.skillName.trim().toLowerCase()}`, d);
  }
  const out: SpiritOption[] = [];
  const emittedDupHints = new Set<DuplicateSpiritGroupHint>();
  const emittedDupGroups = new Set<number>();

  const pushDupGroupOption = (
    groupIndex: number,
    skillName: string,
    activeSpiritCost: number,
    dupHint: DuplicateSpiritGroupHint,
  ): void => {
    const freedSpirit = dupHint.recoverableSpirit;
    const inclSupports = freedSpirit > activeSpiritCost ? " incl. supports" : "";
    out.push({
      optionId: `cut_g${groupIndex}_${skillName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
      choiceGroup: `cut_g${groupIndex}_${skillName.toLowerCase()}`,
      kind: "aura_toggle",
      label: `Delete duplicate manual ${skillName} (Group #${groupIndex}, frees ${freedSpirit} Spirit${inclSupports} — already granted free by item)`,
      spiritDelta: freedSpirit,
      deltaDps: 0,
      deltaEhp: 0,
      lossScore: 0.1,
      valueScore: 0,
    });
    emittedDupHints.add(dupHint);
    if (groupIndex > 0) {
      emittedDupGroups.add(groupIndex);
    }
  };

  for (const res of reservations) {
    if (res.isSupport) {
      continue;
    }
    const dupHint =
      dupByKey.get(`${res.groupIndex}:${res.name.trim().toLowerCase()}`) ??
      (res.groupIndex > 0 ? dupByGroup.get(res.groupIndex) : undefined);
    if (dupHint !== undefined && !emittedDupHints.has(dupHint)) {
      pushDupGroupOption(res.groupIndex, res.name, res.spiritCost, dupHint);
      continue;
    }
    if (res.spiritCost <= 0) {
      continue;
    }
    out.push({
      optionId: `cut_g${res.groupIndex}_${res.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
      choiceGroup: `cut_g${res.groupIndex}_${res.name.toLowerCase()}`,
      kind: "aura_toggle",
      label: `Disable ${res.name} (Group #${res.groupIndex}, frees ${res.spiritCost} Spirit)`,
      spiritDelta: res.spiritCost,
      deltaDps: 0,
      deltaEhp: 0,
      lossScore: 12.0,
      valueScore: 0,
    });
  }

  for (const d of duplicateFreeGroups) {
    if (d.recoverableSpirit > 0 && !emittedDupHints.has(d)) {
      pushDupGroupOption(d.manualGroupIndex, d.skillName, 0, d);
    }
  }

  for (const res of reservations) {
    if (!res.isSupport || res.spiritCost <= 0) {
      continue;
    }
    // Only suppress a support when its duplicate manual group actually emitted a whole-group option.
    if (res.groupIndex > 0 && emittedDupGroups.has(res.groupIndex)) {
      continue;
    }
    out.push({
      optionId: `cut_g${res.groupIndex}_${res.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
      choiceGroup: `cut_g${res.groupIndex}_${res.name.toLowerCase()}`,
      kind: "support_disable",
      label: `Disable ${res.name} (Group #${res.groupIndex}, frees ${res.spiritCost} Spirit)`,
      spiritDelta: res.spiritCost,
      deltaDps: 0,
      deltaEhp: 0,
      lossScore: 5.0,
      valueScore: 0,
    });
  }
  return out;
}

export type SpiritQuestAbi = "quest_rewards_lua" | "tree_nodes";

export interface SolveSpiritPlanInput {
  readonly mode: "deficit" | "rescue" | "pack";
  readonly targetSpirit: number;
  readonly options: readonly SpiritOption[];
  readonly questAbi?: SpiritQuestAbi | undefined;
  readonly configFlags?: Readonly<Record<string, boolean>> | undefined;
  readonly allocatedNodeIds?: readonly number[] | undefined;
}

export function solveSpiritPlan(input: SolveSpiritPlanInput): SpiritKnapsackPlan {
  const missing =
    input.questAbi === "tree_nodes"
      ? input.allocatedNodeIds !== undefined
        ? detectMissingTreeSpiritQuestNodes(input.allocatedNodeIds)
        : []
      : input.configFlags !== undefined
        ? detectMissingCampaignSpiritQuests(input.configFlags)
        : [];
  if (input.mode === "rescue" || input.mode === "deficit") {
    const target = Math.max(0, Math.floor(input.targetSpirit));
    if (target <= 0) {
      return {
        stage: 4,
        mode: input.mode,
        targetSpirit: 0,
        achievedSpirit: 0,
        remainingDeficit: 0,
        selected: [],
        allEvaluated: [],
        missingCampaignSpirit: missing,
        azcapaHint: null,
        warnings: [],
      };
    }
    const res = solveDeficitKnapsack(input.options, target);
    return {
      stage: 4,
      mode: input.mode,
      targetSpirit: target,
      achievedSpirit: res.freedSpirit,
      remainingDeficit: Math.max(0, target - res.freedSpirit),
      selected: res.selected,
      allEvaluated: [...input.options].sort(
        (a, b) =>
          a.lossScore / Math.max(1, a.spiritDelta) - b.lossScore / Math.max(1, b.spiritDelta) ||
          b.spiritDelta - a.spiritDelta,
      ),
      missingCampaignSpirit: missing,
      azcapaHint:
        "Check Soul Core of Azcapa (+15 Spirit on martial weapon/helmet socket where legal), permanent quest +110 Spirit rewards (1.0 Acts 1/3/5 skulls +100 & Expedition Logbook Uhtred's Boon #7753 +10; +100 on legacy 0.5.5/v0.26.0; Alpha's Howl +60 / Against the Darkness +6-8), and Embrace the Night (0 Spirit -> Nightguard) before cutting buffs.",
      warnings: [],
    };
  }

  const budget = Math.max(0, Math.floor(input.targetSpirit));
  const res = solveForwardSpiritKnapsack(input.options, budget);
  return {
    stage: 4,
    mode: "pack",
    targetSpirit: budget,
    achievedSpirit: res.usedSpirit,
    remainingDeficit: Math.max(0, budget - res.usedSpirit),
    selected: res.selected,
    allEvaluated: [...input.options].sort(
      (a, b) =>
        b.valueScore / Math.max(1, b.spiritDelta) - a.valueScore / Math.max(1, a.spiritDelta) ||
        a.spiritDelta - b.spiritDelta,
    ),
    missingCampaignSpirit: missing,
    azcapaHint: null,
    warnings: [],
  };
}
