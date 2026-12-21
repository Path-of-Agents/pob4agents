// SPDX-License-Identifier: GPL-3.0-only
/**
 * Workload S1 (`WORKLOAD_SPEC.md#s1-craft-mdp`) exact deterministic action generator.
 * Pure isomorphic module (0 node:* imports).
 */

import {
  CHAOS_ORB_FLOORS,
  EXALT_ORB_FLOORS,
  REGAL_ORB_FLOORS,
  selectBoneTierForIlvl,
} from "../rules/version_rules.js";
import {
  type CompiledWorkloadContext,
  mergeDistCanonical,
  packMdpState,
  type WorkloadDistPair,
  type WorkloadRawAction,
} from "./workload_pool.js";

/**
 * Frozen Phase 1 `WORKLOAD_SPEC.md#S1.5` benchmark floors (`1 / 55 / 70`) preserved for
 * bit-for-bit parity against the S1 `craft_cases.json` workload fixture.
 * Live PoE2 1.0 crafting solvers read `CRAFT_VERSION_RULES` (`greater: 44`).
 */
const TRANSMUTE_ORBS: ReadonlyArray<readonly [string, number]> = [
  ["Orb of Transmutation", 1],
  ["Greater Orb of Transmutation", 55],
  ["Perfect Orb of Transmutation", 70],
];
const AUGMENT_ORBS: ReadonlyArray<readonly [string, number]> = [
  ["Orb of Augmentation", 1],
  ["Greater Orb of Augmentation", 55],
  ["Perfect Orb of Augmentation", 70],
];
const REGAL_ORBS = REGAL_ORB_FLOORS;
const EXALT_ORBS = EXALT_ORB_FLOORS;
const CHAOS_ORBS = CHAOS_ORB_FLOORS;

function appendMagicActions(
  ctx: CompiledWorkloadContext,
  acts: WorkloadRawAction[],
  rar: number,
  hm: number,
  np: number,
  ns: number,
  hc: number,
  hd: number,
  hf: number,
  ha: number,
): void {
  const op = np < 1;
  const os = ns < 1;
  if (op || os) {
    for (const [nm, fl] of AUGMENT_ORBS) {
      const probs = ctx.normalAddProbs(op, os, fl, hm);
      const dist = ctx.addDist(
        rar,
        hm,
        np,
        ns,
        hc,
        hd,
        hf,
        ha,
        probs.hits,
        probs.missP,
        probs.missS,
      );
      if (dist.length > 0)
        acts.push({ kind: "lever", rawCost: ctx.priceOf(nm), numOmens: 0, trans: dist });
    }
  }
  const regalOmens: ReadonlyArray<readonly [string | null, boolean, boolean]> = [
    [null, true, true],
    ["Omen of Sinistral Coronation", true, false],
    ["Omen of Dextral Coronation", false, true],
  ];
  for (const [nm, fl] of REGAL_ORBS) {
    const baseP = ctx.priceOf(nm);
    for (const [omen, op2, os2] of regalOmens) {
      const probs = ctx.normalAddProbs(op2, os2, fl, hm);
      const dist = ctx.addDist(
        rar,
        hm,
        np,
        ns,
        hc,
        hd,
        hf,
        ha,
        probs.hits,
        probs.missP,
        probs.missS,
        2,
      );
      if (dist.length > 0) {
        acts.push({
          kind: "lever",
          rawCost: baseP + (omen !== null ? ctx.priceOf(omen) : 0.0),
          numOmens: omen !== null ? 1 : 0,
          trans: dist,
        });
      }
    }
  }
  if (hc === 0) {
    for (let idx = 0; idx < ctx.nTargets; idx += 1) {
      if ((hm & (1 << idx)) !== 0) continue;
      const isP = ctx.tSides[idx] === 1 ? 1 : 0;
      for (const entry of ctx.matchEss[idx] ?? []) {
        const nxt = packMdpState(2, hm | (1 << idx), np + isP, ns + (1 - isP), 1, hd, hf, ha);
        acts.push({
          kind: "lever",
          rawCost: entry.cost,
          numOmens: 0,
          trans: [{ stateKey: nxt, prob: 1.0 }],
        });
      }
    }
  }
}

