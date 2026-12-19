# pob4agents2 (p4a2, `pob2`, Path of Exile 2 — 1.0)

[简体中文](README.md) | **English**

Headless Path of Building 2 built for AI agents. The live 1.0 baseline targets **Path of Exile 2 `1.0` (*Conquerors of Wraeclast*)**, shipping official PoB2 **`v0.26.0`** (`3d6df1a6`, native `TreeData/1_0`) and **`PobTools-zh v1.8.17 / data-30`** localization bridges.

You do not need to install Python or Node.js or run commands by hand. Drop a character or build link into your AI chat and your agent calculates real DPS, EHP, Spirit, and gear affixes through the local PoB2 engine, then recommends concrete tree upgrades, crafting routes, and Instant Buyout (`securable`) trade options.

`pob2` is built in pure TypeScript and ships as a standalone single-executable binary (Node SEA) across 5 platforms (Windows x64, macOS arm64/x64, Linux x64/arm64) — **no Python or Node.js installation is required** on the user machine (the legacy Python oracle and PyPI `pob4agents2` package are discontinued; end-user bundles never mix runtimes).

For Path of Exile 1, use `pob`: see the [repository home](../README_EN.md).

---

## Quick Start (3 Steps)

1. **Ask your agent to install it** (mainland China users can install straight from the official GitCode mirror in tens of seconds without a proxy):
   > Install the Path of Exile 2 CLI (`pob2`) from Path-of-Agents/pob4agents, bootstrap the engine, and set up the Skill for me.
2. **Fully quit and restart your AI client**, then open a fresh chat window so both the CLI and Skill take effect.
3. **Share your character or build**:
   - **CN realm**: paste a passwordless WeGame share link directly (full `1.0` hidden quest passive hash support, no login or cookies required).
   - **Global / TW realms**: paste a `pobb.in`, `poe.ninja`, or `poe2db.tw` link; if you only have a raw PoB2 export code, save it to a `.txt` / `.xml` file and pass the path instead of pasting the whole block into chat.

---

## What It Covers (`1.0` Ready)

| What you need | What `pob2` calculates |
| :--- | :--- |
| **`1.0` classes & full 6-Act campaign** | All **10 classes / 27 ascendancies** — adding **The Duelist** (**The Knight** / **The Master at Arms**, with 3rd Weapon Set support) and **The Shadow** (**The Assassin** / **The Infiltrator**) — plus the full 6-Act campaign, split shields (**Tower Shields**, **Crest Shields**, **Targes** granting Parry, plus **Bucklers**), and new `1.0` bases. |
| **Passive planning & sharing** | `pob2 tree plan` runs one-stop `1.0` passive pruning, wheel ROI, and 63-socket jewel checks (`-30%` jewel radius); supports 3 Weapon Sets (`pob2 tree weapon-set clear`) and one-command `poe2db.tw` share exports (`pob2 export --share poe2db`). |
| **Honest audits & red-text gating** | All 65 offline mechanics fact cards (`pob2 ground --verify`) are verified against `1.0.0` & PoB2 `v0.26.0` (4s Poison, 5s Ignite, `-30%` Exposure, 5,000 Sorcery Ward cap, `CalcTriggers.lua` Meta-Gem trigger modeling), while transparently flagging unmodeled mechanics (`Embrace the Night` / `Nightguard`, `Verglas`, `Verisium Manifestations`). |
| **Crafting odds & buy-vs-craft** | `pob2 craft plan-v2` / `next-v2` apply `1.0` crafting rules (50% hard item quality cap, Fractured `Essence of the Breach`, Fracturing Orb `>=4` fracturable mods with Desecrated non-fracturable, Wand/Staff/Focus `+Spell` and Sceptre `+Minion` gem-level prefixes, Wand/Staff/Focus `more` damage prefixes) alongside live `securable` Trade2 quotes. |
| **Defences, Spirit, 6 Charms & Atlas** | Cap + overcap resistance fixing (never equalized), Spirit knapsack with all 9 reworked *Rite of the Passage* Spirit buffs, up to 6 Charm slots, 75-point recreated Core Atlas Tree / 3-point Pinnacles, Tablet plans, `<=50`-char Waystone regexes, and Sekhema Relic boards. |

