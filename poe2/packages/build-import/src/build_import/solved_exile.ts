// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  CrossGameError,
  EXIT_CODES,
  echoArg,
  echoUrl,
  redactSecrets,
  trimTrailingChars,
} from "@pob4agents/core";
import {
  assertNotOffline,
  checkPublicHttpsUrl,
  createNetHttpClient,
  fetchPublicHttps,
  isBlockedFetchResponse,
  isOfflineEnv,
  type NetHttpClient,
  type UrlGuardOptions,
} from "@pob4agents/platform";
import { decodeBuildPayloadPure } from "./classify.js";
import {
  classifySolvedExileUrl,
  extractSolvedExileSharedBuildPayload,
  type ParsedSolvedExileBuildUrl,
  SOLVED_EXILE_CANONICAL_ORIGIN,
  SOLVED_EXILE_COPY_GUIDANCE,
  SOLVED_EXILE_HOSTS,
} from "./solved_exile_pure.js";

/**
 * Solved Exile SSR pages are ~111 KB; cap at 4 MiB (matching WeGame) to allow large builds
 * while preventing excessive HTML download / OOM abuse.
 */
const MAX_SOLVED_EXILE_HTML_BYTES = 4 * 1024 * 1024;
const POE2_XML_ROOT_STRICT_RE = /^\s*(?:<\?xml[\s\S]*?\?>\s*)?<PathOfBuilding2(?:\s|>)/i;

const SOLVED_EXILE_HTML_HEADERS: Readonly<Record<string, string>> = {
  Accept: "text/html, application/xhtml+xml;q=0.9, */*;q=0.8",
  "Accept-Encoding": "identity",
};

export interface ResolveSolvedExileOptions extends UrlGuardOptions {
  readonly client?: NetHttpClient | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly proxy?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly textFetcher?: ((url: string, timeoutMs: number) => Promise<string>) | undefined;
  readonly solvedExileBaseUrl?: string | undefined;
}

export interface ResolvedSolvedExileBuild {
  readonly xml: string;
  readonly code: string;
  readonly sourceKind: "solvedexile_url";
  readonly sourceLabel: string;
  readonly downloadUrl: string;
  readonly warnings: readonly string[];
  readonly stats: Readonly<Record<string, number>>;
  readonly summary: Readonly<Record<string, unknown>>;
}

function resolveFetchUrl(
  parsed: ParsedSolvedExileBuildUrl,
  baseUrlOverride?: string | undefined,
): string {
  if (baseUrlOverride === undefined || baseUrlOverride.trim().length === 0) {
    return parsed.canonicalUrl;
  }
  const base = trimTrailingChars(baseUrlOverride.trim(), "/");
  const canonicalPath = new URL(parsed.canonicalUrl).pathname;
  return `${base}${canonicalPath}`;
}

function isDisallowedApiPath(pathname: string): boolean {
  const clean = trimTrailingChars(pathname, "/").toLowerCase();
  return clean === "/api" || clean.startsWith("/api/");
}

