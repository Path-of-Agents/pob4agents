// SPDX-License-Identifier: GPL-3.0-only
/**
 * `pob2 knowledge` —inspect and extend the locally learned PoE2 knowledge.
 *
 * Two sources are reported separately and never merged:
 *   - the bundled fact cards (`mechanics_facts.json`), read-only and shipped;
 *   - the local memory store, written by `knowledge remember` and only quoted
 *     when a `verify`/`ablate` run promoted an entry with engine evidence.
 *
 * Nothing here starts the daemon. A memory entry is not a fact: `ground` never
 * reads it, and `knowledge show` marks unverified entries so an agent cannot
 * quote one as settled.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { TARGET_GAME_PATCH } from "@pob4agents/analyzer";
import {
  AppError,
  auditCookbookKnowledge,
  auditFactKnowledge,
  auditMemory,
  classifyFactProvenance,
  EXIT_CODES,
  isQuotable,
  type KnowledgeTrust,
  type MemoryContext,
  type MemorySource,
  memoryStaleness,
  parsePromotionEvidence,
  queryCookbookEntries,
  selectMemoryForTopic,
} from "@pob4agents/core";
import { detectInstalledEnginePatch, getGameDataStore } from "@pob4agents/importers";
import { resolveEngineRoot } from "@pob4agents/updater";
import { resolveEffectiveAssetsDir } from "../../assets/ssot_assets.js";
import {
  appendMemoryEntry,
  forgetMemoryEntry,
  promoteMemoryEntry,
  readMemoryStore,
  resolveMemoryStore,
} from "../../knowledge/memory_store.js";
import { parseSubFlags } from "../args.js";
import { emitCommandOutput } from "../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../types.js";

const SUBCOMMANDS: ReadonlySet<string> = new Set([
  "status",
  "audit",
  "show",
  "remember",
  "promote",
  "forget",
]);

/** Local calendar date: expiry and staleness are judged on the player's day, not UTC. */
function todayIso(): string {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 10);
}

function memoryContext(patch: string | undefined, tree: string | undefined): MemoryContext {
  const resolvedPatch = (patch ?? "").trim();
  return {
    patch: resolvedPatch.length > 0 ? resolvedPatch : TARGET_GAME_PATCH,
    treeVersion: (tree ?? "").trim(),
    today: todayIso(),
  };
}

