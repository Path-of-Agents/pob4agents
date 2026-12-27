// SPDX-License-Identifier: GPL-3.0-only
/**
 * Independent zero-coupling clean-room Monte Carlo crafting simulator for PoE2 1.0.
 * Zero imports from `../src` or `@pob4agents/*`: reads raw `assets/data/modsview_weights.json.gz`
 * and `weights_overrides.json` via Node built-ins only.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

export type SimSide = "prefix" | "suffix";
export type SimRarity = "NORMAL" | "MAGIC" | "RARE";
export type RngFn = () => number;

export interface SimMod {
  readonly modId: string;
  readonly families: readonly string[];
  readonly side: SimSide;
  readonly sourcePool: string;
  readonly requiredLevel: number;
  readonly weight: number;
  readonly bossTag: string | null;
  readonly modTags: readonly string[];
  readonly addsTags: readonly string[];
  readonly ladderKey: string;
  readonly isSpell: boolean;
  readonly fractured: boolean;
  readonly isCrafted: boolean;
  readonly isDesecrated: boolean;
}
export interface SimItem {
  readonly baseSlug: string;
  readonly ilvl: number;
  readonly rarity: SimRarity;
  readonly maxPrefixes: number;
  readonly maxSuffixes: number;
  readonly baseTags: readonly string[];
  readonly quality: number;
  readonly catalystTag: string | null;
  readonly mods: readonly SimMod[];
}
export interface StepResult {
  readonly item: SimItem;
  readonly removed: SimMod | null;
  readonly added: readonly SimMod[];
  readonly fractured: SimMod | null;
}
export interface CleanroomBundle {
  readonly getSlugMods: (slug: string) => readonly SimMod[];
  readonly getForcedMod: (leverName: string, slug: string) => SimMod | undefined;
}
export interface WeightedCdf {
  readonly mods: readonly SimMod[];
  readonly cum: Float64Array;
  readonly total: number;
}
export interface PoolQuery {
  readonly src: "normal" | "desecrated" | "desecrated_combined";
  readonly rar: SimRarity;
  readonly side?: SimSide | null;
  readonly floor?: number;
  readonly boss?: string | null;
  readonly cat?: boolean;
}
interface LeverMeta {
  readonly kind: "add" | "chaos" | "annul" | "frac" | "bone" | "forced";
  readonly req: SimRarity;
  readonly rar: SimRarity;
  readonly floor: number;
  readonly isAlch: boolean;
  readonly isGnawed: boolean;
}
interface OmenPlan {
  readonly side: SimSide | null;
  readonly boss: string | null;
  readonly bits: number;
}

export function createMulberry32(seed: number): RngFn {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ELEMS = ["fire", "cold", "lightning", "chaos", "physical"] as const;
const POOLS = ["normal", "desecrated", "essence", "perfect_essence", "liquid"] as const;
const BONE_RE = /\b(?:Jawbone|Rib|Collarbone|Cranium|Vertebrae)$/;
const ADD_RE = /Transmutation|Augmentation|Regal|Exalted/;
const FRAC_ESS_RE = /^Essence of the Breach$|^Ancient (?:Potent )?Liquid Contempt$/;
const NUM_RE = /[+-]?\([^)]*\)|[+-]?\d+(?:\.\d+)?/g;
const BOSS = new Map([
  ["Omen of the Liege", "amanamu"],
  ["Omen of the Blackblooded", "kurgal"],
  ["Omen of the Sovereign", "ulaman"],
]);
const BOSS_SLUGS: ReadonlySet<string> = new Set(
  "Claws Daggers Wands One_Hand_Swords One_Hand_Axes One_Hand_Maces Spears Flails Bows Staves Two_Hand_Swords Two_Hand_Axes Two_Hand_Maces Quarterstaves Crossbows Talismans Amulets Rings Belts".split(
    " ",
  ),
);
const OMEN_FAM = new Map<string, string>(
  (
    [
      ["exalt", "Sinistral Exaltation|Dextral Exaltation|Greater Exaltation|Catalysing Exaltation"],
      ["annul", "Sinistral Annulment|Dextral Annulment|Light"],
      ["chaos", "Sinistral Erasure|Dextral Erasure|Whittling"],
      ["cryst", "Sinistral Crystallisation|Dextral Crystallisation"],
      [
        "bone",
        "Sinistral Necromancy|Dextral Necromancy|Abyssal Echoes|the Liege|the Blackblooded|the Sovereign",
      ],
      ["divine", "Sanctification"],
    ] as const
  ).flatMap(([fam, list]) => list.split("|").map((s) => [`Omen of ${s}`, fam] as const)),
);
const EMPTY_OMEN: OmenPlan = { side: null, boss: null, bits: 0 };
const META_CACHE = new Map<string, LeverMeta>();
const OMEN_CACHE = new Map<string, OmenPlan>();

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const toStrs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const toInt = (v: unknown, fb: number): number => (typeof v === "number" ? Math.trunc(v) : fb);
const randI = (rng: RngFn, n: number): number => Math.min(n - 1, Math.floor(rng() * n));
const rmIdx = (arr: readonly SimMod[], ri: number): SimMod[] => arr.filter((_, j) => j !== ri);
const mkIt = (
  it: SimItem,
  rarity: SimRarity,
  quality: number,
  mods: readonly SimMod[],
): SimItem => ({
  baseSlug: it.baseSlug,
  ilvl: it.ilvl,
  rarity,
  maxPrefixes: it.maxPrefixes,
  maxSuffixes: it.maxSuffixes,
  baseTags: it.baseTags,
  quality,
  catalystTag: it.catalystTag,
  mods,
});
const cntS = (mods: readonly SimMod[], s: SimSide): number => {
  let n = 0;
  for (let i = 0; i < mods.length; i += 1) if (mods[i]?.side === s) n += 1;
  return n;
};
const cap = (it: SimItem, r: SimRarity, p: boolean): number =>
  r === "NORMAL" ? 0 : r === "MAGIC" ? 1 : p ? it.maxPrefixes : it.maxSuffixes;
const famsHit = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length === 1 && b.length === 1) return a[0] === b[0];
  for (let i = 0; i < b.length; i += 1) if (a.includes(b[i] ?? "")) return true;
  return false;
};
const hasFam = (mods: readonly SimMod[], fams: readonly string[]): boolean => {
  for (let i = 0; i < mods.length; i += 1) if (famsHit(mods[i]?.families ?? [], fams)) return true;
  return false;
};

export function leverFloor(lv: string): number {
  if (/^Greater Orb of (?:Transmutation|Augmentation)$/.test(lv)) return 44;
  if (/^Perfect Orb of (?:Transmutation|Augmentation)$/.test(lv)) return 70;
  if (lv.startsWith("Greater ")) return 35;
  if (lv.startsWith("Perfect ")) return 50;
  return lv.startsWith("Ancient ") || lv === "Altered Collarbone" ? 40 : 1;
}

function getLeverMeta(lv: string): LeverMeta {
  const hit = META_CACHE.get(lv);
  if (hit !== undefined) return hit;
  const isAlch = lv === "Orb of Alchemy";
  const kind: LeverMeta["kind"] =
    ADD_RE.test(lv) || isAlch
      ? "add"
      : lv.includes("Chaos Orb")
        ? "chaos"
        : lv === "Orb of Annulment"
          ? "annul"
          : lv === "Fracturing Orb"
            ? "frac"
            : BONE_RE.test(lv)
              ? "bone"
              : "forced";
  const req: SimRarity = /Transmutation|Alchemy/.test(lv)
    ? "NORMAL"
    : /Augmentation|Regal/.test(lv)
      ? "MAGIC"
      : "RARE";
  const rar: SimRarity = /Transmutation|Augmentation/.test(lv) ? "MAGIC" : "RARE";
  const m = { kind, req, rar, floor: leverFloor(lv), isAlch, isGnawed: lv.startsWith("Gnawed ") };
  META_CACHE.set(lv, m);
  return m;
}

const AILMENT_ADDS: ReadonlyMap<string, readonly string[]> = new Map([
  [
    "IgniteChanceIncrease",
    ["no_cold_spell_mods", "no_lightning_spell_mods", "no_chaos_spell_mods"],
  ],
  [
    "FreezeDamageIncrease",
    ["no_fire_spell_mods", "no_lightning_spell_mods", "no_chaos_spell_mods"],
  ],
  ["ShockChanceIncrease", ["no_fire_spell_mods", "no_cold_spell_mods", "no_chaos_spell_mods"]],
]);

const FAMILY_LOCK_TAG: ReadonlyMap<string, string> = new Map([
  ["IgniteChanceIncrease", "no_fire_spell_mods"],
  ["FreezeDamageIncrease", "no_cold_spell_mods"],
  ["ShockChanceIncrease", "no_lightning_spell_mods"],
  ["WitheredEffect", "no_chaos_spell_mods"],
  ["IncreasedDecay", "no_chaos_spell_mods"],
  ["AdditionalPowerChargeChance", "no_physical_spell_mods"],
  ["FireDamageWeaponPrefix", "no_fire_spell_mods"],
  ["ColdDamageWeaponPrefix", "no_cold_spell_mods"],
  ["LightningDamageWeaponPrefix", "no_lightning_spell_mods"],
  ["ChaosDamageWeaponPrefix", "no_chaos_spell_mods"],
  ["PhysicalSpellDamageWeaponPrefix", "no_physical_spell_mods"],
]);

function inferAdds(
  slug: string,
  id: string,
  fams: readonly string[],
  tags: readonly string[],
  txt: string,
): string[] {
  if (slug !== "Wands" && slug !== "Staves") return [];
  for (const f of fams) {
    const al = AILMENT_ADDS.get(f);
    if (al !== undefined) return [...al];
  }
  if (!tags.includes("caster") && !txt.includes("Spell")) return [];
  if (!/spell|damageprefixon/.test(`${id} ${txt}`.toLowerCase())) return [];
  const hit = ELEMS.filter((e) => tags.includes(e));
  return hit.length === 1 ? ELEMS.filter((e) => e !== hit[0]).map((e) => `no_${e}_spell_mods`) : [];
}

function parseOmens(lv: string, om: readonly string[], slug: string, isCryst: boolean): OmenPlan {
  if (om.length === 0) return EMPTY_OMEN;
  const key = `${lv}\0${slug}\0${isCryst ? 1 : 0}\0${om.join("\0")}`;
  const hit = OMEN_CACHE.get(key);
  if (hit !== undefined) return hit;
  const seen = om.length > 1 ? new Set<string>() : null;
  let [fl, bits] = [0, 0];
  let side: SimSide | null = null;
  let boss: string | null = null;
  const ok = (f: string): boolean =>
    (f === "exalt" && lv.includes("Exalted")) ||
    (f === "regal" && lv.includes("Regal")) ||
    (f === "alchemy" && lv === "Orb of Alchemy") ||
    (f === "annul" && lv === "Orb of Annulment") ||
    (f === "chaos" && lv.includes("Chaos Orb")) ||
    (f === "cryst" && isCryst) ||
    (f === "bone" && BONE_RE.test(lv)) ||
    (f === "divine" && lv === "Divine Orb") ||
    (f === "vaal" && lv === "Vaal Orb");
  for (const o of om) {
    if (seen) {
      if (seen.has(o)) throw new Error(`Dup omen '${o}'`);
      seen.add(o);
    }
    const fam = OMEN_FAM.get(o);
    if (!fam || !ok(fam)) throw new Error(`Bad omen '${o}' for '${lv}'`);
    if (o.startsWith("Omen of Sinistral ") || o.startsWith("Omen of Dextral ")) {
      if ((fl & 1) !== 0) throw new Error(`Conflict side omen '${o}'`);
      fl |= 1;
      side = o.startsWith("Omen of Sinistral ") ? "prefix" : "suffix";
    }
    const bt = BOSS.get(o);
    if (bt !== undefined) {
      if (!BOSS_SLUGS.has(slug)) throw new Error(`Boss omen '${o}' illegal on '${slug}'`);
      if ((fl & 2) !== 0) throw new Error(`Conflict boss omen '${o}'`);
      fl |= 2;
      boss = bt;
    }
    if (o === "Omen of Light") [fl, bits] = [fl | 4, bits | 1];
    else if (o === "Omen of Whittling") bits |= 2;
    else if (o === "Omen of Greater Exaltation") bits |= 4;
    else if (o === "Omen of Catalysing Exaltation") bits |= 8;
    else if (o === "Omen of Abyssal Echoes") bits |= 16;
  }
  if ((fl & 5) === 5) throw new Error("Conflict Omen of Light and side omen");
  const plan: OmenPlan = { side, boss, bits };
  OMEN_CACHE.set(key, plan);
  return plan;
}

let cachedBundle: CleanroomBundle | null = null;
export function loadCleanroomBundle(): CleanroomBundle {
  if (cachedBundle !== null) return cachedBundle;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(dir, "pnpm-workspace.yaml"))) dir = path.dirname(dir);
  const d = path.join(dir, "assets", "data");
  const mv: unknown = JSON.parse(
    gunzipSync(readFileSync(path.join(d, "modsview_weights.json.gz"))).toString("utf8"),
  );
  const ov: unknown = JSON.parse(readFileSync(path.join(d, "weights_overrides.json"), "utf8"));
  if (!isObj(mv) || !isObj(mv.classes) || !isObj(ov)) throw new Error("Invalid craft assets.");
  const classes = mv.classes;
  const defs = isObj(ov.defaults) ? ov.defaults : {};
  const [desW, unmW] = [
    toInt(defs.desecrated_unomen_weight, 2500),
    toInt(defs.unmeasured_normal_pool_weight, 1000),
  ];
  const ovMap = new Map<string, number>();
  if (isObj(ov.mod_weight_overrides)) {
    for (const [k, v] of Object.entries(ov.mod_weight_overrides))
      if (isObj(v) && typeof v.weight === "number") ovMap.set(k, Math.trunc(v.weight));
  }
  const bySlug = new Map<string, readonly SimMod[]>();
  const forced = new Map<string, SimMod>();
  const compile = (slug: string): readonly SimMod[] => {
    const hit = bySlug.get(slug);
    if (hit !== undefined) return hit;
    const cls = Object.hasOwn(classes, slug) ? classes[slug] : undefined;
    if (!isObj(cls) || !isObj(cls.pools)) {
      bySlug.set(slug, []);
      return [];
    }
    const meas = cls.has_measured_normal_weights === true;
    const list: SimMod[] = [];
    const bkts = new Map<
      string,
      Array<{ l: number; r: string; i: number; n: string; m: SimMod }>
    >();
    for (const p of POOLS) {
      const rows = cls.pools[p];
      if (!Array.isArray(rows)) continue;
      for (let i = 0; i < rows.length; i += 1) {
        const r: unknown = rows[i];
        if (!isObj(r) || (r.gen_type_id !== 1 && r.gen_type_id !== 2)) continue;
        const side: SimSide = r.gen_type_id === 1 ? "prefix" : "suffix";
        const families = toStrs(r.families);
        const fam0 = families[0] ?? "Unknown";
        if (families.length === 0) families.push(fam0);
        const lvl = toInt(r.level, 1);
        const txt = typeof r.stat_text === "string" ? r.stat_text : "";
        const mark = txt.includes("Mark of the Abyssal Lord");
        const effP = p === "perfect_essence" && r.is_alloy ? "alloy" : p;
        const pool = mark ? "abyss_mark" : effP;
        const rawId = typeof r.mod_id === "string" ? r.mod_id : "";
        const id = rawId || `${slug}_${effP}_${fam0}_${side}_L${lvl}_${i}`;
        const tags = toStrs(r.tags);
        const rawW = toInt(r.drop_chance, 0);
        const cr = pool !== "normal" && pool !== "desecrated";
        const nW = ovMap.get(`${slug}:${id}`) ?? (meas ? rawW : rawW > 1 ? rawW : unmW);
        const pat = txt.replace(NUM_RE, "#").replace(/\s+/g, " ").trim().toLowerCase();
        const mod: SimMod = {
          modId: id,
          families,
          side,
          sourcePool: pool,
          requiredLevel: lvl,
          weight: cr ? 0 : pool === "desecrated" ? (rawW > 1 ? rawW : desW) : nW,
          bossTag: typeof r.boss_tag === "string" ? r.boss_tag : null,
          modTags: tags,
          addsTags: inferAdds(slug, id, families, tags, txt),
          ladderKey: `${effP}\0${side}\0${fam0}\0${pat}`,
          isSpell: tags.includes("caster") || txt.includes("Spell"),
          fractured: false,
          isCrafted: cr && !mark,
          isDesecrated: pool === "desecrated",
        };
        list.push(mod);
        const nm = typeof r.name === "string" ? r.name : "";
        if (cr && nm) {
          const b = bkts.get(mod.ladderKey) ?? [];
          b.push({ l: lvl, r: rawId, i, n: nm, m: mod });
          bkts.set(mod.ladderKey, b);
        }
      }
    }
    for (const ms of bkts.values()) {
      ms.sort((a, b) => a.l - b.l || (a.r === b.r ? a.i - b.i : a.r < b.r ? -1 : 1));
      for (const x of ms) if (!forced.has(`${x.n}\0${slug}`)) forced.set(`${x.n}\0${slug}`, x.m);
    }
    bySlug.set(slug, list);
    return list;
  };
  cachedBundle = {
    getSlugMods: compile,
    getForcedMod: (lv, slug) => {
      compile(slug);
      return forced.get(`${lv}\0${slug}`);
    },
  };
  return cachedBundle;
}

export function pickIdx(cdf: WeightedCdf, rng: RngFn): number {
  let hi = cdf.mods.length - 1;
  if (hi < 0 || cdf.total <= 0) return -1;
  const target = rng() * cdf.total;
  let lo = 0;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((cdf.cum[mid] ?? 0) <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const pick = (c: WeightedCdf, r: RngFn): SimMod | null => {
  const i = pickIdx(c, r);
  return i >= 0 ? (c.mods[i] ?? null) : null;
};

function allowed(m: SimMod, it: SimItem, oP: boolean, oS: boolean): boolean {
  if (!(m.side === "prefix" ? oP : oS)) return false;
  if (it.mods.length > 0 && hasFam(it.mods, m.families)) return false;
  const hasLock = (blk: string): boolean => {
    if (it.baseTags.includes(blk)) return true;
    for (let j = 0; j < it.mods.length; j += 1) if (it.mods[j]?.addsTags.includes(blk)) return true;
    return false;
  };
  for (const f of m.families) {
    const blk = FAMILY_LOCK_TAG.get(f);
    if (blk !== undefined && hasLock(blk)) return false;
  }
  if (m.isSpell && (it.baseSlug === "Wands" || it.baseSlug === "Staves")) {
    for (const e of ELEMS) {
      if (!m.modTags.includes(e)) continue;
      if (hasLock(`no_${e}_spell_mods`)) return false;
    }
  }
  return true;
}

export function buildCdf(b: CleanroomBundle, it: SimItem, q: PoolQuery): WeightedCdf {
  const { src, rar, side = null, floor = 1, boss = null, cat = false } = q;
  const [mP, mS] = [cap(it, rar, true), cap(it, rar, false)];
  const oP = side !== "suffix" && cntS(it.mods, "prefix") < mP && it.mods.length < mP + mS;
  const oS = side !== "prefix" && cntS(it.mods, "suffix") < mS && it.mods.length < mP + mS;
  if (!oP && !oS) return { mods: [], cum: new Float64Array(0), total: 0 };
  const slugMods = b.getSlugMods(it.baseSlug);
  const pools = src === "desecrated_combined" ? ["normal", "desecrated"] : [src];
  const [mods, ws]: [SimMod[], number[]] = [[], []];
  const qv = it.quality;
  const catM = cat && qv > 0 ? 1 + Math.min(qv, 20) * 0.2 + Math.max(0, qv - 20) * 0.12 : 1;
  for (const pn of pools) {
    const pre: SimMod[] = [];
    const maxL = floor > 1 ? new Map<string, number>() : null;
    for (const m of slugMods) {
      if (m.sourcePool !== pn || (boss && m.bossTag !== boss) || m.requiredLevel > it.ilvl)
        continue;
      const w0 = boss && pn === "desecrated" ? 1000 : m.weight;
      if (w0 <= 0 || !allowed(m, it, oP, oS)) continue;
      if (maxL) {
        pre.push(m);
        if (m.requiredLevel > (maxL.get(m.ladderKey) ?? -1)) maxL.set(m.ladderKey, m.requiredLevel);
      } else {
        const boost = catM > 1 && it.catalystTag !== null && m.modTags.includes(it.catalystTag);
        mods.push(m);
        ws.push(boost ? Math.round(w0 * catM) : w0);
      }
    }
    if (maxL) {
      for (const m of pre) {
        const mx = maxL.get(m.ladderKey) ?? -1;
        if (mx >= floor ? m.requiredLevel < floor : m.requiredLevel !== mx) continue;
        const w0 = boss && pn === "desecrated" ? 1000 : m.weight;
        const boost = catM > 1 && it.catalystTag !== null && m.modTags.includes(it.catalystTag);
        mods.push(m);
        ws.push(boost ? Math.round(w0 * catM) : w0);
      }
    }
  }
  const cum = new Float64Array(ws.length);
  let total = 0;
  for (let i = 0; i < ws.length; i += 1) {
    total += ws[i] ?? 0;
    cum[i] = total;
  }
  return { mods, cum, total };
}

function fastPick(
  b: CleanroomBundle,
  it: SimItem,
  q: PoolQuery,
  rng: RngFn,
  cache?: Map<string, WeightedCdf>,
): SimMod | null {
  const [mP, mS] = [cap(it, q.rar, true), cap(it, q.rar, false)];
  const oP = q.side !== "suffix" && cntS(it.mods, "prefix") < mP && it.mods.length < mP + mS;
  const oS = q.side !== "prefix" && cntS(it.mods, "suffix") < mS && it.mods.length < mP + mS;
  if (!oP && !oS) return null;
  if (!cache) return pick(buildCdf(b, it, q), rng);
  const sk = oP && oS ? "b" : oP ? "p" : "s";
  const ck = `${it.baseSlug}|${it.ilvl}|${q.src}|${sk}|${q.floor ?? 1}|${q.boss ?? ""}|${q.cat ? `${it.quality}:${it.catalystTag ?? ""}` : ""}`;
  let baseCdf = cache.get(ck);
  if (!baseCdf) {
    const qSide: SimSide | null = oP && oS ? null : oP ? "prefix" : "suffix";
    baseCdf = buildCdf(b, mkIt(it, "RARE", it.quality, []), { ...q, rar: "RARE", side: qSide });
    cache.set(ck, baseCdf);
  }
  if (it.mods.length === 0) return pick(baseCdf, rng);
  for (let t = 0; t < 24; t += 1) {
    const m = pick(baseCdf, rng);
    if (m && allowed(m, it, oP, oS)) return m;
  }
  return pick(buildCdf(b, it, q), rng);
}

export function removableIdxs(it: SimItem, side: SimSide | null, desec: boolean, whit: boolean) {
  const idxs: number[] = [];
  for (let i = 0; i < it.mods.length; i += 1) {
    const m = it.mods[i];
    if (m && !m.fractured && (side === null || m.side === side) && (!desec || m.isDesecrated))
      idxs.push(i);
  }
  if (!whit || idxs.length === 0) return idxs;
  let minL = Infinity;
  for (const i of idxs) minL = Math.min(minL, it.mods[i]?.requiredLevel ?? Infinity);
  return idxs.filter((i) => (it.mods[i]?.requiredLevel ?? -1) === minL);
}

export function assertItemInvariants(it: SimItem): void {
  const [mP, mS] = [cap(it, it.rarity, true), cap(it, it.rarity, false)];
  let [nP, nS, cr, de, fr] = [0, 0, 0, 0, 0];
  const ms = it.mods;
  for (let i = 0; i < ms.length; i += 1) {
    const a = ms[i];
    if (!a) continue;
    if (a.side === "prefix") nP += 1;
    else nS += 1;
    if (a.isCrafted) cr += 1;
    if (a.isDesecrated) de += 1;
    if (a.fractured) fr += 1;
    for (let j = i + 1; j < ms.length; j += 1) {
      const b = ms[j];
      if (b && famsHit(a.families, b.families))
        throw new Error(`Duplicate family on ${it.baseSlug}`);
    }
  }
  if (nP > mP || nS > mS || cr > 1 || de > 1 || fr > 1)
    throw new Error(`Invariant failed on ${it.baseSlug}`);
}

function stepForced(
  it: SimItem,
  lv: string,
  fm: SimMod,
  side: SimSide | null,
  rng: RngFn,
): StepResult {
  const [isEss, isMk, isFrac] = [
    fm.sourcePool === "essence",
    fm.sourcePool === "abyss_mark",
    FRAC_ESS_RE.test(lv),
  ];
  const hasCr = it.mods.some((m) => m.isCrafted);
  const sCap = fm.side === "prefix" ? it.maxPrefixes : it.maxSuffixes;
  if (isEss) {
    if (
      it.rarity !== "MAGIC" ||
      hasCr ||
      hasFam(it.mods, fm.families) ||
      cntS(it.mods, fm.side) >= sCap
    )
      throw new Error(`${lv} illegal`);
    const cm: SimMod = { ...fm, isCrafted: true };
    return {
      item: mkIt(it, "RARE", it.quality, [...it.mods, cm]),
      removed: null,
      added: [cm],
      fractured: null,
    };
  }
  const hasMk = it.mods.some((m) => m.sourcePool === "abyss_mark");
  const hasFr = it.mods.some((m) => m.fractured);
  const rem = it.rarity === "RARE" ? removableIdxs(it, side, false, false) : [];
  if (it.rarity !== "RARE" || (isMk ? hasMk : hasCr) || (isFrac && hasFr) || rem.length === 0)
    throw new Error(`${lv} illegal`);
  const ri = rem[randI(rng, rem.length)] ?? 0;
  const removed = it.mods[ri] ?? null;
  const subMods = rmIdx(it.mods, ri);
  const okSub = (ms: readonly SimMod[]) =>
    isMk
      ? ms.length < it.maxPrefixes + it.maxSuffixes
      : cntS(ms, fm.side) < sCap && !hasFam(ms, fm.families);
  if (!okSub(subMods)) {
    if (!rem.some((c) => okSub(rmIdx(it.mods, c)))) throw new Error(`${lv} illegal`);
    return { item: mkIt(it, it.rarity, it.quality, subMods), removed, added: [], fractured: null };
  }
  const cm: SimMod = {
    ...fm,
    side: isMk && removed ? removed.side : fm.side,
    isCrafted: !isMk,
    fractured: isFrac,
  };
  return {
    item: mkIt(it, "RARE", it.quality, [...subMods, cm]),
    removed,
    added: [cm],
    fractured: isFrac ? cm : null,
  };
}

function stepBone(
  b: CleanroomBundle,
  it: SimItem,
  lv: string,
  meta: LeverMeta,
  op: OmenPlan,
  desired: ReadonlySet<string>,
  rng: RngFn,
  cache?: Map<string, WeightedCdf>,
): StepResult {
  if (meta.isGnawed && it.ilvl > 64) throw new Error(`${lv} max ilvl 64, got ${it.ilvl}`);
  if (it.rarity !== "RARE" || it.mods.some((m) => m.isDesecrated)) throw new Error(`${lv} illegal`);
  const hasMk = it.mods.some((m) => m.sourcePool === "abyss_mark");
  let work = hasMk
    ? mkIt(
        it,
        it.rarity,
        it.quality,
        it.mods.filter((m) => m.sourcePool !== "abyss_mark"),
      )
    : it;
  let removed: SimMod | null = null;
  const sMax = op.side === "prefix" ? it.maxPrefixes : it.maxSuffixes;
  const full =
    it.mods.length >= it.maxPrefixes + it.maxSuffixes ||
    (op.side !== null && cntS(it.mods, op.side) >= sMax);
  if (!hasMk && full) {
    const rem = removableIdxs(it, op.side, false, false);
    if (rem.length === 0) throw new Error(`${lv} no removable mod`);
    const ri = rem[randI(rng, rem.length)] ?? 0;
    removed = it.mods[ri] ?? null;
    work = mkIt(it, it.rarity, it.quality, rmIdx(it.mods, ri));
  }
  const bq: PoolQuery = {
    src: "desecrated",
    rar: "RARE",
    side: op.side,
    floor: meta.floor,
    boss: op.boss,
  };
  const cq: PoolQuery = {
    src: "desecrated_combined",
    rar: "RARE",
    side: op.side,
    floor: meta.floor,
  };
  const draw = (): SimMod[] => {
    const out: SimMod[] = [];
    const bm = op.boss ? fastPick(b, work, bq, rng, cache) : null;
    if (bm) out.push(bm);
    for (let g = 0; out.length < 3 && g < 32; g += 1) {
      const m = fastPick(b, work, cq, rng, cache);
      if (m && out.every((x) => x.modId !== m.modId)) out.push(m);
    }
    return out;
  };
  let offers = draw();
  let chosen = offers.find((m) => desired.has(m.modId));
  if (!chosen && (op.bits & 16) !== 0) {
    offers = draw();
    chosen = offers.find((m) => desired.has(m.modId));
  }
  const pickM = chosen ?? offers[0];
  if (!pickM) throw new Error(`${lv} 0 offers`);
  const dm: SimMod = { ...pickM, isDesecrated: true };
  return {
    item: mkIt(work, work.rarity, work.quality, [...work.mods, dm]),
    removed,
    added: [dm],
    fractured: null,
  };
}

export function executeConcreteStep(
  b: CleanroomBundle,
  it: SimItem,
  lv: string,
  om: readonly string[],
  desired: ReadonlySet<string>,
  rng: RngFn,
  cache?: Map<string, WeightedCdf>,
  verify = true,
): StepResult {
  const meta = getLeverMeta(lv);
  const fm = meta.kind === "forced" ? b.getForcedMod(lv, it.baseSlug) : undefined;
  const op = parseOmens(lv, om, it.baseSlug, fm !== undefined && fm.sourcePool !== "essence");
  let res: StepResult;
  if (meta.kind === "add") {
    if (it.rarity !== meta.req) throw new Error(`${lv} illegal on ${it.rarity}`);
    const cat = (op.bits & 8) !== 0;
    const n = meta.isAlch ? (op.side ? 3 : 4) : (op.bits & 4) !== 0 ? 2 : 1;
    let cur = it;
    const added: SimMod[] = [];
    for (let k = 0; k < n; k += 1) {
      const m = fastPick(
        b,
        cur,
        { src: "normal", rar: meta.rar, side: op.side, floor: meta.floor, cat: cat && k === 0 },
        rng,
        cache,
      );
      if (!m) {
        if (k === 0) throw new Error(`${lv} empty pool`);
        break;
      }
      added.push(m);
      cur = mkIt(cur, meta.rar, cat && k === 0 ? 0 : cur.quality, [...cur.mods, m]);
    }
    res = { item: cur, removed: null, added, fractured: null };
  } else if (meta.kind === "chaos" || meta.kind === "annul") {
    const isC = meta.kind === "chaos";
    const ok = isC ? it.rarity === "RARE" : it.rarity !== "NORMAL";
    const rem = ok
      ? removableIdxs(it, op.side, !isC && (op.bits & 1) !== 0, isC && (op.bits & 2) !== 0)
      : [];
    if (rem.length === 0) throw new Error(`${lv} illegal`);
    const ri = rem[randI(rng, rem.length)] ?? 0;
    const removed = it.mods[ri] ?? null;
    const sub = mkIt(it, it.rarity, it.quality, rmIdx(it.mods, ri));
    const m = isC
      ? fastPick(b, sub, { src: "normal", rar: "RARE", floor: meta.floor }, rng, cache)
      : null;
    if (isC && !m) throw new Error(`${lv} empty pool`);
    res = {
      item: m ? mkIt(sub, "RARE", sub.quality, [...sub.mods, m]) : sub,
      removed,
      added: m ? [m] : [],
      fractured: null,
    };
  } else if (meta.kind === "frac") {
    const frac = it.mods
      .map((m, i) => (!m.fractured && !m.isDesecrated ? i : -1))
      .filter((i) => i >= 0);
    if (it.rarity !== "RARE" || it.mods.some((m) => m.fractured) || frac.length < 4)
      throw new Error("Fracture illegal");
    const ti = frac[randI(rng, frac.length)] ?? 0;
    const item = mkIt(
      it,
      it.rarity,
      it.quality,
      it.mods.map((m, i) => (i === ti ? { ...m, fractured: true } : m)),
    );
    res = { item, removed: null, added: [], fractured: it.mods[ti] ?? null };
  } else if (meta.kind === "bone") {
    res = stepBone(b, it, lv, meta, op, desired, rng, cache);
  } else {
    if (!fm) throw new Error(`Unknown lever '${lv}'`);
    res = stepForced(it, lv, fm, op.side, rng);
  }
  if (verify) assertItemInvariants(res.item);
  return res;
}
