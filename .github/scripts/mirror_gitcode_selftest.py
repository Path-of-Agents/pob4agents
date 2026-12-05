# SPDX-License-Identifier: GPL-3.0-or-later
"""Self-test for the GitCode mirror: policy guardrails, bounded pool and download verification.

Run directly, or through `mirror_gitcode_release.py --self-test`, which passes its own module
so exactly one copy of the mirror code is exercised:

    python3 .github/scripts/mirror_gitcode_selftest.py
"""

from __future__ import annotations

import tempfile
import threading
import time
from pathlib import Path

import mirror_asset_pool as pool


def _assert_exits(fn, expected_substr: str) -> None:
    _assert_raises(fn, SystemExit, expected_substr)


def _assert_raises(fn, exc_type, expected_substr: str) -> None:
    try:
        fn()
    except exc_type as exc:
        if expected_substr not in str(exc):
            raise AssertionError(f"Expected {expected_substr!r} in {str(exc)!r}") from exc
        return
    raise AssertionError(f"Expected {exc_type.__name__} containing {expected_substr!r}, but succeeded")


def _check_skip_rules(mirror) -> None:
    remote = mirror.extract_remote_attachments(
        [
            {"name": "pob2-engine.zip", "size": 12_000_000},
            {"name": "pob2-zh-pack.zip", "size": 0},
            {"name": "bad-bool.zip", "size": True},
            {"name": "bad-str.zip", "size": "4096"},
            {"name": "bad-neg.zip", "size": -10},
            {"name": "missing-size.zip"},
            {"name": "SHA256SUMS.txt", "size": 2048},
            {"name": "SHA256SUMS.txt.sig", "size": 89},
            {"name": "extra.sig", "size": 89},
            {"name": "extra.sha256", "size": 64},
            {"name": "notes.txt", "size": 128},
            {"name": "pob2.json", "size": 512},
        ],
        None,
    )
    assert remote["pob2-engine.zip"] == 12_000_000
    assert remote["pob2-zh-pack.zip"] is None
    assert remote["bad-bool.zip"] is None
    assert remote["bad-str.zip"] is None
    assert remote["bad-neg.zip"] is None
    assert remote["missing-size.zip"] is None

    skip = mirror.should_skip_reupload
    assert skip("pob2-engine.zip", 12_000_000, remote, False) is True
    assert skip("pob2-engine.zip", 12_000_001, remote, False) is False
    assert skip("pob2-engine.zip", 12_000_000, remote, True) is False
    assert skip("pob2-zh-pack.zip", 0, remote, False) is False
    assert skip("bad-bool.zip", True, remote, False) is False
    assert skip("bad-str.zip", 4096, remote, False) is False
    assert skip("bad-neg.zip", -10, remote, False) is False
    assert skip("missing-size.zip", 100, remote, False) is False
    for protected, sz in [
        ("SHA256SUMS.txt", 2048),
        ("SHA256SUMS.txt.sig", 89),
        ("extra.sig", 89),
        ("extra.sha256", 64),
        ("notes.txt", 128),
        ("pob2.json", 512),
    ]:
        assert skip(protected, sz, remote, False) is False

    warn_line = mirror.format_skip_warning("pob2-engine.zip", 12_000_000)
    assert warn_line.startswith("::warning::") and "FORCE_REUPLOAD" in warn_line


