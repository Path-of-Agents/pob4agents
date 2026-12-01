"""OS process liveness, stale lockfile detection, stale-lock reclaim, and hidden subprocess launch (L0 pure module).

Single canonical implementations shared by game_data (SQLite build locks),
trade_client (rate-limit state locks), bridge/updater subprocesses, and the
daemon runtime. All lock/liveness helpers are best-effort and fail safe: they
never raise on malformed lock payloads or unsupported platforms.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from collections.abc import Sequence
from pathlib import Path
from typing import Any

_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_STILL_ACTIVE = 259
_ERROR_ACCESS_DENIED = 5
_CREATE_BREAKAWAY_FROM_JOB = 0x01000000
_CF_UNICODETEXT = 13

_kernel32: Any = None
_clipboard_win32: tuple[Any, Any] | None = None


class ClipboardError(RuntimeError):
    """Raised when the system clipboard cannot be read or no clipboard tool is available."""


def env_flag(name: str) -> bool:
    """Read an on/off switch such as POB_OFFLINE: 1/true/yes/on (any case) is on, 0/false/empty is off.

    Every reader of a switch goes through here so that one value never means online to the daemon
    and offline to the downloader.
    """
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes", "on")


def _get_kernel32() -> Any:
    """Cached kernel32 handle with OpenProcess/GetExitCodeProcess/CloseHandle signatures bound."""
    global _kernel32
    if _kernel32 is None:
        import ctypes

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        k32.OpenProcess.restype = ctypes.c_void_p
        k32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
        k32.GetExitCodeProcess.restype = ctypes.c_int
        k32.CloseHandle.argtypes = [ctypes.c_void_p]
        k32.CloseHandle.restype = ctypes.c_int
        _kernel32 = k32
    return _kernel32


def _is_pid_alive(pid: int) -> bool:
    """Fast (<1ms) OS-native process liveness probe to avoid 2s stale loopback TCP timeouts.

    Rejects non-int/bool/non-positive PIDs; short-circuits for the current process;
    on Windows treats ERROR_ACCESS_DENIED (and unexpected ctypes failures) as alive
    so callers never break a live lock; on POSIX uses ``os.kill(pid, 0)``.
    """
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return False
    if pid == os.getpid():
        return True
    if sys.platform == "win32":
        if pid > 0xFFFFFFFF:
            return False
        try:
            import ctypes

            k32 = _get_kernel32()
            handle = k32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
            if not handle:
                err = ctypes.get_last_error()
                return err == _ERROR_ACCESS_DENIED
            try:
                exit_code = ctypes.c_uint32(0)
                if not k32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                    return False
                return int(exit_code.value) == _STILL_ACTIVE
            finally:
                k32.CloseHandle(handle)
        except Exception:
            return True
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except (OSError, OverflowError):
        return False


def _is_lockfile_stale(lock_path: Path, *, stale_sec: float) -> bool:
    """True when a JSON lockfile is older than ``stale_sec`` (mtime or payload ``ts``) or its owner PID is dead.

    Locks owned by the current process are never considered stale via PID (callers
    reclaim same-PID leaked locks through the mtime/ts path instead).
    """
    try:
        st = lock_path.stat()
    except (OSError, OverflowError):
        return False
    if (time.time() - st.st_mtime) > stale_sec:
        return True
    try:
        payload = json.loads(lock_path.read_text(encoding="utf-8"))
        if isinstance(payload, dict):
            ts = payload.get("ts")
            if isinstance(ts, (int, float)) and (time.time() - float(ts)) > stale_sec:
                return True
            pid = int(payload.get("pid") or 0)
            if pid > 0 and pid != os.getpid() and not _is_pid_alive(pid):
                return True
    except Exception:
        pass
    return False


def _try_break_stale_lock(lock_path: Path) -> bool:
    """Atomically claim a stale lockfile via rename before unlinking so peers never delete a fresh lock."""
    trash = lock_path.parent / f".{lock_path.name}.stale.{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex[:8]}"
    try:
        os.replace(lock_path, trash)
    except (OSError, OverflowError):
        return False
    try:
        trash.unlink(missing_ok=True)
    except OSError:
        pass
    return True


def win_hidden_startupinfo(sub: Any = subprocess, *, windows: bool | None = None) -> Any:
    """Return a Windows STARTUPINFO configured with STARTF_USESHOWWINDOW + SW_HIDE, or None off Windows."""
    is_win = sys.platform == "win32" if windows is None else windows
    if not is_win:
        return None
    si_cls = getattr(sub, "STARTUPINFO", None)
    if not callable(si_cls):
        return None
    si = si_cls()
    si.dwFlags |= getattr(sub, "STARTF_USESHOWWINDOW", 0)
    si.wShowWindow = getattr(sub, "SW_HIDE", 0)
    return si


def win_hidden_subprocess_kwargs(sub: Any = subprocess, *, windows: bool | None = None) -> dict[str, Any]:
    """Return Windows kwargs (`creationflags=CREATE_NO_WINDOW` + hidden `startupinfo`) for child spawns.

    Never sets `DETACHED_PROCESS`: per Win32 CreateProcess docs, `CREATE_NO_WINDOW` is ignored when
    combined with `DETACHED_PROCESS`, causing console children to flash visible black windows.
    """
    is_win = sys.platform == "win32" if windows is None else windows
    if not is_win:
        return {}
    kwargs: dict[str, Any] = {}
    no_window = getattr(sub, "CREATE_NO_WINDOW", 0)
    if no_window:
        kwargs["creationflags"] = no_window
    si = win_hidden_startupinfo(sub, windows=True)
    if si is not None:
        kwargs["startupinfo"] = si
    return kwargs


def spawn_detached_process(
    cmd: Sequence[str],
    *,
    sub: Any = subprocess,
    windows: bool | None = None,
    **popen_kwargs: Any,
) -> Any:
    """Spawn a background process detached from parent exit / Ctrl+C without flashing a console window.

    On Windows, uses `CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW` (never `DETACHED_PROCESS`) with
    hidden `STARTUPINFO` and `close_fds=True`, trying `CREATE_BREAKAWAY_FROM_JOB` first and falling
    back without it on `PermissionError` or `WinError 5` (`ERROR_ACCESS_DENIED`). On POSIX, sets
    `start_new_session=True`.
    """
    kwargs: dict[str, Any] = dict(popen_kwargs)
    kwargs.setdefault("close_fds", True)
    is_win = sys.platform == "win32" if windows is None else windows
    if is_win:
        base_flags = getattr(sub, "CREATE_NEW_PROCESS_GROUP", 0) | getattr(sub, "CREATE_NO_WINDOW", 0)
        if "startupinfo" not in kwargs:
            si = win_hidden_startupinfo(sub, windows=True)
            if si is not None:
                kwargs["startupinfo"] = si
        try:
            return sub.Popen(cmd, creationflags=base_flags | _CREATE_BREAKAWAY_FROM_JOB, **kwargs)
        except OSError as exc:
            if not isinstance(exc, PermissionError) and getattr(exc, "winerror", None) != _ERROR_ACCESS_DENIED:
                raise
            return sub.Popen(cmd, creationflags=base_flags, **kwargs)
    kwargs.setdefault("start_new_session", True)
    return sub.Popen(cmd, **kwargs)


def _get_clipboard_win32() -> tuple[Any, Any]:
    """Cached `(user32, kernel32)` WinDLL handles with 64-bit safe clipboard signatures bound."""
    global _clipboard_win32
    if _clipboard_win32 is None:
        import ctypes

        u32 = ctypes.WinDLL("user32", use_last_error=True)
        u32.OpenClipboard.argtypes = [ctypes.c_void_p]
        u32.OpenClipboard.restype = ctypes.c_int
        u32.CloseClipboard.argtypes = []
        u32.CloseClipboard.restype = ctypes.c_int
        u32.IsClipboardFormatAvailable.argtypes = [ctypes.c_uint]
        u32.IsClipboardFormatAvailable.restype = ctypes.c_int
        u32.GetClipboardData.argtypes = [ctypes.c_uint]
        u32.GetClipboardData.restype = ctypes.c_void_p

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.GlobalLock.argtypes = [ctypes.c_void_p]
        k32.GlobalLock.restype = ctypes.c_void_p
        k32.GlobalUnlock.argtypes = [ctypes.c_void_p]
        k32.GlobalUnlock.restype = ctypes.c_int

        _clipboard_win32 = (u32, k32)
    return _clipboard_win32


def _read_clipboard_windows(*, retries: int = 5, retry_delay: float = 0.02) -> str:
    """Read CF_UNICODETEXT from the Windows clipboard via ctypes without spawning a subprocess."""
    import ctypes

    u32, k32 = _get_clipboard_win32()
    opened = False
    for attempt in range(max(1, retries)):
        if u32.OpenClipboard(None):
            opened = True
            break
        if attempt + 1 < max(1, retries):
            time.sleep(retry_delay)
    if not opened:
        raise ClipboardError(
            "Failed to open Windows clipboard (it may be locked by another application). "
            "Save the build code to a `.txt`/`.xml` file and pass `@build.txt`."
        )
    try:
        if not u32.IsClipboardFormatAvailable(_CF_UNICODETEXT):
            return ""
        handle = u32.GetClipboardData(_CF_UNICODETEXT)
        if not handle:
            return ""
        ptr = k32.GlobalLock(handle)
        if not ptr:
            raise ClipboardError(
                "Failed to lock Windows clipboard data. "
                "Save the build code to a `.txt`/`.xml` file and pass `@build.txt`."
            )
        try:
            text = ctypes.cast(ptr, ctypes.c_wchar_p).value
            return text or ""
        finally:
            k32.GlobalUnlock(handle)
    finally:
        u32.CloseClipboard()


def _is_wsl() -> bool:
    """Return True when running inside Windows Subsystem for Linux."""
    if os.environ.get("WSL_DISTRO_NAME") or os.environ.get("WSL_INTEROP"):
        return True
    try:
        return "microsoft" in Path("/proc/version").read_text(encoding="utf-8", errors="ignore").lower()
    except OSError:
        return False


def _run_clipboard_cmd(cmd: Sequence[str], *, sub: Any = subprocess) -> tuple[bool, str]:
    """Run a clipboard helper command with hidden Windows flags and return `(ok, stdout)`."""
    try:
        proc = sub.run(
            list(cmd),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5,
            check=False,
            **win_hidden_subprocess_kwargs(sub),
        )
    except (OSError, subprocess.SubprocessError):
        return False, ""
    if proc.returncode != 0:
        return False, ""
    return True, str(proc.stdout or "")


_DARWIN_CLIPBOARD_SANDBOX_HINT = (
    "macOS sandbox (Seatbelt) often blocks subprocess access to the system clipboard "
    "(pbpaste may fail or silently return empty text). "
    "Do not retry `--clipboard` or work around it with `osascript`. "
    "Instead, ask the user for a `pobb.in`/character URL, have them save the code locally "
    "(e.g. `pbpaste > build.txt`) and pass `pob load @build.txt`, "
    "or pipe it in the user's terminal via `pbpaste | pob load -`."
)


def read_clipboard_text(*, platform: str | None = None, sub: Any = subprocess) -> str:
    """Read plain text from the OS clipboard without third-party dependencies.

    - Windows: Win32 `user32`/`kernel32` ctypes (`CF_UNICODETEXT`), zero subprocesses.
    - macOS: `pbpaste` (with Seatbelt sandbox stop-loss guidance on failure or empty output).
    - Linux / WSL: probes `wl-paste`, `xclip`, `xsel`, and `powershell.exe` (WSL only).
    """
    plat = sys.platform if platform is None else platform
    if plat == "win32":
        return _read_clipboard_windows()

    if plat == "darwin":
        if not shutil.which("pbpaste"):
            raise ClipboardError(f"Clipboard utility `pbpaste` not found. {_DARWIN_CLIPBOARD_SANDBOX_HINT}")
        ok, text = _run_clipboard_cmd(("pbpaste",), sub=sub)
        if not ok:
            raise ClipboardError(f"Failed to read clipboard via `pbpaste`. {_DARWIN_CLIPBOARD_SANDBOX_HINT}")
        if not text.strip():
            raise ClipboardError(f"Clipboard returned empty text via `pbpaste`. {_DARWIN_CLIPBOARD_SANDBOX_HINT}")
        return text

    candidates: list[tuple[str, ...]] = [
        ("wl-paste", "--no-newline"),
        ("xclip", "-o", "-selection", "clipboard"),
        ("xsel", "--clipboard", "--output"),
    ]
    if _is_wsl():
        candidates.append(("powershell.exe", "-NoProfile", "-Command", "Get-Clipboard -Raw"))

    found_any = False
    for cmd in candidates:
        if not shutil.which(cmd[0]):
            continue
        found_any = True
        ok, text = _run_clipboard_cmd(cmd, sub=sub)
        if ok:
            return text

    tried = ", ".join(c[0] for c in candidates)
    if not found_any:
        raise ClipboardError(
            f"No clipboard utility found (tried: {tried}). "
            "Save the build code to a `.txt`/`.xml` file and pass `@build.txt`."
        )
    raise ClipboardError(
        f"Failed to read clipboard (tried: {tried}). "
        "Save the build code to a `.txt`/`.xml` file and pass `@build.txt`."
    )
