"""Loss guardrails, unmodelled-effect detection, ranking and variant collapsing for `pob tree prune`."""

from __future__ import annotations

import math
from typing import Any

DEFAULT_MAX_DPS_LOSS_PCT = 5.0
DEFAULT_MAX_EHP_LOSS_PCT = 5.0
DEFAULT_MAX_REGEN_LOSS_PCT = 10.0

_MAX_HIT_KEYS = (
    "PhysicalMaximumHitTaken",
    "FireMaximumHitTaken",
    "ColdMaximumHitTaken",
    "LightningMaximumHitTaken",
    "ChaosMaximumHitTaken",
)


def _num(val: Any) -> float | None:
    if isinstance(val, bool) or val is None:
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        return f if math.isfinite(f) else None
    try:
        f = float(str(val).strip())
        return f if math.isfinite(f) else None
    except ValueError:
        return None


def _drop_pct(before: float | None, after: float | None) -> float | None:
    """Percent lost from `before` to `after` (positive = loss), or None when not comparable."""
    if before is None or after is None or before <= 0.0:
        return None
    return (before - after) / before * 100.0


def _life_regen(stats: dict[str, Any]) -> float | None:
    net = _num(stats.get("NetLifeRegen"))
    return net if net is not None else _num(stats.get("LifeRegenRecovery"))


def evaluate_loss_guardrails(
    base_stats: dict[str, Any],
    cand_stats: dict[str, Any],
    *,
    dps_key: str = "CombinedDPS",
    max_dps_loss_pct: float = DEFAULT_MAX_DPS_LOSS_PCT,
    max_ehp_loss_pct: float = DEFAULT_MAX_EHP_LOSS_PCT,
    max_regen_loss_pct: float = DEFAULT_MAX_REGEN_LOSS_PCT,
) -> tuple[list[str], dict[str, Any]]:
    """Flag a removal that costs more than the allowed share of DPS, EHP, any max hit, or life regen.

    TotalEHP alone misses armour and per-type max-hit losses (it is bound by the weakest damage
    type), so each `*MaximumHitTaken` is held to the EHP limit too.
    """
    violations: list[str] = []
    details: dict[str, Any] = {}

    dps_drop = _drop_pct(_num(base_stats.get(dps_key)), _num(cand_stats.get(dps_key)))
    if dps_drop is not None and dps_drop > max_dps_loss_pct:
        details["dpsLoss"] = {"lossPct": round(dps_drop, 2), "limitPct": max_dps_loss_pct}
        violations.append(f"DPS -{dps_drop:.1f}% > {max_dps_loss_pct:g}%")

    ehp_drop = _drop_pct(_num(base_stats.get("TotalEHP")), _num(cand_stats.get("TotalEHP")))
    if ehp_drop is not None and ehp_drop > max_ehp_loss_pct:
        details["ehpLoss"] = {"lossPct": round(ehp_drop, 2), "limitPct": max_ehp_loss_pct}
        violations.append(f"EHP -{ehp_drop:.1f}% > {max_ehp_loss_pct:g}%")

    hit_breaks: dict[str, float] = {}
    for key in _MAX_HIT_KEYS:
        drop = _drop_pct(_num(base_stats.get(key)), _num(cand_stats.get(key)))
        if drop is not None and drop > max_ehp_loss_pct:
            hit_breaks[key.replace("MaximumHitTaken", "")] = round(drop, 2)
    if hit_breaks:
        details["maxHitLoss"] = {"lossPct": hit_breaks, "limitPct": max_ehp_loss_pct}
        worst_type, worst = max(hit_breaks.items(), key=lambda kv: kv[1])
        violations.append(f"{worst_type} MaxHit -{worst:.1f}% > {max_ehp_loss_pct:g}%")

    base_regen = _life_regen(base_stats)
    regen_drop = _drop_pct(base_regen, _life_regen(cand_stats))
    if regen_drop is not None and regen_drop > max_regen_loss_pct:
        details["lifeRegenLoss"] = {
            "before": round(base_regen or 0.0, 1),
            "lossPct": round(regen_drop, 2),
            "limitPct": max_regen_loss_pct,
        }
        violations.append(f"LifeRegen -{regen_drop:.1f}% > {max_regen_loss_pct:g}%")

    return violations, details


def has_measurable_change(base_stats: dict[str, Any], cand_stats: dict[str, Any], *, rel_eps: float = 1e-4) -> bool:
    """True when any stat PoB returned for both sides moved by more than `rel_eps` (relative)."""
    for key, b_raw in base_stats.items():
        b = _num(b_raw)
        c = _num(cand_stats.get(key))
        if b is None or c is None:
            continue
        if abs(c - b) > rel_eps * max(1.0, abs(b)):
            return True
    return False


def branch_has_stats(node_ids: tuple[int, ...] | list[int], nodes: dict[int, dict[str, Any]]) -> bool:
    """True when any node in the branch has an effect of its own (empty sockets and bare travel nodes do not).

    Masteries, notables and keystones always count: a mastery's chosen effect is not in its tree stats.
    """
    for nid in node_ids:
        nd = nodes.get(int(nid)) or {}
        if str(nd.get("type") or "") in ("Mastery", "Notable", "Keystone"):
            return True
        stats = nd.get("stats")
        if isinstance(stats, list) and any(str(s).strip() for s in stats):
            return True
    return False


def sort_key_for_branch(entry: dict[str, Any], sort_by: str) -> tuple[Any, ...]:
    """Least loss first. `worst` ranks by the larger of the DPS and EHP loss per point."""
    is_empty = 0 if entry.get("kind") == "empty_socket" else 1
    dps_pt = round(float(entry.get("dpsPctPerPt") or 0.0), 6)
    ehp_pt = round(float(entry.get("ehpPctPerPt") or 0.0), 6)
    pts = int(entry.get("points") or 1)
    ids = entry.get("nodeIds") or []
    if sort_by == "ehp":
        return (-ehp_pt, is_empty, -dps_pt, -pts, ids)
    if sort_by == "dps":
        return (-dps_pt, is_empty, -ehp_pt, -pts, ids)
    if sort_by == "pts":
        return (-pts, is_empty, -min(dps_pt, ehp_pt), ids)
    return (-min(dps_pt, ehp_pt), is_empty, -max(dps_pt, ehp_pt), -pts, ids)


def collapse_variants(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep the best-ranked branch per wheel; sub-branches of the same wheel become `variantCount`."""
    out: list[dict[str, Any]] = []
    by_group: dict[str, dict[str, Any]] = {}
    for e in entries:
        # Masteries count with their wheel; cluster leaves stay apart (each is a different notable).
        on_wheel = e.get("kind") in ("wheel", "wheel_spur", "mastery") and e.get("wheel")
        group = e.get("wheel") if on_wheel else e.get("key")
        group = str(group)
        head = by_group.get(group)
        if head is None:
            head = {**e, "variantCount": 1}
            by_group[group] = head
            out.append(head)
        else:
            head["variantCount"] = int(head.get("variantCount") or 1) + 1
    return out
