# SPDX-License-Identifier: GPL-3.0-or-later
"""Sync a GitHub Release and its assets to GitCode (API v5).

Dual-track guardrails:
  1. PoE2 (`poe2-v*`): a release is described by its own SHA256SUMS.txt, so no asset count is
     written here. The list must match the GitHub Release asset set 1:1 and name
     `pob2-engine.zip` and `pob2-zh-pack.zip` (`poe2-v0.1.2` predates both), and the mirror is
     complete only when `mirrored_names` holds the list, its signature and every file the
     list names. PoE1 (`v*`) remains untouched.
  2. Fail-closed same-name same-size skip (both tracks): never skip checksums, signatures,
     or small metadata files (`SHA256SUMS.txt`, `SHA256SUMS.txt.sig`, `*.sig`, `*.sha256`,
     `*.txt`, `*.json`). Emit a `::warning::` annotation on skip; download & verify new
     assets to `tmp_file` BEFORE deleting existing GitCode attachments.
  3. `FORCE_REUPLOAD=true` (or `--force-reupload`) disables skip logic and forces reupload.
  4. Transfers run through a bounded pool (`MIRROR_CONCURRENCY`, default 3, clamped to 1..6;
     width 1 is the old strictly sequential path, one asset at a time). The first failure stops
     new work, in-flight work settles, and the run exits non-zero naming every failed asset. The
     final exact-match verification only runs once every upload has settled.
  5. `--download-only` exercises that same parallel download path (size + SHA256 verification
     against SHA256SUMS.txt) with no GitCode call, so it needs no GITCODE_TOKEN.
"""

from __future__ import annotations

import os
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

from mirror_asset_pool import (
    AssetFailure,
    PoolResult,
    log,
    log_asset,
    parse_concurrency,
    run_bounded,
)
from mirror_gitcode_api import (
    DEFAULT_GH_REPO,
    GitCodeClient,
    GithubAsset,
    collect_release_assets,
    download_to,
    fetch_github_release,
    sha256_of,
)

NEVER_SKIP_EXACT = frozenset({"SHA256SUMS.txt", "SHA256SUMS.txt.sig"})
NEVER_SKIP_SUFFIXES = (".sig", ".sha256", ".txt", ".json")
POE2_REQUIRED_BUNDLES = frozenset({"pob2-engine.zip", "pob2-zh-pack.zip"})
# Published before the two bundles existed, so its checksum list rightly names neither.
POE2_TAGS_BEFORE_BUNDLES = frozenset({"poe2-v0.1.2"})

USAGE = (
    "usage: mirror_gitcode_release.py [--force-reupload] [--concurrency N] [--tag TAG]\n"
    "       mirror_gitcode_release.py --download-only [--concurrency N] [--tag TAG]\n"
    "       mirror_gitcode_release.py --self-test"
)


def parse_bool_env(raw: str | None) -> bool:
    return (raw or "").strip().lower() in ("1", "true", "yes", "on")


def is_valid_positive_size(val: object) -> bool:
    return isinstance(val, int) and not isinstance(val, bool) and val > 0


def is_never_skip_asset(name: str) -> bool:
    return name in NEVER_SKIP_EXACT or name.lower().endswith(NEVER_SKIP_SUFFIXES)


def extract_remote_attachments(
    attach_files_resp: object,
    gc_rel: object,
) -> dict[str, int | None]:
    """Return mapping of existing GitCode attachment name -> verified positive int size or None."""
    items: list[object] = []
    if isinstance(attach_files_resp, list):
        items = attach_files_resp
    elif isinstance(gc_rel, Mapping):
        fallback = gc_rel.get("assets") or gc_rel.get("attach_files") or []
        if isinstance(fallback, list):
            items = fallback

    out: dict[str, int | None] = {}
    for item in items:
        if not isinstance(item, Mapping):
            continue
        raw_name = item.get("name")
        if not isinstance(raw_name, str) or not raw_name.strip():
            continue
        name = raw_name.strip()
        raw_size = item.get("size")
        out[name] = raw_size if is_valid_positive_size(raw_size) else None
    return out


