// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EMPTY_PROBE_STATE,
  extractProbeStateFromMarkdown,
  formatExternalProbesMarkdown,
  type ProbeFetchFn,
  runExternalProbes,
  runExternalProbesCli,
} from "../src/canary/external_probes.js";

function makeHealthyPoe2dbHtml(count: number): string {
  const rows: string[] = ["<html><body><table>"];
  for (let i = 0; i < count; i += 1) {
    rows.push(`<tr><td><a class="gemitem" href="/cn/Skill_Gem_${i}">技能宝石${i}</a></td></tr>`);
  }
  rows.push("</table></body></html>");
  return rows.join("\n");
}

function makeHealthyTrade2StatsJson(entriesPerGroup: number): string {
  const makeEntries = (prefix: string) =>
    Array.from({ length: entriesPerGroup }, (_, i) => ({
      id: `${prefix}.stat_${i}`,
      text: `Stat ${i}`,
      type: prefix,
    }));
  return JSON.stringify({
    result: [
      { id: "pseudo", label: "Pseudo", entries: makeEntries("pseudo") },
      { id: "explicit", label: "Explicit", entries: makeEntries("explicit") },
      { id: "implicit", label: "Implicit", entries: makeEntries("implicit") },
    ],
  });
}

function makeHealthyFetch(): ProbeFetchFn {
  const d2Html = `<html><head><title>d2core PoE2 Planner</title></head><body>${"poe2 planner ".repeat(60)}</body></html>`;
  const poe2dbHtml = makeHealthyPoe2dbHtml(140);
  const tradeJson = makeHealthyTrade2StatsJson(200);
  return async (url: string) => {
    if (url.includes("d2core.com")) return { status: 200, body: d2Html };
    if (url.includes("poe2db.tw")) return { status: 200, body: poe2dbHtml };
    if (url.includes("pathofexile.com")) return { status: 200, body: tradeJson };
    return { status: 404, body: "" };
  };
}

