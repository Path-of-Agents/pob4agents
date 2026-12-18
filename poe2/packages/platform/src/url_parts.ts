// SPDX-License-Identifier: GPL-3.0-only
export const HOST_PORT_RE = /^(\[[0-9a-fA-F:]+\]|[^:\s]+)(?::([^/]*))?$/;

export interface HttpUrlParts {
  readonly scheme: "http" | "https";
  readonly authority: string;
  readonly rest: string;
}

export function splitHttpSchemeAuthorityRest(cleaned: string): HttpUrlParts | null {
  const sepIdx = cleaned.indexOf("://");
  if (sepIdx < 0) {
    return null;
  }
  const schemeLower = cleaned.slice(0, sepIdx).toLowerCase();
  if (schemeLower !== "http" && schemeLower !== "https") {
    return null;
  }
  const authorityStart = sepIdx + 3;
  let authorityEnd = cleaned.length;
  for (let i = authorityStart; i < cleaned.length; i += 1) {
    const code = cleaned.charCodeAt(i);
    if (code === 47 || code === 63 || code === 35) {
      authorityEnd = i;
      break;
    }
  }
  if (authorityEnd === authorityStart) {
    return null;
  }
  return {
    scheme: schemeLower,
    authority: cleaned.slice(authorityStart, authorityEnd),
    rest: cleaned.slice(authorityEnd),
  };
}

export function hasControlOrWhitespace(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return /\s/.test(text);
}
