// SPDX-License-Identifier: GPL-3.0-only
import type { HallucinationWarning } from "@pob4agents/schema";
import { CrossGameError, LegacyPatchError } from "../errors.js";
import { POB_COLOR_CODE_RE } from "../text.js";
import {
  type FalseFriendRule,
  POE1_ZH_TO_POE2_ALIAS,
  SAME_NAME_FALSE_FRIENDS_POE2,
  VERSION_DRIFT_BLOCKS_POE2,
  type VersionDriftBlockRule,
  ZH_COLLISION_ADVISORIES,
} from "./advisories.js";
import { validateCommand } from "./gates.js";
import {
  extractScannableItemParts,
  type GuardrailScope,
  matchPhraseZh,
  matchWordEn,
  normalizeGuardrailText,
  normalizeZhCompact,
  stripScopeSuffix,
} from "./matcher.js";
import {
  POE1_ONLY_TRAPS_FOR_POB2,
  POE2_ONLY_REVERSE_TRAPS_FOR_POB1,
  type TrapRule,
} from "./traps.js";

const COMPACT_ALIAS_LOOKUP: ReadonlyMap<string, readonly [string, string, string]> = new Map(
  Object.entries(POE1_ZH_TO_POE2_ALIAS).map(([k, [en, zh2]]) => [
    normalizeZhCompact(k),
    [k, en, zh2] as const,
  ]),
);

const ZH_ADVISE_SCOPES: ReadonlySet<GuardrailScope> = new Set([
  "gem_name",
  "data_query",
  "stat_query",
  "calc_query",
  "notable_or_oil",
  "slot",
]);

function matchTrap(
  raw: string,
  norm: string,
  exactEn: string,
  exactZh: string,
  rule: TrapRule,
): string | null {
  if (rule.enExact?.includes(exactEn)) {
    if (rule.excludeEnRe === undefined || !rule.excludeEnRe.test(norm)) {
      return raw.trim();
    }
  }
  if (rule.zhExact !== undefined) {
    const zhTargets = new Set(rule.zhExact.map((z) => normalizeZhCompact(z)));
    const excluded = (rule.excludeZhCompounds ?? []).some((c) =>
      exactZh.includes(normalizeZhCompact(c)),
    );
    if (zhTargets.has(exactZh) && !excluded) {
      return raw.trim();
    }
  }
  for (const phrase of rule.enWords ?? []) {
    const hit = matchWordEn(norm, phrase, rule.excludeEnRe);
    if (hit !== null) {
      return hit;
    }
  }
  for (const zhPhrase of rule.zhPhrases ?? []) {
    const hit = matchPhraseZh(raw, zhPhrase, rule.excludeZhCompounds);
    if (hit !== null) {
      return hit;
    }
  }
  if (rule.regex !== undefined) {
    const stripped = raw.replace(POB_COLOR_CODE_RE, "");
    const match = rule.regex.exec(stripped);
    if (match !== null && (rule.excludeEnRe === undefined || !rule.excludeEnRe.test(norm))) {
      return match[0].trim();
    }
  }
  return null;
}

function matchFalseFriend(
  raw: string,
  norm: string,
  exactEn: string,
  exactZh: string,
  rule: FalseFriendRule,
): string | null {
  if (rule.enExact?.includes(exactEn)) {
    if (rule.excludeEnRe === undefined || !rule.excludeEnRe.test(norm)) {
      return raw.trim();
    }
  }
  if (rule.zhExact !== undefined) {
    const zhTargets = new Set(rule.zhExact.map((z) => normalizeZhCompact(z)));
    const excluded = (rule.excludeZhCompounds ?? []).some((c) =>
      exactZh.includes(normalizeZhCompact(c)),
    );
    if (zhTargets.has(exactZh) && !excluded) {
      return raw.trim();
    }
  }
  for (const phrase of rule.enWords ?? []) {
    const hit = matchWordEn(norm, phrase, rule.excludeEnRe);
    if (hit !== null) {
      return hit;
    }
  }
  for (const zhPhrase of rule.zhPhrases ?? []) {
    const hit = matchPhraseZh(raw, zhPhrase, rule.excludeZhCompounds);
    if (hit !== null) {
      return hit;
    }
  }
  return null;
}

function matchDriftBlock(raw: string, norm: string, rule: VersionDriftBlockRule): string | null {
  for (const phrase of rule.enWords ?? []) {
    const hit = matchWordEn(norm, phrase);
    if (hit !== null) {
      return hit;
    }
  }
  for (const zhPhrase of rule.zhPhrases ?? []) {
    const hit = matchPhraseZh(raw, zhPhrase);
    if (hit !== null) {
      return hit;
    }
  }
  return null;
}

export function resolvePoe1ZhAlias(
  query: string | null | undefined,
): { readonly poe1Zh: string; readonly enCanonical: string; readonly poe2Zh: string } | null {
  if (query === undefined || query === null || query.trim().length === 0) {
    return null;
  }
  const compact = normalizeZhCompact(query.trim());
  let hit = COMPACT_ALIAS_LOOKUP.get(compact);
  if (hit === undefined) {
    const stripped = compact.replace(/(?:辅助|辅)$/, "");
    if (stripped.length > 0 && stripped !== compact) {
      hit = COMPACT_ALIAS_LOOKUP.get(stripped);
    }
  }
  if (hit === undefined) {
    return null;
  }
  return { poe1Zh: hit[0], enCanonical: hit[1], poe2Zh: hit[2] };
}

