# SPDX-License-Identifier: GPL-3.0-only
"""Convert a trade2 fetch entry into PoB2 item text (mirrors PoB2 TradeQueryRequests:FetchResultBlock)."""

from __future__ import annotations

from .listings import strip_markup
from .query import JsonObj, as_list, as_obj

_PROPERTY_LINES: dict[str, str] = {
    "Armour": "Armour",
    "Evasion Rating": "Evasion",
    "Energy Shield": "Energy Shield",
    "Spirit": "Spirit",
    "Charm Slots": "Charm Slots",
    "Radius": "Radius",
    "Limited to": "Limited to",
}


def _first_value(prop: JsonObj) -> str:
    first = as_list(as_list(prop.get("values"))[0]) if as_list(prop.get("values")) else []
    return str(first[0]) if first else ""


def _mod_lines(item: JsonObj, kind: str) -> list[str]:
    out: list[str] = []
    for mod in as_list(item.get(f"{kind}Mods")):
        text = as_obj(mod).get("description") if isinstance(mod, dict) else mod
        if text:
            out.append(strip_markup(str(text)))
    return out


def _granted_skill_lines(item: JsonObj) -> list[str]:
    """``Grants Skill: Level 14 Sigil of Power`` implicits from trade2's ``grantedSkills``.

    trade2 keeps a base's granted skill (staves, wands, ...) out of ``implicitMods``; PoB2's trade tab
    drops it, so every staff it evaluates loses the skill. PoB2 parses these as base implicit lines.
    """
    out: list[str] = []
    for raw in as_list(item.get("grantedSkills")):
        skill = as_obj(raw)
        value = _first_value(skill)
        if value and strip_markup(str(skill.get("name") or "")) == "Grants Skill":
            out.append(f"Grants Skill: {strip_markup(value)}")
    return out


def trade_item_text(entry: JsonObj) -> str:
    """PoB2 raw item text for one trade2 listing, built the same way PoB2's own trade tab does."""
    item = as_obj(entry.get("item"))
    lines = [f"Rarity: {item.get('rarity') or 'Rare'}"]
    if item.get("name"):
        lines.append(str(item["name"]))
    lines.append(str(item.get("typeLine") or item.get("baseType") or ""))
    props: dict[str, str] = {}
    for raw in as_list(item.get("properties")):
        prop = as_obj(raw)
        name = strip_markup(str(prop.get("name") or ""))
        value = _first_value(prop)
        if value:
            props[name] = value
    for key in ("Charm Slots", "Spirit", "Armour", "Evasion Rating", "Energy Shield"):
        if key in props:
            lines.append(f"{_PROPERTY_LINES[key]}: {props[key]}")
    if item.get("ilvl"):
        lines.append(f"Item Level: {item['ilvl']}")
    if "Quality" in props:
        lines.append(f"Quality: {props['Quality'].strip('+%')}")
    sockets = as_list(item.get("sockets"))
    if sockets:
        lines.append("Sockets: " + " ".join("S" for _ in sockets))
    for raw in as_list(item.get("requirements")):
        req = as_obj(raw)
        if req.get("name") == "Level":
            lines.append(f"LevelReq: {_first_value(req)}")
    for key in ("Radius", "Limited to"):
        if key in props:
            lines.append(f"{_PROPERTY_LINES[key]}: {props[key]}")
    enchants, runes, implicits = (
        _mod_lines(item, "enchant"),
        _mod_lines(item, "rune"),
        _granted_skill_lines(item) + _mod_lines(item, "implicit"),
    )
    lines.append(f"Implicits: {len(enchants) + len(runes) + len(implicits)}")
    lines += [f"{{enchant}}{m}" for m in enchants]
    lines += [f"{{enchant}}{{rune}}{m}" for m in runes]
    lines += implicits
    # PoB2's own trade tab drops fractured/desecrated lines; keep them so the evaluation sees the whole item.
    for kind in ("explicit", "fractured", "desecrated", "crafted"):
        lines += _mod_lines(item, kind)
    if item.get("mirrored"):
        lines.append("Mirrored")
    if item.get("doubleCorrupted"):
        lines.append("Twice Corrupted")
    elif item.get("corrupted"):
        lines.append("Corrupted")
    if item.get("sanctified"):
        lines.append("Sanctified")
    return "\n".join(lines)


__all__ = ["trade_item_text"]