def should_skip_reupload(
    name: str,
    gh_size: object,
    remote_attachments: Mapping[str, int | None],
    force_reupload: bool,
) -> bool:
    """Fail-closed check: skip delete+reupload only on verified positive integer byte match."""
    if force_reupload or is_never_skip_asset(name):
        return False
    if name not in remote_attachments:
        return False
    remote_size = remote_attachments[name]
    if not is_valid_positive_size(remote_size) or not is_valid_positive_size(gh_size):
        return False
    return remote_size == gh_size


def parse_sha256sums_entries(sha256sums_text: str, tag: str) -> dict[str, str]:
    """Parse SHA256SUMS.txt into asset name -> lowercase hex digest."""
    parsed: dict[str, str] = {}
    for raw_line in sha256sums_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split(None, 1)
        if len(parts) != 2:
            raise SystemExit(f"Malformed SHA256SUMS.txt line for {tag}: {raw_line!r}")
        digest, fname = parts[0], parts[1].strip().lstrip("*")
        if (
            len(digest) != 64
            or any(c not in "0123456789abcdefABCDEF" for c in digest)
            or not fname
        ):
            raise SystemExit(f"Malformed SHA256SUMS.txt entry for {tag}: {raw_line!r}")
        if fname in parsed:
            raise SystemExit(f"Duplicate SHA256SUMS.txt entry for {tag}: {fname}")
        parsed[fname] = digest.lower()
    return parsed


def parse_sha256sums_filenames(sha256sums_text: str, tag: str) -> set[str]:
    return set(parse_sha256sums_entries(sha256sums_text, tag))


def format_skip_warning(name: str, gh_size: int) -> str:
    return (
        f"::warning::Skipped unchanged asset {name} ({gh_size} bytes; same-name same-size on GitCode). "
        "Set FORCE_REUPLOAD=true or pass --force-reupload if content changed with identical size."
    )


def verify_downloaded_asset(tmp_file: Path, name: str, gh_size: object, tag: str) -> tuple[int, str | None]:
    size = tmp_file.stat().st_size
    if size <= 0:
        raise SystemExit(f"Downloaded GitHub asset {name} for {tag} is empty (0 bytes).")
    if is_valid_positive_size(gh_size) and size != gh_size:
        raise SystemExit(
            f"Downloaded GitHub asset {name} for {tag} size mismatch: expected {gh_size}, got {size}."
        )
    sums_text: str | None = None
    if name == "SHA256SUMS.txt":
        sums_text = tmp_file.read_text(encoding="utf-8")
        parse_sha256sums_filenames(sums_text, tag)
    return size, sums_text


def sync_asset_download_first(
    name: str,
    gh_size: object,
    tag: str,
    tmp_file: Path,
    exists_remotely: bool,
    download_fn: Callable[[Path], None],
    delete_fn: Callable[[], None],
    upload_fn: Callable[[Path], None],
) -> tuple[int, str | None]:
    """Download and verify into `tmp_file` BEFORE deleting/uploading on GitCode."""
    try:
        download_fn(tmp_file)
        size, sums_text = verify_downloaded_asset(tmp_file, name, gh_size, tag)
        if exists_remotely:
            delete_fn()
        upload_fn(tmp_file)
        return size, sums_text
    finally:
        tmp_file.unlink(missing_ok=True)


