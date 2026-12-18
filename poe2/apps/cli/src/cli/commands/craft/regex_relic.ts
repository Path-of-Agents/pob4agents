// SPDX-License-Identifier: GPL-3.0-only
import { performance } from "node:perf_hooks";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  foldHan,
  GAME_ID,
  ownValue,
  parseCsvTokens,
} from "@pob4agents/core";
import {
  buildRelicTradeQuery,
  compileStarterVendorRegex,
  compileWaystoneRegex,
  parseRealm,
  parseRelicShapeKey,
  parseRelicStatFilter,
  RELIC_R10_DISCLOSURE,
  type Realm,
  type RelicShapeKey,
  reconstructRelicPlacements,
  type StarterCurrency,
  solveRelicPool,
  type WaystoneBrickEntry,
  type WaystoneBricksDoc,
} from "@pob4agents/solvers";
import { loadRelicPoolDoc, loadWaystoneBricks } from "../../../assets/data_loader.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { parseTrade2CurrencyFlag, resolveDefaultLeagueForRealm } from "../trade/helpers.js";

const WAYSTONE_BRICK_ALIAS_FALLBACKS: Readonly<Record<string, readonly string[]>> = {
  no_regen: ["无法回复", "无法再生", "不能回复", "不回", "無回", "cannot_regen", "no-regen"],
  less_recovery: ["回复降低", "更少回复", "恢复率", "总降", "recovery", "less-recovery"],
  minus_max_res: ["最大抗性", "抗性上限", "减最大抗", "减上限", "max_res", "max-res"],
  ele_pen: ["元素穿透", "抗性穿透", "穿透", "ele-pen", "penetration"],
  crit_multi: ["暴击伤害", "爆伤", "crit-multi", "crit"],
  temporal_chains: ["时空锁链", "時空鎖鏈", "temp_chains", "temp-chains"],
  ele_weakness: ["元素要害", "ele-weakness"],
  extra_chaos: ["额外混沌", "混沌伤害", "extra-chaos"],
  monster_speed: ["怪物速度", "攻速移速", "monster-speed"],
  burning_ground: ["点燃地面", "燃烧地面", "burning-ground", "ignited_ground"],
  shocked_ground: ["感电地面", "shocked-ground"],
  chilled_ground: ["冰缓地面", "冰緩地面", "chilled-ground"],
  ailment_threshold: ["异常门槛", "异常状态阈值", "異常門檻", "ailment-threshold"],
  less_armour: ["更少护甲", "护甲总降", "less-armour", "less_armor"],
  less_evasion: ["更少闪避", "闪避总降", "less-evasion"],
  random_mods: ["随机词缀", "额外词缀", "random-mods"],
  monster_stun_buildup: ["晕眩积累", "怪物晕眩积累", "眩晕积累", "stun_buildup", "stun-buildup"],
  stun_buildup: ["晕眩积累", "怪物晕眩积累", "眩晕积累", "monster_stun_buildup", "stun"],
  abyss_invulnerable: ["深渊", "深渊无伤", "深渊怪物无伤", "abyss", "abyss-invulnerable"],
  abyss_no_damage: ["深渊", "深渊无伤", "深渊怪物无伤", "abyss-no-damage"],
  monster_crit: ["怪物暴击", "暴击率", "monster-crit"],
  armor_break: ["破甲", "护甲破坏", "armor-break"],
  cooldown_recovery: ["冷却回复", "冷却恢复", "cooldown-recovery"],
  enfeeble: ["衰弱", "衰弱诅咒"],
  vulnerability: ["脆弱", "脆弱诅咒"],
};

function readEntryAliases(entry: WaystoneBrickEntry): readonly string[] {
  const out = new Set<string>();
  const rawAliases = Object.getOwnPropertyDescriptor(entry, "aliases")?.value;
  if (Array.isArray(rawAliases)) {
    for (const item of rawAliases) {
      if (typeof item === "string" && item.trim().length > 0) {
        out.add(item.trim());
      }
    }
  }
  for (const fallback of ownValue(WAYSTONE_BRICK_ALIAS_FALLBACKS, entry.key) ?? []) {
    out.add(fallback);
  }
  return [...out];
}

function getBrickRealmText(entry: WaystoneBrickEntry, realm: Realm): string {
  if (realm === "cn") return entry.cn;
  if (realm === "tw") return entry.tw;
  return entry.intl;
}