function requireSubcommand(args: readonly string[]): string {
  const head = args[0];
  if (head === undefined || !SUBCOMMANDS.has(head)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `knowledge requires one of: ${[...SUBCOMMANDS].join(", ")}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { subcommands: [...SUBCOMMANDS] } },
    );
  }
  return head;
}

const PATCH_MAJOR_MINOR_RE = /^v?(\d+)[._](\d+)/i;

function isSamePatchLine(left: string, right: string): boolean {
  const l = left.trim();
  const r = right.trim();
  if (l === r) {
    return true;
  }
  const lm = PATCH_MAJOR_MINOR_RE.exec(l);
  const rm = PATCH_MAJOR_MINOR_RE.exec(r);
  if (
    lm?.[1] !== undefined &&
    lm[2] !== undefined &&
    rm?.[1] !== undefined &&
    rm[2] !== undefined
  ) {
    return lm[1] === rm[1] && lm[2] === rm[2];
  }
  return false;
}

function renderTrustLine(trust: KnowledgeTrust, count: number): string {
  return `- ${trust}: ${count}`;
}

function handleStatus(ctx: CliCommandContext, rest: readonly string[]): number {
  const parsed = parseSubFlags(
    rest,
    { booleans: ["--json"], strings: ["--patch", "--tree"] },
    "knowledge status",
  );
  const assetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const gameData = getGameDataStore({ assetsDir });
  const cards = gameData.getFactCardIndex().cards;
  const coverage = auditFactKnowledge(cards);
  const store = resolveMemoryStore(ctx.runtimeDir, ctx.env);
  const entries = readMemoryStore(store);
  const context = memoryContext(parsed.strings.get("--patch"), parsed.strings.get("--tree"));
  const cookbook = auditCookbookKnowledge(gameData.getCookbookBundle(), context.patch);
  const memory = auditMemory(entries, context);
  const engineDir = resolveEngineRoot(ctx.runtimeDir, {
    env: ctx.env,
    platform: ctx.options.platform,
  });
  const detectedEnginePatch = detectInstalledEnginePatch(engineDir, {
    assetsDir,
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
  });
  const activeEnginePatch =
    detectedEnginePatch !== null && !isSamePatchLine(detectedEnginePatch, TARGET_GAME_PATCH)
      ? detectedEnginePatch
      : undefined;

  const payload = {
    mode: "knowledge-status",
    ...(activeEnginePatch !== undefined ? { activeEnginePatch } : {}),
    facts: {
      source: "assets/data/mechanics_facts.json",
      total: coverage.total,
      byTrust: coverage.byTrust,
      bySourceKind: coverage.bySourceKind,
      unknownAge: coverage.unknownAge.length,
      unverified: coverage.unverified,
    },
    cookbook: {
      source: "assets/data/mechanics_cookbook.json.gz",
      ...cookbook,
    },
    memory: {
      storePath: store.file,
      exists: entries.length > 0,
      ...memory,
    },
    context,
    disclaimer:
      "Memory entries are agent notes backed by one engine run, never build facts; `ground` does not read them.",
  };

  const headerLine =
    activeEnginePatch !== undefined
      ? `PoE2 Knowledge (target patch ${TARGET_GAME_PATCH}; active engine tree ${activeEnginePatch})`
      : `PoE2 Knowledge (target patch ${TARGET_GAME_PATCH})`;

  const lines = [
    headerLine,
    `Facts: ${coverage.total} cards from mechanics_facts.json`,
    ...(["official", "manual", "unverified"] as const).map((trust) =>
      renderTrustLine(trust, coverage.byTrust[trust]),
    ),
    `- unknown review age: ${coverage.unknownAge.length}`,
    `Cookbook: ${cookbook.total} entries from mechanics_cookbook.json.gz (active=${cookbook.active}, needs_reverify=${cookbook.needsReverify}, stale=${cookbook.staleByPatch}, upstream_fixed=${cookbook.upstreamFixed}, retired=${cookbook.retired})`,
    `- evidence tiers: engine_verified=${cookbook.byEvidenceTier.engine_verified}, empirical_verified=${cookbook.byEvidenceTier.empirical_verified}, wiki_cross_checked=${cookbook.byEvidenceTier.wiki_cross_checked}`,
    `- severities: gate=${cookbook.bySeverity.gate}, advisory=${cookbook.bySeverity.advisory}`,
    `Memory: ${memory.total} entries at ${store.file}`,
    `- verified: ${memory.byTrust.verified}, unverified: ${memory.byTrust.unverified}`,
    `- stale: ${memory.stale.length}, expired: ${memory.expired.length}`,
    payload.disclaimer,
  ];
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

function handleAudit(ctx: CliCommandContext, rest: readonly string[]): number {
  const parsed = parseSubFlags(
    rest,
    { booleans: ["--json", "--strict"], strings: ["--patch", "--tree"] },
    "knowledge audit",
  );
  const assetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const gameData = getGameDataStore({ assetsDir });
  const cards = gameData.getFactCardIndex().cards;
  const coverage = auditFactKnowledge(cards);
  const store = resolveMemoryStore(ctx.runtimeDir, ctx.env);
  const entries = readMemoryStore(store);
  const context = memoryContext(parsed.strings.get("--patch"), parsed.strings.get("--tree"));
  const cookbook = auditCookbookKnowledge(gameData.getCookbookBundle(), context.patch);
  const memory = auditMemory(entries, context);

  const findings: string[] = [];
  for (const slug of coverage.unverified) {
    const card = cards.find((entry) => entry.slug === slug);
    const provenance = card === undefined ? null : classifyFactProvenance(card);
    findings.push(
      `fact ${slug}: trust=${provenance?.trust ?? "unknown"} source=${provenance?.sourceKind ?? "unknown"}`,
    );
  }
  for (const slug of cookbook.needsReverifySlugs) {
    findings.push(`cookbook ${slug}: status=needs_reverify`);
  }
  for (const slug of cookbook.staleSlugs) {
    findings.push(`cookbook ${slug}: stale for patch ${context.patch}`);
  }
  for (const id of memory.stale) {
    const entry = entries.find((item) => item.id === id);
    findings.push(`memory ${id}: stale —${entry ? memoryStaleness(entry, context) : "unknown"}`);
  }
  for (const id of memory.unbacked) {
    findings.push(`memory ${id}: claims verified without engine evidence`);
  }

  const strictFailure = parsed.booleans.get("--strict") === true && findings.length > 0;
  const payload = {
    mode: "knowledge-audit",
    facts: coverage,
    cookbook,
    memory,
    findings,
    strict: parsed.booleans.get("--strict") === true,
    passed: !strictFailure,
  };
  const lines = [
    `Knowledge audit: ${findings.length === 0 ? "clean" : `${findings.length} finding(s)`}`,
    `Cookbook: ${cookbook.total} total (${cookbook.active} active, ${cookbook.staleByPatch} stale, ${cookbook.needsReverify} needs_reverify, ${cookbook.upstreamFixed} upstream_fixed, ${cookbook.retired} retired; empirical_verified=${cookbook.byEvidenceTier.empirical_verified})`,
    ...findings,
    strictFailure ? "Strict mode: failing because findings exist." : "Strict mode: off or clean.",
  ];
  if (strictFailure) {
    // `rc=1` must carry an `ok:false` envelope: a success document plus a
    // failing exit code breaks the documented error contract.
    throw new AppError(
      "POE2-KNOWLEDGE-MISSING",
      "AssetMissing",
      `knowledge audit --strict found ${findings.length} issue(s).`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: lines.join(" | "),
        details: { facts: coverage, cookbook, memory, findings },
      },
    );
  }
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

function handleShow(ctx: CliCommandContext, rest: readonly string[]): number {
  const parsed = parseSubFlags(
    rest,
    { booleans: ["--json"], strings: ["--patch", "--tree"], positionals: 1 },
    "knowledge show",
  );
  const topic = parsed.positionals[0];
  if (topic === undefined || topic.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "knowledge show requires a topic, slug or id.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const assetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const gameData = getGameDataStore({ assetsDir });
  const cards = gameData.getFactCardIndex().cards;
  const wanted = topic.trim().toLowerCase();
  const matched = cards.filter(
    (card) =>
      card.slug.toLowerCase() === wanted ||
      card.category.toLowerCase() === wanted ||
      card.slug.toLowerCase().startsWith(`${wanted}.`) ||
      card.tags.some((tag) => tag.toLowerCase() === wanted),
  );
  const store = resolveMemoryStore(ctx.runtimeDir, ctx.env);
  const entries = readMemoryStore(store);
  const context = memoryContext(parsed.strings.get("--patch"), parsed.strings.get("--tree"));
  const cookbookMatches = queryCookbookEntries(gameData.getCookbookBundle(), topic, {
    limit: 10,
    activeEnginePatch: context.patch,
  });
  const selected = selectMemoryForTopic(entries, topic);

  if (matched.length === 0 && selected.length === 0 && cookbookMatches.length === 0) {
    throw new AppError(
      "POE2-KNOWLEDGE-MISSING",
      "AssetMissing",
      `No knowledge entry matches '${topic}'.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Run 'pob2 knowledge status' for coverage, or 'pob2 ground <query>' for fact search.",
        details: { topic },
      },
    );
  }

  const facts = matched.map((card) => ({
    ...card,
    provenance: classifyFactProvenance(card),
  }));
  const treeChecked = context.treeVersion.length > 0;
  const memory = selected.map((entry) => ({
    ...entry,
    stale: memoryStaleness(entry, context),
    quotable: isQuotable(entry, context),
    treeChecked,
    ...(treeChecked
      ? {}
      : { treeNote: "treeVersion was not supplied, so the recorded tree was not compared" }),
  }));
  const payload = {
    mode: "knowledge-show",
    topic,
    facts,
    cookbook: cookbookMatches,
    memory,
    context,
  };
  const lines: string[] = [`Knowledge: ${topic}`];
  for (const fact of facts) {
    lines.push(
      `- [${fact.provenance.trust}] ${fact.slug}: ${fact.poe2LiveRule}`,
      `  source: ${fact.sourceRef} (patch ${fact.patchVerified})`,
    );
  }
  for (const cb of cookbookMatches) {
    lines.push(
      `- [cookbook:${cb.evidenceTier}/${cb.effectiveSeverity}] ${cb.slug}: ${cb.summary ?? cb.title}`,
      `  patch: ${cb.patchVerified} (status=${cb.status})`,
    );
  }
  for (const entry of memory) {
    const flags = [
      entry.stale === null ? "" : `STALE (${entry.stale})`,
      entry.quotable ? "quotable" : "not quotable",
      entry.treeChecked ? "" : "tree not checked",
    ].filter((flag) => flag.length > 0);
    lines.push(`- [memory:${entry.trust}] ${entry.id}: ${entry.text} (${flags.join(", ")})`);
  }
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

