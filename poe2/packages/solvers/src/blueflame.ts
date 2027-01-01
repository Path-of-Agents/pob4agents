// SPDX-License-Identifier: GPL-3.0-only

type Ailment = "ignite" | "shock" | "freeze";

export interface BlueflameRules {
  mode: "off" | "frostflame" | "discharge";
  maxShocks: number;
  freezeUses: number;
  cooldownMs: number;
  immunityMs: number;
  // Recordings show one stack leaving per discharge, but both the older and the newer one do.
  shockConsumption: "oldest" | "newest" | "all";
  protectPartialShock: boolean;
  // "one" spends a single use of freezeUses per discharge, "all" ends the Freeze at once.
  freezeConsumption: "one" | "all";
  energy: Record<Ailment, number>;
}

// Durations represent successful rolls before lock/immunity checks.
// Submit a pulse only when Frostflame hits. Equal timestamps retain input order.
export type BlueflameEvent =
  | { at: number; kind: "pulse" }
  | { at: number; kind: "hit"; triggered: boolean; durations: Partial<Record<Ailment, number>> };

/** Ailments removed by one discharge: 0 or 1 Ignite, Shock stacks, Freeze uses. */
export type DischargeSpend = Record<Ailment, number>;
export type DischargeDamage = Record<"fire" | "lightning" | "cold", number>;

function validateDamage(damage: DischargeDamage) {
  for (const value of [damage.fire, damage.lightning, damage.cold])
    if (!Number.isFinite(value) || value < 0) throw new RangeError("Invalid damage");
}

/**
 * One base roll per element before conversion or gain. Supply resolveHit when the elements
 * interact: conversion and "gained as" share the selected base. A precomputed three-ailment
 * hit cannot recover the contributions of missing sources. With no interaction the identity
 * resolver preserves the two-argument calculation.
 */
export function dischargeDamage(
  base: DischargeDamage,
  spent: DischargeSpend,
  resolveHit: (selected: Readonly<DischargeDamage>) => DischargeDamage = (selected) => selected,
): DischargeDamage {
  validateDamage(base);
  const ignite = count(spent.ignite) > 0;
  const shock = count(spent.shock) > 0;
  const freezes = count(spent.freeze);
  const selected = {
    fire: ignite ? base.fire : 0,
    lightning: shock ? base.lightning : 0,
    cold: base.cold * freezes,
  };
  validateDamage(selected);
  const hit = resolveHit(selected);
  validateDamage(hit);
  // Converted Fire enters Cold only once, even when several Freeze uses were spent.
  return {
    fire: ignite ? hit.fire : 0,
    lightning: shock ? hit.lightning : 0,
    cold: freezes ? hit.cold : 0,
  };
}

function count(value: number, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new RangeError("Invalid time or count");
  return value;
}

/**
 * Experimental single-target trace. Energy is gross gain before threshold, refund or overflow.
 * `before` records pre-event inventory. Hit conditions depend on the trigger.
 */
export function replayBlueflame(events: readonly BlueflameEvent[], rules: BlueflameRules) {
  count(rules.maxShocks, 1);
  count(rules.freezeUses, 1);
  count(rules.cooldownMs);
  count(rules.immunityMs);
  const types = ["ignite", "shock", "freeze"] as const;
  for (const type of types) {
    const value = rules.energy[type];
    if (!Number.isFinite(value) || value < 0) throw new RangeError("Invalid energy");
  }
  let previous = 0;
  let burningUntil = 0;
  let frozenUntil = 0;
  let uses = 0;
  let shocks: number[] = [];
  let ready = 0;
  const blocked = { ignite: 0, shock: 0, freeze: 0 };
  return events.map((event) => {
    const t = count(event.at, previous);
    previous = t;
    shocks = shocks.filter((expiry) => expiry > t);
    if (t >= frozenUntil) uses = 0;
    const before = { ignited: t < burningUntil, shocks: shocks.length, freezeUses: uses };
    const spent: DischargeSpend = { ignite: 0, shock: 0, freeze: 0 };
    const applied: Ailment[] = [];
    const consumed: Ailment[] = [];
    let gain = 0;
    if (event.kind === "hit") {
      for (const type of types) {
        const duration = event.durations[type];
        if (duration === undefined) continue;
        const expiry = count(t + count(duration, 1));
        if (t < blocked[type]) continue;
        if (type === "ignite") {
          if (rules.mode !== "off" && t < burningUntil) continue;
          burningUntil = Math.max(burningUntil, expiry);
        } else if (type === "shock") {
          // Count new stacks only. Ignore refresh at cap in this scenario.
          if (shocks.length >= rules.maxShocks) continue;
          shocks.push(expiry);
        } else {
          if (uses > 0) continue;
          frozenUntil = expiry;
          uses = rules.freezeUses;
        }
        applied.push(type);
        if (!event.triggered) gain += rules.energy[type];
      }
    } else if (rules.mode === "discharge" && t < burningUntil && t >= ready) {
      ready = count(t + rules.cooldownMs);
      const until = count(t + rules.immunityMs);
      consumed.push("ignite");
      spent.ignite = 1;
      burningUntil = t;
      blocked.ignite = until;
      if (shocks.length) {
        consumed.push("shock");
        if (rules.shockConsumption === "all") shocks = [];
        else if (rules.shockConsumption === "newest") shocks.pop();
        else shocks.shift();
        spent.shock = before.shocks - shocks.length;
        if (!shocks.length || rules.protectPartialShock) blocked.shock = until;
      }
      if (uses > 0) {
        consumed.push("freeze");
        uses = rules.freezeConsumption === "all" ? 0 : uses - 1;
        spent.freeze = before.freezeUses - uses;
        if (!uses) blocked.freeze = until;
      }
    }
    return {
      at: t,
      applied,
      consumed,
      before,
      spent,
      gain,
      ignited: t < burningUntil,
      shocks: shocks.length,
      freezeUses: uses,
    };
  });
}