function resolveWaystoneAvoidTokens(
  tokens: readonly string[],
  bricksDoc: WaystoneBricksDoc,
): string[] {
  const out: string[] = [];
  for (const rawTok of tokens) {
    const tok = rawTok.trim();
    if (tok.length === 0) {
      continue;
    }
    const low = tok.toLowerCase();
    const folded = foldHan(low);
    const exact = bricksDoc.bricks.find((b) => b.key.toLowerCase() === low);
    if (exact !== undefined) {
      out.push(exact.key);
      continue;
    }
    const byAlias = bricksDoc.bricks.find((b) =>
      readEntryAliases(b).some((al) => {
        const alLow = al.toLowerCase();
        return alLow === low || foldHan(alLow) === folded;
      }),
    );
    if (byAlias !== undefined) {
      out.push(byAlias.key);
      continue;
    }
    const byText = bricksDoc.bricks.find((b) => {
      const en = b.intl.toLowerCase();
      const cn = foldHan(b.cn.toLowerCase());
      const tw = foldHan(b.tw.toLowerCase());
      return en.includes(low) || cn.includes(folded) || tw.includes(folded);
    });
    out.push(byText !== undefined ? byText.key : tok);
  }
  return out;
}

function emitWaystoneBrickList(
  ctx: CliCommandContext,
  bricksDoc: WaystoneBricksDoc,
  realm: Realm,
): number {
  const bricks = bricksDoc.bricks.map((entry) => ({
    key: entry.key,
    statId: entry.statId,
    text: getBrickRealmText(entry, realm),
    intl: entry.intl,
    tw: entry.tw,
    cn: entry.cn,
    aliases: readEntryAliases(entry),
  }));
  const payload = {
    ok: true,
    game: GAME_ID,
    realm,
    version: bricksDoc.version,
    count: bricks.length,
    bricks,
  };
  const lines = [
    `### PoE2 Waystone Bricks (${bricks.length} keys | realm=${realm} | ${bricksDoc.version})`,
    ...bricks.map(
      (b) =>
        `- \`${b.key}\`: ${b.text}${b.aliases.length > 0 ? ` (aliases: ${b.aliases.slice(0, 4).join(", ")})` : ""}`,
    ),
  ];
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

function parseStarterCurrency(raw: string | undefined): StarterCurrency | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const low = raw.trim().toLowerCase();
  if (low === "exalted" || low === "chaos" || low === "divine") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --currency '${echoArg(raw)}' (expected exalted|chaos|divine).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

const IGNORED_TARGET_SLOT_RE = /^[a-zA-Z0-9._][a-zA-Z0-9._-]{0,47}$/;

function validateIgnoredTargetFlag(raw: string | undefined): void {
  if (raw === undefined) {
    return;
  }
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.startsWith("-") ||
    !IGNORED_TARGET_SLOT_RE.test(trimmed)
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '--target' requires a valid slot name (got '${echoArg(raw)}'); note that 'regex waystone' does not use a build slot.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Remove '--target' or pass a valid build slot name (e.g. '--target main').",
      },
    );
  }
}

