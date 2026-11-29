"""Whole-build damage profile + PoB map-affix simulation rules for `pob map-regex`."""

from __future__ import annotations

from typing import Any


def _num(d: dict[str, Any], key: str, default: float = 0.0) -> float:
    val = d.get(key)
    try:
        return float(val) if val is not None else default
    except (TypeError, ValueError):
        return default


def _stat(m: dict[str, Any], key: str) -> tuple[str, float]:
    """("val"|"inf"|"missing", value) for a PoB stat.

    PoB omits the stats it could not compute and flags unkillable ones as infinity (`infinite`), so a key that
    is absent, null or flagged `missing` is *unknown* -- never a real 0 that would read as 0% or 100% loss.
    """
    if bool((m.get("infinite") or {}).get(key)):
        return "inf", 0.0
    if bool((m.get("missing") or {}).get(key)):
        return "missing", 0.0
    val = m.get(key)
    if val is None:
        return "missing", 0.0
    try:
        f = float(val)
    except (TypeError, ValueError):
        return "missing", 0.0
    if f != f:  # NaN
        return "missing", 0.0
    return ("inf" if f == float("inf") else "val"), f


def _dps_known(m: dict[str, Any]) -> float | None:
    """PoB's whole-build Full DPS, or None when the sim did not measure it."""
    state, val = _stat(m, "fullDps")
    return val if state == "val" else None


_SEV_RANK = {"safe": 0, "danger": 1, "brick": 2}
# PoB high-tier map values (Data/ModMap.lua): of Insulation 70% avoid ele ailments, Impervious 50% avoid poison/bleed.
_AVOID_ELE_AILMENT_PCT = 70.0
_AVOID_POISON_BLEED_PCT = 50.0
# Whole-build loss thresholds (fraction of total DPS or EHP lost).
_DPS_LOSS_BRICK, _DPS_LOSS_DANGER = 0.40, 0.15
_EHP_LOSS_BRICK, _EHP_LOSS_DANGER = 0.35, 0.12


def _worse(a: tuple[str, str], b: tuple[str, str]) -> tuple[str, str]:
    return a if _SEV_RANK.get(a[0], 0) >= _SEV_RANK.get(b[0], 0) else b


def self_cast_speed(probe: dict[str, Any]) -> float:
    """Fastest self-cast skill rate.

    Zero-DPS rows (`noDps`) count: a self-cast hex such as Impending Doom still casts every second even
    though the engine cannot measure a DPS for it, so its rate must reach the action-speed rule.
    """
    speeds = [
        _num(r, "speed")
        for r in (probe.get("damageSkills") or [])
        if r.get("selfCast") and _num(r, "speed") > 0
    ]
    return max(speeds, default=0.0)


def build_profile(probe: dict[str, Any]) -> dict[str, Any] | None:
    """Aggregate every enabled damaging skill into whole-build damage shares (None for legacy probes)."""
    rows = [r for r in (probe.get("damageSkills") or []) if _num(r, "combinedDps") > 0]
    if not rows:
        return None
    total = sum(_num(r, "combinedDps") for r in rows)
    ign = sum(_num(r, "igniteDps") for r in rows)
    pb = sum(_num(r, "poisonDps") + _num(r, "bleedDps") for r in rows)
    crit_hit = sum(_num(r, "hitDps") for r in rows if _num(r, "critChance") >= 40)
    attack_hit = sum(_num(r, "hitDps") for r in rows if r.get("isAttack"))
    top = sorted(rows, key=lambda r: _num(r, "combinedDps"), reverse=True)
    return {
        "totalDps": total,
        "igniteShare": ign / total,
        "poisonBleedShare": pb / total,
        "critHitShare": crit_hit / total,
        "attackHitShare": attack_hit / total,
        "selfCastSpeed": self_cast_speed(probe),
        "skills": [
            {
                "name": r.get("name") or "?",
                "share": _num(r, "combinedDps") / total,
                "igniteShare": _num(r, "igniteDps") / total,
                "triggered": bool(r.get("isTriggered")),
            }
            for r in top[:6]
        ],
    }


def _sim(probe: dict[str, Any], mod_id: str) -> tuple[dict[str, Any], dict[str, Any]] | None:
    sims = probe.get("mapSims") or {}
    base = sims.get("baseline")
    m = (sims.get("mods") or {}).get(mod_id)
    if not isinstance(base, dict) or not isinstance(m, dict):
        return None
    return base, m


