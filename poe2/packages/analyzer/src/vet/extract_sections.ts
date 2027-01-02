// SPDX-License-Identifier: GPL-3.0-only
import {
  isChaosInoculationFromStats,
  isRecord,
  isUnknownArray,
  readBooleanOr,
  readStringOr,
} from "@pob4agents/core";
import type {
  FourStateBoolean,
  FourStateNumber,
  FourStateString,
  VetAttrDeficit,
  VetBuildIdentity,
  VetDehydration,
  VetPanel,
  VetPricing,
  VetRedTextGate,
  VetUnpricedItem,
} from "@pob4agents/schema";
import type { DiagnoseResult } from "../audit/deep_audit.js";
import { extractAttrDeficits } from "../audit/intake_sections.js";
import { readFiniteNumber, readOptionalRecord, readRecord } from "../worker_adapter.js";
import type { VetTradeContext, VetXmlSnapshot } from "./types.js";

export function numState(
  val: number | null | undefined,
  opts?: {
    readonly absentState?: "unknown" | "missing_slot" | "omitted";
    readonly reason?: string;
  },
): FourStateNumber {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val === 0 ? { state: "confirmed_zero", value: 0 } : { state: "known", value: val };
  }
  const state = opts?.absentState ?? "unknown";
  return opts?.reason !== undefined ? { state, reason: opts.reason } : { state };
}

export function strState(
  val: string | null | undefined,
  opts?: {
    readonly absentState?: "unknown" | "missing_slot" | "omitted";
    readonly reason?: string;
  },
): FourStateString {
  const trimmed = val?.trim() ?? "";
  if (trimmed.length > 0) {
    return { state: "known", value: trimmed };
  }
  const state = opts?.absentState ?? "unknown";
  return opts?.reason !== undefined ? { state, reason: opts.reason } : { state };
}

export function boolState(
  val: boolean | null | undefined,
  opts?: {
    readonly absentState?: "unknown" | "missing_slot" | "omitted";
    readonly reason?: string;
  },
): FourStateBoolean {
  if (typeof val === "boolean") {
    return val ? { state: "known", value: true } : { state: "confirmed_zero", value: false };
  }
  const state = opts?.absentState ?? "unknown";
  return opts?.reason !== undefined ? { state, reason: opts.reason } : { state };
}

