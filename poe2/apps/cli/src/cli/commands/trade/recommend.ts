// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  isRecord,
  isUnknownArray,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import { normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import {
  type EvaluatedCandidateItem,
  type LoadedTrade2MetaBundle,
  recommendForSlot,
  validateTrade2QueryStatIds,
} from "@pob4agents/market";
import {
  applyTradeFilters,
  buildBasicSecurableQuery,
  extractWeightedBodyFromPobQuery,
  filterDarknessConflictingTradeQuery,
  lockSecurableQuery,
} from "@pob4agents/market/pure";
import {
  TRADE2_LOCKED_STATUS,
  type Trade2QueryBody,
  type Trade2StatFilter,
  type Trade2StatGroup,
} from "@pob4agents/schema";
import { parseJsonOrFile } from "../../../assets/data_loader.js";
import { callDaemon, readDaemonState } from "../../../daemon/index.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { emitCommandOutput, escapeMdTableCell } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import { fetchLiveSlotRedTextGateWarning, isNoBuildError } from "../live_build.js";
import {
  collectRedactedTradeWarnings,
  createCliTrade2Session,
  isDaemonUnreachableError,
  mergeDeduplicatedWarnings,
  parseOptionalTrade2CurrencyFlag,
  parseTrade2RealmFlag,
  resolveCliCxPriceBook,
  resolveDefaultLeagueForRealm,
  sanitizeTradeErrorDetail,
} from "./helpers.js";
import { detectLiveDarknessTradeContext, type LiveDarknessTradeContext } from "./slot_query.js";
import { loadCliTrade2MetaBundle } from "./stats.js";

type RecommendForSlotResult = Awaited<ReturnType<typeof recommendForSlot>>;
type RecommendedListingRow = RecommendForSlotResult["results"][number];

const KEEP_STAT_FALLBACK_IDS: Readonly<Record<string, readonly string[]>> = {
  "pseudo.pseudo_total_fire_resistance": ["explicit.stat_3372524247"],
  "pseudo.pseudo_total_cold_resistance": ["explicit.stat_4220027924"],
  "pseudo.pseudo_total_lightning_resistance": ["explicit.stat_1671376347"],
  "pseudo.pseudo_total_strength": ["explicit.stat_4080418644"],
  "pseudo.pseudo_total_dexterity": ["explicit.stat_3261801346"],
  "pseudo.pseudo_total_intelligence": ["explicit.stat_328541901"],
  "explicit.stat_3981240776": ["explicit.stat_2704225257"],
};

type RecommendMetaBundleSubset = Pick<
  LoadedTrade2MetaBundle,
  "source" | "statCatalog" | "statTextById" | "intlStatTextById"
>;

function isStatIdInBundle(id: string, bundle: RecommendMetaBundleSubset): boolean {
  const trimmed = id.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (
    bundle.statCatalog.byId.has(trimmed) ||
    bundle.statTextById.has(trimmed) ||
    bundle.intlStatTextById.has(trimmed)
  ) {
    return true;
  }
  const pipeIdx = trimmed.indexOf("|");
  if (pipeIdx > 0) {
    const baseId = trimmed.slice(0, pipeIdx);
    return (
      bundle.statCatalog.byId.has(baseId) ||
      bundle.statTextById.has(baseId) ||
      bundle.intlStatTextById.has(baseId)
    );
  }
  return false;
}

/**
 * Validate `keeps` (`and` constraints) and generated stat IDs against the active live/cache
 * Trade2 stat catalog. Never submits invalid/fake stat IDs online; preserves offline fixtures.
 */
export function sanitizeRecommendQueryKeeps(
  queryBody: Trade2QueryBody,
  weightedPlan: WeightedPlanSummary | undefined,
  bundle: RecommendMetaBundleSubset | null,
): {
  readonly query: Trade2QueryBody;
  readonly weightedPlan: WeightedPlanSummary | undefined;
  readonly warnings: readonly string[];
} {
  const locked = lockSecurableQuery(queryBody);
  if (bundle === null || (bundle.source !== "live" && bundle.source !== "cache")) {
    return { query: locked, weightedPlan, warnings: [] };
  }
  const warnings: string[] = [];
  const mappedIds = new Map<string, string>();
  const droppedIds = new Set<string>();
  const nextStats: Trade2StatGroup[] = [];

  for (const grp of locked.query.stats ?? []) {
    if (grp.disabled === true || grp.type !== "and") {
      nextStats.push(grp);
      continue;
    }
    const keptFilters: Trade2StatFilter[] = [];
    const seenIds = new Set<string>();
    for (const f of grp.filters) {
      if (f.disabled === true || isStatIdInBundle(f.id, bundle)) {
        if (!seenIds.has(f.id)) {
          seenIds.add(f.id);
          keptFilters.push(f);
        }
        continue;
      }
      const candidates = KEEP_STAT_FALLBACK_IDS[f.id] ?? [];
      const fallbackId = candidates.find((cid) => isStatIdInBundle(cid, bundle));
      if (fallbackId !== undefined) {
        mappedIds.set(f.id, fallbackId);
        warnings.push(
          `[keeps-guard] Mapped missing keep stat '${f.id}' to active ${bundle.source} catalog stat '${fallbackId}'.`,
        );
        if (!seenIds.has(fallbackId)) {
          seenIds.add(fallbackId);
          keptFilters.push({ ...f, id: fallbackId });
        }
      } else {
        droppedIds.add(f.id);
        warnings.push(
          `[keeps-guard] Skipped unknown keep stat '${f.id}' absent from ${bundle.source} Trade2 stat catalog.`,
        );
      }
    }
    if (keptFilters.length > 0) {
      nextStats.push({ ...grp, filters: keptFilters });
    }
  }

  const mappedQuery = lockSecurableQuery({
    ...locked,
    query: { ...locked.query, stats: nextStats },
  });
  const validated = validateTrade2QueryStatIds(mappedQuery, bundle, "skip");
  warnings.push(...validated.warnings);

  let nextPlan = weightedPlan;
  if (weightedPlan !== undefined && (mappedIds.size > 0 || droppedIds.size > 0)) {
    const nextKeeps: Record<string, unknown>[] = [];
    for (const k of weightedPlan.keeps) {
      const id = readStringOr(k, "id").trim();
      if (droppedIds.has(id)) {
        continue;
      }
      const remapped = mappedIds.get(id);
      nextKeeps.push(remapped !== undefined ? { ...k, id: remapped } : k);
    }
    nextPlan = { ...weightedPlan, keeps: nextKeeps };
  }
  return { query: validated.sanitizedQuery, weightedPlan: nextPlan, warnings };
}

function formatCandidateItemLabel(row: RecommendedListingRow): string {
  const name = row.name.trim();
  const base = row.baseType.trim();
  let label =
    name.length > 0 && base.length > 0 && name !== base && !name.endsWith(base)
      ? `${name} (${base})`
      : name || base || row.id;
  if (row.corrupted) {
    label = `${label} [corrupted]`;
  }
  return escapeMdTableCell(label);
}

function formatCandidatePrice(row: RecommendedListingRow): string {
  if (row.priceAmount === null) {
    return "N/A";
  }
  const currency = row.priceCurrency.trim() || "exalted";
  const base = `${row.priceAmount} ${currency}`;
  if (row.priceEx !== null && currency !== "exalted") {
    return escapeMdTableCell(`${base} (~${row.priceEx} ex)`);
  }
  return escapeMdTableCell(base);
}

function formatSignedPct(val: number | null): string {
  if (val === null || !Number.isFinite(val)) {
    return "N/A";
  }
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(1)}%`;
}

function formatSignedScore(val: number): string {
  if (!Number.isFinite(val)) {
    return "N/A";
  }
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(3)}`;
}