---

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
> - macOS / Linux: `curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | POB2_SOURCE=gitcode bash`, then run `pob2 bootstrap --source gitcode`
>
> **Do not judge GitHub Release archive speed by whether GitHub web pages or `raw` links load**: small manifests may return instantly while large Release archives still stall or time out; switching to GitCode usually takes only tens of seconds.
>
> Every `poe2-v*` release mirrors two slim archives to GitCode Releases — `pob2-engine.zip` (headless PoB2 `v0.26.0` engine) and `pob2-zh-pack.zip` (`PobTools-zh v1.8.17 / data-30` bridge & localization) — enabling zero-GitHub engine bootstrap and updates.
>
> For proxies or GitHub reverse-proxy prefixes, set `POB2_PROXY` (e.g. `http://127.0.0.1:7890`) or `POB2_GITHUB_MIRROR` (never put the GitCode repository homepage URL into `POB2_GITHUB_MIRROR`).

**Windows restricted client sandboxes (e.g. DSH)**: if `irm` or `curl` fails even against GitCode with a receive error or `SEC_E_NO_CREDENTIALS (0x8009030e)`, the sandbox is blocking Windows Schannel TLS credentials and changing `POB2_RUNTIME_DIR` will not help — switch the client to full permissions, or complete the one-line install in a normal system PowerShell window before returning to the client.

**macOS manual browser downloads (Gatekeeper)**: prefer the `install-poe2.sh` one-line installer above (`curl` does not attach a quarantine flag, so Gatekeeper will not block it). Only if you manually downloaded and extracted `pob4agents2-<version>-macos-arm64.tar.gz` (or `x64`) in a browser and hit macOS's "cannot be verified / is damaged" prompt, clear quarantine recursively on the whole extracted directory (the tarball unpacks `pob2` and bundled `runtime/bin/{luajit,lua-utf8.so}` flat at its root, so run `-dr` on the directory rather than `pob2` alone):

```bash
xattr -dr com.apple.quarantine <extracted-dir>
# Example: xattr -dr com.apple.quarantine ~/Downloads/pob4agents2-<version>-macos-arm64
```

---

## 2. Bootstrap the Engine & Install the Skill

Run these three commands once after installing:

```bash
pob2 bootstrap          # In mainland China, use: pob2 bootstrap --source gitcode
pob2 setup --global
pob2 status
```

Zero-GitHub direct GitCode commands:

```bash
pob2 bootstrap --source gitcode       # or POB2_SOURCE=gitcode pob2 bootstrap
pob2 update --source gitcode          # update engine & localization from GitCode dual archives
pob2 update --check --source gitcode  # check for updates only
```

Optionally pin a specific release tag with `POB2_RELEASE_TAG=poe2-vX.Y.Z`, or test an upstream engine branch/commit after `pob2 stop` with `pob2 bootstrap --source github --engine-ref <ref>` (run `pob2 update` without `--engine-ref` to return to the default stable release pin).

- **Engine & updates**: `pob2 bootstrap` fetches the slim headless PoB2 `v0.26.0` engine and `PobTools-zh v1.8.17 / data-30` localization bridge (honors `--source gitcode`, `--proxy`, `--mirror <url>` / `POB2_GITHUB_MIRROR`, offline `--from-dir "<local-path>"`, and `--target-dir <dir>` for the install directory). If your default app-data folder is blocked by a sandbox or antivirus, point `POB2_RUNTIME_DIR` to a writable workspace directory. **An offline seed needs both archives merged**: extract `pob2-engine.zip` and `pob2-zh-pack.zip` into the **same directory**, which must contain both `PoE2/` and `Data/bridge` (missing either aborts with `Offline PoE2 seed directory is invalid or incomplete`), then run `pob2 bootstrap --from-dir <that-directory>`. A POSIX (Linux / macOS) seed also needs `bin/luajit`, which a SEA install picks up automatically from `runtime/bin/luajit` next to the binary. `pob2 update` applies incremental engine and localization updates; `pob2 update --check --cli` only checks whether the `pob2` CLI itself has a newer release (reads `bucket/pob2.json`, never touches the engine or starts a daemon).
- **Weak-network & mirror tuning**:
  - `pob2 bootstrap --mirror <mirror_url>` (or `POB2_GITHUB_MIRROR`) automatically probes direct `raw.githubusercontent.com` reachability by default: when direct access works, raw engine files bypass the public mirror to prevent HTTP 429 rate limits. Set `POB2_RAW_DIRECT=0` to disable this probe.
  - `POB2_DOWNLOAD_CONCURRENCY=<1..16>` sets download worker concurrency (default `12`). On HTTP 429 it honors `Retry-After` / exponential backoff and throttles concurrency down automatically; interrupted downloads resume by SHA-1 from `.staging`, and large archives use a 25s idle read timeout.
