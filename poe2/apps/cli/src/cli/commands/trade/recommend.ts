// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  isRecord,
  isUnknownArray,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import { normalizePoe2EquipmentSlot, SQUIRE_ANTI_PRUNING_ADVISORY } from "@pob4agents/game-data";
import {
  type EvaluatedCandidateItem,
  type LoadedTrade2MetaBundle,
  recommendForSlot,
} from "@pob4agents/market";
import {
  applyTradeFilters,
  buildBasicSecurableQuery,
  extractWeightedBodyFromPobQuery,
  filterDarknessConflictingTradeQuery,
  lockSecurableQuery,
} from "@pob4agents/market/pure";
import { TRADE2_LOCKED_STATUS, type Trade2QueryBody } from "@pob4agents/schema";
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
import {
  parseWeightedPlanSummary,
  reconcileWeightedPlanWithExecutedQuery,
  sanitizeRecommendQueryKeeps,
  validateRecommendUserQuery,
  type WeightedPlanSummary,
} from "./recommend_keeps.js";
import { detectLiveDarknessTradeContext, type LiveDarknessTradeContext } from "./slot_query.js";
import { loadCliTrade2MetaBundle } from "./stats.js";

type RecommendForSlotResult = Awaited<ReturnType<typeof recommendForSlot>>;
type RecommendedListingRow = RecommendForSlotResult["results"][number];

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

function renderTradeRecommendMarkdown(
  rec: RecommendForSlotResult,
  safeWarnings: readonly string[],
  queriedAt: string,
  weightedPlan?: WeightedPlanSummary | undefined,
): string {
  const isUnsimulatedL1 = rec.tier === "L1" && !rec.luaEvaluated;
  const evalSuffix = isUnsimulatedL1 ? " (Lua eval not run)" : "";
  const heading = isUnsimulatedL1
    ? `### PoE2 Trade2 搜索命中（未试穿） — ${rec.slot} (${rec.tier} | realm=${rec.realm} | authTier=${rec.authTier})`
    : `### PoE2 Trade2 Upgrades — ${rec.slot} (${rec.tier} | realm=${rec.realm} | authTier=${rec.authTier})`;
  const relaxedLine =
    rec.relaxedTradeUrl !== null
      ? `- Relaxed Link (gzip): ${rec.relaxedTradeUrl}`
      : "- Relaxed Link: withdrawn (hard load-bearing constraints could not be verified; use Strict Link above)";
  const lines: string[] = [
    heading,
    `- Total: ${rec.total ?? "N/A"} | Evaluated: ${rec.evaluated}${evalSuffix} | Upgrades: ${rec.upgrades}`,
    `- URL: ${rec.searchUrl ?? rec.tradeUrl}`,
    `- Strict Link (gzip): ${rec.strictTradeUrl}`,
    relaxedLine,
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
        "- Note: 以下候选项仅为「搜索命中（未试穿）」（未走 PoB2 Lua 引擎试穿实算），非已验证升级 / Lua DPS/EHP evaluation was not run; listings below are unverified search hits, not confirmed upgrades.",
      );
      lines.push(
        "",
        "| # | Item | Price | DPS Δ | EHP Δ | Status |",
        "| --- | --- | --- | --- | --- | --- |",
      );
      for (const row of rec.results) {
        const tag = escapeMdTableCell(formatListingEmotionTag(row));
        lines.push(
          `| ${row.rank} | ${formatCandidateItemLabel(row)} | ${formatCandidatePrice(row)} | N/A | N/A | 搜索命中（未试穿） (unverified)${tag} |`,
        );
      }
    } else {
      lines.push(
        "",
        "| # | Item | Price | DPS Δ | EHP Δ | Score Δ | Status |",
        "| --- | --- | --- | --- | --- | --- | --- |",
      );
      for (const row of rec.results) {
        const tag = escapeMdTableCell(formatListingEmotionTag(row));
        if (!row.simulated) {
          lines.push(
            `| ${row.rank} | ${formatCandidateItemLabel(row)} | ${formatCandidatePrice(row)} | N/A | N/A | N/A | 搜索命中（未试穿） (unverified)${tag} |`,
          );
          continue;
        }
        const status = !row.valid ? "invalid" : row.scoreDelta > 0 ? "upgrade" : "no-upgrade";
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
  readonly isUserSuppliedQuery: boolean;
  readonly weightedPlan?: WeightedPlanSummary | undefined;
  readonly warnings: readonly string[];
}

async function deriveDaemonWeightedRecommendQuery(
  ctx: CliCommandContext,
  options: {
    readonly canonSlot: string;
    readonly league: string;
    readonly statName: string | undefined;
    readonly ehpWeight: number;
    readonly target: string;
    readonly explicitTarget: string | undefined;
  },
): Promise<ResolvedRecommendQuery> {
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
        ...(ctx.flags.autonomous ? { autonomous: true } : {}),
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
      isUserSuppliedQuery: false,
      ...(weightedPlan !== undefined ? { weightedPlan } : {}),
      warnings: [],
    };
  } catch (err) {
    if (err instanceof AppError && err.code === "RED_TEXT_GATE_REQUIRED") {
      throw err;
    }
    if (options.explicitTarget !== undefined && isNoBuildError(err)) {
      throw err;
    }
    if (options.explicitTarget === undefined && isDaemonUnreachableError(err)) {
      const detail = sanitizeTradeErrorDetail(err);
      return {
        baseQuery: buildBasicSecurableQuery({ slot: options.canonSlot }),
        filters: [],
        daemonAvailable: false,
        isUserSuppliedQuery: false,
        warnings: [
          `PoB2 daemon unreachable (${detail}); used category-only search without build stat weights and skipped Lua DPS/EHP evaluation.`,
        ],
      };
    }
    throw err;
  }
}

