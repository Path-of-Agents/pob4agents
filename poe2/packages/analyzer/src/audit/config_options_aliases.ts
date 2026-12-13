// SPDX-License-Identifier: GPL-3.0-only
import { escapeRegExp } from "@pob4agents/core";
import type { RedTextModEntry, RedTextNativeConfigHint } from "@pob4agents/schema";
import { stripLeadingModTags } from "./red_text_rules.js";

export interface NativeConfigOptionMeta {
  readonly var: string;
  readonly type: string;
  readonly label: string;
  readonly tooltip?: string | undefined;
  readonly conditions: readonly string[];
  readonly skills: readonly string[];
  readonly nodes: readonly string[];
  readonly flags: readonly string[];
  readonly mults: readonly string[];
}

const NON_PLAYER_SUBJECT_RE = /\b(?:enem(?:y|ies)|targets?|companions?|minions?|all(?:y|ies))\b/i;
const ENEMY_VAR_TOKEN_RE = /(?:^enemy|Enemy)(?=[A-Z]|$)/;
const ENEMY_LABEL_RE =
  /\b(?:the\s+enemy|does\s+enemy|enemy\s+(?:has|is|on|in|affected|exited|entered|armour|base)|on\s+enemy)\b/i;
const PLAYER_ONLY_LABEL_RE = /\b(?:are\s+you|do\s+you|have\s+you|on\s+you|your\s+hits)\b/i;
const ENEMY_CONTEXT_RE = /\b(?:enem(?:y|ies)|targets?|foes?|monsters?|boss(?:es)?)\b/i;

const GENERIC_PHRASE_WORDS: ReadonlySet<string> = new Set([
  "a",
  "active",
  "always",
  "an",
  "and",
  "are",
  "as",
  "at",
  "attack",
  "be",
  "been",
  "boss",
  "buff",
  "by",
  "can",
  "cast",
  "chance",
  "chaos",
  "cold",
  "condition",
  "count",
  "crit",
  "critical",
  "damage",
  "debuff",
  "do",
  "does",
  "duration",
  "effect",
  "enemies",
  "enemy",
  "energy",
  "fire",
  "for",
  "from",
  "full",
  "gain",
  "has",
  "have",
  "hit",
  "in",
  "is",
  "kill",
  "killed",
  "life",
  "lightning",
  "low",
  "mana",
  "max",
  "maximum",
  "minion",
  "minions",
  "more",
  "moving",
  "multiplier",
  "nearby",
  "of",
  "on",
  "or",
  "override",
  "physical",
  "player",
  "presence",
  "recently",
  "self",
  "shield",
  "skill",
  "skills",
  "spell",
  "stack",
  "stacks",
  "stationary",
  "target",
  "the",
  "to",
  "totem",
  "used",
  "uses",
  "with",
  "you",
  "your",
]);

interface PhrasingBridgeRule {
  readonly pattern: RegExp;
  readonly vars: readonly string[];
  readonly requirePresence?: RegExp | undefined;
  readonly excludePattern?: RegExp | undefined;
}

/**
 * Verified phrasing bridges mapping PoE2 red-text wording to PoB2 `ConfigOptions.lua`
 * switch identifiers (e.g. "Reveal Weaknesses" / "Predatory Instinct" ->
 * `conditionEnemyHasOpenWeakness`). Every target `var` is strictly gated against the
 * dynamically loaded `ConfigOptions.lua` catalog so non-existent switches are never invented.
 */
