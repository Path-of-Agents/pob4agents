// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  echoUrl,
  MAX_SHARE_XML_BYTES,
  ownValue,
  redactSecrets,
  shareCodeToXml,
  trimOuterChars,
  xmlToShareCode,
} from "@pob4agents/core";
import { validateBuildXml, validateUrl } from "@pob4agents/game-data";
import { classifyD2CoreUrl } from "./d2core/url.js";
import { classifyPassiveTreeUrl } from "./passive_tree_url.js";
import { classifySolvedExileUrl } from "./solved_exile_pure.js";

export { extractActiveSpecNodeIds, findActiveSpecAttrs } from "./xml_spec_scan.js";

export type ImportSourceKind =
  | "pobb_in"
  | "pob_codes"
  | "poe_ninja"
  | "poe2db"
  | "passive_tree_url"
  | "maxroll"
  | "mobalytics"
  | "solvedexile"
  | "d2core"
  | "wegame"
  | "pastebin"
  | "rentry"
  | "pob2_uri"
  | "https_url"
  | "local_file"
  | "pob_code"
  | "xml"
  | "unknown";

export interface ParsedImportSource {
  readonly kind: ImportSourceKind;
  readonly normalized: string;
  readonly id?: string | undefined;
  readonly downloadUrl?: string | undefined;
}

export interface ParsedPoeNinjaCharacterUrl {
  readonly leagueSlug: string;
  readonly account: string;
  readonly characterName: string;
  readonly timeMachine?: string | undefined;
  readonly type: string;
}

