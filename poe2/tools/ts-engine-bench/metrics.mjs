// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";

export const PARITY_STAT_KEYS = [
  "CombinedDPS",
  "TotalDPS",
  "FullDPS",
  "Life",
  "EnergyShield",
  "TotalEHP",
  "FireResist",
  "ColdResist",
  "LightningResist",
  "ChaosResist",
  "CritChance",
  "CritMultiplier",
  "Speed",
  "Mana",
  "Spirit",
  "Armour",
  "Evasion",
];

export const PARITY_REL_TOL = 1e-6;

export function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return null;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  );
  return Number(sortedValues[idx].toFixed(2));
}

export function toFiniteNum(val) {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "string") {
    const trimmed = val.trim().replaceAll(",", "");
    if (trimmed.length === 0) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function compareStatMaps(luaStats, tsStats) {
  const rows = [];
  let matched = 0;
  let compared = 0;
  let maxRelErr = 0;

  for (const key of PARITY_STAT_KEYS) {
    const lv = toFiniteNum(luaStats[key]);
    const tv = toFiniteNum(tsStats[key]);
    if (lv === null && tv === null) {
      continue;
    }
    compared += 1;
    if (lv === null || tv === null) {
      rows.push({
        stat: key,
        lua: lv,
        ts: tv,
        absErr: null,
        relErr: null,
        within1e6: false,
      });
      continue;
    }
    const absErr = Math.abs(tv - lv);
    const denom = Math.max(Math.abs(lv), Math.abs(tv), 1e-12);
    const relErr = absErr === 0 ? 0 : absErr / denom;
    const within = absErr === 0 || relErr <= PARITY_REL_TOL;
    if (within) matched += 1;
    if (relErr > maxRelErr) maxRelErr = relErr;
    rows.push({
      stat: key,
      lua: Number(lv.toFixed(4)),
      ts: Number(tv.toFixed(4)),
      absErr: Number(absErr.toExponential(3)),
      relErr: Number(relErr.toExponential(3)),
      within1e6: within,
    });
  }

  return {
    compared,
    matched,
    maxRelErr: Number(maxRelErr.toExponential(3)),
    rows,
  };
}

export function discoverBuildFiles(buildsDir, explicitFiles) {
  const files = [];
  for (const raw of explicitFiles) {
    const abs = path.resolve(raw);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      files.push(abs);
    }
  }
  if (buildsDir) {
    const dir = path.resolve(buildsDir);
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      const entries = fs
        .readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const lower = entry.name.toLowerCase();
        if (lower.endsWith(".xml") || lower.endsWith(".code")) {
          files.push(path.join(dir, entry.name));
        }
      }
    }
  }
  return [...new Set(files)];
}

export function loadBuildCodeFromFile(filePath, xmlToShareCode) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (raw.startsWith("<")) {
    return { name: path.basename(filePath), code: xmlToShareCode(raw), xml: raw };
  }
  return { name: path.basename(filePath), code: raw, xml: null };
}

export function formatMarkdownSummary(report) {
  const lines = [
    "# Lua vs TS Engine Dual-Run Parity & Performance Report",
    "",
    `- TS data source: \`${report.tsConfig.dataSource}\` | beyondUpstream baseline: \`false\``,
    `- Builds evaluated: ${report.builds.length}`,
    `- Cold start (ms): Lua=${report.coldStartMs.lua ?? "n/a"} | TS=${report.coldStartMs.ts}`,
    `- Process RSS (MiB): start=${report.rssMiB.start} -> afterTS=${report.rssMiB.afterTs}`,
    "",
    "| Build | Match (<=1e-6) | Max RelErr | Lua DPS | TS DPS | Lua Life | TS Life | Lua EHP | TS EHP | TS unparsed | Lua redText | TS notPorted |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const b of report.builds) {
    const find = (k) => b.parity.rows.find((r) => r.stat === k);
    const dps = find("CombinedDPS") ?? find("TotalDPS");
    const life = find("Life");
    const ehp = find("TotalEHP");
    lines.push(
      `| ${b.name} | ${b.parity.matched}/${b.parity.compared} | ${b.parity.maxRelErr} | ${dps?.lua ?? "-"} | ${dps?.ts ?? "-"} | ${life?.lua ?? "-"} | ${life?.ts ?? "-"} | ${ehp?.lua ?? "-"} | ${ehp?.ts ?? "-"} | ${b.coverage.tsUnparsedCount} | ${b.coverage.luaRedTextCount} | ${b.coverage.tsNotPorted ?? "none"} |`,
    );
  }
  return lines.join("\n");
}
