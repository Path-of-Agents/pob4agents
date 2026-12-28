// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { detectImmutableItemFlag } from "@pob4agents/game-data";
import { DERIVED_CACHE_STAT_KEYS, locatePoe2Assets, withCowSnapshot } from "@pob4agents/lua-bridge";
import {
  pickCurrentSoftcoreLeague,
  readTrade2RealmDocs,
  resolveTrade2MetaFixtureDir,
} from "@pob4agents/market";
import { buildBasicSecurableQuery, buildTrade2Shortlink } from "@pob4agents/market/pure";
import type {
  ExtremeProtectedSlotSkip,
  ExtremeShadowConfigSpec,
  ExtremeTradeLink,
  ExtremeUserOverrides,
  Trade2Realm,
} from "@pob4agents/schema";
import { type ExtremeCandidateInput, resolveItemAugmentTypes } from "@pob4agents/solvers";
import { rankUniquesForBuild } from "../eval/items_eval.js";
import { loadRuneInstillCatalogFromDir } from "../ssot_loaders.js";
import { withShadowConfigOverrides } from "../what_if/config_overrides.js";
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readInteger,
  readRecord,
  readRecordArray,
} from "../worker_adapter.js";
import type { ExtremeP0Result } from "./p0_hygiene.js";
import type { ExtremeP1Result } from "./p1_audit.js";
import { type ResolvedEquippedSlotItem, resolveEquippedSlotItems } from "./p1_skill_probe.js";
import { pctDelta, readCurrentStatsAndSnap } from "./p5_remediation.js";

export interface UniqueProbeOptions {
  readonly assetsDir?: string | undefined;
  readonly realm?: Trade2Realm | undefined;
  readonly userOverrides?: ExtremeUserOverrides | undefined;
  readonly maxSeconds: number;
  readonly elapsedSecondsFn: () => number;
}

export interface UniqueProbeResult {
  readonly candidates: readonly ExtremeCandidateInput[];
  readonly protectedSlotsSkipped: readonly ExtremeProtectedSlotSkip[];
  readonly warnings: readonly string[];
}

const PROBEABLE_MAIN_GEAR_SLOTS: ReadonlySet<string> = new Set([
  "helmet",
  "body armour",
  "gloves",
  "boots",
  "belt",
  "amulet",
  "ring 1",
  "ring 2",
  "ring 3",
  "weapon 1",
  "weapon 2",
]);

const CORE_BUILD_DEFINING_UNIQUE_NAMES: readonly string[] = [
  "byrnabas",
  "blueflame bracers",
  "pale sovereign's demand",
  "kalandra's touch",
  "uhtred's chalice",
  "temporalis",
  "ingenious",
  "original sin",
  "rakiata",
  "astral projection",
  "headhunter",
  "astramentis",
  "morior invictus",
  "the adoring",
];

const TWO_HAND_CLASS_RE =
  /\b(?:two hand|two-hand|staff|staves|quarterstaff|quarterstaves|bow|crossbow|warstaff|greatclub)\b/i;
const ONE_HAND_CLASS_RE =
  /\b(?:one hand|one-hand|wand|sceptre|spear|dagger|claw|focus|shield|buckler|quiver)\b/i;

const MAX_UNIQUE_PROBE_SLOTS = 4;
const MAX_UNIQUE_LIVE_COW_EVALS = 6;

function hasRemainingTime(options: UniqueProbeOptions, minSeconds = 6): boolean {
  return options.maxSeconds - options.elapsedSecondsFn() >= minSeconds;
}

function hasNonRuneEnchant(rawText: string): boolean {
  for (const line of rawText.split(/\r?\n/)) {
    const low = line.toLowerCase();
    if (low.includes("{enchant}") && !low.includes("{rune}")) {
      return true;
    }
  }
  return false;
}

export function detectWeaponHandednessFromRaw(
  rawText: string,
  baseName: string,
): "1h" | "2h" | undefined {
  const header = `${rawText.split(/\r?\n/).slice(0, 6).join(" ")} ${baseName}`;
  if (TWO_HAND_CLASS_RE.test(header)) {
    return "2h";
  }
  if (ONE_HAND_CLASS_RE.test(header)) {
    return "1h";
  }
  return undefined;
}

