// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readStringOr } from "@pob4agents/core";
import {
  classifyActiveSkillEmotionConflict,
  classifySupportEmotionConflict,
} from "@pob4agents/game-data";
import {
  buildDeficitOptionsFromReservations,
  buildOfflineSpiritPackOptions,
  detectDuplicateFreeSpiritGroups,
  filterCompatibleSpiritOptions,
  parseEngineSpiritReservations,
  type SpiritCompatibilityContext,
  type SpiritOption,
  type StatSnapshot,
  solveSpiritPlan,
  spiritDeficit,
} from "@pob4agents/solvers";
import { inspectSkillGroups } from "../inspect_tree_skills.js";
import { type AnalyzerWorker, readRecordArray } from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";
import { type DeterministicRemediationProposal, loadRuneCatalogSafe } from "./p5_fix_gaps.js";

/**
 * Deterministic Spirit rescue knapsack remediation when `spiritUnreserved < 0`.
 * Reuses `@pob4agents/solvers` `solveSpiritPlan({ mode: "rescue" })` and produces a
 * live-CoW `skill_gem_toggle` candidate (preferring duplicate free groups first).
 */
export async function buildSpiritRescueRemediationProposal(params: {
  readonly worker: AnalyzerWorker;
  readonly snap: StatSnapshot;
  readonly triedCandidateIds: ReadonlySet<string>;
}): Promise<DeterministicRemediationProposal | null> {
  const spDef = spiritDeficit(params.snap);
  if (spDef <= 0) {
    return null;
  }
  try {
    const [breakdown, skills] = await Promise.all([
      params.worker.call("get_spirit_breakdown", {}).catch((): Record<string, unknown> => ({})),
      inspectSkillGroups(params.worker, { full: false, engineDir: params.worker.engineDir }),
    ]);
    const rawEntries = Array.isArray(breakdown)
      ? breakdown
      : isRecord(breakdown) && Array.isArray(breakdown.entries)
        ? breakdown.entries
        : isRecord(breakdown) && Array.isArray(breakdown.reservations)
          ? breakdown.reservations
          : breakdown;
    const reservations = parseEngineSpiritReservations(rawEntries);
    const dupes = detectDuplicateFreeSpiritGroups(reservations, params.snap.spiritUnreserved);
    const deficitOpts = buildDeficitOptionsFromReservations(reservations, dupes);
    const plan = solveSpiritPlan({
      mode: "rescue",
      targetSpirit: spDef,
      options: deficitOpts,
    });
    for (const picked of plan.selected) {
      const grpMatch = /^cut_g(\d+)_/i.exec(picked.optionId);
      const groupIndex = grpMatch?.[1] !== undefined ? Number.parseInt(grpMatch[1], 10) : 0;
      if (groupIndex <= 0) continue;
      const grp = skills.groups[groupIndex - 1];
      if (grp === undefined) continue;
      const gems =
        readRecordArray(grp, "gems").length > 0
          ? readRecordArray(grp, "gems")
          : readRecordArray(grp, "gemList");
      const targetGemIdx = gems.findIndex((g) => {
        if (g.enabled === false) return false;
        const nm = (readStringOr(g, "name") || readStringOr(g, "nameSpec")).trim().toLowerCase();
        return nm.length > 0 && picked.label.toLowerCase().includes(nm);
      });
      const gemIndex = targetGemIdx >= 0 ? targetGemIdx + 1 : 1;
      const candId = `remediate:spirit_rescue:g${groupIndex}_i${gemIndex}`;
      if (params.triedCandidateIds.has(candId)) continue;
      return {
        candidate: {
          id: candId,
          label: `Spirit Rescue: ${picked.label}`,
          kind: "support",
          tierHint: "budget",
          slot: `SkillGroup#${groupIndex}`,
          deltaDpsPct: 0,
          deltaEhpPct: 0,
          mutation: {
            kind: "skill_gem_toggle",
            groupIndex,
            gemIndex,
            enabled: false,
          },
        },
        slotKey: `__spirit_g${groupIndex}__`,
        targetSocketIndex: gemIndex,
        targetElement: "spirit",
      };
    }
  } catch {
    // Spirit breakdown unavailable on minimal mock worker.
  }
  return null;
}

