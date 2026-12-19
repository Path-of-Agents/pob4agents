# SPDX-License-Identifier: GPL-3.0-only
<#
.SYNOPSIS
    One-click installer/updater for pob4agents2 (standalone Windows x64 Node SEA `pob2.exe` for Path of Exile 2).
.EXAMPLE
    irm https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install-poe2.ps1 | iex
.EXAMPLE
    $env:POB2_PROXY = "http://127.0.0.1:7890"
    irm https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install-poe2.ps1 | iex
.EXAMPLE
    $env:POB2_GITHUB_MIRROR = "https://gh-proxy.com"
    irm "$env:POB2_GITHUB_MIRROR/https://raw.githubusercontent.com/Path-of-Agents/pob4agents/main/install-poe2.ps1" | iex
.EXAMPLE
    $env:POB2_SOURCE = "gitcode"
    irm https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/install-poe2.ps1 | iex
#>
[CmdletBinding()]
param(
    [string]$Version = $env:POB2_VERSION,
    [string]$InstallDir = $env:POB2_INSTALL_DIR,
    [string]$Proxy = $(if ($env:POB2_PROXY) { $env:POB2_PROXY } elseif ($env:HTTPS_PROXY) { $env:HTTPS_PROXY } else { $env:HTTP_PROXY }),
    [string]$Mirror = $env:POB2_GITHUB_MIRROR,
    [string]$Source = $env:POB2_SOURCE,
    [switch]$NoPath,
    [switch]$SelfTest
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = "Path-of-Agents/pob4agents"
# The GitCode mirror has its own owner (GITCODE_OWNER/GITCODE_REPO in mirror-gitcode.yml).
$GitCodeRepo = "exilemoulei/pob4agents"
function Resolve-ReleaseSource([string]$RawSource) {
    if (-not $RawSource) { return "github" }
    $cleaned = $RawSource.Trim().ToLowerInvariant()
    if (-not $cleaned) { return "github" }
    if ($cleaned -ne "github" -and $cleaned -ne "gitcode") {
        throw "Invalid POB2_SOURCE '$RawSource': expected 'github' or 'gitcode'."
    }
    return $cleaned
}

function Get-ChannelManifestUrl([string]$ResolvedSource, [string]$CacheBust = "") {
    if ($ResolvedSource -eq "gitcode") {
        $epochUtc = New-Object System.DateTime(1970, 1, 1, 0, 0, 0, [System.DateTimeKind]::Utc)
        $ts = if ($CacheBust) { $CacheBust } else { [string][int64]([DateTime]::UtcNow - $epochUtc).TotalSeconds }
        return "https://raw.gitcode.com/$GitCodeRepo/raw/main/bucket/pob2.json?t=$ts"
    }
    return "https://raw.githubusercontent.com/$Repo/main/bucket/pob2.json"
}

function Get-ReleaseBaseUrl([string]$ResolvedSource, [string]$TagName) {
    if ($ResolvedSource -eq "gitcode") { return "https://gitcode.com/$GitCodeRepo/releases/download/$TagName" }
    return "https://github.com/$Repo/releases/download/$TagName"
}

function Get-WindowsAssetName([string]$Ver) { return "pob4agents2-$Ver-windows-x64.zip" }

$ResolvedSource = Resolve-ReleaseSource $Source
if (-not $InstallDir) {
    $InstallDir = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "pob4agents2\bin" } else { Join-Path (Join-Path $HOME ".pob4agents2") "bin" }
}

function Resolve-MirrorPrefix([string]$RawMirror) {
    if (-not $RawMirror) { return $null }
    $cleaned = $RawMirror.Trim()
    if (-not $cleaned) { return $null }
    if ($cleaned -match '[\s\x00-\x1f\x7f]') { throw "Invalid POB2_GITHUB_MIRROR '$cleaned': whitespace/control chars forbidden." }
    $uri = $null
    if (-not [Uri]::TryCreate($cleaned, [UriKind]::Absolute, [ref]$uri) -or ($uri.Scheme -ne "http" -and $uri.Scheme -ne "https") -or -not $uri.Host) {
        throw "Invalid POB2_GITHUB_MIRROR '$cleaned': expected http(s)://host[/path]."
    }
    if ($uri.Query -or $uri.Fragment) { throw "Invalid POB2_GITHUB_MIRROR '$cleaned': query/fragment forbidden." }
    return $cleaned.TrimEnd("/")
}

function Apply-Mirror([string]$Url, [string]$OverrideMirror = $Mirror) {
    $prefix = Resolve-MirrorPrefix $OverrideMirror
    if (-not $prefix) { return $Url }
    if ($Url.StartsWith("https://github.com/") -or $Url.StartsWith("https://raw.githubusercontent.com/")) { return "$prefix/$Url" }
    return $Url
}

$MetadataTimeoutSec = 60
$ArchiveTimeoutSec = 300

