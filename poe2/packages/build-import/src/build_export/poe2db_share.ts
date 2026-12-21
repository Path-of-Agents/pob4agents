// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  MAX_SHARE_XML_BYTES,
  parseChangelogLang,
  redactSecretsForXml,
  shareCodeToXml,
  xmlToShareCode,
} from "@pob4agents/core";
import { validateBuildXml } from "@pob4agents/game-data";
import {
  createNetHttpClient,
  type HttpTransport,
  isOfflineEnv,
  type NetHttpClient,
  USER_AGENT,
} from "@pob4agents/platform";

export const POE2DB_SHARE_ENDPOINT = "https://poe2db.tw/pob/api/gen" as const;

export type BuildShareProvider = "poe2db";
export type Poe2DbPageLang = "en" | "zh-CN" | "zh-TW";

export interface Poe2DbShareResult {
  readonly provider: BuildShareProvider;
  readonly id: string;
  readonly lang: Poe2DbPageLang;
  readonly url: string;
  readonly canonicalUrl: string;
  readonly rawUrl: string;
}

export interface Poe2DbShareOptions {
  readonly lang?: string | null | undefined;
  readonly offline?: boolean | undefined;
  readonly proxy?: string | null | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly userAgent?: string | undefined;
  readonly transport?: HttpTransport | undefined;
  readonly signal?: AbortSignal | undefined;
}

const DEFAULT_SHARE_TIMEOUT_MS = 15_000;
const POE2DB_SHARE_MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_ERROR_SNIPPET_CHARS = 160;
const POE2DB_SHARE_RESPONSE_URL_RE = /^https:\/\/poe2db\.tw\/pob\/([A-Za-z0-9_-]{3,64})$/;
const RESERVED_POE2DB_IDS: ReadonlySet<string> = new Set(["raw", "api", "gen", ".", ".."]);
const HTML_WAF_MARKER_RE = /<!doctype\b|<html\b|<head\b|<body\b|<script\b|<title\b/i;
const POE2_ROOT_ELEMENT_RE = /^<PathOfBuilding2(?:\s|>|\/)/;
const DIGITS_ONLY_RE = /^\d+$/;
const MAX_XML_PROLOG_STEPS = 32;

function hasControlOrWhitespace(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (ch <= 0x20 || (ch >= 0x7f && ch <= 0x9f) || ch === 0x2028 || ch === 0x2029) {
      return true;
    }
  }
  return false;
}

function hasHeaderControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (ch <= 0x1f || (ch >= 0x7f && ch <= 0x9f) || ch === 0x2028 || ch === 0x2029) {
      return true;
    }
  }
  return false;
}

function hasPoe2RootElement(xml: string): boolean {
  let cursor = xml.replace(/^\ufeff/, "").trimStart();
  for (let step = 0; step < MAX_XML_PROLOG_STEPS; step += 1) {
    if (cursor.startsWith("<?xml")) {
      const end = cursor.indexOf("?>", 5);
      if (end < 0) {
        return false;
      }
      cursor = cursor.slice(end + 2).trimStart();
      continue;
    }
    if (cursor.startsWith("<!--")) {
      const end = cursor.indexOf("-->", 4);
      if (end < 0) {
        return false;
      }
      cursor = cursor.slice(end + 3).trimStart();
      continue;
    }
    break;
  }
  return POE2_ROOT_ELEMENT_RE.test(cursor);
}

function normalizePoe2DbPageLang(raw?: string | null): Poe2DbPageLang {
  if (raw === undefined || raw === null || raw.trim().length === 0) {
    return "en";
  }
  const parsed = parseChangelogLang(raw);
  if (parsed === null) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported PoE2DB language '${echoArg(raw)}'. Expected one of: en, zh-CN, zh-TW.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return parsed;
}

function looksLikeHtmlBody(text: string): boolean {
  return HTML_WAF_MARKER_RE.test(text.slice(0, 2048));
}

function sanitizePlainTextSnippet(text: string, client: Pick<NetHttpClient, "redact">): string {
  const singleLine = client
    .redact(text)
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (singleLine.length <= MAX_ERROR_SNIPPET_CHARS) {
    return singleLine;
  }
  return `${singleLine.slice(0, MAX_ERROR_SNIPPET_CHARS - 3)}...`;
}