function handleRegexWaystone(ctx: CliCommandContext, args: readonly string[]): number {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--list", "--list-bricks"],
      strings: [
        "--avoid",
        "--min-quant",
        "--min-pack",
        "--realm",
        "--max-chars",
        "--bench-iterations",
        "--bricks-file",
        "--target",
      ],
    },
    "regex waystone",
  );
  validateIgnoredTargetFlag(parsed.strings.get("--target"));

  const realmRes = parseRealm(parsed.strings.get("--realm") ?? "intl");
  if (!realmRes.ok) {
    throw realmRes.error;
  }
  const bricksDoc = loadWaystoneBricks({
    assetsDir: ctx.options.assetsDir,
    bricksPath: parsed.strings.get("--bricks-file") ?? ctx.options.bricksPath,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  if (parsed.booleans.get("--list") === true || parsed.booleans.get("--list-bricks") === true) {
    return emitWaystoneBrickList(ctx, bricksDoc, realmRes.value);
  }

  const rawAvoidTokens = parseCsvTokens(parsed.strings.get("--avoid"));
  const minQuant = parseIntFlag(parsed.strings.get("--min-quant"), "--min-quant", { min: 0 });
  const minPack = parseIntFlag(parsed.strings.get("--min-pack"), "--min-pack", { min: 0 });
  const maxChars = parseIntFlag(parsed.strings.get("--max-chars"), "--max-chars", {
    min: 1,
    max: 50,
    fallback: 50,
  });
  const benchIterations = parseIntFlag(
    parsed.strings.get("--bench-iterations"),
    "--bench-iterations",
    { min: 1, max: 100_000 },
  );

  if (rawAvoidTokens.length === 0 && minQuant === undefined && minPack === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "regex waystone requires --avoid <b1,b2,...>, --min-quant / --min-pack, or --list.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Run 'pob2 regex waystone --list --realm <intl|tw|cn>' to view all valid brick keys.",
      },
    );
  }

  const avoidKeys = resolveWaystoneAvoidTokens(rawAvoidTokens, bricksDoc);

  const t0 = performance.now();
  let res = compileWaystoneRegex({
    bricksDoc,
    realm: realmRes.value,
    avoidKeys,
    minQuant,
    minPack,
    maxChars,
  });
  if (!res.ok) {
    throw new AppError(res.error.code, res.error.category, res.error.message, {
      exitCode: res.error.exitCode,
      hint:
        res.error.hint ??
        "Run 'pob2 regex waystone --list --realm <intl|tw|cn>' to inspect all valid brick keys and aliases.",
      ...(res.error.details !== undefined ? { details: res.error.details } : {}),
      cause: res.error,
    });
  }
  if (benchIterations !== undefined && benchIterations > 1) {
    for (let i = 1; i < benchIterations; i += 1) {
      res = compileWaystoneRegex({
        bricksDoc,
        realm: realmRes.value,
        avoidKeys,
        minQuant,
        minPack,
        maxChars,
      });
    }
  }
  const elapsedMs = Number((performance.now() - t0).toFixed(3));
  if (!res.ok) {
    throw res.error;
  }

  const nf = res.value.numericFilters;
  const normalizedNumericFilters: Record<string, unknown> = {
    minQuant: nf.minQuant,
    ...(nf.minQuantRegex !== null ? { minQuantRegex: nf.minQuantRegex } : {}),
    minPack: nf.minPack,
    ...(nf.minPackRegex !== null ? { minPackRegex: nf.minPackRegex } : {}),
  };

  const payload: Record<string, unknown> = {
    ...res.value,
    numericFilters: normalizedNumericFilters,
    ...(benchIterations !== undefined
      ? {
          bench: {
            iterations: benchIterations,
            elapsedMs,
            perIterMs: Number((elapsedMs / benchIterations).toFixed(4)),
          },
        }
      : {}),
  };

  const md = [
    `### PoE2 Waystone Regex (realm=${res.value.realm})`,
    `- Regex (${res.value.charCount}/${res.value.maxChars} chars): \`${res.value.regex}\``,
    `- Covered (${res.value.coveredTargets.length}): ${res.value.coveredTargets.join(", ") || "(none)"}`,
    `- Omitted (${res.value.omittedTargets.length}): ${res.value.omittedTargets.join(", ") || "(none)"}`,
  ].join("\n");
  return emitCommandOutput(ctx, payload, md);
}

function handleRegexStarter(ctx: CliCommandContext, args: readonly string[]): number {
  const parsed = parseSubFlags(
    args,
    {
      strings: ["--want", "--avoid", "--max-level", "--currency", "--realm", "--max-chars"],
    },
    "regex starter",
  );
  const realmRes = parseRealm(parsed.strings.get("--realm") ?? "intl");
  if (!realmRes.ok) {
    throw realmRes.error;
  }
  const wantedKeys = parseCsvTokens(parsed.strings.get("--want"));
  const avoidKeys = parseCsvTokens(parsed.strings.get("--avoid"));
  const maxLevel = parseIntFlag(parsed.strings.get("--max-level"), "--max-level", {
    min: 1,
    max: 100,
  });
  const currency = parseStarterCurrency(parsed.strings.get("--currency"));
  const maxChars = parseIntFlag(parsed.strings.get("--max-chars"), "--max-chars", {
    min: 1,
    max: 50,
    fallback: 50,
  });

  const res = compileStarterVendorRegex({
    realm: realmRes.value,
    wantedKeys: wantedKeys.length > 0 ? wantedKeys : undefined,
    avoidKeys: avoidKeys.length > 0 ? avoidKeys : undefined,
    maxLevel,
    currency,
    maxChars,
  });
  if (!res.ok) {
    throw res.error;
  }

  const md = [
    `### PoE2 Starter Vendor Regex (realm=${res.value.realm})`,
    `- Regex (${res.value.charCount}/${res.value.maxChars} chars): \`${res.value.regex}\``,
    `- Covered (${res.value.coveredTargets.length}): ${res.value.coveredTargets.join(", ") || "(none)"}`,
  ].join("\n");
  return emitCommandOutput(ctx, { ...res.value }, md);
}

