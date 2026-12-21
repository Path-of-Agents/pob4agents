// SPDX-License-Identifier: GPL-3.0-only
/**
 * `pob2 verify` — assert a predicted change instead of only reading a delta.
 *
 * Every subcommand runs the existing `what_if` daemon action with `apply:false`
 * (so the CoW transaction rolls the build back and `verified` reports whether it
 * did), then checks the measured change against `--expect up|down|flat`.
 *
 * A failed prediction is a *result*, not an error: the command exits 0 with
 * `expectation.met:false`. `--fail-on-mismatch` turns it into exit 1 with
 * `POE2-EXPECT-MISMATCH` for scripted gating.
 */
import {
  DEFAULT_FLAT_TOLERANCE,
  type ExpectationOutcome,
  evaluateExpectation,
  parseExpectation,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, isRecord } from "@pob4agents/core";
import { normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import {
  MAX_GEM_LEVEL,
  MAX_GEM_QUALITY,
  MAX_NODE_ALLOC_MODE,
  NODE_ALLOC_MODES,
} from "@pob4agents/schema";
import { callDaemon } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";

const DOMAINS: ReadonlySet<string> = new Set(["item", "tree", "gem", "config"]);

/** Flags shared by every domain; stripped before a domain parses its own. */
const COMMON_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--expect",
  "--metric",
  "--tolerance",
  "--target",
]);
const COMMON_BOOL_FLAGS: ReadonlySet<string> = new Set(["--fail-on-mismatch"]);

interface CommonFlags {
  readonly rest: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly failOnMismatch: boolean;
}

/**
 * Split the shared flags out of `args` so each domain parser sees only its own
 * flags. Both `--flag value` and `--flag=value` are accepted.
 */
function extractCommon(args: readonly string[]): CommonFlags {
  const rest: string[] = [];
  const values = new Map<string, string>();
  let failOnMismatch = false;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) {
      continue;
    }
    const eq = token.indexOf("=");
    const key = eq >= 0 ? token.slice(0, eq) : token;
    if (COMMON_BOOL_FLAGS.has(key)) {
      failOnMismatch = true;
      continue;
    }
    if (COMMON_VALUE_FLAGS.has(key)) {
      const inline = eq >= 0 ? token.slice(eq + 1) : undefined;
      const next = inline ?? args[i + 1];
      if (inline === undefined) {
        i += 1;
      }
      if (next === undefined) {
        throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", `${key} requires a value.`, {
          exitCode: EXIT_CODES.INVALID_ARGS,
        });
      }
      values.set(key, next);
      continue;
    }
    rest.push(token);
  }
  return { rest, values, failOnMismatch };
}

interface DomainRun {
  readonly domain: string;
  readonly spec: Readonly<Record<string, unknown>>;
}