function parseSourceFlags(parsed: { readonly strings: ReadonlyMap<string, string> }): MemorySource {
  const command = parsed.strings.get("--command");
  const url = parsed.strings.get("--url");
  const doc = parsed.strings.get("--doc");
  const quotedText = parsed.strings.get("--quoted-text");
  const given = [command, url, doc].filter(
    (value) => value !== undefined && value.trim().length > 0,
  );
  if (given.length !== 1) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "knowledge remember needs exactly one of --command, --url or --doc.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const ref = (given[0] ?? "").trim();
  if (command !== undefined) {
    return { kind: "command", ref };
  }
  if (url !== undefined) {
    return {
      kind: "url",
      ref,
      ...(quotedText === undefined ? {} : { quotedText }),
    };
  }
  return {
    kind: "doc",
    ref,
    ...(quotedText === undefined ? {} : { quotedText }),
  };
}

function handleRemember(ctx: CliCommandContext, rest: readonly string[]): number {
  const parsed = parseSubFlags(
    rest,
    {
      booleans: ["--json"],
      strings: [
        "--topic",
        "--text",
        "--command",
        "--url",
        "--doc",
        "--quoted-text",
        "--patch",
        "--tree",
        "--expires",
      ],
    },
    "knowledge remember",
  );
  const topic = (parsed.strings.get("--topic") ?? "").trim();
  const text = (parsed.strings.get("--text") ?? "").trim();
  if (topic.length === 0 || text.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "knowledge remember requires --topic and --text.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const source = parseSourceFlags(parsed);
  const store = resolveMemoryStore(ctx.runtimeDir, ctx.env);
  const context = memoryContext(parsed.strings.get("--patch"), parsed.strings.get("--tree"));
  const id = `m-${todayIso()}-${randomUUID().slice(0, 8)}`;
  const expires = parsed.strings.get("--expires");
  const entries = appendMemoryEntry(store, {
    id,
    topic,
    text,
    source,
    context,
    createdAt: new Date().toISOString(),
    ...(expires === undefined ? {} : { expiresAt: expires.trim() }),
  });
  const payload = {
    mode: "knowledge-remember",
    id,
    trust: "unverified",
    storePath: store.file,
    entryCount: entries.length,
    note: "Unverified memory: promote it with 'knowledge promote --evidence' after a verify/ablate run.",
  };
  const lines = [
    `Remembered ${id} (unverified) in ${store.file}`,
    "Promote it with 'pob2 knowledge promote <id> --evidence <file>' once a verify/ablate run backs it.",
  ];
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

function readEvidenceFile(raw: string): unknown {
  const trimmed = raw.trim();
  const resolved = trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
  if (resolved.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "knowledge promote requires --evidence <json|@file>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  try {
    const raw = fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : resolved;
    // A Windows editor or `Set-Content` may prepend a UTF-8 BOM; JSON.parse rejects it.
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    return JSON.parse(text);
  } catch (err) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Cannot read promotion evidence: ${err instanceof Error ? err.message : String(err)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { evidence: resolved } },
    );
  }
}