- **Install Skill**: `pob2 setup --global` deploys the bundled [`skill/`](skill) (`SKILL.md` and `references/`) into your agent's global skills directories (a copy you edited is backed up under the runtime folder's `backups/skills/` first, not beside the skill). After first install or `PATH` changes, **fully quit and restart your client (such as DeepSeek Harness or your terminal), then open a new chat window** so both the CLI and Skill take effect:

| Client | Target Directory |
| :--- | :--- |
| Claude Code | `~/.claude/skills/pob2` |
| Codex / Antigravity / OpenCode / Generic | `~/.agents/skills/pob2` |
| DeepSeek Harness (DSH) | `~/.dsh/skills/pob2` |

`pob2 setup --global` is recommended on first install (use `pob2 setup` for the current workspace only, or `pob2 setup --all` for both). Afterwards, upgrading via `install-poe2.ps1` / `install-poe2.sh`, Scoop (`scoop update pob2`), `pob2 update`, or the human-mode startup drift check automatically refreshes already-installed global Skill copies (`~/.agents`, `~/.claude`, `~/.dsh`, `~/.pi/agent`, `~/.codex`, `~/.gemini/antigravity`) while skipping symlinks and source checkouts and never creating folders for unused clients.

---

## 3. First Commands

```bash
pob2 load <pobb.in / poe.ninja / poe2db.tw / WeGame link, or @file / --clipboard>
pob2 diagnose
pob2 summary
pob2 items --squire              # inspect Knight Summon Squire 6-slot gear & off-hand AI advisory
pob2 tree plan                   # one-stop 1.0 passive plan (prune, wheel ROI, 63 jewel sockets)
pob2 export --share poe2db       # export poe2db.tw share link (optional --drop-weapon-set 1|2|3)
pob2 craft plan-v2 --base "Gemini Bow" --ilvl 82 --want "T1 Physical Damage"
pob2 ground --verify             # verify all 65 1.0 offline mechanics cards (exits 0 when needs_review=0)
pob2 ground --verify --strict    # strict mode: exits 1 when unprobed entries or conflicts remain
pob2 lang en                     # en / zh-CN / zh-TW
pob2 --help
```

Trade2 queries are read-only and hard-locked to Instant Buyout (`securable`). Session cookies come only from `POB2_POESESSID` (intl/tw) or `POB2_CN_POESESSID` (cn) — never pass them on the command line.

In `pob2 summary` / `pob2 diagnose` output, `versionStamp.pob2Version` is the engine's own version (e.g. `0.26.0`) while `versionStamp.targetGamePatch` is the game patch that engine simulates (e.g. `1.0`). When a loaded build's tree version differs from the installed engine's target patch, the human-readable output appends one `[待复核] <reviewReason>` line sourced from the same `versionStamp` returned by `--json`.

---

## 4. PoE2 Mechanics Cookbook

PoB2 cannot keep up with every live `1.0` interaction immediately, so we publish in-game verified discrepancies and unmodeled mechanics in the public library: **[https://cookbook.moulei.win](https://cookbook.moulei.win)**.

- **Browse without signing in**: check known PoB2 calculation gaps, reproduction steps, and verified patches directly in your browser. `pob2` also ships an offline snapshot for `pob2 ground` and `pob2 diagnose` with zero external HTTP calls.
- **Submit new findings**: if you confirm a PoB2 miscalculation or unmodeled `1.0` mechanic in-game, submit it straight on the website — or share your test steps in chat and let your agent run `pob2 cookbook draft` to validate locally and generate a pre-filled confirmation link.

---

## Docs & License

- Documentation index (architecture, full command reference, Trade2 guide, unverified mechanics quarantine): [`docs/README.md`](docs/README.md)
- Contributor rules & TypeScript guide: [`AGENTS.md`](AGENTS.md), [`docs/ts-contributor-guide.md`](docs/ts-contributor-guide.md)
- Release history: [`CHANGELOG.md`](CHANGELOG.md)
- License: **`GPL-3.0-only`** — full text in [`LICENSE`](LICENSE), upstream credits and third-party notices in [`ATTRIBUTION.md`](ATTRIBUTION.md).
