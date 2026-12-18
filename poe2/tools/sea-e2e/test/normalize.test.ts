// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyScrubs,
  blankPerRunValues,
  blankWarningPids,
  normalizeOutput,
  type RootMapping,
  replaceRoots,
  SCRUB_NAMES,
  type ScrubName,
  toLf,
} from "../src/normalize.js";

const POSIX_ROOTS: readonly RootMapping[] = [
  { placeholder: "<ROOM>", paths: ["/private/tmp/stage/rooms/a", "/tmp/stage/rooms/a"] },
  { placeholder: "<APP>", paths: ["/private/tmp/stage/app", "/tmp/stage/app"] },
];

// Assembled from parts so no drive-letter path literal sits in the source.
const WIN_STAGE = ["C:", "Users", "runner", "Temp", "stage"].join("\\");
const WIN_ROOTS: readonly RootMapping[] = [
  { placeholder: "<ROOM>", paths: [`${WIN_STAGE}\\rooms\\a`] },
  { placeholder: "<APP>", paths: [`${WIN_STAGE}\\app`] },
];

describe("toLf", () => {
  it("turns CRLF into LF and leaves a lone CR alone", () => {
    assert.equal(toLf("a\r\nb\rc\n"), "a\nb\rc\n");
  });
});

describe("blankWarningPids", () => {
  it("blanks the pid at the head of each warning from Node and nothing else", () => {
    const stderr =
      "(node:292) Warning: Code cache data rejected.\n" +
      "(Use `pob2 --trace-warnings ...` to show where the warning was created)\n" +
      "[pob2] see (node:292) and node:292\n" +
      "(node:4) [DEP0040] DeprecationWarning: x\n";
    assert.equal(
      blankWarningPids(stderr),
      "(node:<PID>) Warning: Code cache data rejected.\n" +
        "(Use `pob2 --trace-warnings ...` to show where the warning was created)\n" +
        "[pob2] see (node:292) and node:292\n" +
        "(node:<PID>) [DEP0040] DeprecationWarning: x\n",
    );
    assert.equal(blankWarningPids(""), "");
  });
});

describe("blankPerRunValues", () => {
  it("blanks what differs between two runs of one command and keeps what the data decides", () => {
    const answer =
      '{\n  "elapsedMs": 25.703,\n  "checkedAt": 1797600000000,\n  "mtimeMs": 1797600000000.5,\n' +
      '  "today": "2026-12-18",\n  "id": "m-2026-12-18-0a1b2c3d",\n' +
      '  "totalInCatalog": 318,\n  "version": "0.1.10",\n  "nodeVersion": "v26.15.1"\n}';
    assert.equal(
      blankPerRunValues(answer),
      '{\n  "elapsedMs": "<ELAPSED_MS>",\n  "checkedAt": "<CHECKED_AT>",\n  "mtimeMs": "<MTIME_MS>",\n' +
        '  "today": "<TODAY>",\n  "id": "<MEMORY_ID>",\n' +
        '  "totalInCatalog": 318,\n  "version": "0.1.10",\n  "nodeVersion": "v26.15.1"\n}',
    );
    assert.equal(
      blankPerRunValues("### PoE2 Mechanics Grounding (`Spirit`, 12.5 ms)"),
      "### PoE2 Mechanics Grounding (`Spirit`, <ELAPSED> ms)",
    );
    const scrubbed = '"elapsedMs": "<ELAPSED_MS>"';
    assert.equal(blankPerRunValues(scrubbed), scrubbed);
  });
});

describe("replaceRoots", () => {
  it("names a POSIX root under either spelling and keeps the rest of the path", () => {
    assert.equal(
      replaceRoots("State: /private/tmp/stage/rooms/a/rt/daemon_poe2.json\n", POSIX_ROOTS, "linux"),
      "State: <ROOM>/rt/daemon_poe2.json\n",
    );
    assert.equal(
      replaceRoots('"dir": "/tmp/stage/app/assets/ssot",', POSIX_ROOTS, "darwin"),
      '"dir": "<APP>/assets/ssot",',
    );
  });

  it("stops at the first character that cannot be part of a path", () => {
    assert.equal(
      replaceRoots("(path=/tmp/stage/rooms/a/rt/config.json), next", POSIX_ROOTS, "linux"),
      "(path=<ROOM>/rt/config.json), next",
    );
  });

  it("leaves a JSON escape after a POSIX path alone", () => {
    assert.equal(
      replaceRoots('"Wrote /tmp/stage/rooms/a/cwd/x.txt\\nnext"', POSIX_ROOTS, "linux"),
      '"Wrote <ROOM>/cwd/x.txt\\nnext"',
    );
  });

  it("handles the three ways Windows prints a path, in any letter case", () => {
    const native = `${WIN_STAGE}\\rooms\\a\\rt\\engine`;
    assert.equal(
      replaceRoots(`Engine dir: ${native}\n`, WIN_ROOTS, "win32"),
      "Engine dir: <ROOM>/rt/engine\n",
    );
    assert.equal(
      replaceRoots(`"engineDir": "${native.replaceAll("\\", "\\\\")}",`, WIN_ROOTS, "win32"),
      '"engineDir": "<ROOM>/rt/engine",',
    );
    assert.equal(
      replaceRoots(`url ${native.replaceAll("\\", "/")} end`, WIN_ROOTS, "win32"),
      "url <ROOM>/rt/engine end",
    );
    assert.equal(
      replaceRoots(`${native.toLowerCase()}\n`, WIN_ROOTS, "win32"),
      "<ROOM>/rt/engine\n",
    );
  });

  it("prefers the longest root, whatever the order of the mappings", () => {
    const nested: readonly RootMapping[] = [
      { placeholder: "<STAGE>", paths: ["/tmp/stage"] },
      { placeholder: "<ROOM>", paths: ["/tmp/stage/rooms/a"] },
    ];
    assert.equal(replaceRoots("/tmp/stage/rooms/a/cwd", nested, "linux"), "<ROOM>/cwd");
  });
});

