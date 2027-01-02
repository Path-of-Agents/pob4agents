// SPDX-License-Identifier: GPL-3.0-only
import type {
  FourStateNumber,
  VetAblationProbe,
  VetPanel,
  VetStartupBarrier,
} from "@pob4agents/schema";
import type {
  VetAblationProbeTarget,
  VetExtractedItem,
  VetLiveAblationProbeFn,
  VetTradeContext,
  VetXmlSnapshot,
} from "./types.js";

const MAX_ABLATION_PROBES = 3;

export function readKnownFourStateNumber(v: FourStateNumber): number | null {
  if (v.state === "known") return v.value;
  if (v.state === "confirmed_zero") return 0;
  return null;
}

function readKnownOvercap(entry: VetPanel["resists"]["fire"]): number {
  const val = readKnownFourStateNumber(entry.overcap);
  return val !== null && val > 0 ? val : 0;
}

function evaluateOfflineSlotRemoval(
  item: VetExtractedItem,
  panel: VetPanel,
  evidenceId: string,
): VetAblationProbe {
  const broken: string[] = [];
  const fireNow = readKnownFourStateNumber(panel.resists.fire.final);
  const coldNow = readKnownFourStateNumber(panel.resists.cold.final);
  const lightNow = readKnownFourStateNumber(panel.resists.lightning.final);

  if (item.resists.fire > 0 && fireNow !== null) {
    const after = fireNow + readKnownOvercap(panel.resists.fire) - item.resists.fire;
    if (after < panel.resists.fire.cap) {
      broken.push(`火抗 ${fireNow}%→${after}%（低于 ${panel.resists.fire.cap}% 上限）`);
    }
  }
  if (item.resists.cold > 0 && coldNow !== null) {
    const after = coldNow + readKnownOvercap(panel.resists.cold) - item.resists.cold;
    if (after < panel.resists.cold.cap) {
      broken.push(`冰抗 ${coldNow}%→${after}%（低于 ${panel.resists.cold.cap}% 上限）`);
    }
  }
  if (item.resists.lightning > 0 && lightNow !== null) {
    const after = lightNow + readKnownOvercap(panel.resists.lightning) - item.resists.lightning;
    if (after < panel.resists.lightning.cap) {
      broken.push(`电抗 ${lightNow}%→${after}%（低于 ${panel.resists.lightning.cap}% 上限）`);
    }
  }

  const breaksHard = broken.length > 0;
  const noteZh = breaksHard
    ? `摘下 ${item.slot}（${item.name}）会破坏承重抗性：${broken.join("、")}；未补足前禁换纯输出件`
    : item.isTimelessJewel
      ? `永恒珠宝 ${item.name} 强依赖种子与征服者，离线无法断言数值保留率，禁买最便宜同名款`
      : item.isChaseUnique
        ? `核心暗金 ${item.name} 缺少实有候选同盘回放，不编造平替伤害保留率`
        : `${item.slot}（${item.name}）未执行实盘回放，DPS/EHP 变化标为未知`;

  return {
    evidenceId,
    targetName:
      item.isTimelessJewel || item.isChaseUnique ? item.name : `${item.slot}: ${item.name}`,
    targetKind: item.isTimelessJewel ? "jewel" : "slot",
    dependencyKind:
      breaksHard || item.isTimelessJewel
        ? "mechanical_break"
        : item.isChaseUnique
          ? "numeric_scaling"
          : "unknown",
    evidenceTier: "simulated_assumption",
    dpsRetentionPct: { state: "unknown", reason: "未执行实盘回放，禁止虚构保留率" },
    ehpRetentionPct: { state: "unknown", reason: "未执行实盘回放，禁止虚构保留率" },
    breaksHardConstraint: breaksHard,
    brokenConstraints: broken,
    noteZh,
  };
}