def verify_mirrored_release(
    tag: str,
    github_asset_names: set[str],
    mirrored_names: set[str],
    sha256sums_text: str | None,
) -> str | None:
    """Verify a mirrored PoE2 release against GitHub assets and its own SHA256SUMS.txt.

    The checksum list decides what a complete release is, whatever its size: the list itself,
    its signature and every file it names. A fixed count here would refuse the first release
    that ships fewer files, and only after it was published.
    PoE1 (`v*`) tags are intentionally left untouched and return None.
    """
    if not tag.startswith("poe2-v"):
        return None
    if sha256sums_text is None:
        raise SystemExit(
            f"PoE2 release {tag} is missing SHA256SUMS.txt on GitCode mirror; cannot derive expected assets."
        )
    parsed_sum_filenames = parse_sha256sums_filenames(sha256sums_text, tag)
    github_hashed_targets = github_asset_names - NEVER_SKIP_EXACT

    missing_from_sums = sorted(github_hashed_targets - parsed_sum_filenames)
    extra_in_sums = sorted(parsed_sum_filenames - github_hashed_targets)
    if missing_from_sums or extra_in_sums:
        details: list[str] = []
        if missing_from_sums:
            details.append(f"missing from SHA256SUMS.txt: {', '.join(missing_from_sums)}")
        if extra_in_sums:
            details.append(f"extra in SHA256SUMS.txt: {', '.join(extra_in_sums)}")
        raise SystemExit(
            f"PoE2 release {tag} SHA256SUMS.txt does not match GitHub Release assets ({'; '.join(details)})."
        )

    if tag not in POE2_TAGS_BEFORE_BUNDLES:
        missing_bundles = sorted(POE2_REQUIRED_BUNDLES - parsed_sum_filenames)
        if missing_bundles:
            raise SystemExit(
                f"PoE2 release {tag} SHA256SUMS.txt is missing required dual bundle(s): {', '.join(missing_bundles)}"
            )

    required_poe2 = set(NEVER_SKIP_EXACT) | parsed_sum_filenames
    missing_mirrored = sorted(required_poe2 - mirrored_names)
    if missing_mirrored:
        raise SystemExit(
            f"PoE2 release {tag} is missing required asset(s) on GitCode mirror: "
            f"{', '.join(missing_mirrored)}"
        )
    return (
        f"Verified all {len(required_poe2)} PoE2 assets "
        f"(exact match with GitHub Release and SHA256SUMS.txt) for {tag}."
    )


def raise_pool_failures(result: PoolResult, tag: str, action: str) -> None:
    """Turn a partial run into a visible failure: every failed and never-attempted asset is named."""
    if result.ok:
        return
    for name in result.unscheduled:
        log(f"::error::{action} never started for {name} (stopped after the earlier failure).")
    raise SystemExit(
        f"{action} for {tag} is incomplete: {len(result.failures)} asset(s) failed, "
        f"{len(result.unscheduled)} not attempted."
    )


def verify_downloaded_digest(path: Path, name: str, expected: str | None) -> str:
    """Hash a downloaded asset and compare it with its SHA256SUMS.txt entry, when it has one."""
    actual = sha256_of(path)
    if expected is not None and actual != expected:
        raise AssetFailure(
            f"SHA256 mismatch for {name}: SHA256SUMS.txt says {expected}, the download hashes to {actual}."
        )
    return actual