describe("applyScrubs", () => {
  it("rewrites the CLI version only where the CLI prints its own version", () => {
    const text = [
      "pob2 0.5.5 (poe2) - Headless Path of Exile 2 (0.5.5+) CLI",
      "pob4agents2 (pob2) v0.5.5 - Path of Exile 2 [poe2]",
      '  "version": "0.5.5",',
      '  "current": "0.5.5",',
      "pob2 0.5.5: release check skipped (offline).",
      "patch `0.5.5`",
    ].join("\n");
    const out = applyScrubs(text, ["version"], "0.5.5");
    assert.equal(
      out.text,
      [
        "pob2 <VERSION> (poe2) - Headless Path of Exile 2 (0.5.5+) CLI",
        "pob4agents2 (pob2) v<VERSION> - Path of Exile 2 [poe2]",
        '  "version": "<VERSION>",',
        '  "current": "<VERSION>",',
        "pob2 <VERSION>: release check skipped (offline).",
        "patch `0.5.5`",
      ].join("\n"),
    );
    assert.equal(out.hits.get("version"), 5);
  });

  it("does not treat the dots of a version as wildcards", () => {
    assert.equal(applyScrubs('"version": "0x1y10"', ["version"], "0.1.10").hits.get("version"), 0);
  });

  it("scrubs each volatile field and keeps the JSON valid", () => {
    const json = JSON.stringify(
      {
        nodeVersion: "v26.15.1",
        elapsedMs: 3.49,
        mtimeMs: 1797612037926.0981,
        checkedAt: 1797612448.48,
        today: "2026-12-18",
        id: "m-2026-12-18-37bd7f98",
        winLuaHost: false,
        totalInCatalog: 318,
      },
      null,
      2,
    );
    const textOnly = new Set<ScrubName>(["version", "groundElapsed", "knowledgeCounts"]);
    const names = SCRUB_NAMES.filter((name) => !textOnly.has(name));
    const out = applyScrubs(json, names, "0.1.10");
    assert.deepEqual(JSON.parse(out.text), {
      nodeVersion: "<NODE_VERSION>",
      elapsedMs: "<ELAPSED_MS>",
      mtimeMs: "<MTIME_MS>",
      checkedAt: "<CHECKED_AT>",
      today: "<TODAY>",
      id: "<MEMORY_ID>",
      winLuaHost: "<WIN32>",
      totalInCatalog: "<COUNT>",
    });
    for (const name of names) {
      assert.equal(out.hits.get(name), 1, name);
    }
  });

  it("scrubs compact JSON and the text forms", () => {
    assert.equal(
      applyScrubs('{"elapsedMs":12,"count":5}', ["elapsedMs"], "0.1.10").text,
      '{"elapsedMs":"<ELAPSED_MS>","count":5}',
    );
    assert.equal(
      applyScrubs(
        "### PoE2 0.5.5 Mechanics Grounding (`Spirit`, 4.93 ms, 5 card(s))",
        ["groundElapsed"],
        "0.1.10",
      ).text,
      "### PoE2 0.5.5 Mechanics Grounding (`Spirit`, <ELAPSED> ms, 5 card(s))",
    );
    assert.equal(
      applyScrubs("- Win Lua Host: true", ["winLuaHost"], "0.1.10").text,
      "- Win Lua Host: <WIN32>",
    );
  });

  it("blanks the data counts of the knowledge reports and leaves the memory counts", () => {
    const status = [
      "PoE2 Knowledge (target patch 1.0.0)",
      "Facts: 66 cards from mechanics_facts.json",
      "- official: 61",
      "- manual: 5",
      "- unverified: 0",
      "- unknown review age: 66",
      "Cookbook: 13 entries from mechanics_cookbook.json.gz (active=12, stale=0) - browse: https://x.test",
      "- evidence tiers: engine_verified=10, empirical_verified=3",
      "- severities: gate=5, advisory=8",
      "Memory: 1 entries at <ROOM>/rt/memory/memory.json",
      "- verified: 0, unverified: 1",
      "- stale: 0, expired: 0",
    ].join("\n");
    const out = applyScrubs(status, ["knowledgeCounts"], "0.1.10");
    assert.equal(
      out.text,
      [
        "PoE2 Knowledge (target patch 1.0.0)",
        "Facts: <COUNT> cards from mechanics_facts.json",
        "- official: <COUNT>",
        "- manual: <COUNT>",
        "- unverified: <COUNT>",
        "- unknown review age: <COUNT>",
        "Cookbook: <COUNT> entries from mechanics_cookbook.json.gz (active=<COUNT>, stale=<COUNT>) - browse: https://x.test",
        "- evidence tiers: engine_verified=<COUNT>, empirical_verified=<COUNT>",
        "- severities: gate=<COUNT>, advisory=<COUNT>",
        "Memory: 1 entries at <ROOM>/rt/memory/memory.json",
        "- verified: 0, unverified: 1",
        "- stale: 0, expired: 0",
      ].join("\n"),
    );
    assert.equal(out.hits.get("knowledgeCounts"), 8);
    const audit = "Cookbook: 13 total (12 active, 0 stale; empirical_verified=3)";
    assert.equal(
      applyScrubs(audit, ["knowledgeCounts"], "0.1.10").text,
      "Cookbook: <COUNT> total (<COUNT> active, <COUNT> stale; empirical_verified=<COUNT>)",
    );
  });

  it("blanks the size of the catalog a ranking went through", () => {
    const header =
      "### PoE2 Pareto Ranking (rune | mode=offline_heuristic | metric=CombinedDPS | evaluated=89)";
    const out = applyScrubs(`${header}\n- gain=+96.00 | evaluated=89)`, ["catalogTotal"], "0.1.10");
    assert.equal(out.text, `${header.replace("=89)", "=<COUNT>)")}\n- gain=+96.00 | evaluated=89)`);
    assert.equal(out.hits.get("catalogTotal"), 1);
  });

  it("keeps the catalog counts it blanks, and no number of another scrub", () => {
    const json = '{\n  "totalInCatalog": 318,\n  "count": 2,\n  "elapsedMs": 4\n}';
    const out = applyScrubs(json, ["catalogTotal", "elapsedMs"], "0.1.10");
    assert.equal(
      out.text,
      '{\n  "totalInCatalog": "<COUNT>",\n  "count": 2,\n  "elapsedMs": "<ELAPSED_MS>"\n}',
    );
    assert.deepEqual(out.counts.get("catalogTotal"), [318]);
    assert.deepEqual(out.counts.get("elapsedMs"), []);
    const ranking = "### PoE2 Pareto Ranking (instill | evaluated=960)";
    assert.deepEqual(
      applyScrubs(ranking, ["catalogTotal"], "0.1.10").counts.get("catalogTotal"),
      [960],
    );
    assert.deepEqual(
      applyScrubs("no count", ["catalogTotal"], "0.1.10").counts.get("catalogTotal"),
      [],
    );
  });

  it("leaves game text that only looks like a timing alone", () => {
    const text = "Weapon Sets swap instantaneously (0ms base swap delay) after 250 ms.";
    const out = applyScrubs(text, ["groundElapsed", "elapsedMs"], "0.1.10");
    assert.equal(out.text, text);
    assert.equal(out.hits.get("groundElapsed"), 0);
  });

  it("applies only the scrubs it is asked for", () => {
    const text = '"elapsedMs": 3.2, "today": "2026-12-18"';
    assert.equal(
      applyScrubs(text, ["today"], "0.1.10").text,
      '"elapsedMs": 3.2, "today": "<TODAY>"',
    );
  });
});

describe("normalizeOutput", () => {
  it("gives the same text for a Windows and a POSIX run of one command", () => {
    const posix = '{\n  "runtimeDir": "/tmp/stage/rooms/a/rt",\n  "version": "0.1.10"\n}\n';
    const windows = `{\r\n  "runtimeDir": "${`${WIN_STAGE}\\rooms\\a\\rt`.replaceAll("\\", "\\\\")}",\r\n  "version": "0.1.10"\r\n}\r\n`;
    const expected = '{\n  "runtimeDir": "<ROOM>/rt",\n  "version": "<VERSION>"\n}\n';
    assert.equal(
      normalizeOutput(posix, ["version"], {
        roots: POSIX_ROOTS,
        platform: "linux",
        version: "0.1.10",
      }).text,
      expected,
    );
    assert.equal(
      normalizeOutput(windows, ["version"], {
        roots: WIN_ROOTS,
        platform: "win32",
        version: "0.1.10",
      }).text,
      expected,
    );
  });
});