function handleRegexGroup(ctx: CliCommandContext): number {
  const sub = ctx.subArgs[0];
  const rest = ctx.subArgs.slice(1);
  switch (sub) {
    case "waystone":
      return handleRegexWaystone(ctx, rest);
    case "starter":
      return handleRegexStarter(ctx, rest);
    default:
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        sub === undefined
          ? "Missing regex subcommand. Expected one of: waystone, starter."
          : `Unknown regex subcommand '${echoArg(sub)}'. Expected one of: waystone, starter.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
  }
}

function handleRelicPlan(ctx: CliCommandContext, args: readonly string[]): number {
  const parsed = parseSubFlags(
    args,
    {
      strings: [
        "--pool",
        "--bench-iterations",
        "--realm",
        "--league",
        "--shape",
        "--budget",
        "--currency",
        "--meta-dir",
      ],
      multiples: ["--stat"],
    },
    "relic plan",
  );
  const benchIterations = parseIntFlag(
    parsed.strings.get("--bench-iterations"),
    "--bench-iterations",
    { min: 1, max: 50 },
  );
  const realmRes = parseRealm(parsed.strings.get("--realm") ?? "intl");
  if (!realmRes.ok) {
    throw realmRes.error;
  }
  const league = resolveDefaultLeagueForRealm(
    ctx,
    realmRes.value,
    parsed.strings.get("--league"),
    parsed.strings.get("--meta-dir"),
  );

  let shapeKey: RelicShapeKey | undefined;
  const shapeRaw = parsed.strings.get("--shape");
  if (shapeRaw !== undefined) {
    const shapeRes = parseRelicShapeKey(shapeRaw);
    if (!shapeRes.ok) {
      throw shapeRes.error;
    }
    shapeKey = shapeRes.value;
  }

  const budget = parseFloatFlag(parsed.strings.get("--budget"), "--budget", { min: 0.01 });
  const currencyRaw = parsed.strings.get("--currency");
  const currency = currencyRaw !== undefined ? parseTrade2CurrencyFlag(currencyRaw) : undefined;
  const rawStatArgs = parsed.multiples.get("--stat") ?? [];
  const statTokens = rawStatArgs.flatMap((raw) => parseCsvTokens(raw));
  const statFilters = statTokens.map((tok) => parseRelicStatFilter(tok));

  const tradeQuery = buildRelicTradeQuery({
    realm: realmRes.value,
    league,
    ...(shapeKey !== undefined ? { shapeKey } : {}),
    ...(statFilters.length > 0 ? { statFilters } : {}),
    ...(budget !== undefined ? { maxPrice: budget } : {}),
    ...(currency !== undefined ? { priceCurrency: currency } : {}),
  });
  const linkPayload = {
    realm: tradeQuery.realm,
    league: tradeQuery.league,
    tradeUrl: tradeQuery.tradeUrl,
    queryPayload: tradeQuery.queryPayload,
    tradeQuery,
    weightDisclosure: RELIC_R10_DISCLOSURE,
  };
  const linkLine = `- Instant Buyout URL (securable | sanctum.relic${tradeQuery.localBase !== null ? ` | ${tradeQuery.localBase}` : ""}): ${tradeQuery.tradeUrl}`;

  // A board plan is only as real as the relics it is built from, so there is no default pool:
  // without --pool the command answers the Trade2 link alone.
  const poolPath = parsed.strings.get("--pool")?.trim();
  if (poolPath === undefined || poolPath.length === 0) {
    if (parsed.strings.has("--pool") || benchIterations !== undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        parsed.strings.has("--pool")
          ? "--pool needs the path of a relic pool JSON file."
          : "--bench-iterations times the board solver and needs --pool <file>.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const noPlanHint =
      "No board plan: pass `--pool <file>` listing your own relics to plan the board.";
    return emitCommandOutput(
      ctx,
      { ...linkPayload, hint: noPlanHint },
      [
        `### PoE2 Sekhema Relic Trade2 Link (realm=${tradeQuery.realm} | league=${tradeQuery.league})`,
        linkLine,
        `- ${noPlanHint}`,
        `- ${RELIC_R10_DISCLOSURE}`,
      ].join("\n"),
    );
  }

  const poolDoc = loadRelicPoolDoc(poolPath, { cwd: ctx.cwd });

  const t0 = performance.now();
  let solved = solveRelicPool(poolDoc);
  if (benchIterations !== undefined && benchIterations > 1) {
    for (let i = 1; i < benchIterations; i += 1) {
      solved = solveRelicPool(poolDoc);
    }
  }
  const elapsedMs = Number((performance.now() - t0).toFixed(3));

  const best = solved.top5[0];
  const bestPlacements =
    best !== undefined
      ? (reconstructRelicPlacements(poolDoc.board, poolDoc.relics, best.relicIds) ?? [])
      : [];

  const payload: Record<string, unknown> = {
    realm: linkPayload.realm,
    league: linkPayload.league,
    board: poolDoc.board,
    poolCount: poolDoc.relics.length,
    bestScore: solved.bestScore,
    top5: solved.top5,
    bestPlacements,
    nodesExplored: solved.nodesExplored,
    ...(solved.truncated === true
      ? {
          truncated: true,
          truncationReason: solved.truncationReason,
          nodeBudget: solved.nodeBudget,
        }
      : {}),
    tradeUrl: linkPayload.tradeUrl,
    queryPayload: linkPayload.queryPayload,
    tradeQuery,
    weightDisclosure: RELIC_R10_DISCLOSURE,
    ...(benchIterations !== undefined
      ? {
          bench: {
            iterations: benchIterations,
            elapsedMs,
            perIterMs: Number((elapsedMs / benchIterations).toFixed(4)),
          },
        }
      : {}),
  };

  const lines = [
    `### PoE2 Sekhema Relic 2D Exact-Cover Plan (${poolDoc.board.rows}x${poolDoc.board.cols}, ${poolDoc.board.legalCells} legal cells | realm=${tradeQuery.realm} | league=${tradeQuery.league})`,
    `- Pool size: ${poolDoc.relics.length} | Best score: **${solved.bestScore}** | Nodes explored: ${solved.nodesExplored}${solved.truncated === true ? ` (truncated at nodeBudget=${solved.nodeBudget})` : ""}`,
  ];
  if (best !== undefined) {
    lines.push(
      `- Top layout (${best.cellsUsed}/${poolDoc.board.legalCells} cells): ${best.relicIds.join(", ")}`,
    );
  }
  lines.push(linkLine);
  lines.push(`- ${RELIC_R10_DISCLOSURE}`);
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