interface SpiritRepackP1Input {
  readonly tree: { readonly keystones: ReadonlyArray<{ readonly name: string }> };
  readonly skills: Pick<ExtremeP1Result["skills"], "groups">;
  readonly buildProfile: Pick<ExtremeP1Result["buildProfile"], "isAttack" | "isSpell">;
  readonly selectedMainSkillName: string;
  readonly baseline: Pick<
    ExtremeP1Result["baseline"],
    "life" | "energyShield" | "mana" | "className" | "ascendClassName" | "buildProfileTags"
  >;
  readonly diagnose: {
    readonly audit: {
      readonly darknessRageAudit?: { readonly active: boolean } | null | undefined;
    };
  };
}

function isDarknessActive(p1: SpiritRepackP1Input): boolean {
  return p1.diagnose.audit.darknessRageAudit?.active === true;
}

function isRageConflictingSpiritOption(opt: SpiritOption): boolean {
  const cleanName = opt.label.replace(/\s*\(\d+\s*Spirit\)\s*$/i, "").trim();
  if (classifyActiveSkillEmotionConflict({ name: cleanName, isSupport: false }) !== null) {
    return true;
  }
  return classifySupportEmotionConflict({ name: cleanName }) === "darkness_rage_conflict";
}

/**
 * Filter Spirit pack options by P1 `buildTags` + Darkness vs Rage conflict and run
 * discrete knapsack repacking (`solveSpiritPlan({ mode: "pack" })`) for surplus Spirit.
 */
export function buildBuildTagFilteredSpiritRepackNote(params: {
  readonly p1: SpiritRepackP1Input;
  readonly snap: StatSnapshot;
  readonly assetsDir?: string | undefined;
}): {
  readonly selectedLabels: readonly string[];
  readonly excludedDarknessRage: readonly string[];
  readonly note: string | null;
} {
  const unreserved = Math.floor(params.snap.spiritUnreserved);
  if (unreserved < 30) {
    return { selectedLabels: [], excludedDarknessRage: [], note: null };
  }
  const keystonesLow = new Set(params.p1.tree.keystones.map((k) => k.name.trim().toLowerCase()));
  const hasEmbraceTheNight = keystonesLow.has("embrace the night");
  const hasBloodMagic = keystonesLow.has("blood magic");
  if (hasEmbraceTheNight) {
    return { selectedLabels: [], excludedDarknessRage: [], note: null };
  }

  const activeNames: string[] = [];
  for (const grp of params.p1.skills.groups) {
    if (grp.enabled === false) continue;
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");
    for (const g of gems) {
      if (g.enabled === false) continue;
      const nm = (readStringOr(g, "name") || readStringOr(g, "nameSpec")).trim();
      if (nm.length > 0) activeNames.push(nm);
    }
  }

  const compatCtx: SpiritCompatibilityContext = {
    hasBloodMagic,
    hasEmbraceTheNight,
    mana: params.snap.mana ?? params.p1.baseline.mana,
    life: params.p1.baseline.life,
    energyShield: params.p1.baseline.energyShield,
    mainSkillIsAttack: params.p1.buildProfile.isAttack,
    mainSkillIsSpell: params.p1.buildProfile.isSpell,
    mainSkillName: params.p1.selectedMainSkillName,
    mainSkillTags: params.p1.baseline.buildProfileTags,
    className: params.p1.baseline.className,
    ascendancy: params.p1.baseline.ascendClassName,
    currentReservationNames: activeNames,
  };

  const catalog = loadRuneCatalogSafe(params.assetsDir);
  const rawOptions = buildOfflineSpiritPackOptions(
    catalog?.spiritSupports ?? [],
    "CombinedDPS",
    compatCtx,
  );
  const { compatible } = filterCompatibleSpiritOptions(rawOptions, compatCtx);
  const darknessActive = isDarknessActive(params.p1);
  const excludedDarknessRage: string[] = [];
  const finalOptions = darknessActive
    ? compatible.filter((opt) => {
        if (isRageConflictingSpiritOption(opt)) {
          excludedDarknessRage.push(opt.label);
          return false;
        }
        return true;
      })
    : compatible;

  const plan = solveSpiritPlan({
    mode: "pack",
    targetSpirit: unreserved,
    options: finalOptions,
  });
  if (plan.selected.length === 0) {
    return { selectedLabels: [], excludedDarknessRage, note: null };
  }
  const selectedLabels = plan.selected.map((s) => s.label);
  const darknessNote = darknessActive ? " [Darkness-safe: Rage options excluded]" : "";
  return {
    selectedLabels,
    excludedDarknessRage,
    note: `Spirit repack (${plan.achievedSpirit}/${unreserved} unreserved Spirit, buildTags-filtered${darknessNote}): ${selectedLabels.join(" + ")}`,
  };
}
