#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# Install or upgrade pob4agents2 (`pob2`, Path of Exile 2 standalone Node SEA) on macOS or Linux.
#   curl -fsSL https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install-poe2.sh | bash
# Discovers latest version via bucket/pob2.json (never /releases/latest or api.github.com).
# Verifies Ed25519 signature + SHA256SUMS.txt and installs the pure standalone SEA archive.
# Env: POB2_VERSION, POB2_INSTALL_DIR, POB2_BIN_DIR, POB2_PROXY, POB2_GITHUB_MIRROR,
#      POB2_SOURCE (github|gitcode), POB2_SKIP_SIGNATURE=1, POB2_VERIFY_WITH (openssl|node).
# Self-test: ./install-poe2.sh --self-test

set -euo pipefail

REPO="Path-of-Agents/pob4agents"
# The GitCode mirror has its own owner (GITCODE_OWNER/GITCODE_REPO in mirror-gitcode.yml).
GITCODE_REPO="exilemoulei/pob4agents"
# Release signing keys: base64 raw Ed25519 public keys, strictly matching RELEASE_PUBLIC_KEYS in
# poe2/packages/updater/src/net/signature.ts and $ReleasePublicKeys in install-poe2.ps1.
# Order: the PoE2 release key first, the transitional shared key second.
RELEASE_PUBLIC_KEYS=(
  l3DsmkCT6mnqf8EjFab6lZobva70LpYNbj7NVhXVKGI=
  fvwea+k3NZ54EzRFCoMYgvZLy3XTkKGXxo2UPmsNZIM=
)
TAG_PATTERN='^poe2-v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'

say() { printf '[pob2-install] %s\n' "$*"; }
die() { printf '[pob2-install] ERROR: %s\n' "$*" >&2; exit 1; }

# --- Downloads ---------------------------------------------------------------------------------

resolve_release_source() {
  local raw="${1:-${POB2_SOURCE:-github}}"
  raw="$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  case "${raw:-github}" in
    github | gitcode) printf '%s' "${raw:-github}" ;;
    *) die "Invalid POB2_SOURCE '$raw': expected 'github' or 'gitcode'." ;;
  esac
}

channel_manifest_url() {
  if [ "$1" = "gitcode" ]; then
    local ts="${2:-$(date +%s)}"
    printf 'https://raw.gitcode.com/%s/raw/main/bucket/pob2.json?t=%s' "$GITCODE_REPO" "$ts"
  else
    printf 'https://raw.githubusercontent.com/%s/main/bucket/pob2.json' "$REPO"
  fi
}

release_base_url() {
  if [ "$1" = "gitcode" ]; then
    printf 'https://gitcode.com/%s/releases/download/%s' "$GITCODE_REPO" "$2"
  else
    printf 'https://github.com/%s/releases/download/%s' "$REPO" "$2"
  fi
}

resolve_mirror_prefix() {
  local raw="${1:-${POB2_GITHUB_MIRROR:-}}"
  raw="${raw#"${raw%%[![:space:]]*}"}"
  raw="${raw%"${raw##*[![:space:]]}"}"
  [ -n "$raw" ] || return 0
  case "$raw" in
    *[[:space:]]* | *\?* | *\#*)
      die "Invalid POB2_GITHUB_MIRROR '$raw': whitespace, query strings, and fragments are not allowed."
      ;;
    http://?* | https://?*) ;;
    *)
      die "Invalid POB2_GITHUB_MIRROR '$raw': expected http(s)://host[/path]."
      ;;
  esac
  local rest="${raw#*://}"
  local authority="${rest%%/*}"
  if [ -z "$authority" ] || [ "${authority#@}" != "$authority" ] || [ -z "${authority%%:*}" ]; then
    die "Invalid POB2_GITHUB_MIRROR '$raw': missing host."
  fi
  while [ "${raw%/}" != "$raw" ]; do raw="${raw%/}"; done
  printf '%s' "$raw"
}

github_url() {
  local prefix
  prefix="$(resolve_mirror_prefix "${2:-}")"
  if [ -n "$prefix" ]; then
    case "$1" in
      https://github.com/* | https://raw.githubusercontent.com/*)
        printf '%s/%s' "$prefix" "$1"
        return 0
        ;;
    esac
  fi
  printf '%s' "$1"
}

METADATA_MAX_TIME=60
ARCHIVE_MAX_TIME=300

curl_args() { # [max-time]
  local max_time="${1:-$METADATA_MAX_TIME}"
  printf '%s\n' -fsSL --retry 2 --connect-timeout 15 --max-time "$max_time" -A pob2-installer/2.0
  if [ -n "${POB2_PROXY:-}" ]; then printf '%s\n' -x "$POB2_PROXY"; fi
}

# GitCode answers HTTP 403 for a file it has not served since the file changed and serves it
# minutes later (66 s to 7.5 min seen after releases), so fetch polls a GitCode 403 this often,
# for up to this many seconds of waiting per file.
GITCODE_POLL_S=20
GITCODE_BUDGET_S=480

mmss() { printf '%d:%02d' "$(($1 / 60))" "$(($1 % 60))"; }

