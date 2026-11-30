"""Cross-platform memory guardrail and adaptive worker-budget resolver for timeless searches."""

from __future__ import annotations

import ctypes
import os
import re
import subprocess
import sys
from collections.abc import Callable
from typing import Any

from ..os_util import win_hidden_subprocess_kwargs

MAX_WORKERS = 8
ENGINE_PEAK_MEM_GB = 1.3
MEM_PER_WORKER_GB = 2.0  # ~1.3 GB peak/engine + ~0.7 GB OS/game headroom per worker
FALLBACK_MEM_WORKERS = 4
MIN_WORK_PER_WORKER = 20

_MEMINFO_LINE_RE = re.compile(r"^([A-Za-z0-9_()]+):\s+(\d+)\s*kB", re.MULTILINE)
_VM_STAT_PAGE_RE = re.compile(r"page size of (\d+) bytes", re.IGNORECASE)
_VM_STAT_LINE_RE = re.compile(r"^Pages\s+(free|inactive|speculative|purgeable):\s+(\d+)\.", re.MULTILINE | re.IGNORECASE)


class _MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_ulong),
        ("dwMemoryLoad", ctypes.c_ulong),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


def _win32_available_memory_bytes() -> int | None:
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.GlobalMemoryStatusEx.argtypes = [ctypes.POINTER(_MEMORYSTATUSEX)]
        kernel32.GlobalMemoryStatusEx.restype = ctypes.c_int
        stat = _MEMORYSTATUSEX()
        stat.dwLength = ctypes.sizeof(_MEMORYSTATUSEX)
        if not kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
            return None
        return int(stat.ullAvailPhys)
    except Exception:
        return None


def _parse_linux_meminfo(text: str) -> int | None:
    vals = {m.group(1): int(m.group(2)) for m in _MEMINFO_LINE_RE.finditer(text)}
    if "MemAvailable" in vals:
        return vals["MemAvailable"] * 1024
    if "MemFree" in vals:
        return (vals["MemFree"] + vals.get("Buffers", 0) + vals.get("Cached", 0)) * 1024
    return None


def _linux_available_memory_bytes() -> int | None:
    try:
        with open("/proc/meminfo", encoding="utf-8", errors="ignore") as fh:
            return _parse_linux_meminfo(fh.read())
    except OSError:
        return None


def _parse_darwin_vm_stat(text: str, default_page_size: int = 4096) -> int | None:
    pm = _VM_STAT_PAGE_RE.search(text)
    page_size = int(pm.group(1)) if pm else default_page_size
    pages = {m.group(1).lower(): int(m.group(2)) for m in _VM_STAT_LINE_RE.finditer(text)}
    if not pages:
        return None
    avail_pages = (
        pages.get("free", 0)
        + pages.get("inactive", 0)
        + pages.get("speculative", 0)
        + pages.get("purgeable", 0)
    )
    return avail_pages * page_size


def _darwin_available_memory_bytes() -> int | None:
    try:
        out = subprocess.check_output(
            ["vm_stat"], text=True, timeout=1.5, stderr=subprocess.DEVNULL, **win_hidden_subprocess_kwargs()
        )
        return _parse_darwin_vm_stat(out)
    except Exception:
        return None


def available_memory_bytes() -> int | None:
    """Return current OS available physical RAM in bytes without third-party dependencies, or None."""
    if sys.platform == "win32":
        return _win32_available_memory_bytes()
    if sys.platform.startswith("linux"):
        return _linux_available_memory_bytes()
    if sys.platform == "darwin":
        return _darwin_available_memory_bytes()
    return None


