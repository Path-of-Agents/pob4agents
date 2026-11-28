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

### Mainland China Direct Mirror (No Proxy)

Set `POB2_GITHUB_MIRROR` to an `http(s)://` GitHub mirror prefix (trailing slashes are normalized automatically). It propagates end-to-end across `install-poe2`, `pob2 bootstrap`, and `pob2 update`, rewriting only `https://github.com/` and `https://raw.githubusercontent.com/` URLs while keeping Ed25519 release signature and SHA-256 / SHA-1 verification strictly enforced.

Windows (PowerShell one-liner):

```powershell
$env:POB2_GITHUB_MIRROR="https://gh-proxy.com"; irm "$env:POB2_GITHUB_MIRROR/https://raw.githubusercontent.com/exilemoulei/pob4agents/main/install-poe2.ps1" | iex; pob2 bootstrap
```

macOS / Linux (bash one-liner):

```bash
POB2_GITHUB_MIRROR=https://gh-proxy.com bash -c 'curl -fsSL "$POB2_GITHUB_MIRROR/https://raw.githubusercontent.com/exilemoulei/pob4agents/main/install-poe2.sh" | bash && pob2 bootstrap'
```

Subsequent updates honor the same environment variable (or `--mirror <URL>`):

```powershell
$env:POB2_GITHUB_MIRROR = "https://gh-proxy.com"
pob2 update
```

## Verify

```powershell
pob2 status
pob2 help --brief
```