# The status comes from %{http_code}: macOS curl 8.14 with --retry exits 0 on an HTTP 4xx and on
# no answer at all (status 000), so any status but 2xx fails the fetch, as --fail meant to.
# curl's own error waits in <out-file>.err and is shown only when fetch stops, so a wait is one line.
fetch() { # url out-file [max-time]
  local args=() code rc file waited=0
  local max_time="${3:-$ARCHIVE_MAX_TIME}"
  while IFS= read -r a; do args+=("$a"); done < <(curl_args "$max_time")
  while :; do
    rc=0
    code="$(curl "${args[@]}" -w '%{http_code}' -o "$2" "$1" 2>"$2.err")" || rc=$?
    case "$code:$1" in
      403:https://gitcode.com/* | 403:https://raw.gitcode.com/*) ;;
      *)
        case "$code" in 2[0-9][0-9]) ;; *) [ "$rc" -ne 0 ] || rc=22 ;; esac
        cat "$2.err" >&2
        rm -f "$2.err"
        return "$rc"
        ;;
    esac
    file="${1%%\?*}"
    file="${file#*/raw/main/}"
    file="${file#*/releases/download/}"
    if [ "$waited" -ge "$GITCODE_BUDGET_S" ]; then
      cat "$2.err" >&2
      rm -f "$2.err"
      say "GitCode still refuses $file (HTTP 403) after $(mmss "$waited"); try again later or set POB2_SOURCE=github." >&2
      return 22
    fi
    say "GitCode is still preparing $file (HTTP 403); retrying in $GITCODE_POLL_S s ($(mmss "$waited") of up to $(mmss "$GITCODE_BUDGET_S")). Ctrl-C stops; POB2_SOURCE=github avoids it." >&2
    sleep "$GITCODE_POLL_S"
    waited=$((waited + GITCODE_POLL_S))
  done
}

latest_tag() { # source work-dir
  local url f="$2/pob2.json" ver
  url="$(github_url "$(channel_manifest_url "$1")")"
  fetch "$url" "$f" "$METADATA_MAX_TIME" || die "Could not fetch $url. Set POB2_VERSION or POB2_PROXY."
  ver="$(sed -nE 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$f" | head -n 1)"
  if [ -z "$ver" ]; then
    die "Could not parse version from bucket/pob2.json ($url). Set POB2_VERSION or POB2_PROXY."
  fi
  printf 'poe2-v%s' "$ver"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

extract_pob2_version() { # version-output
  printf '%s\n' "$1" | { grep -oE '(poe2-)?v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?' || true; } | head -n 1 | sed -E 's/^(poe2-)?v?//'
}

detect_existing_pob2_version() {
  local install_dir bin_dir cand ver_out extracted
  install_dir="${POB2_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pob4agents2/bin}"
  bin_dir="${POB2_BIN_DIR:-$HOME/.local/bin}"
  for cand in "$install_dir/pob2" "$bin_dir/pob2" "$(command -v pob2 2>/dev/null || true)"; do
    if [ -n "$cand" ] && [ -x "$cand" ]; then
      ver_out="$("$cand" --version 2>/dev/null || true)"
      extracted="$(extract_pob2_version "$ver_out")"
      if [ -n "$extracted" ]; then
        printf '%s' "$extracted"
        return 0
      fi
    fi
  done
  return 0
}

handle_post_install_changelog() { # installed-bin prev-version
  local bin_path="$1" prev_ver="$2" new_ver_out new_ver notes
  [ -n "$bin_path" ] && [ -x "$bin_path" ] || return 0
  new_ver_out="$("$bin_path" --version 2>/dev/null || true)"
  new_ver="$(extract_pob2_version "$new_ver_out")"
  if [ -n "$prev_ver" ] && [ -n "$new_ver" ] && [ "$prev_ver" != "$new_ver" ]; then
    notes="$("$bin_path" changelog --since "$prev_ver" --announced-only --mark-seen 2>/dev/null || true)"
  elif [ -z "$prev_ver" ]; then
    # Fresh install: nothing to diff against, so show the newest announced note once.
    notes="$("$bin_path" changelog --announced-only --mark-seen 2>/dev/null || true)"
  else
    "$bin_path" changelog --mark-seen >/dev/null 2>&1 || true
    return 0
  fi
  case "$notes" in
    *"--- BEGIN USER RELEASE NOTES ---"*)
      printf '\n%s\n' "$notes"
      ;;
  esac
}

sync_post_install_skills() { # installed-bin
  local b="$1" out rc=0
  [ -x "$b" ] || return 0
  if command -v timeout >/dev/null 2>&1; then
    out="$(timeout 15 "$b" setup --refresh-existing 2>/dev/null)" || rc=$?
  else
    out="$("$b" setup --refresh-existing 2>/dev/null)" || rc=$?
  fi
  [ "$rc" -eq 0 ] || { say "Warning: skill sync failed (exit $rc)."; return 0; }
  case "$out" in "" | *"No existing pob2 skill deployments found."*) return 0 ;; esac
  printf '%s\n' "$out"
}

# --- Ed25519 (RFC 8032, OpenSSL 3 or Node built-in crypto) ------------------------------------

OPENSSL_BIN=""

