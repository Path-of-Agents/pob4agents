# PoE2 Remote MCP Server (`@pob4agents/pob2-mcp`)

Stateless, multi-tenant **Model Context Protocol (MCP)** remote server for **Path of Exile 2 (`1.0`, with `0.5.5` runtime engine compatibility until `TreeData/1_0` unpack)** build analysis, crafting planning (`CraftSolver v2`), SSOT grounding, and instant-buyout (`securable`) Trade2 link & regex generation.

## Architecture & Highlights

- **MCP 2026-07-28 + Dual-Era Compatibility**: Uses official `@modelcontextprotocol/server` v2 (`2026-07-28` stateless `server/discover` + `tools/list` + `tools/call` + read-only `resources/list` / `resources/read`) alongside a stateless compatibility leg for `2025-11-25` / `2025-03-26` clients (accepting `Accept: application/json`, `Accept: text/event-stream`, `*/*`, or omitted `Accept`, advertising `capabilities.tools.listChanged: false` and `capabilities.resources.listChanged: false`, emitting concise anti-hallucination server `instructions`, and returning `Allow: POST, OPTIONS` on HTTP `405`).
- **Structured Observability**: Emits single-line secret-safe JSON access/error logs to `stderr` for every `/mcp`, `/oauth/*`, and non-200 `/health` request (`ts`, `method`, `path`, `status`, `durationMs`, `clientIp`, `accept`, `protocolVersion`, `rpcMethod`, `toolName`, `isError`, `errorCode`, `respBytes`).
- **Deterministic Oversized-Body Rejection**: A `POST /mcp` body over 2 MiB — declared by `Content-Length` or discovered while reading a chunked body — is answered with `413` on a `Connection: close` socket that is drained before the response ends (`apps/mcp/src/http/request_body.ts`), so a client that is still writing reads the JSON error body instead of a TCP reset. The drain is bounded (8 MiB / 5 s past the rejected prefix) so a peer that keeps streaming after its rejection still gets cut off, at the cost of a reset it provoked.
- **Built-in OAuth 2.1 Authorization Server**:
  - RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource/mcp`)
  - RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`)
  - MCP 2026-07-28 Client ID Metadata Documents (**CIMD**) with strict DNS/IPv4/IPv6 SSRF protection
  - RFC 7591 Dynamic Client Registration (**DCR**) with per-IP rate limiting and capped LRU storage
  - Mandatory PKCE `S256`, RFC 8707 `resource` audience binding, RFC 9207 `iss` parameter, and up to `8192`-character `state` support (compatible with Gemini web clients)
  - Upstream **GitHub** and **Google** login (upstream tokens are never stored; only stable internal `github:<id>` / `google:<sub>` tenant IDs are retained)
  - Zero-dependency **Node.js 26 `node:sqlite`** persistence (`<dataDir>/oauth.sqlite`) storing only SHA-256 hashes of tokens, codes, nonces, and cookies, with single-use authorization codes and refresh-token rotation + replay family revocation
- **In-Process `McpEnginePool` & Multi-Tenant `BuildCacheStore`**:
  - Bounded LuaJIT bridge pool (`poolSize` default `1`, max `2`) with non-blocking startup pre-warm of 1 idle worker, bounded wait queue (`POE2-POOL-BUSY`), and per-request timeout (`POE2-REQUEST-TIMEOUT`, default `60000` ms)
  - Strict `(userId, buildId)` cache isolation, 2 MiB XML limit, TTL + dual count/bytes LRU eviction
  - Security guardrails rejecting local filesystem paths (`POE2-PATH-REJECTED`), cross-game XML (`POE2-POE1-XML`), and session cookies (`POE2-COOKIE-REJECTED`), plus structured valid-JSON truncation envelopes when responses exceed `POB2_MCP_MAX_RESPONSE_BYTES`