/**
 * Experimental alternative to dischargeDamage. Call once per actual trigger, passing
 * that trigger's own base rolls. The caller checks weapon cooldown and supplies any
 * conversion and gain for ONE complete roll, before filtering each hit's outputs.
 * Resolves deterministic per-hit expectations once. damage sums the trigger, groups
 * holds per-hit values and counts for target multipliers. Top-level flags describe
 * the first hit. This does not simulate damage variance or new applications.
 * Only the three tracked ailments are considered. The shock condition for increased
 * damage is independent of how many shocks still increase damage taken.
 */
export function estimateDischargeHit(
  base: DischargeDamage,
  event: {
    before: { ignited: boolean; shocks: number; freezeUses: number };
    spent: DischargeSpend;
  },
  source: "support" | "weapon",
  shockCondition: "before" | "remaining",
  resolveHit: (roll: Readonly<DischargeDamage>) => DischargeDamage & { convertedChaos?: number } = (
    roll,
  ) => roll,
) {
  validateDamage(base);
  const { before, spent } = event;
  if (
    count(spent.ignite) > Number(before.ignited) ||
    count(spent.shock) > count(before.shocks) ||
    count(spent.freeze) > count(before.freezeUses)
  )
    throw new RangeError("Cannot spend unavailable ailments");
  const weapon = source === "weapon";
  if (!spent.ignite && (weapon || (!spent.shock && !spent.freeze))) return null;

  const copies = weapon ? 1 : Math.max(1, spent.freeze);
  const hit = resolveHit({ ...base });
  validateDamage(hit);
  const chaos = hit.convertedChaos ?? 0;
  if (!Number.isFinite(chaos) || chaos < 0) throw new RangeError("Invalid converted chaos damage");

  const shocksForTaken = weapon ? before.shocks : before.shocks - spent.shock;
  const remainingFreeze = before.freezeUses - spent.freeze;
  const group = (first: boolean, frozen: boolean, count: number) => ({
    count,
    frozen,
    hasElementalAilment:
      frozen ||
      (first && shockCondition === "before" ? before.shocks : shocksForTaken) > 0 ||
      (before.ignited && !spent.ignite),
    damage: {
      fire: first && spent.ignite ? hit.fire : 0,
      lightning: first && !weapon && spent.shock ? hit.lightning : 0,
      cold: !weapon && spent.freeze ? hit.cold : 0,
      chaos,
    },
  });

  // Weapon keeps its separate timing hypothesis. Support spends one Freeze use
  // before each hit. Group identical middle hits without allocating per use.
  const first = group(true, before.freezeUses > Number(!weapon && spent.freeze > 0), 1);
  const groups = [first];
  if (copies > 1) {
    const middle = copies - 1 - Number(remainingFreeze === 0);
    if (middle > 0) groups.push(group(false, true, middle));
    if (!remainingFreeze) groups.push(group(false, false, 1));
  }
  const damage = { ...first.damage, cold: first.damage.cold * copies, chaos: chaos * copies };
  validateDamage(damage);
  if (!Number.isFinite(damage.chaos)) throw new RangeError("Invalid converted chaos damage");
  return {
    copies,
    damage,
    groups,
    shocksForTaken,
    frozen: first.frozen,
    hasElementalAilment: first.hasElementalAilment,
  };
}
