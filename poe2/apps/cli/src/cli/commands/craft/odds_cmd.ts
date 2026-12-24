// SPDX-License-Identifier: GPL-3.0-only
import { cxToCraftPriceBook } from "@pob4agents/analyzer";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import {
  assertRareCraftableBase,
  CraftMdpSolver,
  computeMatchedTiersForState,
  computeNextStepOutcomes,
  createCraftingState,
  defaultRarityForLever,
  formatUnmeasuredTargetWarning,
  hasUnmeasuredTargetNote,
  inspectItemText,
  isUnmeasuredWeightOnlyTarget,
} from "@pob4agents/craft";
import { MAX_ITEM_QUALITY } from "@pob4agents/schema";
import { loadCraftEngine } from "../../../assets/data_loader.js";
import { parseIntFlag, parseSubFlags } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import {
  parseTrade2RealmFlag,
  resolveCliCxPriceBook,
  resolveDefaultLeagueForRealm,
} from "../trade/helpers.js";
import { formatCraftBaseDisplay, formatCraftTermDisplay } from "./craft_l10n.js";
import { staleBaseFields, withStaleBaseNote } from "./inspect_cmd.js";
import { rejectLegacyCraftTarget } from "./m2_m3.js";

export async function handleCraftOdds(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  rejectLegacyCraftTarget(args);
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--outcomes", "--clipboard"],
      strings: [
        "--base",
        "--ilvl",
        "--lever",
        "--quality",
        "--catalyst",
        "--text",
        "--file",
        "--realm",
        "--league",
      ],
      multiples: ["--want", "--omen", "--exclude"],
    },
    "craft odds",
  );
  const baseName = parsed.strings.get("--base");
  if (baseName === undefined || baseName.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft odds requires --base <BaseName>.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const wants = parsed.multiples.get("--want") ?? [];
  const showOutcomes = parsed.booleans.get("--outcomes") === true;
  if (wants.length === 0 && !showOutcomes) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Specify at least one '--want <mod>' or pass '--outcomes' for the full ModFamily probability distribution.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const ilvl =
    parseIntFlag(parsed.strings.get("--ilvl"), "--ilvl", {
      min: 1,
      max: 100,
      fallback: 82,
    }) ?? 82;
  const qualityArg = parseIntFlag(parsed.strings.get("--quality"), "--quality", {
    min: 0,
    max: MAX_ITEM_QUALITY,
  });
  const catalystArgRaw = parsed.strings.get("--catalyst")?.trim().toLowerCase();
  const catalystArg =
    catalystArgRaw !== undefined && catalystArgRaw.length > 0 ? catalystArgRaw : undefined;
  const lever = parsed.strings.get("--lever");
  const omens = parsed.multiples.get("--omen") ?? [];
  const excluded = parsed.multiples.get("--exclude") ?? [];
  const textArg = parsed.strings.get("--text");
  const fileArg = parsed.strings.get("--file");
  const useClipboard = parsed.booleans.get("--clipboard") === true;

  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const state =
    textArg !== undefined || fileArg !== undefined || useClipboard
      ? inspectItemText(
          resolveCliInput({
            inline: textArg,
            filePath: fileArg,
            useClipboard,
            cwd: ctx.cwd,
            io: ctx.io,
            platform: ctx.options.platform,
            clipboardRunner: ctx.options.clipboardRunner,
          }).content,
          engine,
          { baseOverride: baseName, ilvlOverride: ilvl },
        ).state
      : createCraftingState(engine.resolveBase(baseName), ilvl, {
          rarity:
            lever !== undefined ? defaultRarityForLever(engine.resolveLever(lever)) : "NORMAL",
          ...(qualityArg !== undefined ? { quality: qualityArg } : {}),
          ...(catalystArg !== undefined ? { catalystTag: catalystArg } : {}),
        });
  assertRareCraftableBase(baseName, state.base.name);
  if (qualityArg !== undefined) state.quality = qualityArg;
  if (catalystArg !== undefined) state.catalystTag = catalystArg;
  // After the input is read, so a missing --file is reported before an unknown --base.
  const stale = staleBaseFields(engine, baseName);

  const outcomesPayload = showOutcomes
    ? computeNextStepOutcomes(engine, state, {
        ...(lever !== undefined ? { leverName: lever } : {}),
        omens,
      })
    : null;

  const display = { engine, lang: resolveDisplayLang(ctx) };
  if (showOutcomes && wants.length === 0 && outcomesPayload !== null) {
    const baseLabel = formatCraftBaseDisplay(state.base.name, display);
    const md = `PoE2 ${engine.patch} ${baseLabel} (ilvl ${state.ilvl}) outcomes: ${outcomesPayload.familyCount} families, totalWeight=${outcomesPayload.totalPoolWeight}`;
    return emitCommandOutput(ctx, { ...outcomesPayload, ...stale }, withStaleBaseNote(md, stale));
  }

  const targetSpecs = wants.map((w) => engine.resolveTarget(state.base.poe2dbSlug, w, state.ilvl));
  const targetIds = new Set<string>();
  for (const ts of targetSpecs) {
    for (const id of ts.matchingModIds) {
      targetIds.add(id);
    }
  }

  if (lever !== undefined) {
    const ev = engine.evaluateAction(state, targetIds, lever, omens);
    const matchedTiers = computeMatchedTiersForState(engine, state, targetSpecs, {
      leverName: lever,
      omens,
    });
    const payload: Record<string, unknown> = {
      patch: engine.patch,
      base: state.base.name,
      baseSlug: state.base.poe2dbSlug,
      ilvl: state.ilvl,
      matchedTiers,
      evaluation: {
        lever: ev.lever.name,
        omens: ev.omens.map((o) => o.name),
        hitProbability: ev.hitProbability,
        targetWeight: ev.targetWeight,
        eligiblePoolWeight: ev.eligiblePoolWeight,
        collateralRemoveProbability: ev.collateralRemoveProbability,
        weightConfidence: ev.weightConfidence,
        notes: ev.notes,
        whittling: ev.whittling,
      },
      ...(outcomesPayload !== null
        ? {
            totalPoolWeight: outcomesPayload.totalPoolWeight,
            familyCount: outcomesPayload.familyCount,
            outcomes: outcomesPayload.outcomes,
          }
        : {}),
      ...stale,
    };
    const noteLine = hasUnmeasuredTargetNote(ev.notes) ? `\n- [Note] ${ev.notes}` : "";
    const leverLabel = formatCraftTermDisplay(ev.lever.name, display);
    const md = `[${engine.patch}] ${leverLabel} -> hit ${(ev.hitProbability * 100).toFixed(4)}% (${ev.targetWeight}/${ev.eligiblePoolWeight}) | confidence=${ev.weightConfidence}${noteLine}`;
    return emitCommandOutput(ctx, payload, withStaleBaseNote(md, stale));
  }

  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(ctx, realm, parsed.strings.get("--league"));
  const cxBook = await resolveCliCxPriceBook(ctx, league, realm);
  const solver = new CraftMdpSolver(engine);
  const pb = cxToCraftPriceBook(cxBook, excluded);
  const actions = solver.evaluateNextActions(state, targetSpecs, pb);
  const matchedTiers = computeMatchedTiersForState(engine, state, targetSpecs, { omens });
  const unmeasuredWarnings = targetSpecs
    .filter(isUnmeasuredWeightOnlyTarget)
    .map((ts) => formatUnmeasuredTargetWarning(ts.label, state.base.poe2dbSlug));
  const warnings = [...pb.warnings, ...unmeasuredWarnings];
  const payload: Record<string, unknown> = {
    patch: engine.patch,
    base: state.base.name,
    baseSlug: state.base.poe2dbSlug,
    ilvl: state.ilvl,
    cxSource: cxBook.sourceSummary,
    matchedTiers,
    actions,
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(outcomesPayload !== null
      ? {
          totalPoolWeight: outcomesPayload.totalPoolWeight,
          familyCount: outcomesPayload.familyCount,
          outcomes: outcomesPayload.outcomes,
        }
      : {}),
    ...stale,
  };
  const top = actions[0];
  const baseLabel = formatCraftBaseDisplay(state.base.name, display);
  const baseMd =
    top !== undefined
      ? `[${engine.patch}] ${baseLabel} (ilvl ${state.ilvl}): top action ${formatCraftTermDisplay(top.lever, display)} (${(top.hitProbability * 100).toFixed(3)}%, ${top.stepCostEx.toFixed(2)} Ex) across ${actions.length} candidate(s).`
      : `[${engine.patch}] ${baseLabel} (ilvl ${state.ilvl}): no eligible candidate actions found.`;
  const warnMd =
    unmeasuredWarnings.length > 0
      ? `\n${unmeasuredWarnings.map((w) => `- [Note] ${w}`).join("\n")}`
      : "";
  return emitCommandOutput(ctx, payload, withStaleBaseNote(`${baseMd}${warnMd}`, stale));
}