const VERIFIED_PHRASING_BRIDGES: readonly PhrasingBridgeRule[] = [
  {
    pattern: /\b(?:reveal\s+weakness(?:es)?|open\s+weakness(?:es)?|predatory\s+instinct)\b/i,
    vars: ["conditionEnemyHasOpenWeakness"],
  },
  {
    pattern: /\bopen\s+weakness(?:es)?\b/i,
    requirePresence: /\b(?:presence|nearby)\b/i,
    vars: ["conditionOpenWeaknessEnemyPresence"],
  },
  {
    pattern: /\bcritical(?:ly)?\s+weak(?:ness)?\b/i,
    vars: ["conditionEnemyCriticalWeakness", "enemyCriticalWeaknessStacks"],
  },
  {
    pattern:
      /\b(?:withered\s+on\s+you|you\s+are\s+withered|inflicts?\s+withered\s+on\s+(?:you|yourself))\b/i,
    vars: ["multiplierWitheredStackCountSelf"],
  },
  {
    pattern: /\bwither(?:ed|ing)\b/i,
    excludePattern:
      /\b(?:withered\s+on\s+you|you\s+are\s+withered|inflicts?\s+withered\s+on\s+(?:you|yourself))\b/i,
    vars: ["multiplierWitheredStackCount"],
  },
  {
    pattern:
      /\b(?:armour\s+break|break(?:s|ing)?\s+armour|broken\s+armour|fully\s+broken(?:\s+armour)?|sundered\s+armour|riven\s+armour)\b/i,
    vars: ["conditionEnemyArmourBroken", "multiplierArmourBreak"],
  },
  {
    pattern: /\bimpale[ds]?\b/i,
    requirePresence: /\brecently\b/i,
    vars: ["conditionImpaledRecently", "multiplierImpalesOnEnemy"],
  },
  {
    pattern: /\bimpale[ds]?\b/i,
    excludePattern: /\brecently\b/i,
    vars: ["multiplierImpalesOnEnemy"],
  },
  {
    pattern: /\bfire\s+exposure\b|\bexposed\s+to\s+fire\b/i,
    vars: ["conditionEnemyFireExposure"],
  },
  {
    pattern: /\bcold\s+exposure\b|\bexposed\s+to\s+cold\b/i,
    vars: ["conditionEnemyColdExposure"],
  },
  {
    pattern: /\blightning\s+exposure\b|\bexposed\s+to\s+lightning\b/i,
    vars: ["conditionEnemyLightningExposure"],
  },
  {
    pattern:
      /\belemental\s+exposure\b|\binflict(?:s|ed|ing)?\s+exposure\b|\beffect\s+of\s+exposure\b/i,
    excludePattern:
      /\b(?:fire|cold|lightning)\s+exposure\b|\bexposed\s+to\s+(?:fire|cold|lightning)\b/i,
    vars: [
      "conditionEnemyFireExposure",
      "conditionEnemyColdExposure",
      "conditionEnemyLightningExposure",
    ],
  },
  {
    pattern: /\barcane\s+surge\b/i,
    vars: ["buffArcaneSurge"],
  },
  {
    pattern:
      /\b(?:when|while)\s+you\s+(?:are\s+)?(?:on|at)\s+low\s+life\b|\byou\s+(?:are|count\s+as)\s+(?:on\s+)?low\s+life\b|\byou\s+are\s+hit\s+by\s+an\s+enemy\s+when\s+on\s+low\s+life\b/i,
    vars: ["conditionLowLife"],
  },
  {
    pattern: /\b(?:when\s+(?:on|at)|while\s+(?:on|at)|counts?\s+as)\s+low\s+life\b/i,
    excludePattern: NON_PLAYER_SUBJECT_RE,
    vars: ["conditionLowLife"],
  },
  {
    pattern:
      /\b(?:enem(?:y|ies)|targets?)\s+(?:that\s+are\s+)?(?:on|at|counts?\s+as)\s+low\s+life\b|\bagainst\s+(?:enem(?:y|ies)|targets?)\s+(?:on|at)\s+low\s+life\b|\blow\s+life\s+(?:enem(?:y|ies)|targets?)\b/i,
    vars: ["conditionEnemyLowLife"],
  },
  {
    pattern:
      /\b(?:when|while)\s+you\s+(?:are\s+)?(?:on|at)\s+full\s+life\b|\byou\s+(?:are|count\s+as)\s+(?:on\s+)?full\s+life\b|\byou\s+are\s+hit\s+by\s+an\s+enemy\s+when\s+on\s+full\s+life\b/i,
    vars: ["conditionFullLife"],
  },
  {
    pattern: /\b(?:when\s+(?:on|at)|while\s+(?:on|at)|counts?\s+as)\s+full\s+life\b/i,
    excludePattern: NON_PLAYER_SUBJECT_RE,
    vars: ["conditionFullLife"],
  },
  {
    pattern:
      /\b(?:enem(?:y|ies)|targets?)\s+(?:that\s+are\s+)?(?:on|at|counts?\s+as)\s+full\s+life\b|\bagainst\s+(?:enem(?:y|ies)|targets?)\s+(?:on|at)\s+full\s+life\b|\bfull\s+life\s+(?:enem(?:y|ies)|targets?)\b|\bopening\s+blows?\b/i,
    vars: ["conditionEnemyFullLife"],
  },
  {
    pattern: /\bheavy\s+stun(?:ned|ning|s)?\b/i,
    vars: ["conditionEnemyHeavyStunned"],
  },
  {
    pattern: /\bparr(?:y|ied|ying)\b/i,
    vars: ["parryActive", "conditionParriedRecently"],
  },
  {
    pattern: /\bdodge\s+roll(?:ed|ing|s)?\b/i,
    vars: ["conditionInDodgeRoll", "conditionDodgeRolledRecently"],
  },
  {
    pattern: /\bconsecrated\s+ground\b/i,
    excludePattern: /\b(?:enem(?:y|ies)|targets?)\s+(?:are\s+)?on\s+consecrated\s+ground\b/i,
    vars: ["conditionOnConsecratedGround"],
  },
  {
    pattern: /\bconsecrated\s+ground\b/i,
    requirePresence: ENEMY_CONTEXT_RE,
    excludePattern: /\b(?:(?:while|when)\s+)?you\s+are\s+on\s+consecrated\s+ground\b/i,
    vars: ["conditionEnemyOnConsecratedGround"],
  },
  {
    pattern: /\bcovered\s+in\s+ash\b/i,
    vars: ["conditionEnemyCoveredInAsh"],
  },
  {
    pattern: /\bcovered\s+in\s+frost\b/i,
    vars: ["conditionEnemyCoveredInFrost"],
  },
  {
    pattern: /\bunnerve[ds]?\b/i,
    vars: ["conditionEnemyUnnerved"],
  },
  {
    pattern: /\bunravelling\b/i,
    vars: ["conditionUnravelling"],
  },
  {
    pattern: /\beldritch\s+empowerment\b/i,
    vars: ["eldritchEmpowermentSacrifice"],
  },
  {
    pattern: /\bunwilling\s+offering\b/i,
    vars: ["unwillingOfferingPower"],
  },
  {
    pattern: /\beverlasting\s+sacrifice\b/i,
    vars: ["EverlastingSacrifice"],
  },
  {
    pattern: /\bscavenged\s+plating\b/i,
    vars: ["scavengedPlatingStacks"],
  },
  {
    pattern: /\bwarcry\s+power\b/i,
    vars: ["multiplierWarcryPower"],
  },
  {
    pattern: /\bunbound\s+avatar\b|\bare\s+you\s+unbound\b|\bwhile\s+unbound\b/i,
    vars: ["Unbound"],
  },
  {
    pattern:
      /\b(?:combo\s+stacks?|consume(?:s|d)?\s+(?:all\s+)?combo|at\s+maximum\s+combo|per\s+combo)\b/i,
    vars: ["multiplierCombo"],
  },
  {
    pattern:
      /\b(?:infusion\s+consumed|consume[sd]?\s+(?:an?\s+)?(?:(?:cold|fire|lightning|elemental)\s+)?infusion)\b/i,
    vars: ["conditionInfusionConsumedRecently"],
  },
  {
    pattern: /\bonslaught\b/i,
    vars: ["buffOnslaught"],
  },
  {
    pattern: /\bunholy\s+might\b/i,
    vars: ["buffUnholyMight"],
  },
  {
    pattern: /\btailwind\b/i,
    vars: ["multiplierTailwind"],
  },
  {
    pattern:
      /\b(?:maximum\s+rage|per\s+(?:\d+\s+)?rage|while\s+(?:you\s+have|at)\s+(?:maximum\s+)?rage|gain(?:s|ed)?\s+\d+\s+rage)\b/i,
    vars: ["multiplierRage"],
  },
  {
    pattern: /\baggravat(?:e|ed|es|ing)\s+bleed(?:ing)?\b/i,
    vars: ["conditionBleedAggravated"],
  },
  {
    pattern: /\bdaze[ds]?\b/i,
    vars: ["conditionEnemyDazed"],
  },
  {
    pattern: /\bpinned\b|\binflict(?:s|ed|ing)?\s+pin\b/i,
    vars: ["conditionEnemyPinned"],
  },
  {
    pattern: /\belectrocut(?:e|ed|ing|ion)\b/i,
    vars: ["conditionEnemyElectrocuted"],
  },
  {
    pattern: /\bmaim(?:ed|s|ing)?\b/i,
    vars: ["conditionEnemyMaimed"],
  },
  {
    pattern: /\bintimidat(?:e|ed|es|ing)\b/i,
    vars: ["conditionEnemyIntimidated"],
  },
  {
    pattern: /\bhinder(?:ed|s|ing)?\b/i,
    vars: ["conditionEnemyHindered"],
  },
  {
    pattern: /\bhazards?\b/i,
    vars: ["conditionEnemyAffectedByHazardRecently", "multiplierHazardsTriggeredRecently"],
  },
  {
    pattern: /\b(?:planted\s+banner|banner\s+(?:aura|planted|valour|glory))\b/i,
    vars: ["bannerPlanted", "bannerValour"],
  },
  {
    pattern:
      /\b(?:per\s+(?:active|summoned)\s+totem|while\s+you\s+have\s+a\s+totem|summoned\s+(?:a\s+)?totem\s+recently)\b/i,
    vars: ["conditionHaveTotem", "TotemsSummoned", "conditionSummonedTotemRecently"],
  },
  {
    pattern: /\bcompanion(?:s)?\s+in\s+your\s+presence\b/i,
    vars: ["companionInPresence"],
  },
  {
    pattern: /\bdemon\s+form\b|\bdemonflame\b/i,
    vars: ["inDemonForm", "demonFormStacks"],
  },
  {
    pattern: /\b(?:embrace\s+the\s+night|nightguard)\b/i,
    vars: ["reservedNightguard", "reservedDarkness"],
  },
];