function appendRarePrimaryActions(
  ctx: CompiledWorkloadContext,
  acts: WorkloadRawAction[],
  rar: number,
  hm: number,
  np: number,
  ns: number,
  hc: number,
  hd: number,
  hf: number,
  ha: number,
  junkP: number,
  junkS: number,
  totM: number,
): void {
  const op = np < ctx.maxP;
  const os = ns < ctx.maxS;
  if (op || os) {
    const exaltOmens: ReadonlyArray<readonly [string | null, boolean, boolean]> = [
      [null, op, os],
      ["Omen of Sinistral Exaltation", op, false],
      ["Omen of Dextral Exaltation", false, os],
    ];
    for (const [nm, fl] of EXALT_ORBS) {
      const baseP = ctx.priceOf(nm);
      for (const [omen, op2, os2] of exaltOmens) {
        if (!op2 && !os2) continue;
        const probs = ctx.normalAddProbs(op2, os2, fl, hm);
        const dist = ctx.addDist(
          rar,
          hm,
          np,
          ns,
          hc,
          hd,
          hf,
          ha,
          probs.hits,
          op ? probs.missP : 0.0,
          os ? probs.missS : 0.0,
        );
        if (dist.length > 0) {
          acts.push({
            kind: "lever",
            rawCost: baseP + (omen !== null ? ctx.priceOf(omen) : 0.0),
            numOmens: omen !== null ? 1 : 0,
            trans: dist,
          });
        }
      }
    }
  }
  if (totM > 0) {
    const annulBase = ctx.priceOf("Orb of Annulment");
    const annulOmens: ReadonlyArray<readonly [string | null, number]> = [
      [null, 0],
      ["Omen of Sinistral Annulment", 1],
      ["Omen of Dextral Annulment", 2],
    ];
    for (const [omen, so] of annulOmens) {
      const rp = so !== 2 ? np : 0;
      const rs = so !== 1 ? ns : 0;
      const rt = rp + rs - (hf !== 0 && so === 0 ? 1 : 0);
      if (rt <= 0) continue;
      const distRaw: WorkloadDistPair[] = [];
      if (rp > 0 && junkP > 0)
        distRaw.push({
          stateKey: packMdpState(rar, hm, np - 1, ns, hc, hd, hf, ha),
          prob: junkP / rt,
        });
      if (rs > 0 && junkS > 0)
        distRaw.push({
          stateKey: packMdpState(rar, hm, np, ns - 1, hc, hd, hf, ha),
          prob: junkS / rt,
        });
      for (let idx = 0; idx < ctx.nTargets; idx += 1) {
        if (
          (hm & (1 << idx)) === 0 ||
          (so !== 0 && ctx.tSides[idx] !== so) ||
          (hf !== 0 && idx === 0)
        )
          continue;
        const dp = ctx.tSides[idx] === 1 ? 1 : 0;
        distRaw.push({
          stateKey: packMdpState(rar, hm & ~(1 << idx), np - dp, ns - (1 - dp), hc, hd, hf, ha),
          prob: 1.0 / rt,
        });
      }
      const md = mergeDistCanonical(distRaw);
      if (md.length > 0) {
        acts.push({
          kind: "lever",
          rawCost: annulBase + (omen !== null ? ctx.priceOf(omen) : 0.0),
          numOmens: omen !== null ? 1 : 0,
          trans: md,
        });
      }
    }
  }
  if (junkP + junkS > 0) {
    const pJp = junkP / (junkP + junkS);
    const whittleCost = ctx.priceOf("Omen of Whittling");
    for (const [nm, fl] of CHAOS_ORBS) {
      const distRaw: WorkloadDistPair[] = [];
      for (const [remPFlag, ws] of [
        [1, pJp],
        [0, 1.0 - pJp],
      ] as const) {
        if (ws <= 0.0) continue;
        const sp = np - remPFlag;
        const ss = ns - (1 - remPFlag);
        const probs = ctx.normalAddProbs(sp < ctx.maxP, ss < ctx.maxS, fl, hm);
        for (const pair of ctx.addDist(
          rar,
          hm,
          sp,
          ss,
          hc,
          hd,
          hf,
          ha,
          probs.hits,
          probs.missP,
          probs.missS,
        )) {
          distRaw.push({ stateKey: pair.stateKey, prob: ws * pair.prob });
        }
      }
      const md = mergeDistCanonical(distRaw);
      if (md.length > 0)
        acts.push({
          kind: "lever",
          rawCost: ctx.priceOf(nm) + whittleCost,
          numOmens: 1,
          trans: md,
        });
    }
  }
}