verify_openssl_with() { # openssl-bin key-b64 msg-file sig-b64
  local bin="$1" key_b64="$2" msg_file="$3" sig_b64="$4" d rc=0
  d="$(mktemp -d)"
  {
    printf '%s\n' '-----BEGIN PUBLIC KEY-----'
    { printf '\060\052\060\005\006\003\053\145\160\003\041\000'; printf '%s' "$key_b64" | "$bin" base64 -d -A; } | "$bin" base64 -A
    printf '\n%s\n' '-----END PUBLIC KEY-----'
  } >"$d/pub.pem" 2>/dev/null || rc=1
  printf '%s' "$sig_b64" | "$bin" base64 -d -A >"$d/sig" 2>/dev/null || rc=1
  if [ "$rc" -eq 0 ]; then
    "$bin" pkeyutl -verify -pubin -inkey "$d/pub.pem" -rawin -in "$msg_file" -sigfile "$d/sig" >/dev/null 2>&1 || rc=1
  fi
  rm -rf "$d"
  return "$rc"
}

verify_openssl() { # key-b64 msg-file sig-b64
  [ -n "$OPENSSL_BIN" ] || return 1
  verify_openssl_with "$OPENSSL_BIN" "$1" "$2" "$3"
}

verify_node() { # key-b64 msg-file sig-b64
  printf '%s\n%s\n' "$1" "$3" | node -e '
    const crypto = require("node:crypto");
    const fs = require("node:fs");
    try {
      const [keyB64, sigB64] = fs.readFileSync(0, "utf8").trim().split(/\r?\n/);
      const pk = Buffer.from(keyB64 || "", "base64");
      const msg = fs.readFileSync(process.argv[1]);
      const sig = Buffer.from(sigB64 || "", "base64");
      if (pk.length !== 32 || sig.length !== 64) process.exit(1);
      const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pk]);
      const key = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
      process.exit(crypto.verify(null, msg, key, sig) ? 0 : 1);
    } catch { process.exit(1); }
  ' -- "$2" >/dev/null 2>&1
}

# RFC 8032 section 7.1 TEST 1 (empty), TEST 2 (1-byte), TEST 3 (2-byte).
# OpenSSL 3.5+ rejects 0-byte `-in` files in `pkeyutl -rawin`, so `openssl` checks non-empty
# vectors (TEST 2..3; SHA256SUMS.txt is always non-empty) while `node` checks all 3.
RFC_KEYS=(11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo= PUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr0Zgw= /FHNjmIYoaONpH7QAjDwWAgW7RO6MwOsXeuRFUiQgCU=)
RFC_MSGS=('' '\162' '\257\202')
RFC_SIGS=(
  5VZDAMNgrHKQhuLMgG6CioSHfx645dl02HPgZSJJAVVfuIIVkKM7rMYeOXAc+bRr0lv18FlbviRlUUFDjnoQCw==
  kqAJqfDUyrhyDoILX2QlQKKye1QWUD+Ps3YiI+vbadoIWsHkPhWZbkWPNhPQ8R2MOHsurrQwKu6wDSkWErsMAA==
  YpHWV97sJAJIJ+acOr4BowzlSKKEdDpEXjaA19taw6wY/5tTjRbykK5n92CYTcZZSnwV6XFu0o3AJ77O6h7ECg==
)

backend_passes_rfc() { # backend
  local d i start=0 ok=0
  if [ "$1" = openssl ]; then start=1; fi
  d="$(mktemp -d)"
  for i in 0 1 2; do
    if [ "$i" -lt "$start" ]; then continue; fi
    # shellcheck disable=SC2059
    printf "${RFC_MSGS[i]}" >"$d/m"
    # shellcheck disable=SC2059
    printf "${RFC_MSGS[i]}x" >"$d/bad"
    "verify_$1" "${RFC_KEYS[i]}" "$d/m" "${RFC_SIGS[i]}" || ok=1
    if "verify_$1" "${RFC_KEYS[i]}" "$d/bad" "${RFC_SIGS[i]}"; then ok=1; fi
  done
  rm -rf "$d"
  return "$ok"
}

resolve_openssl_bin() {
  local cand
  for cand in "$(command -v openssl 2>/dev/null || true)" /opt/homebrew/opt/openssl@3/bin/openssl /usr/local/opt/openssl@3/bin/openssl; do
    if [ -n "$cand" ] && [ -x "$cand" ]; then
      OPENSSL_BIN="$cand"
      if backend_passes_rfc openssl; then
        return 0
      fi
    fi
  done
  OPENSSL_BIN=""
  return 1
}

# Chosen verifier backend, set by pick_backend. It must be assigned here and read from
# $BACKEND, never captured with $(pick_backend): a command substitution runs in a subshell,
# so OPENSSL_BIN (set by resolve_openssl_bin) would be lost and every signature check would
# fail with "not signed by a pob4agents2 release key".
BACKEND=""

pick_backend() {
  local candidates=() b
  BACKEND=""
  if [ -n "${POB2_VERIFY_WITH:-}" ]; then candidates=("$POB2_VERIFY_WITH"); else candidates=(openssl node); fi
  for b in "${candidates[@]}"; do
    case "$b" in
      openssl)
        if resolve_openssl_bin; then BACKEND=openssl; return 0; fi
        ;;
      node)
        command -v node >/dev/null 2>&1 || continue
        if backend_passes_rfc node; then BACKEND=node; return 0; fi
        ;;
      *) continue ;;
    esac
  done
  return 0
}

