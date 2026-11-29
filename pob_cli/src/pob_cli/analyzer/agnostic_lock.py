"""Detect the `The Agnostic` ES=0 lock that Cast when Stunned / Valyrium / Bloodnotch loops depend on.

Pure functions over `list_items` / `list_skills` payloads, shared by the tree mutators
(`tree change` / `batch` cautions) and `tree prune` (guardrail) so both agree.
"""

from __future__ import annotations

from typing import Any

from ..formatters import strip_pob_escapes

THE_AGNOSTIC_NODE_ID = 19732

AGNOSTIC_CWS_ITEM_TOKENS: tuple[str, ...] = (
    "valyrium",
    "女武神",
    "战日",
    "戰日",
    "bloodnotch",
    "血痕",
    "缺血症",
    "immutable force",
    "不变之力",
    "不變之力",
    "永恒之力",
)
AGNOSTIC_CWS_SKILL_TOKENS: tuple[str, ...] = (
    "cast when stunned",
    "晕眩时施放",
    "暈眩時施放",
)

AGNOSTIC_BRICK_CAUTION = (
    "[BUILD-BRICK RISK] Deallocating 'The Agnostic' (19732) restores Energy Shield > 0, "
    "granting inherent 50% Stun Avoidance and raising Valyrium's ES-based Stun Threshold "
    "— breaking Cast when Stunned / Bloodnotch recovery loops! "
    "Do NOT unspec The Agnostic even with Blood Magic."
)


def _blob(obj: dict[str, Any], keys: tuple[str, ...]) -> str:
    return strip_pob_escapes(" ".join(str(obj.get(k) or "") for k in keys)).lower()


def has_agnostic_cws_loop(items_res: dict[str, Any], skills_res: dict[str, Any]) -> bool:
    """Return True when equipped gear or an enabled gem relies on The Agnostic's ES=0 lock."""
    slots = items_res.get("slots") or []
    all_items = items_res.get("items") or []
    if slots:
        equipped_ids = {s.get("selItemId") for s in slots if s.get("selItemId")}
        items_to_scan = [it for it in all_items if it.get("id") in equipped_ids]
        slot_keys = ("itemName", "title", "titleZh", "name", "nameZh")
        if any(tok in _blob(s, slot_keys) for s in slots for tok in AGNOSTIC_CWS_ITEM_TOKENS):
            return True
    else:
        items_to_scan = list(all_items)

    item_keys = ("title", "titleZh", "name", "nameZh", "raw")
    if any(tok in _blob(it, item_keys) for it in items_to_scan for tok in AGNOSTIC_CWS_ITEM_TOKENS):
        return True

    gem_keys = ("name", "nameSpec", "nameZh", "skillId")
    for grp in skills_res.get("groups") or []:
        if not grp.get("enabled", True):
            continue
        for gm in grp.get("gems") or []:
            if gm.get("enabled", True) and any(
                tok in _blob(gm, gem_keys) for tok in AGNOSTIC_CWS_SKILL_TOKENS
            ):
                return True
    return False