def _check_closed_set(mirror) -> None:
    digest = "a" * 64
    posix = ("macos-arm64", "macos-x64", "linux-x64", "linux-arm64")
    poe2_hashed = [
        "pob4agents2-0.2.0-windows-x64.zip",
        "pob4agents2-windows-x64.zip",
        *[f"pob4agents2-0.2.0-{p}.tar.gz" for p in posix],
        *[f"pob4agents2-{p}.tar.gz" for p in posix],
        *[f"pob4agents2-runtime-0.2.0-{p}.tar.gz" for p in posix],
        "pob2-engine.zip",
        "pob2-zh-pack.zip",
    ]
    all_18 = set(poe2_hashed) | {"SHA256SUMS.txt", "SHA256SUMS.txt.sig"}
    sums_18 = "\n".join(f"{digest}  {name}" for name in poe2_hashed) + "\n"
    verify = mirror.verify_mirrored_release
    msg = verify("poe2-v0.2.0", all_18, set(all_18), sums_18)
    assert msg is not None and "18" in msg
    _assert_exits(
        lambda: verify("poe2-v0.2.0", all_18 | {"stray.zip"}, set(all_18), sums_18),
        "missing from SHA256SUMS.txt: stray.zip",
    )
    old_14 = [n for n in poe2_hashed if n not in mirror.POE2_REQUIRED_BUNDLES]
    old_16 = set(old_14) | {"SHA256SUMS.txt", "SHA256SUMS.txt.sig"}
    sums_14 = "\n".join(f"{digest}  {name}" for name in old_14) + "\n"
    for strict_tag in ("poe2-v0.1.3", "poe2-v0.2.0"):
        _assert_exits(
            lambda t=strict_tag: verify(t, old_16, set(old_16), sums_14),
            "missing required dual bundle",
        )
    legacy_msg = verify("poe2-v0.1.2", old_16, set(old_16), sums_14)
    assert legacy_msg is not None and "16" in legacy_msg
    _assert_exits(
        lambda: verify("poe2-v0.1.2", old_16, old_16 - {old_14[0]}, sums_14),
        old_14[0],
    )
    _assert_exits(
        lambda: verify("poe2-v0.2.0", all_18, all_18 - {"pob2-engine.zip"}, sums_18),
        "pob2-engine.zip",
    )
    assert verify("v0.11.0", {"pob-win.zip"}, {"pob-win.zip"}, None) is None

    entries = mirror.parse_sha256sums_entries(sums_18, "poe2-v0.2.0")
    assert entries["pob2-engine.zip"] == digest and len(entries) == len(poe2_hashed)
    _assert_exits(lambda: mirror.parse_sha256sums_entries(f"{digest}\n", "poe2-v0.2.0"), "Malformed")
    _assert_exits(
        lambda: mirror.parse_sha256sums_entries(sums_18 + f"{digest}  pob2-engine.zip\n", "poe2-v0.2.0"),
        "Duplicate",
    )


def _check_transfer_order(mirror) -> None:
    with tempfile.TemporaryDirectory(prefix="gc-mirror-selftest-") as td:
        events: list[str] = []
        f1 = Path(td) / "pob2-engine.zip"
        sz, _ = mirror.sync_asset_download_first(
            "pob2-engine.zip", 5, "poe2-v0.2.0", f1, True,
            lambda p: (events.append("download"), p.write_bytes(b"hello")),
            lambda: events.append("delete"),
            lambda p: events.append(f"upload:{p.stat().st_size}"),
        )
        assert sz == 5 and events == ["download", "delete", "upload:5"] and not f1.exists()
        bad_events: list[str] = []
        f2 = Path(td) / "pob2-zh-pack.zip"
        _assert_exits(
            lambda: mirror.sync_asset_download_first(
                "pob2-zh-pack.zip", 10, "poe2-v0.2.0", f2, True,
                lambda p: (bad_events.append("download"), p.write_bytes(b"short")),
                lambda: bad_events.append("delete"),
                lambda _p: bad_events.append("upload"),
            ),
            "size mismatch",
        )
        assert bad_events == ["download"] and not f2.exists()

    # The download path verifies SHA256 against SHA256SUMS.txt, not just the size.
    with tempfile.TemporaryDirectory(prefix="gc-mirror-digest-") as td:
        payload = Path(td) / "pob4agents2-windows-x64.zip"
        payload.write_bytes(b"pob4agents2")
        good = mirror.sha256_of(payload)
        assert mirror.verify_downloaded_digest(payload, "a.zip", good) == good
        assert mirror.verify_downloaded_digest(payload, "a.zip", None) == good
        _assert_raises(
            lambda: mirror.verify_downloaded_digest(payload, "a.zip", "0" * 64),
            pool.AssetFailure,
            "SHA256 mismatch",
        )


