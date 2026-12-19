// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateEnvelope } from "./comparator.js";
import {
  hasRegisteredCommand,
  probeCandidateCommands,
  resolveCandidateTarget,
  runCommandAsync,
  runWithConcurrency,
} from "./oracle/targets.js";
import {
  type GtConsistencySummary,
  isRecord,
  type ParityCheckRecord,
  type ParityPaths,
  type ParityRunOptions,
  type ParityTarget,
  type RegisteredCommandsMap,
} from "./types.js";

interface ClipboardFixtureEntry {
  readonly absPath: string;
  readonly relPath: string;
  readonly locale: "en" | "cn" | "tw" | "negative";
  readonly category: string;
  readonly fileName: string;
}

interface CraftProbeRow {
  readonly entry: ClipboardFixtureEntry;
  readonly exitCode: number;
  readonly ok: boolean;
  readonly code: string | null;
  readonly unhandledCrash: boolean;
  readonly baseSlug: string | null;
  readonly itemCategory: string | null;
  readonly isLegal055: boolean | null;
  readonly hasStaleBaseWarning: boolean;
  readonly modSignature: string;
}

function walkClipboardFixtures(clipboardRoot: string): ClipboardFixtureEntry[] {
  const entries: ClipboardFixtureEntry[] = [];

  function walk(dir: string): void {
    const items = fs.readdirSync(dir, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(full);
      } else if (item.isFile() && item.name.toLowerCase().endsWith(".txt")) {
        const rel = path.relative(clipboardRoot, full).replaceAll("\\", "/");
        const parts = rel.split("/");
        const locRaw = parts[0];
        if (locRaw !== "en" && locRaw !== "cn" && locRaw !== "tw" && locRaw !== "negative") {
          continue;
        }
        const category = parts.length >= 3 ? (parts[1] ?? "unknown") : "negative";
        const fileName = parts[parts.length - 1] ?? item.name;
        entries.push({ absPath: full, relPath: rel, locale: locRaw, category, fileName });
      }
    }
  }

  walk(clipboardRoot);
  return entries;
}

function buildModSignature(json: Record<string, unknown>): string {
  const mods: string[] = [];
  for (const key of ["prefixes", "suffixes"] as const) {
    const list = Array.isArray(json[key]) ? json[key] : [];
    for (const item of list) {
      if (isRecord(item)) {
        const fam = typeof item.familyId === "string" ? item.familyId : "?";
        const tier = typeof item.displayTier === "number" ? item.displayTier : -1;
        const resolved = item.resolved === true ? "1" : "0";
        mods.push(`${key[0]}:${fam}:T${tier}:${resolved}`);
      }
    }
  }
  return mods.sort().join("|");
}

function checkNegativeFixtureRow(row: CraftProbeRow): string | null {
  const lower = row.entry.fileName.toLowerCase();
  if (lower.includes("poe1")) {
    if (row.exitCode === 1 && row.code === "POE2-CROSS-GAME-BLOCK") {
      return null;
    }
    if (row.ok && row.isLegal055 === false) {
      return null;
    }
    return `${row.entry.relPath}: expected POE2-CROSS-GAME-BLOCK or illegal PoE1 block (exit=${row.exitCode}, code=${String(row.code)})`;
  }
  if (lower.includes("stale")) {
    return row.ok && row.hasStaleBaseWarning
      ? null
      : `${row.entry.relPath}: expected ok=true with staleBaseWarning`;
  }
  if (lower.includes("double-crafted")) {
    return row.ok && row.isLegal055 === false
      ? null
      : `${row.entry.relPath}: expected ok=true with isLegal055=false`;
  }
  return row.unhandledCrash ? `${row.entry.relPath}: unhandled crash` : null;
}

function validateGtTabletMetadataFiles(gtFixturesDir: string): string[] {
  const errors: string[] = [];
  const l10nPath = path.join(gtFixturesDir, "tablet-l10n.json");
  if (fs.existsSync(l10nPath)) {
    const doc: unknown = JSON.parse(fs.readFileSync(l10nPath, "utf8"));
    const bases = isRecord(doc) && isRecord(doc.bases) ? Object.keys(doc.bases) : [];
    if (bases.length < 8) {
      errors.push(`tablet-l10n.json expected >=8 bases, found ${bases.length}`);
    }
  }
  const uniquesPath = path.join(gtFixturesDir, "tablet-uniques.json");
  if (fs.existsSync(uniquesPath)) {
    const doc: unknown = JSON.parse(fs.readFileSync(uniquesPath, "utf8"));
    const oneUse = isRecord(doc) && Array.isArray(doc.one_use) ? doc.one_use : [];
    if (oneUse.length !== 4) {
      errors.push(`tablet-uniques.json expected 4 one_use entries, found ${oneUse.length}`);
    }
  }
  return errors;
}

