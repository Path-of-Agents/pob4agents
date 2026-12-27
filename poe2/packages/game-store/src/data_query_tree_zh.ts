// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { foldHan, hasStrictTraditionalHan, isRecord, stripUtf8Bom } from "@pob4agents/core";
import {
  POE2_CLASSES_AND_ASCENDANCIES_I18N,
  POE2_NON_ANOINTABLE_NOTABLES_I18N,
  resolvePoe1ZhAlias,
  searchPoe2ClassOrAscendancyI18n,
} from "@pob4agents/game-data";
import { resolveGameDir } from "@pob4agents/lua-bridge";
import type { GameDataStore } from "./store.js";

const MAX_PASSIVES_JSON_BYTES = 16 * 1024 * 1024;
const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Compact, compliance-clean Chinese mechanics -> English passive tree stat phrase table.
 * All keys are simplified Han (`foldHan`) and sorted longest-first for greedy span matching.
 */
const ZH_TREE_TERM_TABLE: ReadonlyArray<readonly [string, string]> = Object.entries({
  最大生命: "maximum life",
  生命上限: "maximum life",
  最大魔力: "maximum mana",
  魔力上限: "maximum mana",
  最大能量护盾: "maximum energy shield",
  能量护盾上限: "maximum energy shield",
  最大怒火: "maximum rage",
  怒火上限: "maximum rage",
  所有元素抗性: "all elemental resistances",
  元素抗性: "elemental resistance",
  混沌抗性: "chaos resistance",
  火焰抗性: "fire resistance",
  冰霜抗性: "cold resistance",
  闪电抗性: "lightning resistance",
  能量护盾: "energy shield",
  护盾充能: "energy shield recharge",
  攻击速度: "attack speed",
  施法速度: "cast speed",
  移动速度: "movement speed",
  技能速度: "skill speed",
  暴击伤害加成: "critical damage bonus",
  暴击伤害: "critical damage",
  暴击几率: "critical hit chance",
  暴击率: "critical hit chance",
  物理伤害: "physical damage",
  元素伤害: "elemental damage",
  火焰伤害: "fire damage",
  冰霜伤害: "cold damage",
  闪电伤害: "lightning damage",
  混沌伤害: "chaos damage",
  法术伤害: "spell damage",
  攻击伤害: "attack damage",
  近战伤害: "melee damage",
  投射物伤害: "projectile damage",
  范围伤害: "area damage",
  持续伤害: "damage over time",
  召唤生物: "minion",
  护甲破损: "armour break",
  护甲粉碎: "armour break",
  重度晕眩: "heavy stun",
  重晕: "heavy stun",
  眩晕积蓄: "stun buildup",
  冰冻积蓄: "freeze buildup",
  流血几率: "chance to bleed",
  点燃几率: "chance to ignite",
  中毒几率: "chance to poison",
  感电几率: "chance to shock",
  生命偷取: "life leech",
  魔力偷取: "mana leech",
  生命回复: "life regeneration",
  生命再生: "life regeneration",
  魔力回复: "mana regeneration",
  魔力再生: "mana regeneration",
  魔力消耗: "mana cost",
  精魂保留: "spirit reservation",
  范围效果: "area of effect",
  技能持续时间: "skill effect duration",
  持续时间: "duration",
  冷却恢复: "cooldown recovery",
  格挡几率: "block chance",
  格挡率: "block chance",
  偏转值: "deflection",
  最大狂怒球: "maximum frenzy charge",
  最大暴击球: "maximum power charge",
  最大能量球: "maximum power charge",
  最大耐力球: "maximum endurance charge",
  狂怒球: "frenzy charge",
  暴击球: "power charge",
  能量球: "power charge",
  耐力球: "endurance charge",
  充能球: "charge",
  全属性: "all attributes",
  投射物: "projectile",
  异常状态: "ailment",
  药剂充能: "flask charge",
  怒火: "rage",
  余震: "aftershock",
  精魂: "spirit",
  护甲: "armour",
  闪避: "evasion",
  格挡: "block",
  偏转: "deflection",
  护盾: "energy shield",
  暴击: "critical",
  爆伤: "critical damage",
  攻速: "attack speed",
  施速: "cast speed",
  移速: "movement speed",
  跑速: "movement speed",
  眩晕: "stun",
  流血: "bleed",
  点燃: "ignite",
  中毒: "poison",
  感电: "shock",
  触电: "electrocute",
  冰冻: "freeze",
  冰缓: "chill",
  穿刺: "impale",
  致盲: "blind",
  威吓: "intimidate",
  凋零: "wither",
  终结: "culling strike",
  偷取: "leech",
  穿透: "penetration",
  穿抗: "penetration",
  图腾: "totem",
  战吼: "warcry",
  诅咒: "curse",
  印记: "mark",
  光环: "aura",
  护符: "charm",
  药剂: "flask",
  力量: "strength",
  敏捷: "dexterity",
  智慧: "intelligence",
  生命: "life",
  魔力: "mana",
  抗性: "resistance",
  全抗: "elemental resistance",
  火抗: "fire resistance",
  冰抗: "cold resistance",
  电抗: "lightning resistance",
  混抗: "chaos resistance",
  命中: "accuracy",
  近战: "melee",
  法术: "spell",
  攻击: "attack",
  细杖: "quarterstaff",
  长矛: "spear",
  弩: "crossbow",
  法杖: "wand",
  权杖: "sceptre",
  弓: "bow",
  锤: "mace",
  盾牌: "shield",
}).sort((a, b) => b[0].length - a[0].length);