async function loadRecommendMetaBundleSafe(
  ctx: CliCommandContext,
  session: ReturnType<typeof createCliTrade2Session>,
  realm: ReturnType<typeof parseTrade2RealmFlag>,
  explicitMetaDir: string | undefined,
): Promise<LoadedTrade2MetaBundle | null> {
  try {
    return await loadCliTrade2MetaBundle(ctx, session, realm, explicitMetaDir);
  } catch {
    return null;
  }
}

interface RecommendParallelInputs {
  readonly resolved: ResolvedRecommendQuery;
  readonly darknessCtx: LiveDarknessTradeContext;
  readonly metaBundle: LoadedTrade2MetaBundle | null;
  readonly priceBook: Awaited<ReturnType<typeof resolveCliCxPriceBook>>;
}

async function resolveRecommendParallelInputs(
  ctx: CliCommandContext,
  session: ReturnType<typeof createCliTrade2Session>,
  options: {
    readonly queryRaw: string | undefined;
    readonly explicitMetaDir: string | undefined;
    readonly canonSlot: string;
    readonly realm: ReturnType<typeof parseTrade2RealmFlag>;
    readonly league: string;
    readonly statName: string | undefined;
    readonly ehpWeight: number;
    readonly target: string;
    readonly explicitTarget: string | undefined;
  },
): Promise<RecommendParallelInputs> {
  if (options.queryRaw !== undefined) {
    // Parse and lock synchronously first so invalid JSON fails before any remote fetch.
    const baseQuery = lockSecurableQuery(parseJsonOrFile(options.queryRaw, ctx.cwd));
    const daemonAvailable = readDaemonState(ctx.runtimeDir) !== null;
    const hasStatFilters = (baseQuery.query.stats ?? []).some((g) => g.filters.length > 0);
    const shouldLoadMeta =
      hasStatFilters && !session.offline && options.explicitMetaDir === undefined;
    const [darknessCtx, metaBundle, priceBook] = await Promise.all([
      daemonAvailable
        ? detectLiveDarknessTradeContext(ctx, options.target)
        : Promise.resolve<LiveDarknessTradeContext>({ active: false, currentStr: null }),
      shouldLoadMeta
        ? loadRecommendMetaBundleSafe(ctx, session, options.realm, undefined)
        : Promise.resolve<LoadedTrade2MetaBundle | null>(null),
      resolveCliCxPriceBook(ctx, options.league, options.realm),
    ]);
    return {
      resolved: {
        baseQuery,
        filters: [],
        daemonAvailable,
        isUserSuppliedQuery: true,
        warnings: daemonAvailable
          ? []
          : [
              "PoB2 daemon is not running; Lua DPS/EHP evaluation (trade_eval_items) will be skipped.",
            ],
      },
      darknessCtx,
      metaBundle,
      priceBook,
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
    const priceBook = await resolveCliCxPriceBook(ctx, options.league, options.realm);
    return {
      resolved: {
        baseQuery: buildBasicSecurableQuery({ slot: options.canonSlot }),
        filters: [],
        daemonAvailable: false,
        isUserSuppliedQuery: false,
        warnings: [
          "PoB2 daemon is not running; used category-only search without build stat weights and skipped Lua DPS/EHP evaluation.",
        ],
      },
      darknessCtx: { active: false, currentStr: null },
      metaBundle: null,
      priceBook,
    };
  }

  // Overlap local daemon weighted-query derivation with remote Trade2 metadata (live leagues +
  // stats/items) and CX price book fetches. Both remote branches catch internally so a daemon
  // error never leaks an unhandled rejection, while securable locks and zero-cache league fetches
  // remain unchanged.
  const [resolved, metaBundle, priceBook] = await Promise.all([
    deriveDaemonWeightedRecommendQuery(ctx, {
      canonSlot: options.canonSlot,
      league: options.league,
      statName: options.statName,
      ehpWeight: options.ehpWeight,
      target: options.target,
      explicitTarget: options.explicitTarget,
    }),
    loadRecommendMetaBundleSafe(ctx, session, options.realm, options.explicitMetaDir),
    resolveCliCxPriceBook(ctx, options.league, options.realm),
  ]);
  const darknessCtx: LiveDarknessTradeContext = resolved.daemonAvailable
    ? await detectLiveDarknessTradeContext(ctx, options.target)
    : { active: false, currentStr: null };
  return { resolved, darknessCtx, metaBundle, priceBook };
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
  const explicitMetaDir = parsed.strings.get("--meta-dir");

  const { resolved, darknessCtx, metaBundle, priceBook } = await resolveRecommendParallelInputs(
    ctx,
    session,
    {
      queryRaw: parsed.strings.get("--query"),
      explicitMetaDir,
      canonSlot,
      realm,
      league,
      statName,
      ehpWeight,
      target,
      explicitTarget,
    },
  );
  const daemonAvailable = resolved.daemonAvailable;
  const guardedQuery = darknessCtx.active
    ? filterDarknessConflictingTradeQuery(resolved.baseQuery, resolved.filters, { includeRage })
    : { query: resolved.baseQuery, warnings: [] };
  let baseQuery = guardedQuery.query;
  let effectiveWeightedPlan = resolved.weightedPlan;
  const preWarnings = [
    ...resolved.warnings,
    ...(resolved.weightedPlan?.keepWarnings ?? []),
    ...guardedQuery.warnings,
    ...(darknessCtx.squireActive === true ? [SQUIRE_ANTI_PRUNING_ADVISORY] : []),
  ];

  const hasStatFilters = (baseQuery.query.stats ?? []).some((g) => g.filters.length > 0);
  if (hasStatFilters) {
    if (resolved.isUserSuppliedQuery) {
      if (!session.offline && explicitMetaDir === undefined) {
        baseQuery = validateRecommendUserQuery(baseQuery, metaBundle);
      }
    } else {
      const sanitized = sanitizeRecommendQueryKeeps(baseQuery, effectiveWeightedPlan, metaBundle);
      baseQuery = sanitized.query;
      effectiveWeightedPlan = sanitized.weightedPlan;
      preWarnings.push(...sanitized.warnings);
    }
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
        const allowPositionalFallback = rows.length === items.length;
        const mapped: EvaluatedCandidateItem[] = [];
        for (let idx = 0; idx < rows.length; idx += 1) {
          const r: unknown = rows[idx];
          const rec = isRecord(r) ? r : {};
          const id =
            readStringOr(rec, "id").trim() ||
            (allowPositionalFallback ? (items[idx]?.id ?? "") : "");
          if (id.length === 0) {
            continue;
          }
          mapped.push({
            id,
            valid: rec.valid === true,
            reason: readStringOr(rec, "reason"),
            scoreDelta: readOptionalNumber(rec, "scoreDelta") ?? 0,
            dpsPct: readOptionalNumber(rec, "dpsPct") ?? null,
            ehpPct: readOptionalNumber(rec, "ehpPct") ?? null,
          });
        }
        return mapped;
      }
    : undefined;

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
  const reconciled = reconcileWeightedPlanWithExecutedQuery(
    effectiveWeightedPlan,
    rec.queryPayload,
    rec.tier,
  );
  effectiveWeightedPlan = reconciled.weightedPlan;
  const redTextGateWarning = await fetchLiveSlotRedTextGateWarning(ctx, target);
  const safeWarnings = mergeDeduplicatedWarnings(
    collectRedactedTradeWarnings(
      session,
      [...preWarnings, ...rec.warnings, ...reconciled.warnings],
      {
        authFallback: rec.authFallback,
        degradedReason: rec.degradedReason,
      },
    ),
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