async function probeCraftInspectBatch(
  paths: ParityPaths,
  candidate: ParityTarget,
  entries: readonly ClipboardFixtureEntry[],
  concurrency: number,
): Promise<{
  readonly rows: CraftProbeRow[];
  readonly craftInspectOk: number;
  readonly craftInspectStructuredErrors: number;
  readonly unhandledCrashes: number;
  readonly check: ParityCheckRecord;
}> {
  const rows = await runWithConcurrency(
    entries,
    concurrency,
    async (entry): Promise<CraftProbeRow> => {
      const res = await runCommandAsync(
        candidate.buildCommand(["craft", "inspect", "--file", entry.absPath, "--json"]),
        { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 30_000 },
      );
      const rec = isRecord(res.json) ? res.json : null;
      const isOk = res.exitCode === 0 && rec !== null && rec.ok === true && rec.game === "poe2";
      const isStructuredErr =
        res.exitCode === 1 &&
        rec !== null &&
        rec.ok === false &&
        rec.game === "poe2" &&
        typeof rec.code === "string";
      return {
        entry,
        exitCode: res.exitCode,
        ok: isOk,
        code: rec !== null && typeof rec.code === "string" ? rec.code : null,
        unhandledCrash: !isOk && !isStructuredErr,
        baseSlug: rec !== null && typeof rec.baseSlug === "string" ? rec.baseSlug : null,
        itemCategory:
          rec !== null && typeof rec.itemCategory === "string" ? rec.itemCategory : null,
        isLegal055: rec !== null && typeof rec.isLegal055 === "boolean" ? rec.isLegal055 : null,
        hasStaleBaseWarning: rec !== null && isRecord(rec.staleBaseWarning),
        modSignature: rec !== null ? buildModSignature(rec) : "",
      };
    },
  );

  const failures: string[] = [];
  let craftInspectOk = 0;
  let craftInspectStructuredErrors = 0;
  let unhandledCrashes = 0;

  for (const row of rows) {
    if (row.unhandledCrash) {
      unhandledCrashes += 1;
      failures.push(`${row.entry.relPath}: unhandled crash (exit=${row.exitCode})`);
      continue;
    }
    if (row.entry.locale === "negative") {
      if (row.ok) {
        craftInspectOk += 1;
      } else {
        craftInspectStructuredErrors += 1;
      }
      const negErr = checkNegativeFixtureRow(row);
      if (negErr !== null) {
        failures.push(negErr);
      }
    } else if (row.ok) {
      craftInspectOk += 1;
    } else {
      craftInspectStructuredErrors += 1;
      failures.push(`${row.entry.relPath}: failed craft inspect (code=${String(row.code)})`);
    }
  }

  return {
    rows,
    craftInspectOk,
    craftInspectStructuredErrors,
    unhandledCrashes,
    check: {
      name: "gt.clipboard_craft_inspect_batch",
      passed: failures.length === 0 && unhandledCrashes === 0 && entries.length > 0,
      skipped: false,
      detail:
        failures.length === 0
          ? `verified ${entries.length} clipboard fixtures (${craftInspectOk} ok, ${craftInspectStructuredErrors} expected negative blocks, 0 crashes)`
          : failures.slice(0, 4).join(" | "),
    },
  };
}

