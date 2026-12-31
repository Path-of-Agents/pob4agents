// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { findUpDir } from "@pob4agents/lua-bridge";
import type { CliRunOptions } from "@pob4agents/pob2-cli";
import {
  CliErrorEnvelopeSchema,
  TabletInspectOutputSchema,
  TabletPlanOutputSchema,
  TabletRegexOutputSchema,
  WaystoneRegexOutputSchema,
} from "@pob4agents/schema";
import { type CliCapture, captureCli as captureCliWith } from "./support/cli.js";

const REPO_ROOT = findUpDir("pnpm-workspace.yaml") ?? process.cwd();
const META_DIR = path.join(REPO_ROOT, "assets", "data", "trade2_meta");
const DRIFTED_META_DIR = path.join(
  REPO_ROOT,
  "tools",
  "data-pipeline",
  "fixtures",
  "trade2_meta",
  "drifted_1_0",
);
const TABLETS_DIR = path.join(REPO_ROOT, "tools", "golden-parity", "fixtures", "tablets");
const RELIC_POOL = path.join(
  REPO_ROOT,
  "tools",
  "golden-parity",
  "fixtures",
  "workloads",
  "relic_pool_45.json",
);
const RISKY_SUMMARY = path.join(
  REPO_ROOT,
  "tools",
  "golden-parity",
  "fixtures",
  "builds",
  "sample_summary_risky.json",
);

function parseJsonUnknown(raw: string): unknown {
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed = parseJsonUnknown(raw);
  assert.ok(
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed),
    `Expected JSON object, got: ${raw.slice(0, 200)}`,
  );
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed)) {
    out[k] = v;
  }
  return out;
}

function captureCli(argv: readonly string[], options: CliRunOptions = {}): Promise<CliCapture> {
  return captureCliWith(argv, {
    ...options,
    env: {
      POB2_NO_CHANGELOG_NOTICE: "1",
      POB2_OFFLINE: "1",
      POB2_META_FIXTURE_DIR: META_DIR,
      ...options.env,
    },
  });
}