function sanitizeCoreRedTextSummary(raw: string): string {
  return raw
    .replace(/--(?:red-text-ack|autonomous|custom-mods)\b(?:\s+\S+)?/gi, "")
    .replace(/gateKey\s*=\s*[`'"A-Za-z0-9_-]+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function readDiagnoseSourceRecord(
  diag?: DiagnoseResult,
  rec?: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | undefined {
  if (diag !== undefined) {
    return Object.fromEntries(Object.entries(diag));
  }
  return rec;
}

function buildOfflineUnknownPanel(snapshot: VetXmlSnapshot): {
  readonly panel: VetPanel;
  readonly isCi: boolean | null;
} {
  const absent = snapshot.sourceKind === "no_link_guide" ? "missing_slot" : "unknown";
  const reason =
    snapshot.sourceKind === "no_link_guide"
      ? "无构筑原盘/分享链接"
      : "离线静态解析，未启动 PoB2 引擎计算";
  const isOfflineCi = snapshot.hasChaosInoculationKeystone === true;
  const unknownRes = (cap: number) => ({
    final: numState(undefined, { absentState: absent, reason }),
    cap,
    overcap: numState(undefined, { absentState: absent, reason }),
    isChaosImmune: false,
  });
  return {
    panel: {
      life: numState(undefined, { absentState: absent, reason }),
      energyShield: numState(undefined, { absentState: absent, reason }),
      mana: numState(undefined, { absentState: absent, reason }),
      spiritTotal: numState(undefined, { absentState: absent, reason }),
      spiritUnreserved: numState(undefined, { absentState: absent, reason }),
      resists: {
        fire: unknownRes(75),
        cold: unknownRes(75),
        lightning: unknownRes(75),
        chaos: isOfflineCi
          ? {
              final: numState(100),
              cap: 100,
              overcap: numState(0),
              isChaosImmune: true,
            }
          : unknownRes(75),
      },
      attrDeficits: [],
      missingCampaignSpirit: numState(undefined, { absentState: absent, reason }),
      duplicateFreeSpiritGroups: 0,
    },
    isCi: isOfflineCi ? true : null,
  };
}

export function buildPanelFromDiagnoseRecord(
  snapshot: VetXmlSnapshot,
  src?: Readonly<Record<string, unknown>>,
  rawStats?: Readonly<Record<string, unknown>>,
): { readonly panel: VetPanel; readonly isCi: boolean | null } {
  if (snapshot.sourceKind === "no_link_guide" || src === undefined) {
    return buildOfflineUnknownPanel(snapshot);
  }

  const summary = readRecord(src, "summary");
  const audit = readRecord(src, "audit");
  const def = readRecord(summary, "defence");
  const coreStats = readRecord(summary, "coreStats");
  const resistsRec = readRecord(audit, "resistances");
  const resElems = readRecord(resistsRec, "elements");
  const readResElem = (name: "Fire" | "Cold" | "Lightning" | "Chaos") => {
    const el = readRecord(resElems, name);
    return {
      final: readFiniteNumber(el, "final", Number.NaN),
      cap: readFiniteNumber(el, "cap", 75),
      overcapBuffer: readFiniteNumber(el, "overcapBuffer", Number.NaN),
    };
  };
  const fireEl = readResElem("Fire");
  const coldEl = readResElem("Cold");
  const lightEl = readResElem("Lightning");
  const chaosEl = readResElem("Chaos");

  const lifeVal = readFiniteNumber(summary, "life", Number.NaN);
  const spiritVal = readFiniteNumber(summary, "spirit", Number.NaN);
  const esVal = readFiniteNumber(def, "EnergyShield", Number.NaN);
  const esChaosCi = readRecord(audit, "esChaosCi");
  const explicitCiTrue =
    readBooleanOr(def, "chaosImmune", false) ||
    readBooleanOr(esChaosCi, "chaosImmune", false) ||
    readBooleanOr(esChaosCi, "isCI", false) ||
    snapshot.hasChaosInoculationKeystone === true;
  const rawChaosMaxHit =
    typeof def.ChaosMaximumHitTaken === "string" || typeof def.ChaosMaximumHitTaken === "number"
      ? def.ChaosMaximumHitTaken
      : undefined;
  const detectedCi = isChaosInoculationFromStats({
    life: Number.isFinite(lifeVal) ? lifeVal : undefined,
    energyShield: Number.isFinite(esVal) ? esVal : undefined,
    chaosResist: Number.isFinite(chaosEl.final) ? chaosEl.final : undefined,
    rawChaosMaxHit,
    explicitFlag: explicitCiTrue,
  });
  const explicitCiFalse =
    esChaosCi.isCI === false ||
    esChaosCi.chaosImmune === false ||
    (Number.isFinite(lifeVal) && lifeVal > 1);
  // P1-4: keep absent/missing CI state as `null` (-> `unknown`), never collapse to `confirmed_zero`.
  const isCi: boolean | null = detectedCi ? true : explicitCiFalse ? false : null;

  const coreMana = readFiniteNumber(coreStats, "Mana", Number.NaN);
  const defMana = readFiniteNumber(def, "Mana", Number.NaN);
  const rawMana =
    rawStats !== undefined ? readFiniteNumber(rawStats, "Mana", Number.NaN) : Number.NaN;
  const manaVal = Number.isFinite(coreMana)
    ? Math.round(coreMana)
    : Number.isFinite(defMana)
      ? Math.round(defMana)
      : Number.isFinite(rawMana)
        ? Math.round(rawMana)
        : undefined;

  const spiritSection = readOptionalRecord(src, "spirit");
  const spiritAudit = readRecord(audit, "spirit");
  const rawSpUnres =
    spiritSection !== undefined
      ? readFiniteNumber(spiritSection, "unreserved", Number.NaN)
      : Number.NaN;
  const fallbackSpUnres =
    rawStats !== undefined
      ? readFiniteNumber(rawStats, "SpiritUnreserved", Number.NaN)
      : Number.NaN;
  const auditSpUnres = readFiniteNumber(spiritAudit, "unreserved", Number.NaN);
  const resolvedSpiritUnreserved = Number.isFinite(rawSpUnres)
    ? rawSpUnres
    : Number.isFinite(fallbackSpUnres)
      ? fallbackSpUnres
      : Number.isFinite(auditSpUnres)
        ? auditSpUnres
        : Number.NaN;

  const rawDeficitsRec = readOptionalRecord(src, "attrDeficits");
  const extractedDeficits = extractAttrDeficits(
    rawStats ?? coreStats,
    readRecord(audit, "weaponSetSwapAudit"),
  );
  const attrDeficits: VetAttrDeficit[] = [];
  for (const attr of ["Str", "Dex", "Int"] as const) {
    const entryRec =
      rawDeficitsRec !== undefined ? readOptionalRecord(rawDeficitsRec, attr) : undefined;
    const cur =
      entryRec !== undefined
        ? readFiniteNumber(entryRec, "current", 0)
        : (extractedDeficits?.[attr]?.current ?? 0);
    const req =
      entryRec !== undefined
        ? readFiniteNumber(entryRec, "required", 0)
        : (extractedDeficits?.[attr]?.required ?? 0);
    const defNum =
      entryRec !== undefined
        ? readFiniteNumber(entryRec, "deficit", 0)
        : (extractedDeficits?.[attr]?.deficit ?? 0);
    if (defNum > 0) {
      attrDeficits.push({
        attr,
        current: Math.round(cur),
        required: Math.round(req),
        deficit: Math.round(defNum),
      });
    }
  }

  const questRewards = readOptionalRecord(audit, "questRewards");
  const missingQuestSpirit =
    questRewards !== undefined
      ? readFiniteNumber(questRewards, "missingSpiritTotal", Number.NaN)
      : Number.NaN;
  const dupFree =
    spiritSection !== undefined ? readFiniteNumber(spiritSection, "duplicateFreeCount", 0) : 0;

  return {
    panel: {
      life: numState(Number.isFinite(lifeVal) ? Math.round(lifeVal) : undefined),
      energyShield: numState(Number.isFinite(esVal) ? Math.round(esVal) : undefined),
      mana: numState(manaVal),
      spiritTotal: numState(Number.isFinite(spiritVal) ? Math.round(spiritVal) : undefined),
      spiritUnreserved: numState(
        Number.isFinite(resolvedSpiritUnreserved)
          ? Math.round(resolvedSpiritUnreserved)
          : undefined,
      ),
      resists: {
        fire: {
          final: numState(Number.isFinite(fireEl.final) ? Math.round(fireEl.final) : undefined),
          cap: Math.round(fireEl.cap),
          overcap: numState(
            Number.isFinite(fireEl.overcapBuffer) ? Math.round(fireEl.overcapBuffer) : undefined,
          ),
          isChaosImmune: false,
        },
        cold: {
          final: numState(Number.isFinite(coldEl.final) ? Math.round(coldEl.final) : undefined),
          cap: Math.round(coldEl.cap),
          overcap: numState(
            Number.isFinite(coldEl.overcapBuffer) ? Math.round(coldEl.overcapBuffer) : undefined,
          ),
          isChaosImmune: false,
        },
        lightning: {
          final: numState(Number.isFinite(lightEl.final) ? Math.round(lightEl.final) : undefined),
          cap: Math.round(lightEl.cap),
          overcap: numState(
            Number.isFinite(lightEl.overcapBuffer) ? Math.round(lightEl.overcapBuffer) : undefined,
          ),
          isChaosImmune: false,
        },
        chaos: {
          final:
            isCi === true
              ? numState(100)
              : numState(Number.isFinite(chaosEl.final) ? Math.round(chaosEl.final) : undefined),
          cap: isCi === true ? 100 : Math.round(chaosEl.cap),
          overcap:
            isCi === true
              ? numState(0)
              : numState(
                  Number.isFinite(chaosEl.overcapBuffer)
                    ? Math.round(chaosEl.overcapBuffer)
                    : undefined,
                ),
          isChaosImmune: isCi === true,
        },
      },
      attrDeficits,
      missingCampaignSpirit: numState(
        Number.isFinite(missingQuestSpirit) ? Math.round(missingQuestSpirit) : undefined,
      ),
      duplicateFreeSpiritGroups: Math.max(0, Math.trunc(dupFree)),
    },
    isCi,
  };
}

export function buildDehydrationFromDiagnoseRecord(
  snapshot: VetXmlSnapshot,
  src?: Readonly<Record<string, unknown>>,
): VetDehydration {
  if (snapshot.sourceKind === "no_link_guide" || src === undefined) {
    const absent = snapshot.sourceKind === "no_link_guide" ? "missing_slot" : "unknown";
    const u = (): FourStateNumber => ({ state: absent });
    return {
      asLoadedDps: u(),
      sameEnemySustainedDps: u(),
      pinnacleSustainedDps: u(),
      asLoadedEhp: u(),
      sameEnemySustainedEhp: u(),
      pinnacleSustainedEhp: u(),
      conditionDependencyDpsRatio: u(),
      scenarioDeltaDpsRatio: u(),
      conditionDependencyEhpRatio: u(),
      scenarioDeltaEhpRatio: u(),
    };
  }

  const summary = readRecord(src, "summary");
  const audit = readRecord(src, "audit");
  const dehyd = readRecord(audit, "dehydration");
  const scenarios = readRecord(dehyd, "scenarios");
  const s1 = readOptionalRecord(scenarios, "asLoaded");
  const s2 = readOptionalRecord(scenarios, "SameEnemySustained");
  const s3 = readOptionalRecord(scenarios, "PinnacleSustained");

  const readPos = (
    rec: Readonly<Record<string, unknown>> | undefined,
    key: string,
  ): number | null => {
    if (rec === undefined) return null;
    const v = readFiniteNumber(rec, key, Number.NaN);
    return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  };
  const readRatio = (key: string): number | null => {
    const v = readFiniteNumber(dehyd, key, Number.NaN);
    return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
  };

  const sumDps = readFiniteNumber(summary, "primaryDps", Number.NaN);
  const sumEhp = readFiniteNumber(summary, "totalEhp", Number.NaN);
  const asLoadedDps = readPos(s1, "dps") ?? (Number.isFinite(sumDps) ? Math.round(sumDps) : null);
  const asLoadedEhp =
    readPos(s1, "totalEhp") ?? (Number.isFinite(sumEhp) ? Math.round(sumEhp) : null);

  return {
    asLoadedDps: numState(asLoadedDps),
    sameEnemySustainedDps: numState(readPos(s2, "dps"), { absentState: "unknown" }),
    pinnacleSustainedDps: numState(readPos(s3, "dps"), { absentState: "unknown" }),
    asLoadedEhp: numState(asLoadedEhp),
    sameEnemySustainedEhp: numState(readPos(s2, "totalEhp"), { absentState: "unknown" }),
    pinnacleSustainedEhp: numState(readPos(s3, "totalEhp"), { absentState: "unknown" }),
    conditionDependencyDpsRatio: numState(readRatio("conditionDependencyDpsRatio"), {
      absentState: "unknown",
    }),
    scenarioDeltaDpsRatio: numState(readRatio("scenarioDeltaDpsRatio"), { absentState: "unknown" }),
    conditionDependencyEhpRatio: numState(readRatio("conditionDependencyEhpRatio"), {
      absentState: "unknown",
    }),
    scenarioDeltaEhpRatio: numState(readRatio("scenarioDeltaEhpRatio"), { absentState: "unknown" }),
  };
}

export function buildPricingFromSnapshot(
  snapshot: VetXmlSnapshot,
  tradeContext?: VetTradeContext,
): VetPricing {
  if (snapshot.sourceKind === "no_link_guide") {
    return {
      pricedRange: {
        state: "missing_slot",
        pricedCount: 0,
        noteZh: "缺少构筑链接/装备原盘，无法核实造价（严禁采信口播低价）",
      },
      unpricedItems: [],
      uniqueFloorIsNotTotalBound: true,
      budgetTooLowForTarget: false,
    };
  }

  const unpricedItems: VetUnpricedItem[] = [];
  for (const rare of snapshot.unpricedRares) {
    unpricedItems.push({
      slot: rare.slot,
      name: rare.name,
      reason: "omitted",
      noteZh: "稀有黄装词条浮动大，未计入底价汇总",
    });
  }
  for (const tj of snapshot.timelessJewels) {
    unpricedItems.push({
      slot: tj.slot,
      name: tj.name,
      reason: "unknown",
      noteZh: "永恒珠宝按种子/征服者定价，不可按最低同名款估价",
    });
  }
  for (const u of snapshot.chaseUniques) {
    if (tradeContext?.priceEstimate === undefined) {
      unpricedItems.push({
        slot: u.slot,
        name: u.name,
        reason: "unknown",
        noteZh: "高门槛核心暗金需实时查市集，禁止拍脑袋给低价",
      });
    }
  }

  const est = tradeContext?.priceEstimate;
  const hasChaseUniques = snapshot.chaseUniques.length > 0;
  const tightBudget =
    (tradeContext?.budgetDivine !== undefined &&
      tradeContext.budgetDivine <= 5 &&
      hasChaseUniques) ||
    (tradeContext?.budgetChaos !== undefined && tradeContext.budgetChaos <= 200 && hasChaseUniques);

  if (est !== undefined) {
    return {
      pricedRange: {
        state: est.pricedCount > 0 ? "known" : "unknown",
        ...(est.minChaos !== undefined ? { minChaos: est.minChaos } : {}),
        ...(est.maxChaos !== undefined ? { maxChaos: est.maxChaos } : {}),
        ...(est.minDivine !== undefined ? { minDivine: est.minDivine } : {}),
        ...(est.maxDivine !== undefined ? { maxDivine: est.maxDivine } : {}),
        ...(est.currencyLabelZh !== undefined ? { currencyLabelZh: est.currencyLabelZh } : {}),
        pricedCount: est.pricedCount,
        noteZh: `${est.noteZh}（暗金底价≠整套造价下界）`,
      },
      unpricedItems,
      uniqueFloorIsNotTotalBound: true,
      budgetTooLowForTarget: tightBudget,
    };
  }

  return {
    pricedRange: {
      state: "unknown",
      pricedCount: 0,
      noteZh: hasChaseUniques
        ? `含高门槛核心暗金（${snapshot.chaseUniques
            .map((u) => u.name)
            .slice(0, 3)
            .join(" / ")}）且未实时询价；暗金底价≠整套下界`
        : "未做实时市集估价，造价区间标为未知（不虚构低价总计）",
    },
    unpricedItems,
    uniqueFloorIsNotTotalBound: true,
    budgetTooLowForTarget: tightBudget,
  };
}

export function buildRedTextGateFromDiagnoseRecord(
  src?: Readonly<Record<string, unknown>>,
): VetRedTextGate {
  if (src === undefined) {
    return { active: false, coreCount: 0, impactfulCount: 0, coreSummariesZh: [] };
  }
  const audit = readRecord(src, "audit");
  const unsup = readRecord(audit, "unsupportedMods");
  const gate = readOptionalRecord(src, "redTextGate") ?? readRecord(audit, "redTextGate");
  const coreSuspects = isUnknownArray(unsup.coreSuspects)
    ? unsup.coreSuspects.filter((c): c is Record<string, unknown> => isRecord(c))
    : [];
  const impactfulArr = isUnknownArray(unsup.impactful) ? unsup.impactful : [];
  const gateCoreCount = readFiniteNumber(gate, "coreCount", 0);
  const coreCount = Math.max(Math.trunc(gateCoreCount), coreSuspects.length);
  const active = gate.required === true || coreCount > 0;
  const coreSummariesZh = coreSuspects.slice(0, 4).map((c) => {
    const srcName =
      readStringOr(c, "sourceNameZh") || readStringOr(c, "sourceName") || "未模拟机制";
    const line = sanitizeCoreRedTextSummary(
      readStringOr(c, "gateQuestionZh") || readStringOr(c, "line"),
    );
    return `${srcName}: ${line.slice(0, 96)}`;
  });
  const rawGateKey = readStringOr(gate, "gateKey").trim();

  return {
    active,
    coreCount,
    impactfulCount: impactfulArr.length,
    ...(rawGateKey.length > 0 ? { internalGateKey: rawGateKey } : {}),
    coreSummariesZh,
  };
}

export function buildIdentityFromDiagnoseRecord(params: {
  readonly snapshot: VetXmlSnapshot;
  readonly src?: Readonly<Record<string, unknown>> | undefined;
  readonly isCi: boolean | null;
}): VetBuildIdentity {
  const { snapshot, src, isCi } = params;
  const summary = src !== undefined ? readRecord(src, "summary") : {};
  const buildInfo = readRecord(summary, "build");
  const audit = src !== undefined ? readRecord(src, "audit") : {};
  const skillsRec = src !== undefined ? readOptionalRecord(src, "skills") : undefined;
  const itemsRec = src !== undefined ? readOptionalRecord(src, "items") : undefined;
  const squireRec = readOptionalRecord(audit, "squire");

  const className = readStringOr(buildInfo, "className").trim() || snapshot.className;
  const rawAsc = readStringOr(buildInfo, "ascendClassName").trim();
  const ascend = rawAsc.length > 0 ? rawAsc : snapshot.ascendClassName;
  const diagLv = readFiniteNumber(buildInfo, "level", Number.NaN);
  const level = Number.isFinite(diagLv) && diagLv > 0 ? diagLv : snapshot.level;
  const mainGroupRec =
    skillsRec !== undefined ? readOptionalRecord(skillsRec, "mainGroup") : undefined;
  const mainSkill =
    (mainGroupRec !== undefined
      ? readStringOr(mainGroupRec, "labelZh") || readStringOr(mainGroupRec, "label")
      : "") || snapshot.mainSkill;

  const diagTotalGroups =
    skillsRec !== undefined ? readFiniteNumber(skillsRec, "totalGroups", Number.NaN) : Number.NaN;
  const totalGroups =
    snapshot.skillGroups.length > 0
      ? snapshot.skillGroups.length
      : Number.isFinite(diagTotalGroups)
        ? diagTotalGroups
        : undefined;
  const diagSecCount =
    skillsRec !== undefined && isUnknownArray(skillsRec.secondaryGroups)
      ? skillsRec.secondaryGroups.length
      : 0;
  const enabledGroups =
    snapshot.skillGroups.length > 0
      ? snapshot.enabledSkillGroupCount
      : skillsRec !== undefined
        ? (mainGroupRec !== undefined ? 1 : 0) + diagSecCount
        : undefined;
  const omittedGroups =
    skillsRec !== undefined ? readFiniteNumber(skillsRec, "omittedGroups", 0) : 0;
  const skillTruncationDetected =
    (totalGroups !== undefined && totalGroups > 6) || omittedGroups > 0;

  const hasSquire = snapshot.squirePresent || squireRec !== undefined;
  const squireEquippedCount =
    snapshot.squireItems.length > 0
      ? snapshot.squireItems.length
      : squireRec !== undefined
        ? Math.max(0, Math.trunc(readFiniteNumber(squireRec, "equippedSlotCount", 0)))
        : 0;
  const diagSquireMissing =
    squireRec !== undefined && isUnknownArray(squireRec.missingSlots)
      ? squireRec.missingSlots.filter((s): s is string => typeof s === "string")
      : [];
  const squireMissingSlots =
    snapshot.squireMissingSlots.length > 0 ? snapshot.squireMissingSlots : diagSquireMissing;

  const diagItemSlots =
    itemsRec !== undefined && isUnknownArray(itemsRec.slots) ? itemsRec.slots.length : 0;
  const diagMissingCore =
    itemsRec !== undefined && isUnknownArray(itemsRec.missingCoreSlots)
      ? itemsRec.missingCoreSlots.filter((s): s is string => typeof s === "string")
      : [];
  const playerEquippedCount =
    snapshot.playerItems.length > 0 ? snapshot.playerItems.length : diagItemSlots;
  const playerMissingCoreSlots =
    snapshot.playerItems.length > 0
      ? snapshot.playerMissingCoreSlots
      : diagMissingCore.length > 0
        ? diagMissingCore
        : snapshot.playerMissingCoreSlots;

  const absent = snapshot.sourceKind === "no_link_guide" ? "missing_slot" : "unknown";

  return {
    sourceKind: snapshot.sourceKind,
    sourceLabel: snapshot.sourceLabel,
    className: strState(className, { absentState: absent }),
    ascendClassName: strState(ascend, { absentState: absent }),
    level: numState(level, { absentState: absent }),
    mainSkill: strState(mainSkill, { absentState: absent }),
    totalSkillGroups: numState(totalGroups, { absentState: absent }),
    enabledSkillGroups: numState(enabledGroups, { absentState: absent }),
    skillTruncationDetected,
    isChaosInoculation: boolState(isCi, { absentState: absent }),
    parallelSets: {
      detected: snapshot.parallelSetsDetected,
      requiresUserChoice: snapshot.parallelSetsDetected,
      activeIndex: snapshot.parallelSetActiveIndex,
      variants: snapshot.parallelSetVariants,
    },
    companionSeparation: {
      hasSquire,
      playerEquippedCount,
      playerMissingCoreSlots,
      squireEquippedCount,
      squireMissingSlots,
      squireGearExcludedFromPlayerStats: true,
      minionDpsState: hasSquire
        ? { state: "unknown", reason: "PoB2 未直接汇总侍从独立 DPS" }
        : { state: "confirmed_zero", value: 0 },
    },
  };
}