function readBool(raw: string | undefined, flag: string): boolean | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const low = raw.trim().toLowerCase();
  if (low === "true" || low === "1" || low === "yes") {
    return true;
  }
  if (low === "false" || low === "0" || low === "no") {
    return false;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Option '${flag}' expects true|false (got '${raw}').`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function requireFlag(value: string | undefined, flag: string, hint: string): string {
  if (value === undefined || value.trim().length === 0) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", `${flag} is required: ${hint}`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  return value;
}

function buildItemSpec(ctx: CliCommandContext, rest: readonly string[]): DomainRun {
  const parsed = parseSubFlags(
    rest,
    { booleans: ["--clipboard"], strings: ["--slot", "--text", "--file"] },
    "verify item",
  );
  const slotRaw = requireFlag(
    parsed.strings.get("--slot"),
    "--slot",
    "verify item needs the equipment slot to compare.",
  );
  const slot = normalizePoe2EquipmentSlot(slotRaw) ?? slotRaw;
  const text = parsed.strings.get("--text");
  const file = parsed.strings.get("--file");
  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const given = [text, file].filter((value) => value !== undefined).length + (useClipboard ? 1 : 0);
  if (given !== 1) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "verify item needs exactly one of --text, --file or --clipboard.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const itemText = resolveCliInput({
    inline: text,
    filePath: file,
    useClipboard,
    cwd: ctx.cwd,
    io: ctx.io,
    ...(ctx.options.platform === undefined ? {} : { platform: ctx.options.platform }),
    ...(ctx.options.clipboardRunner === undefined
      ? {}
      : { clipboardRunner: ctx.options.clipboardRunner }),
  }).content;
  return { domain: "item", spec: { slot, item_text: itemText } };
}

function buildTreeSpec(rest: readonly string[]): DomainRun {
  const parsed = parseSubFlags(
    rest,
    {
      booleans: ["--deallocate"],
      strings: ["--node", "--alloc-mode", "--attribute-node", "--attribute"],
    },
    "verify tree",
  );
  const node = parseIntFlag(parsed.strings.get("--node"), "--node", { min: 1 });
  const allocMode = parseIntFlag(parsed.strings.get("--alloc-mode"), "--alloc-mode", {
    min: 0,
    max: MAX_NODE_ALLOC_MODE,
  });
  const attributeNode = parseIntFlag(parsed.strings.get("--attribute-node"), "--attribute-node", {
    min: 1,
  });
  const attribute = parsed.strings.get("--attribute");
  if (node === undefined && attributeNode === undefined && allocMode === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "verify tree needs --node, --attribute-node or --alloc-mode.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (attributeNode !== undefined && attribute === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "verify tree --attribute-node requires --attribute str|dex|int.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return {
    domain: "tree",
    spec: {
      ...(node !== undefined ? { tree_node: node } : {}),
      ...(node !== undefined && parsed.booleans.get("--deallocate") === true
        ? { tree_action: "remove" }
        : {}),
      ...(allocMode !== undefined ? { alloc_mode: allocMode } : {}),
      ...(attributeNode !== undefined ? { attribute_node: attributeNode } : {}),
      ...(attribute !== undefined ? { attribute } : {}),
    },
  };
}

function buildGemSpec(rest: readonly string[]): DomainRun {
  const parsed = parseSubFlags(
    rest,
    {
      strings: ["--group", "--gem-index", "--gem-level", "--gem-quality", "--gem-enabled"],
    },
    "verify gem",
  );
  const group = parseIntFlag(parsed.strings.get("--group"), "--group", { min: 1 });
  const index = parseIntFlag(parsed.strings.get("--gem-index"), "--gem-index", { min: 1 });
  const level = parseIntFlag(parsed.strings.get("--gem-level"), "--gem-level", {
    min: 1,
    max: MAX_GEM_LEVEL,
  });
  const quality = parseIntFlag(parsed.strings.get("--gem-quality"), "--gem-quality", {
    min: 0,
    max: MAX_GEM_QUALITY,
  });
  const enabled = readBool(parsed.strings.get("--gem-enabled"), "--gem-enabled");
  if (level === undefined && quality === undefined && enabled === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "verify gem needs --gem-level, --gem-quality or --gem-enabled.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return {
    domain: "gem",
    spec: {
      ...(group !== undefined ? { gem_group: group } : {}),
      ...(index !== undefined ? { gem_index: index } : {}),
      ...(level !== undefined ? { gem_level: level } : {}),
      ...(quality !== undefined ? { gem_quality: quality } : {}),
      ...(enabled !== undefined ? { gem_enabled: enabled } : {}),
    },
  };
}

function buildConfigSpec(rest: readonly string[]): DomainRun {
  const parsed = parseSubFlags(
    rest,
    { strings: ["--config-key", "--config-value", "--custom-mods"] },
    "verify config",
  );
  const key = parsed.strings.get("--config-key");
  const value = parsed.strings.get("--config-value");
  const customMods = parsed.strings.get("--custom-mods");
  if (key === undefined && customMods === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "verify config needs --config-key (with --config-value) or --custom-mods.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (key !== undefined && value === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "verify config --config-key requires --config-value.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return {
    domain: "config",
    spec: {
      ...(key !== undefined ? { config_key: key } : {}),
      ...(value !== undefined ? { config_value: value } : {}),
      ...(customMods !== undefined ? { custom_mods: customMods } : {}),
    },
  };
}

function buildDomain(ctx: CliCommandContext, domain: string, rest: readonly string[]): DomainRun {
  if (domain === "item") {
    return buildItemSpec(ctx, rest);
  }
  if (domain === "tree") {
    return buildTreeSpec(rest);
  }
  if (domain === "gem") {
    return buildGemSpec(rest);
  }
  return buildConfigSpec(rest);
}

/** Before/after maps built from the daemon's per-metric delta table. */
function metricMaps(res: Readonly<Record<string, unknown>>): {
  before: Record<string, number>;
  after: Record<string, number>;
} {
  const before: Record<string, number> = {};
  const after: Record<string, number> = {};
  const delta = isRecord(res.delta) ? res.delta : {};
  for (const [metric, entry] of Object.entries(delta)) {
    if (!isRecord(entry)) {
      continue;
    }
    if (typeof entry.before === "number") {
      before[metric] = entry.before;
    }
    if (typeof entry.after === "number") {
      after[metric] = entry.after;
    }
  }
  return { before, after };
}

/**
 * Headline values from the what-if digests. A metric that did not change never
 * appears in `delta`, so a `--expect flat` check needs these anchors to see it.
 */
function digestStats(res: Readonly<Record<string, unknown>>): {
  before: Record<string, number>;
  after: Record<string, number>;
} {
  const pick = (value: unknown): Record<string, number> => {
    if (!isRecord(value)) {
      return {};
    }
    const out: Record<string, number> = {};
    const key = typeof value.primaryDpsKey === "string" ? value.primaryDpsKey : "CombinedDPS";
    if (typeof value.primaryDps === "number") {
      out[key] = value.primaryDps;
    }
    if (typeof value.totalEhp === "number") {
      out.TotalEHP = value.totalEhp;
    }
    if (typeof value.life === "number") {
      out.Life = value.life;
    }
    if (typeof value.spirit === "number") {
      out.Spirit = value.spirit;
    }
    return out;
  };
  return { before: pick(res.before), after: pick(res.after) };
}

/** Digest anchors first, then the exact per-metric delta values on top. */
function mergeMetricMaps(
  base: Record<string, number>,
  delta: Record<string, number>,
): Record<string, number> {
  return { ...base, ...delta };
}

function formatVerifyMarkdown(
  domain: string,
  outcome: ExpectationOutcome,
  verified: boolean,
  target: string,
): string {
  const pct =
    outcome.deltaPct === null
      ? ""
      : ` (${outcome.delta >= 0 ? "+" : ""}${outcome.deltaPct.toFixed(2)}%)`;
  return [
    `### Verify ${domain} (slot=\`${target}\`)`,
    `- ${outcome.metric}: ${outcome.before} -> ${outcome.after} (${outcome.delta >= 0 ? "+" : ""}${outcome.delta}${pct})`,
    `- expected ${outcome.expect}: ${outcome.met ? "MET" : "NOT MET"}`,
    ...(outcome.reason === undefined ? [] : [`- reason: ${outcome.reason}`]),
    `- rollback verified: ${String(verified)}`,
  ].join("\n");
}