function handleRelicGroup(ctx: CliCommandContext): number {
  const sub = ctx.subArgs[0];
  const rest = ctx.subArgs.slice(1);
  if (sub === "plan") {
    return handleRelicPlan(ctx, rest);
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    sub === undefined
      ? "Missing relic subcommand. Expected: plan."
      : `Unknown relic subcommand '${echoArg(sub)}'. Expected: plan.`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

export function registerRegexAndRelicCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "regex",
    summary: "Tri-realm <=50-rune regex compressor for Waystone rolling and starter vendor checks.",
    usage: "<waystone|starter> [options]",
    subcommands: [
      {
        name: "waystone",
        usage:
          "[--list|--list-bricks] [--avoid <b1,b2,...>] [--min-quant N] [--min-pack N] [--realm intl|tw|cn] [--bench-iterations N]",
        summary:
          "List brick keys or compile <=50-rune decoy-safe Waystone filter with exact gteIntRegex(N).",
      },
      {
        name: "starter",
        usage:
          "[--want <k1,k2,...>] [--max-level N] [--currency exalted|chaos|divine] [--realm intl|tw|cn]",
        summary: "Compile <=50-rune campaign vendor regex.",
      },
    ],
    handler: handleRegexGroup,
  });

  registry.register({
    name: "relic",
    summary:
      "Tri-realm securable Trade2 links for Sekhema relics; with --pool, a 2D exact-cover board plan for your own relics.",
    usage:
      "plan [--pool <path> [--bench-iterations N]] [--realm intl|tw|cn] [--league <L>] [--shape <S>] [--stat <filter>]... [--budget <N>] [--currency exalted|chaos|divine]",
    subcommands: [
      {
        name: "plan",
        usage:
          "[--pool <path> [--bench-iterations N]] [--realm intl|tw|cn] [--league <L>] [--shape <S>] [--stat <filter>]... [--budget <N>] [--currency exalted|chaos|divine]",
        summary:
          "Emit a tri-realm securable sanctum.relic Trade2 shortlink; with --pool, also solve the board packing for those relics.",
      },
    ],
    handler: handleRelicGroup,
  });
}