verify_sums_signature() { # sums-file sig-file backend
  local sig key
  sig="$(tr -d ' \r\n' <"$2")"
  for key in ${RELEASE_PUBLIC_KEYS[@]+"${RELEASE_PUBLIC_KEYS[@]}"}; do
    if "verify_$3" "$key" "$1" "$sig"; then return 0; fi
  done
  return 1
}

# --- Standalone SEA build ----------------------------------------------------------------------

platform_tag() {
  local os arch
  case "$(uname -s)" in Darwin) os=macos ;; Linux) os=linux ;; *) return 1 ;; esac
  case "$(uname -m)" in arm64 | aarch64) arch=arm64 ;; x86_64 | amd64) arch=x64 ;; *) return 1 ;; esac
  printf '%s-%s' "$os" "$arch"
}

platform_asset_name() { # version platform
  printf 'pob4agents2-%s-%s.tar.gz' "$1" "$2"
}

restore_previous_build() {
  rm -rf "$1"
  if [ -e "$1.old" ]; then mv "$1.old" "$1" || say "Could not restore the previous build; it is in $1.old."; fi
}

# Prints why a stage cannot be installed. An archive with sea-files.txt names every file it ships;
# one without (releases before the list) is held to the names they all have.
check_stage_layout() { # stage-dir
  local f
  if [ ! -f "$1/sea-files.txt" ]; then
    [ -x "$1/pob2" ] && [ -f "$1/cpu_worker.cjs" ] && [ -f "$1/assets/ssot/lua/headless_runner.lua" ] && [ -x "$1/runtime/bin/luajit" ] && [ -f "$1/runtime/bin/lua-utf8.so" ] && return 0
    echo "missing pob2, cpu_worker.cjs, assets/ssot/lua/headless_runner.lua, or bundled runtime/bin/{luajit,lua-utf8.so}."
    return 1
  fi
  [ -s "$1/sea-files.txt" ] || { echo "sea-files.txt is empty."; return 1; }
  while IFS= read -r f || [ -n "$f" ]; do
    case "/$f/" in
      *[\\:$'\r']* | *//* | */./* | */../*) echo "sea-files.txt entry '$f' is not a safe relative path."; return 1 ;;
    esac
    [ -f "$1/$f" ] || { echo "'$f' is listed in sea-files.txt but missing."; return 1; }
    [ "$f" != runtime/bin/luajit ] || [ -x "$1/$f" ] || { echo "$f is not executable."; return 1; }
  done <"$1/sea-files.txt" || { echo "cannot read sea-files.txt."; return 1; }
  [ -x "$1/pob2" ] || { echo "pob2 is missing or not executable."; return 1; }
}

install_build() { # archive
  local install_dir bin_dir stage link version why moved_link=0
  install_dir="${POB2_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pob4agents2/bin}"
  bin_dir="${POB2_BIN_DIR:-$HOME/.local/bin}"
  stage="${install_dir}.new"
  rm -rf "$stage"
  mkdir -p "$stage" "$bin_dir" || return 2
  tar -xzf "$1" -C "$stage" || { rm -rf "$stage"; return 2; }
  if ! why="$(check_stage_layout "$stage")"; then
    rm -rf "$stage"
    die "Invalid SEA archive layout: $why"
  fi
  if ! "$stage/pob2" --version >/dev/null 2>&1; then
    rm -rf "$stage"
    return 1
  fi
  if [ -x "$install_dir/pob2" ]; then
    "$install_dir/pob2" stop >/dev/null 2>&1 || true
  fi
  rm -rf "${install_dir}.old"
  if [ -e "$install_dir" ] && ! mv "$install_dir" "${install_dir}.old"; then
    rm -rf "$stage"
    return 2
  fi
  if ! mv "$stage" "$install_dir"; then
    rm -rf "$stage"
    restore_previous_build "$install_dir"
    return 2
  fi

  link="$bin_dir/pob2"
  if [ -e "$link" ] && [ ! -L "$link" ]; then
    mv "$link" "$link.old" || { restore_previous_build "$install_dir"; return 2; }
    moved_link=1
    say "Moved the previous $link to $link.old."
  fi
  if ! ln -sfn "$install_dir/pob2" "$link" || ! version="$("$link" --version 2>/dev/null)"; then
    if [ "$moved_link" -eq 1 ]; then
      rm -f "$link"
      mv "$link.old" "$link" || say "Could not restore the previous $link; it is in $link.old."
    fi
    restore_previous_build "$install_dir"
    return 2
  fi
  rm -rf "${install_dir}.old"
  say "Installed $version to $install_dir"
  case ":$PATH:" in
    *":$bin_dir:"*) ;;
    *) say "Add $bin_dir to PATH, e.g.: echo 'export PATH=\"$bin_dir:\$PATH\"' >> ~/.profile" ;;
  esac
  local found
  found="$(command -v pob2 2>/dev/null || true)"
  if [ -n "$found" ] && [ "$found" != "$link" ]; then
    say "Note: \`pob2\` currently resolves to $found, ahead of $link in PATH."
  fi
}