function formatListingEmotionTag(row: RecommendedListingRow): string {
  const ec = row.emotionConflict;
  if (ec === undefined) {
    return "";
  }
  if (ec.kind === "darkness_rage_conflict") {
    return " [Darkness Conflict]";
  }
  const reqStr = ec.requiredStr ?? 200;
  return ` [Rage@Str>=${reqStr}]`;
}

interface WeightedPlanSummary {
  readonly branch: string;
  readonly branchReason: string;
  readonly minWeight: number | null;
  readonly keeps: readonly Record<string, unknown>[];
  readonly otherBases: readonly Record<string, unknown>[];
}

function parseWeightedPlanSummary(raw: unknown): WeightedPlanSummary | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const branch = readStringOr(raw, "branch").trim();
  if (branch.length === 0) {
    return undefined;
  }
  const keeps = isUnknownArray(raw.keeps) ? raw.keeps.filter(isRecord) : [];
  const otherBases = isUnknownArray(raw.otherBases) ? raw.otherBases.filter(isRecord) : [];
  return {
    branch,
    branchReason: readStringOr(raw, "branchReason").trim(),
    minWeight: readOptionalNumber(raw, "minWeight") ?? null,
    keeps,
    otherBases,
  };
}

function renderTradeRecommendMarkdown(
  rec: RecommendForSlotResult,
  safeWarnings: readonly string[],
  queriedAt: string,
  weightedPlan?: WeightedPlanSummary | undefined,
): string {
  const evalSuffix = rec.tier === "L1" && !rec.luaEvaluated ? " (Lua eval not run)" : "";
  const lines: string[] = [
    `### PoE2 Trade2 Upgrades — ${rec.slot} (${rec.tier} | realm=${rec.realm} | authTier=${rec.authTier})`,
    `- Total: ${rec.total ?? "N/A"} | Evaluated: ${rec.evaluated}${evalSuffix} | Upgrades: ${rec.upgrades}`,
    `- URL: ${rec.searchUrl ?? rec.tradeUrl}`,
    `- Strict Link (gzip): ${rec.strictTradeUrl}`,
    `- Relaxed Link (gzip): ${rec.relaxedTradeUrl}`,
    `- Snapshot: ${queriedAt} (live point-in-time; do not cache or reuse)`,
  ];
  if (weightedPlan !== undefined) {
    const keepCount = weightedPlan.keeps.length;
    const baseNames = weightedPlan.otherBases
      .map((b) => readStringOr(b, "name").trim())
      .filter((n) => n.length > 0)
      .slice(0, 3);
    lines.push(
      `- Weighted Kernel: branch=\`${weightedPlan.branch}\` (${weightedPlan.branchReason || "auto"}) | minWeight=${weightedPlan.minWeight ?? "auto"} | keeps=${keepCount}${baseNames.length > 0 ? ` | otherBases=${baseNames.join(", ")}` : ""}`,
    );
  }
  for (const w of safeWarnings) {
    lines.push(`- [warning] ${w}`);
  }

  if (rec.results.length > 0) {
    if (!rec.luaEvaluated) {
      lines.push(
        "- Note: Lua DPS/EHP evaluation was not run; listings below are unverified search hits, not confirmed upgrades.",
      );
      lines.push(
        "",
        "| # | Item | Price | DPS Δ | EHP Δ | Status |",
        "| --- | --- | --- | --- | --- | --- |",
      );
      for (const row of rec.results) {
        const tag = escapeMdTableCell(formatListingEmotionTag(row));
        lines.push(
          `| ${row.rank} | ${formatCandidateItemLabel(row)} | ${formatCandidatePrice(row)} | N/A | N/A | unverified${tag} |`,
        );
      }
    } else {
      lines.push(
        "",
        "| # | Item | Price | DPS Δ | EHP Δ | Score Δ | Status |",
        "| --- | --- | --- | --- | --- | --- | --- |",
      );
      for (const row of rec.results) {
        const status = !row.valid ? "invalid" : row.scoreDelta > 0 ? "upgrade" : "no-upgrade";
        const tag = escapeMdTableCell(formatListingEmotionTag(row));
        lines.push(
          `| ${row.rank} | ${formatCandidateItemLabel(row)} | ${formatCandidatePrice(row)} | ${formatSignedPct(row.dpsPct)} | ${formatSignedPct(row.ehpPct)} | ${formatSignedScore(row.scoreDelta)} | ${status}${tag} |`,
        );
      }
    }
  } else if (rec.tier === "L0") {
    lines.push(
      "- No live listings fetched (L0 shortlink mode; open the Trade2 URL above to browse).",
    );
  } else if (!rec.luaEvaluated) {
    lines.push("- No candidate listings evaluated (Lua DPS/EHP evaluation was not run).");
  } else {
    lines.push(`- No valid upgrade candidates found among ${rec.evaluated} evaluated listing(s).`);
  }

  return lines.join("\n");
}