def cpu_worker_limit(cpu_count: int | None = None) -> int:
    """Return half of logical CPU cores, at least 1."""
    cores = cpu_count if cpu_count is not None else (os.cpu_count() or 2)
    return max(1, int(cores) // 2)


def memory_worker_limit(avail_bytes: int | None = None) -> tuple[int, float | None]:
    """Map available physical RAM to safe engine count (~2 GB budget per 1.3 GB peak engine).

    Returns `(worker_limit, avail_gb_rounded_or_none)`. Falls back conservatively to
    `FALLBACK_MEM_WORKERS` when available RAM cannot be probed.
    """
    if avail_bytes is None or avail_bytes <= 0:
        return FALLBACK_MEM_WORKERS, None
    avail_gb = avail_bytes / (1024.0 ** 3)
    limit = max(1, min(MAX_WORKERS, int(avail_gb // MEM_PER_WORKER_GB)))
    return limit, round(avail_gb, 1)


def default_workers() -> int:
    """Auto worker count bounded by CPU/2, available physical memory, and MAX_WORKERS=8."""
    cpu_lim = cpu_worker_limit()
    mem_lim, _ = memory_worker_limit(available_memory_bytes())
    return max(1, min(MAX_WORKERS, cpu_lim, mem_lim))


def workload_worker_limit(workload: int) -> int:
    """Scale workers to evaluation volume so tiny batches avoid spawning idle engines."""
    work = max(1, int(workload))
    if work <= MIN_WORK_PER_WORKER:
        return 1
    return max(1, min(MAX_WORKERS, (work + MIN_WORK_PER_WORKER - 1) // MIN_WORK_PER_WORKER))


def resolve_worker_budget(
    requested: int | None,
    workload: int,
    *,
    auto_fn: Callable[[], int] | None = None,
    avail_bytes: int | None = None,
    probe_memory: bool = True,
    cpu_count: int | None = None,
) -> dict[str, Any]:
    """Resolve effective worker count, limit reason, available RAM estimate, and safety warnings."""
    work = max(1, int(workload))
    cpu_lim = cpu_worker_limit(cpu_count)
    raw_mem = avail_bytes if avail_bytes is not None else (available_memory_bytes() if probe_memory else None)
    mem_lim, avail_gb = memory_worker_limit(raw_mem)
    work_lim = workload_worker_limit(work)
    warnings: list[str] = []

    if requested is not None:
        req = max(1, int(requested))
        if req > MAX_WORKERS:
            eff_req = MAX_WORKERS
            warnings.append(
                f"--workers {req} exceeds safe ceiling {MAX_WORKERS} (~{ENGINE_PEAK_MEM_GB:.1f} GB RAM/engine); "
                f"clamped to {MAX_WORKERS} to prevent out-of-memory exhaustion."
            )
            reason = "explicit_clamped"
        else:
            eff_req = req
            reason = "explicit"
        nw = max(1, min(eff_req, work))
        if nw < eff_req and reason == "explicit":
            reason = "explicit_workload"
        if avail_gb is not None and nw > mem_lim:
            warnings.append(
                f"--workers {nw} exceeds recommended memory budget ({mem_lim} workers for {avail_gb:.1f} GB "
                f"available RAM, ~{ENGINE_PEAK_MEM_GB:.1f} GB peak/engine); watch system memory."
            )
    else:
        use_auto = auto_fn is not None and (probe_memory or auto_fn is not default_workers)
        auto_cap = max(1, min(MAX_WORKERS, int(auto_fn()))) if use_auto else min(MAX_WORKERS, cpu_lim, mem_lim)
        nw = max(1, min(auto_cap, work_lim))
        if nw < auto_cap:
            reason = "workload"
        elif use_auto and auto_cap != min(MAX_WORKERS, cpu_lim, mem_lim):
            reason = "auto"
        elif avail_gb is not None and mem_lim < MAX_WORKERS and mem_lim <= cpu_lim:
            reason = "memory"
        elif cpu_lim < MAX_WORKERS and cpu_lim <= mem_lim:
            reason = "cpu"
        elif avail_gb is None and mem_lim < MAX_WORKERS and mem_lim <= cpu_lim:
            reason = "memory_fallback"
        else:
            reason = "cap"

    return {
        "workers": nw,
        "requested": requested,
        "maxWorkers": MAX_WORKERS,
        "cpuLimit": cpu_lim,
        "memLimit": mem_lim,
        "workloadLimit": work_lim,
        "availableMemoryGb": avail_gb,
        "limitReason": reason,
        "warnings": warnings,
    }
