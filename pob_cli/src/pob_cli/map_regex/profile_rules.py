"""Whole-build damage profile + PoB map-affix simulation rules for `pob map-regex`."""

from __future__ import annotations

from typing import Any


def _num(d: dict[str, Any], key: str, default: float = 0.0) -> float:
    val = d.get(key)
    try:
        return float(val) if val is not None else default
    except (TypeError, ValueError):
        return default


_SEV_RANK = {"safe": 0, "danger": 1, "brick": 2}
# PoB high-tier map values (Data/ModMap.lua): of Insulation 70% avoid ele ailments, Impervious 50% avoid poison/bleed.
_AVOID_ELE_AILMENT_PCT = 70.0
_AVOID_POISON_BLEED_PCT = 50.0
# Whole-build loss thresholds (fraction of total DPS or EHP lost).
_DPS_LOSS_BRICK, _DPS_LOSS_DANGER = 0.40, 0.15
_EHP_LOSS_BRICK, _EHP_LOSS_DANGER = 0.35, 0.12


def _worse(a: tuple[str, str], b: tuple[str, str]) -> tuple[str, str]:
    return a if _SEV_RANK.get(a[0], 0) >= _SEV_RANK.get(b[0], 0) else b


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
    self_speeds = [_num(r, "speed") for r in rows if r.get("selfCast")]
    top = sorted(rows, key=lambda r: _num(r, "combinedDps"), reverse=True)
    main_dps = sum(_num(r, "combinedDps") for r in rows if r.get("isMain"))
    return {
        "totalDps": total,
        # Weight for PoB sims, which only recalculate the selected main skill (1.0 if it is not in the rows).
        "mainShare": (main_dps / total) if main_dps > 0 else 1.0,
        "igniteShare": ign / total,
        "poisonBleedShare": pb / total,
        "critHitShare": crit_hit / total,
        "attackHitShare": attack_hit / total,
        "selfCastSpeed": max(self_speeds) if self_speeds else 0.0,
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


def _sim_dps_loss(base: dict[str, Any], post: dict[str, Any], main_share: float) -> tuple[float, str]:
    """Main-skill DPS loss from a PoB sim, scaled to the main skill's share of whole-build DPS."""
    raw = _loss(_num(base, "combinedDps"), _num(post, "combinedDps"))
    share = min(max(main_share, 0.0), 1.0)
    if share >= 0.999:
        return raw, f"main-skill DPS -{raw * 100:.0f}%"
    return raw * share, f"main-skill DPS -{raw * 100:.0f}% (x{share * 100:.0f}% of build = -{raw * share * 100:.0f}%)"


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
    if degen > 0 and p_net < 0:
        return "brick", f"{detail}; self-degen {degen:,.0f}/s outpaces regen"
    loss = _loss(_sustain_total(base), _sustain_total(post))
    if degen > 0 and b_net > 0 and p_net < 0.35 * b_net:
        return "brick", f"{detail}; degen build keeps only {p_net / b_net * 100:.0f}% of net regen"
    if loss >= 0.2:
        return "danger", f"{detail}; loses {loss * 100:.0f}% of sustain"
    return "safe", f"SAFE: {detail} (sustain loss {loss * 100:.0f}%)"


def _classify_sim_ehp(
    mod_id: str, base: dict[str, Any], post: dict[str, Any], main_share: float = 1.0
) -> tuple[str, str]:
    ehp_loss = _loss(_num(base, "totalEhp"), _num(post, "totalEhp"))
    hit_loss = max(
        _loss(_num(base, "physMaxHit"), _num(post, "physMaxHit")),
        _loss(_num(base, "eleMinMaxHit"), _num(post, "eleMinMaxHit")),
    )
    dps_loss, dps_txt = _sim_dps_loss(base, post, main_share)
    worst = max(ehp_loss, hit_loss)
    detail = (
        f"PoB sim: EHP -{ehp_loss * 100:.0f}%, max hit -{hit_loss * 100:.0f}%"
        + (f", {dps_txt}" if dps_loss >= 0.01 else "")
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
    if mod_id == "less_accuracy":
        share = prof["attackHitShare"]
        if share >= 0.5:
            return "danger", f"Attack hits are {share * 100:.0f}% of whole-build DPS (less Accuracy)"
        return "safe", f"SAFE: attack hits are {share * 100:.0f}% of whole-build DPS"
    return "safe", "SAFE"


_SIM_SUSTAIN = frozenset({"no_regen", "less_recovery", "no_leech"})
_SIM_EHP = frozenset({"max_res", "less_armour_block", "monster_crit", "less_aura"})