def _loss(base: float, post: float) -> float:
    return max(0.0, 1.0 - post / base) if base > 0 else 0.0


def sim_dps_loss_known(base: dict[str, Any], post: dict[str, Any]) -> bool:
    """True when both sides measured whole-build Full DPS, so the DPS loss is a real number."""
    return _sim_dps_loss(base, post)[0] is not None


def _sim_dps_loss(base: dict[str, Any], post: dict[str, Any]) -> tuple[float | None, str]:
    """Whole-build DPS loss from a PoB sim, or None when it is unknown.

    The probe puts every enabled skill group into PoB's Full DPS for the sims, so `fullDps` includes
    shared effects on every skill. Without it the main skill alone says nothing about the other skills
    (0% on the main skill can hide 50% on a secondary one), so the loss is unknown, never 0 -- and a
    post value the engine could not compute is unknown too, not a 100% loss.
    """
    b_dps, p_dps = _dps_known(base), _dps_known(post)
    if b_dps is None or p_dps is None or b_dps <= 0:
        return None, "whole-build DPS unknown"
    loss = _loss(b_dps, p_dps)
    return loss, f"whole-build DPS -{loss * 100:.0f}%"


def _sustain_total(m: dict[str, Any]) -> float:
    # Negative net regen must not offset other channels; leech is a rate and already >= 0.
    return (
        max(_num(m, "netLifeRegen"), 0.0)
        + _num(m, "lifeLeechRate")
        + max(_num(m, "netEsRegen"), 0.0)
        + _num(m, "esLeechRate")
    )


def _classify_sim_sustain(mod_id: str, base: dict[str, Any], post: dict[str, Any]) -> tuple[str, str]:
    """PoB-recalculated sustain: life/ES regen net of degens (RF etc.) plus life/ES leech."""
    b_net, p_net = _num(base, "netLifeRegen"), _num(post, "netLifeRegen")
    b_leech, p_leech = _num(base, "lifeLeechRate"), _num(post, "lifeLeechRate")
    # PoB folds self-degens (RF, ...) into NetLifeRegen without always exposing LifeDegen.
    degen = max(_num(base, "lifeDegen"), _num(base, "lifeRegen") - b_net, 0.0)
    detail = f"PoB sim: NetLifeRegen {b_net:,.0f}->{p_net:,.0f}/s, Leech {b_leech:,.0f}->{p_leech:,.0f}/s"
    b_es, p_es = _num(base, "netEsRegen") + _num(base, "esLeechRate"), _num(post, "netEsRegen") + _num(post, "esLeechRate")
    if b_es > 0 or p_es > 0:
        detail += f", ES {b_es:,.0f}->{p_es:,.0f}/s"
    # BRICK only when the mod itself pushes net regen below zero (or deeper below it); a build that
    # already runs a negative baseline (RF carried by leech) is not bricked by a mod that changes nothing.
    if degen > 0 and p_net < 0 and p_net < b_net - 1.0:
        return "brick", f"{detail}; self-degen {degen:,.0f}/s outpaces regen"
    loss = _loss(_sustain_total(base), _sustain_total(post))
    if degen > 0 and b_net > 0 and p_net < 0.35 * b_net:
        return "brick", f"{detail}; degen build keeps only {p_net / b_net * 100:.0f}% of net regen"
    if loss >= 0.2:
        return "danger", f"{detail}; loses {loss * 100:.0f}% of sustain"
    return "safe", f"SAFE: {detail} (sustain loss {loss * 100:.0f}%)"


def _inf(m: dict[str, Any], key: str) -> bool:
    return bool((m.get("infinite") or {}).get(key))


def _defence_loss(base: dict[str, Any], post: dict[str, Any], key: str) -> tuple[float | None, str]:
    """Loss for an EHP/max-hit stat, or (None, "unknown") when PoB did not measure it on both sides.

    Unkillable stats arrive as `infinite` (never 0), and stats the engine omitted arrive as `missing`: an
    unknown stat must not be read as 0 loss (hides a brick) or as 100% loss (invents one).
    """
    b_state, b_val = _stat(base, key)
    p_state, p_val = _stat(post, key)
    if b_state == "inf" and p_state == "inf":
        return 0.0, "inf"
    if b_state == "inf":  # unkillable -> killable is a hard loss
        return 1.0, ("inf->unknown" if p_state == "missing" else f"inf->{p_val:,.0f}")
    if p_state == "inf":
        return 0.0, "+inf"
    if b_state == "missing" or p_state == "missing" or b_val <= 0:
        return None, "unknown"
    loss = _loss(b_val, p_val)
    return loss, ("-<1%" if 0 < loss < 0.005 else f"-{loss * 100:.0f}%")


