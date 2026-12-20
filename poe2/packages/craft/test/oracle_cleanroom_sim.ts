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
const NUM_RE = /\(\s*[+-]?\d+(?:\.\d+)?\s*-\s*[+-]?\d+(?:\.\d+)?\s*\)|[+-]?\d+(?:\.\d+)?/g;
const BOSS = new Map([
  ["Omen of the Liege", "amanamu"],
  ["Omen of the Blackblooded", "kurgal"],
  ["Omen of the Sovereign", "ulaman"],
]);
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const toStrs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const toInt = (v: unknown, fb: number): number => (typeof v === "number" ? Math.trunc(v) : fb);
const randI = (rng: RngFn, n: number): number => Math.min(n - 1, Math.floor(rng() * n));
const cntS = (it: SimItem, s: SimSide): number => {
  let n = 0;
  for (let i = 0; i < it.mods.length; i += 1) if (it.mods[i]?.side === s) n += 1;
  return n;
};
const caps = (it: SimItem, r: SimRarity): readonly [number, number] =>
  r === "NORMAL" ? [0, 0] : r === "MAGIC" ? [1, 1] : [it.maxPrefixes, it.maxSuffixes];

export function leverFloor(lv: string): number {
  if (/^Greater Orb of (?:Transmutation|Augmentation)$/.test(lv)) return 55;
  if (/^Perfect Orb of (?:Transmutation|Augmentation)$/.test(lv)) return 70;
  if (lv.startsWith("Greater ")) return 35;
  if (lv.startsWith("Perfect ")) return 50;
  return lv.startsWith("Ancient ") || lv === "Altered Collarbone" ? 40 : 1;
}

function inferAdds(slug: string, id: string, tags: readonly string[], txt: string): string[] {
  const caster = tags.includes("caster") || txt.includes("Spell");
  if ((slug !== "Wands" && slug !== "Staves") || !caster) return [];
  if (!/spell|damageprefixon/.test(`${id} ${txt}`.toLowerCase())) return [];
  const hit = ELEMS.filter((e) => tags.includes(e));
  return hit.length === 1 ? ELEMS.filter((e) => e !== hit[0]).map((e) => `no_${e}_spell_mods`) : [];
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
        const pool = mark ? "abyss_mark" : p === "perfect_essence" && r.is_alloy ? "alloy" : p;
        const id =
          typeof r.mod_id === "string" && r.mod_id
            ? r.mod_id
            : `${slug}_${pool}_${fam0}_${side}_L${lvl}_${i}`;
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
          addsTags: inferAdds(slug, id, tags, txt),
          ladderKey: `${pool}\0${side}\0${fam0}\0${pat}`,
          isSpell: tags.includes("caster") || txt.includes("Spell"),
          fractured: false,
          isCrafted: cr && !mark,
          isDesecrated: pool === "desecrated",
        };
        list.push(mod);
        const nm = typeof r.name === "string" ? r.name : "";
        if (cr && nm && !forced.has(`${nm}\0${slug}`)) forced.set(`${nm}\0${slug}`, mod);
      }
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
  for (const ex of it.mods) for (const f of m.families) if (ex.families.includes(f)) return false;
  if (m.isSpell) {
    for (const e of ELEMS) {
      if (!m.modTags.includes(e)) continue;
      const blk = `no_${e}_spell_mods`;
      if (it.baseTags.includes(blk) || it.mods.some((ex) => ex.addsTags.includes(blk)))
        return false;
    }
  }
  return true;
}