const ZH_FILLER_WORDS: readonly string[] = ["提高", "增加", "的", "与", "和", "及", "类", "相关"];

export interface RuntimePassiveZhLookup {
  readonly enToZh: ReadonlyMap<string, string>;
}

const RUNTIME_PASSIVE_ZH_CACHE = new WeakMap<GameDataStore, RuntimePassiveZhLookup>();

function isAsciiAlnumCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
}

/**
 * Zero-allocation ASCII word-boundary match over already-lowercased strings.
 * Prevents short expanded terms (e.g. `rage`) from matching unrelated words (`barrage`, `mirage`, `forager`).
 */
export function hasAsciiWordPhrase(haystackLower: string, needleLower: string): boolean {
  if (needleLower.length === 0 || haystackLower.length < needleLower.length) {
    return false;
  }
  let pos = haystackLower.indexOf(needleLower);
  while (pos !== -1) {
    const beforeOk = pos === 0 || !isAsciiAlnumCode(haystackLower.charCodeAt(pos - 1));
    const afterIdx = pos + needleLower.length;
    const afterOk =
      afterIdx === haystackLower.length || !isAsciiAlnumCode(haystackLower.charCodeAt(afterIdx));
    if (beforeOk && afterOk) {
      return true;
    }
    pos = haystackLower.indexOf(needleLower, pos + 1);
  }
  return false;
}

/**
 * Match a Chinese-expanded English term with ASCII word boundaries and basic plural/verb forms
 * (e.g. `bleed` -> `bleed`/`bleeding`, `charge` -> `charge`/`charges`, `minion` -> `minion`/`minions`).
 */
export function matchesExpandedAsciiTerm(haystackLower: string, termLower: string): boolean {
  if (hasAsciiWordPhrase(haystackLower, termLower)) {
    return true;
  }
  if (!termLower.includes(" ") && termLower.length >= 4) {
    if (hasAsciiWordPhrase(haystackLower, `${termLower}s`)) {
      return true;
    }
    if (termLower === "bleed" && hasAsciiWordPhrase(haystackLower, "bleeding")) {
      return true;
    }
    if (termLower === "ignite" && hasAsciiWordPhrase(haystackLower, "ignited")) {
      return true;
    }
    if (termLower === "poison" && hasAsciiWordPhrase(haystackLower, "poisoned")) {
      return true;
    }
    if (termLower === "shock" && hasAsciiWordPhrase(haystackLower, "shocked")) {
      return true;
    }
    if (termLower === "freeze" && hasAsciiWordPhrase(haystackLower, "frozen")) {
      return true;
    }
    if (termLower === "chill" && hasAsciiWordPhrase(haystackLower, "chilled")) {
      return true;
    }
    if (termLower === "stun" && hasAsciiWordPhrase(haystackLower, "stunned")) {
      return true;
    }
  }
  if (termLower.endsWith("resistance") && hasAsciiWordPhrase(haystackLower, `${termLower}s`)) {
    return true;
  }
  if (termLower.endsWith("charge") && hasAsciiWordPhrase(haystackLower, `${termLower}s`)) {
    return true;
  }
  return false;
}

/**
 * Expand a Chinese (or mixed ZH+EN) passive-tree query into English terms when the Chinese portion
 * maps cleanly to known PoE2 mechanics/classes/aliases. Returns an empty array if unmapped CJK
 * characters remain (e.g. specific Chinese notable proper names like `泛滥神力`), avoiding noisy false positives.
 */