# A signature from any listed key verifies, and one from no listed key does not, as during a
# key rotation. Uses only the non-empty RFC vectors, which every backend can check.
backend_passes_multikey() { # backend
  local d i ok=0
  d="$(mktemp -d)"
  for i in 1 2; do
    # shellcheck disable=SC2059
    printf "${RFC_MSGS[i]}" >"$d/m$i"
    printf '%s\n' "${RFC_SIGS[i]}" >"$d/s$i"
  done
  (
    RELEASE_PUBLIC_KEYS=("${RFC_KEYS[1]}" "${RFC_KEYS[2]}")
    verify_sums_signature "$d/m1" "$d/s1" "$1" || exit 1
    verify_sums_signature "$d/m2" "$d/s2" "$1" || exit 1
    RELEASE_PUBLIC_KEYS=("${RFC_KEYS[0]}" "${RFC_KEYS[2]}")
    if verify_sums_signature "$d/m1" "$d/s1" "$1"; then exit 1; fi
  ) || ok=1
  rm -rf "$d"
  return "$ok"
}

# check_stage_layout on stub stages; the subshell always removes its temp dir.
self_test_layout() (
  s="$(mktemp -d)"
  trap 'rm -rf "$s"' EXIT
  mkdir -p "$s/assets/ssot/lua" "$s/runtime/bin"
  for f in pob2 cpu_worker.cjs assets/ssot/lua/headless_runner.lua runtime/bin/luajit runtime/bin/lua-utf8.so; do : >"$s/$f"; done
  chmod +x "$s/pob2" "$s/runtime/bin/luajit"
  check_stage_layout "$s" >/dev/null || die "Layout self-test: fixed names refused."
  rm "$s/cpu_worker.cjs"
  printf '%s\n' pob2 runtime/bin/luajit sea-files.txt >"$s/sea-files.txt"
  check_stage_layout "$s" >/dev/null || die "Layout self-test: complete list refused."
  chmod -x "$s/pob2"
  if check_stage_layout "$s" >/dev/null; then die "Layout self-test: non-executable pob2 accepted."; fi
  chmod +x "$s/pob2"; chmod -x "$s/runtime/bin/luajit"
  if check_stage_layout "$s" >/dev/null; then die "Layout self-test: non-executable listed luajit accepted."; fi
  printf '%s\n' pob2 sea-files.txt >"$s/sea-files.txt"
  check_stage_layout "$s" >/dev/null || die "Layout self-test: unlisted luajit required."
  if [ "$(id -u)" -ne 0 ]; then # root reads a mode-000 file
    chmod 000 "$s/sea-files.txt"
    if check_stage_layout "$s" >/dev/null 2>&1; then die "Layout self-test: unreadable list accepted."; fi
    rm -f "$s/sea-files.txt"
  fi
  chmod +x "$s/runtime/bin/luajit"
  printf 'pob2\ncpu_worker.cjs\n' >"$s/sea-files.txt"
  if check_stage_layout "$s" >/dev/null; then die "Layout self-test: missing listed file accepted."; fi
  for f in "../${s##*/}/pob2" /pob2 ./pob2 'a\b' C:/pob2 '' $'pob2\r'; do
    printf 'pob2\n%s\n' "$f" >"$s/sea-files.txt"
    case "$(check_stage_layout "$s")" in *"not a safe"*) ;; *) die "Layout self-test: unsafe entry '$f' accepted." ;; esac
  done
  : >"$s/sea-files.txt"
  if check_stage_layout "$s" >/dev/null; then die "Layout self-test: empty list accepted."; fi
  rm "$s/sea-files.txt"
  if check_stage_layout "$s" >/dev/null; then die "Layout self-test: missing fixed name accepted."; fi
)