function selectAblationTargets(
  snapshot: VetXmlSnapshot,
  panel: VetPanel,
  tradeContext?: VetTradeContext,
): VetAblationProbeTarget[] {
  const targets: VetAblationProbeTarget[] = [];
  const seen = new Set<string>();
  const pushUnique = (key: string, target: VetAblationProbeTarget): void => {
    if (targets.length >= MAX_ABLATION_PROBES || seen.has(key)) return;
    seen.add(key);
    targets.push(target);
  };

  // Priority 1: explicitly requested swap slot (e.g. Ring 2 / Boots in CE04/CE05)
  const requestedSlot = tradeContext?.targetSlot?.trim();
  if (requestedSlot !== undefined && requestedSlot.length > 0) {
    const match = snapshot.playerItems.find(
      (it) => it.slot.toLowerCase() === requestedSlot.toLowerCase(),
    );
    if (match !== undefined) {
      pushUnique(`slot:${match.slot.toLowerCase()}`, {
        targetName: `${match.slot}: ${match.name}`,
        targetKind: "slot",
        slot: match.slot,
        item: match,
      });
    }
  }

  // Priority 2: Timeless / Historic jewels (seed + conqueror mechanical break)
  for (const tj of snapshot.timelessJewels) {
    pushUnique(`jewel:${tj.name.toLowerCase()}`, {
      targetName: tj.name,
      targetKind: "jewel",
      slot: tj.slot,
      item: tj,
      isTimelessJewel: true,
    });
  }

  // Priority 3: Load-bearing resist slot (highest total ele resist item whose removal drops below cap)
  let topLoadBearing: { readonly item: VetExtractedItem; readonly sum: number } | null = null;
  for (const item of snapshot.playerItems) {
    const sum = item.resists.fire + item.resists.cold + item.resists.lightning;
    if (sum < 30) continue;
    const probe = evaluateOfflineSlotRemoval(item, panel, "probe-check");
    if (probe.breaksHardConstraint && (topLoadBearing === null || sum > topLoadBearing.sum)) {
      topLoadBearing = { item, sum };
    }
  }
  if (topLoadBearing !== null) {
    pushUnique(`slot:${topLoadBearing.item.slot.toLowerCase()}`, {
      targetName: `${topLoadBearing.item.slot}: ${topLoadBearing.item.name}`,
      targetKind: "slot",
      slot: topLoadBearing.item.slot,
      item: topLoadBearing.item,
    });
  }

  // Priority 4: Chase uniques (e.g. Temporalis / Olroth's Resolve)
  for (const u of snapshot.chaseUniques) {
    pushUnique(`item:${u.name.toLowerCase()}`, {
      targetName: u.name,
      targetKind: "item",
      slot: u.slot,
      item: u,
    });
  }

  // Priority 5: Lineage supports (isLineage, limit-1 across build)
  for (const gem of snapshot.lineageGems) {
    pushUnique(`gem:${gem.toLowerCase()}`, {
      targetName: gem,
      targetKind: "gem",
      isLineage: true,
    });
  }

  return targets.slice(0, MAX_ABLATION_PROBES);
}

function buildBarriersFromSnapshotAndProbes(
  snapshot: VetXmlSnapshot,
  probes: readonly VetAblationProbe[],
): readonly VetStartupBarrier[] {
  const barriers: VetStartupBarrier[] = [];
  let idx = 1;
  const nextId = (): string => {
    const id = `BAR-${idx}`;
    idx += 1;
    return id;
  };

  for (const tj of snapshot.timelessJewels) {
    barriers.push({
      id: nextId(),
      kind: "timeless_jewel",
      name: tj.name,
      slot: tj.slot,
      dependencyKind: "mechanical_break",
      evidenceTier: "simulated_assumption",
      timelessSeedDependent: true,
      summaryZh: `永恒珠宝「${tj.name}」强依赖种子号与征服者，切勿随便买最便宜同名款`,
    });
  }
  for (const gem of snapshot.lineageGems) {
    barriers.push({
      id: nextId(),
      kind: "lineage_support",
      name: gem,
      dependencyKind: "numeric_scaling",
      evidenceTier: "simulated_assumption",
      isLineage: true,
      summaryZh: `血脉辅助「${gem}」（isLineage，全构筑限 1 颗，不可跨技能重复装备）`,
    });
  }
  for (const u of snapshot.chaseUniques) {
    barriers.push({
      id: nextId(),
      kind: "expensive_unique",
      name: u.name,
      slot: u.slot,
      dependencyKind:
        u.name.toLowerCase() === "temporalis" ? "mechanical_break" : "numeric_scaling",
      evidenceTier: "simulated_assumption",
      summaryZh: `高门槛核心暗金「${u.name}」（${u.slot}），未实盘回放前不假定低预算平替`,
    });
  }
  for (const probe of probes) {
    if (probe.breaksHardConstraint) {
      barriers.push({
        id: nextId(),
        kind: "load_bearing_slot",
        name: probe.targetName,
        dependencyKind: "mechanical_break",
        evidenceTier: probe.evidenceTier,
        summaryZh: probe.noteZh,
      });
    }
  }
  if (snapshot.parallelSetsDetected) {
    barriers.push({
      id: nextId(),
      kind: "parallel_set",
      name: snapshot.parallelSetVariants.map((v) => v.title).join(" / "),
      dependencyKind: "mechanical_break",
      evidenceTier: "simulated_assumption",
      summaryZh: `含 ${snapshot.parallelSetVariants.length} 套无等级提示平行变体，须先选目标场景再照抄`,
    });
  }
  if (snapshot.squirePresent) {
    barriers.push({
      id: nextId(),
      kind: "squire_separation",
      name: "[Squire] Equipment",
      dependencyKind: "mechanical_break",
      evidenceTier: "simulated_assumption",
      summaryZh: `侍从副装备集（${snapshot.squireItems.length} 件）独立于玩家本体，不给玩家加血量/抗性`,
    });
  }
  return barriers;
}