interface ResolvedRecommendQuery {
  readonly baseQuery: Trade2QueryBody;
  readonly filters: readonly unknown[];
  readonly daemonAvailable: boolean;
  readonly weightedPlan?: WeightedPlanSummary | undefined;
  readonly warnings: readonly string[];
}

async function resolveRecommendBaseQuery(
  ctx: CliCommandContext,
  options: {
    readonly queryRaw: string | undefined;
    readonly canonSlot: string;
    readonly league: string;
    readonly statName: string | undefined;
    readonly ehpWeight: number;
    readonly target: string;
    readonly explicitTarget: string | undefined;
  },
): Promise<ResolvedRecommendQuery> {
  if (options.queryRaw !== undefined) {
    const baseQuery = lockSecurableQuery(parseJsonOrFile(options.queryRaw, ctx.cwd));
    const daemonAvailable = readDaemonState(ctx.runtimeDir) !== null;
    return {
      baseQuery,
      filters: [],
      daemonAvailable,
      warnings: daemonAvailable
        ? []
        : [
            "PoB2 daemon is not running; Lua DPS/EHP evaluation (trade_eval_items) will be skipped.",
          ],
    };
  }
  if (readDaemonState(ctx.runtimeDir) === null) {
    if (options.explicitTarget !== undefined) {
      throw new AppError(
        "POE2-DAEMON-ERROR",
        "DaemonError",
        `PoB2 daemon is not running; cannot query build slot '${options.target}' for trade recommend.`,
        {
          exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
          hint: `Run 'pob2 load <source> --target ${options.target}' first, or omit --target for an offline category-only search.`,
        },
      );
    }
    return {
      baseQuery: buildBasicSecurableQuery({ slot: options.canonSlot }),
      filters: [],
      daemonAvailable: false,
      warnings: [
        "PoB2 daemon is not running; used category-only search without build stat weights and skipped Lua DPS/EHP evaluation.",
      ],
    };
  }
  try {
    const gen = await callDaemon(
      "rpc",
      {
        target: options.target,
        method: "trade_generate_query",
        params: {
          slotName: options.canonSlot,
          league: options.league,
          stat: options.statName,
          ehpWeight: options.ehpWeight,
          weightedKernel: true,
        },
        timeoutMs: 120_000,
        ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      },
      {
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
        autoStart: false,
        timeoutMs: 120_000,
      },
    );
    const luaErr = readStringOr(gen, "error").trim();
    if (luaErr.length > 0) {
      throw new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        `trade_generate_query failed for slot '${options.canonSlot}': ${sanitizeTradeErrorDetail(luaErr)}`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    const qJson = readStringOr(gen, "queryJson");
    if (qJson.length === 0) {
      throw new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        `Daemon returned empty trade_generate_query for slot '${options.canonSlot}'.`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    const parsedQuery: unknown = JSON.parse(qJson);
    const rawFilters = isUnknownArray(gen.filters) ? gen.filters.slice(0, 35) : [];
    const weightedPlan = parseWeightedPlanSummary(gen.weightedPlan);
    const kernelMinWeight = weightedPlan?.minWeight ?? readOptionalNumber(gen, "minWeight");
    return {
      baseQuery: extractWeightedBodyFromPobQuery(parsedQuery, {
        maxFilters: 35,
        ...(kernelMinWeight !== undefined && kernelMinWeight !== null && kernelMinWeight > 0
          ? { minWeight: kernelMinWeight }
          : {}),
      }),
      filters: rawFilters,
      daemonAvailable: true,
      ...(weightedPlan !== undefined ? { weightedPlan } : {}),
      warnings: [],
    };
  } catch (err) {
    if (options.explicitTarget !== undefined && isNoBuildError(err)) {
      throw err;
    }
    if (options.explicitTarget === undefined && isDaemonUnreachableError(err)) {
      const detail = sanitizeTradeErrorDetail(err);
      return {
        baseQuery: buildBasicSecurableQuery({ slot: options.canonSlot }),
        filters: [],
        daemonAvailable: false,
        warnings: [
          `PoB2 daemon unreachable (${detail}); used category-only search without build stat weights and skipped Lua DPS/EHP evaluation.`,
        ],
      };
    }
    throw err;
  }
}

export async function handleTradeRecommend(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--include-rage"],
      strings: [
        "--slot",
        "--realm",
        "--league",
        "--stat",
        "--ehp-weight",
        "--budget",
        "--currency",
        "--fetch",
        "--limit",
        "--query",
        "--target",
        "--meta-dir",
      ],
    },
    "trade recommend",
  );
  const session = createCliTrade2Session(ctx);
  const rawSlot = parsed.strings.get("--slot");
  if (rawSlot === undefined || rawSlot.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "trade recommend requires --slot <SLOT>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const canonSlot = normalizePoe2EquipmentSlot(rawSlot, { command: "trade recommend" });
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(
    ctx,
    realm,
    parsed.strings.get("--league"),
    parsed.strings.get("--meta-dir"),
  );
  const currency = parseOptionalTrade2CurrencyFlag(parsed.strings.get("--currency"));
  const budget = parseFloatFlag(parsed.strings.get("--budget"), "--budget", { min: 0.01 });
  const statName = parsed.strings.get("--stat");
  const ehpWeight =
    parseFloatFlag(parsed.strings.get("--ehp-weight"), "--ehp-weight", {
      min: 0,
      fallback: 0.5,
    }) ?? 0.5;
  const fetchLimit =
    parseIntFlag(parsed.strings.get("--fetch"), "--fetch", { min: 1, max: 50, fallback: 20 }) ?? 20;
  const limit =
    parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 20, fallback: 5 }) ?? 5;
  const explicitTarget = parsed.strings.get("--target");
  const target = resolveTargetSlot(explicitTarget, ctx.env);
  const includeRage = parsed.booleans.get("--include-rage") === true;

  const resolved = await resolveRecommendBaseQuery(ctx, {
    queryRaw: parsed.strings.get("--query"),
    canonSlot,
    league,
    statName,
    ehpWeight,
    target,
    explicitTarget,
  });
  const daemonAvailable = resolved.daemonAvailable;
  const darknessCtx: LiveDarknessTradeContext = daemonAvailable
    ? await detectLiveDarknessTradeContext(ctx, target)
    : { active: false, currentStr: null };
  const guardedQuery = darknessCtx.active
    ? filterDarknessConflictingTradeQuery(resolved.baseQuery, resolved.filters, { includeRage })
    : { query: resolved.baseQuery, warnings: [] };
  let baseQuery = guardedQuery.query;
  let effectiveWeightedPlan = resolved.weightedPlan;
  const preWarnings = [...resolved.warnings, ...guardedQuery.warnings];

  const hasStatFilters = (baseQuery.query.stats ?? []).some((g) => g.filters.length > 0);
  if (hasStatFilters) {
    let metaBundle: LoadedTrade2MetaBundle | null = null;
    try {
      metaBundle = await loadCliTrade2MetaBundle(
        ctx,
        session,
        realm,
        parsed.strings.get("--meta-dir"),
      );
    } catch {
      metaBundle = null;
    }
    const sanitized = sanitizeRecommendQueryKeeps(baseQuery, effectiveWeightedPlan, metaBundle);
    baseQuery = sanitized.query;
    effectiveWeightedPlan = sanitized.weightedPlan;
    preWarnings.push(...sanitized.warnings);
  }

  const finalQuery = applyTradeFilters(baseQuery, { budget, currency });
  const evaluateItems = daemonAvailable
    ? async (
        items: ReadonlyArray<{ readonly id: string; readonly itemText: string }>,
      ): Promise<readonly EvaluatedCandidateItem[]> => {
        const res = await callDaemon(
          "rpc",
          {
            target,
            method: "trade_eval_items",
            params: { slotName: canonSlot, stat: statName, ehpWeight, items },
            timeoutMs: 120_000,
          },
          {
            runtimeDir: ctx.runtimeDir,
            env: ctx.env,
            platform: ctx.options.platform,
            autoStart: false,
            timeoutMs: 120_000,
          },
        );
        const rows = Array.isArray(res.results) ? res.results : [];
        return rows.map((r, idx): EvaluatedCandidateItem => {
          const rec = isRecord(r) ? r : {};
          return {
            id: readStringOr(rec, "id") || items[idx]?.id || String(idx),
            valid: rec.valid === true,
            reason: readStringOr(rec, "reason"),
            scoreDelta: readOptionalNumber(rec, "scoreDelta") ?? 0,
            dpsPct: readOptionalNumber(rec, "dpsPct") ?? null,
            ehpPct: readOptionalNumber(rec, "ehpPct") ?? null,
          };
        });
      }
    : undefined;

  const priceBook = await resolveCliCxPriceBook(ctx, league, realm);
  const rec = await recommendForSlot({
    slot: canonSlot,
    realm,
    league,
    queryBody: finalQuery,
    fetchLimit,
    limit,
    offline: session.offline,
    priceBook,
    client: session.client,
    ...(darknessCtx.active
      ? {
          darknessGuardrail: {
            active: true,
            includeRage,
            currentStr: darknessCtx.currentStr,
          },
        }
      : {}),
    ...(evaluateItems !== undefined ? { evaluateItems } : {}),
  });
  const redTextGateWarning = await fetchLiveSlotRedTextGateWarning(ctx, target);
  const safeWarnings = mergeDeduplicatedWarnings(
    collectRedactedTradeWarnings(session, [...preWarnings, ...rec.warnings], {
      authFallback: rec.authFallback,
      degradedReason: rec.degradedReason,
    }),
    redTextGateWarning !== null ? [redTextGateWarning] : undefined,
  );
  const payload = {
    ...rec,
    ...(effectiveWeightedPlan !== undefined ? { weightedPlan: effectiveWeightedPlan } : {}),
    cxSource: priceBook.sourceSummary,
    statusOption: TRADE2_LOCKED_STATUS,
    warnings: safeWarnings,
  };
  const queriedAt = new Date().toISOString();
  const md = renderTradeRecommendMarkdown(rec, safeWarnings, queriedAt, effectiveWeightedPlan);
  return emitCommandOutput(ctx, payload, md);
}