# fetch's GitCode 403 wait with curl and sleep stubbed: the Nth curl call answers the Nth code
# in $d/codes (the last one repeats), printing it only for -w '%{http_code}'; on a 4xx it exits
# $fail_rc (22 as curl --fail, or 0 as macOS curl 8.14 with --retry) after curl's error line.
self_test_gitcode_wait() (
  d="$(mktemp -d)"
  trap 'rm -rf "$d"' EXIT
  curl() {
    local code a w=""
    for a in "$@"; do [ "$a" != '%{http_code}' ] || w=1; done
    code="$(sed -n "$(($(wc -l <"$d/calls") + 1))p" "$d/codes")"
    [ -n "$code" ] || code="$(tail -n 1 "$d/codes")"
    echo "$code" >>"$d/calls"
    [ -z "$w" ] || printf '%s' "$code"
    if { [ "$code" -ge 200 ] && [ "$code" -lt 400 ]; } || [ "$fail_rc" = 0 ]; then return 0; fi
    echo "curl: (22) The requested URL returned error: $code" >&2
    return "$fail_rc"
  }
  sleep() { echo "$1" >>"$d/sleeps"; }
  check_fetch() { # codes url fetch-status sleeps calls [curl-4xx-status]
    local rc=0
    fail_rc="${6:-22}"
    printf '%s\n' "$1" | tr ' ' '\n' >"$d/codes"
    : >"$d/calls"
    : >"$d/sleeps"
    fetch "$2" "$d/out" 2>"$d/err" || rc=$?
    [ "$rc" = "$3" ] && [ "$(($(wc -l <"$d/sleeps")))" = "$4" ] && [ "$(($(wc -l <"$d/calls")))" = "$5" ]
  }
  gc="https://raw.gitcode.com/$GITCODE_REPO/raw/main/bucket/pob2.json?t=1"
  gh="https://github.com/$REPO/releases/download/v/SHA256SUMS.txt"
  gcr="https://gitcode.com/$GITCODE_REPO/releases/download/v/SHA256SUMS.txt"
  check_fetch "403 403 200" "$gc" 0 2 3 || die "GitCode wait self-test: a GitCode 403 was not waited out."
  [ "$(grep -c . "$d/err")" = 2 ] && [ "$(grep -c '^\[pob2-install\] GitCode is still preparing' "$d/err")" = 2 ] ||
    die "GitCode wait self-test: a wait printed more than its one progress line."
  grep -qF "[pob2-install] GitCode is still preparing bucket/pob2.json (HTTP 403); retrying in 20 s (0:20 of up to 8:00). Ctrl-C stops; POB2_SOURCE=github avoids it." "$d/err" ||
    die "GitCode wait self-test: progress line missing."
  check_fetch 403 "$gh" 22 0 1 || die "GitCode wait self-test: a GitHub 403 was retried."
  grep -qF "curl: (22)" "$d/err" || die "GitCode wait self-test: curl's error was not shown on a failure."
  check_fetch 404 "$gc" 22 0 1 || die "GitCode wait self-test: a GitCode 404 was retried."
  check_fetch 403 "$gcr" 22 24 25 || die "GitCode wait self-test: the budget did not end the wait."
  grep -qF "GitCode still refuses v/SHA256SUMS.txt (HTTP 403) after 8:00;" "$d/err" || die "GitCode wait self-test: give-up line missing."
  [ "$(grep -c '^curl: (22)' "$d/err")" = 1 ] || die "GitCode wait self-test: curl's error should show once, at the end."
  # macOS curl 8.14 with --retry exits 0 on a 4xx: only %{http_code} tells.
  check_fetch "403 403 200" "$gc" 0 2 3 0 || die "GitCode wait self-test: a GitCode 403 was not waited out (macOS curl)."
  check_fetch 403 "$gcr" 22 24 25 0 || die "GitCode wait self-test: the budget did not fail the fetch (macOS curl)."
  check_fetch 404 "$gh" 22 0 1 0 || die "Fetch self-test: a GitHub 404 passed as a download (macOS curl)."
  check_fetch 000 "$gh" 22 0 1 0 || die "Fetch self-test: no answer passed as a download (macOS curl)."
  check_fetch 200 "$gh" 0 0 1 0 || die "Fetch self-test: a 200 failed."
)