function extractModLinesFromRaw(rawText: string): readonly string[] {
  const lines = rawText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const implIdx = lines.findIndex((l) => /^Implicits:\s*\d+/i.test(l));
  const body = implIdx >= 0 ? lines.slice(implIdx + 1) : lines.slice(3);
  return body.filter(
    (l) => !/^(?:--------$|Corrupted$|Mirrored$|Sanctified$|Twice Corrupted$)/i.test(l),
  );
}

function groupMatchesSkillName(grp: Readonly<Record<string, unknown>>, needleLow: string): boolean {
  if (needleLow.length === 0) {
    return false;
  }
  const labelLow = readStringOr(grp, "label").trim().toLowerCase();
  if (labelLow.length > 0 && (labelLow === needleLow || labelLow.includes(needleLow))) {
    return true;
  }
  const gems =
    readRecordArray(grp, "gems").length > 0
      ? readRecordArray(grp, "gems")
      : readRecordArray(grp, "gemList");
  for (const gem of gems) {
    if (gem.enabled === false) continue;
    const nm = readStringOr(gem, "name").trim().toLowerCase();
    const spec = readStringOr(gem, "nameSpec").trim().toLowerCase();
    if (
      nm === needleLow ||
      spec === needleLow ||
      (nm.length > 0 && nm.includes(needleLow)) ||
      (spec.length > 0 && spec.includes(needleLow))
    ) {
      return true;
    }
  }
  return false;
}

export function collectMainSkillItemSlots(
  p1: Pick<ExtremeP1Result, "selectedMainSocketGroup" | "triggerModel"> & {
    readonly skills: Pick<ExtremeP1Result["skills"], "groups">;
  },
): ReadonlySet<string> {
  const out = new Set<string>();
  const triggerSkillLow = (p1.triggerModel.triggerSkillName ?? "").trim().toLowerCase();
  for (let i = 0; i < p1.skills.groups.length; i += 1) {
    const grp = p1.skills.groups[i];
    if (grp === undefined || grp.enabled === false) continue;
    const isMain = i + 1 === p1.selectedMainSocketGroup || grp.includeInFullDPS === true;
    const isTriggerSkill =
      triggerSkillLow.length > 0 && groupMatchesSkillName(grp, triggerSkillLow);
    const source = readStringOr(grp, "source").trim();
    const slot = readStringOr(grp, "slot").trim().toLowerCase();
    if ((isMain || isTriggerSkill) && source.startsWith("Item:") && slot.length > 0) {
      out.add(slot);
    }
  }
  return out;
}