def sim_defence_known(base: dict[str, Any], post: dict[str, Any]) -> bool:
    """True when the sim measured at least one EHP / max-hit stat on both sides.

    A sim that measured nothing is unknown, so it must not clear the heuristic verdict (same floor rule as
    an unknown whole-build DPS).
    """
    return any(
        _stat(base, key)[0] != "missing" and _stat(post, key)[0] != "missing"
        for key in ("totalEhp", "physMaxHit", "eleMinMaxHit")
    )


def _classify_sim_ehp(mod_id: str, base: dict[str, Any], post: dict[str, Any]) -> tuple[str, str]:
    ehp_loss, ehp_txt = _defence_loss(base, post, "totalEhp")
    phys_loss, phys_txt = _defence_loss(base, post, "physMaxHit")
    ele_loss, ele_txt = _defence_loss(base, post, "eleMinMaxHit")
    known_hits = [(loss, txt) for loss, txt in ((phys_loss, phys_txt), (ele_loss, ele_txt)) if loss is not None]
    hit_loss, hit_txt = max(known_hits) if known_hits else (None, "unknown")
    dps_loss_opt, dps_txt = _sim_dps_loss(base, post)
    dps_loss = dps_loss_opt or 0.0  # unknown: callers keep the heuristic verdict as a floor
    known = [loss for loss in (ehp_loss, hit_loss) if loss is not None]
    worst = max(known, default=0.0)  # unknown stats never contribute a loss
    detail = (
        f"PoB sim: EHP {ehp_txt}, max hit {hit_txt}"
        + (f", {dps_txt}" if dps_loss_opt is None or dps_loss >= 0.01 else "")
    )
    if worst >= _EHP_LOSS_BRICK or dps_loss >= _DPS_LOSS_BRICK:
        return "brick", detail
    if worst >= _EHP_LOSS_DANGER or dps_loss >= _DPS_LOSS_DANGER:
        return "danger", detail
    return "safe", f"SAFE: {detail}"


def _dps_loss_sev(loss: float, detail: str) -> tuple[str, str]:
    if loss >= _DPS_LOSS_BRICK:
        return "brick", detail
    if loss >= _DPS_LOSS_DANGER:
        return "danger", detail
    return "safe", f"SAFE: {detail}"


def _top_source(prof: dict[str, Any], key: str) -> str:
    best = max(prof["skills"], key=lambda s: s.get(key, 0.0), default=None)
    return f" (mostly {best['name']})" if best and best.get(key, 0.0) > 0 else ""


def _classify_offence_profile(mod_id: str, prof: dict[str, Any]) -> tuple[str, str]:
    """Rules judged on whole-build DPS shares across all enabled skills."""
    if mod_id == "avoid_ailments":
        share = prof["igniteShare"]
        loss = share * _AVOID_ELE_AILMENT_PCT / 100.0
        return _dps_loss_sev(
            loss,
            f"Ignite is {share * 100:.0f}% of whole-build DPS{_top_source(prof, 'igniteShare')}; "
            f"{_AVOID_ELE_AILMENT_PCT:.0f}% avoid -> ~{loss * 100:.0f}% DPS lost",
        )
    if mod_id == "avoid_poison_bleed":
        share = prof["poisonBleedShare"]
        loss = share * _AVOID_POISON_BLEED_PCT / 100.0
        return _dps_loss_sev(
            loss,
            f"Poison+Bleed is {share * 100:.0f}% of whole-build DPS; "
            f"{_AVOID_POISON_BLEED_PCT:.0f}% avoid -> ~{loss * 100:.0f}% DPS lost",
        )
    if mod_id == "crit_res":
        share = prof["critHitShare"]
        if share >= 0.5:
            return "danger", f"Crit hits are {share * 100:.0f}% of whole-build DPS"
        return "safe", f"SAFE: crit hits are {share * 100:.0f}% of whole-build DPS"
    return "safe", "SAFE"


_SIM_SUSTAIN = frozenset({"no_regen", "less_recovery", "no_leech"})
_SIM_EHP = frozenset({"max_res", "less_armour_block", "monster_crit", "less_aura"})
