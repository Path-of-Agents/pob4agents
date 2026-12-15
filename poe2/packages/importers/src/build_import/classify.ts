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
  validateBuildXml,
  validateUrl,
  xmlToShareCode,
} from "@pob4agents/core";
import { classifyD2CoreUrl } from "./d2core/url.js";
import { classifyPassiveTreeUrl } from "./passive_tree_url.js";
import { classifySolvedExileUrl } from "./solved_exile_pure.js";

export type ImportSourceKind =
  | "pobb_in"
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
  poeninja: { kind: "poe_ninja", template: "https://poe.ninja/poe2/pob/raw/{id}" },
  poe2db: { kind: "poe2db", template: "https://poe2db.tw/pob/{id}/raw" },
  maxroll: { kind: "maxroll", template: "https://maxroll.gg/poe2/api/pob/{id}" },
  pastebin: { kind: "pastebin", template: "https://pastebin.com/raw/{id}" },
  rentry: { kind: "rentry", template: "https://rentry.co/paste/{id}/raw" },
};

export function isWeGameShareUrl(raw: string): boolean {
  return raw.trim().toLowerCase().includes("wegame.com.cn/helper/poe2");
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
    !low.startsWith("www.") &&
    !low.startsWith("pobb.") &&
    !low.startsWith("poe.") &&
    !low.startsWith("poe2") &&
    !low.startsWith("maxroll.") &&
    !low.startsWith("mobalytics.") &&
    !low.startsWith("solvedexile.") &&
    !low.startsWith("app.solvedexile.") &&
    !low.startsWith("d2core.")
  );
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
      return {
        kind: entry.kind,
        id,
        downloadUrl: entry.template.replace("{id}", id),
      };
    }
    return null;
  }
  const maxroll = MAXROLL_POB_PATTERN.exec(raw);
  if (maxroll?.[1] !== undefined) {
    return {
      kind: "maxroll",
      id: maxroll[1],
      downloadUrl: `https://maxroll.gg/poe2/api/pob/${maxroll[1]}`,
    };
  }
  const pobb = POBB_IN_PATTERN.exec(raw);
  if (pobb?.[1] !== undefined) {
    return {
      kind: "pobb_in",
      id: pobb[1],
      downloadUrl: `https://pobb.in/pob/${pobb[1]}`,
    };
  }
  const ninjaPob = POE_NINJA_POB_PATTERN.exec(raw);
  if (ninjaPob?.[1] !== undefined && ninjaPob[1].toLowerCase() !== "raw") {
    return {
      kind: "poe_ninja",
      id: ninjaPob[1],
      downloadUrl: `https://poe.ninja/poe2/pob/raw/${ninjaPob[1]}`,
    };
  }
  const poe2db = POE2DB_POB_PATTERN.exec(raw);
  if (
    poe2db?.[1] !== undefined &&
    poe2db[1] !== "." &&
    poe2db[1] !== ".." &&
    poe2db[1].toLowerCase() !== "raw"
  ) {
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

  const pobbMatch = POBB_IN_PATTERN.exec(trimmed);
  if (pobbMatch?.[1] !== undefined) {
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

const TREE_BLOCK_RE = /<Tree\b([^>]*)>([\s\S]*?)<\/Tree\s*>/i;
const EMPTY_TREE_RE = /<Tree\b[^>]*\/>/i;
const SPEC_ATTRS_RE = /<Spec\b([^>]*)>/gi;
const ACTIVE_SPEC_ATTR_RE = /\bactiveSpec\s*=\s*["']\s*(\d+)\s*["']/i;
const NODES_ATTR_RE = /\bnodes\s*=\s*["']([^"']*)["']/i;
const FIRST_SPEC_NODES_RE = /<Spec\b[^>]*\bnodes\s*=\s*["']([^"']*)["']/i;

function stripXmlCommentsOnce(text: string): string {
  let out = "";
  let cursor = 0;
  let removed = false;
  while (cursor < text.length) {
    const open = text.indexOf("<!--", cursor);
    if (open === -1) {
      out += text.slice(cursor);
      break;
    }
    const close = text.indexOf("-->", open + 4);
    if (close === -1) {
      out += text.slice(cursor);
      break;
    }
    out += text.slice(cursor, open);
    cursor = close + 3;
    removed = true;
  }
  return removed ? out : text;
}

function collapseDeepXmlCommentSplices(text: string): string {
  const out: number[] = [];
  let openPos = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    out.push(ch);
    const n = out.length;
    if (openPos === -1) {
      if (ch === 45 && n >= 4 && out[n - 4] === 60 && out[n - 3] === 33 && out[n - 2] === 45) {
        openPos = n - 4;
      }
    } else if (ch === 62 && n - openPos >= 7 && out[n - 3] === 45 && out[n - 2] === 45) {
      out.length = openPos;
      openPos = -1;
    }
  }
  let result = "";
  const chunkSize = 8192;
  for (let start = 0; start < out.length; start += chunkSize) {
    result += String.fromCharCode(...out.slice(start, start + chunkSize));
  }
  return result;
}

/**
 * Strip `<!-- ... -->` XML comments in linear time, matching fixed-point removal across
 * nested splice boundaries while guaranteeing zero residual complete comments.
 */
function stripXmlComments(xmlText: string): string {
  let cur = xmlText;
  for (let pass = 0; pass < 8; pass += 1) {
    if (!cur.includes("<!--")) {
      return cur;
    }
    const next = stripXmlCommentsOnce(cur);
    if (next === cur) {
      return cur;
    }
    cur = next;
  }
  return cur.includes("<!--") ? collapseDeepXmlCommentSplices(cur) : cur;
}

/**
 * Attributes of the active `<Spec>`: the `<Tree activeSpec>`-th of all specs
 * in the tree (the first when out of range), as PoB and the oracle pick it.
 */
export function findActiveSpecAttrs(xmlText: string): string | undefined {
  const xml = stripXmlComments(xmlText);
  const tree = TREE_BLOCK_RE.exec(xml);
  if (tree === null) {
    // `<Tree/>` has no specs; undefined means there is no complete <Tree> at all.
    return EMPTY_TREE_RE.test(xml) ? "" : undefined;
  }
  const specs = [...(tree[2] ?? "").matchAll(SPEC_ATTRS_RE)].map((m) => m[1] ?? "");
  const rawActive = ACTIVE_SPEC_ATTR_RE.exec(tree[1] ?? "")?.[1];
  const activeIdx = rawActive !== undefined ? Number.parseInt(rawActive, 10) : 1;
  return (activeIdx >= 1 && activeIdx <= specs.length ? specs[activeIdx - 1] : specs[0]) ?? "";
}

/** Sorted passive node ids of the active spec. */
export function extractActiveSpecNodeIds(xmlText: string): number[] {
  if (!xmlText.includes("<Spec")) {
    return [];
  }
  const activeAttrs = findActiveSpecAttrs(xmlText);
  // No complete <Tree> (missing, or cut off as in a truncated file): take the
  // first spec with nodes, as the oracle does when the XML does not parse.
  const chosen =
    activeAttrs !== undefined
      ? (NODES_ATTR_RE.exec(activeAttrs)?.[1] ?? "")
      : (FIRST_SPEC_NODES_RE.exec(xmlText)?.[1] ?? "");
  const seen = new Set<number>();
  const numRe = /\d+/g;
  let nm = numRe.exec(chosen);
  while (nm !== null) {
    seen.add(Number.parseInt(nm[0], 10));
    nm = numRe.exec(chosen);
  }
  return [...seen].sort((a, b) => a - b);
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

/**
 * Pure decoder for inline PoB2 XML, JSON-wrapped share codes, or base64url zlib/gzip share codes.
 * Hard-blocks PoE1 `<PathOfBuilding>` XML with `POE2-CROSS-GAME-BLOCK` (exit 1).
 */
export function decodeBuildPayloadPure(
  body: string,
  siteKind: string,
  sourceHint?: string | undefined,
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
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `[POE2-FETCH-BLOCKED] '${siteKind}' returned an HTML page (anti-bot / Cloudflare challenge or invalid link). Export the PoB2 share code manually and pass it to 'pob2 load'.`,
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
    low.startsWith("mobalytics.") ||
    low.startsWith("d2core.")
  ) {
    validateUrl(trimmed, { expectedGame: "poe2", cliSubcommand: "import" });
  }
}
