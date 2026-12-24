// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray } from "@pob4agents/core";
import { captureCli } from "./support/cli.js";

function parseJson(stdout: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stdout);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${stdout.slice(0, 200)}`);
  return parsed;
}

describe("pob2 atlas CLI (inspect, choices, route)", () => {
  it("inspects Atlas, Genesis, and Masters nodes by ID, CN name, EN name, and subtree", async () => {
    // 1. Numeric ID (Swamp Mastery 49430 — multi-choice variant node)
    const byId = await captureCli(["atlas", "inspect", "49430", "--json"]);
    assert.equal(byId.code, 0, byId.stderr);
    const idJson = parseJson(byId.stdout);
    assert.equal(idJson.ok, true);
    assert.equal(idJson.mode, "node");
    assert.ok(isRecord(idJson.node));
    assert.equal(idJson.node.nameEn, "Swamp Mastery");
    assert.equal(idJson.node.nameCn, "沼泽专精");
    assert.ok(isUnknownArray(idJson.variants) && idJson.variants.length === 3);
    assert.equal(typeof idJson.shortestPointsFromRoot, "number");

    // 2. CN name (Genesis node 54649)
    const byCn = await captureCli(["atlas", "inspect", "挪用后代", "--tree", "genesis", "--json"]);
    assert.equal(byCn.code, 0, byCn.stderr);
    const cnJson = parseJson(byCn.stdout);
    assert.equal(cnJson.mode, "node");
    assert.ok(isRecord(cnJson.node) && cnJson.node.nameEn === "Reappropriated Offspring");

    // 3. Subtree search (breach) + --fields projection
    const bySub = await captureCli([
      "atlas",
      "inspect",
      "breach",
      "--limit",
      "5",
      "--fields",
      "mode,count",
      "--json",
    ]);
    assert.equal(bySub.code, 0, bySub.stderr);
    const subJson = parseJson(bySub.stdout);
    assert.equal(subJson.ok, true);
    assert.equal(subJson.mode, "search");
    assert.equal(subJson.count, 5);

    // 4. Markdown output respects --lang en
    const enMd = await captureCli(["atlas", "inspect", "49430", "--lang", "en"]);
    assert.equal(enMd.code, 0);
    assert.ok(enMd.stdout.includes("Swamp Mastery"));
    assert.ok(enMd.stdout.includes("Multi-Choice Variants"));
  });

  it("runs atlas route with targets, --from, --budget, caps check, and poe2db URL round-trip into inspect", async () => {
    const routed = await captureCli(["atlas", "route", "49430,717", "--budget", "25", "--json"]);
    assert.equal(routed.code, 0, routed.stderr);
    const rJson = parseJson(routed.stdout);
    assert.equal(rJson.ok, true);
    assert.equal(rJson.tree, "atlas");
    assert.equal(rJson.withinBudget, true);
    assert.ok(
      typeof rJson.shareUrl === "string" &&
        rJson.shareUrl.startsWith("https://poe2db.tw/cn/atlas-skill-tree/"),
    );

    // Over-budget check
    const tight = await captureCli(["atlas", "route", "49430", "717", "--budget", "1", "--json"]);
    assert.equal(tight.code, 0);
    const tJson = parseJson(tight.stdout);
    assert.equal(tJson.withinBudget, false);
    assert.ok(typeof tJson.remainingBudget === "number" && tJson.remainingBudget < 0);

    // Round-trip shareUrl back into `atlas inspect <url>` and `atlas route --from <url>`
    const shareUrl = String(rJson.shareUrl);
    const urlInspect = await captureCli(["atlas", "inspect", shareUrl, "--json"]);
    assert.equal(urlInspect.code, 0, urlInspect.stderr);
    const uJson = parseJson(urlInspect.stdout);
    assert.equal(uJson.mode, "url");
    assert.equal(uJson.treeType, "atlas");
    assert.ok(isRecord(uJson.caps) && uJson.caps.ok === true);

    const incRoute = await captureCli(["atlas", "route", "沼泽专精", "--from", shareUrl, "--json"]);
    assert.equal(incRoute.code, 0, incRoute.stderr);
    const incJson = parseJson(incRoute.stdout);
    assert.equal(incJson.addedPoints, 0);

    // Genesis route
    const genRoute = await captureCli([
      "atlas",
      "route",
      "54649",
      "--tree",
      "genesis",
      "--lang",
      "en",
      "--json",
    ]);
    assert.equal(genRoute.code, 0, genRoute.stderr);
    const gJson = parseJson(genRoute.stdout);
    assert.equal(gJson.tree, "genesis");
    assert.ok(
      typeof gJson.shareUrl === "string" &&
        gJson.shareUrl.startsWith("https://poe2db.tw/us/the-genesis-tree/"),
    );
  });

  it("runs atlas choices offline with global and CN realms, --price overrides, red-card pitfall, and CN missing disclosure", async () => {
    // Global offline with explicit --price overrides -> Swamp Mastery Chaos->Exalted flagged as pitfall
    const globalRes = await captureCli([
      "atlas",
      "choices",
      "--subtree",
      "main",
      "--realm",
      "global",
      "--offline",
      "--div-rate",
      "340",
      "--price",
      "chaos_orb=14.37",
      "--price",
      "exalted_orb=1",
      "--json",
    ]);
    assert.equal(globalRes.code, 0, globalRes.stderr);
    const gJson = parseJson(globalRes.stdout);
    assert.equal(gJson.ok, true);
    assert.equal(gJson.realm, "global");
    assert.equal(gJson.divineRateEx, 340);
    assert.ok(isUnknownArray(gJson.nodes));
    const swamp = gJson.nodes.find((n) => isRecord(n) && n.nodeId === 49430);
    assert.ok(isRecord(swamp));
    assert.equal(swamp.recommendedEffectId, 60555);
    assert.deepEqual(swamp.pitfallEffectIds, [12379]);

    // CN offline without cache: NEVER mixes global prices; exposes missingKeys explicitly
    const cnRes = await captureCli([
      "atlas",
      "choices",
      "--subtree",
      "breach",
      "--realm",
      "cn",
      "--offline",
      "--price",
      "breachstone=220",
      "--json",
    ]);
    assert.equal(cnRes.code, 0, cnRes.stderr);
    const cnJson = parseJson(cnRes.stdout);
    assert.equal(cnJson.ok, true);
    assert.equal(cnJson.realm, "cn");
    assert.ok(isUnknownArray(cnJson.missingKeys) && cnJson.missingKeys.includes("breachlord_sac"));
    assert.ok(isUnknownArray(cnJson.nodes));
    const rift = cnJson.nodes.find((n) => isRecord(n) && n.nodeId === 63846);
    assert.ok(isRecord(rift));
    assert.equal(rift.recommendedEffectId, 22696);
  });

  it("rejects unknown subcommands (incl. ev/build-check), bad flags, and prototype-key price overrides", async () => {
    for (const argv of [
      ["atlas", "--json"],
      ["atlas", "ev", "49430", "--json"],
      ["atlas", "build-check", "--json"],
      ["atlas", "inspect", "--json"],
      ["atlas", "inspect", "49430", "--tree", "bogus", "--json"],
      ["atlas", "choices", "--subtree", "bogus", "--json"],
      ["atlas", "choices", "--realm", "tw", "--json"],
      ["atlas", "choices", "--price", "badformat", "--json"],
      ["atlas", "choices", "--price", "__proto__=10", "--json"],
      ["atlas", "choices", "--price", "constructor=10", "--json"],
      ["atlas", "choices", "--div-rate", "-5", "--json"],
      ["atlas", "route", "--json"],
      ["atlas", "route", "49430", "--budget", "-1", "--json"],
      ["atlas", "route", "9999999", "--json"],
      ["atlas", "inspect", "https://poe2db.tw/cn/atlas-skill-tree/not!valid!url", "--json"],
      ["atlas", "route", "49430", "--from", "https://poe2db.tw/cn/atlas-skill-tree/!!!", "--json"],
      ["atlas", "choices", "--unknown-flag", "--json"],
    ]) {
      const res = await captureCli(argv);
      assert.equal(res.code, 1, `Expected exit 1 for ${argv.join(" ")}, got ${res.code}`);
      const json = parseJson(res.stdout);
      assert.equal(json.ok, false);
      assert.equal(json.code, "POE2-INVALID-ARGS");
    }
  });
});
