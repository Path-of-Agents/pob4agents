// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, err, ok, type Result } from "@pob4agents/core";
import type { Realm } from "../shared/guards.js";
import { resolveSemanticIntent } from "../tablet/meta_resolver.js";
import { parseStrategy } from "../tablet/plan.js";
import type { RealmMeta, TabletStrategy } from "../tablet/types.js";
import {
  assembleBoundedRegex,
  greedySetCover,
  gteIntRegex,
  lteIntRegex,
  runeCount,
} from "./compressor.js";
import {
  MAX_REGEX_CHARS,
  type RegexCompileResult,
  type StarterVendorRegexOptions,
  type TabletRegexPreset,
  type WaystoneBricksDoc,
  type WaystoneBuildProfile,
} from "./types.js";
import {
  listWaystoneBricks,
  resolveWaystoneBrickKey,
  WAYSTONE_BRICK_ALIASES,
  type WaystoneBrickListItem,
  type WaystoneBrickListResult,
} from "./waystone_bricks.js";

export {
  listWaystoneBricks,
  resolveWaystoneBrickKey,
  WAYSTONE_BRICK_ALIASES,
  type WaystoneBrickListItem,
  type WaystoneBrickListResult,
};

const REALM_NUMERIC_PREFIX: Readonly<Record<Realm, readonly [string, string]>> = {
  intl: ["qu.*", "pack.*"],
  tw: ["數量.*", "群大小.*"],
  cn: ["数量.*", "群规模.*"],
};

const REALM_LEVEL_PREFIX: Readonly<Record<Realm, string>> = {
  intl: "lev.*:",
  tw: "需求.*等級",
  cn: "需求.*等级",
};

// Patch 1.0 keeps 10-use Tablets, Waystones, and Map Device slotting; Waystone tooltips also
// display target area monster level, City biomes no longer roll Ancient modifiers, and
// Conquerors of Wraeclast adds Commander Atlas clearing as an additional Waystone consumption path.
const REALM_FULL_CHARGE_REGEX: Readonly<Record<Realm, string>> = {
  intl: '"10 uses"',
  tw: '"剩餘10次"',
  cn: '"剩余次数：10"',
};

const STRATEGY_REGEX_INTENTS: Readonly<Record<TabletStrategy, readonly string[]>> = {
  breach: ["breach_wombgifts", "breach_hiveblood", "monster_effectiveness", "breach_rare_eff"],
  ritual: ["ritual_extra_reroll", "ritual_omen", "ritual_zero_reroll", "ritual_tribute"],
  abyss: ["abyss_desecrated", "abyss_double_rewards", "abyss_depths", "abyss_extra"],
  delirium: ["delirium_pause", "delirium_splinters", "delirium_duration"],
  expedition: ["expedition_duplicate_runic", "expedition_logbooks", "expedition_verisium"],
  // Note (1.0 PN): Tablet waystone-quantity mods no longer boost the 5 Boss Fragment drops
  // (only Waystone's own mods apply); boss_waystones remains for general map/waystone sustain.
  boss: ["boss_quantity", "boss_rarity", "boss_waystones"],
  temple: ["temple_crystal", "temple_pack_size", "temple_rare_chests"],
  xp: ["experience", "pack_size", "magic_monsters"],
  safe: ["rare_monsters", "waystone_quantity", "safe_shrine", "safe_strongbox"],
};

const VENDOR_PRESET_TOKENS: Readonly<Record<Realm, Readonly<Record<string, string>>>> = {
  intl: {
    movement_speed: "mov",
    max_life: "m li",
    elemental_res: "resist",
    spirit: "spir",
    skill_level: "level of",
    sockets: "s-s",
    attack_speed: "att.*sp",
    cast_speed: "cas.*sp",
  },
  tw: {
    movement_speed: "移動速度",
    max_life: "最大生命",
    elemental_res: "抗性",
    spirit: "精魂",
    skill_level: "技能等級",
    sockets: "s-s",
    attack_speed: "攻擊速度",
    cast_speed: "施放速度",
  },
  cn: {
    movement_speed: "移动速度",
    max_life: "最大生命",
    elemental_res: "抗性",
    spirit: "精魂",
    skill_level: "技能等级",
    sockets: "s-s",
    attack_speed: "攻击速度",
    cast_speed: "施法速度",
  },
};

export function deriveWaystoneBricksForBuild(profile: WaystoneBuildProfile): readonly string[] {
  const keys: string[] = [];
  const pushUnique = (key: string): void => {
    if (!keys.includes(key)) {
      keys.push(key);
    }
  };

  if (profile.bloodMagic === true || profile.reliesOnRegen === true) {
    pushUnique("no_regen");
    pushUnique("less_recovery");
  }
  const overcap = profile.overcapPct ?? 20;
  if (overcap < 15) {
    pushUnique("ele_weakness");
    pushUnique("minus_max_res");
    pushUnique("ele_pen");
    pushUnique("random_mods");
  }
  if (profile.chaosInoculation !== true && (profile.chaosResist ?? 75) < 50) {
    pushUnique("extra_chaos");
    pushUnique("random_mods");
  }
  if (profile.reliesOnArmour === true) {
    pushUnique("less_armour");
  }
  if (profile.reliesOnEvasion === true) {
    pushUnique("less_evasion");
  }
  return keys;
}

