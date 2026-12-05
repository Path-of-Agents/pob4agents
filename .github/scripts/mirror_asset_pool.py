# SPDX-License-Identifier: GPL-3.0-or-later
"""Bounded work, per-asset timing logs and failure aggregation for the GitCode mirror.

The mirror used to move one release asset at a time, so the closed 18-asset set cost 10m25s
on `poe2-v0.1.4` while the very same set took 158s on `poe2-v0.1.3`: the wall clock was
sequential single-file transfer, not payload size. Every asset now runs through this pool.

Contracts:
  * `MIRROR_CONCURRENCY` (default 3) is validated and clamped to 1..6. Width 1 runs strictly
    sequentially, one asset at a time, exactly like the old loop.
  * The first per-asset failure stops new work from being scheduled. Work already in flight is
    awaited, and the caller reports every failed and every never-attempted asset before exiting
    non-zero, so a partial mirror can never look green.
  * Every per-asset line carries its size and duration and is flushed immediately: CI streams
    stdout, and a buffered log hides a stuck transfer for minutes.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Iterator, Sequence
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from dataclasses import dataclass

DEFAULT_CONCURRENCY = 3
MIN_CONCURRENCY = 1
MAX_CONCURRENCY = 6


class AssetFailure(Exception):
    """One asset could not be transferred; the message is what the failure summary shows."""


@dataclass(frozen=True)
class PoolResult:
    """Outcome of a bounded run: finished work, failures, and work that was never scheduled."""

    completed: int
    failures: tuple[tuple[str, str], ...]
    unscheduled: tuple[str, ...]

    @property
    def ok(self) -> bool:
        return not self.failures and not self.unscheduled


def log(message: str) -> None:
    """Print one line and flush, so CI shows progress while a large asset streams."""
    print(message, flush=True)


def log_asset(verb: str, name: str, size: int | None, seconds: float) -> None:
    detail = f"{size} bytes" if size is not None else "unknown size"
    log(f"{verb}: {name} ({detail}, {seconds:.1f}s)")


def parse_concurrency(raw: str | None) -> int:
    """`MIRROR_CONCURRENCY` -> pool width in 1..6, falling back to 3 with a warning."""
    text = (raw or "").strip()
    if not text:
        return DEFAULT_CONCURRENCY
    try:
        value = int(text, 10)
    except ValueError:
        log(f"::warning::MIRROR_CONCURRENCY={text!r} is not an integer; using {DEFAULT_CONCURRENCY}.")
        return DEFAULT_CONCURRENCY
    if value < MIN_CONCURRENCY or value > MAX_CONCURRENCY:
        clamped = max(MIN_CONCURRENCY, min(MAX_CONCURRENCY, value))
        log(
            f"::warning::MIRROR_CONCURRENCY={value} is outside "
            f"{MIN_CONCURRENCY}..{MAX_CONCURRENCY}; using {clamped}."
        )
        return clamped
    return value


def describe_failure(exc: BaseException) -> str:
    if isinstance(exc, AssetFailure):
        return str(exc)
    if isinstance(exc, SystemExit):
        return "aborted without a message" if exc.code in (None, 0) else str(exc.code)
    return f"{type(exc).__name__}: {exc}"


def run_bounded(names: Sequence[str], worker: Callable[[str], None], concurrency: int) -> PoolResult:
    """Run `worker(name)` for every name on at most `concurrency` threads.

    Past the first failure nothing new is scheduled and in-flight work is awaited, so a broken
    run reports a complete account of what failed and what was never tried.
    """
    width = max(MIN_CONCURRENCY, min(MAX_CONCURRENCY, int(concurrency)))
    remaining: Iterator[str] = iter(names)
    in_flight: dict[Future[None], str] = {}
    failures: list[tuple[str, str]] = []
    completed = 0
    stop = threading.Event()

    def guarded(name: str) -> None:
        try:
            worker(name)
        except BaseException:
            # Recorded where it happens, not when the coordinator next looks: no asset admitted
            # after this instant may start, even if its own future completed in between.
            stop.set()
            raise

    with ThreadPoolExecutor(max_workers=width, thread_name_prefix="mirror") as pool:

        def fill() -> None:
            while not stop.is_set() and len(in_flight) < width:
                name = next(remaining, None)
                if name is None:
                    return
                in_flight[pool.submit(guarded, name)] = name

        fill()
        while in_flight:
            finished, _ = wait(list(in_flight), return_when=FIRST_COMPLETED)
            for future in finished:
                name = in_flight.pop(future)
                exc = future.exception()
                if exc is None:
                    completed += 1
                    continue
                reason = describe_failure(exc)
                failures.append((name, reason))
                stop.set()
                log(f"::error::Mirror failed for {name}: {reason}")
            fill()

    return PoolResult(completed, tuple(sorted(failures)), tuple(remaining))