function handlePromote(ctx: CliCommandContext, rest: readonly string[]): number {
  const parsed = parseSubFlags(
    rest,
    { booleans: ["--json"], strings: ["--evidence"], positionals: 1 },
    "knowledge promote",
  );
  const id = parsed.positionals[0];
  if (id === undefined || id.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "knowledge promote requires an entry id.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const evidenceRaw = parsed.strings.get("--evidence");
  if (evidenceRaw === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "knowledge promote requires --evidence <json|@file>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const evidence = parsePromotionEvidence(readEvidenceFile(evidenceRaw));
  const store = resolveMemoryStore(ctx.runtimeDir, ctx.env);
  const entries = promoteMemoryEntry(store, id.trim(), evidence);
  const payload = {
    mode: "knowledge-promote",
    id: id.trim(),
    trust: "verified",
    evidence,
    entryCount: entries.length,
  };
  return emitCommandOutput(
    ctx,
    payload,
    `Promoted ${id} to verified with ${evidence.command} evidence (${evidence.metric}).`,
  );
}

function handleForget(ctx: CliCommandContext, rest: readonly string[]): number {
  const parsed = parseSubFlags(rest, { booleans: ["--json"], positionals: 1 }, "knowledge forget");
  const id = parsed.positionals[0];
  if (id === undefined || id.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "knowledge forget requires an entry id.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const store = resolveMemoryStore(ctx.runtimeDir, ctx.env);
  const removed = forgetMemoryEntry(store, id.trim());
  if (!removed) {
    throw new AppError(
      "POE2-KNOWLEDGE-MISSING",
      "AssetMissing",
      `No memory entry '${id.trim()}' to forget.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { id: id.trim() } },
    );
  }
  return emitCommandOutput(ctx, { mode: "knowledge-forget", id: id.trim() }, `Forgot ${id}.`);
}

function handleKnowledge(ctx: CliCommandContext): number {
  const sub = requireSubcommand(ctx.subArgs);
  const rest = ctx.subArgs.slice(1);
  switch (sub) {
    case "status":
      return handleStatus(ctx, rest);
    case "audit":
      return handleAudit(ctx, rest);
    case "show":
      return handleShow(ctx, rest);
    case "remember":
      return handleRemember(ctx, rest);
    case "promote":
      return handlePromote(ctx, rest);
    default:
      return handleForget(ctx, rest);
  }
}

export function registerKnowledgeCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "knowledge",
    summary:
      "Inspect the bundled PoE2 fact knowledge and the locally learned memory (status, audit, show, remember, promote, forget).",
    usage: "<status|audit|show|remember|promote|forget> [options] [--json]",
    subcommands: [
      {
        name: "status",
        usage: "[--patch <p>] [--tree <t>] [--json]",
        summary: "Fact coverage by trust tier and memory health.",
      },
      {
        name: "audit",
        usage: "[--strict] [--patch <p>] [--tree <t>] [--json]",
        summary: "List provenance gaps, stale memory and unbacked claims.",
      },
      {
        name: "show",
        usage: "<topic|slug|id> [--json]",
        summary: "Show fact cards and memory for a topic.",
      },
      {
        name: "remember",
        usage: "--topic T --text S (--command C | --url U | --doc D) [--quoted-text Q] [--json]",
        summary: "Append an unverified memory entry.",
      },
      {
        name: "promote",
        usage: "<id> --evidence <json|@file> [--json]",
        summary: "Promote an entry to verified with engine evidence.",
      },
      { name: "forget", usage: "<id> [--json]", summary: "Delete one memory entry." },
    ],
    handler: handleKnowledge,
  });
}