function splitCamelToPhrase(token: string): string {
  const stripped = token
    .replace(/^Condition:/i, "")
    .replace(/^(?:Can|Has|Uses|Apply|Is|EnemyHas|Condition|Multiplier|Buff|Override)/i, "")
    .replace(/^Enemy(?=[A-Z])/, "");
  return stripped
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isDistinctivePhrase(phrase: string): boolean {
  const words = phrase
    .toLowerCase()
    .split(/[^a-z0-9']+/)
    .filter((w) => w.length > 1);
  if (words.length === 0) {
    return false;
  }
  const meaningful = words.filter((w) => !GENERIC_PHRASE_WORDS.has(w));
  if (meaningful.length >= 2) {
    return true;
  }
  return words.length === 1 && meaningful.length === 1 && (meaningful[0]?.length ?? 0) >= 9;
}

function isEnemyTargetedOption(opt: NativeConfigOptionMeta): boolean {
  return ENEMY_VAR_TOKEN_RE.test(opt.var) || ENEMY_LABEL_RE.test(opt.label);
}

function isPlayerOnlyOption(opt: NativeConfigOptionMeta): boolean {
  return !isEnemyTargetedOption(opt) && PLAYER_ONLY_LABEL_RE.test(opt.label);
}

function containsWholePhrase(haystackLower: string, phrase: string): boolean {
  const norm = phrase.trim().toLowerCase();
  if (norm.length < 4 || !haystackLower.includes(norm)) {
    return false;
  }
  const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(norm)}(?![a-z0-9])`, "i");
  return re.test(haystackLower);
}

function matchesDynamicPhraseForScope(
  haystackLower: string,
  phrase: string,
  enemyTargeted: boolean,
  playerOnly: boolean,
  hasEnemyContext: boolean,
): boolean {
  if (!containsWholePhrase(haystackLower, phrase)) {
    return false;
  }
  const escaped = escapeRegExp(phrase.trim().toLowerCase());
  if (enemyTargeted) {
    if (!hasEnemyContext) {
      return false;
    }
    const playerClauseRe = new RegExp(`\\byou (?:are|have) ${escaped}(?![a-z0-9])`, "i");
    const nonPlayerClauseRe = new RegExp(
      `(?<!\\byou are )(?<!\\byou have )(?<![a-z0-9])${escaped}(?![a-z0-9])`,
      "i",
    );
    if (playerClauseRe.test(haystackLower) && !nonPlayerClauseRe.test(haystackLower)) {
      return false;
    }
  } else if (playerOnly) {
    const enemyClauseRe = new RegExp(
      `\\b(?:enem(?:y|ies)|targets?|companions?|minions?|all(?:y|ies)) (?:are )?${escaped}(?![a-z0-9])`,
      "i",
    );
    const nonEnemyClauseRe = new RegExp(
      `(?<!\\benemies )(?<!\\benemy )(?<!\\benemies are )(?<!\\benemy is )(?<!\\btargets )(?<!\\btarget )(?<![a-z0-9])${escaped}(?![a-z0-9])`,
      "i",
    );
    if (enemyClauseRe.test(haystackLower) && !nonEnemyClauseRe.test(haystackLower)) {
      return false;
    }
  }
  return true;
}

function buildConfigHintNote(meta: NativeConfigOptionMeta, visible: boolean | undefined): string {
  const visTag = visible === true ? "（当前构筑已在 Configuration 中显示该开关）" : "";
  return `PoB2 ConfigOptions.lua 已有原生条件开关 \`${meta.var}\`（${meta.label}），可直接在 Configuration 中配置模拟，非完全无解红字${visTag}。`;
}

export function matchRedTextToNativeConfigHints(
  entry: Pick<RedTextModEntry, "kind" | "sourceKind" | "sourceName" | "line" | "lines">,
  catalog: readonly NativeConfigOptionMeta[],
  visibleByVar?: ReadonlyMap<string, boolean>,
): readonly RedTextNativeConfigHint[] {
  if (
    catalog.length === 0 ||
    entry.kind === "invalid_custom_mod" ||
    entry.kind === "untranslated_item"
  ) {
    return [];
  }

  const byVar = new Map<string, NativeConfigOptionMeta>();
  for (const opt of catalog) {
    byVar.set(opt.var, opt);
  }

  const allLines = entry.lines !== undefined && entry.lines.length > 0 ? entry.lines : [entry.line];
  const cleanedLines = allLines.map((ln) => stripLeadingModTags(ln));
  const sourceShort = entry.sourceName.includes(":")
    ? entry.sourceName.split(":").slice(1).join(":").trim() || entry.sourceName
    : entry.sourceName;
  const searchText = `${sourceShort}\n${cleanedLines.join("\n")}`;
  const searchLower = searchText.toLowerCase().replace(/[ \t]+/g, " ");
  const sourceLower = sourceShort.toLowerCase();
  const hasEnemyContext = ENEMY_CONTEXT_RE.test(searchText);

  const matchedVars = new Map<string, number>();
  const addMatch = (varName: string, score: number): void => {
    if (!byVar.has(varName)) {
      return;
    }
    const prev = matchedVars.get(varName) ?? 0;
    if (score > prev) {
      matchedVars.set(varName, score);
    }
  };

  // 1. Verified semantic alias bridges (strictly gated by presence in parsed ConfigOptions.lua)
  for (const bridge of VERIFIED_PHRASING_BRIDGES) {
    if (!bridge.pattern.test(searchText)) {
      continue;
    }
    if (bridge.requirePresence !== undefined && !bridge.requirePresence.test(searchText)) {
      continue;
    }
    if (bridge.excludePattern?.test(searchText)) {
      continue;
    }
    for (const v of bridge.vars) {
      addMatch(v, visibleByVar?.get(v) === true ? 120 : 100);
    }
  }

  // 2. Dynamic anchor discovery directly from parsed ConfigOptions.lua (1.0 forward-compatible)
  for (const opt of catalog) {
    const isVisible = visibleByVar?.get(opt.var) === true;
    const enemyTargeted = isEnemyTargetedOption(opt);
    const playerOnly = isPlayerOnlyOption(opt);
    for (const nodeName of opt.nodes) {
      if (nodeName.length >= 4 && containsWholePhrase(sourceLower, nodeName)) {
        addMatch(opt.var, isVisible ? 130 : 110);
      }
    }
    for (const skillName of opt.skills) {
      if (
        entry.sourceKind === "skill_loop" &&
        skillName.length >= 4 &&
        containsWholePhrase(sourceLower, skillName)
      ) {
        addMatch(opt.var, isVisible ? 125 : 105);
      }
    }
    for (const rawAnchor of [...opt.flags, ...opt.conditions, ...opt.mults]) {
      const phrase = splitCamelToPhrase(rawAnchor);
      if (
        isDistinctivePhrase(phrase) &&
        matchesDynamicPhraseForScope(
          searchLower,
          phrase,
          enemyTargeted,
          playerOnly,
          hasEnemyContext,
        )
      ) {
        addMatch(opt.var, isVisible ? 95 : 80);
      }
    }
    const varPhrase = splitCamelToPhrase(opt.var);
    if (
      isDistinctivePhrase(varPhrase) &&
      matchesDynamicPhraseForScope(
        searchLower,
        varPhrase,
        enemyTargeted,
        playerOnly,
        hasEnemyContext,
      )
    ) {
      addMatch(opt.var, isVisible ? 90 : 75);
    }
  }

  if (matchedVars.size === 0) {
    return [];
  }

  const ranked = [...matchedVars.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3);

  const hints: RedTextNativeConfigHint[] = [];
  for (const [varName] of ranked) {
    const meta = byVar.get(varName);
    if (meta === undefined) {
      continue;
    }
    hints.push({
      var: meta.var,
      label: meta.label,
      type: meta.type,
      note: buildConfigHintNote(meta, visibleByVar?.get(meta.var)),
    });
  }
  return hints;
}
