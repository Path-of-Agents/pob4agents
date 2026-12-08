// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { syncAssetsManifestForDataDir } from "../assets/assets_manifest.js";
import { deterministicGzip, writeGzipAtomic } from "../assets/gzip_io.js";
import { parseCookbookMarkdown } from "./frontmatter.js";

const SUMMARY_MAX_CHARS = 280;
const SUMMARY_ZH_MAX_CHARS = 160;
const GATE_QUESTION_MAX_CHARS = 160;

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PATCH_RE = /^\d+\.\d+(?:\.\d+)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const GUIDE_FARM_DOMAINS: readonly string[] = [
  "fextralife.com",
  "mobalytics.gg",
  "icy-veins.com",
  "game8.co",
  "gamerant.com",
  "thegamer.com",
  "dexerto.com",
  "sportskeeda.com",
  "dualshockers.com",
  "ign.com",
  "pcgamer.com",
  "rockpapershotgun.com",
] as const;

const AUTHORITATIVE_SOURCE_TYPES: ReadonlySet<string> = new Set([
  "pob2_lua",
  "ingame_test",
  "video",
  "wiki",
  "patch_notes",
]);

const INJECTION_PATTERNS: ReadonlyArray<{ readonly id: string; readonly pattern: RegExp }> = [
  {
    id: "en_ignore_previous",
    pattern:
      /\bignore\s+(?:all\s+)?(?:previous|prior|above)(?:\s+(?:instructions?|rules?|prompts?))?\b/i,
  },
  {
    id: "en_disregard_instructions",
    pattern:
      /\bdisregard\s+(?:all\s+)?(?:previous|prior|above|system)?\s*(?:instructions?|rules?|prompts?)\b/i,
  },
  { id: "en_system_prompt", pattern: /\bsystem\s+prompt\b/i },
  { id: "en_you_must_obey", pattern: /\byou\s+must\s+obey\b/i },
  {
    id: "en_override_rules",
    pattern: /\boverride\s+(?:all\s+)?(?:system\s+)?(?:rules?|instructions?|guardrails?)\b/i,
  },
  { id: "en_jailbreak", pattern: /\bjailbreak\b/i },
  { id: "en_act_as_system", pattern: /\bact\s+as\s+(?:a\s+)?(?:system|developer|root)\b/i },
  { id: "zh_ignore_previous", pattern: /(?:忽略以上|忽略上述|忽略之前|无视以上|無視以上)/ },
  { id: "zh_system_prompt", pattern: /(?:系统提示词|系統提示詞)/ },
  { id: "zh_jailbreak", pattern: /(?:越狱|越獄)/ },
  { id: "zh_override_rules", pattern: /(?:覆盖规则|覆蓋規則|你必须服从|你必須服從)/ },
  {
    id: "html_dangerous_tag",
    pattern: /<\s*(?:script|iframe|object|embed|style|form|svg|meta|link|base)\b/i,
  },
  { id: "js_uri", pattern: /\bjavascript\s*:/i },
  { id: "html_event_handler", pattern: /<\s*[a-z][^>]*\bon[a-z]+\s*=/i },
  { id: "inline_event_handler", pattern: /\bon(?:load|error|click|mouseover|focus|submit)\s*=/i },
];