function parsePoe2DbShareResponseUrl(
  rawBody: string,
  client: Pick<NetHttpClient, "redact">,
): string {
  const trimmed = rawBody.trim();
  const match = POE2DB_SHARE_RESPONSE_URL_RE.exec(trimmed);
  const id = match?.[1];
  if (id === undefined || RESERVED_POE2DB_IDS.has(id.toLowerCase())) {
    const snippet = sanitizePlainTextSnippet(rawBody, client);
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `PoE2DB returned an invalid share URL response: ${snippet.length > 0 ? snippet : "<empty>"}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return id;
}

function buildPoe2DbShareResult(id: string, lang: Poe2DbPageLang): Poe2DbShareResult {
  const canonicalUrl = `https://poe2db.tw/pob/${id}`;
  const rawUrl = `${canonicalUrl}/raw`;
  const url =
    lang === "zh-CN"
      ? `https://poe2db.tw/cn/pob/${id}`
      : lang === "zh-TW"
        ? `https://poe2db.tw/tw/pob/${id}`
        : canonicalUrl;
  return {
    provider: "poe2db",
    id,
    lang,
    url,
    canonicalUrl,
    rawUrl,
  };
}

function prepareValidatedUploadCode(rawCode: string): string {
  const trimmed = rawCode.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot share to PoE2DB: PoB2 share code is empty.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (hasControlOrWhitespace(trimmed)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot share to PoE2DB: share code contains whitespace or control characters.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (Buffer.byteLength(trimmed, "utf8") > MAX_SHARE_XML_BYTES) {
    throw new AppError(
      "POE2-INPUT-TOO-LARGE",
      "InputTooLarge",
      `Cannot share to PoE2DB: share code exceeds the ${MAX_SHARE_XML_BYTES} byte limit.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const decodedXml = shareCodeToXml(trimmed, { maxBytes: MAX_SHARE_XML_BYTES });
  validateBuildXml(decodedXml, { expectedGame: "poe2", sourceHint: "poe2db_share" });
  if (!hasPoe2RootElement(decodedXml)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Cannot share to PoE2DB: decoded share code is not valid <PathOfBuilding2> XML.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const scrubbedXml = redactSecretsForXml(decodedXml);
  if (scrubbedXml === decodedXml) {
    return trimmed;
  }

  validateBuildXml(scrubbedXml, { expectedGame: "poe2", sourceHint: "poe2db_share" });
  if (!hasPoe2RootElement(scrubbedXml)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Cannot share to PoE2DB: redacted build XML is no longer valid <PathOfBuilding2> XML.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const reencoded = xmlToShareCode(scrubbedXml);
  if (Buffer.byteLength(reencoded, "utf8") > MAX_SHARE_XML_BYTES) {
    throw new AppError(
      "POE2-INPUT-TOO-LARGE",
      "InputTooLarge",
      `Cannot share to PoE2DB: redacted share code exceeds the ${MAX_SHARE_XML_BYTES} byte limit.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return reencoded;
}

/**
 * Upload a validated, secret-scrubbed PoB2 share code to the official PoE2DB
 * share endpoint (`POST https://poe2db.tw/pob/api/gen`) and return strict URLs.
 */
export async function shareBuildToPoe2Db(
  code: string,
  options: Poe2DbShareOptions = {},
): Promise<Poe2DbShareResult> {
  const env = options.env ?? process.env;
  if (options.offline === true || isOfflineEnv(env)) {
    throw new AppError(
      "POE2-OFFLINE-BLOCKED",
      "OfflineBlocked",
      `Network request blocked because offline mode is enabled: ${POE2DB_SHARE_ENDPOINT}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const lang = normalizePoe2DbPageLang(options.lang);
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHARE_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Invalid timeoutMs for PoE2DB share upload (must be a positive number).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const rawUa = options.userAgent ?? USER_AGENT;
  const userAgent = rawUa.trim();
  if (userAgent.length === 0 || hasHeaderControlChars(userAgent)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Invalid User-Agent header for PoE2DB share upload.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const uploadCode = prepareValidatedUploadCode(code);
  const client = createNetHttpClient({
    env,
    offline: false,
    proxy: options.proxy,
    defaultTimeoutMs: timeoutMs,
    transport: options.transport,
  });

  const resp = await client.request({
    method: "POST",
    url: POE2DB_SHARE_ENDPOINT,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      Accept: "text/plain",
      "User-Agent": userAgent,
    },
    body: uploadCode,
    timeoutMs,
    maxBytes: POE2DB_SHARE_MAX_RESPONSE_BYTES,
    signal: options.signal,
  });

  const bodyText = resp.body.toString("utf8");
  const cfMitigated = (resp.headers["cf-mitigated"] ?? "").trim();
  const isHtml = looksLikeHtmlBody(bodyText);

  if (resp.status === 429) {
    const rawRetryAfter = (resp.headers["retry-after"] ?? "").trim();
    const retryAfterSeconds = DIGITS_ONLY_RE.test(rawRetryAfter)
      ? Number.parseInt(rawRetryAfter, 10)
      : undefined;
    const retryHint = retryAfterSeconds !== undefined ? ` Retry after ${retryAfterSeconds}s.` : "";
    throw new AppError(
      "POE2-RATE-LIMITED",
      "RateLimited",
      `PoE2DB share upload was rate-limited (HTTP 429).${retryHint}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: {
          status: 429,
          ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        },
      },
    );
  }

  if (resp.status === 403 || resp.status === 503 || cfMitigated.length > 0 || isHtml) {
    const reason =
      cfMitigated.length > 0
        ? `anti-bot / Cloudflare challenge (cf-mitigated=${echoArg(cfMitigated)})`
        : isHtml
          ? "anti-bot / HTML error page"
          : resp.status === 403
            ? "access blocked (anti-bot / WAF)"
            : "service temporarily unavailable";
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `PoE2DB share upload failed with HTTP ${resp.status} (${reason}). Export the PoB2 share code locally and share it manually if the issue persists.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: {
          status: resp.status,
          ...(cfMitigated.length > 0 ? { cfMitigated } : {}),
          ...(isHtml ? { htmlBody: true } : {}),
        },
      },
    );
  }

  if (resp.status >= 300 && resp.status < 400) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `PoE2DB share upload failed with unexpected redirect HTTP ${resp.status} (POST redirects are not followed).`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { status: resp.status } },
    );
  }

  if (resp.status !== 200 && resp.status !== 201) {
    const snippet = sanitizePlainTextSnippet(bodyText, client);
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      snippet.length > 0
        ? `PoE2DB share upload failed with HTTP ${resp.status}: ${snippet}`
        : `PoE2DB share upload failed with HTTP ${resp.status}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { status: resp.status } },
    );
  }

  const id = parsePoe2DbShareResponseUrl(bodyText, client);
  return buildPoe2DbShareResult(id, lang);
}
