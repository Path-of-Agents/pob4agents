// SPDX-License-Identifier: GPL-3.0-only
import { type DischargeDamage, estimateDischargeHit } from "./blueflame.js";

type Hit = NonNullable<ReturnType<typeof estimateDischargeHit>>;
type Trigger = Parameters<typeof estimateDischargeHit>[1];
type Source = {
  base: DischargeDamage;
  resolveHit?: Parameters<typeof estimateDischargeHit>[4];
};

/** One successful external consumption, e.g. a spending row from replayBlueflame.
 * weaponApplies describes successful NEW applications available for immediate
 * consumption, not pre-existing stacks. No application is assumed by default.
 */
export type DualDischargeEvent = Trigger & {
  at: number;
  weaponApplies?: { shock?: boolean; freezeUses?: number };
};

export interface DualDischargeOptions {
  durationMs: number;
  weaponCooldownMs: number;
  weaponReadyAtMs?: number;
  weapon: Source;
  support: Source;
  shockCondition: "before" | "remaining";
  /** Return damage after target multipliers for ONE hit. Defaults to raw hit damage. */
  damagePerHit?: (
    group: Hit["groups"][number],
    source: "weapon" | "support",
    shocksForTaken: number,
  ) => number;
}

function integer(value: number, min = 0) {
  if (!Number.isSafeInteger(value) || value < min) throw new RangeError("Invalid time or count");
  return value;
}

/**
 * Experimental, single-target discharge-only DPS over [0, durationMs).
 * Initial support uses the original spend. A ready weapon fires once on Ignite.
 * Its new Shock and first Freeze use share one follow-up; remaining uses are Cold-only.
 * The follow-up never rolls another weapon or reapplies ailments. Caller owns external
 * trigger timing, initial inventory, immunity checks and successful application rolls.
 */
export function estimateDualDischarge(
  events: readonly DualDischargeEvent[],
  options: DualDischargeOptions,
) {
  const { durationMs, weaponCooldownMs, shockCondition, damagePerHit } = options;
  integer(durationMs, 1);
  integer(weaponCooldownMs);
  let ready = integer(options.weaponReadyAtMs ?? 0);
  let previous = 0;
  let hits = 0;
  let weaponDamage = 0;
  let supportDamage = 0;
  function sum(hit: Hit | null, source: "weapon" | "support") {
    if (!hit) return 0;
    let total = 0;
    for (const group of hit.groups) {
      const { fire, cold, lightning, chaos } = group.damage;
      const amount = damagePerHit
        ? damagePerHit(group, source, hit.shocksForTaken)
        : fire + cold + lightning + chaos;
      if (!Number.isFinite(amount) || amount < 0) throw new RangeError("Invalid hit damage");
      total += group.count * amount;
    }
    return total;
  }
  const trace = events.map((event) => {
    const at = integer(event.at, previous);
    if (at >= durationMs) throw new RangeError("Event outside damage window");
    previous = at;
    const support = (spend: Trigger) =>
      estimateDischargeHit(
        options.support.base,
        spend,
        "support",
        shockCondition,
        options.support.resolveHit,
      );
    const initial = support(event);
    const weapon =
      at >= ready && event.spent.ignite
        ? estimateDischargeHit(
            options.weapon.base,
            event,
            "weapon",
            shockCondition,
            options.weapon.resolveHit,
          )
        : null;
    const freeze = integer(event.weaponApplies?.freezeUses ?? 0);
    const shock = Number(event.weaponApplies?.shock ?? false);
    let followUp: Hit | null = null;
    if (weapon) {
      ready = integer(at + weaponCooldownMs);
      if (shock || freeze) {
        const remainingFreeze = event.before.freezeUses - event.spent.freeze;
        if (freeze && remainingFreeze) throw new RangeError("Cannot reapply an active Freeze");
        followUp = support({
          before: {
            ignited: false,
            shocks: event.before.shocks - event.spent.shock + shock,
            freezeUses: remainingFreeze + freeze,
          },
          spent: { ignite: 0, shock, freeze },
        });
      }
    }
    const count = (weapon?.copies ?? 0) + (initial?.copies ?? 0) + (followUp?.copies ?? 0);
    const weaponHit = sum(weapon, "weapon");
    const supportHits = sum(initial, "support") + sum(followUp, "support");
    hits = integer(hits + count);
    weaponDamage += weaponHit;
    supportDamage += supportHits;
    return {
      at,
      initial,
      weapon,
      followUp,
      hits: count,
      damage: weaponHit + supportHits,
      weaponReadyAtMs: ready,
    };
  });
  const damage = weaponDamage + supportDamage;
  const dps = damage / (durationMs / 1000);
  if (!Number.isFinite(dps) || !Number.isFinite(damage))
    throw new RangeError("Invalid cycle damage");
  return { trace, hits, weaponDamage, supportDamage, damage, dps, weaponReadyAtMs: ready };
}