# GitCode answers HTTP 403 for a file it has not served since the file changed and serves it
# minutes later (66 s to 7.5 min seen after releases), so a GitCode 403 is retried this often,
# for up to this many seconds of waiting per file.
$GitCodePollSec = 20
$GitCodeBudgetSec = 480
# How a PowerShell user switches to GitHub, ready to copy (single quotes keep it literal).
$GitHubSourceHint = '$env:POB2_SOURCE="github"'

function Format-MinSec([int]$Sec) { return "{0}:{1:D2}" -f [Math]::Floor($Sec / 60), ($Sec % 60) }

# Runs $Request (an Invoke-WebRequest) and waits out a GitCode 403; anything else is rethrown.
function Invoke-GitCodeRetry([string]$Url, [scriptblock]$Request, [scriptblock]$Sleep = { param($Sec) Start-Sleep -Seconds $Sec }) {
    $waited = 0
    $file = ($Url -replace '\?.*$', '') -replace '^.*/(raw/main|releases/download)/', ''
    while ($true) {
        try { return (& $Request) } catch {
            $webResponse = $_.Exception.PSObject.Properties["Response"]
            $status = if ($webResponse -and $webResponse.Value) { [int]$webResponse.Value.StatusCode } else { 0 }
            if ($status -ne 403 -or $Url -notmatch '^https://(raw\.)?gitcode\.com/') { throw }
            if ($waited -ge $GitCodeBudgetSec) {
                Write-Host "GitCode still refuses $file (HTTP 403) after $(Format-MinSec $waited); try again later, or set $GitHubSourceHint and run this again."
                throw
            }
            Write-Host "GitCode is still preparing $file (HTTP 403); retrying in $GitCodePollSec s ($(Format-MinSec $waited) of up to $(Format-MinSec $GitCodeBudgetSec)). Ctrl-C stops; $GitHubSourceHint avoids it."
            & $Sleep $GitCodePollSec
            $waited += $GitCodePollSec
        }
    }
}

function Download-File([string]$Url, [string]$OutFile, [string]$ProxyUrl, [int]$TimeoutSec = $ArchiveTimeoutSec) {
    $p = @{ Uri = $Url; OutFile = $OutFile; Headers = @{ "User-Agent" = "pob2-installer/2.0" }; TimeoutSec = $TimeoutSec }
    if ($PSVersionTable.PSVersion.Major -lt 6) { $p["UseBasicParsing"] = $true }
    if ($ProxyUrl) { $p["Proxy"] = $ProxyUrl }
    Invoke-GitCodeRetry $Url { Invoke-WebRequest @p }
}

function Resolve-LatestTag([string]$ProxyUrl, [int]$TimeoutSec = $MetadataTimeoutSec) {
    # PoE2 channel discovery reads bucket/pob2.json $.version (never /releases/latest or api.github.com).
    $manifestUrl = Apply-Mirror (Get-ChannelManifestUrl $ResolvedSource)
    $p = @{ Uri = $manifestUrl; Headers = @{ "User-Agent" = "pob2-installer/2.0" }; TimeoutSec = $TimeoutSec }
    if ($PSVersionTable.PSVersion.Major -lt 6) { $p["UseBasicParsing"] = $true }
    if ($ProxyUrl) { $p["Proxy"] = $ProxyUrl }
    $resp = Invoke-GitCodeRetry $manifestUrl { Invoke-WebRequest @p }
    $raw = if ($resp.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($resp.Content) } else { [string]$resp.Content }
    $data = $raw | ConvertFrom-Json
    $ver = if ($data -and $data.version) { ([string]$data.version).Trim() } else { "" }
    if (-not $ver) { throw "Could not resolve latest PoE2 version from $manifestUrl (missing version field)." }
    return "poe2-v$ver"
}

# Release signing keys: base64 raw Ed25519 public keys matching RELEASE_PUBLIC_KEYS in
# poe2/packages/updater/src/net/signature.ts and install-poe2.sh. Order: the PoE2 release key
# first, the transitional shared key second.
$ReleasePublicKeys = @(
    "l3DsmkCT6mnqf8EjFab6lZobva70LpYNbj7NVhXVKGI=",
    "fvwea+k3NZ54EzRFCoMYgvZLy3XTkKGXxo2UPmsNZIM="
)
$TagPattern = '^poe2-v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?\z'

# --- Ed25519 signature check (RFC 8032 section 5.1.7): verification only, plain PowerShell ---
$Big = [System.Numerics.BigInteger]
$EdP = $Big::Pow(2, 255) - $Big::new(19)
$EdL = $Big::Pow(2, 252) + $Big::Parse("27742317777372353535851937790883648493")
$Ed2P255 = $Big::Pow(2, 255)

function Ed-Mod($a) {
    $r = [System.Numerics.BigInteger]::Remainder($a, $EdP)
    if ($r.Sign -lt 0) { $r = $r + $EdP }
    return $r
}
function Ed-Inv($a) { return [System.Numerics.BigInteger]::ModPow((Ed-Mod $a), $EdP - 2, $EdP) }

