// SPDX-License-Identifier: GPL-3.0-only

const FORBIDDEN_INTERNAL_FLAG_RE =
  /(?:--(?:red-text-ack|autonomous|custom-mods)(?:[=\s]+\S+)?|\bgateKey\s*[:=]\s*[`'"A-Za-z0-9_-]+)/gi;
const JUDGMENTAL_WORDING_RE = /(?:造假率|水分率)/g;

const COMMON_BARE_TLDS: ReadonlySet<string> = new Set([
  "com",
  "cn",
  "net",
  "org",
  "io",
  "gg",
  "tv",
  "tw",
  "jp",
  "kr",
  "uk",
  "de",
  "fr",
  "me",
  "in",
  "cc",
  "co",
  "win",
  "app",
  "dev",
  "xyz",
  "top",
  "site",
  "live",
  "info",
  "biz",
  "edu",
  "gov",
  "codes",
  "ai",
  "pro",
  "vip",
  "club",
  "shop",
  "online",
  "link",
  "page",
  "moe",
  "ninja",
  "wiki",
  "fun",
  "icu",
  "tech",
]);

const ASCII_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ALPHA_TLD_RE = /^[a-z]{2,24}$/;
const PORT_DIGITS_RE = /^\d{1,5}$/;

function isAsciiAlnumCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isBareHostCharCode(code: number): boolean {
  return isAsciiAlnumCode(code) || code === 46 || code === 45 || code === 95;
}

function isUrlStopChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  // Whitespace/control, Unicode punctuation/quotes/dashes/ellipsis (>= 0x2000) & CJK, or ASCII delimiters.
  if (code <= 32 || code >= 0x2000) return true;
  return (
    ch === "(" ||
    ch === ")" ||
    ch === "[" ||
    ch === "]" ||
    ch === "{" ||
    ch === "}" ||
    ch === "<" ||
    ch === ">" ||
    ch === '"' ||
    ch === "'" ||
    ch === "`" ||
    ch === "," ||
    ch === ";" ||
    ch === "|"
  );
}

function trimTrailingSentencePunct(input: string, start: number, end: number): number {
  let cur = end;
  while (cur > start && ".!?:".includes(input[cur - 1] ?? "")) {
    cur -= 1;
  }
  return cur;
}

function matchSchemeLenAt(input: string, i: number): number {
  const rem = input.length - i;
  if (rem >= 8 && input.slice(i, i + 8).toLowerCase() === "https://") return 8;
  if (rem >= 7 && input.slice(i, i + 7).toLowerCase() === "http://") return 7;
  return 0;
}

function isValidBareHost(rawHost: string): {
  readonly ok: boolean;
  readonly tld: string;
  readonly labelCount: number;
} {
  const host = rawHost.toLowerCase();
  const labels = host.split(".");
  if (labels.length < 2) return { ok: false, tld: "", labelCount: 0 };
  for (const label of labels) {
    if (!ASCII_LABEL_RE.test(label)) return { ok: false, tld: "", labelCount: 0 };
  }
  const tld = labels[labels.length - 1] ?? "";
  return { ok: ALPHA_TLD_RE.test(tld), tld, labelCount: labels.length };
}

/**
 * Linear O(n), non-backtracking (CodeQL ReDoS-safe) URL & bare-domain scrubber for QQ 40054010.
 * Detects `http(s)://` anywhere, `www.` after any non-alphanumeric prefix, and bare domains
 * after any non-`[A-Za-z0-9._-]` boundary while preserving `1.0`, `v0.3.2`, `1.25x`, `A/B`.
 */
