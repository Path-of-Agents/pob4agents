// SPDX-License-Identifier: GPL-3.0-only

const TREE_DIR_VER_RE = /^(\d+)_(\d+)(?:_([a-z0-9]+))?$/i;

interface ParsedTreeVersion {
  readonly major: number;
  readonly minor: number;
  readonly suffix: string | null;
}

function parseTreeVersion(version: string): ParsedTreeVersion | null {
  const match = TREE_DIR_VER_RE.exec(version.trim());
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return null;
  }
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) {
    return null;
  }
  const rawSuffix = match[3];
  return {
    major,
    minor,
    suffix: rawSuffix !== undefined ? rawSuffix.toLowerCase() : null,
  };
}

export function parseTreeVersionTuple(version: string): readonly [number, number] | null {
  const parsed = parseTreeVersion(version);
  return parsed === null ? null : ([parsed.major, parsed.minor] as const);
}

const SUFFIX_SEG_RE = /\d+|[a-z]+/g;

function compareTreeSuffixes(a: string, b: string): number {
  const partsA = a.match(SUFFIX_SEG_RE) ?? [];
  const partsB = b.match(SUFFIX_SEG_RE) ?? [];
  const len = Math.min(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    const sa = partsA[i] ?? "";
    const sb = partsB[i] ?? "";
    if (sa === sb) {
      continue;
    }
    const aIsNum = sa.charCodeAt(0) >= 48 && sa.charCodeAt(0) <= 57;
    const bIsNum = sb.charCodeAt(0) >= 48 && sb.charCodeAt(0) <= 57;
    if (aIsNum && bIsNum) {
      const na = sa.replace(/^0+/, "") || "0";
      const nb = sb.replace(/^0+/, "") || "0";
      if (na.length !== nb.length) {
        return na.length < nb.length ? -1 : 1;
      }
      if (na !== nb) {
        return na < nb ? -1 : 1;
      }
      if (sa.length !== sb.length) {
        return sa.length < sb.length ? -1 : 1;
      }
      continue;
    }
    return sa < sb ? -1 : 1;
  }
  return partsA.length < partsB.length ? -1 : partsA.length > partsB.length ? 1 : 0;
}

export function compareTreeVersions(a: string, b: string): number {
  const pa = parseTreeVersion(a);
  const pb = parseTreeVersion(b);
  if (pa === null && pb === null) {
    return 0;
  }
  if (pa === null) {
    return -1;
  }
  if (pb === null) {
    return 1;
  }
  if (pa.major !== pb.major) {
    return pa.major < pb.major ? -1 : 1;
  }
  if (pa.minor !== pb.minor) {
    return pa.minor < pb.minor ? -1 : 1;
  }
  if (pa.suffix === pb.suffix) {
    return 0;
  }
  if (pa.suffix === null) {
    return 1;
  }
  if (pb.suffix === null) {
    return -1;
  }
  return compareTreeSuffixes(pa.suffix, pb.suffix);
}

export function selectLatestTreeVersion(
  availableVersions: readonly string[],
  defaultVersion = "1_0",
): string {
  let best: string | null = null;
  for (const raw of availableVersions) {
    const trimmed = raw.trim();
    if (parseTreeVersionTuple(trimmed) === null) {
      continue;
    }
    if (best === null || compareTreeVersions(trimmed, best) > 0) {
      best = trimmed;
    }
  }
  return best ?? defaultVersion;
}
