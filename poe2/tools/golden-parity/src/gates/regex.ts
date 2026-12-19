// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { validateTabletRegexOutput, validateWaystoneRegexOutput } from "../comparator.js";
import { runCommandAsync, runWithConcurrency } from "../oracle/targets.js";
import { isRecord, type ParityCheckRecord, type ParityPaths, type ParityTarget } from "../types.js";
import { runGate3WaystoneChineseCheck } from "./stage3.js";
import { extractExplicitStats } from "./tablet.js";

const REALMS = ["intl", "tw", "cn"] as const;
type RealmId = (typeof REALMS)[number];

const TABLET_INTENT_REGEXES: Readonly<Record<string, RegExp>> = {
  monster_effectiveness: /^monsters have #% increased effectiveness$/i,
  breach_wombgifts: /#% increased quantity of wombgifts found in map/i,
  breach_hiveblood: /#% increased quantity of hiveblood found in map/i,
  breach_rare_eff: /#% increased effectiveness of rare breach monsters/i,
  ritual_extra_reroll: /ritual altars.*allow rerolling favours an additional time/i,
  ritual_omen: /ritual favours.*increased chance to be omens/i,
  ritual_zero_reroll: /favours rerolled.*cost no tribute/i,
  ritual_tribute: /monsters sacrificed at ritual altars.*increased tribute/i,
  abyss_extra: /area contains # additional abysses|area contains an additional abyss/i,
  abyss_desecrated: /#% increased chance for desecrated currency from abysses/i,
  abyss_double_rewards: /abyss pits.*twice as likely to have rewards/i,
  abyss_depths: /abysses.*increased chance to lead to an abyssal depths/i,
  boss_quantity: /#% increased quantity of items dropped by map bosses/i,
  boss_rarity: /#% increased rarity of items dropped by map bosses/i,
  boss_waystones: /#% increased quantity of waystones dropped by map bosses/i,
};

const TABLET_STRATEGY_INTENTS: Readonly<Record<string, readonly string[]>> = {
  breach: ["breach_wombgifts", "breach_hiveblood", "monster_effectiveness", "breach_rare_eff"],
  ritual: ["ritual_extra_reroll", "ritual_omen", "ritual_zero_reroll", "ritual_tribute"],
  abyss: ["abyss_desecrated", "abyss_double_rewards", "abyss_depths", "abyss_extra"],
  boss: ["boss_quantity", "boss_rarity", "boss_waystones"],
};

const MAP_STAT_FILTER_RE =
  /\b(map|area|tablet|breach|ritual|abyss|delirium|expedition|boss|beacon)\b/i;