function scrubUrlsLinear(input: string): string {
  const out: string[] = [];
  let i = 0;
  const n = input.length;
  while (i < n) {
    const schemeLen = matchSchemeLenAt(input, i);
    if (schemeLen > 0) {
      let j = i + schemeLen;
      while (j < n && !isUrlStopChar(input[j] ?? "")) j += 1;
      const end = trimTrailingSentencePunct(input, i + schemeLen, j);
      out.push("[链接已省略]");
      i = end;
      continue;
    }

    const prevCode = i > 0 ? input.charCodeAt(i - 1) : 0;
    if (
      (i === 0 || !isAsciiAlnumCode(prevCode)) &&
      n - i >= 5 &&
      input.slice(i, i + 4).toLowerCase() === "www." &&
      isAsciiAlnumCode(input.charCodeAt(i + 4))
    ) {
      let j = i + 4;
      while (j < n && !isUrlStopChar(input[j] ?? "")) j += 1;
      const end = trimTrailingSentencePunct(input, i + 4, j);
      const token = input.slice(i, end);
      const hasSecondDot = token.indexOf(".", 4) > 4;
      const hasSlash = token.indexOf("/", 4) > 4;
      if (hasSecondDot || hasSlash) {
        out.push("[外部站点]");
        i = end;
        continue;
      }
    }

    const chCode = input.charCodeAt(i);
    if (isAsciiAlnumCode(chCode) && (i === 0 || !isBareHostCharCode(prevCode))) {
      let h = i;
      while (h < n && isBareHostCharCode(input.charCodeAt(h))) h += 1;
      const rawHostSpan = input.slice(i, h);
      const lowerSpan = rawHostSpan.toLowerCase();
      // Preserve embedded http(s):// immediately glued after ASCII letters (e.g. `foohttps://...`).
      if (input.startsWith("://", h)) {
        const suffixLen = lowerSpan.endsWith("https") ? 5 : lowerSpan.endsWith("http") ? 4 : 0;
        if (suffixLen > 0 && rawHostSpan.length > suffixLen) {
          out.push(rawHostSpan.slice(0, rawHostSpan.length - suffixLen));
          i = h - suffixLen;
          continue;
        }
      }

      let hostTrimEnd = h;
      while (hostTrimEnd > i && input[hostTrimEnd - 1] === ".") hostTrimEnd -= 1;
      let afterHost = hostTrimEnd;
      if (afterHost === h && h < n && input[h] === ":" && !input.startsWith("://", h)) {
        let p = h + 1;
        while (p < n && input.charCodeAt(p) >= 48 && input.charCodeAt(p) <= 57) p += 1;
        if (p > h + 1 && PORT_DIGITS_RE.test(input.slice(h + 1, p))) {
          afterHost = p;
        }
      }

      const hostCheck = isValidBareHost(input.slice(i, hostTrimEnd));
      const nextCh = afterHost < n ? (input[afterHost] ?? "") : "";
      const hasSlashPath = nextCh === "/";
      const hasQueryOrHash = nextCh === "?" || nextCh === "#";
      const shouldScrubBare =
        hostCheck.ok &&
        (hasSlashPath || COMMON_BARE_TLDS.has(hostCheck.tld) || hostCheck.labelCount >= 3);
      if (shouldScrubBare) {
        let j = afterHost;
        if (hasSlashPath || hasQueryOrHash) {
          while (j < n && !isUrlStopChar(input[j] ?? "")) j += 1;
        }
        const end = trimTrailingSentencePunct(input, i, j);
        out.push("[外部站点]");
        i = end;
        continue;
      }

      out.push(rawHostSpan);
      i = h;
      continue;
    }

    out.push(input[i] ?? "");
    i += 1;
  }
  return out.join("");
}

export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export function truncateUtf8Codepoints(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const suffix = "…";
  const budget = Math.max(0, maxBytes - utf8Bytes(suffix));
  let used = 0;
  let cut = 0;
  for (const ch of text) {
    const cb = utf8Bytes(ch);
    if (used + cb > budget) break;
    used += cb;
    cut += ch.length;
  }
  return `${text.slice(0, cut)}${suffix}`;
}

/**
 * Hard user-facing sanitizer:
 * - Always strips internal `gateKey` and `--red-text-ack` / `--autonomous` / `--custom-mods`
 * - Always strips judgmental "造假率/水分率" wording
 * - In QQ projection, scrubs every `http(s)://`, `www.*`, and bare domain linearly (QQ 40054010)
 */
export function sanitizeVetCardText(
  raw: string,
  options: { readonly stripUrls: boolean; readonly internalGateKey?: string | undefined },
): string {
  let out = raw
    .replace(FORBIDDEN_INTERNAL_FLAG_RE, "")
    .replace(JUDGMENTAL_WORDING_RE, "条件/场景差");
  if (options.internalGateKey !== undefined && options.internalGateKey.length >= 6) {
    out = out.replaceAll(options.internalGateKey, "");
  }
  if (options.stripUrls) {
    out = scrubUrlsLinear(out);
  }
  return out
    .split("\n")
    .map((ln) => ln.replace(/[ \t]{2,}/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