$EdD = Ed-Mod ($Big::new(-121665) * (Ed-Inv $Big::new(121666)))
$EdSqrtM1 = $Big::ModPow(2, $Big::Divide($EdP - 1, 4), $EdP)

function Ed-Add($p, $q) {
    $a = Ed-Mod (($p[1] - $p[0]) * ($q[1] - $q[0]))
    $b = Ed-Mod (($p[1] + $p[0]) * ($q[1] + $q[0]))
    $c = Ed-Mod ($p[3] * $q[3] * 2 * $EdD)
    $d = Ed-Mod ($p[2] * $q[2] * 2)
    $e = $b - $a; $f = $d - $c; $g = $d + $c; $h = $b + $a
    return , @((Ed-Mod ($e * $f)), (Ed-Mod ($g * $h)), (Ed-Mod ($f * $g)), (Ed-Mod ($e * $h)))
}

function Ed-Mul($s, $pt) {
    $q = @([System.Numerics.BigInteger]::Zero, [System.Numerics.BigInteger]::One, [System.Numerics.BigInteger]::One, [System.Numerics.BigInteger]::Zero)
    while ($s.Sign -gt 0) {
        if (-not $s.IsEven) { $q = Ed-Add $q $pt }
        $pt = Ed-Add $pt $pt
        $s = [System.Numerics.BigInteger]::Divide($s, 2)
    }
    return , $q
}

function Ed-Equal($p, $q) {
    return (Ed-Mod ($p[0] * $q[2] - $q[0] * $p[2])).IsZero -and (Ed-Mod ($p[1] * $q[2] - $q[1] * $p[2])).IsZero
}

function Ed-RecoverX($y, [int]$sign) {
    if ($y -ge $EdP) { return $null }
    $x2 = Ed-Mod (($y * $y - 1) * (Ed-Inv ($y * $y * $EdD + 1)))
    if ($x2.IsZero) {
        if ($sign -eq 1) { return $null }
        return [System.Numerics.BigInteger]::Zero
    }
    $x = [System.Numerics.BigInteger]::ModPow($x2, [System.Numerics.BigInteger]::Divide($EdP + 3, 8), $EdP)
    if (-not (Ed-Mod ($x * $x - $x2)).IsZero) { $x = Ed-Mod ($x * $EdSqrtM1) }
    if (-not (Ed-Mod ($x * $x - $x2)).IsZero) { return $null }
    $odd = if ($x.IsEven) { 0 } else { 1 }
    if ($odd -ne $sign) { $x = $EdP - $x }
    return $x
}

function Ed-Int([byte[]]$Bytes) {
    $buf = New-Object byte[] ($Bytes.Length + 1)
    [Array]::Copy($Bytes, $buf, $Bytes.Length)
    return [System.Numerics.BigInteger]::new($buf)
}

function Ed-Decompress([byte[]]$Raw) {
    $y = Ed-Int $Raw
    $sign = 0
    if ($y -ge $Ed2P255) { $sign = 1; $y = $y - $Ed2P255 }
    $x = Ed-RecoverX $y $sign
    if ($null -eq $x) { return $null }
    return , @($x, $y, [System.Numerics.BigInteger]::One, (Ed-Mod ($x * $y)))
}

$EdGy = Ed-Mod ($Big::new(4) * (Ed-Inv $Big::new(5)))
$EdGx = Ed-RecoverX $EdGy 0
$EdG = @($EdGx, $EdGy, $Big::One, (Ed-Mod ($EdGx * $EdGy)))

function Test-Ed25519Signature([byte[]]$PublicKey, [byte[]]$Message, [byte[]]$Signature) {
    if ($null -eq $Message) { $Message = New-Object byte[] 0 }
    if ($null -eq $PublicKey -or $null -eq $Signature -or $PublicKey.Length -ne 32 -or $Signature.Length -ne 64) { return $false }
    $rBytes = New-Object byte[] 32; $sBytes = New-Object byte[] 32
    [Array]::Copy($Signature, 0, $rBytes, 0, 32); [Array]::Copy($Signature, 32, $sBytes, 0, 32)
    $a = Ed-Decompress $PublicKey; $r = Ed-Decompress $rBytes
    if ($null -eq $a -or $null -eq $r) { return $false }
    $s = Ed-Int $sBytes
    if ($s -ge $EdL) { return $false }
    $data = New-Object byte[] (64 + $Message.Length)
    [Array]::Copy($rBytes, 0, $data, 0, 32); [Array]::Copy($PublicKey, 0, $data, 32, 32); [Array]::Copy($Message, 0, $data, 64, $Message.Length)
    $sha = [System.Security.Cryptography.SHA512]::Create()
    try { $digest = $sha.ComputeHash($data) } finally { $sha.Dispose() }
    $h = [System.Numerics.BigInteger]::Remainder((Ed-Int $digest), $EdL)
    return Ed-Equal (Ed-Mul $s $EdG) (Ed-Add $r (Ed-Mul $h $a))
}

