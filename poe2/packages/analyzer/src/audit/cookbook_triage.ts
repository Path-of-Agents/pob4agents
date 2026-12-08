// SPDX-License-Identifier: GPL-3.0-only
import {
  type CookbookBuildSignals,
  EMPTY_COOKBOOK_RUNTIME_BUNDLE,
  matchCookbookForBuild,
  readOptionalBoolean,
  readStringOr,
} from "@pob4agents/core";
import { detectInstalledEnginePatch, getGameDataStore } from "@pob4agents/importers";
import type {
  CookbookCategory,
  CookbookRuntimeBundle,
  DiagnoseCookbookNote,
  RedTextModEntry,
  RedTextSourceKind,
} from "@pob4agents/schema";
import { TARGET_GAME_PATCH } from "../version_stamp.js";
import { readRecordArray, readStringArray } from "../worker_adapter.js";
import { makeRedTextEntry } from "./red_text_rules.js";

export interface EquippedItemTriggerInfo {
  readonly itemName?: string | undefined;
  readonly baseName?: string | undefined;
  readonly nameZh?: string | undefined;
}

export interface CookbookTriageInput {
  readonly probe: Readonly<Record<string, unknown>>;
  readonly skillGroups?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly equippedItems?: readonly EquippedItemTriggerInfo[] | undefined;
  readonly allocatedPassives?: readonly string[] | undefined;
  readonly ascendClassName?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly enginePatch?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly cookbookBundle?: CookbookRuntimeBundle | undefined;
  readonly lang?: string | undefined;
}

export interface CookbookTriageOutput {
  readonly gateEntries: readonly { readonly slug: string; readonly entry: RedTextModEntry }[];
  readonly notes: readonly DiagnoseCookbookNote[];
}

function pushNonEmpty(target: string[], raw: string | undefined): void {
  if (raw === undefined) {
    return;
  }
  const trimmed = raw.trim();
  if (trimmed.length > 0) {
    target.push(trimmed);
  }
}

export function collectCookbookSignalsFromBuild(input: CookbookTriageInput): CookbookBuildSignals {
  const skills: string[] = [];
  const items: string[] = [];
  const passives: string[] = [];

  for (const grp of input.skillGroups ?? []) {
    if (grp.enabled === false) {
      continue;
    }
    const g1 = readRecordArray(grp, "gems");
    const gems = g1.length > 0 ? g1 : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      pushNonEmpty(skills, readStringOr(gem, "nameSpec"));
      pushNonEmpty(skills, readStringOr(gem, "name"));
      pushNonEmpty(skills, readStringOr(gem, "nameZh"));
    }
  }
  for (const sk of readRecordArray(input.probe, "unsimulatedSkills")) {
    pushNonEmpty(skills, readStringOr(sk, "skillName"));
    pushNonEmpty(skills, readStringOr(sk, "skillNameZh"));
  }

  for (const eq of input.equippedItems ?? []) {
    pushNonEmpty(items, eq.itemName);
    pushNonEmpty(items, eq.baseName);
    pushNonEmpty(items, eq.nameZh);
  }
  for (const item of readRecordArray(input.probe, "items")) {
    if (readOptionalBoolean(item, "inWeaponSetActive") === false) {
      continue;
    }
    pushNonEmpty(items, readStringOr(item, "itemName"));
    pushNonEmpty(items, readStringOr(item, "itemNameZh"));
  }

  pushNonEmpty(passives, input.ascendClassName);
  pushNonEmpty(passives, readStringOr(input.probe, "ascendClassName"));
  pushNonEmpty(passives, readStringOr(input.probe, "ascendClassNameZh"));
  for (const cp of readStringArray(input.probe, "charmCorePassives")) {
    pushNonEmpty(passives, cp);
  }
  for (const node of readRecordArray(input.probe, "passives")) {
    pushNonEmpty(passives, readStringOr(node, "dn"));
    pushNonEmpty(passives, readStringOr(node, "dnZh"));
    pushNonEmpty(passives, readStringOr(node, "ascendancyName"));
    pushNonEmpty(passives, readStringOr(node, "ascendancyNameZh"));
  }
  for (const p of input.allocatedPassives ?? []) {
    pushNonEmpty(passives, p);
  }

  return { skills, items, passives };
}

function mapCookbookCategoryToSourceKind(category: CookbookCategory): RedTextSourceKind {
  switch (category) {
    case "unique":
      return "unique_item";
    case "ascendancy":
      return "ascendancy";
    case "keystone":
      return "keystone";
    default:
      return "skill_loop";
  }
}

function resolveRuntimeCookbookBundle(input: CookbookTriageInput): CookbookRuntimeBundle {
  if (input.cookbookBundle !== undefined) {
    return input.cookbookBundle;
  }
  try {
    return getGameDataStore({
      assetsDir: input.assetsDir,
      engineDir: input.engineDir,
    }).getCookbookBundle();
  } catch {
    return EMPTY_COOKBOOK_RUNTIME_BUNDLE;
  }
}

export function evaluateCookbookForBuild(input: CookbookTriageInput): CookbookTriageOutput {
  const bundle = resolveRuntimeCookbookBundle(input);
  if (bundle.entries.length === 0) {
    return { gateEntries: [], notes: [] };
  }
  const signals = collectCookbookSignalsFromBuild(input);
  if (signals.skills.length === 0 && signals.items.length === 0 && signals.passives.length === 0) {
    return { gateEntries: [], notes: [] };
  }

  const enginePatch =
    input.enginePatch ?? detectInstalledEnginePatch(input.engineDir) ?? TARGET_GAME_PATCH;
  const matched = matchCookbookForBuild(bundle, signals, { enginePatch });
  const preferZh = input.lang === undefined || input.lang.trim().toLowerCase().startsWith("zh");

  const gateEntries = matched.gates.map(({ entry }) => {
    const line = preferZh ? entry.summary_zh : entry.summary;
    const redEntry = makeRedTextEntry({
      kind: "cookbook_gate",
      tier: "core_suspect",
      sourceKind: mapCookbookCategoryToSourceKind(entry.category),
      sourceName: entry.title,
      sourceNameZh: entry.title_zh,
      line,
      parseFailure: "unsimulated",
      impactSummaryOverride: line,
      cookbookSlug: entry.slug,
      gateQuestion: entry.gate_question,
      gateQuestionZh: entry.gate_question_zh,
    });
    return { slug: entry.slug, entry: redEntry };
  });

  return {
    gateEntries,
    notes: matched.notes,
  };
}