function buildSolvedExileRedirectValidator(
  client: NetHttpClient,
  baseUrlOverride?: string | undefined,
): (nextUrl: URL) => void {
  const overrideTrimmed = baseUrlOverride?.trim() ?? "";
  const overrideParsed =
    overrideTrimmed.length > 0 ? new URL(trimTrailingChars(overrideTrimmed, "/")) : null;
  const overrideBasePath =
    overrideParsed !== null ? trimTrailingChars(overrideParsed.pathname, "/") : "";

  const reject = (nextUrl: URL, detail: string): never => {
    const safeNext = echoUrl(client.redact(nextUrl.toString()));
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing to follow Solved Exile redirect to '${safeNext}' (${detail}). ${SOLVED_EXILE_COPY_GUIDANCE}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: SOLVED_EXILE_COPY_GUIDANCE,
        details: {
          reason: "solvedexile_redirect_blocked",
          url: safeNext,
        },
      },
    );
  };

  return (nextUrl: URL): void => {
    if (nextUrl.username.length > 0 || nextUrl.password.length > 0) {
      reject(nextUrl, "embedded URL credentials are not allowed");
    }

    if (overrideParsed !== null) {
      if (nextUrl.origin !== overrideParsed.origin) {
        reject(nextUrl, "redirect leaves the allowed Solved Exile origin");
      }
      let relPath = nextUrl.pathname;
      if (overrideBasePath.length > 0) {
        if (relPath === overrideBasePath) {
          relPath = "/";
        } else if (relPath.startsWith(`${overrideBasePath}/`)) {
          relPath = relPath.slice(overrideBasePath.length);
        } else {
          reject(nextUrl, "redirect leaves the allowed Solved Exile base path");
        }
      }
      if (isDisallowedApiPath(relPath)) {
        reject(nextUrl, "Solved Exile /api/ routes are disallowed");
      }
      const checked = classifySolvedExileUrl(`${SOLVED_EXILE_CANONICAL_ORIGIN}${relPath}`);
      if (checked === null || checked.status !== "valid") {
        reject(nextUrl, "redirect target is not a Solved Exile build share page");
      }
      return;
    }

    if (nextUrl.protocol.toLowerCase() !== "https:") {
      reject(nextUrl, "only https:// redirects within Solved Exile are allowed");
    }
    if (nextUrl.port.length > 0) {
      reject(nextUrl, "non-standard port is not allowed");
    }
    const host = nextUrl.hostname.replace(/\.+$/, "").toLowerCase();
    if (!SOLVED_EXILE_HOSTS.has(host)) {
      reject(nextUrl, "redirect leaves Solved Exile hosts");
    }
    if (isDisallowedApiPath(nextUrl.pathname)) {
      reject(nextUrl, "Solved Exile /api/ routes are disallowed");
    }
    const checked = classifySolvedExileUrl(nextUrl.toString());
    if (checked === null || checked.status !== "valid") {
      reject(nextUrl, "redirect target is not a Solved Exile build share page");
    }
  };
}

/**
 * Decode a Solved Exile SSR HTML document into a validated PoE2 `<PathOfBuilding2>` XML & share
 * code, enforcing `#TG-TS6` cross-game checks on both `gameId` and decoded XML root.
 */
export function decodeSolvedExileHtmlBuild(
  html: string,
  sourceUrl: string,
): {
  readonly xml: string;
  readonly code: string;
  readonly metadata: Readonly<Record<string, unknown>>;
} {
  const safeUrl = echoUrl(redactSecrets(sourceUrl));
  const payload = extractSolvedExileSharedBuildPayload(html, sourceUrl);

  let decoded: { readonly xml: string; readonly code: string };
  try {
    decoded = decodeBuildPayloadPure(payload.code, "solvedexile", sourceUrl, {
      isHttpSource: true,
    });
  } catch (err) {
    if (
      err instanceof CrossGameError ||
      (err instanceof AppError &&
        (err.code === "POE2-CROSS-GAME-BLOCK" ||
          err.code === "POE2-ZIP-BOMB" ||
          err.category === "CrossGameBlock" ||
          err.category === "SecurityBlock"))
    ) {
      throw err;
    }
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Solved Exile build payload for '${safeUrl}' did not decode into a valid PoB2 share code. ${SOLVED_EXILE_COPY_GUIDANCE}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: SOLVED_EXILE_COPY_GUIDANCE,
        details: {
          reason: "solvedexile_invalid_code",
          url: safeUrl,
        },
        cause: err,
      },
    );
  }

  const normalizedXml = decoded.xml.replace(/^\ufeff/, "");
  if (!POE2_XML_ROOT_STRICT_RE.test(normalizedXml)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Solved Exile build payload for '${safeUrl}' did not contain a <PathOfBuilding2> root element. ${SOLVED_EXILE_COPY_GUIDANCE}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: SOLVED_EXILE_COPY_GUIDANCE,
        details: {
          reason: "solvedexile_invalid_xml_root",
          url: safeUrl,
        },
      },
    );
  }

  return {
    xml: decoded.xml,
    code: decoded.code,
    metadata: payload.metadata,
  };
}

/**
 * Fetch and decode a Solved Exile PoE2 share page (`/u/<handle>/<slug>` or `/b/<id>`).
 * Requests only the public HTML share page (never `/api/`) over the SSRF-guarded HTTP client.
 */
