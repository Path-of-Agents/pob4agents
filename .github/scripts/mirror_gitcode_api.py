# SPDX-License-Identifier: GPL-3.0-or-later
"""HTTP transport for the GitCode mirror: GitHub release reads and GitCode attachment writes.

Split out of `mirror_gitcode_release.py` so the policy (skip rules, completeness against the
checksum list, SHA256 verification) stays readable and the per-asset transfer calls can run
from a bounded pool.
Every helper here is stateless except `GitCodeClient`, which only carries the repo, the token
and the request headers; it keeps no per-asset state, so workers may share one instance.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

USER_AGENT = "pob4agents-gitcode-mirror/1.0"
DEFAULT_GH_REPO = "Path-of-Agents/pob4agents"
GITCODE_API = "https://api.gitcode.com/api/v5/repos"


def req_json(
    method: str,
    url: str,
    headers: Mapping[str, str],
    body: dict[str, object] | None = None,
) -> tuple[int, object]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    hdrs = dict(headers)
    if data is not None:
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw.decode("utf-8")) if raw else {})
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", errors="replace")


@dataclass(frozen=True)
class GithubAsset:
    """One GitHub release asset: its name, its (possibly expired) download URL and its size."""

    name: str
    download_url: str
    size: object


def fetch_github_release(repo: str, token: str | None, tag: str) -> dict[str, object]:
    headers = {"Accept": "application/vnd.github+json", "User-Agent": USER_AGENT}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    url = f"https://api.github.com/repos/{repo}/releases/tags/{urllib.parse.quote(tag, safe='')}"
    status, release = req_json("GET", url, headers)
    if status != 200 or not isinstance(release, dict):
        raise SystemExit(f"Failed to fetch GitHub release {tag}: HTTP {status}")
    return release


def collect_release_assets(release: Mapping[str, object], tag: str) -> list[GithubAsset]:
    """Enumerate release assets, refusing names that could escape the temp directory."""
    assets: list[GithubAsset] = []
    for asset in release.get("assets") or []:
        if not isinstance(asset, Mapping):
            continue
        name = str(asset.get("name") or "").strip()
        url = str(asset.get("browser_download_url") or "").strip()
        if not name or not url:
            continue
        if "/" in name or "\\" in name or name in (".", "..") or Path(name).name != name:
            raise SystemExit(f"Refusing unsafe GitHub release asset name for {tag}: {name!r}")
        assets.append(GithubAsset(name=name, download_url=url, size=asset.get("size")))
    return assets


def download_to(url: str, dest: Path, token: str | None = None) -> None:
    """Stream one asset into `dest`, retrying a transient network failure three times."""
    headers = {"User-Agent": USER_AGENT}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    for attempt in (1, 2, 3):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=300) as resp, dest.open("wb") as dst:
                shutil.copyfileobj(resp, dst, length=1024 * 1024)
            return
        except urllib.error.HTTPError as exc:
            raise SystemExit(f"Download failed for {url}: HTTP {exc.code}") from exc
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            if attempt == 3:
                raise SystemExit(f"Download failed for {url} after 3 attempts: {exc}") from exc
            print(f"::warning::Download attempt {attempt} failed ({exc}); retrying", flush=True)
            time.sleep(attempt * 5)


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


@dataclass(frozen=True)
class GitCodeClient:
    """Minimal GitCode (API v5) client for one repository: release + attachment endpoints."""

    owner: str
    repo: str
    token: str

    @property
    def base(self) -> str:
        return f"{GITCODE_API}/{self.owner}/{self.repo}"

    @property
    def headers(self) -> dict[str, str]:
        return {"Accept": "application/json", "PRIVATE-TOKEN": self.token, "User-Agent": USER_AGENT}

    def ensure_release(self, tag: str, gh_rel: Mapping[str, object]) -> tuple[object, object]:
        """Create or refresh the GitCode release, returning it plus its listed attachments."""
        quoted = urllib.parse.quote(tag, safe="")
        payload: dict[str, object] = {
            "tag_name": tag,
            "target_commitish": gh_rel.get("target_commitish") or "main",
            "name": gh_rel.get("name") or tag,
            "body": gh_rel.get("body") or f"Mirrored from GitHub release {tag}.",
            "prerelease": bool(gh_rel.get("prerelease", False)),
        }
        status, existing = req_json("GET", f"{self.base}/releases/tags/{quoted}", self.headers)
        if status == 200 and isinstance(existing, dict):
            print(f"Reusing existing GitCode release for {tag}", flush=True)
            req_json("PATCH", f"{self.base}/releases/{quoted}", self.headers, payload)
        else:
            status, _created = req_json("POST", f"{self.base}/releases", self.headers, payload)
            if status not in (200, 201):
                raise SystemExit(f"Failed to create GitCode release {tag}: HTTP {status}")
            print(f"Created GitCode release for {tag}", flush=True)
        status, listed = req_json("GET", f"{self.base}/releases/{quoted}/attach_files", self.headers)
        return existing, (listed if status == 200 else None)

    def delete_attachment(self, tag: str, name: str) -> None:
        quoted_tag = urllib.parse.quote(tag, safe="")
        quoted_name = urllib.parse.quote(name, safe="")
        req_json(
            "DELETE",
            f"{self.base}/releases/{quoted_tag}/attach_files/{quoted_name}",
            self.headers,
        )

    def upload(self, tag: str, name: str, path: Path) -> None:
        """Upload one attachment, preferring GitCode's presigned OBS PUT over multipart."""
        if not self._upload_presigned(tag, name, path):
            self._upload_multipart(tag, name, path)

    def _upload_presigned(self, tag: str, name: str, path: Path) -> bool:
        quoted_tag = urllib.parse.quote(tag, safe="")
        quoted_name = urllib.parse.quote(name, safe="")
        status, info = req_json(
            "GET",
            f"{self.base}/releases/{quoted_tag}/upload_url?file_name={quoted_name}",
            self.headers,
        )
        if status in (404, 405):
            return False
        if status != 200 or not isinstance(info, dict):
            raise SystemExit(f"Failed to get GitCode upload_url for {name}: HTTP {status}")
        put_url = str(info.get("url") or info.get("upload_url") or "").strip()
        if not put_url:
            raise SystemExit(f"GitCode upload_url response missing url for {name}")
        put_headers = {
            str(k): str(v)
            for k, v in (info.get("headers") or {}).items()
            if str(k).lower() not in ("authorization", "private-token")
        }
        put_headers.setdefault("Content-Type", "application/octet-stream")
        put_headers["Content-Length"] = str(path.stat().st_size)
        try:
            with path.open("rb") as fh:
                req = urllib.request.Request(put_url, data=fh, headers=put_headers, method="PUT")
                with urllib.request.urlopen(req, timeout=300) as resp:
                    if resp.status not in (200, 201, 204):
                        raise SystemExit(f"OBS PUT failed for {name}: HTTP {resp.status}")
        except urllib.error.HTTPError as exc:
            raise SystemExit(f"OBS PUT failed for {name}: HTTP {exc.code}") from exc
        return True

    def _upload_multipart(self, tag: str, name: str, path: Path) -> None:
        quoted_tag = urllib.parse.quote(tag, safe="")
        boundary = f"----pob4agents-{uuid.uuid4().hex}"
        body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{name}"\r\n'
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode("utf-8") + path.read_bytes() + f"\r\n--{boundary}--\r\n".encode("utf-8")
        headers = {**self.headers, "Content-Type": f"multipart/form-data; boundary={boundary}"}
        req = urllib.request.Request(
            f"{self.base}/releases/{quoted_tag}/attach_files", data=body, headers=headers, method="POST"
        )
        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                if resp.status not in (200, 201):
                    raise SystemExit(f"Multipart upload failed for {name}: HTTP {resp.status}")
        except urllib.error.HTTPError as exc:
            raise SystemExit(f"Multipart upload failed for {name}: HTTP {exc.code}") from exc
