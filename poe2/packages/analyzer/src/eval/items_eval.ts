// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type BridgeTransport,
  EXIT_CODES,
  GAME_ID,
  readStringOr,
} from "@pob4agents/core";
import type { ModPoolEngine } from "@pob4agents/craft";
import { normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import {
  BuildTransaction,
  captureDigest,
  type EngineMethodParams,
  restoreSnapshot,
  takeSnapshot,
} from "@pob4agents/lua-bridge";
import { attachVersionStamp, type VersionStampMeta } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  fetchBuildInfoOrEmpty,
  pctDelta,
  readFiniteNumber,
  readInteger,
  readRecord,
  readRecordArray,
  roundTo,
  workerStampOptions,
} from "../worker_adapter.js";
import {
  type AffixLockStatus,
  type AffixMetadataHint,
  type AffixSacrificeSide,
  enrichItemAblationSacrifice,
  type ItemSacrificeAnalysis,
} from "./items_sacrifice.js";

// ============================================================================
// `item db` Unique Slot Ranker (`unique_rank_kernel.lua`)
// ============================================================================

export interface RankUniquesOptions {
  readonly slot: string;
  readonly stat?: string | undefined;
  readonly search?: string | undefined;
  readonly top?: number | undefined;
  readonly evalSanctified?: boolean | undefined;
  readonly includeRaw?: boolean | undefined;
  readonly maxScan?: number | undefined;
}

export interface RankUniquesResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly slot: string;
  readonly stat: string;
  readonly search?: string | undefined;
  readonly baseStat: number;
  readonly baseDps: number;
  readonly baseEhp: number;
  readonly scannedCount: number;
  readonly results: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly elapsedMs: number;
}

export async function rankUniquesForBuild(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: RankUniquesOptions,
): Promise<RankUniquesResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const canonSlot = normalizePoe2EquipmentSlot(options.slot, { command: "item db" });
  const top = Math.max(1, Math.min(Math.trunc(options.top ?? 15), 50));
  const maxScan =
    options.maxScan !== undefined && Number.isFinite(options.maxScan) && options.maxScan > 0
      ? Math.max(top, Math.trunc(options.maxScan))
      : undefined;
  const evalSanctified = options.evalSanctified ?? true;

  const stat = options.stat?.trim() ?? "";
  const search = options.search?.trim() ?? "";
  const rpcParams: EngineMethodParams["rank_uniques_slot"] = {
    slot: canonSlot,
    top,
    evalSanctified,
    ...(options.includeRaw === true ? { includeRaw: true } : {}),
    ...(maxScan !== undefined ? { maxScan } : {}),
    ...(stat.length > 0 ? { stat } : {}),
    ...(search.length > 0 ? { search } : {}),
  };

  const res = await worker.call("rank_uniques_slot", rpcParams, 60_000);
  const info = await fetchBuildInfoOrEmpty(worker);

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      slot: readStringOr(res, "slot") || canonSlot,
      stat: readStringOr(res, "stat") || options.stat || "CombinedDPS",
      ...(search.length > 0 ? { search } : {}),
      baseStat: readFiniteNumber(res, "baseStat", 0),
      baseDps: readFiniteNumber(res, "baseDps", 0),
      baseEhp: readFiniteNumber(res, "baseEhp", 0),
      scannedCount: readInteger(res, "scannedCount", 0),
      results: readRecordArray(res, "results"),
      elapsedMs: readFiniteNumber(res, "elapsedMs", 0),
    },
    workerStampOptions(worker, info),
  );
}

// ============================================================================
// #37 `item inspect --ablate`: Single-Batch Marginal Affix Ablation
// ============================================================================

