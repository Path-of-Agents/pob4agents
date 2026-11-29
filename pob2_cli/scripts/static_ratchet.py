"""AST static guardrails ratchet for ``pob2_cli`` (Any/dict[str, Any], BLE001, silent-except)."""

from __future__ import annotations

import argparse
import ast
import json
from dataclasses import dataclass
from pathlib import Path

BASELINE_FILENAME = "static_ratchet_baseline.json"
METRICS: tuple[str, ...] = ("dict_str_any", "any", "ble001", "silent_except")


@dataclass(frozen=True)
class FileRatchetStats:
    """AST static guardrail counts and first-occurrence line numbers for one source file."""

    dict_str_any: int = 0
    any_count: int = 0
    ble001: int = 0
    silent_except: int = 0
    dict_str_any_line: int = 1
    any_line: int = 1
    ble001_line: int = 1
    silent_except_line: int = 1

    def to_counts_dict(self) -> dict[str, int]:
        return {
            "dict_str_any": self.dict_str_any,
            "any": self.any_count,
            "ble001": self.ble001,
            "silent_except": self.silent_except,
        }

    def is_zero(self) -> bool:
        return (
            self.dict_str_any == 0
            and self.any_count == 0
            and self.ble001 == 0
            and self.silent_except == 0
        )

    def line_for(self, metric: str) -> int:
        return {
            "dict_str_any": self.dict_str_any_line,
            "any": self.any_line,
            "ble001": self.ble001_line,
            "silent_except": self.silent_except_line,
        }[metric]


def _fail(rule: str, path: str, line: int, problem: str, fix: str) -> str:
    return f"FAIL [{rule}] {path}:{line} -- {problem} | Fix: {fix}"


def _is_any_node(node: ast.AST) -> bool:
    if isinstance(node, ast.Name) and node.id == "Any":
        return True
    return (
        isinstance(node, ast.Attribute)
        and node.attr == "Any"
        and isinstance(node.value, ast.Name)
        and node.value.id in ("typing", "t")
    )


def _is_dict_str_any(node: ast.Subscript) -> bool:
    val = node.value
    is_dict = (isinstance(val, ast.Name) and val.id in ("dict", "Dict")) or (
        isinstance(val, ast.Attribute) and val.attr in ("dict", "Dict")
    )
    if not is_dict or not isinstance(node.slice, ast.Tuple) or len(node.slice.elts) != 2:
        return False
    key_node, val_node = node.slice.elts
    is_str_key = isinstance(key_node, ast.Name) and key_node.id == "str"
    is_any_val = (isinstance(val_node, ast.Name) and val_node.id == "Any") or (
        isinstance(val_node, ast.Attribute) and val_node.attr == "Any"
    )
    return is_str_key and is_any_val


def _is_blind_except_type(exc_type: ast.expr | None) -> bool:
    if exc_type is None:
        return True
    if isinstance(exc_type, ast.Name) and exc_type.id in ("Exception", "BaseException"):
        return True
    if isinstance(exc_type, ast.Attribute) and exc_type.attr in ("Exception", "BaseException"):
        return True
    if isinstance(exc_type, ast.Tuple):
        return any(_is_blind_except_type(elt) for elt in exc_type.elts)
    return False


def _is_silent_except_body(body: list[ast.stmt]) -> bool:
    if len(body) != 1:
        return False
    stmt = body[0]
    if isinstance(stmt, (ast.Pass, ast.Continue, ast.Break, ast.Return)):
        return True
    return (
        isinstance(stmt, ast.Expr)
        and isinstance(stmt.value, ast.Constant)
        and stmt.value.value is Ellipsis
    )


def analyze_tree(tree: ast.Module) -> FileRatchetStats:
    """Count Any/dict[str, Any], BLE001 blind except, and silent except handlers in one AST."""
    dsa_lines: list[int] = []
    any_lines: list[int] = []
    ble_lines: list[int] = []
    sil_lines: list[int] = []

    for node in ast.walk(tree):
        if isinstance(node, ast.Subscript) and _is_dict_str_any(node):
            dsa_lines.append(node.lineno)
        if _is_any_node(node):
            any_lines.append(node.lineno)
        if isinstance(node, ast.ExceptHandler):
            has_raise = any(isinstance(s, ast.Raise) for s in node.body)
            if _is_blind_except_type(node.type) and not has_raise:
                ble_lines.append(node.lineno)
            if _is_silent_except_body(node.body):
                sil_lines.append(node.lineno)

    return FileRatchetStats(
        dict_str_any=len(dsa_lines),
        any_count=len(any_lines),
        ble001=len(ble_lines),
        silent_except=len(sil_lines),
        dict_str_any_line=min(dsa_lines) if dsa_lines else 1,
        any_line=min(any_lines) if any_lines else 1,
        ble001_line=min(ble_lines) if ble_lines else 1,
        silent_except_line=min(sil_lines) if sil_lines else 1,
    )


def _metric_rule_and_fix(metric: str) -> tuple[str, str, str]:
    if metric == "dict_str_any":
        return (
            "any-ratchet",
            "dict[str, Any]",
            "define a @dataclass or TypedDict instead of dict[str, Any]",
        )
    if metric == "any":
        return (
            "any-ratchet",
            "Any annotation/reference",
            "define a @dataclass or TypedDict instead of dict[str, Any] (or narrow Any to a concrete type/Protocol)",
        )
    if metric == "ble001":
        return (
            "ble001-ratchet",
            "blind except (BLE001)",
            "catch specific exception types (e.g. ValueError, OSError) or re-raise instead of blind `except Exception`",
        )
    return (
        "silent-except-ratchet",
        "silent except swallow",
        "log/handle the error explicitly or propagate instead of silent pass/return/continue",
    )