def download_only_from_env(tag: str, concurrency: int) -> None:
    """Download every asset of `tag` and verify size + SHA256, without touching GitCode."""
    if not tag:
        raise SystemExit("Pass --tag <release tag> (or set SYNC_TAG) together with --download-only.")
    repo = os.environ.get("GITHUB_REPOSITORY") or DEFAULT_GH_REPO
    token = os.environ.get("GITHUB_TOKEN") or None
    assets = collect_release_assets(fetch_github_release(repo, token, tag), tag)
    by_name: dict[str, GithubAsset] = {asset.name: asset for asset in assets}
    if "SHA256SUMS.txt" not in by_name:
        raise SystemExit(f"Release {tag} has no SHA256SUMS.txt; there is nothing to verify against.")
    started = time.monotonic()

    with tempfile.TemporaryDirectory(prefix="gc-download-only-") as tmp:
        root = Path(tmp)
        sums_asset = by_name["SHA256SUMS.txt"]
        sums_path = root / sums_asset.name
        download_to(sums_asset.download_url, sums_path, token)
        sums_text = sums_path.read_text(encoding="utf-8")
        if sums_path.stat().st_size != sums_asset.size:
            raise SystemExit(
                f"Downloaded {sums_asset.name} is {sums_path.stat().st_size} bytes, "
                f"but the release reports {sums_asset.size}."
            )
        sums_path.unlink(missing_ok=True)
        entries = parse_sha256sums_entries(sums_text, tag)

        def verify_download(name: str) -> None:
            asset = by_name[name]
            began = time.monotonic()
            dest = root / name
            try:
                download_to(asset.download_url, dest, token)
                size = dest.stat().st_size
                if not is_valid_positive_size(asset.size) or size != asset.size:
                    raise AssetFailure(
                        f"{name} downloaded {size} bytes but the release reports {asset.size}."
                    )
                expected = entries.get(name)
                if expected is None and not is_never_skip_asset(name):
                    raise AssetFailure(
                        f"{name} has no SHA256SUMS.txt entry, so its bytes cannot be verified."
                    )
                if expected is not None:
                    verify_downloaded_digest(dest, name, expected)
            except SystemExit as exc:
                raise AssetFailure(str(exc) or f"download failed for {name}") from exc
            finally:
                dest.unlink(missing_ok=True)
            log_asset("Verified download", name, size, time.monotonic() - began)

        pending = [name for name in by_name if name != "SHA256SUMS.txt"]
        result = run_bounded(pending, verify_download, concurrency)

    raise_pool_failures(result, tag, "Verified download")
    summary = verify_mirrored_release(tag, set(by_name), set(by_name), sums_text)
    if summary:
        log(summary)
    total_bytes = sum(asset.size for asset in assets if is_valid_positive_size(asset.size))
    log(
        f"Download-only check of {tag} passed at concurrency {concurrency}: "
        f"{len(by_name)} assets, {total_bytes} bytes, {time.monotonic() - started:.1f}s."
    )


def sync_release_from_env(
    force_reupload_cli: bool = False,
    concurrency: int | None = None,
    tag_override: str = "",
) -> None:
    gh_repo = os.environ["GITHUB_REPOSITORY"]
    gh_token = os.environ["GITHUB_TOKEN"]
    gc_owner = os.environ["GITCODE_OWNER"]
    gc_repo = os.environ["GITCODE_REPO"]
    gc_token = os.environ["GITCODE_TOKEN"]
    tag = (tag_override or os.environ.get("SYNC_TAG") or "").strip()
    force_reupload = force_reupload_cli or parse_bool_env(os.environ.get("FORCE_REUPLOAD"))
    width = concurrency if concurrency is not None else parse_concurrency(os.environ.get("MIRROR_CONCURRENCY"))
    if not tag:
        raise SystemExit("SYNC_TAG is empty.")

    client = GitCodeClient(owner=gc_owner, repo=gc_repo, token=gc_token)
    gh_rel = fetch_github_release(gh_repo, gh_token, tag)
    sync_release(
        tag, gh_rel, client, lambda url, dest: download_to(url, dest, gh_token), force_reupload, width
    )