function Test-ReleaseSums([byte[]]$Sums, [string]$SigText) {
    try { $sig = [Convert]::FromBase64String($SigText.Trim()) } catch { return $false }
    foreach ($key in $ReleasePublicKeys) {
        if (Test-Ed25519Signature ([Convert]::FromBase64String($key)) $Sums $sig) { return $true }
    }
    return $false
}

function ConvertFrom-Hex([string]$Hex) {
    $bytes = New-Object byte[] ($Hex.Length / 2)
    for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($Hex.Substring($i * 2, 2), 16) }
    return , $bytes
}

function Extract-Pob2Version([string]$VersionText) {
    if (-not $VersionText) { return $null }
    if ($VersionText -match '(?:^|[^0-9])(?:poe2-)?v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)') { return $Matches[1] }
    return $null
}

function Invoke-Pob2Utf8([string]$ExePath, [string[]]$CliArgs, [int]$TimeoutMs = 15000) {
    if (-not $ExePath -or -not (Test-Path -LiteralPath $ExePath)) { return $null }
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $ExePath
        $psi.Arguments = ($CliArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join " "
        $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.CreateNoWindow = $true
        $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8; $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
        $proc = [System.Diagnostics.Process]::Start($psi)
        if ($null -eq $proc) { return $null }
        try {
            $outTask = $proc.StandardOutput.ReadToEndAsync(); $errTask = $proc.StandardError.ReadToEndAsync()
            if (-not $proc.WaitForExit($TimeoutMs)) { try { $proc.Kill() } catch {}; return $null }
            if ($proc.ExitCode -ne 0) { return $null }
            $stdout = $outTask.GetAwaiter().GetResult(); $null = $errTask.GetAwaiter().GetResult()
            return $stdout
        } finally { $proc.Dispose() }
    } catch { return $null }
}

function Get-InstalledPob2Version([string]$ExePath) {
    return Extract-Pob2Version (Invoke-Pob2Utf8 -ExePath $ExePath -CliArgs @("--version") -TimeoutMs 5000)
}

function Write-HostUtf8([string]$Text, [switch]$LeadingBlankLine) {
    $prevEnc = $null
    try { $prevEnc = [Console]::OutputEncoding } catch {}
    try {
        try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
        if ($LeadingBlankLine) { Write-Host "" }
        Write-Host $Text
    } finally { if ($null -ne $prevEnc) { try { [Console]::OutputEncoding = $prevEnc } catch {} } }
}

function Sync-PostInstallSkills([string]$ExePath) {
    $out = Invoke-Pob2Utf8 -ExePath $ExePath -CliArgs @("setup", "--refresh-existing") -TimeoutMs 15000
    if ($null -eq $out) { Write-Warning "Could not refresh existing pob2 skills automatically (non-fatal)."; return }
    $trim = $out.Trim()
    if (-not $trim -or $trim.Contains("No existing pob2 skill deployments found.")) { return }
    Write-HostUtf8 $trim
}

function Show-PostInstallChangelog([string]$ExePath, [string]$PrevVer, [string]$NewVer) {
    $cliArgs = @("changelog")
    if ($PrevVer -and $NewVer -and ($PrevVer -ne $NewVer)) {
        $cliArgs += @("--since", $PrevVer, "--announced-only")
    } elseif (-not $PrevVer) {
        # Fresh install: nothing to diff against, so show the newest announced note once.
        $cliArgs += @("--announced-only")
    }
    $cliArgs += @("--mark-seen")
    $notes = Invoke-Pob2Utf8 -ExePath $ExePath -CliArgs $cliArgs -TimeoutMs 15000
    if ($notes -and $notes.Contains("--- BEGIN USER RELEASE NOTES ---")) {
        Write-HostUtf8 ($notes.Trim()) -LeadingBlankLine
    }
}

# Why a stage cannot be installed, or $null. An archive with sea-files.txt names every file it
# ships; one without (releases before the list) is held to the names they all have.
function Get-StageLayoutProblem([string]$Dir, [string]$Asset) {
    $listPath = Join-Path $Dir "sea-files.txt"
    if (-not (Test-Path -LiteralPath $listPath -PathType Leaf)) {
        foreach ($reqFile in @("pob2.exe", "cpu_worker.cjs", "koffi.node", "assets\ssot\lua\headless_runner.lua")) {
            if (-not (Test-Path -LiteralPath (Join-Path $Dir $reqFile))) { return "'$reqFile' not found in $Asset." }
        }
        return $null
    }
    $text = [IO.File]::ReadAllText($listPath)
    if (-not $text) { return "sea-files.txt is empty." }
    # Windows drops a trailing dot or space from a name, so such a segment could name another file.
    foreach ($entry in ($text -replace '\n\z', '').Split("`n")) {
        if ($entry -notmatch '^[^\\:\r]+$' -or "/$entry/" -match '//|[. ]/') { return "sea-files.txt entry '$entry' is not a safe relative path." }
        if (-not (Test-Path -LiteralPath (Join-Path $Dir $entry) -PathType Leaf)) { return "'$entry' is listed in sea-files.txt but missing from $Asset." }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $Dir "pob2.exe") -PathType Leaf)) { return "'pob2.exe' not found in $Asset." }
    return $null
}