/**
 * Pure guardrail input validator: throws `CrossGameError` (`POE2-CROSS-GAME-BLOCK`, exit 1)
 * or `LegacyPatchError` (`POE2-LEGACY-PATCH-BLOCK`, exit 1) on hard blocks, and returns
 * non-blocking `HallucinationWarning[]` advisories.
 */
export function checkInput(
  text: string | null | undefined,
  scope: GuardrailScope,
  options: { readonly expectedGame?: "poe2" | "poe1" } = {},
): HallucinationWarning[] {
  if (text === undefined || text === null || text.trim().length === 0) {
    return [];
  }
  const expectedGame = options.expectedGame ?? "poe2";
  if (scope === "command") {
    validateCommand(text, expectedGame);
  }

  const norm = normalizeGuardrailText(text);
  const stripped = stripScopeSuffix(text, scope);
  const exactEn = normalizeGuardrailText(stripped);
  const exactZh = normalizeZhCompact(stripped);

  const trapTable =
    expectedGame === "poe2" ? POE1_ONLY_TRAPS_FOR_POB2 : POE2_ONLY_REVERSE_TRAPS_FOR_POB1;
  const detectedGame: "poe1" | "poe2" = expectedGame === "poe2" ? "poe1" : "poe2";

  for (const rule of trapTable) {
    if (!rule.scopes.includes(scope)) {
      continue;
    }
    const trig = matchTrap(text, norm, exactEn, exactZh, rule);
    if (trig !== null) {
      throw new CrossGameError({
        game: expectedGame,
        detectedGame,
        trigger: trig,
        error: rule.error,
        remediation: rule.remediation,
        ...(rule.equivalentCommand !== undefined
          ? { equivalentCommand: rule.equivalentCommand }
          : {}),
        ruleId: rule.ruleId,
      });
    }
  }

  if (expectedGame !== "poe2") {
    return [];
  }

  for (const drift of VERSION_DRIFT_BLOCKS_POE2) {
    if (!drift.scopes.includes(scope)) {
      continue;
    }
    const trig = matchDriftBlock(text, norm, drift);
    if (trig !== null) {
      throw new LegacyPatchError({
        trigger: trig,
        patchVersion: drift.patchVersion,
        error: drift.error,
        remediation: drift.remediation,
        ...(drift.equivalentCommand !== undefined
          ? { equivalentCommand: drift.equivalentCommand }
          : {}),
        ruleId: drift.ruleId,
      });
    }
  }

  const warnings: HallucinationWarning[] = [];
  const seen = new Set<string>();

  for (const ff of SAME_NAME_FALSE_FRIENDS_POE2) {
    if (!ff.scopes.includes(scope)) {
      continue;
    }
    const trig = matchFalseFriend(text, norm, exactEn, exactZh, ff);
    if (trig !== null && !seen.has(ff.ruleId)) {
      seen.add(ff.ruleId);
      warnings.push({
        game: "poe2",
        ruleId: ff.ruleId,
        category: ff.category,
        trigger: trig,
        warning: ff.summary,
        poe1Behavior: ff.poe1Behavior,
        poe2Behavior: ff.poe2Behavior,
        ...(ff.patchVersion !== undefined ? { patchVersion: ff.patchVersion } : {}),
        sourceRef: ff.sourceRef,
      });
    }
  }

  if (ZH_ADVISE_SCOPES.has(scope)) {
    for (const adv of ZH_COLLISION_ADVISORIES) {
      if (!adv.scopes.includes(scope)) {
        continue;
      }
      for (const zhPhrase of adv.zhPhrases) {
        const hit = matchPhraseZh(text, zhPhrase, adv.excludeZhCompounds);
        if (hit !== null && !seen.has(adv.ruleId)) {
          seen.add(adv.ruleId);
          warnings.push({
            game: "poe2",
            ruleId: adv.ruleId,
            category: "zh_mistranslation",
            trigger: hit,
            warning: adv.summary,
            poe1Behavior: adv.poe1Behavior,
            poe2Behavior: adv.poe2Behavior,
            canonicalTerm: adv.canonicalTerm,
            sourceRef: adv.sourceRef,
          });
          break;
        }
      }
    }

    const aliasHit = COMPACT_ALIAS_LOOKUP.get(exactZh);
    if (aliasHit !== undefined) {
      const [poe1Zh, enCanon, poe2Zh] = aliasHit;
      const slug = enCanon
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
      const ruleId = `ZH_ALIAS_${slug}`;
      if (!seen.has(ruleId)) {
        seen.add(ruleId);
        warnings.push({
          game: "poe2",
          ruleId,
          category: "zh_mistranslation",
          trigger: text.trim(),
          warning: `PoE1 CN term '${poe1Zh}' was renamed in PoE2 to '${poe2Zh}' ('${enCanon}').`,
          poe1Behavior: `PoE1 CN: '${poe1Zh}'`,
          poe2Behavior: `PoE2 CN: '${poe2Zh}' (EN: '${enCanon}')`,
          canonicalTerm: `${enCanon} / ${poe2Zh}`,
          sourceRef: "Data/poe2/zh-rCN/{gems,items,passives,stats,uniques}.json",
        });
      }
    }
  }

  return warnings;
}

export function checkInputItemRaw(
  rawText: string | null | undefined,
  options: { readonly expectedGame?: "poe2" | "poe1" } = {},
): HallucinationWarning[] {
  if (rawText === undefined || rawText === null || rawText.trim().length === 0) {
    return [];
  }
  const scannable = extractScannableItemParts(rawText).scannableText;
  if (scannable.length === 0) {
    return [];
  }
  return checkInput(scannable, "item_raw", options);
}