- **9 Gemini-Compatible Flat-Schema Tools** (every `tools/list` `inputSchema` is a flat `type: "object"` with `properties`, free of `oneOf`/`anyOf`/`allOf`/`const`/`$schema`/`additionalProperties`/`propertyNames`/`exclusiveMinimum`/multi-type arrays; strict branch and unknown-key checks run inside each handler):
  1. `poe2_import_build` (returns tenant-isolated `build_id`, calibration warnings, missing core slots, and compact inline `agent_rules`)
  2. `poe2_diagnose_build` (budget-safe compact MCP projection preserving `summary`, aggregated red-text `coreSuspects` with verbatim `lines` & `nativeConfigHints`, `redTextGate`, resistances/dehydration, prioritized `findings`, and inline `agent_rules`)
  3. `poe2_inspect_build` (`summary`, `items` with `itemSets`, `skills` with `activeSkillDetails` strictly separating `inherentQualityStats`, Gemling `Advanced Thaumaturgy`-gated `gemlingAltQualityStats` with `totalAtGemQuality` / `totalAtEffectiveQuality`, `externalQualitySources`, and `skillSets`, `tree` with verbatim `ascendancyNotables`/`keystones`/`specs`, `config`, `notes`, `sets` for all 4 build set domains, `uniques`, `item_ablate`)
  4. `poe2_what_if` (flat `action: "equip" | "tree" | "skill" | "config" | "switch_set"`, dry-run default `commit: false` and tenant-isolated cache write-back `commit: true` with strict `red_text_ack` gate; `action: "switch_set"` takes flat `itemSetId`/`skillSetId`/`specId`/`configSetId` without exposing set-create/rename/delete; `action: "config"` takes string `config_value` with auto-coercion for `"true"`/`"false"`/finite numbers and `config_vars: [{ key, value }]`)
  5. `poe2_export_build` (`format: "code" | "xml"`, optional `share: "poe2db"` + `lang: "en" | "zh-CN" | "zh-TW"` for compact PoE2DB share URLs, direct MCP payload without local paths)
  6. `poe2_ground` (PoE2 `1.0` verified mechanics fact cards & Mechanics Cookbook from SSOT `assets/data`, supporting single `query` or batch `queries: [...]` for 1..10 deduplicated topics with `activeEnginePatch`, per-query hit/miss status, and `0.5.5` engine-constant probes until `TreeData/1_0` unpack)
  7. `poe2_craft_and_item` (flat `mode`-dispatched PoE2 `1.0` item inspect, craft odds, CraftSolver v2, instill/rune rank)
  8. `poe2_trade_and_regex` (flat `mode`-dispatched securable Trade2 link for `Conquerors of Wraeclast` / Standard with string/number `budget`, elastic `1..6`-slot tablet plan/regex, waystone regex)
  9. `poe2_get_guide` (zero-engine read-only PoE2 `1.0` topic guide: `core` default, `audit`, `craft`, `trade`, `mechanics`; complemented by static read-only MCP resources `pob2://guide/*`)

### Commit & Export Contracts

- **`poe2_export_build` verbatim tenant export**: Returns the current tenant's own build source with XML-safe credential and cookie redaction (`[REDACTED]`), intentionally preserving host-path-like text and `<Notes>` URLs verbatim rather than rewriting paths.
- **`poe2_what_if(commit: true)` red-text gate parity**: Aligns with the local CLI contract—pre-mutation validates the current revision's red-text gate, and post-mutation probe degradation fails closed (`POE2-RED-TEXT-GATE`) before `cache.put` so the prior cache revision remains intact. When a mutation introduces new core red-text lines while the probe is healthy, the new revision is persisted, surfaced via `redTextGate` + `warnings`, and locked behind the new `gateKey` for subsequent commits (avoiding pre/post `gateKey` deadlock).

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `POB2_MCP_SERVER_NAME` | `p4a2` | MCP `serverInfo.name` identifier (single-line, no whitespace; max 64 chars) |
| `POB2_MCP_SERVER_TITLE` | *(`POB2_MCP_SERVER_NAME`)* | Optional MCP `serverInfo.title` and RFC 9728 `resource_name` display label (single-line; max 128 chars) |
| `POB2_MCP_HOST` | `127.0.0.1` | Bind host (keep loopback behind a reverse proxy or tunnel) |
| `POB2_MCP_PORT` | `38420` | Bind port |
| `POB2_MCP_PUBLIC_URL` | *(required for OAuth)* | Canonical public HTTPS origin, e.g. `https://mcp.example.com` (never derived from `Host` header) |
| `POB2_MCP_TRUST_PROXY` | `none` | `none` or `cloudflare` (trusts `CF-Connecting-IP` only from loopback peer) |
| `POB2_MCP_CORS_ORIGIN` | `*` | `Access-Control-Allow-Origin` for `/mcp` (`*` or a single `http(s)` origin; never sets `Allow-Credentials`) |
| `POB2_RUNTIME_DIR` | platform default | PoB2 runtime directory (set to `/var/lib/pob2-mcp/runtime` under systemd `ProtectHome=true`) |
| `POB2_MCP_DATA_DIR` | `<runtimeDir>/mcp` | Storage directory for `builds/` cache and `oauth.sqlite` (`0700`) |
| `POB2_ENGINE_DIR` | auto-resolved | Headless PoB2 engine directory |
| `POB2_ASSETS_DIR` | auto-resolved | PoE2 `assets/` directory |
| `POB2_MCP_POOL_SIZE` | `1` | LuaJIT engine workers (`1..2`) |
| `POB2_MCP_MAX_QUEUE` | `8` | Max queued engine jobs before returning `POE2-POOL-BUSY` |
| `POB2_MCP_REQUEST_TIMEOUT_MS` | `60000` | Per-operation engine timeout (ms) |
| `POB2_MCP_CACHE_MAX_ENTRIES` | `200` | Max cached builds across all tenants |
| `POB2_MCP_CACHE_MAX_BYTES` | `134217728` | Max total build cache size (128 MiB) |
| `POB2_MCP_CACHE_TTL_MS` | `1800000` | Build cache TTL (30 min) |
| `POB2_MCP_MAX_RESPONSE_BYTES` | `24000` | UTF-8 truncation budget for tool responses |
| `POB2_MCP_GITHUB_CLIENT_ID` | *(optional)* | GitHub OAuth App Client ID |
| `POB2_MCP_GITHUB_CLIENT_SECRET` | *(optional)* | GitHub OAuth App Client Secret |
| `POB2_MCP_GOOGLE_CLIENT_ID` | *(optional)* | Google OAuth 2.0 Web Client ID |
| `POB2_MCP_GOOGLE_CLIENT_SECRET` | *(optional)* | Google OAuth 2.0 Web Client Secret |
| `POB2_MCP_ALLOWED_USERS` | *(empty = public)* | Optional comma-separated allowlist (`github:<id>`, `google:<sub>`, login, or email) |
| `POB2_MCP_RATE_LIMIT_MCP_PER_MIN` | `600` | Per-IP `/mcp` requests per minute |
| `POB2_MCP_RATE_LIMIT_USER_PER_MIN` | `240` | Per-authenticated-user `/mcp` `tools/call` requests per minute (zero-engine protocol handshakes/probes use a separate per-user bucket of `max(limit * 6, 300)`/min) |
| `POB2_MCP_RATE_LIMIT_DCR_PER_HOUR` | `10` | Per-IP `/oauth/register` registrations per hour |
| `POB2_MCP_RATE_LIMIT_OAUTH_PER_MIN` | `30` | Per-IP OAuth endpoint requests per minute |
| `POB2_MCP_MAX_DCR_CLIENTS` | `500` | Max stored DCR client rows (LRU evicted beyond cap) |
| `POB2_MCP_ALLOW_DEV_UNAUTH` | `0` | Local-only bypass (`1` disables OAuth startup guard; never enable in production) |