describe("Stage-1 CLI command contracts (tablet, regex, relic, craft, fix-gaps, spirit, update)", () => {
  it("tablet plan enforces securable lock, 1-use uniques, build warnings, and 1.0 drift circuit breaker", async () => {
    // 1. CN breach plan with risky build summary
    const breachCn = await captureCli([
      "tablet",
      "plan",
      "--strategy",
      "breach",
      "--realm",
      "cn",
      "--waystone-mods",
      "6",
      "--build-summary",
      RISKY_SUMMARY,
      "--offline",
      "--json",
    ]);
    assert.equal(breachCn.code, 0, breachCn.stdout + breachCn.stderr);
    const parsedBreach = TabletPlanOutputSchema.parse(parseJsonUnknown(breachCn.stdout));
    assert.equal(parsedBreach.realm, "cn");
    assert.equal(parsedBreach.unlockedSlots, 3);
    assert.equal(parsedBreach.minUsesApplied, 10);
    assert.equal(parsedBreach.queryPayload.query.status.option, "securable");
    assert.equal(parsedBreach.fallbackApplied, false);
    assert.ok(
      (parsedBreach.buildWarnings ?? []).some((w) => w.code === "RANDOM_MODS_BRICK_RISK"),
      "expected RANDOM_MODS_BRICK_RISK on risky build summary",
    );

    // 2. 1-use unique auto-locks minUsesApplied = 1
    const oneUse = await captureCli([
      "tablet",
      "plan",
      "--strategy",
      "abyss",
      "--unique",
      "Unforeseen Consequences",
      "--offline",
      "--json",
    ]);
    assert.equal(oneUse.code, 0, oneUse.stdout);
    const parsedOneUse = TabletPlanOutputSchema.parse(parseJsonUnknown(oneUse.stdout));
    assert.equal(parsedOneUse.minUsesApplied, 1);

    // 3. 1.0 drift fixture triggers circuit breaker with non-empty driftWarnings and candidateStats
    const drifted = await captureCli(
      ["tablet", "plan", "--strategy", "breach", "--realm", "intl", "--offline", "--json"],
      { env: { POB2_META_FIXTURE_DIR: DRIFTED_META_DIR } },
    );
    assert.equal(drifted.code, 0, drifted.stdout);
    const parsedDrift = TabletPlanOutputSchema.parse(parseJsonUnknown(drifted.stdout));
    assert.equal(parsedDrift.fallbackApplied, true);
    assert.ok(parsedDrift.driftWarnings.length > 0);
    assert.ok(parsedDrift.candidateStats.length > 0);
  });

  it("tablet inspect parses EN/TW/CN fixtures, reverse-roll audit, and R-10 disclosure (no reforge)", async () => {
    const magicFile = path.join(TABLETS_DIR, "en_breach_magic_open.txt");
    const resMagic = await captureCli([
      "tablet",
      "inspect",
      "--file",
      magicFile,
      "--price",
      "--offline",
      "--json",
    ]);
    assert.equal(resMagic.code, 0, resMagic.stdout + resMagic.stderr);
    const parsedMagic = TabletInspectOutputSchema.parse(parseJsonUnknown(resMagic.stdout));
    assert.equal(parsedMagic.canonicalBase, "Breach Tablet");
    assert.equal(parsedMagic.verdict, "UPGRADE_CANDIDATE");
    assert.match(parsedMagic.weightDisclosure ?? "", /DropChance=1/);
    assert.equal(parsedMagic.price?.tier, "L0");

    const twFile = path.join(TABLETS_DIR, "tw_ritual_fodder.txt");
    const resTw = await captureCli([
      "tablet",
      "inspect",
      "--file",
      twFile,
      "--realm",
      "tw",
      "--json",
    ]);
    assert.equal(resTw.code, 0, resTw.stdout);
    const parsedTw = TabletInspectOutputSchema.parse(parseJsonUnknown(resTw.stdout));
    assert.equal(parsedTw.canonicalBase, "Ritual Tablet");
    assert.equal(parsedTw.verdict, "LOW_VALUE");

    // Deleted --reforge-uses flag must be rejected cleanly with POE2-INVALID-ARGS
    const resReforge = await captureCli([
      "tablet",
      "inspect",
      "--file",
      twFile,
      "--reforge-uses",
      "3,3,4",
      "--json",
    ]);
    assert.equal(resReforge.code, 1);
    assert.match(resReforge.stdout, /POE2-INVALID-ARGS/);
  });

  it("tablet regex, regex waystone, regex starter, and relic plan satisfy Gate 3 & Workload S2", async () => {
    const tabRe = await captureCli([
      "tablet",
      "regex",
      "--strategy",
      "ritual",
      "--realm",
      "cn",
      "--bench-iterations",
      "3",
      "--offline",
      "--json",
    ]);
    assert.equal(tabRe.code, 0, tabRe.stdout + tabRe.stderr);
    const parsedTabRe = TabletRegexOutputSchema.parse(parseJsonUnknown(tabRe.stdout));
    assert.ok(parsedTabRe.charCount <= 50);

    const wsRe = await captureCli([
      "regex",
      "waystone",
      "--avoid",
      "no_regen,ele_weakness,minus_max_res",
      "--min-quant",
      "80",
      "--min-pack",
      "30",
      "--realm",
      "intl",
      "--offline",
      "--json",
    ]);
    assert.equal(wsRe.code, 0, wsRe.stdout + wsRe.stderr);
    const parsedWsRe = WaystoneRegexOutputSchema.parse(parseJsonUnknown(wsRe.stdout));
    assert.ok(parsedWsRe.charCount <= 50);
    assert.equal(parsedWsRe.numericFilters?.minQuant, 80);
    assert.equal(parsedWsRe.numericFilters?.minPack, 30);

    // Silently accepts and ignores --target <slug> and --target=<slug> on regex waystone
    const wsListPlain = await captureCli(["regex", "waystone", "--list", "--json"]);
    const wsListTarget = await captureCli([
      "regex",
      "waystone",
      "--list",
      "--target",
      "oj12_amz05",
      "--json",
    ]);
    const wsListTargetEq = await captureCli([
      "regex",
      "waystone",
      "--list",
      "--target=oj12_amz05",
      "--json",
    ]);
    assert.equal(wsListPlain.code, 0, wsListPlain.stdout);
    assert.equal(wsListTarget.code, 0, wsListTarget.stdout + wsListTarget.stderr);
    assert.equal(wsListTargetEq.code, 0, wsListTargetEq.stdout + wsListTargetEq.stderr);
    assert.equal(wsListTarget.stdout, wsListPlain.stdout);
    assert.equal(wsListTargetEq.stdout, wsListPlain.stdout);

    const wsReTarget = await captureCli([
      "regex",
      "waystone",
      "--avoid",
      "no_regen,ele_weakness,minus_max_res",
      "--min-quant",
      "80",
      "--min-pack",
      "30",
      "--realm",
      "intl",
      "--target",
      "oj12_amz05",
      "--offline",
      "--json",
    ]);
    assert.equal(wsReTarget.code, 0, wsReTarget.stdout + wsReTarget.stderr);
    assert.equal(wsReTarget.stdout, wsRe.stdout);

    const wsTargetMissingVal = await captureCli([
      "regex",
      "waystone",
      "--list",
      "--target",
      "--json",
    ]);
    assert.equal(wsTargetMissingVal.code, 1);
    assert.match(wsTargetMissingVal.stdout, /POE2-INVALID-ARGS/);

    // Valid normalizeSlotName targets (including leading '_' or '.') remain accepted and ignored.
    for (const validSlot of ["_slot", ".slot"]) {
      const okTarget = await captureCli([
        "regex",
        "waystone",
        "--target",
        validSlot,
        "--list",
        "--json",
      ]);
      assert.equal(
        okTarget.code,
        0,
        `expected exit 0 for --target ${validSlot}: ${okTarget.stdout}`,
      );
    }

    // Adjacent flag or invalid slot name after --target must not be silently swallowed.
    for (const badArgv of [
      ["regex", "waystone", "--target", "--list", "--json"],
      ["regex", "waystone", "--target", "--list", "--avoid", "no_regen", "--json"],
      ["regex", "waystone", "--target", ".", "--list", "--json"],
      ["regex", "waystone", "--target", "..", "--list", "--json"],
      ["regex", "waystone", "--target", "bad/slot", "--list", "--json"],
      ["regex", "waystone", "--target=-flag", "--list", "--json"],
    ]) {
      const badTarget = await captureCli(badArgv);
      assert.equal(badTarget.code, 1, `expected exit 1 for ${badArgv.join(" ")}`);
      assert.match(badTarget.stdout, /POE2-INVALID-ARGS/);
    }

    const starterRe = await captureCli([
      "regex",
      "starter",
      "--max-level",
      "45",
      "--realm",
      "tw",
      "--json",
    ]);
    assert.equal(starterRe.code, 0, starterRe.stdout);
    const starterJson = parseJsonRecord(starterRe.stdout);
    assert.ok(Number(starterJson.charCount) <= 50);

    const relicRes = await captureCli(["relic", "plan", "--pool", RELIC_POOL, "--json"]);
    assert.equal(relicRes.code, 0, relicRes.stdout + relicRes.stderr);
    const relicJson = parseJsonRecord(relicRes.stdout);
    assert.equal(relicJson.bestScore, 965);
    assert.equal(relicJson.nodesExplored, 630442);

    // No pool, no plan: the answer is the trade link alone, never a board built from sample relics.
    const linkRes = await captureCli(["relic", "plan", "--json"]);
    assert.equal(linkRes.code, 0, linkRes.stdout + linkRes.stderr);
    const linkJson = parseJsonRecord(linkRes.stdout);
    assert.match(String(linkJson.tradeUrl), /^https:\/\//);
    assert.match(String(linkJson.hint), /No board plan: pass `--pool <file>`/);
    for (const planKey of [
      "board",
      "poolCount",
      "bestScore",
      "top5",
      "bestPlacements",
      "nodesExplored",
      "bench",
    ]) {
      assert.equal(Object.hasOwn(linkJson, planKey), false, planKey);
    }
    const linkText = await captureCli(["relic", "plan"]);
    assert.equal(linkText.code, 0, linkText.stdout + linkText.stderr);
    assert.match(linkText.stdout, /No board plan: pass `--pool <file>`/);
    assert.doesNotMatch(linkText.stdout, /Best score|Pool size/);

    const benchRes = await captureCli(["relic", "plan", "--bench-iterations", "2", "--json"]);
    assert.equal(benchRes.code, 1, benchRes.stdout + benchRes.stderr);
    assert.equal(parseJsonRecord(benchRes.stdout).code, "POE2-INVALID-ARGS");
    // A pool that is blank, missing, a directory or not JSON is a bad request too.
    const poolDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-relic-pool-"));
    try {
      const notJson = path.join(poolDir, "pool.txt");
      fs.writeFileSync(notJson, "Urn Relic, 1x2\n", "utf8");
      const missing = path.join(poolDir, "no_such_pool.json");
      for (const badPool of [" ", "--pool=", missing, poolDir, notJson]) {
        const badArgs = badPool === "--pool=" ? [badPool] : ["--pool", badPool];
        const badRes = await captureCli(["relic", "plan", ...badArgs, "--json"]);
        assert.equal(badRes.code, 1, badRes.stdout + badRes.stderr);
        assert.equal(parseJsonRecord(badRes.stdout).code, "POE2-INVALID-ARGS", badPool);
      }
    } finally {
      fs.rmSync(poolDir, { recursive: true, force: true });
    }
  });

  it("craft inspect, odds, plan, sweetspot, and legacy --target rejection work end-to-end", async () => {
    // Base inspection with #34-B3 stale-base prefix warning
    const staleRes = await captureCli([
      "craft",
      "inspect",
      "--base",
      "Expert Hexer's Robe",
      "--ilvl",
      "82",
      "--json",
    ]);
    assert.equal(staleRes.code, 0, staleRes.stdout + staleRes.stderr);
    const staleJson = parseJsonRecord(staleRes.stdout);
    assert.equal(staleJson.ok, true);
    assert.ok(staleJson.staleBaseWarning !== null);

    // #34-B6 CN tablet base resolves cleanly without POE2-UNKNOWN-BASE
    const cnTablet = await captureCli([
      "craft",
      "inspect",
      "--base",
      "驱灵仪式石板",
      "--ilvl",
      "80",
      "--json",
    ]);
    assert.equal(cnTablet.code, 0, cnTablet.stdout);
    assert.equal(parseJsonRecord(cnTablet.stdout).baseType, "Ritual Tablet");

    // craft odds (--outcomes & --want)
    const oddsOutcomes = await captureCli([
      "craft",
      "odds",
      "--base",
      "Attuned Wand",
      "--ilvl",
      "82",
      "--outcomes",
      "--json",
    ]);
    assert.equal(oddsOutcomes.code, 0, oddsOutcomes.stdout + oddsOutcomes.stderr);
    assert.ok(Number(parseJsonRecord(oddsOutcomes.stdout).familyCount) > 0);

    const oddsWant = await captureCli([
      "craft",
      "odds",
      "--base",
      "Attuned Wand",
      "--ilvl",
      "82",
      "--want",
      "T2 Spell Damage",
      "--lever",
      "Perfect Orb of Transmutation",
      "--json",
    ]);
    assert.equal(oddsWant.code, 0, oddsWant.stdout + oddsWant.stderr);
    assert.equal(parseJsonRecord(oddsWant.stdout).ok, true);

    // craft next with Ctrl+C item text
    const wandText = [
      "Item Class: Wands",
      "Rarity: Magic",
      "Attuned Wand",
      "--------",
      "Item Level: 82",
      "--------",
      "78% increased Spell Damage",
    ].join("\n");
    const nextRes = await captureCli([
      "craft",
      "next",
      "--text",
      wandText,
      "--want",
      "T2 Cast Speed",
      "--sims",
      "40",
      "--json",
    ]);
    assert.equal(nextRes.code, 0, nextRes.stdout + nextRes.stderr);
    assert.equal(parseJsonRecord(nextRes.stdout).ok, true);

    // craft plan on Wand
    const planRes = await captureCli([
      "craft",
      "plan",
      "--base",
      "Attuned Wand",
      "--ilvl",
      "82",
      "--want",
      "T2 Gain Extra Lightning Damage",
      "--sims",
      "50",
      "--json",
    ]);
    assert.equal(planRes.code, 0, planRes.stdout + planRes.stderr);
    const planJson = parseJsonRecord(planRes.stdout);
    assert.equal(planJson.ok, true);
    assert.ok(Number(planJson.expectedCostEx) > 0);

    // craft sweetspot
    const sweetRes = await captureCli([
      "craft",
      "sweetspot",
      "--base",
      "Attuned Wand",
      "--want",
      "T2 Gain Extra Lightning Damage",
      "--json",
    ]);
    assert.equal(sweetRes.code, 0, sweetRes.stdout + sweetRes.stderr);
    const sweetJson = parseJsonRecord(sweetRes.stdout);
    assert.equal(sweetJson.ok, true);
    assert.ok(Number(sweetJson.optimalMinIlvl) >= 1);

    // Legacy --target rejected with migration hint
    const legacyTarget = await captureCli([
      "craft",
      "plan",
      "--base",
      "Attuned Wand",
      "--target",
      "T1 Spell Damage",
      "--json",
    ]);
    assert.equal(legacyTarget.code, 1);
    const errEnv = CliErrorEnvelopeSchema.parse(parseJsonUnknown(legacyTarget.stdout));
    assert.equal(errEnv.code, "POE2-INVALID-ARGS");
    assert.match(errEnv.error, /--want/);
  });

  it("describes spirit as a read-only planner without advertising --apply", async () => {
    const help = await captureCli(["spirit", "--help"]);
    assert.equal(help.code, 0, help.stderr);
    assert.match(help.stdout, /read-only/i);
    assert.match(help.stdout, /--full-repack/);
    assert.doesNotMatch(help.stdout, /--apply/);
  });

  it("rejects spirit --apply in every mode without starting a daemon", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-spirit-"));
    try {
      for (const args of [
        [],
        ["--target", "alt"],
        ["--budget", "220"],
        ["--build-summary", "{}"],
      ]) {
        const res = await captureCli(["spirit", ...args, "--apply", "--json"], { runtimeDir });
        assert.equal(res.code, 1, res.stdout + res.stderr);
        const err = CliErrorEnvelopeSchema.parse(parseJsonUnknown(res.stdout));
        assert.equal(err.code, "POE2-INVALID-ARGS");
        assert.match(err.error, /--apply/);
        assert.match(err.error, /read-only/i);
      }
      assert.deepEqual(fs.readdirSync(runtimeDir), []);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("fix-gaps offline build-summary, spirit --budget, and update --offline work cleanly", async () => {
    const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rebalance-"));
    try {
      const fixRes = await captureCli(
        ["fix-gaps", "--build-summary", RISKY_SUMMARY, "--overcap", "20", "--json"],
        { env: { POB2_RUNTIME_DIR: tmpRuntime } },
      );
      assert.equal(fixRes.code, 0, fixRes.stdout + fixRes.stderr);
      const fixJson = parseJsonRecord(fixRes.stdout);
      assert.equal(fixJson.policy, "cap_plus_overcap_buffer_no_equalization");

      const spiritRes = await captureCli(["spirit", "--budget", "220", "--json"], {
        env: { POB2_RUNTIME_DIR: tmpRuntime },
      });
      assert.equal(spiritRes.code, 0, spiritRes.stdout + spiritRes.stderr);
      const spiritJson = parseJsonRecord(spiritRes.stdout);
      assert.equal(spiritJson.mode, "pack");
      assert.equal(spiritJson.applied, false);
      assert.ok(Number(spiritJson.achievedSpirit) <= 220);
      assert.ok(Number(spiritJson.achievedSpirit) > 0);

      const updRes = await captureCli(["update", "--offline", "--json"], {
        homeDir: path.join(tmpRuntime, "home"),
        env: { POB2_RUNTIME_DIR: tmpRuntime },
      });
      assert.equal(updRes.code, 0, updRes.stdout + updRes.stderr);
      assert.equal(parseJsonRecord(updRes.stdout).state, "bootstrap_missing");
    } finally {
      fs.rmSync(tmpRuntime, { recursive: true, force: true });
    }
  });
});
