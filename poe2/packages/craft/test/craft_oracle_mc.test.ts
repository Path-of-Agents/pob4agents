// SPDX-License-Identifier: GPL-3.0-only
/**
 * Independent zero-coupling Monte Carlo oracle verification for `@pob4agents/craft`.
 * - AST isolation (`@babel/parser`): `oracle_cleanroom_sim.ts` imports ZERO production modules.
 * - Deterministic pool & legality checks: Staves ilvl=82/floor=70 ladder, forcedMods parity,
 *   Gnawed ilvl<=64 cap, boss-omen base-slug guards, omen-lever compatibility, fractured Essences.
 * - Tier A: full action matrix directly via `executeConcreteStep` (N = 20,000, 4.5 sigma).
 * - Tier B: 5 representative ssp_v2 policies (incl. multi-target Rare/Exalt/Annul/Bone/Alloy/Catalysing)
 *   replayed end-to-end on concrete items (N = 2,000), zero unmapped-state fallback, strict CI.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import { isRecord } from "@pob4agents/core";
import {
  type BaseItemEntry,
  type CraftingMod,
  craftingModFromEntry as cMod,
  createCraftingState,
  type ModEntry,
  type ModPoolEngine,
} from "../src/index.js";
import { buildBidirectionalHypergraph } from "../src/ssp_v2/bidir_graph.js";
import type { PolicyEvalOutput } from "../src/ssp_v2/lagrangian_dual.js";
import { buildPlanContext } from "../src/ssp_v2/plan_context.js";
import { compileFinisher } from "../src/ssp_v2/playbook_replay.js";
import { ROUTE_PROFILES, solveProfileWithOptionalGate } from "../src/ssp_v2/policy_eval.js";
import {
  encodeV2State as encV2,
  createFreshV2State as freshV2,
  HEAVY_PAD_WEIGHT_THRESHOLD as HEAVY_W,
  isStateGoalSatisfiedV2 as isGoalV2,
  craftingStateToV2State as toV2,
} from "../src/ssp_v2/state_codec.js";
import type {
  GoalSetInput,
  ResolvedGoalSet,
  SspV2State,
  WhittleSafetyCode,
} from "../src/ssp_v2/types.js";
import * as sim from "./oracle_cleanroom_sim.js";
import { loadRealEngine, loadRealStore } from "./ssot_fixture_loader.js";

const [TIER_A_N, TIER_B_N, SIGMA] = [20_000, 2_000, 4.5] as const;
const CAT_RE = /\d+%\s+([a-z]+)\s+催化剂品质/;
const [EX, CH, AN] = ["Exalted Orb", "Chaos Orb", "Orb of Annulment"] as const;
const BANNED_LOADER_NAMES: ReadonlySet<string> = new Set([
  "require",
  "createRequire",
  "getBuiltinModule",
]);
const o = (s: string): readonly [string] => [`Omen of ${s}`];
const BASES = [
  { name: "Amethyst Ring", slug: "Rings", ilvl: 82, bone: "Ancient Collarbone", cat: "life" },
  { name: "Solar Amulet", slug: "Amulets", ilvl: 82, bone: "Ancient Collarbone", cat: "defence" },
  { name: "Gemini Bow", slug: "Bows", ilvl: 82, bone: "Ancient Jawbone", cat: null },
  { name: "Volatile Wand", slug: "Wands", ilvl: 82, bone: "Ancient Jawbone", cat: null },
] as const;

type SSet = ReadonlySet<string>;
type CRow = readonly [
  string,
  sim.SimRarity,
  readonly CraftingMod[],
  string,
  readonly string[],
  SSet,
  SSet,
  number?,
  (string | null)?,
];

function collectStaticImportSpecifiers(source: string): string[] {
  const ast = parse(source, { sourceType: "module", plugins: ["typescript"] });
  const specs: string[] = [];
  const checkStr = (node: unknown, ctx: string): void => {
    assert.ok(
      isRecord(node) && node.type === "StringLiteral" && typeof node.value === "string",
      `Non-literal module specifier in ${ctx}`,
    );
    specs.push(node.value);
  };
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!isRecord(node) || typeof node.type !== "string") return;
    if (
      node.type === "ImportDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      (node.type === "ExportNamedDeclaration" && node.source !== null && node.source !== undefined)
    ) {
      checkStr(node.source, node.type);
    } else if (node.type === "ImportExpression") {
      checkStr(node.source, "ImportExpression");
    } else if (node.type === "CallExpression") {
      const callee = node.callee;
      if (isRecord(callee) && callee.type === "Import") {
        const args = Array.isArray(node.arguments) ? node.arguments : [];
        checkStr(args[0], "import()");
      } else if (
        isRecord(callee) &&
        callee.type === "Identifier" &&
        typeof callee.name === "string" &&
        BANNED_LOADER_NAMES.has(callee.name)
      ) {
        assert.fail(`Forbidden dynamic loader call '${callee.name}()' in oracle_cleanroom_sim.ts`);
      } else if (
        isRecord(callee) &&
        callee.type === "MemberExpression" &&
        isRecord(callee.property) &&
        callee.property.type === "Identifier" &&
        typeof callee.property.name === "string" &&
        BANNED_LOADER_NAMES.has(callee.property.name)
      ) {
        assert.fail(
          `Forbidden dynamic loader member '.${callee.property.name}()' in oracle_cleanroom_sim.ts`,
        );
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === "loc" || k === "start" || k === "end" || k === "tokens" || k === "comments")
        continue;
      if (typeof v === "object" && v !== null) visit(v);
    }
  };
  visit(ast.program);
  return specs;
}

function topFam(mods: readonly ModEntry[], excl: SSet): Set<string> {
  const byF = new Map<string, { w: number; ids: string[] }>();
  for (const m of mods) {
    if (m.families.some((f) => excl.has(f))) continue;
    const p = byF.get(m.familyId);
    if (p) {
      p.w += m.weight;
      p.ids.push(m.modId);
    } else byF.set(m.familyId, { w: m.weight, ids: [m.modId] });
  }
  const top = [...byF.values()].sort((a, b) => b.w - a.w)[0];
  if (!top) throw new Error("No eligible target family");
  return new Set(top.ids);
}

function toSimMod(b: sim.CleanroomBundle, slug: string, cm: CraftingMod): sim.SimMod {
  const f = b
    .getSlugMods(slug)
    .find((m) => m.modId === cm.modId && (!cm.isDesecrated || m.sourcePool === "desecrated"));
  if (!f) throw new Error(`Missing cleanroom mod ${slug}:${cm.modId}`);
  return { ...f, fractured: cm.fractured, isCrafted: cm.isCrafted, isDesecrated: cm.isDesecrated };
}

function assertBinom(label: string, emp: number, exp: number, n = TIER_A_N): void {
  if (exp <= 0 || exp >= 1) assert.equal(emp, exp, `${label}: expected ${exp}, got ${emp}`);
  else {
    const z = Math.abs(emp - exp) / Math.sqrt((exp * (1 - exp)) / n);
    assert.ok(z <= SIGMA, `${label}: ${emp.toFixed(5)} vs ${exp.toFixed(5)} z=${z.toFixed(2)}`);
  }
}

function runTierACase(
  b: sim.CleanroomBundle,
  it: sim.SimItem,
  lv: string,
  om: readonly string[],
  tIds: SSet,
  pIds: SSet,
  seed: number,
  cache: Map<string, sim.WeightedCdf>,
  trials = TIER_A_N,
): readonly [number, number] {
  const rng = sim.createMulberry32(seed);
  const isAnnul = lv === AN;
  const isFrac = lv === "Fracturing Orb";
  const isAbyss = lv === "Essence of the Abyss";
  let hits = 0;
  let col = 0;
  for (let t = 0; t < trials; t += 1) {
    const res = sim.executeConcreteStep(b, it, lv, om, tIds, rng, cache, true);
    const colHit = res.removed !== null && pIds.has(res.removed.modId);
    if (colHit) col += 1;
    else if (isAnnul) hits += 1;
    else if (isFrac) {
      if (res.fractured !== null && tIds.has(res.fractured.modId)) hits += 1;
    } else if (isAbyss) {
      if (res.added.length > 0) hits += 1;
    } else if (res.added.some((m) => tIds.has(m.modId))) {
      hits += 1;
    }
  }
  return [hits / trials, col / trials];
}

function buildFixtures(eng: ModPoolEngine, baseName: string, ilvl: number) {
  const base = eng.resolveBase(baseName);
  const tags = new Set([...base.tags, "default"]);
  const pick = (s: sim.SimSide, p: "normal" | "desecrated", boss: string | null = null) =>
    eng
      .getModTiers(base.poe2dbSlug, p)
      .filter(
        (m) =>
          m.affixSide === s &&
          m.requiredLevel <= ilvl &&
          m.weight > 0 &&
          (!boss || m.bossTag === boss),
      );
  const prefs = pick("prefix", "normal").filter((m) => eng.isTagEligible(m, tags));
  const suffs = pick("suffix", "normal").filter((m) => eng.isTagEligible(m, tags));
  const dist = (
    pool: readonly ModEntry[],
    n: number,
    hi: boolean,
    skip?: readonly (ModEntry | undefined)[],
  ) => {
    const seen = new Set<string>((skip ?? []).flatMap((x) => (x ? x.families : [])));
    const out: ModEntry[] = [];
    const sorted = [...pool].sort((a, b) =>
      hi ? b.requiredLevel - a.requiredLevel : a.requiredLevel - b.requiredLevel,
    );
    for (const m of sorted) {
      if (m.families.some((f) => seen.has(f))) continue;
      out.push(m);
      for (const f of m.families) seen.add(f);
      if (out.length >= n) break;
    }
    return out;
  };
  const [[p0, p1], [s0, s1]] = [dist(prefs, 2, true), dist(suffs, 2, true)];
  const [[pLow], [sLow]] = [dist(prefs, 1, false, [p0, p1]), dist(suffs, 1, false, [s0, s1])];
  const [desecMod, amanamu] = [
    pick("suffix", "desecrated")[0],
    pick("prefix", "desecrated", "amanamu"),
  ];
  if (!p0 || !p1 || !pLow || !s0 || !s1 || !sLow || !desecMod || amanamu.length === 0)
    throw new Error(`Insufficient fixture mods for ${baseName}`);
  return { base, prefs, suffs, p0, p1, pLow, s0, s1, sLow, desecMod, amanamu };
}

function mkSim(
  b: BaseItemEntry,
  ilvl: number,
  rarity: sim.SimRarity,
  mods: readonly sim.SimMod[] = [],
  quality = 0,
  catalystTag: string | null = null,
): sim.SimItem {
  const { poe2dbSlug: baseSlug, maxPrefixes, maxSuffixes, tags: baseTags } = b;
  return { baseSlug, ilvl, rarity, maxPrefixes, maxSuffixes, baseTags, quality, catalystTag, mods };
}

function projectToV2(
  it: sim.SimItem,
  goal: ResolvedGoalSet,
  weights: ReadonlyMap<string, number>,
): SspV2State {
  let hitMask = 0;
  let fracIdx = -1;
  let hitBits = 0;
  for (let i = 0; i < goal.allTargets.length; i += 1) {
    const t = goal.allTargets[i];
    if (!t) continue;
    for (let j = 0; j < it.mods.length; j += 1) {
      const m = it.mods[j];
      if (!m || !t.matchingModIds.has(m.modId)) continue;
      hitMask |= 1 << i;
      hitBits |= 1 << j;
      if (m.fractured) fracIdx = i;
      break;
    }
  }
  let minT = 1e9;
  let minJ = 1e9;
  let minTP = 1e9;
  let minJP = 1e9;
  let minTS = 1e9;
  let minJS = 1e9;
  let nP = 0;
  let nS = 0;
  let jN = 0;
  let jP = 0;
  let jS = 0;
  let fl = 0;
  let dJunk: sim.SimSide | null = null;
  for (let j = 0; j < it.mods.length; j += 1) {
    const m = it.mods[j];
    if (!m) continue;
    const isHit = (hitBits & (1 << j)) !== 0;
    const isP = m.side === "prefix";
    if (isP) nP += 1;
    else nS += 1;
    fl |=
      (m.isCrafted ? 1 : 0) | (m.sourcePool === "abyss_mark" ? 2 : 0) | (m.isDesecrated ? 4 : 0);
    if (m.isDesecrated && !m.fractured && !isHit && dJunk === null) dJunk = m.side;
    if (m.fractured) continue;
    const rl = m.requiredLevel;
    if (isHit) {
      if (rl < minT) minT = rl;
      if (isP && rl < minTP) minTP = rl;
      if (!isP && rl < minTS) minTS = rl;
    } else {
      jN += 1;
      if (rl < minJ) minJ = rl;
      if (isP) {
        jP += 1;
        if (rl < minJP) minJP = rl;
      } else {
        jS += 1;
        if (rl < minJS) minJS = rl;
      }
      if ((weights.get(m.modId) ?? 0) >= HEAVY_W) fl |= 8;
    }
  }
  const w: WhittleSafetyCode = jN === 0 ? 0 : minJ < minT ? 1 : minJ === minT ? 2 : 3;
  const sw = (jP > 0 && minJP < minTP ? 1 : 0) | (jS > 0 && minJS < minTS ? 2 : 0);
  const sideWhittleMask = it.rarity === "RARE" && hitMask !== 0 && w >= 2 ? sw : 0;
  return {
    rarity: it.rarity,
    hitMask,
    nPref: nP,
    nSuff: nS,
    whittleState: w,
    sideWhittleMask,
    heavyPad: (fl & 8) !== 0,
    hasCrafted: (fl & 1) !== 0,
    hasAbyssMark: (fl & 2) !== 0,
    hasDesecrated: (fl & 4) !== 0,
    desecratedJunkSide: dJunk,
    fracturedTargetIdx: fracIdx,
  };
}

describe("independent clean-room Monte Carlo craft oracle", () => {
  it("enforces zero production imports in oracle_cleanroom_sim.ts via @babel/parser AST", () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(path.resolve(dir, "../../test/oracle_cleanroom_sim.ts"), "utf8");
    const specs = collectStaticImportSpecifiers(src);
    assert.ok(specs.length > 0, "Expected node:* built-in imports");
    for (const s of specs) {
      assert.ok(s.startsWith("node:"), `Forbidden non-node import: '${s}'`);
      assert.ok(!s.includes("../src") && !s.startsWith("@pob4agents/"), `Forbidden import: '${s}'`);
    }
  });

  it("matches Staves ilvl=82/floor=70 ladder, forcedMods parity, and bone/omen/essence legality", () => {
    const eng = loadRealEngine();
    const store = loadRealStore();
    const bundle = sim.loadCleanroomBundle();

    const staffBase = eng.resolveBase("Voltaic Staff");
    const staffProd = eng.eligiblePool(
      createCraftingState(staffBase, 82, { rarity: "NORMAL", mods: [] }),
      {
        targetRarity: "MAGIC",
        minModLevel: 70,
      },
    );
    const staffSim = sim.buildCdf(bundle, mkSim(staffBase, 82, "NORMAL"), {
      src: "normal",
      rar: "MAGIC",
      floor: 70,
    });
    assert.deepEqual(
      new Set(staffSim.mods.map((m) => m.modId)),
      new Set(staffProd.map(([m]) => m.modId)),
      "Staves ilvl=82 floor=70 mod set must match production exactly",
    );
    assert.equal(
      staffSim.total,
      staffProd.reduce((s, [, w]) => s + w, 0),
      "Staves ilvl=82 floor=70 total pool weight must match production",
    );

    let forcedChecked = 0;
    for (const lv of store.levers) {
      for (const [slug, prodModId] of Object.entries(lv.forcedMods)) {
        const simMod = bundle.getForcedMod(lv.name, slug);
        assert.equal(simMod?.modId, prodModId, `forcedMods mismatch for ${lv.name} on ${slug}`);
        forcedChecked += 1;
      }
    }
    assert.ok(forcedChecked > 1000, `Expected >1000 forcedMods pairs, checked ${forcedChecked}`);

    const rng = sim.createMulberry32(0x12345678);
    const emp = new Set<string>();
    const ringFx = buildFixtures(eng, "Amethyst Ring", 82);
    const ringMods = [ringFx.p0, ringFx.p1, ringFx.s0].map((m) =>
      toSimMod(bundle, "Rings", cMod(m)),
    );
    const rareRing = mkSim(ringFx.base, 82, "RARE", ringMods);
    assert.throws(
      () => sim.executeConcreteStep(bundle, rareRing, "Gnawed Collarbone", [], emp, rng),
      /max ilvl 64/,
    );
    assert.throws(
      () => sim.executeConcreteStep(bundle, rareRing, EX, o("Whittling"), emp, rng),
      /Bad omen/,
    );

    const robeBase = eng.resolveBase("Vile Robe");
    const robePref = eng
      .getModTiers(robeBase.poe2dbSlug, "normal")
      .find((m) => m.affixSide === "prefix");
    assert.ok(robePref !== undefined);
    const rareRobe = mkSim(robeBase, 82, "RARE", [
      toSimMod(bundle, robeBase.poe2dbSlug, cMod(robePref)),
    ]);
    assert.throws(
      () => sim.executeConcreteStep(bundle, rareRobe, "Ancient Rib", o("the Liege"), emp, rng),
      /Boss omen/,
    );

    const withMark = sim.executeConcreteStep(
      bundle,
      rareRing,
      "Essence of the Abyss",
      [],
      emp,
      rng,
    ).item;
    assert.throws(
      () => sim.executeConcreteStep(bundle, withMark, "Essence of the Abyss", [], emp, rng),
      /illegal/,
    );

    const breachRes = sim.executeConcreteStep(
      bundle,
      rareRing,
      "Essence of the Breach",
      [],
      emp,
      rng,
    );
    assert.equal(breachRes.added[0]?.fractured, true);
    assert.throws(
      () => sim.executeConcreteStep(bundle, breachRes.item, "Essence of the Breach", [], emp, rng),
      /illegal/,
    );
  });

  it("Tier A: matches production probabilities within 4.5 sigma via executeConcreteStep (N=20,000)", () => {
    const eng = loadRealEngine();
    const bundle = sim.loadCleanroomBundle();
    const tierACache = new Map<string, sim.WeightedCdf>();
    let count = 0;
    for (let bi = 0; bi < BASES.length; bi += 1) {
      const cfg = BASES[bi];
      if (!cfg) continue;
      const fx = buildFixtures(eng, cfg.name, cfg.ilvl);
      const emp = new Set<string>();
      const [prefT, suffT] = [topFam(fx.prefs, emp), topFam(fx.suffs, emp)];
      const [mP0, mP1, mPLo] = [cMod(fx.p0), cMod(fx.p1), cMod(fx.pLow)];
      const [mS0, mS1, mSLo] = [cMod(fx.s0), cMod(fx.s1), cMod(fx.sLow)];
      const mFrac = cMod(fx.p0, { fractured: true });
      const mDesec = cMod(fx.desecMod, { isDesecrated: true });
      const r2P1S = [mP0, mP1, mS0];
      const excl = new Set(r2P1S.flatMap((m) => m.families));
      const [rPrefT, rSuffT] = [topFam(fx.prefs, excl), topFam(fx.suffs, excl)];
      const pP1 = new Set([mP1.modId]);
      const pS0 = new Set([mS0.modId]);
      const bossT = new Set([fx.amanamu[0]?.modId ?? ""]);
      const chM = [mFrac, mP1, mPLo, mS0];
      const whM = [mFrac, mP1, mS0, mSLo];
      const anM = [mFrac, mS0, mS1];
      const cases: CRow[] = [
        ["transmute", "NORMAL", [], "Orb of Transmutation", [], prefT, emp],
        ["greater_trans", "NORMAL", [], "Greater Orb of Transmutation", [], prefT, emp],
        ["augment", "MAGIC", [mP0], "Orb of Augmentation", [], suffT, emp],
        ["perfect_regal", "MAGIC", [mP0, mS0], "Perfect Regal Orb", [], rPrefT, emp],
        ["exalt", "RARE", r2P1S, EX, [], rSuffT, emp],
        ["sin_exalt", "RARE", r2P1S, EX, o("Sinistral Exaltation"), rPrefT, emp],
        ["dex_exalt", "RARE", r2P1S, EX, o("Dextral Exaltation"), rSuffT, emp],
        ["gt_exalt", "RARE", r2P1S, EX, o("Greater Exaltation"), rSuffT, emp],
        ["chaos_frac", "RARE", chM, CH, [], rSuffT, pP1],
        ["sin_erasure", "RARE", chM, CH, o("Sinistral Erasure"), rSuffT, pP1],
        ["whittling", "RARE", whM, CH, o("Whittling"), rSuffT, pP1],
        ["dex_annul", "RARE", anM, AN, o("Dextral Annulment"), emp, pS0],
      ];
      if (bi === 0) {
        const pool = [mP0, mP1, mS0, mS1, mDesec];
        const tiePref = fx.prefs.find(
          (m) => m.requiredLevel === fx.sLow.requiredLevel && m.familyId !== fx.p0.familyId,
        );
        const mTieP = tiePref ? cMod(tiePref) : mPLo;
        const essMod = bundle.getForcedMod("Essence of Grounding", cfg.slug);
        const perfEssMod = bundle.getForcedMod("Perfect Essence of the Mind", cfg.slug);
        const abyssMod = bundle.getForcedMod("Essence of the Abyss", cfg.slug);
        assert.ok(essMod && perfEssMod && abyssMod);
        const rareNoMind = [mFrac, mS0, mS1];
        const sideWhM = [mFrac, mP1, mPLo, mS0, mSLo];
        cases.push(
          ["alchemy_4draw", "NORMAL", [], "Orb of Alchemy", [], prefT, emp],
          [
            "whittle_tie_50",
            "RARE",
            [mFrac, mTieP, mSLo],
            CH,
            o("Whittling"),
            rSuffT,
            new Set([mTieP.modId]),
          ],
          [
            "whittle_sin_erasure",
            "RARE",
            sideWhM,
            CH,
            ["Omen of Whittling", "Omen of Sinistral Erasure"],
            rSuffT,
            pP1,
          ],
          [
            "essence_magic",
            "MAGIC",
            [mP0],
            "Essence of Grounding",
            [],
            new Set([essMod.modId]),
            emp,
          ],
          [
            "perfect_essence",
            "RARE",
            rareNoMind,
            "Perfect Essence of the Mind",
            [],
            new Set([perfEssMod.modId]),
            pS0,
          ],
          ["abyss_mark", "RARE", r2P1S, "Essence of the Abyss", [], new Set([abyssMod.modId]), pP1],
          ["desec_echoes", "RARE", r2P1S, cfg.bone, o("Abyssal Echoes"), rPrefT, emp],
          ["desec_boss", "RARE", r2P1S, cfg.bone, o("the Liege"), bossT, emp],
          ["fracture", "RARE", pool, "Fracturing Orb", [], new Set([mP0.modId]), emp],
          ["annul_light", "RARE", pool, AN, o("Light"), emp, new Set([mP0.modId, mS0.modId])],
        );
      }
      if (bi === 1 && cfg.cat !== null) {
        const catO = o("Catalysing Exaltation");
        cases.push(["catalysing", "RARE", r2P1S, EX, catO, rPrefT, emp, 20, cfg.cat]);
      }
      for (let ci = 0; ci < cases.length; ci += 1) {
        const c = cases[ci];
        if (!c) continue;
        const [name, rarity, mods, lv, om, targets, prot, quality = 0, catalystTag = null] = c;
        const st = createCraftingState(fx.base, cfg.ilvl, { rarity, mods, quality, catalystTag });
        const prod = eng.evaluateAction(st, targets, lv, om, prot);
        const sm = mods.map((m) => toSimMod(bundle, cfg.slug, m));
        const it = mkSim(fx.base, cfg.ilvl, rarity, sm, quality, catalystTag);
        const seed = 0x9e3779b1 ^ ((bi + 1) * 7919 + (ci + 1) * 104729);
        const [hitR, colR] = runTierACase(bundle, it, lv, om, targets, prot, seed, tierACache);
        if (name === "alchemy_4draw") {
          // Verify exact i.i.d. 1-(1-p)^4 formula parity against clean-room single-draw CDF,
          // and confirm concrete 4-draw without-replacement MC sits strictly above i.i.d.
          const cdf = sim.buildCdf(bundle, it, { src: "normal", rar: "RARE", floor: 1 });
          let targetW = 0;
          for (const m of cdf.mods) if (targets.has(m.modId)) targetW += m.weight;
          const iid4 = 1 - (1 - targetW / cdf.total) ** 4;
          assert.ok(
            Math.abs(iid4 - prod.hitProbability) < 1e-12,
            `alchemy_4draw formula drift: ${iid4} vs ${prod.hitProbability}`,
          );
          assert.ok(
            hitR > prod.hitProbability && hitR <= prod.hitProbability + 0.035,
            `alchemy_4draw sequential MC=${hitR.toFixed(4)} vs i.i.d.=${prod.hitProbability.toFixed(4)}`,
          );
          assert.equal(colR, 0);
        } else {
          assertBinom(`${cfg.slug}/${name}.hit`, hitR, prod.hitProbability);
          assertBinom(`${cfg.slug}/${name}.collat`, colR, prod.collateralRemoveProbability);
        }
        count += 1;
      }
    }
    assert.ok(count >= 58, `Expected >= 58 Tier A scenarios, ran ${count}`);
  });

  it("Tier B: replays 5 full ssp_v2 policies (Rare/Exalt/Annul/Bone/Alloy/Catalysing) with 0 unmapped states", () => {
    const eng = loadRealEngine();
    const bundle = sim.loadCleanroomBundle();
    const minCost = ROUTE_PROFILES.find((p) => p.id === "min_cost");
    assert.ok(minCost !== undefined);
    const recipes: ReadonlyArray<readonly [string, string, number, GoalSetInput, number]> = [
      ["boots_ms_bc100", "Sekhema Sandals", 82, { mustHave: ["T2 movement speed"] }, 100],
      [
        "gloves_pen_alloy_bc3",
        "Furtive Wraps",
        82,
        { mustHave: ["Damage Penetrates Elemental Resistances"] },
        3,
      ],
      ["ring_life_bc80", "Amethyst Ring", 82, { mustHave: ["T2 maximum life"] }, 80],
      [
        "robe_es_cold_bc3",
        "Vile Robe",
        82,
        { mustHave: ["T2 maximum energy shield", "T2 cold resistance"] },
        3,
      ],
      [
        "ring_life_res_bc150",
        "Amethyst Ring",
        82,
        { mustHave: ["T2 maximum life", "T2 fire resistance"] },
        150,
      ],
    ];
    const allObserved = new Set<string>();
    for (let ri = 0; ri < recipes.length; ri += 1) {
      const rec = recipes[ri];
      if (!rec) continue;
      const [label, baseName, ilvl, goal, bc] = rec;
      const ctx = buildPlanContext(eng, baseName, ilvl, goal, { baseCostEx: bc });
      const sV2 = toV2(ctx.startCrafting, ctx.goalSet, ctx.cache.modWeightsById);
      const graph = buildBidirectionalHypergraph(sV2, freshV2(), ctx.cache, bc, ctx.gate);
      assert.ok(graph.goalIds.size > 0, `${label}: unreachable goal`);
      const fin = compileFinisher(null, ctx.priceBook);
      const solved: PolicyEvalOutput = solveProfileWithOptionalGate(
        graph,
        minCost,
        ctx.gate,
        fin,
        bc,
        bc,
      ).solution;
      const solverExp = (solved.moneyValues[graph.startId] ?? 0) + bc;
      const desiredIds = new Set(ctx.goalSet.allTargets.flatMap((t) => [...t.matchingModIds]));
      const be = ctx.bEntry;
      const fresh = mkSim(be, ilvl, "NORMAL");
      const rng = sim.createMulberry32(0x517cc1b7 ^ ((ri + 1) * 31337));
      const cc = new Map<string, sim.WeightedCdf>();
      const idxOf = (s: SspV2State) => graph.stateIndexByCode.get(encV2(s));
      let completed = 0;
      let sum = 0;
      let sumSq = 0;
      for (let k = 0; k < TIER_B_N; k += 1) {
        let cur = fresh;
        let cost = bc;
        for (let step = 0; step < 2000; step += 1) {
          const v2 = projectToV2(cur, ctx.goalSet, ctx.cache.modWeightsById);
          if (isGoalV2(v2, ctx.goalSet, be.maxPrefixes, be.maxSuffixes)) {
            completed += 1;
            break;
          }
          let sid = idxOf(v2);
          if (sid === undefined && (v2.sideWhittleMask ?? 0) !== 0)
            sid = idxOf({ ...v2, sideWhittleMask: 0 });
          if (sid === undefined && v2.heavyPad)
            sid = idxOf({ ...v2, heavyPad: false, sideWhittleMask: 0 });
          const pi = sid !== undefined ? (solved.policyIdx[sid] ?? -1) : -1;
          const act = sid !== undefined && pi >= 0 ? graph.actionsBySid[sid]?.[pi] : undefined;
          assert.ok(
            act !== undefined,
            `${label}: unmapped state ${JSON.stringify(v2)} (sid=${String(sid)}, pi=${pi})`,
          );
          if (act.kind === "restart") {
            cur = fresh;
            cost += bc;
            continue;
          }
          allObserved.add(act.leverName);
          for (const om of act.omens) allObserved.add(om);
          if (act.omens.includes("Omen of Catalysing Exaltation")) {
            const ct = CAT_RE.exec(act.note)?.[1] ?? ctx.cache.relevantCatalystTags[0]?.tag ?? null;
            cur = { ...cur, quality: 20, catalystTag: ct };
          }
          cur = sim.executeConcreteStep(
            bundle,
            cur,
            act.leverName,
            act.omens,
            desiredIds,
            rng,
            cc,
          ).item;
          cost += act.currencyCostEx;
        }
        sum += cost;
        sumSq += cost * cost;
      }
      assert.equal(completed, TIER_B_N, `${label}: all ${TIER_B_N} episodes must finish`);
      const mcMean = sum / TIER_B_N;
      const se = Math.sqrt(Math.max(0, sumSq / TIER_B_N - mcMean * mcMean) / TIER_B_N);
      const tol = Math.max(1e-9, SIGMA * se);
      assert.ok(
        Math.abs(mcMean - solverExp) <= tol,
        `${label}: MC=${mcMean.toFixed(2)} vs ssp_v2=${solverExp.toFixed(2)} (SE=${se.toFixed(2)}, tol=${tol.toFixed(2)})`,
      );
    }
    assert.ok(
      [...allObserved].some((x) => x.includes("Exalted")),
      `Expected Exalt in Tier B: ${[...allObserved].join(",")}`,
    );
    assert.ok(
      [...allObserved].some((x) => x.includes("Annulment")),
      `Expected Annul in Tier B: ${[...allObserved].join(",")}`,
    );
    assert.ok(
      [...allObserved].some((x) => /Rib|Collarbone|Jawbone/.test(x)),
      `Expected Bone in Tier B: ${[...allObserved].join(",")}`,
    );
    assert.ok(
      [...allObserved].some((x) => x.includes("Alloy")),
      `Expected Alloy in Tier B: ${[...allObserved].join(",")}`,
    );
    assert.ok(
      allObserved.has("Omen of Catalysing Exaltation"),
      `Expected Catalysing Omen in Tier B`,
    );
  });
});