self_test() {
  local b found=0 d
  [ "${#RELEASE_PUBLIC_KEYS[@]}" -eq 2 ] || die "Release key self-test: expected 2 keys in RELEASE_PUBLIC_KEYS."
  for b in openssl node; do
    if [ -n "${POB2_VERIFY_WITH:-}" ] && [ "$b" != "$POB2_VERIFY_WITH" ]; then continue; fi
    if [ "$b" = openssl ]; then
      if resolve_openssl_bin; then
        backend_passes_multikey openssl || die "openssl: multi-key rotation self-test failed."
        say "openssl ($OPENSSL_BIN): RFC 8032 vectors + multi-key rotation pass"
        found=1
      else
        say "openssl: not installed or lacks Ed25519 (-rawin)"
      fi
    elif [ "$b" = node ]; then
      if ! command -v node >/dev/null 2>&1; then
        say "node: not installed"
      elif backend_passes_rfc node; then
        backend_passes_multikey node || die "node: multi-key rotation self-test failed."
        say "node: RFC 8032 vectors + multi-key rotation pass"
        found=1
      else
        say "node: cannot verify Ed25519"
      fi
    fi
  done
  [ "$found" -eq 1 ] || die "No Ed25519 verifier on this machine (install OpenSSL 3 or Node.js)."
  [ "$(github_url "https://github.com/a/b" "https://mirror.example///")" = "https://mirror.example/https://github.com/a/b" ] ||
    die "Mirror self-test: github.com rewrite failed."
  [ "$(github_url "https://raw.githubusercontent.com/a/b" "https://mirror.example/")" = "https://mirror.example/https://raw.githubusercontent.com/a/b" ] ||
    die "Mirror self-test: raw.githubusercontent.com rewrite failed."
  [ "$(github_url "https://example.com/file.tar.gz" "https://mirror.example")" = "https://example.com/file.tar.gz" ] ||
    die "Mirror self-test: non-GitHub URL was unexpectedly rewritten."
  if (resolve_mirror_prefix "ftp://mirror.example" >/dev/null 2>&1); then
    die "Mirror self-test: invalid non-http(s) prefix was accepted."
  fi
  [ "$(resolve_release_source "GitCode")" = "gitcode" ] || die "Source self-test: gitcode normalization failed."
  local gc_manifest gh_manifest
  gc_manifest="$(channel_manifest_url gitcode)"
  case "$gc_manifest" in
    "https://raw.gitcode.com/$GITCODE_REPO/raw/main/bucket/pob2.json?t="[0-9]*) ;;
    *) die "Source self-test: gitcode manifest URL missing cache-bust query ($gc_manifest)." ;;
  esac
  [ "$(github_url "$gc_manifest" "https://mirror.example")" = "$gc_manifest" ] ||
    die "Source self-test: gitcode manifest URL was unexpectedly rewritten."
  gh_manifest="$(channel_manifest_url github)"
  [ "$gh_manifest" = "https://raw.githubusercontent.com/$REPO/main/bucket/pob2.json" ] ||
    die "Source self-test: github manifest URL mismatch."
  [ "$(release_base_url gitcode poe2-v0.1.0)" = "https://gitcode.com/$GITCODE_REPO/releases/download/poe2-v0.1.0" ] ||
    die "Source self-test: gitcode release base URL mismatch."
  if (resolve_release_source "gitlab" >/dev/null 2>&1); then
    die "Source self-test: invalid POB2_SOURCE was accepted."
  fi
  [ "$(platform_asset_name "0.1.0" "linux-x64")" = "pob4agents2-0.1.0-linux-x64.tar.gz" ] ||
    die "Asset self-test: linux-x64 archive name mismatch."
  [ "$(platform_asset_name "0.1.0" "macos-arm64")" = "pob4agents2-0.1.0-macos-arm64.tar.gz" ] ||
    die "Asset self-test: macos-arm64 archive name mismatch."
  [ "$(extract_pob2_version "pob2 0.1.0 (poe2)")" = "0.1.0" ] || die "Version self-test: TS CLI format extraction failed."
  [ "$(extract_pob2_version "pob2 10.2.3-rc.1 (poe2)")" = "10.2.3-rc.1" ] || die "Version self-test: TS prerelease extraction failed."
  [ "$(extract_pob2_version "pob2, version 0.1.0")" = "0.1.0" ] || die "Version self-test: legacy version extraction failed."
  [ "$(extract_pob2_version "poe2-v0.2.0")" = "0.2.0" ] || die "Version self-test: poe2-v tag extraction failed."
  curl_args | grep -qx -- '--connect-timeout' || die "Timeout self-test: missing --connect-timeout in curl_args."
  curl_args | grep -qx -- '--max-time' || die "Timeout self-test: missing --max-time in curl_args."
  [ "$(curl_args "$ARCHIVE_MAX_TIME" | awk '/^--max-time$/ { getline; print; exit }')" = "$ARCHIVE_MAX_TIME" ] ||
    die "Timeout self-test: archive --max-time override failed."
  # The install path reads $BACKEND (and, for openssl, $OPENSSL_BIN) from this very shell.
  pick_backend
  [ -n "$BACKEND" ] || die "Backend self-test: pick_backend selected no verifier."
  if [ "$BACKEND" = openssl ] && [ -z "$OPENSSL_BIN" ]; then
    die "Backend self-test: openssl selected but OPENSSL_BIN is empty in this shell."
  fi
  d="$(mktemp -d)"
  printf '\162' >"$d/m"
  verify_"$BACKEND" "${RFC_KEYS[1]}" "$d/m" "${RFC_SIGS[1]}" ||
    die "Backend self-test: verify_$BACKEND rejected an RFC 8032 vector when called from this shell."
  cat >"$d/pob2-ok" <<'EOF'
#!/bin/sh
[ "$1" = "setup" ] && [ "$2" = "--refresh-existing" ] || exit 9
printf '%s\n' '### PoE2 Skill Sync (source: sea-embedded)'
printf '%s\n' '- Refreshed: test-dir (1 updated)'
EOF
  cat >"$d/pob2-empty" <<'EOF'
#!/bin/sh
printf '%s\n' 'No existing pob2 skill deployments found. Run `pob2 setup --global` to deploy.'
EOF
  cat >"$d/pob2-fail" <<'EOF'
#!/bin/sh
exit 1
EOF
  chmod +x "$d/pob2-ok" "$d/pob2-empty" "$d/pob2-fail"
  local sync_ok sync_empty sync_fail sync_missing
  sync_ok="$(sync_post_install_skills "$d/pob2-ok")"
  case "$sync_ok" in
    *"### PoE2 Skill Sync"*) ;;
    *) rm -rf "$d"; die "SkillSync self-test: expected refreshed summary from sync_post_install_skills." ;;
  esac
  sync_empty="$(sync_post_install_skills "$d/pob2-empty")"
  [ -z "$sync_empty" ] || { rm -rf "$d"; die "SkillSync self-test: expected silent output when no skills deployed."; }
  sync_fail="$(sync_post_install_skills "$d/pob2-fail")"
  case "$sync_fail" in
    *"Warning: skill sync failed"*) ;;
    *) rm -rf "$d"; die "SkillSync self-test: expected non-fatal warning on non-zero exit." ;;
  esac
  sync_missing="$(sync_post_install_skills "$d/missing-pob2")"
  [ -z "$sync_missing" ] || { rm -rf "$d"; die "SkillSync self-test: expected silent no-op on missing binary."; }
  rm -rf "$d"
  self_test_layout
  self_test_gitcode_wait
  say "Ed25519 + mirror + source + pure-SEA + timeout + skill-sync + layout + GitCode-wait self-test passed."
}