function appendRareAdvancedActions(
  ctx: CompiledWorkloadContext,
  acts: WorkloadRawAction[],
  rar: number,
  hm: number,
  np: number,
  ns: number,
  hc: number,
  hd: number,
  hf: number,
  ha: number,
  hitP: number,
  hitS: number,
  junkP: number,
  junkS: number,
  totM: number,
): void {
  const op = np < ctx.maxP;
  const os = ns < ctx.maxS;
  if (hc === 0 && totM > 0) {
    const crystOmens: ReadonlyArray<readonly [string | null, number]> = [
      [null, 0],
      ["Omen of Sinistral Crystallisation", 1],
      ["Omen of Dextral Crystallisation", 2],
    ];
    for (let idx = 0; idx < ctx.nTargets; idx += 1) {
      if ((hm & (1 << idx)) !== 0) continue;
      const isP = ctx.tSides[idx] === 1 ? 1 : 0;
      for (const entry of ctx.matchPerf[idx] ?? []) {
        for (const [omen, so] of crystOmens) {
          const rp = so !== 2 ? np : 0;
          const rs = so !== 1 ? ns : 0;
          const rt = rp + rs;
          if (rt <= 0) continue;
          const distRaw: WorkloadDistPair[] = [];
          if (
            rp > 0 &&
            junkP > 0 &&
            ((isP === 1 && np - 1 < ctx.maxP) || (isP === 0 && ns < ctx.maxS))
          ) {
            distRaw.push({
              stateKey: packMdpState(
                rar,
                hm | (1 << idx),
                np - 1 + isP,
                ns + (1 - isP),
                1,
                hd,
                hf,
                ha,
              ),
              prob: junkP / rt,
            });
          }
          if (
            rs > 0 &&
            junkS > 0 &&
            ((isP === 0 && ns - 1 < ctx.maxS) || (isP === 1 && np < ctx.maxP))
          ) {
            distRaw.push({
              stateKey: packMdpState(
                rar,
                hm | (1 << idx),
                np + isP,
                ns - 1 + (1 - isP),
                1,
                hd,
                hf,
                ha,
              ),
              prob: junkS / rt,
            });
          }
          for (let hi = 0; hi < ctx.nTargets; hi += 1) {
            if ((hm & (1 << hi)) === 0 || (so !== 0 && ctx.tSides[hi] !== so)) continue;
            const dp = ctx.tSides[hi] === 1 ? 1 : 0;
            const np2 = np - dp + isP;
            const ns2 = ns - (1 - dp) + (1 - isP);
            if (np2 <= ctx.maxP && ns2 <= ctx.maxS) {
              distRaw.push({
                stateKey: packMdpState(
                  rar,
                  (hm & ~(1 << hi)) | (1 << idx),
                  np2,
                  ns2,
                  1,
                  hd,
                  hf,
                  ha,
                ),
                prob: 1.0 / rt,
              });
            }
          }
          const md = mergeDistCanonical(distRaw);
          if (md.length > 0) {
            acts.push({
              kind: "lever",
              rawCost: entry.cost + (omen !== null ? ctx.priceOf(omen) : 0.0),
              numOmens: omen !== null ? 1 : 0,
              trans: md,
            });
          }
        }
      }
    }
  }
  if (ctx.boneFamily !== null && ctx.boneFamily.length > 0 && hd === 0 && (op || os)) {
    const boneSpec = selectBoneTierForIlvl(ctx.ilvl, ctx.boneFamily);
    const bname = boneSpec.name;
    const bfloor = boneSpec.minModLevelFloor;
    const bonePrice = ctx.priceOf(bname);
    const desecOmens: ReadonlyArray<readonly [string | null, boolean, boolean, boolean]> = [
      [null, op, os, false],
      ["Omen of Sinistral Necromancy", op, false, false],
      ["Omen of Dextral Necromancy", false, os, false],
      ["Omen of Abyssal Echoes", op, os, true],
    ];
    for (const [omen, op2, os2, ech] of desecOmens) {
      if (!op2 && !os2) continue;
      const probs = ctx.desecrateProbs(op2, os2, bfloor, hm, ech);
      const dist = ctx.addDist(
        rar,
        hm,
        np,
        ns,
        hc,
        hd,
        hf,
        ha,
        probs.hits,
        op ? probs.missP : 0.0,
        os ? probs.missS : 0.0,
        undefined,
        true,
        true,
      );
      if (dist.length > 0) {
        acts.push({
          kind: "lever",
          rawCost: bonePrice + (omen !== null ? ctx.priceOf(omen) : 0.0),
          numOmens: omen !== null ? 1 : 0,
          trans: dist,
        });
      }
    }
  }
  if (totM === 4 && hf === 0 && hm !== 0) {
    const pLock = (hitP + hitS) / 4.0;
    const md = mergeDistCanonical([
      { stateKey: packMdpState(rar, hm, np, ns, hc, hd, 1, ha), prob: pLock },
      { stateKey: ctx.startKey, prob: 1.0 - pLock },
    ]);
    if (md.length > 0)
      acts.push({ kind: "lever", rawCost: ctx.priceOf("Fracturing Orb"), numOmens: 0, trans: md });
  }
}