def sync_release(
    tag: str,
    gh_rel: Mapping[str, object],
    client: GitCodeClient,
    download: Callable[[str, Path], None],
    force_reupload: bool,
    width: int,
) -> None:
    """Mirror one GitHub release to GitCode, then check that the mirrored set is complete.

    The GitCode client and the GitHub download come in as arguments, so the self-test can run
    the whole transfer against in-memory stand-ins, with no network and no token.
    """
    gc_rel, listed = client.ensure_release(tag, gh_rel)
    remote_attachments = extract_remote_attachments(listed, gc_rel)

    assets = collect_release_assets(gh_rel, tag)
    by_name: dict[str, GithubAsset] = {asset.name: asset for asset in assets}
    github_asset_names = set(by_name)
    mirrored_names: set[str] = set()
    state: dict[str, str | None] = {"sums_text": None}
    state_lock = threading.Lock()
    skipped_count = 0
    pending: list[str] = []
    for asset in assets:
        if should_skip_reupload(asset.name, asset.size, remote_attachments, force_reupload):
            mirrored_names.add(asset.name)
            skipped_count += 1
            log(format_skip_warning(asset.name, int(asset.size)))
            continue
        pending.append(asset.name)

    with tempfile.TemporaryDirectory(prefix="gc-mirror-") as tmp:

        def transfer(name: str) -> None:
            asset = by_name[name]
            began = time.monotonic()
            try:
                size, sums_text = sync_asset_download_first(
                    name,
                    asset.size,
                    tag,
                    Path(tmp) / name,
                    name in remote_attachments,
                    lambda dest, url=asset.download_url: download(url, dest),
                    lambda asset_name=name: client.delete_attachment(tag, asset_name),
                    lambda src, asset_name=name: client.upload(tag, asset_name, src),
                )
            except SystemExit as exc:
                raise AssetFailure(str(exc) or f"transfer failed for {name}") from exc
            with state_lock:
                mirrored_names.add(name)
                if sums_text is not None:
                    state["sums_text"] = sums_text
            log_asset("Synced asset", name, size, time.monotonic() - began)

        result = run_bounded(pending, transfer, width)

    raise_pool_failures(result, tag, "GitCode mirror")
    # Verification runs only here, once every upload in the pool has settled.
    summary = verify_mirrored_release(tag, github_asset_names, mirrored_names, state["sums_text"])
    if summary:
        log(summary)
    log(
        f"GitCode release sync complete for {tag} "
        f"({len(mirrored_names)} assets, {skipped_count} skipped, "
        f"concurrency {width}, force_reupload={force_reupload})."
    )


@dataclass(frozen=True)
class CliOptions:
    force_reupload: bool = False
    download_only: bool = False
    concurrency: int | None = None
    tag: str = ""


def parse_cli_options(argv: Sequence[str]) -> CliOptions:
    force_reupload = False
    download_only = False
    concurrency: int | None = None
    tag = ""
    args = list(argv)
    index = 0
    while index < len(args):
        arg = args[index]
        value = ""
        if "=" in arg:
            arg, _, value = arg.partition("=")
            if arg in ("--force-reupload", "--download-only", "-h", "--help"):
                raise SystemExit(f"{arg} does not take a value. {USAGE}")
        if arg in ("--concurrency", "--tag") and not value:
            index += 1
            if index >= len(args) or args[index].startswith("--"):
                raise SystemExit(f"{arg} needs a value. {USAGE}")
            value = args[index]
        if arg == "--force-reupload":
            force_reupload = True
        elif arg == "--download-only":
            download_only = True
        elif arg == "--concurrency":
            concurrency = parse_concurrency(value)
        elif arg == "--tag":
            tag = value.strip()
        elif arg in ("-h", "--help"):
            print(USAGE, flush=True)
            raise SystemExit(0)
        else:
            raise SystemExit(f"Unknown argument: {args[index]}. {USAGE}")
        index += 1
    return CliOptions(force_reupload, download_only, concurrency, tag)


def main(argv: Sequence[str]) -> int:
    if len(argv) > 0 and argv[0] in ("--self-test", "self-test"):
        from mirror_gitcode_selftest import run_self_test

        run_self_test(sys.modules[__name__])
        return 0
    options = parse_cli_options(argv)
    width = (
        options.concurrency
        if options.concurrency is not None
        else parse_concurrency(os.environ.get("MIRROR_CONCURRENCY"))
    )
    if options.download_only:
        download_only_from_env(options.tag or os.environ.get("SYNC_TAG", ""), width)
        return 0
    sync_release_from_env(
        force_reupload_cli=options.force_reupload, concurrency=width, tag_override=options.tag
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