const IMPLICITS_RE = /^Implicits:\s*(\d+)\s*$/i;
const RUNE_HEADER_RE = /^Rune:\s*(.+?)\s*$/i;
const RUNE_MOD_TAG_RE = /\{rune\}/i;
const META_HEADER_RE =
  /^(?:Rarity:|Item Class:|Unique ID:|Item Level:|Quality:|Sockets:|Rune:|LevelReq:|Implicits:|Variant:|Selected |Has Alt |League:|Radius:|Limited to:|Armour:|Evasion:|Energy Shield:|Ward:|Runic Ward:|Block Chance:|Physical Damage:|Elemental Damage:|Chaos Damage:|Critical Hit Chance:|Attacks per Second:|Requirements:|Str:|Dex:|Int:|Level:|--------$|Corrupted$|Mirrored$|Sanctified$)/i;

export interface AblationVariantSpec {
  readonly lineIndex: number;
  readonly lineText: string;
  readonly section: "implicit" | "explicit";
  readonly ablatedRaw: string;
  readonly warning?: string | undefined;
}

export interface AffixAblationRow {
  readonly rank: number;
  readonly lineIndex: number;
  readonly section: "implicit" | "explicit";
  readonly affixLine: string;
  readonly marginalDps: number;
  readonly marginalDpsPct: number;
  readonly marginalEhp: number;
  readonly marginalEhpPct: number;
  readonly marginalLife: number;
  readonly marginalSpirit: number;
  readonly marginalMana: number;
  readonly marginalManaRegen: number;
  readonly isLoadBearing: boolean;
  readonly affixSide?: AffixSacrificeSide | undefined;
  readonly lockStatus?: AffixLockStatus | undefined;
  readonly requiredLevel?: number | undefined;
  readonly sacrificeRank?: number | undefined;
}

export interface AblateItemAffixesOptions {
  readonly slot: string;
  readonly rawItemText?: string | undefined;
  readonly includeImplicits?: boolean | undefined;
  readonly craftEngine?: ModPoolEngine | undefined;
  readonly affixHints?: readonly AffixMetadataHint[] | undefined;
}