function buildOfflineProbeForTarget(
  target: VetAblationProbeTarget,
  panel: VetPanel,
  evidenceId: string,
): VetAblationProbe | null {
  if (target.item !== undefined) {
    return evaluateOfflineSlotRemoval(target.item, panel, evidenceId);
  }
  if (target.isLineage === true) {
    return {
      evidenceId,
      targetName: target.targetName,
      targetKind: "gem",
      dependencyKind: "numeric_scaling",
      evidenceTier: "simulated_assumption",
      dpsRetentionPct: { state: "unknown", reason: "未做实盘单gem消融，不编造保留率" },
      ehpRetentionPct: { state: "unknown", reason: "未做实盘单gem消融，不编造保留率" },
      breaksHardConstraint: false,
      brokenConstraints: [],
      noteZh: `血脉辅助 ${target.targetName}（全构筑限 1），抠掉前须核实机制触发与替代收益`,
    };
  }
  return null;
}

/** Synchronous offline two-stage ablation (<= 3 targeted probes, zero live engine calls). */
export function runVetTwoStageAblationSync(params: {
  readonly snapshot: VetXmlSnapshot;
  readonly panel: VetPanel;
  readonly tradeContext?: VetTradeContext | undefined;
  readonly precomputedProbes?: readonly VetAblationProbe[] | undefined;
}): {
  readonly probes: readonly VetAblationProbe[];
  readonly barriers: readonly VetStartupBarrier[];
} {
  const { snapshot, panel, tradeContext, precomputedProbes } = params;
  const probes: VetAblationProbe[] = [];
  if (precomputedProbes !== undefined && precomputedProbes.length > 0) {
    probes.push(...precomputedProbes.slice(0, MAX_ABLATION_PROBES));
  } else if (snapshot.sourceKind !== "no_link_guide") {
    const targets = selectAblationTargets(snapshot, panel, tradeContext);
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      if (target === undefined) continue;
      const offline = buildOfflineProbeForTarget(target, panel, `ABL-${i + 1}`);
      if (offline !== null) probes.push(offline);
    }
  }
  return { probes, barriers: buildBarriersFromSnapshotAndProbes(snapshot, probes) };
}

/**
 * Two-stage bounded ablation (<= 3 targeted checks):
 * Stage 1 selects the highest-leverage targets; Stage 2 invokes optional live CoW probe
 * (`verified_replay`) or falls back cleanly to deterministic offline checks (`simulated_assumption`)
 * without ever fabricating DPS/EHP retention percentages.
 */
export async function runVetTwoStageAblation(params: {
  readonly snapshot: VetXmlSnapshot;
  readonly panel: VetPanel;
  readonly redTextGateActive: boolean;
  readonly tradeContext?: VetTradeContext | undefined;
  readonly liveProbe?: VetLiveAblationProbeFn | undefined;
  readonly precomputedProbes?: readonly VetAblationProbe[] | undefined;
}): Promise<{
  readonly probes: readonly VetAblationProbe[];
  readonly barriers: readonly VetStartupBarrier[];
}> {
  const { snapshot, panel, redTextGateActive, tradeContext, liveProbe, precomputedProbes } = params;
  if (liveProbe === undefined || redTextGateActive) {
    return runVetTwoStageAblationSync({ snapshot, panel, tradeContext, precomputedProbes });
  }
  const probes: VetAblationProbe[] = [];
  if (precomputedProbes !== undefined && precomputedProbes.length > 0) {
    probes.push(...precomputedProbes.slice(0, MAX_ABLATION_PROBES));
  } else if (snapshot.sourceKind !== "no_link_guide") {
    const targets = selectAblationTargets(snapshot, panel, tradeContext);
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      if (target === undefined) continue;
      const evidenceId = `ABL-${i + 1}`;
      const live = await liveProbe(target);
      if (live !== null) {
        probes.push({
          evidenceId,
          targetName: target.targetName,
          targetKind: target.targetKind,
          dependencyKind: live.dependencyKind,
          evidenceTier: live.evidenceTier,
          dpsRetentionPct: live.dpsRetentionPct,
          ehpRetentionPct: live.ehpRetentionPct,
          breaksHardConstraint: live.breaksHardConstraint,
          brokenConstraints: live.brokenConstraints,
          noteZh: live.noteZh,
        });
        continue;
      }
      const offline = buildOfflineProbeForTarget(target, panel, evidenceId);
      if (offline !== null) probes.push(offline);
    }
  }
  return { probes, barriers: buildBarriersFromSnapshotAndProbes(snapshot, probes) };
}