async function probeTabletInspectBatch(
  paths: ParityPaths,
  candidate: ParityTarget,
  gtFixturesDir: string,
  entries: readonly ClipboardFixtureEntry[],
  craftRows: readonly CraftProbeRow[],
  concurrency: number,
): Promise<{
  readonly cnOfficialTabletsTotal: number;
  readonly cnOfficialTabletsOk: number;
  readonly twOfficialTabletsTotal: number;
  readonly twOfficialTabletsOk: number;
  readonly tabletInspectTotal: number;
  readonly tabletInspectOk: number;
  readonly check: ParityCheckRecord;
}> {
  const tabletEntries = entries.filter((e) => e.locale !== "negative" && e.category === "tablet");
  const tabletResults = await runWithConcurrency(tabletEntries, concurrency, async (entry) => {
    const realm = entry.locale === "cn" ? "cn" : entry.locale === "tw" ? "tw" : "intl";
    const res = await runCommandAsync(
      candidate.buildCommand([
        "tablet",
        "inspect",
        "--file",
        entry.absPath,
        "--realm",
        realm,
        "--json",
      ]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 25_000 },
    );
    const ok =
      res.exitCode === 0 &&
      validateEnvelope(res.json, true).length === 0 &&
      isRecord(res.json) &&
      typeof res.json.canonicalBase === "string" &&
      typeof res.json.verdict === "string";
    return { entry, ok, exitCode: res.exitCode };
  });

  const cnOfficial = craftRows.filter(
    (r) =>
      r.entry.locale === "cn" &&
      r.entry.category === "tablet" &&
      !r.entry.fileName.endsWith(".en-base.txt"),
  );
  const twOfficial = craftRows.filter(
    (r) =>
      r.entry.locale === "tw" &&
      r.entry.category === "tablet" &&
      !r.entry.fileName.endsWith(".en-base.txt"),
  );
  const cnOk = cnOfficial.filter((r) => r.ok && r.itemCategory === "tablet").length;
  const twOk = twOfficial.filter((r) => r.ok && r.itemCategory === "tablet").length;
  const tabOk = tabletResults.filter((r) => r.ok).length;

  const failures: string[] = [...validateGtTabletMetadataFiles(gtFixturesDir)];
  if (cnOk !== cnOfficial.length) {
    failures.push(`CN official tablets ${cnOk}/${cnOfficial.length}`);
  }
  if (twOk !== twOfficial.length) {
    failures.push(`TW official tablets ${twOk}/${twOfficial.length}`);
  }
  for (const tr of tabletResults) {
    if (!tr.ok) {
      failures.push(`tablet inspect failed on ${tr.entry.relPath} (exit=${tr.exitCode})`);
    }
  }

  return {
    cnOfficialTabletsTotal: cnOfficial.length,
    cnOfficialTabletsOk: cnOk,
    twOfficialTabletsTotal: twOfficial.length,
    twOfficialTabletsOk: twOk,
    tabletInspectTotal: tabletResults.length,
    tabletInspectOk: tabOk,
    check: {
      name: "gt.cn_tw_tablets_official",
      passed: failures.length === 0 && tabletResults.length > 0,
      skipped: false,
      detail:
        failures.length === 0
          ? `verified CN ${cnOk}/${cnOfficial.length} & TW ${twOk}/${twOfficial.length} official tablets + ${tabOk}/${tabletResults.length} tablet inspect OK`
          : failures.slice(0, 4).join(" | "),
    },
  };
}

function evaluateTrilingualConsistency(craftRows: readonly CraftProbeRow[]): {
  readonly total: number;
  readonly consistent: number;
  readonly mismatches: string[];
  readonly check: ParityCheckRecord;
} {
  const groups = new Map<string, Partial<Record<"en" | "cn" | "tw", CraftProbeRow>>>();
  for (const row of craftRows) {
    if (row.entry.locale === "negative" || row.entry.fileName.endsWith(".en-base.txt")) {
      continue;
    }
    const key = `${row.entry.category}/${row.entry.fileName}`;
    const bucket = groups.get(key) ?? {};
    bucket[row.entry.locale] = row;
    groups.set(key, bucket);
  }
  let total = 0;
  let consistent = 0;
  const mismatches: string[] = [];
  for (const [key, bucket] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (bucket.en === undefined || bucket.cn === undefined || bucket.tw === undefined) {
      continue;
    }
    total += 1;
    const sameSlug =
      bucket.en.baseSlug === bucket.cn.baseSlug && bucket.en.baseSlug === bucket.tw.baseSlug;
    const sameMods =
      bucket.en.modSignature === bucket.cn.modSignature &&
      bucket.en.modSignature === bucket.tw.modSignature;
    if (sameSlug && sameMods) {
      consistent += 1;
    } else {
      mismatches.push(
        `${key}: slugs=[${bucket.en.baseSlug},${bucket.cn.baseSlug},${bucket.tw.baseSlug}] sameMods=${sameMods}`,
      );
    }
  }
  return {
    total,
    consistent,
    mismatches,
    check: {
      name: "gt.trilingual_consistency",
      passed: mismatches.length === 0 && total > 0,
      skipped: false,
      detail:
        mismatches.length === 0
          ? `verified ${consistent}/${total} EN/CN/TW trilingual groups 100% consistent (0 diffs)`
          : mismatches.slice(0, 4).join(" | "),
    },
  };
}