export interface AblateItemAffixesResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly slot: string;
  readonly itemName: string;
  readonly itemNameZh?: string | undefined;
  readonly evaluationMode: "trade_eval_batch" | "cow_single_batch";
  readonly baselineDps: number;
  readonly baselineEhp: number;
  readonly baselineLife: number;
  readonly baselineSpirit: number;
  readonly baselineMana: number;
  readonly baselineManaRegen: number;
  readonly affixCount: number;
  readonly ablations: readonly AffixAblationRow[];
  readonly sacrificeAnalysis?: ItemSacrificeAnalysis | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export function generateItemAblationVariants(
  rawText: string,
  includeImplicits = true,
): readonly AblationVariantSpec[] {
  const lines = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let implicitsIdx = -1;
  let implicitsCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    const m = IMPLICITS_RE.exec(trimmed);
    if (m?.[1] !== undefined) {
      implicitsIdx = i;
      implicitsCount = Number.parseInt(m[1], 10);
      break;
    }
  }

  let startIdx = 0;
  if (implicitsIdx >= 0) {
    startIdx = implicitsIdx + 1;
  } else {
    // Skip name/base header lines before modifiers.
    for (let i = 0; i < lines.length; i += 1) {
      if ((lines[i] ?? "").trim().startsWith("Rarity:")) {
        startIdx = Math.min(lines.length, i + 3);
        break;
      }
    }
  }

  const runeHeaderIndices: number[] = [];
  const uniqueRuneNames = new Set<string>();
  const headerBound = implicitsIdx >= 0 ? implicitsIdx : startIdx;
  for (let i = 0; i < headerBound; i += 1) {
    const rm = RUNE_HEADER_RE.exec((lines[i] ?? "").trim());
    if (rm?.[1] !== undefined && rm[1].trim().toLowerCase() !== "none") {
      runeHeaderIndices.push(i);
      uniqueRuneNames.add(rm[1].trim().toLowerCase());
    }
  }

  const runeModIndices: number[] = [];
  for (let i = startIdx; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.length === 0 || META_HEADER_RE.test(trimmed)) {
      continue;
    }
    if (RUNE_MOD_TAG_RE.test(trimmed)) {
      runeModIndices.push(i);
    }
  }
  const runeModOrdByIndex = new Map<number, number>(
    runeModIndices.map((lineIdx, ord) => [lineIdx, ord]),
  );

  const variants: AblationVariantSpec[] = [];
  for (let i = startIdx; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || META_HEADER_RE.test(trimmed)) {
      continue;
    }
    const isImplicit = implicitsIdx >= 0 && i > implicitsIdx && i <= implicitsIdx + implicitsCount;
    if (isImplicit && !includeImplicits) {
      continue;
    }

    const cloned = [...lines];
    if (isImplicit && implicitsIdx >= 0) {
      cloned[implicitsIdx] = `Implicits: ${Math.max(0, implicitsCount - 1)}`;
    }

    const deleteIndices: number[] = [i];
    let warning: string | undefined;
    const runeOrd = runeModOrdByIndex.get(i);
    if (runeOrd !== undefined && runeHeaderIndices.length > 0 && runeModIndices.length > 0) {
      if (runeHeaderIndices.length === 1) {
        const onlyHeaderIdx = runeHeaderIndices[0];
        if (onlyHeaderIdx !== undefined && onlyHeaderIdx !== i) {
          deleteIndices.push(onlyHeaderIdx);
        }
      } else if (uniqueRuneNames.size === 1) {
        // All Rune: headers on this item belong to the same single rune type (e.g. 2x/4x Greater
        // Iron Rune merged into combined primary + Bonded {enchant}{rune} lines). Remove all
        // matching Rune: headers even when header count happens to equal mod-line count, so PoB2
        // does not call UpdateRunes() and regenerate the ablated line while preserving siblings.
        for (const hdrIdx of runeHeaderIndices) {
          if (hdrIdx !== i) {
            deleteIndices.push(hdrIdx);
          }
        }
      } else if (runeHeaderIndices.length === runeModIndices.length) {
        const matchedHeaderIdx = runeHeaderIndices[runeOrd];
        if (matchedHeaderIdx !== undefined && matchedHeaderIdx !== i) {
          deleteIndices.push(matchedHeaderIdx);
        }
      } else {
        // Multi-header non-1:1 distinct-rune mapping (e.g. Rune A + Rune B with 3 {rune} lines):
        // do not guess and delete a wrong Rune: header; keep headers intact and warn clearly.
        warning = `Skipped removing Rune: header for '${trimmed}' because ${runeHeaderIndices.length} Rune headers do not map 1:1 to ${runeModIndices.length} {rune} mod lines; PoB2 may regenerate rune stats during ablation.`;
      }
    }

    deleteIndices.sort((a, b) => b - a);
    for (const delIdx of deleteIndices) {
      cloned.splice(delIdx, 1);
    }

    variants.push({
      lineIndex: i,
      lineText: trimmed,
      section: isImplicit ? "implicit" : "explicit",
      ablatedRaw: cloned.join("\n"),
      ...(warning !== undefined ? { warning } : {}),
    });
  }
  return variants;
}