const POBB_IN_PATTERN =
  /^https?:\/\/(?:www\.)?pobb\.in\/(?:pob\/)?([A-Za-z0-9._-]+?)(?:\/raw)?\/?(?:[?#].*)?$/i;
const POB_CODES_PATTERN =
  /^https?:\/\/(?:(?:www|api)\.)?pob\.codes\/([A-Za-z0-9._-]+?)(?:\/raw)?\/?(?:[?#].*)?$/i;
const POE_NINJA_POE2_HOST_PATTERN =
  /^https?:\/\/(?:www\.)?(?:poe\.ninja\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?poe2|poe2\.ninja)(?=[/?#]|$)[^\s]*$/i;
const POE_NINJA_BUILDS_ACCOUNT_HASH_RE =
  /(^https?:\/\/(?:www\.)?(?:poe\.ninja\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?poe2|poe2\.ninja)\/builds\/[^/?#]+\/character\/[^/?#]+)#(\d+\/)/i;
const POE_NINJA_PROFILE_ACCOUNT_HASH_RE =
  /(^https?:\/\/(?:www\.)?(?:poe\.ninja\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?poe2|poe2\.ninja)\/profile\/[^/?#]+)#(\d+\/)/i;
const POE_NINJA_BUILDS_CHAR_PATTERN =
  /^https?:\/\/(?:www\.)?(?:poe\.ninja\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?poe2|poe2\.ninja)\/builds\/([^/?#]+)\/character\/([^/?#]+)\/([^/?#]+)\/?([?][^#]*)?(?:#.*)?$/i;
const POE_NINJA_PROFILE_CHAR_PATTERN =
  /^https?:\/\/(?:www\.)?(?:poe\.ninja\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?poe2|poe2\.ninja)\/profile\/([^/?#]+)\/([^/?#]+)\/character\/([^/?#]+)\/?([?][^#]*)?(?:#.*)?$/i;
const POE_NINJA_POB_PATTERN =
  /^https?:\/\/(?:www\.)?(?:poe\.ninja\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?poe2|poe2\.ninja)\/pob\/(?:raw\/)?([A-Za-z0-9._-]+?)\/?(?:[?#].*)?$/i;
const POE2DB_POB_PATTERN =
  /^https?:\/\/(?:www\.)?poe2db\.tw\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?pob\/([A-Za-z0-9._-]+?)(?:\/raw)?\/?(?:[?#].*)?$/i;
const MAXROLL_POB_PATTERN =
  /^https?:\/\/(?:www\.)?maxroll\.gg\/poe2\/(?:api\/)?pob\/([A-Za-z0-9._-]+?)\/?(?:[?#].*)?$/i;
const MAXROLL_PLANNER_PATTERN = /^https?:\/\/(?:www\.)?maxroll\.gg\/poe2\/planner(?:\/[^\s]*)?$/i;
const MOBALYTICS_POE2_PATTERN = /^https?:\/\/(?:www\.)?mobalytics\.gg\/poe-2\/[^\s]+$/i;
const PASTEBIN_PATTERN =
  /^https?:\/\/(?:www\.)?pastebin\.com\/(?:raw\/)?([A-Za-z0-9]+)\/?(?:[?#].*)?$/i;
const RENTRY_PATTERN =
  /^https?:\/\/(?:www\.)?rentry\.co\/(?:paste\/)?([A-Za-z0-9_-]+)(?:\/raw)?\/?(?:[?#].*)?$/i;
const POB2_URI_PATTERN = /^pob2:[/\\]*([a-z0-9]+)[/\\]+([A-Za-z0-9._-]+)$/i;
const POB_CODE_PATTERN = /^[A-Za-z0-9_-]{32,}={0,2}$/;
const WIN_DRIVE_PREFIX_RE = /^[A-Za-z]:[/\\]/;
const LOCAL_SUFFIX_RE = /\.(?:xml|pob|pob2|txt|json|build)$/i;

const URI_DOWNLOAD_TEMPLATES: Readonly<
  Record<string, { readonly kind: ImportSourceKind; readonly template: string }>
> = {
  pobbin: { kind: "pobb_in", template: "https://pobb.in/pob/{id}" },
  pobcodes: { kind: "pob_codes", template: "https://api.pob.codes/{id}/raw" },
  poeninja: { kind: "poe_ninja", template: "https://poe.ninja/poe2/pob/raw/{id}" },
  poe2db: { kind: "poe2db", template: "https://poe2db.tw/pob/{id}/raw" },
  maxroll: { kind: "maxroll", template: "https://maxroll.gg/poe2/api/pob/{id}" },
  pastebin: { kind: "pastebin", template: "https://pastebin.com/raw/{id}" },
  rentry: { kind: "rentry", template: "https://rentry.co/paste/{id}/raw" },
};

export function isWeGameShareUrl(raw: string): boolean {
  return raw.trim().toLowerCase().includes("wegame.com.cn/helper/poe2");
}

export function isMaxrollPlannerUrl(raw: string): boolean {
  return MAXROLL_PLANNER_PATTERN.test(raw.trim());
}

function preEncodePoeNinjaDiscriminator(raw: string): string {
  const qIdx = raw.indexOf("?");
  const beforeQuery = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
  const queryAndTail = qIdx >= 0 ? raw.slice(qIdx) : "";
  const encoded = beforeQuery
    .replace(POE_NINJA_BUILDS_ACCOUNT_HASH_RE, "$1%23$2")
    .replace(POE_NINJA_PROFILE_ACCOUNT_HASH_RE, "$1%23$2");
  return `${encoded}${queryAndTail}`;
}

function safeDecodePoeNinjaSegment(rawSegment: string, label: string, rawUrl: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment).trim();
  } catch (err) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Invalid percent-encoding in poe.ninja character URL ${label} segment ('${echoArg(rawSegment)}').`,
      { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
    );
  }
  if (decoded.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Invalid poe.ninja character URL '${echoUrl(redactSecrets(rawUrl))}': empty ${label} segment.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return decoded;
}

function normalizePoeNinjaAccount(rawAccount: string): string {
  return rawAccount.trim().replace(/#(\d+)$/, "-$1");
}

/**
 * Parse a `poe.ninja/poe2` or `poe2.ninja` character URL in either `/builds/<league>/character/<account>/<name>`
 * or `/profile/<account>/<league>/character/<name>` form (with optional site language prefix).
 */
export function parsePoeNinjaCharacterUrl(raw: string): ParsedPoeNinjaCharacterUrl | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const sanitized = preEncodePoeNinjaDiscriminator(trimmed);
  let leagueRaw: string | undefined;
  let accountRaw: string | undefined;
  let charRaw: string | undefined;
  let queryRaw: string | undefined;

  const buildsMatch = POE_NINJA_BUILDS_CHAR_PATTERN.exec(sanitized);
  if (
    buildsMatch?.[1] !== undefined &&
    buildsMatch[2] !== undefined &&
    buildsMatch[3] !== undefined
  ) {
    leagueRaw = buildsMatch[1];
    accountRaw = buildsMatch[2];
    charRaw = buildsMatch[3];
    queryRaw = buildsMatch[4];
  } else {
    const profileMatch = POE_NINJA_PROFILE_CHAR_PATTERN.exec(sanitized);
    if (
      profileMatch?.[1] !== undefined &&
      profileMatch[2] !== undefined &&
      profileMatch[3] !== undefined
    ) {
      accountRaw = profileMatch[1];
      leagueRaw = profileMatch[2];
      charRaw = profileMatch[3];
      queryRaw = profileMatch[4];
    }
  }

  if (leagueRaw === undefined || accountRaw === undefined || charRaw === undefined) {
    return null;
  }

  const leagueSlug = safeDecodePoeNinjaSegment(leagueRaw, "league", trimmed);
  const account = normalizePoeNinjaAccount(
    safeDecodePoeNinjaSegment(accountRaw, "account", trimmed),
  );
  const characterName = safeDecodePoeNinjaSegment(charRaw, "character", trimmed);

  let timeMachine: string | undefined;
  let type = "exp";
  if (queryRaw !== undefined && queryRaw.length > 1) {
    const params = new URLSearchParams(queryRaw.slice(1));
    const rawTm =
      params.get("timemachine")?.trim() || params.get("timeMachine")?.trim() || undefined;
    if (rawTm !== undefined && rawTm.length > 0) {
      timeMachine = rawTm;
    }
    const rawType = params.get("type")?.trim();
    if (rawType !== undefined && rawType.length > 0) {
      type = rawType;
    }
  }

  return {
    leagueSlug,
    account,
    characterName,
    ...(timeMachine !== undefined ? { timeMachine } : {}),
    type,
  };
}

export function isPoeNinjaCharacterUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return false;
  }
  const sanitized = preEncodePoeNinjaDiscriminator(trimmed);
  return (
    POE_NINJA_BUILDS_CHAR_PATTERN.test(sanitized) || POE_NINJA_PROFILE_CHAR_PATTERN.test(sanitized)
  );
}

export function isPoeNinjaOverviewPageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!POE_NINJA_POE2_HOST_PATTERN.test(trimmed) || isPoeNinjaCharacterUrl(trimmed)) {
    return false;
  }
  const share = parseShareUrl(trimmed);
  return share?.kind !== "poe_ninja";
}

export function looksLikeLocalFilePath(raw: string): boolean {
  const s = raw.trim();
  if (
    s.length === 0 ||
    s.startsWith("<") ||
    s.includes("\n") ||
    s.includes("://") ||
    s.length >= 260
  ) {
    return false;
  }
  const low = s.toLowerCase();
  if (LOCAL_SUFFIX_RE.test(low)) {
    return true;
  }
  if (WIN_DRIVE_PREFIX_RE.test(s) || s.includes("\\")) {
    return true;
  }
  return (
    s.includes("/") &&
    !low.startsWith("pob2:") &&
    !low.startsWith("pob:") &&
    !low.startsWith("www.") &&
    !low.startsWith("pobb.") &&
    !low.startsWith("pob.codes") &&
    !low.startsWith("api.pob.codes") &&
    !low.startsWith("poe.") &&
    !low.startsWith("poe2") &&
    !low.startsWith("maxroll.") &&
    !low.startsWith("mobalytics.") &&
    !low.startsWith("solvedexile.") &&
    !low.startsWith("app.solvedexile.") &&
    !low.startsWith("d2core.")
  );
}

function isSafeShareIdSegment(id: string): boolean {
  if (id.length === 0) {
    return false;
  }
  const lower = id.toLowerCase();
  if (lower === "." || lower === ".." || lower === "raw" || /^\.+$/.test(id)) {
    return false;
  }
  return !id.includes("/") && !id.includes("\\");
}

export function parseShareUrl(rawUrl: string): {
  readonly kind: ImportSourceKind;
  readonly id?: string | undefined;
  readonly downloadUrl: string;
} | null {
  const raw = rawUrl.trim();
  if (raw.length === 0) {
    return null;
  }
  const uriMatch = POB2_URI_PATTERN.exec(raw);
  if (uriMatch?.[1] !== undefined && uriMatch[2] !== undefined) {
    const entry = ownValue(URI_DOWNLOAD_TEMPLATES, uriMatch[1].toLowerCase());
    if (entry !== undefined) {
      const id = trimOuterChars(uriMatch[2], "/");
      if (!isSafeShareIdSegment(id)) {
        return null;
      }
      return {
        kind: entry.kind,
        id,
        downloadUrl: entry.template.replace("{id}", id),
      };
    }
    return null;
  }
  const maxroll = MAXROLL_POB_PATTERN.exec(raw);
  if (maxroll?.[1] !== undefined && isSafeShareIdSegment(maxroll[1])) {
    return {
      kind: "maxroll",
      id: maxroll[1],
      downloadUrl: `https://maxroll.gg/poe2/api/pob/${maxroll[1]}`,
    };
  }
  const pobb = POBB_IN_PATTERN.exec(raw);
  if (pobb?.[1] !== undefined && isSafeShareIdSegment(pobb[1])) {
    return {
      kind: "pobb_in",
      id: pobb[1],
      downloadUrl: `https://pobb.in/pob/${pobb[1]}`,
    };
  }
  const pobCodes = POB_CODES_PATTERN.exec(raw);
  if (pobCodes?.[1] !== undefined && isSafeShareIdSegment(pobCodes[1])) {
    return {
      kind: "pob_codes",
      id: pobCodes[1],
      downloadUrl: `https://api.pob.codes/${pobCodes[1]}/raw`,
    };
  }
  const ninjaPob = POE_NINJA_POB_PATTERN.exec(raw);
  if (ninjaPob?.[1] !== undefined && isSafeShareIdSegment(ninjaPob[1])) {
    return {
      kind: "poe_ninja",
      id: ninjaPob[1],
      downloadUrl: `https://poe.ninja/poe2/pob/raw/${ninjaPob[1]}`,
    };
  }
  const poe2db = POE2DB_POB_PATTERN.exec(raw);
  if (poe2db?.[1] !== undefined && isSafeShareIdSegment(poe2db[1])) {
    return {
      kind: "poe2db",
      id: poe2db[1],
      downloadUrl: `https://poe2db.tw/pob/${poe2db[1]}/raw`,
    };
  }
  if (MOBALYTICS_POE2_PATTERN.test(raw)) {
    return { kind: "mobalytics", downloadUrl: raw };
  }
  const solvedExile = classifySolvedExileUrl(raw);
  if (solvedExile !== null && solvedExile.status === "valid") {
    return {
      kind: "solvedexile",
      id: solvedExile.id,
      downloadUrl: solvedExile.canonicalUrl,
    };
  }
  const d2core = classifyD2CoreUrl(raw);
  if (d2core !== null && d2core.status === "valid") {
    return {
      kind: "d2core",
      id: d2core.id,
      downloadUrl: d2core.canonicalUrl,
    };
  }
  const pastebin = PASTEBIN_PATTERN.exec(raw);
  if (pastebin?.[1] !== undefined) {
    return {
      kind: "pastebin",
      id: pastebin[1],
      downloadUrl: `https://pastebin.com/raw/${pastebin[1]}`,
    };
  }
  const rentry = RENTRY_PATTERN.exec(raw);
  if (rentry?.[1] !== undefined) {
    return {
      kind: "rentry",
      id: rentry[1],
      downloadUrl: `https://rentry.co/paste/${rentry[1]}/raw`,
    };
  }
  return null;
}

/**
 * Pure isomorphic classifier for PoE2 build import sources.
 * Backward-compatible with Phase 0 `pobb_in`, `poe_ninja`, `xml`, `pob_code`, and `unknown` outputs.
 */
export function classifyImportInput(rawInput: string): ParsedImportSource {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return { kind: "unknown", normalized: "" };
  }

  if (isWeGameShareUrl(trimmed)) {
    return { kind: "wegame", normalized: trimmed };
  }

  if (isMaxrollPlannerUrl(trimmed)) {
    return { kind: "maxroll", normalized: trimmed };
  }

  const pobbMatch = POBB_IN_PATTERN.exec(trimmed);
  if (pobbMatch?.[1] !== undefined && isSafeShareIdSegment(pobbMatch[1])) {
    return {
      kind: "pobb_in",
      normalized: `https://pobb.in/${pobbMatch[1]}`,
      id: pobbMatch[1],
    };
  }

  const solvedExile = classifySolvedExileUrl(trimmed);
  if (solvedExile !== null) {
    if (solvedExile.status === "valid") {
      return {
        kind: "solvedexile",
        normalized: solvedExile.canonicalUrl,
        id: solvedExile.id,
        downloadUrl: solvedExile.canonicalUrl,
      };
    }
    return { kind: "solvedexile", normalized: trimmed };
  }

  const d2core = classifyD2CoreUrl(trimmed);
  if (d2core !== null) {
    if (d2core.status === "valid") {
      return {
        kind: "d2core",
        normalized: d2core.canonicalUrl,
        id: d2core.id,
        downloadUrl: d2core.canonicalUrl,
      };
    }
    return { kind: "d2core", normalized: trimmed };
  }

  const passiveTree = classifyPassiveTreeUrl(trimmed);
  if (passiveTree !== null) {
    return passiveTree.status === "valid"
      ? { kind: "passive_tree_url", normalized: trimmed, id: passiveTree.payload }
      : { kind: "passive_tree_url", normalized: trimmed };
  }

  const parsedShare = parseShareUrl(trimmed);
  if (parsedShare !== null) {
    return {
      kind: parsedShare.kind,
      normalized: trimmed,
      ...(parsedShare.id !== undefined ? { id: parsedShare.id } : {}),
      downloadUrl: parsedShare.downloadUrl,
    };
  }

  if (POE_NINJA_POE2_HOST_PATTERN.test(trimmed)) {
    return { kind: "poe_ninja", normalized: trimmed };
  }

  if (trimmed.startsWith("<PathOfBuilding") || trimmed.startsWith("<?xml")) {
    return { kind: "xml", normalized: trimmed };
  }

  if (POB_CODE_PATTERN.test(trimmed)) {
    return { kind: "pob_code", normalized: trimmed };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return { kind: "https_url", normalized: trimmed, downloadUrl: trimmed };
  }

  if (looksLikeLocalFilePath(trimmed)) {
    return { kind: "local_file", normalized: trimmed };
  }

  return { kind: "unknown", normalized: trimmed };
}

export function looksLikeHtmlChallengePage(text: string): boolean {
  const head = text.slice(0, 512).trimStart().toLowerCase();
  return (
    head.startsWith("<!doctype html") ||
    head.startsWith("<html") ||
    head.startsWith("<!--") ||
    head.includes("<title>just a moment") ||
    head.includes("cf-browser-verification") ||
    (head.includes("<head>") && head.includes("<body>"))
  );
}

export interface DecodedBuildPayload {
  readonly xml: string;
  readonly code: string;
}

export const INLINE_SHARE_CODE_WRAPPER_KEYS = [
  "pobCode",
  "code",
  "buildCode",
  "data",
  "xml",
] as const;

const REMOTE_HTTP_SITE_KINDS: ReadonlySet<string> = new Set([
  "pobb_in",
  "pob_codes",
  "poe2db",
  "poe_ninja",
  "maxroll",
  "mobalytics",
  "solved_exile",
  "solvedexile",
  "pastebin",
  "rentry",
  "https_share",
  "https_share_url",
  "d2core",
]);

function isRemoteHttpSiteKind(siteKind: string): boolean {
  const low = siteKind.trim().toLowerCase();
  return REMOTE_HTTP_SITE_KINDS.has(low) || low.startsWith("http://") || low.startsWith("https://");
}

export interface DecodeBuildPayloadOptions {
  readonly isHttpSource?: boolean | undefined;
}

/**
 * Pure decoder for inline PoB2 XML, JSON-wrapped share codes, or base64url zlib/gzip share codes.
 * Hard-blocks PoE1 `<PathOfBuilding>` XML with `POE2-CROSS-GAME-BLOCK` (exit 1).
 */
export function decodeBuildPayloadPure(
  body: string,
  siteKind: string,
  sourceHint?: string | undefined,
  options?: DecodeBuildPayloadOptions | undefined,
): DecodedBuildPayload {
  let text = body.trim();
  if (text.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Empty build response body from '${siteKind}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (text.length > MAX_SHARE_XML_BYTES) {
    throw new AppError(
      "POE2-ZIP-BOMB",
      "SecurityBlock",
      `Build XML from '${siteKind}' exceeded ${Math.floor(MAX_SHARE_XML_BYTES / (1024 * 1024))} MiB limit.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (looksLikeHtmlChallengePage(text)) {
    const isHttpSource = options?.isHttpSource ?? isRemoteHttpSiteKind(siteKind);
    if (isHttpSource) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `[POE2-FETCH-BLOCKED] '${siteKind}' returned an HTML page (anti-bot / Cloudflare challenge or invalid link). Export the PoB2 share code manually and pass it to 'pob2 load'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    throw new AppError(
      "POE2-INVALID-XML",
      "ImportError",
      `Input '${siteKind}' contains an HTML page instead of PoB2 <PathOfBuilding2> XML or a share code. Export the build as PoB2 XML or a share code and pass it to 'pob2 load' or 'pob2 import'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (text.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const rec = Object.entries(parsed);
        for (const wanted of INLINE_SHARE_CODE_WRAPPER_KEYS) {
          const hit = rec.find(([k]) => k === wanted);
          if (hit !== undefined && typeof hit[1] === "string" && hit[1].trim().length > 0) {
            text = hit[1].trim();
            break;
          }
        }
      }
    } catch {
      // Fall through to share-code/XML validation.
    }
  }

  const effHint = sourceHint ?? siteKind;
  if (text.trimStart().startsWith("<")) {
    validateBuildXml(text, { expectedGame: "poe2", sourceHint: effHint });
    return { xml: text, code: xmlToShareCode(text) };
  }

  const decoded = shareCodeToXml(text);
  if (!decoded.includes("<PathOfBuilding")) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Response from '${siteKind}' did not contain a valid PoB2 share code or XML.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  validateBuildXml(decoded, { expectedGame: "poe2", sourceHint: effHint });
  return { xml: decoded, code: text };
}

export function validateImportUrlGate(rawUrl: string): void {
  const trimmed = rawUrl.trim();
  const low = trimmed.toLowerCase();
  if (
    trimmed.includes("://") ||
    low.startsWith("pob:") ||
    low.startsWith("pob2:") ||
    low.startsWith("www.") ||
    low.startsWith("poe") ||
    low.startsWith("pathofexile") ||
    low.startsWith("maxroll.") ||
    low.startsWith("pobb.") ||
    low.startsWith("pob.codes") ||
    low.startsWith("api.pob.codes") ||
    low.startsWith("mobalytics.") ||
    low.startsWith("d2core.")
  ) {
    validateUrl(trimmed, { expectedGame: "poe2", cliSubcommand: "import" });
  }
}
