# pob4agents2 (p4a2, `pob2`, Path of Exile 2)

[简体中文](README.md) | **English**

Headless Path of Building 2 for AI agents, supporting PoE2 `0.5.5+`: passwordless CN WeGame share-link import, `pob2 craft` crafting odds & MDP routes, amulet instillation & rune/soul-core Pareto ranking, resistance cap+overcap fixing (never equalized), Spirit knapsack, and Instant Buyout (`securable`) Trade2 tooling.

`pob2` is built in pure TypeScript and ships as a standalone single-executable binary (Node SEA) across 5 platforms (Windows x64, macOS arm64/x64, Linux x64/arm64) — **no Python or Node.js installation is required** on the user machine (the legacy Python oracle and PyPI `pob4agents2` package are discontinued; end-user bundles never mix runtimes).

For Path of Exile 1, use `pob`: see the [repository home](../README_EN.md).

## 1. Install `pob2`

Every official install path verifies `SHA256SUMS.txt` and its Ed25519 signature (`SHA256SUMS.txt.sig`):

- **Windows x64 (install script)**:
  ```powershell
  irm https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install-poe2.ps1 | iex
  ```
- **Windows x64 (Scoop)**:
  ```powershell
  scoop bucket add pob https://github.com/Path-of-Agents/pob4agents
  scoop install pob2
  ```
- **macOS / Linux (arm64 & x64)**:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install-poe2.sh | bash
  ```

> [!TIP]
> **China Mainland Users: Use the Official GitCode Mirror First (`https://gitcode.com/exilemoulei/pob4agents`)**
> In mainland China, prefer installing and bootstrapping `pob2` directly from the official GitCode mirror (same Ed25519 `.sig` + `SHA256SUMS.txt` verification):
> - Windows: `$env:POB2_SOURCE="gitcode"; irm https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.ps1 | iex`, then run `pob2 bootstrap --source gitcode`
> - macOS / Linux: `POB2_SOURCE=gitcode curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | bash`, then run `pob2 bootstrap --source gitcode`
>
> **Do not judge GitHub Release archive speed by whether GitHub web pages or `raw` links load**: small manifests may return instantly while large Release archives still stall or time out; switching to GitCode usually takes only tens of seconds.
>
> Starting with **`poe2-v0.1.3+`**, every `poe2-v*` release mirrors two slim archives to GitCode Releases — `pob2-engine.zip` (~5.0 MB, headless PoB2 engine) and `pob2-zh-pack.zip` (~4.3 MB, PobTools-zh bridge & localization) — enabling zero-GitHub engine bootstrap and updates. **Release boundary**: `poe2-v0.1.2` does **not** include those two archives yet; on `0.1.2`, if direct GitHub engine downloads fail, use `--proxy` / `POB2_PROXY`, `--mirror` / `POB2_GITHUB_MIRROR`, or `--from-dir`.
>
> For proxies or GitHub reverse-proxy prefixes, set `POB2_PROXY` (e.g. `http://127.0.0.1:7890`) or `POB2_GITHUB_MIRROR` (never put the GitCode repository homepage URL into `POB2_GITHUB_MIRROR`).

**Windows restricted client sandboxes (e.g. DSH)**: if `irm` or `curl` fails even against GitCode with a receive error or `SEC_E_NO_CREDENTIALS (0x8009030e)`, the sandbox is blocking Windows Schannel TLS credentials and changing `POB2_RUNTIME_DIR` will not help — switch the client to full permissions, or complete the one-line install in a normal system PowerShell window before returning to the client.

## 2. Bootstrap the Engine & Install the Skill

Run these three commands once after installing:

```bash
pob2 bootstrap
pob2 setup --global
pob2 status
```

Zero-GitHub direct GitCode commands (available from **`poe2-v0.1.3+`**):

```bash
pob2 bootstrap --source gitcode       # or POB2_SOURCE=gitcode pob2 bootstrap
pob2 update --source gitcode          # update engine from GitCode dual archives
pob2 update --check --source gitcode  # check for updates only
```

Optionally pin a specific release tag with `POB2_RELEASE_TAG=poe2-vX.Y.Z`.

For Runic Ward calculations on the preview engine, save your build, run `pob2 stop`, then `pob2 bootstrap --source github --engine-ref df551300d039b920fb5306e5d1aa77bf4a2a6afb` and reload the build. To return to the stable engine, repeat with `--engine-ref master`. The preview is an upstream development snapshot. The engine stays on that `--engine-ref` until a later `pob2 update` without `--engine-ref` returns it to stable; pass the same `--source github --engine-ref <commit>` when updating to remain on the snapshot.