export interface CompileWaystoneOptions {
  readonly bricksDoc: WaystoneBricksDoc;
  readonly realm: Realm;
  readonly avoidKeys?: readonly string[] | undefined;
  readonly buildProfile?: WaystoneBuildProfile | undefined;
  readonly minQuant?: number | undefined;
  readonly minPack?: number | undefined;
  readonly maxChars?: number | undefined;
}

export function compileWaystoneRegex(opts: CompileWaystoneOptions): Result<RegexCompileResult> {
  const brickMap = new Map<string, string>();
  for (const b of opts.bricksDoc.bricks) {
    brickMap.set(b.key, b[opts.realm]);
  }

  const combinedKeys: string[] = [];
  for (const key of opts.avoidKeys ?? []) {
    const clean = key.trim();
    if (clean.length === 0) {
      continue;
    }
    const resolved = resolveWaystoneBrickKey(clean, opts.bricksDoc);
    if (resolved === null) {
      return err(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Unknown waystone brick key: ${echoArg(clean)}. Run 'pob2 regex waystone --list' to view supported keys and aliases.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
    }
    if (!combinedKeys.includes(resolved)) {
      combinedKeys.push(resolved);
    }
  }
  if (opts.buildProfile !== undefined) {
    for (const derived of deriveWaystoneBricksForBuild(opts.buildProfile)) {
      if (brickMap.has(derived) && !combinedKeys.includes(derived)) {
        combinedKeys.push(derived);
      }
    }
  }

  const targets: Array<readonly [string, string]> = [];
  for (const clean of combinedKeys) {
    const text = brickMap.get(clean);
    if (text === undefined) {
      return err(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Unknown waystone brick key: ${echoArg(clean)}. Run 'pob2 regex waystone --list' to view supported keys and aliases.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
    }
    targets.push([clean, text]);
  }

  const targetSet = new Set(targets.map(([k]) => k));
  const decoys: string[] = opts.bricksDoc.decoys.map((d) => d[opts.realm]);
  for (const b of opts.bricksDoc.bricks) {
    if (!targetSet.has(b.key)) {
      decoys.push(b[opts.realm]);
    }
  }

  const [qPref, pPref] = REALM_NUMERIC_PREFIX[opts.realm];
  const sc = greedySetCover(targets, decoys);
  const extraBlocks: Array<readonly [string, string]> = [];
  let qRe: string | null = null;
  let pRe: string | null = null;

  if (opts.minQuant !== undefined && opts.minQuant > 0) {
    qRe = gteIntRegex(opts.minQuant);
    extraBlocks.push([`min_quant:${opts.minQuant}`, `"${qPref}(${qRe})"`]);
  }
  if (opts.minPack !== undefined && opts.minPack > 0) {
    pRe = gteIntRegex(opts.minPack);
    extraBlocks.push([`min_pack:${opts.minPack}`, `"${pPref}(${pRe})"`]);
  }

  const maxChars = Math.min(MAX_REGEX_CHARS, Math.max(1, opts.maxChars ?? MAX_REGEX_CHARS));
  const assembled = assembleBoundedRegex(sc.selected, sc.omitted, true, extraBlocks, maxChars);

  return ok({
    ok: true,
    game: "poe2",
    realm: opts.realm,
    mode: "waystone",
    strategy: null,
    avoid: targets.map(([k]) => k),
    regex: assembled.regex,
    charCount: runeCount(assembled.regex),
    maxChars,
    truncated: assembled.truncated,
    coveredTargets: assembled.covered,
    omittedTargets: assembled.omitted,
    terms: assembled.terms,
    numericFilters: {
      minQuant: opts.minQuant ?? null,
      minQuantRegex: qRe,
      minPack: opts.minPack ?? null,
      minPackRegex: pRe,
      ...(opts.buildProfile?.maxLevel !== undefined
        ? {
            maxLevel: opts.buildProfile.maxLevel,
            maxLevelRegex: lteIntRegex(opts.buildProfile.maxLevel),
          }
        : {}),
      ...(opts.buildProfile?.currency !== undefined
        ? { currency: opts.buildProfile.currency }
        : {}),
    },
  });
}

export interface CompileTabletRegexOptions {
  readonly strategyRaw: string;
  readonly realm: Realm;
  readonly targetMeta: RealmMeta;
  readonly intlMeta: RealmMeta;
  readonly preset?: TabletRegexPreset | undefined;
  readonly maxChars?: number | undefined;
}

export function compileTabletRegex(opts: CompileTabletRegexOptions): Result<RegexCompileResult> {
  const stratRes = parseStrategy(opts.strategyRaw);
  if (!stratRes.ok) {
    return stratRes;
  }
  const strategy = stratRes.value;
  const preset = opts.preset ?? "strategy";
  const maxChars = Math.min(MAX_REGEX_CHARS, Math.max(1, opts.maxChars ?? MAX_REGEX_CHARS));

  if (preset === "full_charge") {
    const fullStr = REALM_FULL_CHARGE_REGEX[opts.realm];
    return ok({
      ok: true,
      game: "poe2",
      realm: opts.realm,
      mode: "tablet",
      strategy,
      avoid: [],
      regex: fullStr,
      charCount: runeCount(fullStr),
      maxChars,
      truncated: false,
      coveredTargets: ["full_charge_10"],
      omittedTargets: [],
      terms: [fullStr.replaceAll('"', "")],
      numericFilters: {
        minQuant: null,
        minQuantRegex: null,
        minPack: null,
        minPackRegex: null,
      },
    });
  }

  const intentList =
    preset === "safe_exclude"
      ? ["extra_random_mods", "unique_extra_mod"]
      : STRATEGY_REGEX_INTENTS[strategy];

  const targets: Array<readonly [string, string]> = [];
  const targetIds = new Set<string>();
  const missingIntents: string[] = [];

  for (const intent of intentList) {
    const resolved = resolveSemanticIntent(intent, opts.targetMeta, opts.intlMeta);
    if (resolved === null) {
      missingIntents.push(intent);
      continue;
    }
    targets.push([intent, resolved.text]);
    targetIds.add(resolved.id);
  }

  const decoys: string[] = [];
  const seenDecoys = new Set<string>();
  const mapRe = /\b(map|area|tablet|breach|ritual|abyss|delirium|expedition|boss|beacon)\b/i;
  for (const entry of opts.intlMeta.explicitEntries) {
    if (targetIds.has(entry.id) || seenDecoys.has(entry.id)) {
      continue;
    }
    if (mapRe.test(entry.text)) {
      seenDecoys.add(entry.id);
      decoys.push(opts.targetMeta.explicitById.get(entry.id) ?? entry.text);
    }
  }

  const sc = greedySetCover(targets, decoys);
  const negated = preset === "safe_exclude";
  const assembled = assembleBoundedRegex(
    sc.selected,
    [...missingIntents, ...sc.omitted],
    negated,
    [],
    maxChars,
  );

  return ok({
    ok: true,
    game: "poe2",
    realm: opts.realm,
    mode: "tablet",
    strategy,
    avoid: negated ? targets.map(([k]) => k) : [],
    regex: assembled.regex,
    charCount: runeCount(assembled.regex),
    maxChars,
    truncated: assembled.truncated,
    coveredTargets: assembled.covered,
    omittedTargets: assembled.omitted,
    terms: assembled.terms,
    numericFilters: {
      minQuant: null,
      minQuantRegex: null,
      minPack: null,
      minPackRegex: null,
    },
  });
}

export function compileStarterVendorRegex(
  opts: StarterVendorRegexOptions,
): Result<RegexCompileResult> {
  const maxChars = Math.min(MAX_REGEX_CHARS, Math.max(1, opts.maxChars ?? MAX_REGEX_CHARS));
  const tokenDict = VENDOR_PRESET_TOKENS[opts.realm];

  const defaultWanted =
    opts.buildProfile?.chaosInoculation === true
      ? ["movement_speed", "elemental_res", "spirit", "sockets"]
      : ["movement_speed", "max_life", "elemental_res", "sockets"];
  const wantedKeys =
    opts.wantedKeys !== undefined && opts.wantedKeys.length > 0 ? opts.wantedKeys : defaultWanted;

  const selected: Array<readonly [string, readonly string[]]> = [];
  const missing: string[] = [];
  for (const key of wantedKeys) {
    const clean = key.trim().toLowerCase();
    const tok = tokenDict[clean];
    if (tok !== undefined) {
      selected.push([tok, [clean]]);
    } else if (clean.length > 0) {
      missing.push(clean);
    }
  }

  const extraBlocks: Array<readonly [string, string]> = [];
  let maxLevelRegex: string | null = null;
  if (opts.maxLevel !== undefined) {
    if (!Number.isInteger(opts.maxLevel) || opts.maxLevel < 1 || opts.maxLevel > 100) {
      return err(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Invalid --max-level value: ${opts.maxLevel} (expected integer 1..100)`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
    }
    maxLevelRegex = lteIntRegex(opts.maxLevel);
    const lvlPref = REALM_LEVEL_PREFIX[opts.realm];
    extraBlocks.push([`max_level:${opts.maxLevel}`, `"${lvlPref}(${maxLevelRegex})$"`]);
  }

  const assembled = assembleBoundedRegex(selected, missing, false, extraBlocks, maxChars);

  return ok({
    ok: true,
    game: "poe2",
    realm: opts.realm,
    mode: "vendor",
    strategy: null,
    avoid: opts.avoidKeys ? [...opts.avoidKeys] : [],
    regex: assembled.regex,
    charCount: runeCount(assembled.regex),
    maxChars,
    truncated: assembled.truncated,
    coveredTargets: assembled.covered,
    omittedTargets: assembled.omitted,
    terms: assembled.terms,
    numericFilters: {
      minQuant: null,
      minQuantRegex: null,
      minPack: null,
      minPackRegex: null,
      maxLevel: opts.maxLevel ?? null,
      maxLevelRegex,
      currency: opts.currency ?? null,
    },
  });
}