main() {
  local cli_source=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --self-test) self_test; return ;;
      --source)
        [ "$#" -ge 2 ] || die "--source requires an argument (github or gitcode)."
        cli_source="$2"
        shift 2
        ;;
      --source=*)
        cli_source="${1#--source=}"
        shift
        ;;
      *) shift ;;
    esac
  done
  command -v curl >/dev/null 2>&1 || die "curl is required."
  command -v tar >/dev/null 2>&1 || die "tar is required."

  local source prev_version installed_bin tag version base plat name backend rc
  source="$(resolve_release_source "$cli_source")"
  prev_version="$(detect_existing_pob2_version)"

  plat="$(platform_tag)" || die "Unsupported platform ($(uname -s)/$(uname -m)). Pure-SEA releases support macos-arm64, macos-x64, linux-x64, and linux-arm64."

  # Before the first download, so a run stopped during a GitCode wait leaves nothing behind.
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  if [ -n "${POB2_VERSION:-}" ]; then
    case "$POB2_VERSION" in
      poe2-v*) tag="$POB2_VERSION" ;;
      v*) tag="poe2-$POB2_VERSION" ;;
      *) tag="poe2-v$POB2_VERSION" ;;
    esac
  else
    tag="$(latest_tag "$source" "$tmp")"
  fi
  [[ "$tag" =~ $TAG_PATTERN ]] || die "'$tag' is not a PoE2 release tag (expected poe2-vX.Y.Z); refusing to install."
  version="${tag#poe2-v}"
  say "Release: $tag (platform: $plat, source: $source)"

  pick_backend
  backend="$BACKEND"
  if [ -z "$backend" ]; then
    if [ -n "${POB2_GITHUB_MIRROR:-}" ] || [ "$source" = "gitcode" ]; then
      die "No Ed25519 verifier (OpenSSL 3 or Node.js) to check the release signature, and a mirror/GitCode source is set; refusing to install."
    fi
    if [ "${POB2_SKIP_SIGNATURE:-}" != 1 ]; then
      die "No Ed25519 verifier (OpenSSL 3 or Node.js) to check the release signature; refusing to install. On macOS run 'brew install openssl@3', then run this again. To install on HTTPS from GitHub and SHA-256 alone, set POB2_SKIP_SIGNATURE=1."
    fi
    say "WARNING: POB2_SKIP_SIGNATURE=1: the release signature of $tag is NOT checked; trusting HTTPS from GitHub and SHA-256 only."
  fi

  base="$(release_base_url "$source" "$tag")"

  fetch "$(github_url "$base/SHA256SUMS.txt")" "$tmp/SHA256SUMS.txt" "$METADATA_MAX_TIME" || die "Could not download SHA256SUMS.txt for $tag."
  if [ -n "$backend" ]; then
    fetch "$(github_url "$base/SHA256SUMS.txt.sig")" "$tmp/SHA256SUMS.txt.sig" "$METADATA_MAX_TIME" ||
      die "Could not download SHA256SUMS.txt.sig for $tag; refusing to install an unsigned PoE2 release."
    verify_sums_signature "$tmp/SHA256SUMS.txt" "$tmp/SHA256SUMS.txt.sig" "$backend" ||
      die "SHA256SUMS.txt of $tag is not signed by a pob4agents2 release key; refusing to install."
    say "Release signature verified (Ed25519, $backend)."
  fi

  sum_of() { awk -v n="$1" '$2 == n || $2 == "*" n { print $1; exit }' "$tmp/SHA256SUMS.txt"; }
  download_checked() {
    local want
    want="$(sum_of "$1")"
    [ -n "$want" ] || return 1
    fetch "$(github_url "$base/$1")" "$tmp/$1" "$ARCHIVE_MAX_TIME" || die "Could not download $1."
    [ "$(sha256_of "$tmp/$1")" = "$want" ] || die "$1 does not match SHA256SUMS.txt; refusing to install."
  }

  name="$(platform_asset_name "$version" "$plat")"
  download_checked "$name" || die "$tag does not publish a standalone SEA archive '$name' for $plat."
  say "Downloaded $name (SHA-256 verified)."

  rc=0
  install_build "$tmp/$name" || rc=$?
  if [ "$rc" -eq 1 ]; then
    die "The standalone SEA binary '$name' failed to execute on this machine (check OS architecture and glibc >= 2.28)."
  elif [ "$rc" -ne 0 ]; then
    die "Could not put the new build in place; the previous install was left as it was."
  fi

  installed_bin="${POB2_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pob4agents2/bin}/pob2"
  sync_post_install_skills "$installed_bin"
  say ""
  say "Next steps:"
  say "  1. First-time AI agent skill setup:       pob2 setup --global  (existing copies auto-refresh)"
  say "  2. Bootstrap the PoB2 slim engine once:   pob2 bootstrap   (uses POB2_GITHUB_MIRROR / --proxy if set)"
  say "  3. Verify with:                           pob2 about --json && pob2 status"
  handle_post_install_changelog "$installed_bin" "$prev_version"
}

main "$@"