if ($SelfTest) {
    $vectors = @(
        @("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "",
          "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"),
        @("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72",
          "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"),
        @("fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025", "af82",
          "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a")
    )
    $pks = @(); $msgs = @(); $sigs = @()
    foreach ($v in $vectors) {
        $pk = ConvertFrom-Hex $v[0]; $msg = ConvertFrom-Hex $v[1]; $sig = ConvertFrom-Hex $v[2]
        $pks += [Convert]::ToBase64String($pk); $msgs += , $msg; $sigs += [Convert]::ToBase64String($sig)
        if (-not (Test-Ed25519Signature $pk $msg $sig)) { throw "Ed25519 self-test: valid RFC 8032 signature rejected" }
        $changed = New-Object byte[] ($msg.Length + 1); [Array]::Copy($msg, $changed, $msg.Length)
        if (Test-Ed25519Signature $pk $changed $sig) { throw "Ed25519 self-test: changed message accepted" }
        $sig[63] = $sig[63] -bxor 1
        if (Test-Ed25519Signature $pk $msg $sig) { throw "Ed25519 self-test: changed signature accepted" }
    }
    if ($ReleasePublicKeys.Count -ne 2 -or ($ReleasePublicKeys | Where-Object { ([Convert]::FromBase64String($_)).Length -ne 32 })) {
        throw "Ed25519 self-test: expected two 32-byte release public keys"
    }
    # A key rotation: a signature from either listed key verifies, one from neither does not.
    $savedKeys = $ReleasePublicKeys
    try {
        $ReleasePublicKeys = @($pks[0], $pks[1])
        if (-not (Test-ReleaseSums $msgs[0] $sigs[0]) -or -not (Test-ReleaseSums $msgs[1] $sigs[1]) -or (Test-ReleaseSums $msgs[2] $sigs[2])) {
            throw "Ed25519 self-test: multi-key rotation failed"
        }
    } finally { $ReleasePublicKeys = $savedKeys }
    if ((Apply-Mirror "https://github.com/a/b" "https://mirror.example///") -ne "https://mirror.example/https://github.com/a/b") { throw "Mirror self-test failed (github.com)" }
    if ((Apply-Mirror "https://raw.githubusercontent.com/a/b" "https://mirror.example/") -ne "https://mirror.example/https://raw.githubusercontent.com/a/b") { throw "Mirror self-test failed (raw)" }
    if ((Apply-Mirror "https://example.com/file.zip" "https://mirror.example") -ne "https://example.com/file.zip") { throw "Mirror self-test failed (non-GitHub)" }
    foreach ($badMirror in @("ftp://mirror.example", "file:///etc/passwd", "not-a-url", "https://mirror.example?q=1")) {
        $rejected = $false; try { $null = Apply-Mirror "https://github.com/a/b" $badMirror } catch { $rejected = $true }
        if (-not $rejected) { throw "Mirror self-test: invalid prefix '$badMirror' accepted" }
    }
    if ((Resolve-ReleaseSource "GitCode") -ne "gitcode") { throw "Source self-test: gitcode normalization failed" }
    $gcManifest = Get-ChannelManifestUrl "gitcode"
    if ($gcManifest -notmatch "^https://raw\.gitcode\.com/$([regex]::Escape($GitCodeRepo))/raw/main/bucket/pob2\.json\?t=([0-9]+)$") { throw "Source self-test: gitcode manifest URL missing cache-bust query ('$gcManifest')" }
    $gcTs = [int64]$Matches[1]
    $utcNowTs = [int64][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    if ([Math]::Abs($gcTs - $utcNowTs) -gt 60) { throw "Source self-test: gitcode cache-bust timestamp '$gcTs' drifted from UTC epoch '$utcNowTs'" }
    if ((Apply-Mirror $gcManifest "https://mirror.example") -ne $gcManifest) { throw "Source self-test: gitcode URL rewritten" }
    if ((Get-ChannelManifestUrl "github") -ne "https://raw.githubusercontent.com/$Repo/main/bucket/pob2.json") { throw "Source self-test: github manifest URL mismatch" }
    if ((Get-ReleaseBaseUrl "gitcode" "poe2-v0.1.0") -ne "https://gitcode.com/$GitCodeRepo/releases/download/poe2-v0.1.0") { throw "Source self-test: gitcode base mismatch" }
    $badSrc = $false; try { $null = Resolve-ReleaseSource "gitlab" } catch { $badSrc = $true }
    if (-not $badSrc) { throw "Source self-test: invalid POB2_SOURCE accepted" }
    if ((Get-WindowsAssetName "0.1.0") -ne "pob4agents2-0.1.0-windows-x64.zip") { throw "Asset self-test failed" }
    foreach ($vc in @(@("pob2 0.1.0 (poe2)","0.1.0"), @("pob2 10.2.3-rc.1 (poe2)","10.2.3-rc.1"), @("pob2, version 0.1.0","0.1.0"), @("poe2-v0.2.0","0.2.0"), @("no version",$null))) {
        if ((Extract-Pob2Version $vc[0]) -ne $vc[1]) { throw "Version self-test failed for '$($vc[0])'" }
    }
    if ($MetadataTimeoutSec -le 0 -or $ArchiveTimeoutSec -lt $MetadataTimeoutSec -or -not (Get-Command Download-File).Parameters.ContainsKey("TimeoutSec") -or -not (Get-Command Resolve-LatestTag).Parameters.ContainsKey("TimeoutSec")) {
        throw "Timeout self-test failed"
    }
    # Invoke-GitCodeRetry with the request and sleep stubbed: the Nth call answers the Nth code
    # (the last one repeats) and sleep only logs.
    $gcCalls = New-Object System.Collections.ArrayList
    $gcSlept = New-Object System.Collections.ArrayList
    $gcUrl = "https://raw.gitcode.com/$GitCodeRepo/raw/main/bucket/pob2.json?t=1"
    foreach ($case in @(
            @(@(403, 403, 200), $gcUrl, $true, 2, 3),
            @(@(403), "https://github.com/$Repo/releases/download/v/SHA256SUMS.txt", $false, 0, 1),
            @(@(404), $gcUrl, $false, 0, 1),
            @(@(403), "https://gitcode.com/$GitCodeRepo/releases/download/v/SHA256SUMS.txt", $false, 24, 25))) {
        $gcCodes = $case[0]; $gcCalls.Clear(); $gcSlept.Clear()
        $gcRequest = {
            $code = $gcCodes[[Math]::Min($gcCalls.Count, $gcCodes.Count - 1)]
            [void]$gcCalls.Add($code)
            if ($code -eq 200) { return "ok" }
            $webError = [System.Exception]::new("HTTP $code")
            Add-Member -InputObject $webError -NotePropertyName Response -NotePropertyValue ([pscustomobject]@{ StatusCode = $code })
            throw $webError
        }
        $gcOk = $true
        try { $null = Invoke-GitCodeRetry $case[1] $gcRequest { param($Sec) [void]$gcSlept.Add($Sec) } 6>$null } catch { $gcOk = $false }
        if ($gcOk -ne $case[2] -or $gcSlept.Count -ne $case[3] -or $gcCalls.Count -ne $case[4]) {
            throw "GitCode wait self-test failed for $($case[1]) answering $($gcCodes -join ', ')"
        }
    }
    if ((Format-MinSec 460) -ne "7:40") { throw "GitCode wait self-test: Format-MinSec failed" }
    if ($ProgressPreference -ne "SilentlyContinue") { throw "ProgressPreference self-test failed" }
    if (-not (Get-Command Sync-PostInstallSkills -ErrorAction SilentlyContinue)) { throw "SkillSync self-test failed: function missing" }
    $skillTestDir = Join-Path ([System.IO.Path]::GetTempPath()) ("pob2-selftest-skill-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $skillTestDir -Force | Out-Null
    $savedWarnPref = $WarningPreference
    try {
        $okCmd = Join-Path $skillTestDir "pob2-ok.cmd"
        $emptyCmd = Join-Path $skillTestDir "pob2-empty.cmd"
        $failCmd = Join-Path $skillTestDir "pob2-fail.cmd"
        Set-Content -LiteralPath $okCmd -Encoding Ascii -Value "@echo off`r`nif not `"%~1`"==`"setup`" exit /b 9`r`nif not `"%~2`"==`"--refresh-existing`" exit /b 9`r`necho ### PoE2 Skill Sync (source: sea-embedded)`r`necho - Refreshed: test-dir (1 updated)"
        Set-Content -LiteralPath $emptyCmd -Encoding Ascii -Value "@echo off`r`necho No existing pob2 skill deployments found. Run ``pob2 setup --global`` to deploy."
        Set-Content -LiteralPath $failCmd -Encoding Ascii -Value "@echo off`r`nexit /b 1"
        $okOut = Invoke-Pob2Utf8 -ExePath $okCmd -CliArgs @("setup", "--refresh-existing") -TimeoutMs 10000
        if (-not $okOut -or -not $okOut.Contains("PoE2 Skill Sync")) { throw "SkillSync self-test failed: unexpected ok output" }
        $WarningPreference = "SilentlyContinue"
        Sync-PostInstallSkills -ExePath $okCmd
        Sync-PostInstallSkills -ExePath $emptyCmd
        Sync-PostInstallSkills -ExePath $failCmd
        Sync-PostInstallSkills -ExePath (Join-Path $skillTestDir "missing-pob2.exe")
    } finally {
        $WarningPreference = $savedWarnPref
        if (Test-Path -LiteralPath $skillTestDir) { Remove-Item -LiteralPath $skillTestDir -Recurse -Force -ErrorAction SilentlyContinue }
    }
    $stage = Join-Path ([System.IO.Path]::GetTempPath()) ("pob2-selftest-stage-" + [Guid]::NewGuid().ToString("N"))
    try {
        $null = New-Item -ItemType Directory -Path (Join-Path $stage "assets\ssot\lua") -Force
        foreach ($f in @("pob2.exe", "cpu_worker.cjs", "koffi.node", "assets\ssot\lua\headless_runner.lua")) { [IO.File]::WriteAllText((Join-Path $stage $f), "") }
        if (Get-StageLayoutProblem $stage "a.zip") { throw "Layout self-test: fixed names refused" }
        Remove-Item -LiteralPath (Join-Path $stage "cpu_worker.cjs")
        $listPath = Join-Path $stage "sea-files.txt"
        [IO.File]::WriteAllText($listPath, "pob2.exe`nassets/ssot/lua/headless_runner.lua`nsea-files.txt`n")
        if (Get-StageLayoutProblem $stage "a.zip") { throw "Layout self-test: complete list with forward slashes refused" }
        [IO.File]::WriteAllText($listPath, "pob2.exe`ncpu_worker.cjs`n")
        if ("$(Get-StageLayoutProblem $stage 'a.zip')" -notlike "*missing*") { throw "Layout self-test: missing listed file accepted" }
        foreach ($bad in @("assets/../pob2.exe", "/pob2.exe", "./pob2.exe", "assets\ssot\lua\headless_runner.lua", "C:/pob2.exe", "", "pob2.exe`r", "pob2.exe.", "pob2.exe ")) {
            [IO.File]::WriteAllText($listPath, "pob2.exe`n$bad`n")
            if ("$(Get-StageLayoutProblem $stage 'a.zip')" -notlike "*not a safe*") { throw "Layout self-test: unsafe entry '$bad' accepted" }
        }
        [IO.File]::WriteAllText($listPath, "")
        if ((Get-StageLayoutProblem $stage "a.zip") -ne "sea-files.txt is empty.") { throw "Layout self-test: empty list accepted" }
        Remove-Item -LiteralPath (Join-Path $stage "pob2.exe")
        [IO.File]::WriteAllText($listPath, "sea-files.txt`n")
        if ("$(Get-StageLayoutProblem $stage 'a.zip')" -notlike "*pob2.exe*") { throw "Layout self-test: list without pob2.exe accepted" }
        Remove-Item -LiteralPath $listPath
        if (-not (Get-StageLayoutProblem $stage "a.zip")) { throw "Layout self-test: missing fixed name accepted" }
    } finally { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
    Write-Host "Ed25519 + mirror + source + pure-SEA + timeout + progress + GitCode-wait + skill-sync + layout self-test passed (RFC 8032 vectors, PowerShell $($PSVersionTable.PSVersion))."
    return
}

if ([Environment]::Is64BitOperatingSystem -eq $false) { throw "pob4agents2 standalone SEA binary requires 64-bit Windows (x64)." }

if ($Version) {
    $cleanVer = $Version.Trim()
    $Tag = if ($cleanVer.StartsWith("poe2-v")) { $cleanVer } elseif ($cleanVer.StartsWith("v")) { "poe2-$cleanVer" } else { "poe2-v$cleanVer" }
} else {
    Write-Host "Resolving latest PoE2 release from bucket/pob2.json ..."
    $Tag = Resolve-LatestTag -ProxyUrl $Proxy
}
if ($Tag -cnotmatch $TagPattern) { throw "'$Tag' is not a PoE2 release tag (expected poe2-vX.Y.Z); refusing to install." }

$TagVersion = $Tag.Substring(6)
$AssetName = Get-WindowsAssetName $TagVersion
$ReleaseBase = Get-ReleaseBaseUrl $ResolvedSource $Tag
$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("pob2-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
    $SumsPath = Join-Path $TempDir "SHA256SUMS.txt"
    $SigPath = Join-Path $TempDir "SHA256SUMS.txt.sig"
    $StageDir = Join-Path $TempDir "stage"

    Write-Host "Downloading SHA256SUMS.txt ($Tag) ..."
    Download-File -Url (Apply-Mirror "$ReleaseBase/SHA256SUMS.txt") -OutFile $SumsPath -ProxyUrl $Proxy -TimeoutSec $MetadataTimeoutSec
    try {
        Download-File -Url (Apply-Mirror "$ReleaseBase/SHA256SUMS.txt.sig") -OutFile $SigPath -ProxyUrl $Proxy -TimeoutSec $MetadataTimeoutSec
    } catch {
        throw "Could not download SHA256SUMS.txt.sig for $Tag; refusing to install an unsigned PoE2 release."
    }

    if (-not (Test-ReleaseSums ([System.IO.File]::ReadAllBytes($SumsPath)) (Get-Content -LiteralPath $SigPath -Raw))) {
        throw "SHA256SUMS.txt of $Tag is not signed by a pob4agents2 release key; refusing to install."
    }
    Write-Host "Release signature verified (Ed25519)."

    $expectedHash = $null
    foreach ($line in (Get-Content -LiteralPath $SumsPath -Encoding UTF8)) {
        if ($line -match "^\s*([0-9a-fA-F]{64})\s+\*?$([regex]::Escape($AssetName))\s*$") { $expectedHash = $Matches[1].ToLowerInvariant(); break }
    }
    if (-not $expectedHash) { throw "SHA256SUMS.txt of $Tag does not list $AssetName." }

    $ZipPath = Join-Path $TempDir $AssetName
    Write-Host "Downloading $AssetName ..."
    Download-File -Url (Apply-Mirror "$ReleaseBase/$AssetName") -OutFile $ZipPath -ProxyUrl $Proxy -TimeoutSec $ArchiveTimeoutSec

    $actualHash = (Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash) { throw "SHA256 mismatch for $AssetName! Expected $expectedHash, got $actualHash." }
    Write-Host "SHA256 verified: $actualHash"

    Expand-Archive -LiteralPath $ZipPath -DestinationPath $StageDir -Force
    $layoutProblem = Get-StageLayoutProblem $StageDir $AssetName
    if ($layoutProblem) { throw "Invalid SEA archive layout: $layoutProblem" }

    $PrevVersion = $null
    $ExistingExe = Join-Path $InstallDir "pob2.exe"
    if (Test-Path -LiteralPath $ExistingExe) {
        $PrevVersion = Get-InstalledPob2Version $ExistingExe
        Write-Host "Stopping existing pob2 daemon ($ExistingExe) before upgrading ..."
        try { & $ExistingExe stop 2>$null | Out-Null } catch {}
        Start-Sleep -Milliseconds 300
    }

    $ParentDir = Split-Path -Parent $InstallDir
    if ($ParentDir -and -not (Test-Path -LiteralPath $ParentDir)) { New-Item -ItemType Directory -Path $ParentDir -Force | Out-Null }

    $BackupDir = "$InstallDir.old"
    if (Test-Path -LiteralPath $BackupDir) { Remove-Item -LiteralPath $BackupDir -Recurse -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $InstallDir) { Move-Item -LiteralPath $InstallDir -Destination $BackupDir -Force }
    try {
        Move-Item -LiteralPath $StageDir -Destination $InstallDir -Force
        if (Test-Path -LiteralPath $BackupDir) { Remove-Item -LiteralPath $BackupDir -Recurse -Force -ErrorAction SilentlyContinue }
    } catch {
        if (Test-Path -LiteralPath $BackupDir) {
            if (Test-Path -LiteralPath $InstallDir) { Remove-Item -LiteralPath $InstallDir -Recurse -Force -ErrorAction SilentlyContinue }
            if (Test-Path -LiteralPath $InstallDir) { Write-Warning "Could not clear $InstallDir; previous install is in $BackupDir." }
            else { Move-Item -LiteralPath $BackupDir -Destination $InstallDir -Force }
        }
        throw
    }

    if (-not $NoPath) {
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $entries = if ($userPath) { @($userPath.Split(";") | Where-Object { $_ -and $_.Trim() -ne "" }) } else { @() }
        $normTarget = $InstallDir.TrimEnd("\")
        $inPath = $false
        foreach ($e in $entries) { if ($e.TrimEnd("\").Equals($normTarget, [System.StringComparison]::OrdinalIgnoreCase)) { $inPath = $true; break } }
        if (-not $inPath) {
            [Environment]::SetEnvironmentVariable("Path", (($entries + $InstallDir) -join ";"), "User")
            Write-Host "Added $InstallDir to your User PATH."
        }
        if (-not ($env:Path.Split(";") | Where-Object { $_.TrimEnd("\").Equals($normTarget, [System.StringComparison]::OrdinalIgnoreCase) })) {
            $env:Path = "$InstallDir;" + $env:Path
        }
    }

    $InstalledExe = Join-Path $InstallDir "pob2.exe"
    $VerOut = (& $InstalledExe --version) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw "Installed pob2.exe --version failed (exit $LASTEXITCODE): $VerOut" }
    $NewVersion = Extract-Pob2Version $VerOut
    Write-Host ""
    Write-Host "Installed successfully: $VerOut ($InstalledExe)"
    Sync-PostInstallSkills -ExePath $InstalledExe
    Write-Host "Next steps:"
    Write-Host "  1. Open a new terminal (or run directly in this shell)."
    Write-Host "  2. First-time AI agent skill setup (existing copies auto-refresh): pob2 setup --global"
    Write-Host "  3. Bootstrap the headless PoB2 slim engine (uses POB2_GITHUB_MIRROR / --proxy if set):"
    Write-Host "       pob2 bootstrap"
    Write-Host "       pob2 bootstrap --proxy http://127.0.0.1:7890"
    Write-Host "  4. Verify with: pob2 about --json; pob2 status"
    Show-PostInstallChangelog -ExePath $InstalledExe -PrevVer $PrevVersion -NewVer $NewVersion
} finally {
    if (Test-Path -LiteralPath $TempDir) { Remove-Item -LiteralPath $TempDir -Recurse -Force -ErrorAction SilentlyContinue }
}
