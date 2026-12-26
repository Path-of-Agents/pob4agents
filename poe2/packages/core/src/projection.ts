// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "./errors.js";
import { isPrototypePollutionKey } from "./guards.js";
import { echoArg } from "./text.js";

const DEFAULT_ENVELOPE_KEYS: readonly string[] = ["ok", "game"] as const;

export interface ProjectFieldsOptions {
  readonly sections?: readonly string[];
  readonly allowedSections?: readonly string[];
  readonly envelopeKeys?: readonly string[];
}

export interface ProjectPayloadOptions {
  readonly sectionsRaw?: string | null | undefined;
  readonly fieldsRaw?: string | null | undefined;
  readonly allowedSections?: readonly string[] | undefined;
  readonly envelopeKeys?: readonly string[] | undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseCsvTokens(raw: string | null | undefined): readonly string[] {
  if (raw === undefined || raw === null || raw.trim().length === 0) {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const tok = part.trim();
    if (tok.length > 0 && !seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

function resolveKeyCaseInsensitive(
  mapping: Readonly<Record<string, unknown>>,
  target: string,
): string | null {
  if (Object.hasOwn(mapping, target)) {
    return target;
  }
  const lower = target.toLowerCase();
  for (const key of Object.keys(mapping)) {
    if (key.toLowerCase() === lower) {
      return key;
    }
  }
  return null;
}

const DEFAULT_MAX_AVAILABLE_FIELD_PATHS = 40;
const MAX_ARRAY_SAMPLES_FOR_FIELDS = 5;
const MAX_ERROR_MESSAGE_FIELD_PREVIEW = 15;

function scoreFieldPathRelevance(
  pathStr: string,
  firstSeg: string,
  lastSeg: string,
  parentPrefix: string,
): number {
  const low = pathStr.toLowerCase();
  if (parentPrefix.length > 0 && low.startsWith(`${parentPrefix}.`)) {
    return 0;
  }
  const parts = low.split(".");
  if (
    firstSeg.length > 0 &&
    (low.startsWith(firstSeg) || parts.some((p) => p.startsWith(firstSeg)))
  ) {
    return 1;
  }
  if (
    lastSeg.length > 0 &&
    lastSeg !== firstSeg &&
    parts.some((p) => p.startsWith(lastSeg) || (lastSeg.length >= 2 && p.includes(lastSeg)))
  ) {
    return 2;
  }
  if (firstSeg.length >= 2 && low.includes(firstSeg)) {
    return 3;
  }
  return parts.length === 1 ? 4 : 5;
}

function collectAvailableFieldPaths(
  root: Readonly<Record<string, unknown>>,
  invalidPath: string,
  maxPaths = DEFAULT_MAX_AVAILABLE_FIELD_PATHS,
): readonly string[] {
  const collected = new Set<string>();
  for (const key of Object.keys(root)) {
    if (isPrototypePollutionKey(key)) {
      continue;
    }
    collected.add(key);
    const val = root[key];
    if (isPlainRecord(val)) {
      for (const subKey of Object.keys(val)) {
        if (!isPrototypePollutionKey(subKey)) {
          collected.add(`${key}.${subKey}`);
        }
      }
    } else if (Array.isArray(val)) {
      let sampled = 0;
      for (const item of val) {
        if (!isPlainRecord(item)) {
          continue;
        }
        for (const subKey of Object.keys(item)) {
          if (!isPrototypePollutionKey(subKey)) {
            collected.add(`${key}.${subKey}`);
          }
        }
        sampled += 1;
        if (sampled >= MAX_ARRAY_SAMPLES_FOR_FIELDS) {
          break;
        }
      }
    }
  }

  const invalidSegs = invalidPath
    .split(".")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  const firstSeg = invalidSegs[0] ?? "";
  const lastSeg = invalidSegs[invalidSegs.length - 1] ?? "";
  const parentPrefix = invalidSegs.length > 1 ? invalidSegs.slice(0, -1).join(".") : "";

  const ranked = [...collected].map((pathStr) => ({
    pathStr,
    tier: scoreFieldPathRelevance(pathStr, firstSeg, lastSeg, parentPrefix),
  }));
  ranked.sort((a, b) => {
    if (a.tier !== b.tier) {
      return a.tier - b.tier;
    }
    return a.pathStr.localeCompare(b.pathStr);
  });
  return ranked.slice(0, maxPaths).map((r) => r.pathStr);
}

function formatAvailableFieldsClause(availableFields: readonly string[]): string {
  if (availableFields.length === 0) {
    return "";
  }
  const preview = availableFields.slice(0, MAX_ERROR_MESSAGE_FIELD_PREVIEW);
  const suffix =
    availableFields.length > preview.length ? `, ... (${availableFields.length} shown)` : "";
  return ` Available 1st/2nd-level fields: ${preview.join(", ")}${suffix}.`;
}

function formatAvailableFieldsHint(availableFields: readonly string[]): string | undefined {
  if (availableFields.length === 0) {
    return undefined;
  }
  return `Available 1st/2nd-level fields (${availableFields.length}): ${availableFields.join(", ")}.`;
}

function extractPathValue(
  data: unknown,
  segments: readonly string[],
  fullPath: string,
  prefix: string,
  rootPayload: Readonly<Record<string, unknown>>,
): unknown {
  const head = segments[0];
  if (head === undefined) {
    return data;
  }
  if (isPrototypePollutionKey(head)) {
    const availableFields = collectAvailableFieldPaths(rootPayload, fullPath);
    const hint = formatAvailableFieldsHint(availableFields);
    throw new AppError(
      "POE2-INVALID-FIELD",
      "InvalidField",
      `[POE2-INVALID-FIELD] Forbidden field segment '${echoArg(head)}' in '${echoArg(fullPath)}'.${formatAvailableFieldsClause(availableFields)}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        ...(hint !== undefined ? { hint } : {}),
        details: { field: echoArg(fullPath), segment: echoArg(head), availableFields },
      },
    );
  }
  const tail = segments.slice(1);

  if (isPlainRecord(data)) {
    const matched = resolveKeyCaseInsensitive(data, head);
    if (matched === null) {
      const validKeys = Object.keys(data).sort();
      const availableFields = collectAvailableFieldPaths(rootPayload, fullPath);
      const hint = formatAvailableFieldsHint(availableFields);
      const loc = prefix.length > 0 ? ` under '${prefix}'` : "";
      const validText = validKeys.length > 0 ? validKeys.join(", ") : "(none)";
      throw new AppError(
        "POE2-INVALID-FIELD",
        "InvalidField",
        `[POE2-INVALID-FIELD] Unknown field '${echoArg(fullPath)}' (segment '${echoArg(head)}' not found${loc}). Valid keys: ${validText}.${formatAvailableFieldsClause(availableFields)}`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          ...(hint !== undefined ? { hint } : {}),
          details: { field: echoArg(fullPath), segment: echoArg(head), validKeys, availableFields },
        },
      );
    }
    const nextPrefix = prefix.length > 0 ? `${prefix}.${matched}` : matched;
    return extractPathValue(data[matched], tail, fullPath, nextPrefix, rootPayload);
  }

  if (Array.isArray(data)) {
    const projectedItems: unknown[] = [];
    for (const item of data) {
      if (isPlainRecord(item)) {
        const matched = resolveKeyCaseInsensitive(item, head);
        if (matched !== null) {
          projectedItems.push(
            extractPathValue(item[matched], tail, fullPath, `${prefix}[].${matched}`, rootPayload),
          );
        }
      }
    }
    if (projectedItems.length === 0 && data.length > 0) {
      const keySet = new Set<string>();
      for (const item of data) {
        if (isPlainRecord(item)) {
          for (const key of Object.keys(item)) {
            keySet.add(key);
          }
        }
      }
      const sampleKeys = [...keySet].sort();
      const availableFields = collectAvailableFieldPaths(rootPayload, fullPath);
      const hint = formatAvailableFieldsHint(availableFields);
      const validText = sampleKeys.length > 0 ? sampleKeys.join(", ") : "(none)";
      throw new AppError(
        "POE2-INVALID-FIELD",
        "InvalidField",
        `[POE2-INVALID-FIELD] Unknown field '${echoArg(fullPath)}' on list items under '${prefix}'. Valid item keys: ${validText}.${formatAvailableFieldsClause(availableFields)}`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          ...(hint !== undefined ? { hint } : {}),
          details: {
            field: echoArg(fullPath),
            segment: echoArg(head),
            validKeys: sampleKeys,
            availableFields,
          },
        },
      );
    }
    return projectedItems;
  }

  const availableFields = collectAvailableFieldPaths(rootPayload, fullPath);
  const hint = formatAvailableFieldsHint(availableFields);
  throw new AppError(
    "POE2-INVALID-FIELD",
    "InvalidField",
    `[POE2-INVALID-FIELD] Cannot traverse '${echoArg(fullPath)}' through non-object value at '${prefix}'.${formatAvailableFieldsClause(availableFields)}`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      ...(hint !== undefined ? { hint } : {}),
      details: { field: echoArg(fullPath), prefix, availableFields },
    },
  );
}

function canonicalPathParts(
  source: Readonly<Record<string, unknown>>,
  segments: readonly string[],
): string[] {
  const out: string[] = [];
  let cursor: unknown = source;
  for (const seg of segments) {
    if (isPlainRecord(cursor)) {
      const matched = resolveKeyCaseInsensitive(cursor, seg);
      if (matched !== null) {
        out.push(matched);
        cursor = cursor[matched];
        continue;
      }
    } else if (Array.isArray(cursor)) {
      let arrayMatched: string | null = null;
      let nextVal: unknown;
      for (const item of cursor) {
        if (isPlainRecord(item)) {
          const matched = resolveKeyCaseInsensitive(item, seg);
          if (matched !== null) {
            arrayMatched = matched;
            nextVal = item[matched];
            break;
          }
        }
      }
      if (arrayMatched !== null) {
        out.push(arrayMatched);
        cursor = nextVal;
        continue;
      }
    }
    out.push(seg);
    cursor = undefined;
  }
  return out;
}

function writePath(
  target: Record<string, unknown>,
  segments: readonly string[],
  value: unknown,
): void {
  let cursor = target;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const segment = segments[i];
    if (segment === undefined || isPrototypePollutionKey(segment)) {
      return;
    }
    const existing = Object.hasOwn(cursor, segment) ? cursor[segment] : undefined;
    if (isPlainRecord(existing)) {
      cursor = existing;
    } else {
      const next: Record<string, unknown> = {};
      Object.defineProperty(cursor, segment, {
        value: next,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      cursor = next;
    }
  }
  const leaf = segments[segments.length - 1];
  if (leaf !== undefined && !isPrototypePollutionKey(leaf)) {
    Object.defineProperty(cursor, leaf, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
}

function applySections(
  source: Readonly<Record<string, unknown>>,
  sections: readonly string[],
  allowedSections: readonly string[] | undefined,
  envelopeKeys: readonly string[],
): Record<string, unknown> {
  const envSet = new Set(envelopeKeys);
  const validSections =
    allowedSections !== undefined
      ? [...allowedSections]
      : Object.keys(source).filter((k) => !envSet.has(k));
  const validLookup = new Map<string, string>();
  for (const s of validSections) {
    validLookup.set(s.toLowerCase(), s);
  }

  const badSections: string[] = [];
  for (const s of sections) {
    if (!validLookup.has(s.toLowerCase())) {
      badSections.push(echoArg(s));
    }
  }
  if (badSections.length > 0) {
    const validText = validSections.length > 0 ? validSections.join(", ") : "(none)";
    throw new AppError(
      "POE2-INVALID-SECTION",
      "InvalidSection",
      `[POE2-INVALID-SECTION] Unknown section(s): ${badSections.join(", ")}. Valid sections: ${validText}.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: { invalidSections: badSections, validSections },
      },
    );
  }

  const selected: Record<string, unknown> = {};
  for (const ek of envelopeKeys) {
    if (Object.hasOwn(source, ek)) {
      selected[ek] = source[ek];
    }
  }
  for (const s of sections) {
    const canon = validLookup.get(s.toLowerCase());
    if (canon === undefined) {
      continue;
    }
    if (Object.hasOwn(source, canon)) {
      selected[canon] = source[canon];
    } else {
      const matched = resolveKeyCaseInsensitive(source, canon);
      if (matched !== null) {
        selected[matched] = source[matched];
      }
    }
  }
  return selected;
}

export function projectFields(
  source: Readonly<Record<string, unknown>>,
  fields: readonly string[],
  options: ProjectFieldsOptions = {},
): Record<string, unknown> {
  const envelopeKeys = options.envelopeKeys ?? DEFAULT_ENVELOPE_KEYS;
  const cleanSections = (options.sections ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
  const cleanFields = fields.map((f) => f.trim()).filter((f) => f.length > 0);

  let working: Readonly<Record<string, unknown>> = source;
  if (cleanSections.length > 0) {
    working = applySections(source, cleanSections, options.allowedSections, envelopeKeys);
  }

  if (cleanFields.length === 0) {
    return { ...working };
  }

  const envSet = new Set(envelopeKeys);
  const searchable: Record<string, unknown> = {};
  for (const key of Object.keys(working)) {
    if (!envSet.has(key)) {
      searchable[key] = working[key];
    }
  }

  const output: Record<string, unknown> = {};
  for (const ek of envelopeKeys) {
    if (Object.hasOwn(working, ek)) {
      output[ek] = working[ek];
    }
  }

  for (const rawField of cleanFields) {
    const segments = rawField
      .split(".")
      .map((seg) => seg.trim())
      .filter((seg) => seg.length > 0);
    if (segments.length === 0) {
      continue;
    }
    const value = extractPathValue(searchable, segments, rawField, "", searchable);
    const canonical = canonicalPathParts(searchable, segments);
    writePath(output, canonical, value);
  }

  return output;
}

export function projectPayload(
  source: Readonly<Record<string, unknown>>,
  options: ProjectPayloadOptions = {},
): Record<string, unknown> {
  const sections = parseCsvTokens(options.sectionsRaw);
  const fields = parseCsvTokens(options.fieldsRaw);
  if (sections.length === 0 && fields.length === 0) {
    return { ...source };
  }
  return projectFields(source, fields, {
    ...(sections.length > 0 ? { sections } : {}),
    ...(options.allowedSections !== undefined ? { allowedSections: options.allowedSections } : {}),
    ...(options.envelopeKeys !== undefined ? { envelopeKeys: options.envelopeKeys } : {}),
  });
}

export function renderProjectedMarkdown(
  projected: Readonly<Record<string, unknown>>,
  options: {
    readonly sectionsRaw?: string | null | undefined;
    readonly fieldsRaw?: string | null | undefined;
    readonly envelopeKeys?: readonly string[] | undefined;
  } = {},
): string {
  const envSet = new Set(options.envelopeKeys ?? DEFAULT_ENVELOPE_KEYS);
  const headerParts: string[] = [];
  if (
    options.sectionsRaw !== undefined &&
    options.sectionsRaw !== null &&
    options.sectionsRaw.length > 0
  ) {
    headerParts.push(`section=${options.sectionsRaw}`);
  }
  if (
    options.fieldsRaw !== undefined &&
    options.fieldsRaw !== null &&
    options.fieldsRaw.length > 0
  ) {
    headerParts.push(`fields=${options.fieldsRaw}`);
  }
  const lines: string[] = [
    headerParts.length > 0
      ? `### Projected View (${headerParts.join(", ")})`
      : "### Projected View",
  ];

  for (const [key, val] of Object.entries(projected)) {
    if (envSet.has(key)) {
      continue;
    }
    if (isPlainRecord(val)) {
      lines.push(`\n#### ${key}`);
      for (const [subK, subV] of Object.entries(val)) {
        if (isPlainRecord(subV) || Array.isArray(subV)) {
          lines.push(`- **${subK}**: \`${JSON.stringify(subV)}\``);
        } else {
          lines.push(`- **${subK}**: ${String(subV)}`);
        }
      }
    } else if (Array.isArray(val)) {
      lines.push(`\n#### ${key} (${val.length})`);
      for (const item of val.slice(0, 25)) {
        if (isPlainRecord(item) || Array.isArray(item)) {
          lines.push(`- \`${JSON.stringify(item)}\``);
        } else {
          lines.push(`- ${String(item)}`);
        }
      }
      if (val.length > 25) {
        lines.push(`- ... (${val.length - 25} more; use \`--json\` for full list)`);
      }
    } else {
      lines.push(`- **${key}**: ${String(val)}`);
    }
  }
  return lines.join("\n");
}
