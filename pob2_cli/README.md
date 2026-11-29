# pob24agents (`pob2`) — Path of Exile 2 Headless PoB2 CLI

Self-contained headless Path of Building (PoE2 `0.5.5+`) CLI, daemon, and crafting solver (`GPL-3.0-only`).

## Install & Bootstrap

### Standard (Direct GitHub)

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/exilemoulei/pob4agents/main/install-poe2.ps1 | iex
pob2 bootstrap
```

macOS / Linux (bash):

```bash
curl -fsSL https://raw.githubusercontent.com/exilemoulei/pob4agents/main/install-poe2.sh | bash
pob2 bootstrap
```

### Mainland China Official Mirror (GitCode) + Bootstrap Acceleration (No Proxy)

Official mirror repository: `https://gitcode.com/exilemoulei/pob4agents`.
Set `POB2_SOURCE=gitcode` to install `pob2` directly from GitCode (built-in Ed25519 release signature + SHA-256 verification stay strictly enforced), and optionally combine with `POB2_GITHUB_MIRROR` to accelerate upstream PoB2 / PobTools-zh downloads during `pob2 bootstrap` and `pob2 update` (`POB2_GITHUB_MIRROR` only rewrites `github.com` / `raw.githubusercontent.com`, so both coexist without conflict).

Windows (PowerShell one-liner):

```powershell
$env:POB2_SOURCE="gitcode"; $env:POB2_GITHUB_MIRROR="https://gh-proxy.com"; irm https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.ps1 | iex; pob2 bootstrap
```

macOS / Linux (bash one-liner):

```bash
POB2_SOURCE=gitcode POB2_GITHUB_MIRROR=https://gh-proxy.com bash -c 'curl -fsSL https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.sh | bash && pob2 bootstrap'
```

### Third-Party GitHub Mirror Only (`POB2_GITHUB_MIRROR`)

Windows (PowerShell):

```powershell
$env:POB2_GITHUB_MIRROR="https://gh-proxy.com"; irm "$env:POB2_GITHUB_MIRROR/https://raw.githubusercontent.com/exilemoulei/pob4agents/main/install-poe2.ps1" | iex; pob2 bootstrap
```

Subsequent updates honor `POB2_SOURCE` and `POB2_GITHUB_MIRROR` (or `--mirror <URL>`):

```powershell
$env:POB2_SOURCE = "gitcode"
$env:POB2_GITHUB_MIRROR = "https://gh-proxy.com"
pob2 update
```

## Verify

```powershell
pob2 status
pob2 help --brief
```
