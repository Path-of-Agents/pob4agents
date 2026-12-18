// SPDX-License-Identifier: GPL-3.0-only

/** A directory whose absolute path differs per run or machine, and the name it gets in goldens. */
export interface RootMapping {
  /** Every spelling the binary may print: the path as created and its real path. */
  readonly paths: readonly string[];
  readonly placeholder: string;
}

export interface NormalizeContext {
  readonly roots: readonly RootMapping[];
  readonly platform: NodeJS.Platform;
  /** The version the binary reports. */
  readonly version: string;
}

export function toLf(text: string): string {
  return text.replaceAll("\r\n", "\n");
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Node heads each of its own warnings with `(node:<pid>)`, and no two runs share a pid. Only
 * for comparing one run with another: a golden never holds a warning from Node, so no scrub
 * takes the pid out of one.
 */
export function blankWarningPids(text: string): string {
  return text.replace(/^\(node:\d+\) /gm, "(node:<PID>) ");
}

/**
 * Replaces each root with its placeholder and gives the rest of that path forward slashes.
 * Windows prints a root three ways: native, with every backslash doubled inside JSON, and with
 * forward slashes. A backslash counts as a separator on Windows only, so a JSON escape after a
 * POSIX path is left alone.
 */
export function replaceRoots(
  text: string,
  roots: readonly RootMapping[],
  platform: NodeJS.Platform,
): string {
  const windows = platform === "win32";
  const forms: Array<{ form: string; placeholder: string }> = [];
  for (const root of roots) {
    for (const raw of root.paths) {
      const variants = windows
        ? [raw, raw.replaceAll("\\", "\\\\"), raw.replaceAll("\\", "/")]
        : [raw];
      for (const form of new Set(variants)) {
        forms.push({ form, placeholder: root.placeholder });
      }
    }
  }
  // A room lives inside the stage directory, so the longer path has to win.
  forms.sort((a, b) => b.form.length - a.form.length);

  const separator = windows ? "[\\\\/]+" : "/";
  let out = text;
  for (const { form, placeholder } of forms) {
    const pattern = new RegExp(
      `${escapeRegExp(form)}((?:${separator}[A-Za-z0-9._-]+)*)`,
      windows ? "gi" : "g",
    );
    out = out.replace(pattern, (_match, tail: string) => {
      const posixTail = windows ? tail.replace(/[\\/]+/g, "/") : tail;
      return `${placeholder}${posixTail}`;
    });
  }
  return out;
}

interface ScrubRule {
  /** Global. A group named `count` marks a number the result keeps beside the scrubbed text. */
  readonly pattern: RegExp;
  /** As `String.replace` takes it, or a function of the whole match. */
  readonly replacement: string | ((match: string) => string);
}

function blankNumbers(line: string): string {
  return line.replace(/\d+/g, "<COUNT>");
}

function versionRules(version: string): ScrubRule[] {
  const v = escapeRegExp(version);
  // Tied to where the CLI prints its own version, so a game patch number that happens to equal
  // it (`"patch": "1.0.0"`) is never rewritten.
  return [
    { pattern: new RegExp(`\\bpob2 ${v}(?= \\(poe2\\)|:)`, "g"), replacement: "pob2 <VERSION>" },
    { pattern: new RegExp(`\\(pob2\\) v${v}\\b`, "g"), replacement: "(pob2) v<VERSION>" },
    {
      pattern: new RegExp(`("(?:version|current)":\\s*)"${v}"`, "g"),
      replacement: '$1"<VERSION>"',
    },
  ];
}

const STATIC_SCRUBS = {
  /** The Node.js release the binary was built from. */
  nodeVersion: [
    { pattern: /("nodeVersion":\s*)"v\d+\.\d+\.\d+"/g, replacement: '$1"<NODE_VERSION>"' },
  ],
  elapsedMs: [{ pattern: /("elapsedMs":\s*)\d+(?:\.\d+)?/g, replacement: '$1"<ELAPSED_MS>"' }],
  /** The timing in the text header of `ground`. */
  groundElapsed: [
    {
      pattern: /(Mechanics Grounding \(`[^`\n]*`, )\d+(?:\.\d+)? ms/g,
      replacement: "$1<ELAPSED> ms",
    },
  ],
  mtimeMs: [{ pattern: /("mtimeMs":\s*)\d+(?:\.\d+)?/g, replacement: '$1"<MTIME_MS>"' }],
  checkedAt: [{ pattern: /("checkedAt":\s*)\d+(?:\.\d+)?/g, replacement: '$1"<CHECKED_AT>"' }],
  today: [{ pattern: /("today":\s*)"\d{4}-\d{2}-\d{2}"/g, replacement: '$1"<TODAY>"' }],
  /** A memory entry id carries its creation date and a hash of its content and time. */
  memoryId: [{ pattern: /\bm-\d{4}-\d{2}-\d{2}-[0-9a-f]{8}\b/g, replacement: "<MEMORY_ID>" }],
  /** True on Windows only, where the CLI hosts Lua itself. */
  winLuaHost: [
    { pattern: /("winLuaHost":\s*)(?:true|false)/g, replacement: '$1"<WIN32>"' },
    { pattern: /(Win Lua Host: )(?:true|false)/g, replacement: "$1<WIN32>" },
  ],
  /**
   * How many cards and cookbook entries the bundled knowledge data holds, per trust tier. A data
   * refresh moves them; the lines they stand in are what the command decides.
   */
  knowledgeCounts: [
    { pattern: /^(Facts: )\d+(?= cards from )/gm, replacement: "$1<COUNT>" },
    {
      pattern: /^(- (?:official|manual|unverified|unknown review age): )\d+$/gm,
      replacement: "$1<COUNT>",
    },
    {
      pattern: /^(?:Cookbook: \d+ (?:entries|total)|- (?:evidence tiers|severities): )[^\n]*$/gm,
      replacement: blankNumbers,
    },
  ],
  /**
   * How many records of a bundled catalog a command went through to select the ones it prints.
   * The number is kept (`counts`), so the case can still hold it over a floor.
   */
  catalogTotal: [
    { pattern: /("totalInCatalog":\s*)(?<count>\d+)/g, replacement: '$1"<COUNT>"' },
    {
      pattern: /(^### PoE2 Pareto Ranking \([^\n]* evaluated=)(?<count>\d+)(?=\)$)/gm,
      replacement: "$1<COUNT>",
    },
  ],
} as const satisfies Record<string, readonly ScrubRule[]>;

export type ScrubName = keyof typeof STATIC_SCRUBS | "version";

export const SCRUB_NAMES: readonly ScrubName[] = [
  "version",
  "nodeVersion",
  "elapsedMs",
  "groundElapsed",
  "mtimeMs",
  "checkedAt",
  "today",
  "memoryId",
  "winLuaHost",
  "knowledgeCounts",
  "catalogTotal",
];

export interface ScrubResult {
  readonly text: string;
  /** How often each requested scrub replaced something. */
  readonly hits: ReadonlyMap<ScrubName, number>;
  /** The numbers each requested scrub replaced where its rule keeps them, in output order. */
  readonly counts: ReadonlyMap<ScrubName, readonly number[]>;
}

export function applyScrubs(
  text: string,
  names: readonly ScrubName[],
  version: string,
): ScrubResult {
  const hits = new Map<ScrubName, number>();
  const counts = new Map<ScrubName, readonly number[]>();
  let out = text;
  for (const name of names) {
    const rules = name === "version" ? versionRules(version) : STATIC_SCRUBS[name];
    let replaced = 0;
    const kept: number[] = [];
    for (const rule of rules) {
      for (const match of out.matchAll(rule.pattern)) {
        replaced += 1;
        const count = match.groups?.count;
        if (count !== undefined) {
          kept.push(Number(count));
        }
      }
      out =
        typeof rule.replacement === "string"
          ? out.replace(rule.pattern, rule.replacement)
          : out.replace(rule.pattern, rule.replacement);
    }
    hits.set(name, replaced);
    counts.set(name, kept);
  }
  return { text: out, hits, counts };
}

/** The scrubs whose values differ between any two runs of one command. */
const PER_RUN_SCRUBS: readonly ScrubName[] = [
  "elapsedMs",
  "groundElapsed",
  "mtimeMs",
  "checkedAt",
  "today",
  "memoryId",
];

/**
 * A stream without the values that differ between any two runs of one command, whether or not
 * its case scrubs them: a case compared by shape scrubs nothing. Only for comparing one run
 * with another.
 */
export function blankPerRunValues(text: string): string {
  // None of these is the `version` scrub, the only one that reads the last argument.
  return applyScrubs(text, PER_RUN_SCRUBS, "").text;
}

/** One stream as the goldens store it: LF, placeholders for roots, volatile fields scrubbed. */
export function normalizeOutput(
  raw: string,
  scrubs: readonly ScrubName[],
  ctx: NormalizeContext,
): ScrubResult {
  const rooted = replaceRoots(toLf(raw), ctx.roots, ctx.platform);
  return applyScrubs(rooted, scrubs, ctx.version);
}