export function classifyProtectedEquipmentSlot(params: {
  readonly eq: ResolvedEquippedSlotItem;
  readonly p0: {
    readonly parsed: Pick<ExtremeP0Result["parsed"], "hasKalandrasTouch" | "hasUhtredsChalice">;
  };
  readonly p1: Pick<ExtremeP1Result, "affinityAudit">;
  readonly mainSkillItemSlots: ReadonlySet<string>;
  readonly socketBoundNames: ReadonlySet<string>;
  readonly userOverrides?: ExtremeUserOverrides | undefined;
}): readonly string[] {
  const { eq, p0, p1, mainSkillItemSlots, socketBoundNames, userOverrides } = params;
  const reasons: string[] = [];
  const slotLow = eq.slot.trim().toLowerCase();
  const raw = eq.raw;
  const rawLow = raw.toLowerCase();
  const itemName = (readStringOr(eq.item, "name") || eq.baseName || eq.slot).trim();
  const itemNameLow = itemName.toLowerCase();
  const rarity = readStringOr(eq.item, "rarity").trim().toUpperCase();

  const imm = detectImmutableItemFlag(raw);
  if (imm === "mirrored") {
    reasons.push("mirrored");
  }
  if (/\btwice\s+corrupted\b/i.test(raw)) {
    reasons.push("twice_corrupted");
  }
  if (hasNonRuneEnchant(raw)) {
    reasons.push("protected_enchant");
  }
  const userReplacedDesecrated = (userOverrides?.replacedDesecratedSlots ?? []).some(
    (s) => s.trim().toLowerCase() === slotLow,
  );
  if (!userReplacedDesecrated && (rawLow.includes("{desecrated}") || /\bdesecrated\b/i.test(raw))) {
    reasons.push("desecrated");
  }
  const parity = resolveItemAugmentTypes({
    itemType: eq.itemType,
    rawText: raw,
    baseName: eq.baseName,
    socketBoundNames,
  });
  if (
    parity.lockedSocketIndices.length > 0 ||
    /\bisSocketBound\b|Cannot\s+be\s+removed/i.test(raw)
  ) {
    reasons.push("isSocketBound");
  }
  if (mainSkillItemSlots.has(slotLow)) {
    reasons.push("grants_main_skill");
  }
  if (
    CORE_BUILD_DEFINING_UNIQUE_NAMES.some(
      (core) => itemNameLow.includes(core) || rawLow.includes(core),
    )
  ) {
    reasons.push("core_build_defining_unique");
  }
  if (
    p0.parsed.hasKalandrasTouch &&
    (slotLow === "ring 1" || slotLow === "ring 2" || slotLow === "ring 3")
  ) {
    reasons.push("kalandras_touch_partner");
  }
  if (p0.parsed.hasUhtredsChalice && /\brunic\s+ward\b/i.test(raw)) {
    reasons.push("runic_ward_sustain_carrier");
  }
  if (p1.affinityAudit?.hasPaleSovereign === true && slotLow === "amulet") {
    reasons.push("pale_sovereign_affinity");
  }
  if (rarity === "UNIQUE" && (/\bgrants\s+skill:/i.test(raw) || /\ballocates\s+/i.test(raw))) {
    reasons.push("unique_skill_or_keystone_carrier");
  }
  return reasons;
}

function resolveOfflineTradeLeague(realm: Trade2Realm, assetsDir?: string | undefined): string {
  try {
    const fixtureDir = resolveTrade2MetaFixtureDir({ assetsDir });
    if (fixtureDir !== null) {
      const docs = readTrade2RealmDocs(fixtureDir, realm);
      if (docs !== null) {
        return pickCurrentSoftcoreLeague(docs.leagues);
      }
    }
  } catch {
    // Pure offline fallback below; never trigger network fetches.
  }
  return "Standard";
}

/**
 * Construct a 100% offline 0-API `securable`-locked Trade2 search link for a surviving
 * unique item candidate (ZERO HTTP requests; works identically under `--offline`).
 */
export function buildOfflineUniqueTradeLink(params: {
  readonly uniqueName: string;
  readonly baseName: string;
  readonly slot: string;
  readonly realm: Trade2Realm;
  readonly assetsDir?: string | undefined;
}): ExtremeTradeLink {
  const league = resolveOfflineTradeLeague(params.realm, params.assetsDir);
  const queryBody = buildBasicSecurableQuery({
    name: params.uniqueName,
    type: params.baseName,
    slot: params.slot,
  });
  const built = buildTrade2Shortlink(params.realm, league, queryBody, { format: "gzip_path" });
  return {
    url: built.url,
    realm: params.realm,
    league,
    securableLocked: true,
    offline: true,
  };
}

interface PendingUniqueEval {
  readonly slot: string;
  readonly name: string;
  readonly baseName: string;
  readonly raw: string;
  readonly estDpsPct: number;
  readonly estEhpPct: number;
  readonly alreadyEquippedElsewhere: boolean;
}

async function readShadowDps(w: AnalyzerWorker): Promise<number> {
  const st = await w.call("get_stats", {}, 15_000);
  const inner = readRecord(st, "stats");
  const map = Object.keys(inner).length > 0 ? inner : st;
  return (
    readFiniteNumber(map, "CombinedDPS", 0) ||
    readFiniteNumber(map, "TotalDPS", 0) ||
    readFiniteNumber(map, "CombinedAvg", 0)
  );
}