def _check_concurrency_parsing() -> None:
    assert pool.parse_concurrency(None) == pool.DEFAULT_CONCURRENCY == 3
    assert pool.parse_concurrency("") == 3
    assert pool.parse_concurrency(" 4 ") == 4
    assert pool.parse_concurrency("1") == 1
    assert pool.parse_concurrency("6") == 6
    assert pool.parse_concurrency("0") == pool.MIN_CONCURRENCY == 1
    assert pool.parse_concurrency("-3") == 1
    assert pool.parse_concurrency("9") == pool.MAX_CONCURRENCY == 6
    assert pool.parse_concurrency("3.5") == pool.DEFAULT_CONCURRENCY
    assert pool.parse_concurrency("all") == 3


def _check_bounded_pool() -> None:
    """Width 1 is strictly sequential; wider runs overlap; a failure stops new scheduling."""
    order: list[str] = []
    active = 0
    peak = 0
    lock = threading.Lock()

    def ok(name: str) -> None:
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
            order.append(name)
        time.sleep(0.02)
        with lock:
            active -= 1

    names = [f"asset-{i}.zip" for i in range(8)]
    sequential = pool.run_bounded(names, ok, 1)
    assert sequential.ok and sequential.completed == 8, sequential
    assert order == names, f"width 1 must keep input order, got {order}"
    assert peak == 1, f"width 1 must never overlap, peaked at {peak}"

    order.clear()
    peak = 0
    parallel = pool.run_bounded(names, ok, 4)
    assert parallel.ok and parallel.completed == 8, parallel
    assert peak >= 2, f"width 4 must overlap transfers, peaked at {peak}"
    assert peak <= 4, f"width 4 must stay bounded, peaked at {peak}"

    attempted: list[str] = []

    def failing(name: str) -> None:
        attempted.append(name)
        if name == names[1]:
            raise pool.AssetFailure("simulated upload error")
        time.sleep(0.02)

    failed = pool.run_bounded(names, failing, 2)
    assert not failed.ok
    assert [name for name, _ in failed.failures] == [names[1]], failed.failures
    assert failed.failures[0][1] == "simulated upload error"
    assert failed.unscheduled, "a failure must leave later assets unscheduled"
    assert set(failed.unscheduled) | set(attempted) | {names[1]} == set(names)
    assert names[-1] in failed.unscheduled, "the last asset is never tried after a failure"

    def raising_system_exit(_name: str) -> None:
        raise SystemExit("system exit inside a worker")

    reported = pool.run_bounded(["only.zip"], raising_system_exit, 1)
    assert reported.failures == (("only.zip", "system exit inside a worker"),), reported


def _check_cli(mirror) -> None:
    assert mirror.parse_cli_options([]) == mirror.CliOptions()
    opts = mirror.parse_cli_options(["--download-only", "--tag", "poe2-v0.1.4", "--concurrency", "4"])
    assert opts.download_only and opts.tag == "poe2-v0.1.4" and opts.concurrency == 4
    opts = mirror.parse_cli_options(["--tag=poe2-v0.1.4", "--concurrency=1", "--force-reupload"])
    assert opts.force_reupload and not opts.download_only and opts.concurrency == 1
    assert mirror.parse_cli_options(["--concurrency", "-3"]).concurrency == 1
    for argv, expected in [
        (["--force-reupload=false"], "does not take a value"),
        (["--download-only=1"], "does not take a value"),
        (["--concurrency"], "needs a value"),
        (["--tag"], "needs a value"),
        (["--concurrency", "--download-only"], "needs a value"),
        (["--tag", "--download-only"], "needs a value"),
        (["--nope"], "Unknown argument"),
    ]:
        _assert_exits(lambda b=argv: mirror.parse_cli_options(b), expected)


def run_self_test(mirror) -> None:
    _check_skip_rules(mirror)
    _check_closed_set(mirror)
    _check_transfer_order(mirror)
    _check_concurrency_parsing()
    _check_bounded_pool()
    _check_cli(mirror)
    print(
        "mirror_gitcode_release self-test passed "
        "(PoE2 18-asset + v0.1.2 16-asset, PoE1 untouched, download-before-delete, ::warning:: skip, "
        "SHA256SUMS digests, MIRROR_CONCURRENCY 1..6, bounded pool fail-stop, CLI parsing)."
    )


if __name__ == "__main__":
    import mirror_gitcode_release

    run_self_test(mirror_gitcode_release)