export function expandZhTreeQueryTerms(rawQuery: string): readonly string[] {
  const folded = foldHan(rawQuery.trim()).toLowerCase();
  if (folded.length === 0 || !CJK_CHAR_RE.test(folded)) {
    return [];
  }

  // 1. Exact class or ascendancy Chinese name (e.g. `泰坦` -> `titan`, `血法师` -> `blood mage`)
  const clsHits = searchPoe2ClassOrAscendancyI18n(folded);
  for (const hit of clsHits) {
    if (foldHan(hit.cn).toLowerCase() === folded || foldHan(hit.tw).toLowerCase() === folded) {
      return [hit.en.toLowerCase()];
    }
  }

  // 2. Exact PoE1->PoE2 Chinese term alias (e.g. `异灵之体` -> `chaos inoculation`)
  const poe1Alias = resolvePoe1ZhAlias(folded);
  if (poe1Alias !== null) {
    return [poe1Alias.enCanonical.toLowerCase()];
  }

  // 3. Greedy longest-first mechanics term span consumption
  let remaining = folded;
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const [zh, en] of ZH_TREE_TERM_TABLE) {
    if (remaining.includes(zh)) {
      if (!seen.has(en)) {
        seen.add(en);
        terms.push(en);
      }
      remaining = remaining.split(zh).join(" ");
    }
  }
  if (terms.length === 0) {
    return [];
  }

  for (const filler of ZH_FILLER_WORDS) {
    remaining = remaining.split(filler).join(" ");
  }
  // If unknown CJK characters remain (likely a specific proper notable name), do not over-broaden.
  if (CJK_CHAR_RE.test(remaining)) {
    return [];
  }

  // Preserve any additional ASCII words from mixed queries (e.g. `怒火 melee`)
  for (const tok of remaining.split(/[^a-z0-9+%-]+/)) {
    const clean = tok.trim();
    if (clean.length >= 2 && !seen.has(clean)) {
      seen.add(clean);
      terms.push(clean);
    }
  }
  return terms;
}

function readPassivesJsonEntries(filePath: string, target: Map<string, string>): void {
  try {
    if (!fs.existsSync(filePath)) {
      return;
    }
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_PASSIVES_JSON_BYTES) {
      return;
    }
    const raw: unknown = JSON.parse(stripUtf8Bom(fs.readFileSync(filePath, "utf8")));
    if (!isRecord(raw) || !isRecord(raw.entries)) {
      return;
    }
    for (const [enKey, zhVal] of Object.entries(raw.entries)) {
      if (typeof zhVal !== "string") {
        continue;
      }
      const cleanEn = enKey.trim().toLowerCase();
      const cleanZh = zhVal.trim();
      if (cleanEn.length > 0 && cleanZh.length > 0 && !target.has(cleanEn)) {
        target.set(cleanEn, cleanZh);
      }
    }
  } catch {
    // Optional runtime PobTools-zh pack: degrade cleanly on unreadable files.
  }
}

/**
 * Dynamically load locally installed PobTools-zh `Data/poe2/{zh-rCN,zh-rTW}/passives.json`
 * when present at runtime (zero bundled assets).
 */
export function getRuntimePassiveZhLookup(store: GameDataStore): RuntimePassiveZhLookup {
  const cached = RUNTIME_PASSIVE_ZH_CACHE.get(store);
  if (cached !== undefined) {
    return cached;
  }
  const enToZh = new Map<string, string>();
  const roots: string[] = [];
  if (store.l10nDir !== undefined && store.l10nDir.trim().length > 0) {
    roots.push(store.l10nDir.trim(), path.join(store.l10nDir.trim(), "Data", "poe2"));
  }
  if (store.engineDir !== undefined && store.engineDir.trim().length > 0) {
    const gameDir = resolveGameDir(store.engineDir);
    roots.push(path.join(gameDir, "Data", "poe2"), path.join(store.engineDir, "Data", "poe2"));
  }
  const seenPaths = new Set<string>();
  for (const root of roots) {
    for (const locale of ["zh-rCN", "zh-rTW"] as const) {
      const filePath = path.join(root, locale, "passives.json");
      if (seenPaths.has(filePath)) {
        continue;
      }
      seenPaths.add(filePath);
      readPassivesJsonEntries(filePath, enToZh);
    }
  }
  // Fallback to bundled offline SSOT CN names (ascendancy notables like #32905 Entwined Realities,
  // keystones, classes/ascendancies, and instill notables) so `data tree --realm cn --id <id>`
  // always surfaces verified `zhCn` even without optional PobTools-zh runtime packs installed.
  const putFallbackCn = (enName: string, zhRaw: string | undefined): void => {
    const cleanEn = enName.trim().toLowerCase();
    const cleanZh = zhRaw?.trim() ?? "";
    if (
      cleanEn.length === 0 ||
      cleanZh.length === 0 ||
      enToZh.has(cleanEn) ||
      hasStrictTraditionalHan(cleanZh)
    ) {
      return;
    }
    enToZh.set(cleanEn, cleanZh);
  };
  for (const indexed of store.getReferenceIndex().entries) {
    const ref = indexed.entry;
    if (ref.kind === "ascendancy" || ref.kind === "keystone") {
      putFallbackCn(ref.name, ref.nameZh);
    }
  }
  for (const inst of store.getRuneInstillData().instills) {
    putFallbackCn(inst.name, inst.zhCn);
  }
  for (const notable of POE2_NON_ANOINTABLE_NOTABLES_I18N) {
    putFallbackCn(notable.en, notable.cn);
  }
  for (const cls of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
    putFallbackCn(cls.en, cls.cn);
  }
  const lookup: RuntimePassiveZhLookup = { enToZh };
  if (enToZh.size > 0) {
    RUNTIME_PASSIVE_ZH_CACHE.set(store, lookup);
  }
  return lookup;
}