async function measureShadowBaselineDps(
  worker: AnalyzerWorker,
  spec: ExtremeShadowConfigSpec | undefined,
  options: UniqueProbeOptions,
): Promise<number | undefined> {
  if (spec === undefined || !hasRemainingTime(options, 5)) {
    return undefined;
  }
  const res = await withShadowConfigOverrides(worker, spec.configOverrides, readShadowDps).catch(
    () => null,
  );
  if (res?.shadowVerified === true && Number.isFinite(res.result) && res.result > 0) {
    return res.result;
  }
  return undefined;
}

async function evaluatePendingUniqueCandidateLive(params: {
  readonly worker: AnalyzerWorker;
  readonly p1: ExtremeP1Result;
  readonly cand: PendingUniqueEval;
  readonly subzeroSpec: ExtremeShadowConfigSpec | undefined;
  readonly shadowSubzeroBaseDps: number | undefined;
  readonly bossSpec: ExtremeShadowConfigSpec | undefined;
  readonly shadowBossBaseDps: number | undefined;
  readonly realm: Trade2Realm;
  readonly options: UniqueProbeOptions;
  readonly warnings: string[];
}): Promise<ExtremeCandidateInput | null> {
  const {
    worker,
    p1,
    cand,
    subzeroSpec,
    shadowSubzeroBaseDps,
    bossSpec,
    shadowBossBaseDps,
    realm,
    options,
    warnings,
  } = params;
  const baseDps = p1.baseline.dps;
  const baseEhp = p1.baseline.ehp;
  try {
    const cowRes = await withCowSnapshot(
      worker,
      async (w) => {
        const added = await w.call("add_item", { raw: cand.raw, slotName: cand.slot });
        const addedItem = readRecord(added, "item");
        const itemId =
          readInteger(added, "id", 0) ||
          readInteger(added, "itemId", 0) ||
          readInteger(addedItem, "id", 0);
        if (itemId > 0) {
          await w.call("equip_item", { id: itemId, slotName: cand.slot });
        }
        const measured = await readCurrentStatsAndSnap(w, p1);
        let shadowSubzeroDpsPct: number | undefined;
        let shadowBossDpsPct: number | undefined;
        if (
          subzeroSpec !== undefined &&
          shadowSubzeroBaseDps !== undefined &&
          shadowSubzeroBaseDps > 0 &&
          pctDelta(measured.dps, baseDps) > 1.5 &&
          hasRemainingTime(options, 4)
        ) {
          const sub = await withShadowConfigOverrides(
            w,
            subzeroSpec.configOverrides,
            readShadowDps,
          ).catch(() => null);
          if (sub?.shadowVerified === true && Number.isFinite(sub.result)) {
            shadowSubzeroDpsPct = pctDelta(sub.result, shadowSubzeroBaseDps);
          }
        }
        if (
          bossSpec !== undefined &&
          shadowBossBaseDps !== undefined &&
          shadowBossBaseDps > 0 &&
          hasRemainingTime(options, 4)
        ) {
          const boss = await withShadowConfigOverrides(
            w,
            bossSpec.configOverrides,
            readShadowDps,
          ).catch(() => null);
          if (boss?.shadowVerified === true && Number.isFinite(boss.result)) {
            shadowBossDpsPct = pctDelta(boss.result, shadowBossBaseDps);
          }
        }
        return { measured, shadowSubzeroDpsPct, shadowBossDpsPct };
      },
      {
        apply: false,
        scope: "ACTIVE_SETS",
        verifyRestore: true,
        isolatedDerivedStats: DERIVED_CACHE_STAT_KEYS,
      },
    );
    if (!cowRes.verified) {
      warnings.push(
        `[unique-probe] CoW restore verification degraded for '${cand.name}' on '${cand.slot}'; candidate skipped.`,
      );
      return null;
    }

    const deltaDpsPct = pctDelta(cowRes.detail.measured.dps, baseDps);
    const deltaEhpPct = pctDelta(cowRes.detail.measured.ehp, baseEhp);
    if (deltaDpsPct <= 0.5 && deltaEhpPct <= 2.0) {
      return null;
    }

    const modLines = extractModLinesFromRaw(cand.raw);
    const slotLow = cand.slot.trim().toLowerCase();
    const handedness =
      slotLow === "weapon 1" || slotLow === "weapon 1 swap" || slotLow === "weapon 1 set 3"
        ? detectWeaponHandednessFromRaw(cand.raw, cand.baseName)
        : undefined;
    const tradeLink = buildOfflineUniqueTradeLink({
      uniqueName: cand.name,
      baseName: cand.baseName,
      slot: cand.slot,
      realm,
      assetsDir: options.assetsDir,
    });

    return {
      id: `unique:${cand.slot.toLowerCase().replace(/[^a-z0-9]+/g, "_")}:${cand.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
      label: `Unique Swap (${cand.slot}): ${cand.name}`,
      kind: "item",
      tierHint: "balanced",
      slot: cand.slot,
      baseName: cand.baseName,
      rarity: "UNIQUE",
      uniqueName: cand.name,
      deltaDpsPct,
      deltaEhpPct,
      ...(cowRes.detail.shadowSubzeroDpsPct !== undefined
        ? { shadowSubzeroDpsPct: cowRes.detail.shadowSubzeroDpsPct }
        : {}),
      ...(cowRes.detail.shadowBossDpsPct !== undefined
        ? { shadowBossDpsPct: cowRes.detail.shadowBossDpsPct }
        : {}),
      ...(cand.alreadyEquippedElsewhere ? { alreadyEquippedUnique: true } : {}),
      ...(handedness !== undefined ? { weaponHandedness: handedness } : {}),
      ...(cand.name.toLowerCase().includes("uhtred") && cand.name.toLowerCase().includes("chalice")
        ? { equipsUhtredsChalice: true }
        : {}),
      afterStatSnapshot: cowRes.detail.measured.snap,
      modLines,
      tradeLink,
      mutation: { kind: "equip_item", slot: cand.slot, rawItemText: cand.raw },
    };
  } catch {
    warnings.push(`Live CoW unique probe skipped '${cand.name}' on '${cand.slot}'.`);
    return null;
  }
}

/**
 * Phase P3 (B-10): Offline single-slot unique upgrade probe powered strictly by the local
 * PoB2 `UniqueDB` catalog (`rank_uniques_slot`), strict slot protection (`protectedSlotsSkipped`),
 * bounded live CoW verification, full 7-gate veto inputs, and 0-API `securable` `tradeLink`.
 * NEVER initiates live `/api/trade2` network calls.
 */
export async function mineOfflineUniqueCandidatesLive(
  worker: AnalyzerWorker,
  p0: ExtremeP0Result,
  p1: ExtremeP1Result,
  shadows: readonly ExtremeShadowConfigSpec[],
  options: UniqueProbeOptions,
): Promise<UniqueProbeResult> {
  const warnings: string[] = [];
  const protectedSlotsSkipped: ExtremeProtectedSlotSkip[] = [];
  if (!hasRemainingTime(options, 8)) {
    return { candidates: [], protectedSlotsSkipped, warnings };
  }

  let socketBoundNames: ReadonlySet<string> = new Set<string>();
  try {
    const assets = locatePoe2Assets({ assetsDir: options.assetsDir });
    socketBoundNames = loadRuneInstillCatalogFromDir(assets.dataDir).socketBoundNames;
  } catch {
    // Fallback to raw-text socket-bound pattern detection when catalog is unavailable.
  }

  const realm: Trade2Realm = options.realm ?? "intl";
  const equippedSlots = resolveEquippedSlotItems(p1.items);
  const mainSkillItemSlots = collectMainSkillItemSlots(p1);
  const equippedUniqueNamesBySlot = new Map<string, string>();
  const safeSlots: ResolvedEquippedSlotItem[] = [];

  for (const eq of equippedSlots) {
    const slotLow = eq.slot.trim().toLowerCase();
    const itemName = (readStringOr(eq.item, "name") || eq.baseName || eq.slot).trim();
    const rarity = readStringOr(eq.item, "rarity").trim().toUpperCase();
    if (rarity === "UNIQUE" && itemName.length > 0) {
      equippedUniqueNamesBySlot.set(slotLow, itemName.toLowerCase());
    }
    if (!PROBEABLE_MAIN_GEAR_SLOTS.has(slotLow)) {
      continue;
    }
    const reasons = classifyProtectedEquipmentSlot({
      eq,
      p0,
      p1,
      mainSkillItemSlots,
      socketBoundNames,
      userOverrides: options.userOverrides,
    });
    if (reasons.length > 0) {
      protectedSlotsSkipped.push({ slot: eq.slot, itemName, reasons });
      continue;
    }
    safeSlots.push(eq);
  }

  safeSlots.sort((a, b) => {
    const aUnique = readStringOr(a.item, "rarity").trim().toUpperCase() === "UNIQUE" ? 1 : 0;
    const bUnique = readStringOr(b.item, "rarity").trim().toUpperCase() === "UNIQUE" ? 1 : 0;
    if (aUnique !== bUnique) return aUnique - bUnique;
    const aWep = a.slot.toLowerCase().startsWith("weapon") ? 1 : 0;
    const bWep = b.slot.toLowerCase().startsWith("weapon") ? 1 : 0;
    if (aWep !== bWep) return aWep - bWep;
    return a.slot.localeCompare(b.slot);
  });

  const pending: PendingUniqueEval[] = [];
  for (const eq of safeSlots.slice(0, MAX_UNIQUE_PROBE_SLOTS)) {
    if (!hasRemainingTime(options, 8)) {
      break;
    }
    const slotLow = eq.slot.trim().toLowerCase();
    const curNameLow = (readStringOr(eq.item, "name") || "").trim().toLowerCase();
    try {
      const ranked = await rankUniquesForBuild(worker, {
        slot: eq.slot,
        top: 3,
        evalSanctified: false,
        includeRaw: true,
      });
      for (const row of ranked.results) {
        const name = readStringOr(row, "name").trim();
        const baseName = readStringOr(row, "baseName").trim();
        const raw = readStringOr(row, "raw").trim();
        if (name.length === 0 || raw.length === 0) continue;
        const nameLow = name.toLowerCase();
        if (nameLow === curNameLow) continue;
        const estDpsPct = readFiniteNumber(row, "deltaDpsPct", 0);
        const estEhpPct = readFiniteNumber(row, "deltaEhpPct", 0);
        if (estDpsPct <= 1.0 && estEhpPct <= 3.0) continue;

        let alreadyEquippedElsewhere = false;
        for (const [otherSlot, otherName] of equippedUniqueNamesBySlot.entries()) {
          if (otherSlot !== slotLow && otherName === nameLow) {
            alreadyEquippedElsewhere = true;
            break;
          }
        }
        pending.push({
          slot: eq.slot,
          name,
          baseName,
          raw,
          estDpsPct,
          estEhpPct,
          alreadyEquippedElsewhere,
        });
      }
    } catch {
      warnings.push(`Offline unique probe skipped on slot '${eq.slot}'.`);
    }
  }

  pending.sort(
    (a, b) =>
      b.estDpsPct + b.estEhpPct * 0.35 - (a.estDpsPct + a.estEhpPct * 0.35) ||
      a.name.localeCompare(b.name),
  );

  const out: ExtremeCandidateInput[] = [];
  const topPending = pending.slice(0, MAX_UNIQUE_LIVE_COW_EVALS);
  if (topPending.length === 0) {
    return { candidates: out, protectedSlotsSkipped, warnings };
  }
  const subzeroSpec = shadows.find((s) => s.name === "SHADOW_SUBZERO_RES");
  const bossSpec = shadows.find((s) => s.name === "SHADOW_BOSS");
  const shadowSubzeroBaseDps = await measureShadowBaselineDps(worker, subzeroSpec, options);
  const shadowBossBaseDps = await measureShadowBaselineDps(worker, bossSpec, options);
  for (const cand of topPending) {
    if (!hasRemainingTime(options, 5)) {
      break;
    }
    const evaluated = await evaluatePendingUniqueCandidateLive({
      worker,
      p1,
      cand,
      subzeroSpec,
      shadowSubzeroBaseDps,
      bossSpec,
      shadowBossBaseDps,
      realm,
      options,
      warnings,
    });
    if (evaluated !== null) {
      out.push(evaluated);
    }
  }

  return { candidates: out, protectedSlotsSkipped, warnings };
}