async function probeItemInspectSample(
  paths: ParityPaths,
  candidate: ParityTarget,
  registered: RegisteredCommandsMap,
  entries: readonly ClipboardFixtureEntry[],
  concurrency: number,
): Promise<{
  readonly checked: number;
  readonly okCount: number;
  readonly check: ParityCheckRecord;
}> {
  if (!hasRegisteredCommand(registered, "item", "inspect")) {
    return {
      checked: 0,
      okCount: 0,
      check: {
        name: "gt.item_inspect_sample",
        passed: true,
        skipped: true,
        detail: "Skipped gt.item_inspect_sample: 'item inspect' not mounted yet (pre-w1e-cli-full)",
      },
    };
  }
  const samplePaths = new Set([
    "en/gear/rare-bow.txt",
    "cn/gear/rare-bow.txt",
    "tw/gear/rare-bow.txt",
    "en/tablet/ritual-tablet.txt",
    "cn/tablet/ritual-tablet.txt",
    "tw/tablet/ritual-tablet.txt",
    "en/relic/urn-relic.txt",
    "en/charm/nascent-hope.txt",
  ]);
  const sampleEntries = entries.filter((e) => samplePaths.has(e.relPath));
  const sampleRes = await runWithConcurrency(sampleEntries, concurrency, async (entry) => {
    const res = await runCommandAsync(
      candidate.buildCommand(["item", "inspect", "--file", entry.absPath, "--json"]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 25_000 },
    );
    const ok = res.exitCode === 0 && validateEnvelope(res.json, true).length === 0;
    return { relPath: entry.relPath, ok, exitCode: res.exitCode };
  });
  const okCount = sampleRes.filter((r) => r.ok).length;
  const failures = sampleRes.filter((r) => !r.ok).map((r) => `${r.relPath}(exit=${r.exitCode})`);
  return {
    checked: sampleRes.length,
    okCount,
    check: {
      name: "gt.item_inspect_sample",
      passed: failures.length === 0,
      skipped: false,
      detail:
        failures.length === 0
          ? `verified ${okCount}/${sampleRes.length} trilingual gear/tablet/relic/charm fixtures via item inspect`
          : `failed item inspect: ${failures.join(", ")}`,
    },
  };
}

export async function runGtFixturesVerification(
  paths: ParityPaths,
  gtFixturesDir: string,
  options: ParityRunOptions = {},
): Promise<{
  readonly candidateReady: boolean;
  readonly checks: ParityCheckRecord[];
  readonly summary?: GtConsistencySummary;
}> {
  const candidate = resolveCandidateTarget(paths);
  if (!candidate.ready) {
    return {
      candidateReady: false,
      checks: [
        {
          name: "gt.trilingual_fixtures",
          passed: true,
          skipped: true,
          detail: "Skipped external GT fixtures batch verification (apps/cli not built).",
        },
      ],
    };
  }

  const clipboardRoot = path.join(gtFixturesDir, "clipboard");
  if (!fs.existsSync(clipboardRoot)) {
    return {
      candidateReady: true,
      checks: [
        {
          name: "gt.trilingual_fixtures",
          passed: false,
          skipped: false,
          detail: `GT fixtures clipboard directory not found: ${clipboardRoot}`,
        },
      ],
    };
  }

  const entries = walkClipboardFixtures(clipboardRoot);
  const concurrency = options.concurrency ?? Math.min(8, Math.max(2, os.cpus().length));
  const registered = probeCandidateCommands(candidate, paths.repoRoot);

  const craft = await probeCraftInspectBatch(paths, candidate, entries, concurrency);
  const tablets = await probeTabletInspectBatch(
    paths,
    candidate,
    gtFixturesDir,
    entries,
    craft.rows,
    concurrency,
  );
  const trilingual = evaluateTrilingualConsistency(craft.rows);
  const items = await probeItemInspectSample(paths, candidate, registered, entries, concurrency);

  const summary: GtConsistencySummary = {
    fixturesDir: gtFixturesDir,
    totalFiles: entries.length,
    craftInspectOk: craft.craftInspectOk,
    craftInspectStructuredErrors: craft.craftInspectStructuredErrors,
    unhandledCrashes: craft.unhandledCrashes,
    cnOfficialTabletsTotal: tablets.cnOfficialTabletsTotal,
    cnOfficialTabletsOk: tablets.cnOfficialTabletsOk,
    twOfficialTabletsTotal: tablets.twOfficialTabletsTotal,
    twOfficialTabletsOk: tablets.twOfficialTabletsOk,
    tabletInspectTotal: tablets.tabletInspectTotal,
    tabletInspectOk: tablets.tabletInspectOk,
    trilingualGroupsTotal: trilingual.total,
    trilingualGroupsConsistent: trilingual.consistent,
    trilingualMismatches: trilingual.mismatches,
    itemInspectChecked: items.checked,
    itemInspectOk: items.okCount,
  };

  return {
    candidateReady: true,
    checks: [craft.check, tablets.check, trilingual.check, items.check],
    summary,
  };
}