async function handleVerify(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const domain = args[0];
  if (domain === undefined || !DOMAINS.has(domain)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `verify requires one of: ${[...DOMAINS].join(", ")}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { domains: [...DOMAINS] } },
    );
  }
  const rest = args.slice(1);
  const common = extractCommon(rest);
  const expectRaw = common.values.get("--expect");
  const expect = parseExpectation(expectRaw);
  if (expect === null) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      expectRaw === undefined
        ? "verify requires --expect up|down|flat: state the change you predict."
        : `--expect expects up|down|flat (got '${expectRaw}').`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { expect: expectRaw ?? null } },
    );
  }
  const target = resolveTargetSlot(common.values.get("--target"), ctx.env);
  const metric = common.values.get("--metric");
  const toleranceRaw = common.values.get("--tolerance");
  const tolerance =
    toleranceRaw === undefined ? DEFAULT_FLAT_TOLERANCE : Number.parseFloat(toleranceRaw);
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "--tolerance must be a non-negative number.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const run = buildDomain(ctx, domain, common.rest);
  const res = await callDaemon(
    "what_if",
    {
      target,
      apply: false,
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
      ...run.spec,
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform, timeoutMs: 90_000 },
  );

  const maps = metricMaps(res);
  const digests = digestStats(res);
  const before = mergeMetricMaps(digests.before, maps.before);
  const after = mergeMetricMaps(digests.after, maps.after);
  const outcome = evaluateExpectation(
    { before, after, ...(metric === undefined ? {} : { metric }) },
    expect,
    { tolerance },
  );
  const verified = res.verified === true;

  const payload = {
    mode: "verify",
    domain,
    target,
    applied: false,
    spec: run.spec,
    expectation: outcome,
    delta: isRecord(res.delta) ? res.delta : {},
    before: isRecord(res.before) ? res.before : null,
    after: isRecord(res.after) ? res.after : null,
    verified,
    rev: res.rev,
    ...(typeof res.restoreFallback === "string" ? { restoreFallback: res.restoreFallback } : {}),
    ...(Array.isArray(res.warnings) ? { warnings: res.warnings } : {}),
  };
  if (!outcome.met && common.failOnMismatch) {
    // One envelope only: the mismatch is reported as the command's sole JSON
    // result, with the measurement kept in `details`.
    throw new AppError(
      "POE2-EXPECT-MISMATCH",
      "InvalidArgs",
      `Expected ${expect} but ${outcome.metric} moved ${outcome.delta}.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: { expectation: outcome, verified, delta: payload.delta, rev: res.rev },
      },
    );
  }
  const emitted = emitCommandOutput(
    ctx,
    payload,
    formatVerifyMarkdown(domain, outcome, verified, target),
  );
  return emitted;
}

export function registerVerifyCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "verify",
    summary:
      "Assert a predicted change (--expect up|down|flat) on an item, tree node, gem or config, with rollback proof.",
    usage: "<item|tree|gem|config> [options] --expect up|down|flat [--fail-on-mismatch] [--json]",
    subcommands: [
      {
        name: "item",
        usage: "--slot S (--text T | --file F | --clipboard) [--expect e]",
        summary: "Compare equipping an item against the current slot.",
      },
      {
        name: "tree",
        usage: `--node N [--deallocate] | --attribute-node N --attribute str|dex|int | --alloc-mode ${NODE_ALLOC_MODES.join("|")}`,
        summary: "Compare allocating or removing a passive node.",
      },
      {
        name: "gem",
        usage: "[--group G] [--gem-index I] (--gem-level L | --gem-quality Q | --gem-enabled b)",
        summary: "Compare a gem level, quality or enabled change.",
      },
      {
        name: "config",
        usage: "(--config-key K --config-value V | --custom-mods TEXT)",
        summary: "Compare a Config-tab or custom-mods change.",
      },
    ],
    handler: (ctx) => handleVerify(ctx, ctx.subArgs),
  });
}