## Upstream OAuth Callback URLs

Configure at least one upstream identity provider using your canonical `POB2_MCP_PUBLIC_URL` (replace `https://mcp.example.com`):

- **GitHub OAuth App**:
  - Homepage URL: `https://mcp.example.com`
  - Authorization callback URL: `https://mcp.example.com/oauth/callback/github`
- **Google Cloud OAuth 2.0 Web Client**:
  - Authorized redirect URI: `https://mcp.example.com/oauth/callback/google`

## Deployment (Cloudflare Named Tunnel + systemd)

1. Build the workspace on Node.js `>= 26` LTS:
   ```bash
   cd poe2
   pnpm install --frozen-lockfile
   pnpm typecheck
   ```
2. Create a dedicated service user (`pob2mcp`), write `/etc/pob2-mcp/env` (`chmod 600`) with `POB2_MCP_PUBLIC_URL`, `POB2_MCP_TRUST_PROXY=cloudflare`, `POB2_MCP_DATA_DIR=/var/lib/pob2-mcp`, and your GitHub/Google OAuth credentials.
3. Install the systemd unit from [deploy/pob2-mcp.service.example](deploy/pob2-mcp.service.example) (which sets `StateDirectory=pob2-mcp` and `Environment=POB2_RUNTIME_DIR=/var/lib/pob2-mcp/runtime` so PoB2 runtime files stay under `/var/lib/pob2-mcp` with `ProtectHome=true`):
   ```bash
   sudo cp deploy/pob2-mcp.service.example /etc/systemd/system/pob2-mcp.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now pob2-mcp
   ```
4. Route your Cloudflare Named Tunnel ingress for `mcp.example.com` to `http://127.0.0.1:38420`, and verify:
   ```bash
   curl -fsS https://mcp.example.com/health
   curl -fsS https://mcp.example.com/.well-known/oauth-protected-resource/mcp
   curl -fsS https://mcp.example.com/.well-known/oauth-authorization-server
   ```

## Connecting Clients (Gemini Web / MCP Clients)

1. Open your MCP client's remote server configuration (e.g., Gemini web MCP / custom connector settings).
2. Enter the MCP endpoint URL: `https://mcp.example.com/mcp`.
3. Select OAuth authentication; the client automatically discovers `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`, registers via CIMD or `/oauth/register`, and opens the GitHub/Google sign-in screen.
4. Once authorized, invoke `poe2_import_build`, `poe2_diagnose_build`, `poe2_inspect_build`, `poe2_what_if`, `poe2_export_build`, `poe2_ground`, `poe2_craft_and_item`, `poe2_trade_and_regex`, or `poe2_get_guide` directly in chat.
