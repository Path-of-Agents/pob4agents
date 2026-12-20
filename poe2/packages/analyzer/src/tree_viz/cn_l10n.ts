// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { isRecord, ownValue } from "@pob4agents/core";
import {
  compileOfficialCnOverrideTable,
  translatePoe2ClassOrAscendancy,
} from "@pob4agents/game-data";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";

export interface TreeVizCnL10nOptions {
  readonly assetsDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

export interface TreeVizCnDictionary {
  readonly passives: ReadonlyMap<string, string>;
  readonly merged: ReadonlyMap<string, string>;
  readonly lookupPassiveName: (enName: string) => string | undefined;
  readonly lookupSmallPassiveLabel: (enName: string) => string | undefined;
  readonly lookupClassOrAscendancy: (enName: string) => string | undefined;
}

/**
 * Concise official Simplified Chinese labels for PoE2 1.0 recurring small passive titles.
 * Strictly Simplified Chinese (zero TW fallback). Unknown small names return `undefined`
 * so callers preserve the original English name verbatim.
 */
const SMALL_PASSIVE_CN_LABELS: ReadonlyMap<string, string> = new Map([
  ["Attribute", "属性点"],
  ["Strength", "力量"],
  ["Dexterity", "敏捷"],
  ["Intelligence", "智慧"],
  ["Physical Damage", "物理伤害"],
  ["Fire Damage", "火焰伤害"],
  ["Cold Damage", "冰霜伤害"],
  ["Lightning Damage", "闪电伤害"],
  ["Chaos Damage", "混沌伤害"],
  ["Elemental Damage", "元素伤害"],
  ["Spell Damage", "法术伤害"],
  ["Attack Damage", "攻击伤害"],
  ["Melee Damage", "近战伤害"],
  ["Projectile Damage", "投射物伤害"],
  ["Area Damage", "范围伤害"],
  ["Minion Damage", "召唤生物伤害"],
  ["Totem Damage", "图腾伤害"],
  ["Critical Damage", "暴击伤害"],
  ["Critical Chance", "暴击几率"],
  ["Attack Speed", "攻击速度"],
  ["Cast Speed", "施法速度"],
  ["Skill Speed", "技能速度"],
  ["Movement Speed", "移动速度"],
  ["Attack Area", "攻击范围"],
  ["Area of Effect", "效果范围"],
  ["Armour", "护甲"],
  ["Evasion", "闪避"],
  ["Energy Shield", "能量护盾"],
  ["Energy Shield Delay", "护盾充能延迟"],
  ["Energy Shield Recharge", "能量护盾充能"],
  ["Armour and Evasion", "护甲与闪避"],
  ["Armour and Energy Shield", "护甲与护盾"],
  ["Evasion and Energy Shield", "闪避与护盾"],
  ["Deflection", "偏斜"],
  ["Block Chance", "格挡几率"],
  ["Life Regeneration", "生命回复"],
  ["Life Recovery", "生命恢复"],
  ["Life Flask Recovery", "生命药剂恢复"],
  ["Mana Regeneration", "魔力回复"],
  ["Mana Recovery", "魔力恢复"],
  ["Mana Cost", "魔力消耗"],
  ["Maximum Mana", "最大魔力"],
  ["Maximum Life", "最大生命"],
  ["Elemental Resistance", "元素抗性"],
  ["Fire Resistance", "火焰抗性"],
  ["Cold Resistance", "冰霜抗性"],
  ["Lightning Resistance", "闪电抗性"],
  ["Chaos Resistance", "混沌抗性"],
  ["Stun Buildup", "晕眩累积"],
  ["Stun Threshold", "晕眩门槛"],
  ["Ailment Threshold", "异常状态门槛"],
  ["Freeze Buildup", "冰冻累积"],
  ["Ignite Chance", "点燃几率"],
  ["Shock Chance", "感电几率"],
  ["Bleed Chance", "流血几率"],
  ["Poison Chance", "中毒几率"],
  ["Accuracy", "命中"],
  ["Jewel Socket", "珠宝插槽"],
  ["Charm Slot", "护符槽位"],
  ["Crossbow Damage", "十字弓伤害"],
  ["Bow Damage", "弓类伤害"],
  ["Quarterstaff Damage", "长杖伤害"],
  ["Mace Damage", "锤类伤害"],
  ["Spear Damage", "长矛伤害"],
  ["Sword Damage", "剑类伤害"],
  ["Axe Damage", "斧类伤害"],
  ["Dagger Damage", "匕首伤害"],
  ["Claw Damage", "爪类伤害"],
  ["Warcry Speed", "战吼速度"],
  ["Warcry Cooldown", "战吼冷却"],
  ["Presence Area", "存在范围"],
  ["Curse Effect", "诅咒效果"],
  ["Curse Duration", "诅咒持续时间"],
  ["Mark Effect", "印记效果"],
  ["Banner Area", "战旗范围"],
  ["Flask Charges", "药剂充能"],
  ["Thorns Damage", "荆棘伤害"],
  ["Rage", "盛怒"],
  ["Leech", "偷取"],
]);

const DICT_CACHE = new Map<string, TreeVizCnDictionary>();
const MAX_CACHE_SIZE = 4;

function readOptionalGzJson(filePath: string): unknown {
  if (!fs.existsSync(filePath)) return undefined;
  try {
    const raw: unknown = JSON.parse(gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
    return raw;
  } catch {
    return undefined;
  }
}

function readOptionalHanFold(filePath: string): Readonly<Record<string, string>> | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed.entries)) return undefined;
    const out: Record<string, string> = Object.assign(Object.create(null), {});
    for (const [k, v] of Object.entries(parsed.entries)) {
      if (typeof v === "string") {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return undefined;
  }
}