export function buildCdf(b: CleanroomBundle, it: SimItem, q: PoolQuery): WeightedCdf {
  const { src, rar, side = null, floor = 1, boss = null, cat = false } = q;
  const [mP, mS] = caps(it, rar);
  const oP = side !== "suffix" && cntS(it, "prefix") < mP && it.mods.length < mP + mS;
  const oS = side !== "prefix" && cntS(it, "suffix") < mS && it.mods.length < mP + mS;
  if (!oP && !oS) return { mods: [], cum: new Float64Array(0), total: 0 };
  const slugMods = b.getSlugMods(it.baseSlug);
  const pools = src === "desecrated_combined" ? ["normal", "desecrated"] : [src];
  const mods: SimMod[] = [];
  const ws: number[] = [];
  const qv = it.quality;
  const catM = cat && qv > 0 ? 1 + Math.min(qv, 20) * 0.2 + Math.max(0, qv - 20) * 0.12 : 1;
  for (const pn of pools) {
    const pre = slugMods.filter(
      (m) =>
        m.sourcePool === pn &&
        (!boss || m.bossTag === boss) &&
        m.requiredLevel <= it.ilvl &&
        allowed(m, it, oP, oS) &&
        (boss && pn === "desecrated" ? 1000 : m.weight) > 0,
    );
    const maxL = new Map<string, number>();
    if (floor > 1) {
      for (const m of pre) {
        if (m.requiredLevel > (maxL.get(m.ladderKey) ?? -1)) maxL.set(m.ladderKey, m.requiredLevel);
      }
    }
    for (const m of pre) {
      if (floor > 1) {
        const mx = maxL.get(m.ladderKey) ?? -1;
        if (mx >= floor ? m.requiredLevel < floor : m.requiredLevel !== mx) continue;
      }
      const w0 = boss && pn === "desecrated" ? 1000 : m.weight;
      const boost = catM > 1 && it.catalystTag !== null && m.modTags.includes(it.catalystTag);
      mods.push(m);
      ws.push(boost ? Math.round(w0 * catM) : w0);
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
  const [mP, mS] = caps(it, q.rar);
  const oP = q.side !== "suffix" && cntS(it, "prefix") < mP && it.mods.length < mP + mS;
  const oS = q.side !== "prefix" && cntS(it, "suffix") < mS && it.mods.length < mP + mS;
  if (!oP && !oS) return null;
  if (!cache) return pick(buildCdf(b, it, q), rng);
  const sk = oP && oS ? "b" : oP ? "p" : "s";
  const catK = q.cat ? `${it.quality}:${it.catalystTag ?? ""}` : "";
  const ck = `${it.baseSlug}|${it.ilvl}|${q.src}|${sk}|${q.floor ?? 1}|${q.boss ?? ""}|${catK}`;
  let baseCdf = cache.get(ck);
  if (!baseCdf) {
    const qSide: SimSide | null = oP && oS ? null : oP ? "prefix" : "suffix";
    baseCdf = buildCdf(b, { ...it, mods: [] }, { ...q, rar: "RARE", side: qSide });
    cache.set(ck, baseCdf);
  }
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
  const minL = Math.min(...idxs.map((i) => it.mods[i]?.requiredLevel ?? Infinity));
  return idxs.filter((i) => (it.mods[i]?.requiredLevel ?? -1) === minL);
}

export function assertItemInvariants(it: SimItem): void {
  const [mP, mS] = caps(it, it.rarity);
  const c = [0, 0, 0, 0, 0];
  for (let i = 0; i < it.mods.length; i += 1) {
    const a = it.mods[i];
    if (!a) continue;
    const si = a.side === "prefix" ? 0 : 1;
    c[si] = (c[si] ?? 0) + 1;
    if (a.isCrafted) c[2] = (c[2] ?? 0) + 1;
    if (a.isDesecrated) c[3] = (c[3] ?? 0) + 1;
    if (a.fractured) c[4] = (c[4] ?? 0) + 1;
    for (let j = i + 1; j < it.mods.length; j += 1)
      if (it.mods[j] && a.families.some((f) => it.mods[j]?.families.includes(f)))
        throw new Error("Duplicate family");
  }
  if ((c[0] ?? 0) > mP || (c[1] ?? 0) > mS || (c[2] ?? 0) > 1 || (c[3] ?? 0) > 1 || (c[4] ?? 0) > 1)
    throw new Error(`Invariant failed on ${it.baseSlug}`);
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
): SimItem {
  const side: SimSide | null = om.some((o) => o.startsWith("Omen of Sinistral "))
    ? "prefix"
    : om.some((o) => o.startsWith("Omen of Dextral "))
      ? "suffix"
      : null;
  let boss: string | null = null;
  for (const o of om) boss = BOSS.get(o) ?? boss;
  const floor = leverFloor(lv);
  const pk = (cur: SimItem, q: PoolQuery) => fastPick(b, cur, q, rng, cache);
  const rmIdx = (arr: readonly SimMod[], ri: number) => arr.filter((_, j) => j !== ri);
  let next: SimItem;
  if (ADD_RE.test(lv) || lv === "Orb of Alchemy") {
    const req: SimRarity = /Transmutation|Alchemy/.test(lv)
      ? "NORMAL"
      : /Augmentation|Regal/.test(lv)
        ? "MAGIC"
        : "RARE";
    const rar: SimRarity = /Transmutation|Augmentation/.test(lv) ? "MAGIC" : "RARE";
    if (it.rarity !== req) throw new Error(`${lv} illegal on ${it.rarity}`);
    const cat = om.includes("Omen of Catalysing Exaltation");
    const n =
      lv === "Orb of Alchemy" ? (side ? 3 : 4) : om.includes("Omen of Greater Exaltation") ? 2 : 1;
    let cur: SimItem = { ...it, rarity: rar, mods: [...it.mods] };
    for (let k = 0; k < n; k += 1) {
      const m = pk(cur, { src: "normal", rar, side, floor, cat: cat && k === 0 });
      if (!m) {
        if (k === 0) throw new Error(`${lv} empty pool`);
        break;
      }
      cur = { ...cur, quality: cat && k === 0 ? 0 : cur.quality, mods: [...cur.mods, m] };
    }
    next = cur;
  } else if (lv.includes("Chaos Orb") || lv === "Orb of Annulment") {
    const isC = lv.includes("Chaos Orb");
    const ok = isC ? it.rarity === "RARE" : it.rarity !== "NORMAL";
    const [li, wh] = [
      !isC && om.includes("Omen of Light"),
      isC && om.includes("Omen of Whittling"),
    ];
    const rem = ok ? removableIdxs(it, side, li, wh) : [];
    if (rem.length === 0) throw new Error(`${lv} illegal`);
    const sub: SimItem = { ...it, mods: rmIdx(it.mods, rem[randI(rng, rem.length)] ?? 0) };
    const m = isC ? pk(sub, { src: "normal", rar: "RARE", floor }) : null;
    if (isC && !m) throw new Error(`${lv} empty pool`);
    next = m ? { ...sub, mods: [...sub.mods, m] } : sub;
  } else if (lv === "Fracturing Orb") {
    const frac = it.mods
      .map((m, i) => (!m.fractured && !m.isDesecrated ? i : -1))
      .filter((i) => i >= 0);
    if (it.rarity !== "RARE" || it.mods.some((m) => m.fractured) || frac.length < 4)
      throw new Error("Fracture illegal");
    const ti = frac[randI(rng, frac.length)] ?? 0;
    next = { ...it, mods: it.mods.map((m, i) => (i === ti ? { ...m, fractured: true } : m)) };
  } else if (BONE_RE.test(lv)) {
    if (it.rarity !== "RARE" || it.mods.some((m) => m.isDesecrated))
      throw new Error(`${lv} illegal`);
    const hasMk = it.mods.some((m) => m.sourcePool === "abyss_mark");
    let work = hasMk ? { ...it, mods: it.mods.filter((m) => m.sourcePool !== "abyss_mark") } : it;
    const sMax = side === "prefix" ? it.maxPrefixes : it.maxSuffixes;
    const full =
      it.mods.length >= it.maxPrefixes + it.maxSuffixes ||
      (side !== null && cntS(it, side) >= sMax);
    if (!hasMk && full) {
      const rem = removableIdxs(it, side, false, false);
      if (rem.length === 0) throw new Error(`${lv} no removable mod`);
      work = { ...it, mods: rmIdx(it.mods, rem[randI(rng, rem.length)] ?? 0) };
    }
    const draw = (): SimMod[] => {
      const out: SimMod[] = [];
      const bm = boss ? pk(work, { src: "desecrated", rar: "RARE", side, floor, boss }) : null;
      if (bm) out.push(bm);
      for (let g = 0; out.length < 3 && g < 32; g += 1) {
        const m = pk(work, { src: "desecrated_combined", rar: "RARE", side, floor });
        if (m && !out.some((x) => x.modId === m.modId)) out.push(m);
      }
      return out;
    };
    let offers = draw();
    if (om.includes("Omen of Abyssal Echoes") && !offers.some((m) => desired.has(m.modId)))
      offers = draw();
    const chosen = offers.find((m) => desired.has(m.modId)) ?? offers[0];
    if (!chosen) throw new Error(`${lv} 0 offers`);
    next = { ...work, mods: [...work.mods, { ...chosen, isDesecrated: true }] };
  } else {
    const forced = b.getForcedMod(lv, it.baseSlug);
    if (!forced) throw new Error(`Unknown lever '${lv}'`);
    const [isEss, isMk] = [forced.sourcePool === "essence", forced.sourcePool === "abyss_mark"];
    const noCr = !it.mods.some((m) => m.isCrafted);
    const ok = isEss ? it.rarity === "MAGIC" && noCr : it.rarity === "RARE" && (isMk || noCr);
    const rem = ok && !isEss ? removableIdxs(it, side, false, false) : [];
    if (!ok || (!isEss && rem.length === 0)) throw new Error(`${lv} illegal`);
    const cm: SimMod = { ...forced, isCrafted: !isMk };
    const mods = isEss
      ? [...it.mods, cm]
      : [...rmIdx(it.mods, rem[randI(rng, rem.length)] ?? 0), cm];
    next = { ...it, rarity: "RARE", mods };
  }
  if (verify) assertItemInvariants(next);
  return next;
}