def load_baseline(pob2_root: Path) -> tuple[dict[str, int], dict[str, dict[str, int]]]:
    """Load ratchet baseline JSON. Missing file defaults to zero limits (new files = 0)."""
    bp = pob2_root / "scripts" / BASELINE_FILENAME
    if not bp.is_file():
        return ({m: 0 for m in METRICS}, {})
    raw = json.loads(bp.read_text(encoding="utf-8"))
    totals_raw = raw.get("totals", {})
    files_raw = raw.get("files", {})
    totals = {m: int(totals_raw.get(m, 0)) for m in METRICS}
    files: dict[str, dict[str, int]] = {}
    for rel_posix, entry in files_raw.items():
        if isinstance(entry, dict):
            files[str(rel_posix)] = {m: int(entry.get(m, 0)) for m in METRICS}
    return totals, files


def check_static_ratchet(
    pob2_root: Path,
    parsed_trees: dict[str, ast.Module],
) -> tuple[list[str], dict[str, int]]:
    """Enforce per-file and global-total static ratchet ceilings across ``src/pob2_cli``."""
    base_totals, base_files = load_baseline(pob2_root)
    violations: list[str] = []
    actual_totals: dict[str, int] = {m: 0 for m in METRICS}

    for rel_posix in sorted(parsed_trees):
        stats = analyze_tree(parsed_trees[rel_posix])
        counts = stats.to_counts_dict()
        limits = base_files.get(rel_posix)
        for metric in METRICS:
            actual = counts[metric]
            actual_totals[metric] += actual
            limit = limits[metric] if limits is not None else 0
            if actual > limit:
                rule, label, fix = _metric_rule_and_fix(metric)
                delta = actual - limit
                violations.append(
                    _fail(
                        rule,
                        f"src/pob2_cli/{rel_posix}",
                        stats.line_for(metric),
                        f"{label} count {actual} exceeds ratchet limit {limit} (+{delta})",
                        fix,
                    )
                )

    for metric in METRICS:
        actual = actual_totals[metric]
        limit = base_totals[metric]
        if actual > limit:
            rule, label, fix = _metric_rule_and_fix(metric)
            delta = actual - limit
            violations.append(
                _fail(
                    rule,
                    f"scripts/{BASELINE_FILENAME}",
                    1,
                    f"Global {label} total {actual} exceeds ratchet ceiling {limit} (+{delta})",
                    fix,
                )
            )

    return violations, actual_totals


def _collect_trees(pob2_root: Path) -> dict[str, ast.Module]:
    pkg_root = pob2_root / "src" / "pob2_cli"
    trees: dict[str, ast.Module] = {}
    if not pkg_root.is_dir():
        return trees
    for fp in sorted(pkg_root.rglob("*.py")):
        rel = fp.relative_to(pkg_root).as_posix()
        trees[rel] = ast.parse(fp.read_text(encoding="utf-8"), filename=rel)
    return trees


def write_ratchet_baseline(pob2_root: Path, *, allow_create: bool = False) -> tuple[bool, str]:
    """Tighten baseline downward (or initialize if missing with allow_create=True). Never raises limits."""
    trees = _collect_trees(pob2_root)
    bp = pob2_root / "scripts" / BASELINE_FILENAME
    existed = bp.is_file()
    if existed:
        violations, _ = check_static_ratchet(pob2_root, trees)
        if violations:
            return False, "Refusing to raise ratchet baseline:\n" + "\n".join(violations)
    elif not allow_create:
        return False, f"Missing baseline file {bp}; pass --init to generate."

    totals: dict[str, int] = {m: 0 for m in METRICS}
    files: dict[str, dict[str, int]] = {}
    for rel_posix in sorted(trees):
        st = analyze_tree(trees[rel_posix])
        c = st.to_counts_dict()
        for m in METRICS:
            totals[m] += c[m]
        if not st.is_zero():
            files[rel_posix] = c

    payload = {
        "schema_version": 1,
        "totals": totals,
        "files": files,
    }
    bp.write_text(json.dumps(payload, indent=2, sort_keys=False) + "\n", encoding="utf-8")
    action = "Tightened" if existed else "Initialized"
    return True, f"{action} {bp.name}: totals={totals}, tracked_files={len(files)}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Inspect or tighten pob2_cli static ratchet baseline.")
    parser.add_argument("--root", type=Path, default=None, help="Override pob2_cli root directory.")
    parser.add_argument("--tighten", action="store_true", help="Lower baseline counts where code improved.")
    parser.add_argument("--init", action="store_true", help="Initialize baseline file if absent.")
    args = parser.parse_args(argv)
    pob2_root = (args.root or Path(__file__).resolve().parents[1]).resolve()

    if args.tighten or args.init:
        ok, msg = write_ratchet_baseline(pob2_root, allow_create=args.init)
        print(msg)
        return 0 if ok else 1

    violations, totals = check_static_ratchet(pob2_root, _collect_trees(pob2_root))
    if violations:
        for v in violations:
            print(v)
        return 1
    print(f"RATCHET OK: {totals}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