export function generateWorkloadActions(
  ctx: CompiledWorkloadContext,
  stateKey: number,
): WorkloadRawAction[] {
  const rar = (stateKey >>> 16) & 3;
  const hm = (stateKey >>> 10) & 63;
  if (hm === ctx.fullMask) return [];
  const np = (stateKey >>> 7) & 7;
  const ns = (stateKey >>> 4) & 7;
  const hc = (stateKey >>> 3) & 1;
  const hd = (stateKey >>> 2) & 1;
  const hf = (stateKey >>> 1) & 1;
  const ha = stateKey & 1;

  const acts: WorkloadRawAction[] = [];
  if (stateKey !== ctx.startKey) {
    acts.push({
      kind: "restart",
      rawCost: Math.max(0.1, ctx.baseCostEx),
      numOmens: 0,
      trans: [{ stateKey: ctx.startKey, prob: 1.0 }],
    });
  }
  if (rar === 0) {
    for (const [nm, fl] of TRANSMUTE_ORBS) {
      const probs = ctx.normalAddProbs(true, true, fl, 0);
      const dist = ctx.addDist(
        rar,
        hm,
        np,
        ns,
        hc,
        hd,
        hf,
        ha,
        probs.hits,
        probs.missP,
        probs.missS,
        1,
      );
      if (dist.length > 0)
        acts.push({ kind: "lever", rawCost: ctx.priceOf(nm), numOmens: 0, trans: dist });
    }
    return acts;
  }
  if (rar === 1) {
    appendMagicActions(ctx, acts, rar, hm, np, ns, hc, hd, hf, ha);
    return acts;
  }
  let hitP = 0;
  let hitS = 0;
  for (let i = 0; i < ctx.nTargets; i += 1) {
    if ((hm & (1 << i)) !== 0) {
      if (ctx.tSides[i] === 1) hitP += 1;
      else hitS += 1;
    }
  }
  const junkP = Math.max(0, np - hitP);
  const junkS = Math.max(0, ns - hitS);
  const totM = np + ns;
  appendRarePrimaryActions(ctx, acts, rar, hm, np, ns, hc, hd, hf, ha, junkP, junkS, totM);
  appendRareAdvancedActions(
    ctx,
    acts,
    rar,
    hm,
    np,
    ns,
    hc,
    hd,
    hf,
    ha,
    hitP,
    hitS,
    junkP,
    junkS,
    totM,
  );
  return acts;
}
