# SPDX-License-Identifier: GPL-3.0-only
"""Compact trade2 fetch results into rows that PoB2 evaluations are attached to."""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field

from .query import JsonObj, as_list, as_obj

_MOD_KINDS: tuple[str, ...] = (
    "implicit",
    "explicit",
    "fractured",
    "desecrated",
    "rune",
    "enchant",
    "crafted",
)
_MARKUP_RE = re.compile(r"\[([^\]|]+)\|([^\]]+)\]|\[([^\]|]+)\]")


@dataclass
class ListingRow:
    """One trade2 listing (no seller identity) plus its PoB2 evaluation."""

    id: str
    name: str
    base_type: str
    rarity: str
    ilvl: int | None
    corrupted: bool
    price_amount: float | None
    price_currency: str
    indexed: str
    mods: list[str] = field(default_factory=list)
    valid: bool = False
    reason: str = ""
    score_delta: float = 0.0
    dps_pct: float | None = None
    ehp_pct: float | None = None
    ehp_unknown: str = ""
    rank: int = 0

    def to_dict(self) -> JsonObj:
        return asdict(self)

    def apply_eval(self, ev: JsonObj) -> None:
        """Copy a kernel evaluation; values stay unrounded (rounding is display-only) and a missing percent stays
        ``None`` (e.g. infinite EHP) instead of turning into a misleading 0%."""
        self.valid = bool(ev.get("valid"))
        self.reason = str(ev.get("reason") or "")
        raw_score = ev.get("scoreDelta")
        self.score_delta = float(raw_score) if isinstance(raw_score, (int, float)) else 0.0
        raw_dps, raw_ehp = ev.get("dpsPct"), ev.get("ehpPct")
        self.dps_pct = float(raw_dps) if isinstance(raw_dps, (int, float)) else None
        self.ehp_pct = float(raw_ehp) if isinstance(raw_ehp, (int, float)) else None
        self.ehp_unknown = str(ev.get("ehpUnknown") or "")


def strip_markup(text: str) -> str:
    """``"+33% to [Resistances|Cold Resistance]"`` -> ``"+33% to Cold Resistance"`` (PoB2 escapeGGGString)."""
    return _MARKUP_RE.sub(lambda m: m.group(2) or m.group(3) or m.group(1) or "", text)


def _mod_text(mod: object) -> str:
    if isinstance(mod, dict):
        return str(as_obj(mod).get("description") or "")
    return str(mod or "")


def compact_listing(entry: JsonObj) -> ListingRow:
    """One fetch result -> compact row."""
    listing = as_obj(entry.get("listing"))
    item = as_obj(entry.get("item"))
    price = as_obj(listing.get("price"))
    mods: list[str] = []
    for kind in _MOD_KINDS:
        for m in as_list(item.get(f"{kind}Mods")):
            text = strip_markup(_mod_text(m))
            if text:
                mods.append(text if kind == "explicit" else f"{text} ({kind})")
    amount = price.get("amount")
    ilvl = item.get("ilvl")
    return ListingRow(
        id=str(entry.get("id") or ""),
        name=" ".join(str(p) for p in (item.get("name"), item.get("typeLine")) if p).strip(),
        base_type=str(item.get("baseType") or ""),
        rarity=str(item.get("rarity") or ""),
        ilvl=ilvl if isinstance(ilvl, int) else None,
        corrupted=bool(item.get("corrupted")),
        price_amount=float(amount) if isinstance(amount, (int, float)) else None,
        price_currency=str(price.get("currency") or ""),
        indexed=str(listing.get("indexed") or ""),
        mods=mods,
    )


def pct_label(value: float | None, unknown: str = "") -> str:
    """``+6.1%``; ``∞`` cases from infinite EHP are spelled out instead of shown as 0%."""
    if value is not None:
        return f"{value:+.1f}%"
    return {"base_infinite": "原本无限→未知", "new_infinite": "→无限"}.get(unknown, "未知")


_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")


def md_cell(text: str) -> str:
    """Marketplace text made safe for one Markdown table cell (no control chars, line breaks, pipes or tags)."""
    clean = _CONTROL_RE.sub(" ", text)
    return clean.replace("\\", "\\\\").replace("|", "\\|").replace("<", "&lt;").replace(">", "&gt;").strip()


def price_label(row: ListingRow) -> str:
    if row.price_amount is None or not row.price_currency:
        return "-"
    return f"{row.price_amount:g} {md_cell(row.price_currency)}"


__all__ = ["ListingRow", "compact_listing", "md_cell", "pct_label", "price_label", "strip_markup"]
