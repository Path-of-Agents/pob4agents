// SPDX-License-Identifier: GPL-3.0-only
/**
 * `craft omens` and `craft base-price`.
 *
 * `omens` answers "which omens does the solver actually model, and what do they
 * cost?" without guessing: an unmodelled omen is listed with its reason.
 * `base-price` answers "what does the base cost to buy?" from live securable
 * listings, and reports a status instead of inventing a number when there is no
 * cookie, no league, or no listing.
 */
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import { buildOmenCatalog, PriceBook, summarizeOmenCatalog } from "@pob4agents/craft";
import { loadCraftEngine } from "../../../assets/data_loader.js";
import { parseSubFlags } from "../../args.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import { parseTrade2RealmFlag } from "../trade/helpers.js";
import { runBasePriceLookup } from "./base_price.js";
import { isCnCraftDisplay } from "./craft_l10n.js";

/** The bundled baseline book: offline, never a network quote. */
function offlinePriceBook(): PriceBook {
  return PriceBook.build(null, { useFallbackPrices: true, sourceSummary: "offline-baseline" });
}

export function handleCraftOmens(ctx: CliCommandContext, args: readonly string[]): number {
  const parsed = parseSubFlags(args, { booleans: ["--modelled-only"] }, "craft omens");
  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  // The offline baseline book only: `craft omens` must never touch the network,
  // so an omen without a baseline price reports `price n/a` rather than a quote.
  const catalog = buildOmenCatalog(engine.listLevers("omen", false), offlinePriceBook(), (en) =>
    engine.store.l10n.lookupTermCn(en),
  );
  const modelledOnly = parsed.booleans.get("--modelled-only") === true;
  const listed = modelledOnly ? catalog.filter((entry) => entry.modelled) : catalog;
  const summary = summarizeOmenCatalog(catalog);
  const useCn = isCnCraftDisplay(resolveDisplayLang(ctx));

  const lines = [
    `### PoE2 Craft Omens (${catalog.length} total, ${summary.modelled} modelled, ${summary.unmodelled} not modelled)`,
  ];
  for (const entry of listed) {
    const status = entry.modelled ? "modelled" : `NOT MODELLED (${entry.reason ?? "unknown"})`;
    const price = entry.priceEx === null ? "price n/a" : `${entry.priceEx} ex`;
    const label = useCn && entry.nameCn !== undefined ? entry.nameCn : entry.name;
    lines.push(`- ${label}: ${status}; ${price}`);
    if (entry.effect.length > 0) {
      lines.push(`  ${entry.effect}`);
    }
  }
  const payload = {
    mode: "craft-omens",
    total: summary.total,
    modelled: summary.modelled,
    unmodelled: summary.unmodelled,
    byReason: summary.byReason,
    omens: listed,
    disclaimer:
      "A modelled omen enters the odds/plan maths; an unmodelled one is listed with its reason and never priced into a plan.",
  };
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

export async function runCraftBasePriceCommand(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--json"],
      strings: ["--base", "--realm", "--league"],
      positionals: 1,
    },
    "craft base-price",
  );
  const base = (parsed.strings.get("--base") ?? parsed.positionals[0] ?? "").trim();
  if (base.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft base-price requires --base <BaseName> (or a positional base name).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = parsed.strings.get("--league");
  const report = await runBasePriceLookup({
    base,
    realm,
    league,
    offline: ctx.flags.offline || ctx.env.POB2_OFFLINE === "1",
    ctx,
  });

  const lines = [`### Base price: ${echoArg(base)}`];
  if (report.status === "ok") {
    lines.push(
      `- ${report.count} normal listing(s); cheapest ${report.cheapestExalted ?? "n/a"} ex, median ${report.medianExalted ?? "n/a"} ex`,
    );
  } else {
    lines.push(`- status: ${report.status}${report.hint === undefined ? "" : ` —${report.hint}`}`);
    lines.push("- no price is reported unless live securable listings were read.");
  }
  return emitCommandOutput(ctx, { mode: "craft-base-price", base, ...report }, lines.join("\n"));
}