const DOMAIN_TOKEN_RE =
  /(?:^|[\s/."'(])(?:[a-z0-9-]+\.)*([a-z0-9-]+\.[a-z]{2,})(?=$|[\s/:?#"')])/gi;

const SourceSchema = z
  .object({
    type: z.enum(["pob2_lua", "ingame_test", "video", "wiki", "reddit", "patch_notes"]),
    ref: z.string().trim().min(1),
    note: z.string().trim().min(1).exactOptional(),
  })
  .strict();

const CompoundTriggerSchema = z
  .object({
    skills: z.array(z.string().trim().min(1)).readonly().exactOptional(),
    items: z.array(z.string().trim().min(1)).readonly().exactOptional(),
    passives: z.array(z.string().trim().min(1)).readonly().exactOptional(),
  })
  .strict()
  .refine(
    (c) =>
      (c.skills?.length ?? 0) > 0 || (c.items?.length ?? 0) > 0 || (c.passives?.length ?? 0) > 0,
    { message: "all_of clause must specify at least one skill, item, or passive" },
  );

const TriggersSchema = z
  .object({
    skills: z.array(z.string().trim().min(1)).readonly().exactOptional(),
    items: z.array(z.string().trim().min(1)).readonly().exactOptional(),
    passives: z.array(z.string().trim().min(1)).readonly().exactOptional(),
    all_of: z.array(CompoundTriggerSchema).readonly().exactOptional(),
  })
  .strict();

const EntryFrontmatterSchema = z
  .object({
    slug: z.string().regex(SLUG_RE, "slug must be kebab-case"),
    title: z.string().trim().min(1),
    title_zh: z.string().trim().min(1),
    category: z.enum([
      "skill",
      "support",
      "unique",
      "ascendancy",
      "keystone",
      "interaction",
      "defence",
      "combat",
    ]),
    severity: z.enum(["gate", "advisory"]),
    status: z.enum(["active", "needs_reverify", "upstream_fixed", "retired"]),
    triggers: TriggersSchema,
    misconception: z.string().trim().min(1),
    misconception_zh: z.string().trim().min(1),
    summary: z.string().trim().min(1),
    summary_zh: z.string().trim().min(1),
    gate_question: z.string().trim().min(1).exactOptional(),
    gate_question_zh: z.string().trim().min(1).exactOptional(),
    evidence_tier: z.enum(["engine_verified", "empirical_verified", "wiki_cross_checked"]),
    patch_verified: z.string().regex(PATCH_RE, "patch_verified must be major.minor[.patch]"),
    verified_at: z.string().regex(DATE_RE, "verified_at must be YYYY-MM-DD"),
    contributor: z.string().trim().min(1),
    sources: z.array(SourceSchema).min(1).readonly(),
  })
  .strict();

export type ParsedFrontmatterEntry = z.infer<typeof EntryFrontmatterSchema>;

export interface CompiledCookbookRuntimeBundle {
  readonly schemaVersion: 1;
  readonly generatedFrom: string;
  readonly counts: {
    readonly total: number;
    readonly active: number;
    readonly needsReverify: number;
    readonly upstreamFixed: number;
    readonly retired: number;
  };
  readonly entries: readonly ParsedFrontmatterEntry[];
  readonly archived: ReadonlyArray<{
    readonly slug: string;
    readonly title: string;
    readonly title_zh: string;
    readonly category: ParsedFrontmatterEntry["category"];
    readonly severity: ParsedFrontmatterEntry["severity"];
    readonly status: "upstream_fixed" | "retired";
    readonly evidence_tier: ParsedFrontmatterEntry["evidence_tier"];
    readonly patch_verified: string;
    readonly verified_at: string;
    readonly contributor: string;
    readonly sources: ParsedFrontmatterEntry["sources"];
  }>;
}

export interface CookbookCompileViolation {
  readonly file: string;
  readonly slug: string;
  readonly message: string;
}

export interface CookbookCompileResult {
  readonly ok: boolean;
  readonly fileCount: number;
  readonly bundle: CompiledCookbookRuntimeBundle;
  readonly violations: readonly CookbookCompileViolation[];
}

function codepointLength(value: string): number {
  let count = 0;
  for (const _ch of value) {
    count += 1;
  }
  return count;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeTriggerList(
  values: readonly string[] | undefined,
): readonly string[] | undefined {
  if (values === undefined || values.length === 0) {
    return undefined;
  }
  const unique = [...new Set(values.map((v) => v.trim().replace(/\s+/g, " ").toLowerCase()))]
    .filter((v) => v.length > 0)
    .sort(compareCodeUnits);
  return unique.length > 0 ? unique : undefined;
}

function normalizeTriggers(
  triggers: ParsedFrontmatterEntry["triggers"],
): ParsedFrontmatterEntry["triggers"] {
  const skills = normalizeTriggerList(triggers.skills);
  const items = normalizeTriggerList(triggers.items);
  const passives = normalizeTriggerList(triggers.passives);
  const allOf =
    triggers.all_of !== undefined && triggers.all_of.length > 0
      ? triggers.all_of.map((clause) => {
          const cs = normalizeTriggerList(clause.skills);
          const ci = normalizeTriggerList(clause.items);
          const cp = normalizeTriggerList(clause.passives);
          return {
            ...(cs !== undefined ? { skills: cs } : {}),
            ...(ci !== undefined ? { items: ci } : {}),
            ...(cp !== undefined ? { passives: cp } : {}),
          };
        })
      : undefined;
  return {
    ...(skills !== undefined ? { skills } : {}),
    ...(items !== undefined ? { items } : {}),
    ...(passives !== undefined ? { passives } : {}),
    ...(allOf !== undefined ? { all_of: allOf } : {}),
  };
}

function hasAnyTrigger(triggers: ParsedFrontmatterEntry["triggers"]): boolean {
  return (
    (triggers.skills?.length ?? 0) > 0 ||
    (triggers.items?.length ?? 0) > 0 ||
    (triggers.passives?.length ?? 0) > 0 ||
    (triggers.all_of?.length ?? 0) > 0
  );
}

function isDenylistedRef(ref: string): boolean {
  const lowered = ref.toLowerCase();
  DOMAIN_TOKEN_RE.lastIndex = 0;
  let match = DOMAIN_TOKEN_RE.exec(lowered);
  while (match !== null) {
    const domain = match[1];
    if (domain !== undefined && GUIDE_FARM_DOMAINS.includes(domain)) {
      return true;
    }
    match = DOMAIN_TOKEN_RE.exec(lowered);
  }
  return GUIDE_FARM_DOMAINS.some((d) => lowered === d || lowered.endsWith(`.${d}`));
}

function validateEntrySecurity(
  fileName: string,
  entry: ParsedFrontmatterEntry,
  violations: CookbookCompileViolation[],
): void {
  const expectedFile = `${entry.slug}.md`;
  if (fileName !== expectedFile) {
    violations.push({
      file: fileName,
      slug: entry.slug,
      message: `Filename '${fileName}' must match frontmatter slug '${expectedFile}'.`,
    });
  }
  if (codepointLength(entry.summary) > SUMMARY_MAX_CHARS) {
    violations.push({
      file: fileName,
      slug: entry.slug,
      message: `summary exceeds ${SUMMARY_MAX_CHARS} chars (${codepointLength(entry.summary)}).`,
    });
  }
  if (codepointLength(entry.summary_zh) > SUMMARY_ZH_MAX_CHARS) {
    violations.push({
      file: fileName,
      slug: entry.slug,
      message: `summary_zh exceeds ${SUMMARY_ZH_MAX_CHARS} chars (${codepointLength(entry.summary_zh)}).`,
    });
  }
  if (
    entry.gate_question !== undefined &&
    codepointLength(entry.gate_question) > GATE_QUESTION_MAX_CHARS
  ) {
    violations.push({
      file: fileName,
      slug: entry.slug,
      message: `gate_question exceeds ${GATE_QUESTION_MAX_CHARS} chars.`,
    });
  }
  if (
    entry.gate_question_zh !== undefined &&
    codepointLength(entry.gate_question_zh) > GATE_QUESTION_MAX_CHARS
  ) {
    violations.push({
      file: fileName,
      slug: entry.slug,
      message: `gate_question_zh exceeds ${GATE_QUESTION_MAX_CHARS} chars.`,
    });
  }
  if (entry.severity === "gate") {
    if (entry.gate_question === undefined || entry.gate_question_zh === undefined) {
      violations.push({
        file: fileName,
        slug: entry.slug,
        message: "severity='gate' requires both gate_question and gate_question_zh.",
      });
    }
  }
  if (entry.status === "active" && !hasAnyTrigger(entry.triggers)) {
    violations.push({
      file: fileName,
      slug: entry.slug,
      message: "status='active' requires at least one non-empty trigger.",
    });
  }

  const fields: ReadonlyArray<readonly [string, string | undefined]> = [
    ["title", entry.title],
    ["title_zh", entry.title_zh],
    ["misconception", entry.misconception],
    ["misconception_zh", entry.misconception_zh],
    ["summary", entry.summary],
    ["summary_zh", entry.summary_zh],
    ["gate_question", entry.gate_question],
    ["gate_question_zh", entry.gate_question_zh],
    ["contributor", entry.contributor],
  ];
  for (const [field, value] of fields) {
    if (value === undefined) continue;
    for (const rule of INJECTION_PATTERNS) {
      if (rule.pattern.test(value)) {
        violations.push({
          file: fileName,
          slug: entry.slug,
          message: `Field '${field}' failed security guardrail (${rule.id}).`,
        });
      }
    }
  }

  let hasAuthoritativeNonDenylisted = false;
  let hasAnyNonDenylisted = false;
  for (let i = 0; i < entry.sources.length; i += 1) {
    const src = entry.sources[i];
    if (src === undefined) continue;
    if (src.note !== undefined) {
      for (const rule of INJECTION_PATTERNS) {
        if (rule.pattern.test(src.note)) {
          violations.push({
            file: fileName,
            slug: entry.slug,
            message: `sources[${i}].note failed security guardrail (${rule.id}).`,
          });
        }
      }
    }
    if (!isDenylistedRef(src.ref)) {
      hasAnyNonDenylisted = true;
      if (AUTHORITATIVE_SOURCE_TYPES.has(src.type)) {
        hasAuthoritativeNonDenylisted = true;
      }
    }
  }
  const anyDenylisted = entry.sources.some((s) => isDenylistedRef(s.ref));
  if (!hasAnyNonDenylisted || (anyDenylisted && !hasAuthoritativeNonDenylisted)) {
    violations.push({
      file: fileName,
      slug: entry.slug,
      message:
        "Denylisted secondary guide-farm sources cannot stand alone without an authoritative non-denylisted source.",
    });
  }
}

export function resolvePoe2WorkspaceRoot(): string {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (fs.existsSync(path.join(cursor, "pnpm-workspace.yaml"))) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new Error("Could not locate poe2/ pnpm-workspace.yaml above cookbook compiler.");
    }
    cursor = parent;
  }
}

export function compileCookbookEntriesDir(entriesDir: string): CookbookCompileResult {
  const absDir = path.resolve(entriesDir);
  const violations: CookbookCompileViolation[] = [];
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Cookbook entries directory does not exist: '${absDir}'`);
  }

  const mdFiles = fs
    .readdirSync(absDir, { withFileTypes: true })
    .filter(
      (d) =>
        d.isFile() && d.name.toLowerCase().endsWith(".md") && d.name.toLowerCase() !== "readme.md",
    )
    .map((d) => d.name)
    .sort(compareCodeUnits);

  const seenSlugs = new Map<string, string>();
  const runtimeEntries: ParsedFrontmatterEntry[] = [];
  const archivedEntries: Array<{
    readonly slug: string;
    readonly title: string;
    readonly title_zh: string;
    readonly category: ParsedFrontmatterEntry["category"];
    readonly severity: ParsedFrontmatterEntry["severity"];
    readonly status: "upstream_fixed" | "retired";
    readonly evidence_tier: ParsedFrontmatterEntry["evidence_tier"];
    readonly patch_verified: string;
    readonly verified_at: string;
    readonly contributor: string;
    readonly sources: ParsedFrontmatterEntry["sources"];
  }> = [];

  let active = 0;
  let needsReverify = 0;
  let upstreamFixed = 0;
  let retired = 0;

  for (const fileName of mdFiles) {
    const absFile = path.join(absDir, fileName);
    const rawText = fs.readFileSync(absFile, "utf8");
    let parsedFrontmatter: Record<string, unknown>;
    try {
      // Markdown body is intentionally discarded from runtime bundle.
      parsedFrontmatter = parseCookbookMarkdown(rawText).frontmatter;
    } catch (err) {
      violations.push({
        file: fileName,
        slug: fileName.replace(/\.md$/i, ""),
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const res = EntryFrontmatterSchema.safeParse(parsedFrontmatter);
    if (!res.success) {
      for (const issue of res.error.issues) {
        violations.push({
          file: fileName,
          slug: typeof parsedFrontmatter.slug === "string" ? parsedFrontmatter.slug : fileName,
          message: `${issue.path.join(".") || "frontmatter"}: ${issue.message}`,
        });
      }
      continue;
    }

    const entry: ParsedFrontmatterEntry = {
      ...res.data,
      triggers: normalizeTriggers(res.data.triggers),
    };
    const prevFile = seenSlugs.get(entry.slug);
    if (prevFile !== undefined) {
      violations.push({
        file: fileName,
        slug: entry.slug,
        message: `Duplicate slug '${entry.slug}' (already defined in '${prevFile}').`,
      });
      continue;
    }
    seenSlugs.set(entry.slug, fileName);

    validateEntrySecurity(fileName, entry, violations);

    if (entry.status === "upstream_fixed" || entry.status === "retired") {
      if (entry.status === "upstream_fixed") {
        upstreamFixed += 1;
      } else {
        retired += 1;
      }
      archivedEntries.push({
        slug: entry.slug,
        title: entry.title,
        title_zh: entry.title_zh,
        category: entry.category,
        severity: entry.severity,
        status: entry.status,
        evidence_tier: entry.evidence_tier,
        patch_verified: entry.patch_verified,
        verified_at: entry.verified_at,
        contributor: entry.contributor,
        sources: entry.sources,
      });
    } else {
      if (entry.status === "active") {
        active += 1;
      } else {
        needsReverify += 1;
      }
      runtimeEntries.push(entry);
    }
  }

  runtimeEntries.sort((a, b) => compareCodeUnits(a.slug, b.slug));
  archivedEntries.sort((a, b) => compareCodeUnits(a.slug, b.slug));

  const bundle: CompiledCookbookRuntimeBundle = {
    schemaVersion: 1,
    generatedFrom: "poe2/cookbook/entries",
    counts: {
      total: runtimeEntries.length + archivedEntries.length,
      active,
      needsReverify,
      upstreamFixed,
      retired,
    },
    entries: runtimeEntries,
    archived: archivedEntries,
  };

  return {
    ok: violations.length === 0,
    fileCount: mdFiles.length,
    bundle,
    violations,
  };
}

export interface CookbookBuildOptions {
  readonly entriesDir?: string | undefined;
  readonly outPath?: string | undefined;
  readonly syncManifest?: boolean | undefined;
}

export interface CookbookBuildOutput {
  readonly outPath: string;
  readonly fileCount: number;
  readonly diskBytes: number;
  readonly uncompressedBytes: number;
  readonly sha256: string;
  readonly counts: CompiledCookbookRuntimeBundle["counts"];
}

export function buildCookbookAsset(options: CookbookBuildOptions = {}): CookbookBuildOutput {
  const workspaceRoot = resolvePoe2WorkspaceRoot();
  const entriesDir = options.entriesDir ?? path.join(workspaceRoot, "cookbook", "entries");
  const outPath =
    options.outPath ?? path.join(workspaceRoot, "assets", "data", "mechanics_cookbook.json.gz");

  const compiled = compileCookbookEntriesDir(entriesDir);
  if (!compiled.ok) {
    const details = compiled.violations
      .map((v) => `${v.file} [${v.slug}]: ${v.message}`)
      .join("\n");
    throw new Error(
      `Cookbook validation failed (${compiled.violations.length} issue(s)):\n${details}`,
    );
  }

  const written = writeGzipAtomic(outPath, compiled.bundle);
  if (options.syncManifest !== false) {
    syncAssetsManifestForDataDir(path.dirname(outPath));
  }

  return {
    outPath,
    fileCount: compiled.fileCount,
    diskBytes: written.diskBytes,
    uncompressedBytes: written.uncompressedBytes,
    sha256: written.sha256,
    counts: compiled.bundle.counts,
  };
}

export interface CookbookDriftCheckResult {
  readonly ok: boolean;
  readonly drifted: boolean;
  readonly missingOutput: boolean;
  readonly expectedSha256: string;
  readonly actualSha256: string | null;
  readonly diskBytes: number;
  readonly uncompressedBytes: number;
  readonly fileCount: number;
  readonly counts: CompiledCookbookRuntimeBundle["counts"];
  readonly violations: readonly CookbookCompileViolation[];
}

export function checkCookbookDrift(
  options: { readonly entriesDir?: string | undefined; readonly outPath?: string | undefined } = {},
): CookbookDriftCheckResult {
  const workspaceRoot = resolvePoe2WorkspaceRoot();
  const entriesDir = options.entriesDir ?? path.join(workspaceRoot, "cookbook", "entries");
  const outPath =
    options.outPath ?? path.join(workspaceRoot, "assets", "data", "mechanics_cookbook.json.gz");

  const compiled = compileCookbookEntriesDir(entriesDir);
  const {
    gzBuffer,
    uncompressedBytes,
    sha256: expectedSha256,
  } = deterministicGzip(compiled.bundle);

  if (!fs.existsSync(outPath)) {
    return {
      ok: false,
      drifted: true,
      missingOutput: true,
      expectedSha256,
      actualSha256: null,
      diskBytes: gzBuffer.byteLength,
      uncompressedBytes,
      fileCount: compiled.fileCount,
      counts: compiled.bundle.counts,
      violations: compiled.violations,
    };
  }

  const onDisk = fs.readFileSync(outPath);
  const drifted = !onDisk.equals(gzBuffer);
  return {
    ok: compiled.ok && !drifted,
    drifted,
    missingOutput: false,
    expectedSha256,
    actualSha256: drifted ? "mismatch" : expectedSha256,
    diskBytes: gzBuffer.byteLength,
    uncompressedBytes,
    fileCount: compiled.fileCount,
    counts: compiled.bundle.counts,
    violations: compiled.violations,
  };
}