function readJsonFile(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

async function runGate3TabletRegex(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord> {
  const intlExplicit = extractExplicitStats(
    readJsonFile(path.join(paths.metaFixtureDir, "intl_stats.json")),
  );
  const realmById = new Map<RealmId, Map<string, string>>();
  for (const realm of REALMS) {
    const entries = extractExplicitStats(
      readJsonFile(path.join(paths.metaFixtureDir, `${realm}_stats.json`)),
    );
    const map = new Map<string, string>();
    for (const e of entries) {
      if (!map.has(e.id)) {
        map.set(e.id, e.text);
      }
    }
    realmById.set(realm, map);
  }

  const jobs: Array<{ readonly strategy: string; readonly realm: RealmId }> = [];
  for (const strategy of Object.keys(TABLET_STRATEGY_INTENTS)) {
    for (const realm of REALMS) {
      jobs.push({ strategy, realm });
    }
  }

  const failures: string[] = [];
  let totalRuns = 0;

  await runWithConcurrency(jobs, 4, async ({ strategy, realm }) => {
    const intents = TABLET_STRATEGY_INTENTS[strategy] ?? [];
    const targetIds = new Set<string>();
    const targetTexts = new Map<string, string>();
    const localMap = realmById.get(realm) ?? new Map<string, string>();
    for (const intent of intents) {
      const re = TABLET_INTENT_REGEXES[intent];
      if (re === undefined) {
        continue;
      }
      const matched = intlExplicit.find((e) => re.test(e.text));
      if (matched !== undefined) {
        targetIds.add(matched.id);
        targetTexts.set(intent, localMap.get(matched.id) ?? matched.text);
      }
    }
    const decoys: string[] = [];
    const seen = new Set<string>();
    for (const e of intlExplicit) {
      if (targetIds.has(e.id) || seen.has(e.id) || !MAP_STAT_FILTER_RE.test(e.text)) {
        continue;
      }
      seen.add(e.id);
      decoys.push(localMap.get(e.id) ?? e.text);
    }
    const res = await runCommandAsync(
      candidate.buildCommand([
        "tablet",
        "regex",
        "--strategy",
        strategy,
        "--realm",
        realm,
        "--json",
      ]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
    );
    totalRuns += 1;
    if (res.exitCode !== 0) {
      failures.push(`${strategy}/${realm}: exit=${res.exitCode}`);
      return;
    }
    const errs = validateTabletRegexOutput(res.json, decoys, targetTexts);
    if (errs.length > 0) {
      failures.push(`${strategy}/${realm}: ${errs.join("; ")}`);
    }
  });

  return {
    name: "gate3.tablet_regex_tri_realm",
    passed: failures.length === 0,
    skipped: false,
    detail:
      failures.length === 0
        ? `verified ${totalRuns} tablet regex runs across intl/tw/cn (all <=50 runes, 0 decoy false positives)`
        : failures.slice(0, 4).join(" | "),
  };
}

async function runGate3WaystoneRegex(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord> {
  const bricksDoc = readJsonFile(paths.waystoneBricksPath);
  const bricks = isRecord(bricksDoc) && Array.isArray(bricksDoc.bricks) ? bricksDoc.bricks : [];
  const rawDecoys = isRecord(bricksDoc) && Array.isArray(bricksDoc.decoys) ? bricksDoc.decoys : [];
  const avoidKeys = ["no_regen", "minus_max_res", "ele_pen"];
  const avoidSet = new Set(avoidKeys);
  const failures: string[] = [];

  for (const realm of REALMS) {
    const targetMap = new Map<string, string>();
    const decoys: string[] = [];
    for (const b of bricks) {
      if (!isRecord(b) || typeof b.key !== "string" || typeof b[realm] !== "string") {
        continue;
      }
      if (avoidSet.has(b.key)) {
        targetMap.set(b.key, b[realm]);
      } else {
        decoys.push(b[realm]);
      }
    }
    for (const d of rawDecoys) {
      if (isRecord(d) && typeof d[realm] === "string") {
        decoys.push(d[realm]);
      }
    }

    const res = await runCommandAsync(
      candidate.buildCommand([
        "regex",
        "waystone",
        "--avoid",
        avoidKeys.join(","),
        "--min-quant",
        "80",
        "--realm",
        realm,
        "--json",
      ]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
    );
    if (res.exitCode !== 0) {
      failures.push(`waystone/${realm}: exit=${res.exitCode}`);
      continue;
    }
    const errs = validateWaystoneRegexOutput(res.json, targetMap, decoys, 80);
    if (errs.length > 0) {
      failures.push(`waystone/${realm}: ${errs.join("; ")}`);
    }
  }

  return {
    name: "gate3.waystone_regex_tri_realm",
    passed: failures.length === 0,
    skipped: false,
    detail:
      failures.length === 0
        ? "verified regex waystone across intl/tw/cn (<=50 runes, 0 decoy false positives, exact gteIntRegex(80))"
        : failures.join(" | "),
  };
}

export async function runGate3RegexChecks(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord[]> {
  return [
    await runGate3TabletRegex(paths, candidate),
    await runGate3WaystoneRegex(paths, candidate),
    await runGate3WaystoneChineseCheck(paths, candidate),
  ];
}