export async function resolveSolvedExileBuild(
  rawUrl: string,
  parsed: ParsedSolvedExileBuildUrl,
  options: ResolveSolvedExileOptions = {},
): Promise<ResolvedSolvedExileBuild> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const fetchUrl = resolveFetchUrl(parsed, options.solvedExileBaseUrl);
  const client =
    options.client ??
    createNetHttpClient({
      env: options.env,
      proxy: options.proxy,
      offline: options.offline,
    });

  const effectiveOffline =
    options.offline === true ||
    (options.offline !== false &&
      (client.offline || (options.env !== undefined && isOfflineEnv(options.env))));
  if (effectiveOffline) {
    assertNotOffline({ offline: true, redact: client.redact }, fetchUrl);
  }

  let html: string;
  if (options.textFetcher !== undefined) {
    await checkPublicHttpsUrl(fetchUrl, {
      allowLoopbackForTest: options.allowLoopbackForTest,
      resolveHost: options.resolveHost,
    });
    html = await options.textFetcher(fetchUrl, timeoutMs);
    if (Buffer.byteLength(html, "utf8") > MAX_SOLVED_EXILE_HTML_BYTES) {
      throw new AppError(
        "POE2-ZIP-BOMB",
        "SecurityBlock",
        `Solved Exile HTML response for '${echoUrl(client.redact(fetchUrl))}' exceeded ${Math.floor(MAX_SOLVED_EXILE_HTML_BYTES / (1024 * 1024))} MiB limit.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  } else {
    const resp = await fetchPublicHttps(client, fetchUrl, {
      allowLoopbackForTest: options.allowLoopbackForTest,
      resolveHost: options.resolveHost,
      headers: SOLVED_EXILE_HTML_HEADERS,
      timeoutMs,
      maxBytes: MAX_SOLVED_EXILE_HTML_BYTES,
      validateRedirectUrl: buildSolvedExileRedirectValidator(client, options.solvedExileBaseUrl),
    });

    const safeUrl = echoUrl(client.redact(fetchUrl));
    if (isBlockedFetchResponse(resp)) {
      const cfMitigated = resp.headers["cf-mitigated"]?.trim();
      const detailReason =
        cfMitigated !== undefined && cfMitigated.length > 0
          ? `HTTP ${resp.status}, cf-mitigated=${echoArg(cfMitigated)}`
          : `HTTP ${resp.status}`;
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `[POE2-FETCH-BLOCKED] Solved Exile share URL '${safeUrl}' was blocked (${detailReason}). ${SOLVED_EXILE_COPY_GUIDANCE}`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: SOLVED_EXILE_COPY_GUIDANCE,
          details: {
            reason: "solvedexile_fetch_blocked",
            status: resp.status,
            url: safeUrl,
            ...(cfMitigated !== undefined && cfMitigated.length > 0
              ? { cfMitigated: echoArg(cfMitigated) }
              : {}),
          },
        },
      );
    }

    if (resp.status === 404) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `Solved Exile build '${safeUrl}' was not found (HTTP 404). ${SOLVED_EXILE_COPY_GUIDANCE}`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: SOLVED_EXILE_COPY_GUIDANCE,
          details: {
            reason: "solvedexile_not_found",
            status: 404,
            url: safeUrl,
          },
        },
      );
    }

    if (resp.status !== 200) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `[POE2-FETCH-HTTP-ERROR] Solved Exile share URL '${safeUrl}' returned HTTP ${resp.status}. ${SOLVED_EXILE_COPY_GUIDANCE}`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: SOLVED_EXILE_COPY_GUIDANCE,
          details: {
            reason: "solvedexile_http_error",
            status: resp.status,
            url: safeUrl,
          },
        },
      );
    }

    html = resp.body.toString("utf8");
  }

  const decoded = decodeSolvedExileHtmlBuild(html, parsed.canonicalUrl);
  return {
    xml: decoded.xml,
    code: decoded.code,
    sourceKind: "solvedexile_url",
    sourceLabel: rawUrl,
    downloadUrl: fetchUrl,
    warnings: [],
    stats: {},
    summary: decoded.metadata,
  };
}