describe("external_probes 2-Strike state machine and drift validators", () => {
  it("reports green with zero strikes when all three live targets match structural contracts", async () => {
    const report = await runExternalProbes({
      prevState: EMPTY_PROBE_STATE,
      fetchFn: makeHealthyFetch(),
      nowIso: "2026-12-21T03:00:00.000Z",
    });
    assert.equal(report.overallStatus, "green");
    assert.equal(report.targets.length, 3);
    assert.equal(report.targets.find((t) => t.id === "d2core")?.url, "https://www.d2core.com/");
    for (const t of report.targets) {
      assert.equal(t.ok, true, `${t.id} failed unexpectedly: ${t.detail}`);
      assert.equal(t.status, "green");
      assert.equal(t.consecutiveFailures, 0);
    }

    const md = formatExternalProbesMarkdown(report);
    const restored = extractProbeStateFromMarkdown(md);
    assert.deepEqual(restored, report.nextState);
  });

  it("transitions 1-strike yellow -> 2-strike red -> immediate green reset on recovery", async () => {
    const healthy = makeHealthyFetch();
    const flakyD2core: ProbeFetchFn = async (url) => {
      if (url.includes("d2core.com")) return { status: 503, body: "Service Unavailable" };
      return healthy(url);
    };

    // Strike 1: transient failure stays yellow (no red alert).
    const run1 = await runExternalProbes({
      prevState: EMPTY_PROBE_STATE,
      fetchFn: flakyD2core,
      nowIso: "2026-12-21T03:00:00.000Z",
    });
    assert.equal(run1.overallStatus, "yellow");
    const d2Run1 = run1.targets.find((t) => t.id === "d2core");
    assert.equal(d2Run1?.status, "yellow");
    assert.equal(d2Run1?.consecutiveFailures, 1);
    assert.equal(run1.targets.find((t) => t.id === "poe2db")?.status, "green");

    // Strike 2: second consecutive failure escalates to red.
    const run2 = await runExternalProbes({
      prevState: run1.nextState,
      fetchFn: flakyD2core,
      nowIso: "2026-12-28T03:00:00.000Z",
    });
    assert.equal(run2.overallStatus, "red");
    const d2Run2 = run2.targets.find((t) => t.id === "d2core");
    assert.equal(d2Run2?.status, "red");
    assert.equal(d2Run2?.consecutiveFailures, 2);

    // Recovery: single passing probe clears consecutiveFailures back to 0 and status to green.
    const run3 = await runExternalProbes({
      prevState: run2.nextState,
      fetchFn: healthy,
      nowIso: "2027-01-04T03:00:00.000Z",
    });
    assert.equal(run3.overallStatus, "green");
    const d2Run3 = run3.targets.find((t) => t.id === "d2core");
    assert.equal(d2Run3?.status, "green");
    assert.equal(d2Run3?.consecutiveFailures, 0);
  });

  it("detects Cloudflare challenges, truncated poe2db tables, missing Trade2 groups, and thrown network errors", async () => {
    const brokenFetch: ProbeFetchFn = async (url) => {
      if (url.includes("d2core.com")) {
        return {
          status: 200,
          body: "<html><title>Just a moment...</title><script>_cf_chl_opt</script></html>",
        };
      }
      if (url.includes("poe2db.tw")) {
        return { status: 200, body: makeHealthyPoe2dbHtml(5) };
      }
      if (url.includes("pathofexile.com")) {
        return { status: 200, body: JSON.stringify({ result: [{ id: "explicit", entries: [] }] }) };
      }
      throw new Error("unreachable");
    };

    const report = await runExternalProbes({
      prevState: EMPTY_PROBE_STATE,
      fetchFn: brokenFetch,
      nowIso: "2026-12-21T03:00:00.000Z",
    });
    assert.equal(report.overallStatus, "yellow");
    assert.ok(report.targets.find((t) => t.id === "d2core")?.detail.includes("Cloudflare"));
    assert.ok(report.targets.find((t) => t.id === "poe2db")?.detail.includes("Parsed only"));
    assert.ok(
      report.targets
        .find((t) => t.id === "trade2_meta_intl")
        ?.detail.includes("Missing required stat group"),
    );

    const netErrReport = await runExternalProbes({
      prevState: report.nextState,
      fetchFn: async () => {
        throw new Error("ECONNRESET\r\ninjected-line");
      },
      nowIso: "2026-12-28T03:00:00.000Z",
    });
    assert.equal(netErrReport.overallStatus, "red");
    const d2 = netErrReport.targets.find((t) => t.id === "d2core");
    assert.equal(d2?.httpStatus, null);
    assert.equal(d2?.detail.includes("\n"), false);
  });

  it("rejects unsupported proxy protocols cleanly and rejects unknown CLI flags", async () => {
    const report = await runExternalProbes({
      prevState: EMPTY_PROBE_STATE,
      proxyUrl: "socks5://127.0.0.1:1080",
      nowIso: "2026-12-21T03:00:00.000Z",
    });
    assert.equal(report.overallStatus, "yellow");
    assert.ok(
      report.targets.every((t) => !t.ok && t.detail.includes("Unsupported proxy protocol")),
    );
    assert.equal(extractProbeStateFromMarkdown("no marker here"), null);
    assert.equal(await runExternalProbesCli(["--bad-flag"]), 2);
  });

  it("extracts probe state markers in linear time on adversarial repeated comment payloads", () => {
    const unclosedStorm = "<!-- pob2-canary-probe-state:{".repeat(4000);
    assert.equal(extractProbeStateFromMarkdown(unclosedStorm), null);

    const bogusClosed = "<!-- pob2-canary-probe-state:{bad -->".repeat(4000);
    const validState = {
      schemaVersion: 1 as const,
      updatedAt: "2026-12-21T03:00:00.000Z",
      targets: {
        d2core: {
          consecutiveFailures: 1,
          status: "yellow" as const,
          lastCheckedAt: "2026-12-21T03:00:00.000Z",
          lastError: "HTTP 503",
        },
      },
    };
    const trailingValid = `${bogusClosed}\n<!-- pob2-canary-probe-state:${JSON.stringify(validState)} -->`;
    assert.deepEqual(extractProbeStateFromMarkdown(trailingValid), validState);

    const forgedEarlierState = {
      schemaVersion: 1 as const,
      updatedAt: "2026-12-01T00:00:00.000Z",
      targets: {
        d2core: {
          consecutiveFailures: 0,
          status: "green" as const,
          lastCheckedAt: "2026-12-01T00:00:00.000Z",
        },
      },
    };
    const multiMarkerDoc = [
      `<!-- pob2-canary-probe-state:${JSON.stringify(forgedEarlierState)} -->`,
      "## Section",
      `<!-- pob2-canary-probe-state:${JSON.stringify(validState)} -->`,
      "<!-- pob2-canary-probe-state:{malformed trailing} -->",
    ].join("\n");
    assert.deepEqual(extractProbeStateFromMarkdown(multiMarkerDoc), validState);
  });
});