function resolveDataDir(options: TreeVizCnL10nOptions): string | null {
  const explicit = options.dataDir?.trim();
  if (explicit && explicit.length > 0) {
    return path.resolve(explicit);
  }
  try {
    return locatePoe2Assets({
      assetsDir: options.assetsDir,
      execPath: options.execPath,
      env: options.env,
    }).dataDir;
  } catch {
    return null;
  }
}

function createDictionary(
  passives: ReadonlyMap<string, string>,
  merged: ReadonlyMap<string, string>,
): TreeVizCnDictionary {
  return {
    passives,
    merged,
    lookupPassiveName(enName: string): string | undefined {
      const trimmed = enName.trim();
      if (trimmed.length === 0) return undefined;
      return passives.get(trimmed) ?? merged.get(trimmed) ?? SMALL_PASSIVE_CN_LABELS.get(trimmed);
    },
    lookupSmallPassiveLabel(enName: string): string | undefined {
      const trimmed = enName.trim();
      if (trimmed.length === 0) return undefined;
      return passives.get(trimmed) ?? merged.get(trimmed) ?? SMALL_PASSIVE_CN_LABELS.get(trimmed);
    },
    lookupClassOrAscendancy(enName: string): string | undefined {
      const trimmed = enName.trim();
      if (trimmed.length === 0) return undefined;
      return translatePoe2ClassOrAscendancy(trimmed, "cn") ?? passives.get(trimmed);
    },
  };
}

/**
 * Load single-source PoE2 1.0 official Simplified Chinese passive dictionary directly from
 * bundled `assets/data/*.json.gz` goldmines via `compileOfficialCnOverrideTable`.
 * Never falls back to TW; missing entries yield `undefined` so callers keep English originals.
 */
export function loadTreeVizCnDictionary(options: TreeVizCnL10nOptions = {}): TreeVizCnDictionary {
  const dataDir = resolveDataDir(options);
  if (dataDir === null) {
    return createDictionary(new Map(), new Map());
  }
  const cached = DICT_CACHE.get(dataDir);
  if (cached !== undefined) {
    return cached;
  }

  const bundle = compileOfficialCnOverrideTable({
    wegameRunesGemsRaw: readOptionalGzJson(path.join(dataDir, "wegame_runes_gems.json.gz")),
    runeInstillRaw: readOptionalGzJson(path.join(dataDir, "rune_instill_catalog.json.gz")),
    wegameCnStatPatchRaw: readOptionalGzJson(path.join(dataDir, "wegame_cn_stat_patch.json.gz")),
    poe2dbReferenceRaw: readOptionalGzJson(path.join(dataDir, "poe2db_reference.json.gz")),
    hanFoldEntries: readOptionalHanFold(path.join(dataDir, "han_fold.json")),
  });

  const passives = new Map<string, string>();
  for (const key of Object.keys(bundle.payload.passives)) {
    const val = ownValue(bundle.payload.passives, key);
    if (val !== undefined && val.length > 0) {
      passives.set(key, val);
    }
  }
  const merged = new Map<string, string>();
  for (const key of Object.keys(bundle.payload.merged)) {
    const val = ownValue(bundle.payload.merged, key);
    if (val !== undefined && val.length > 0) {
      merged.set(key, val);
    }
  }

  const dict = createDictionary(passives, merged);
  if (DICT_CACHE.size >= MAX_CACHE_SIZE) {
    const oldest = DICT_CACHE.keys().next().value;
    if (oldest !== undefined) DICT_CACHE.delete(oldest);
  }
  DICT_CACHE.set(dataDir, dict);
  return dict;
}
