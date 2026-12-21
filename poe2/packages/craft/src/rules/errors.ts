// SPDX-License-Identifier: GPL-3.0-only
/** Craft domain errors: AppErrors, so every caller reports the right code and exit status. */
import { AppError, EXIT_CODES, echoText } from "@pob4agents/core";
import { detectUniqueOnlyVerisiumBase, type UniqueOnlyBaseInfo } from "@pob4agents/game-data";

export class UniqueOnlyBaseError extends AppError {
  readonly baseInfo: UniqueOnlyBaseInfo;

  constructor(info: UniqueOnlyBaseInfo) {
    super(
      "POE2-UNIQUE-ONLY-BASE",
      "CraftRuleViolation",
      `[POE2-UNIQUE-ONLY-BASE] ${info.reasonEn} ${info.reasonZh}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: {
          canonicalEn: info.canonicalEn,
          rawBase: info.rawBase,
          tier: info.tier,
          uniqueCarriers: [...info.uniqueCarriers],
          baseTypeIds: [...info.baseTypeIds],
        },
        ruleId: "POE2_UNIQUE_ONLY_VERISIUM_BASE",
      },
    );
    this.name = "UniqueOnlyBaseError";
    this.baseInfo = info;
  }
}

export function assertRareCraftableBase(
  rawBase: string,
  canonicalBaseHint?: string | null | undefined,
): void {
  const hit = detectUniqueOnlyVerisiumBase(rawBase, canonicalBaseHint);
  if (hit !== null) {
    throw new UniqueOnlyBaseError(hit);
  }
}

export class RemovedLeverError extends AppError {
  readonly leverName: string;
  readonly reason: string;
  readonly alternatives: string;

  constructor(leverName: string, reason: string, alternatives: string) {
    super(
      "POE2-REMOVED-LEVER",
      "CraftRuleViolation",
      `${leverName}: ${reason} 0.5.5 合法替代: ${alternatives}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
    this.name = "RemovedLeverError";
    this.leverName = leverName;
    this.reason = reason;
    this.alternatives = alternatives;
  }
}

export class CraftedSlotLimitError extends AppError {
  constructor(message: string) {
    super("POE2-CRAFTED-SLOT-LIMIT", "CraftRuleViolation", message, {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
    this.name = "CraftedSlotLimitError";
  }
}

function suggestionDetails(
  suggestions: readonly string[],
): { readonly details: { readonly suggestions: string[] } } | Record<string, never> {
  return suggestions.length > 0 ? { details: { suggestions: [...suggestions] } } : {};
}

export class UnknownBaseError extends AppError {
  readonly query: string;
  readonly suggestions: readonly string[];

  constructor(query: string, suggestions: readonly string[] = []) {
    const sugTxt =
      suggestions.length > 0 ? ` Closest valid PoE2 bases: ${suggestions.join(", ")}` : "";
    super(
      "POE2-UNKNOWN-BASE",
      "UnknownBase",
      `[POE2-UNKNOWN-BASE] Unknown PoE2 0.5.5 base item or class slug: ${JSON.stringify(echoText(query))}.${sugTxt}`,
      { exitCode: EXIT_CODES.INVALID_ARGS, ...suggestionDetails(suggestions) },
    );
    this.name = "UnknownBaseError";
    this.query = query;
    this.suggestions = [...suggestions];
  }
}

export class UnknownTargetError extends AppError {
  readonly query: string;
  readonly baseSlug: string;
  readonly suggestions: readonly string[];

  constructor(
    query: string,
    baseSlug: string,
    suggestions: readonly string[] = [],
    detail?: string,
  ) {
    const msg =
      detail ??
      `Could not match modifier target ${JSON.stringify(echoText(query))} on \`${baseSlug}\`.`;
    const sugTxt =
      suggestions.length > 0
        ? ` Valid examples for \`${baseSlug}\`: ${suggestions.join(", ")}`
        : "";
    super("POE2-UNKNOWN-TARGET", "UnknownTarget", `[POE2-UNKNOWN-TARGET] ${msg}${sugTxt}`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
      ...suggestionDetails(suggestions),
    });
    this.name = "UnknownTargetError";
    this.query = query;
    this.baseSlug = baseSlug;
    this.suggestions = [...suggestions];
  }
}