async function resolveTargetSlotItemRaw(
  worker: AnalyzerWorker,
  canonSlot: string,
  explicitRaw?: string,
): Promise<{
  readonly itemName: string;
  readonly itemNameZh?: string | undefined;
  readonly rawText: string;
}> {
  if (explicitRaw !== undefined && explicitRaw.trim().length > 0) {
    const firstNonHeader = explicitRaw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith("Rarity:") && !l.startsWith("Item Class:"));
    return { itemName: firstNonHeader ?? canonSlot, rawText: explicitRaw };
  }

  const listing = await worker.call("list_items", {});
  const slots = readRecordArray(listing, "slots");
  const items = readRecordArray(listing, "items");
  const slotObj = slots.find(
    (s) => readStringOr(s, "name").toLowerCase() === canonSlot.toLowerCase(),
  );
  const selId =
    slotObj !== undefined
      ? readInteger(slotObj, "selItemId", 0) ||
        readInteger(slotObj, "selectedId", 0) ||
        readInteger(slotObj, "itemId", 0)
      : 0;
  if (selId <= 0) {
    throw new AppError(
      "POE2-INVALID-SLOT",
      "InvalidSlot",
      `Slot '${canonSlot}' has no equipped item to ablate.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const meta = items.find((it) => readInteger(it, "id", 0) === selId);
  let rawText = meta !== undefined ? readStringOr(meta, "raw") : "";
  if (rawText.length === 0) {
    const rawRes = await worker.call("item_raw", { id: selId });
    rawText = readStringOr(rawRes, "raw");
  }
  if (rawText.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-SLOT",
      "InvalidSlot",
      `Equipped item #${selId} in '${canonSlot}' returned empty raw text.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const itemName =
    (meta !== undefined ? readStringOr(meta, "name") || readStringOr(meta, "baseName") : "") ||
    `Item #${selId}`;
  const itemNameZh =
    meta !== undefined
      ? readStringOr(meta, "nameZh").trim() || readStringOr(meta, "baseNameZh").trim() || undefined
      : undefined;
  return { itemName, ...(itemNameZh !== undefined ? { itemNameZh } : {}), rawText };
}

interface AblationBaselineContext {
  readonly baselineDps: number;
  readonly baselineEhp: number;
  readonly baselineLife: number;
  readonly baselineSpirit: number;
  readonly baselineMana: number;
  readonly baselineManaRegen: number;
  readonly isMomOrManaPrimary: boolean;
}

function isAblationRowLoadBearing(
  ctx: AblationBaselineContext,
  mDpsPct: number,
  mEhpPct: number,
  mSpirit: number,
  mMana: number,
  mManaRegen: number,
): boolean {
  return (
    Math.abs(mDpsPct) >= 5 ||
    Math.abs(mEhpPct) >= 5 ||
    Math.abs(mSpirit) >= 15 ||
    (ctx.isMomOrManaPrimary &&
      (Math.abs(mMana) >= Math.max(120, ctx.baselineMana * 0.05) ||
        (ctx.baselineManaRegen >= 20 && Math.abs(mManaRegen) >= ctx.baselineManaRegen * 0.08)))
  );
}

async function tryAblateViaTradeEvalBatch(
  worker: AnalyzerWorker,
  canonSlot: string,
  variants: readonly AblationVariantSpec[],
  ctx: AblationBaselineContext,
): Promise<Array<Omit<AffixAblationRow, "rank">> | null> {
  if (variants.length > 50) {
    return null;
  }
  try {
    const batchItems = variants.map((v, i) => ({ id: `ablate_${i}`, itemText: v.ablatedRaw }));
    const batchRes = await worker.call("trade_eval_items", {
      slotName: canonSlot,
      items: batchItems,
    });
    const resRows = readRecordArray(batchRes, "results");
    if (resRows.length !== variants.length || !resRows.every((r) => r.valid === true)) {
      return null;
    }
    const rows: Array<Omit<AffixAblationRow, "rank">> = [];
    for (let i = 0; i < variants.length; i += 1) {
      const v = variants[i];
      const r = resRows[i];
      if (v === undefined || r === undefined) continue;
      const marginalDpsPct = roundTo(-readFiniteNumber(r, "dpsPct", 0), 2);
      const marginalEhpPct = roundTo(-readFiniteNumber(r, "ehpPct", 0), 2);
      const marginalDps = roundTo((ctx.baselineDps * marginalDpsPct) / 100, 2);
      const marginalEhp = roundTo((ctx.baselineEhp * marginalEhpPct) / 100, 2);
      const marginalLife = roundTo(-readFiniteNumber(r, "lifeDelta", 0), 2);
      const marginalSpirit = roundTo(-readFiniteNumber(r, "spiritDelta", 0), 2);
      const marginalMana = roundTo(-readFiniteNumber(r, "manaDelta", 0), 2);
      const marginalManaRegen = roundTo(-readFiniteNumber(r, "manaRegenDelta", 0), 2);
      rows.push({
        lineIndex: v.lineIndex,
        section: v.section,
        affixLine: v.lineText,
        marginalDps,
        marginalDpsPct,
        marginalEhp,
        marginalEhpPct,
        marginalLife,
        marginalSpirit,
        marginalMana,
        marginalManaRegen,
        isLoadBearing: isAblationRowLoadBearing(
          ctx,
          marginalDpsPct,
          marginalEhpPct,
          marginalSpirit,
          marginalMana,
          marginalManaRegen,
        ),
      });
    }
    return rows;
  } catch {
    return null;
  }
}

export async function ablateItemAffixes(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: AblateItemAffixesOptions,
): Promise<AblateItemAffixesResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const canonSlot = normalizePoe2EquipmentSlot(options.slot, { command: "item inspect --ablate" });
  const { itemName, itemNameZh, rawText } = await resolveTargetSlotItemRaw(
    worker,
    canonSlot,
    options.rawItemText,
  );
  const variants = generateItemAblationVariants(rawText, options.includeImplicits ?? true);

  const baseDigest = await captureDigest(worker);
  const baselineDps = typeof baseDigest.primaryDps === "number" ? baseDigest.primaryDps : 0;
  const baselineEhp = typeof baseDigest.totalEhp === "number" ? baseDigest.totalEhp : 0;
  const baselineLife = typeof baseDigest.life === "number" ? baseDigest.life : 0;
  const baselineSpirit = typeof baseDigest.spirit === "number" ? baseDigest.spirit : 0;
  const baselineMana = readFiniteNumber(baseDigest.stats, "Mana", 0);
  const baselineEs = readFiniteNumber(baseDigest.stats, "EnergyShield", 0);
  const baselineManaRegen = readFiniteNumber(baseDigest.stats, "ManaRegenRecovery", 0);
  const baselineSharedMom = readFiniteNumber(baseDigest.stats, "sharedMindOverMatter", 0);
  const baselineSplitMomAddon = Math.max(
    readFiniteNumber(baseDigest.stats, "PhysicalMindOverMatter", 0),
    readFiniteNumber(baseDigest.stats, "FireMindOverMatter", 0),
    readFiniteNumber(baseDigest.stats, "ColdMindOverMatter", 0),
    readFiniteNumber(baseDigest.stats, "LightningMindOverMatter", 0),
    readFiniteNumber(baseDigest.stats, "ChaosMindOverMatter", 0),
  );
  const baselineMomPct = Math.min(100, baselineSharedMom + baselineSplitMomAddon);
  const isMomOrManaPrimary =
    baselineMomPct > 0 ||
    (baselineMana >= 1500 && baselineMana >= Math.max(baselineLife, baselineEs) * 1.5);
  const baseCtx: AblationBaselineContext = {
    baselineDps,
    baselineEhp,
    baselineLife,
    baselineSpirit,
    baselineMana,
    baselineManaRegen,
    isMomOrManaPrimary,
  };

  if (variants.length === 0) {
    return attachVersionStamp(
      {
        ok: true as const,
        game: GAME_ID,
        slot: canonSlot,
        itemName,
        ...(itemNameZh !== undefined ? { itemNameZh } : {}),
        evaluationMode: "trade_eval_batch" as const,
        baselineDps: roundTo(baselineDps, 2),
        baselineEhp: roundTo(baselineEhp, 2),
        baselineLife: roundTo(baselineLife, 2),
        baselineSpirit: roundTo(baselineSpirit, 2),
        baselineMana: roundTo(baselineMana, 2),
        baselineManaRegen: roundTo(baselineManaRegen, 2),
        affixCount: 0,
        ablations: [],
      },
      workerStampOptions(worker, baseDigest.buildInfo),
    );
  }

  let evaluationMode: "trade_eval_batch" | "cow_single_batch" = "trade_eval_batch";
  let rows = await tryAblateViaTradeEvalBatch(worker, canonSlot, variants, baseCtx);

  // Fallback: single outer CoW snapshot evaluating all ablated variants in 1 transaction.
  if (rows === null) {
    evaluationMode = "cow_single_batch";
    rows = [];
    const tx = new BuildTransaction(worker, { scope: "ACTIVE_SETS", willCommit: false });
    await tx.begin(baseDigest);
    const snap = tx.base ?? (await takeSnapshot(worker, { baselineDigest: baseDigest }));
    try {
      for (let i = 0; i < variants.length; i += 1) {
        const v = variants[i];
        if (v === undefined) continue;
        if (i > 0) {
          await restoreSnapshot(worker, snap, { drop: false, rebuild: false });
        }
        await worker.call("add_item", { raw: v.ablatedRaw, slotName: canonSlot });
        const stRes = await worker.call("get_stats", {});
        const st = readRecord(stRes, "stats");
        const afterDps =
          readFiniteNumber(st, "FullDPS", 0) > 0
            ? readFiniteNumber(st, "FullDPS", 0)
            : readFiniteNumber(st, "CombinedDPS", readFiniteNumber(st, "TotalDPS", 0));
        const afterEhp = readFiniteNumber(st, "TotalEHP", 0);
        const afterLife = readFiniteNumber(st, "Life", 0);
        const afterSpirit = readFiniteNumber(st, "Spirit", 0);
        const afterMana = readFiniteNumber(st, "Mana", 0);
        const afterManaRegen = readFiniteNumber(st, "ManaRegenRecovery", 0);

        const marginalDps = roundTo(baselineDps - afterDps, 2);
        const marginalEhp = roundTo(baselineEhp - afterEhp, 2);
        const marginalLife = roundTo(baselineLife - afterLife, 2);
        const marginalSpirit = roundTo(baselineSpirit - afterSpirit, 2);
        const marginalMana = roundTo(baselineMana - afterMana, 2);
        const marginalManaRegen = roundTo(baselineManaRegen - afterManaRegen, 2);
        const marginalDpsPct = pctDelta(marginalDps, baselineDps, 2);
        const marginalEhpPct = pctDelta(marginalEhp, baselineEhp, 2);

        rows.push({
          lineIndex: v.lineIndex,
          section: v.section,
          affixLine: v.lineText,
          marginalDps,
          marginalDpsPct,
          marginalEhp,
          marginalEhpPct,
          marginalLife,
          marginalSpirit,
          marginalMana,
          marginalManaRegen,
          isLoadBearing: isAblationRowLoadBearing(
            baseCtx,
            marginalDpsPct,
            marginalEhpPct,
            marginalSpirit,
            marginalMana,
            marginalManaRegen,
          ),
        });
      }
    } finally {
      await tx.rollbackVerified(baseDigest);
    }
  }

  rows.sort(
    (a, b) =>
      Math.abs(b.marginalDpsPct) +
      Math.abs(b.marginalEhpPct) -
      (Math.abs(a.marginalDpsPct) + Math.abs(a.marginalEhpPct)),
  );
  const rankedRows = rows.map((row, idx) => ({ ...row, rank: idx + 1 }));
  const enriched = enrichItemAblationSacrifice(rawText, rankedRows, {
    craftEngine: options.craftEngine,
    affixHints: options.affixHints,
    isMomOrManaPrimary,
    baselineMana,
    baselineManaRegen,
  });
  const ablations: readonly AffixAblationRow[] = enriched.rows;
  const warnings = [
    ...new Set(variants.map((v) => v.warning).filter((w): w is string => w !== undefined)),
  ];

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      slot: canonSlot,
      itemName,
      ...(itemNameZh !== undefined ? { itemNameZh } : {}),
      evaluationMode,
      baselineDps: roundTo(baselineDps, 2),
      baselineEhp: roundTo(baselineEhp, 2),
      baselineLife: roundTo(baselineLife, 2),
      baselineSpirit: roundTo(baselineSpirit, 2),
      baselineMana: roundTo(baselineMana, 2),
      baselineManaRegen: roundTo(baselineManaRegen, 2),
      affixCount: ablations.length,
      ablations,
      sacrificeAnalysis: enriched.analysis,
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    workerStampOptions(worker, baseDigest.buildInfo),
  );
}