- **Engine & updates**: `pob2 bootstrap` fetches the slim headless PoB2 calculation engine (honors `--source gitcode`, `--proxy`, `--mirror <url>` / `POB2_GITHUB_MIRROR`, offline `--from-dir "<local-path>"`, and `--target-dir <dir>` for the install directory). If your default app-data folder is blocked by a sandbox or antivirus, point `POB2_RUNTIME_DIR` to a writable workspace directory. **An offline seed needs both archives merged**: extract `pob2-engine.zip` and `pob2-zh-pack.zip` into the **same directory**, which must contain both `PoE2/` and `Data/bridge` (only `PoE2/` means the localization bridge is missing, only `Data/bridge` means the engine is; either way the seed aborts with `Offline PoE2 seed directory is invalid or incomplete`), then run `pob2 bootstrap --from-dir <that-directory>`. A POSIX (Linux / macOS) seed also needs `bin/luajit` (i.e. `<that-directory>/bin/luajit`); a SEA install picks it up from `runtime/bin/luajit` next to the binary, so it rarely needs staging by hand. `pob2 update` applies incremental engine updates; `pob2 update --check --cli` only checks whether the `pob2` CLI itself has a newer release (reads `bucket/pob2.json`, never touches the engine or starts a daemon; with `--json` it returns `cli: {current, latest, upToDate, releasesUrl}`, with `latest`/`upToDate` set to `null` offline or on read failure).
- **Weak-network & mirror tuning**:
  - `pob2 bootstrap --mirror <mirror_url>` (or `POB2_GITHUB_MIRROR`) automatically probes direct `raw.githubusercontent.com` reachability by default: when direct access works, raw engine files bypass the public mirror to prevent HTTP 429 rate limits. Set `POB2_RAW_DIRECT=0` to disable this probe.
  - `POB2_DOWNLOAD_CONCURRENCY=<1..16>` sets download worker concurrency (default `12`). On HTTP 429 it honors `Retry-After` / exponential backoff and throttles concurrency down automatically; interrupted downloads resume by SHA-1 from `.staging`, and large archives use a 25s idle read timeout.
- **Install Skill**: `pob2 setup --global` deploys the bundled [`skill/`](skill) (`SKILL.md` and `references/`) into your agent's global skills directories (existing edited copies are backed up as `.bak`). After first install or `PATH` changes, **fully quit and restart your client (such as DeepSeek Harness or your terminal), then open a new chat window** so both the CLI and Skill take effect:

| Client | Target Directory |
| :--- | :--- |
| Claude Code | `~/.claude/skills/pob2` |
| Codex / Antigravity / OpenCode / Generic | `~/.agents/skills/pob2` |
| DeepSeek Harness (DSH) | `~/.dsh/skills/pob2` |

Run `pob2 setup` for the current workspace only, or `pob2 setup --all` for both workspace and home.

## 3. First Commands

```bash
pob2 load <pobb.in / poe.ninja / WeGame link, or @file / --clipboard>
pob2 diagnose
pob2 summary
pob2 ground --verify             # verify offline mechanics cards (exits 0 with no build loaded when needs_review=0)
pob2 ground --verify --strict    # strict mode: exits 1 when unprobed entries or conflicts remain
pob2 lang en                     # en / zh-CN / zh-TW
pob2 --help
```

Trade2 queries are read-only and hard-locked to Instant Buyout (`securable`). Session cookies come only from `POB2_POESESSID` (intl/tw) or `POB2_CN_POESESSID` (cn) — never pass them on the command line.

In `pob2 summary` / `pob2 diagnose` output, `versionStamp.pob2Version` is the engine's own version while `versionStamp.targetGamePatch` is the patch that engine simulates — they are not the same thing. When a build sits off that target (for example a `1.0` passive tree on an engine still simulating `0.5.5`), the human-readable text ends with one extra `[待复核] <reviewReason>` line, taken from the very same `versionStamp` that `--json` returns; `0_5` builds print exactly what they printed before.

## Docs & License

- Documentation index (architecture, full command reference, Trade2 guide, unverified mechanics quarantine): [`docs/README.md`](docs/README.md)
- Contributor rules & TypeScript guide: [`AGENTS.md`](AGENTS.md), [`docs/ts-contributor-guide.md`](docs/ts-contributor-guide.md)
- Release history: [`CHANGELOG.md`](CHANGELOG.md)
- License: **`GPL-3.0-only`** — full text in [`LICENSE`](LICENSE), upstream credits and third-party notices in [`ATTRIBUTION.md`](ATTRIBUTION.md).
