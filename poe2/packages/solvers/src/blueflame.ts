// SPDX-License-Identifier: GPL-3.0-only

type Ailment = "ignite" | "shock" | "freeze";

export interface BlueflameRules {
  mode: "off" | "frostflame" | "discharge";
  maxShocks: number;
  freezeUses: number;
  cooldownMs: number;
  immunityMs: number;
  // Two stacks followed by one visible stack does not establish server ordering.
  shockConsumption: "oldest" | "all";
  protectPartialShock: boolean;
  energy: Record<Ailment, number>;
}

// Durations represent successful rolls before lock/immunity checks.
// Submit a pulse only when Frostflame hits. Equal timestamps retain input order.
export type BlueflameEvent =
  | { at: number; kind: "pulse" }
  | { at: number; kind: "hit"; triggered: boolean; durations: Partial<Record<Ailment, number>> };

function count(value: number, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new RangeError("Invalid time or count");
  return value;
}

/** Experimental single-target trace. Energy is gross gain before threshold, refund or overflow. */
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
      burningUntil = t;
      blocked.ignite = until;
      if (shocks.length) {
        consumed.push("shock");
        if (rules.shockConsumption === "all") shocks = [];
        else shocks.shift();
        if (!shocks.length || rules.protectPartialShock) blocked.shock = until;
      }
      if (uses > 0) {
        consumed.push("freeze");
        uses--;
        if (!uses) blocked.freeze = until;
      }
    }
    return {
      at: t,
      applied,
      consumed,
      gain,
      ignited: t < burningUntil,
      shocks: shocks.length,
      freezeUses: uses,
    };
  });
}
