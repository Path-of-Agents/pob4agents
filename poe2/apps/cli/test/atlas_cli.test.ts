// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildPoe2dbAtlasUrl, CN_OCR_LOW_CONFIDENCE_TAG } from "@pob4agents/atlas";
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

    // 5. `atlas inspect atlas` scopes strictly to Atlas (281 nodes, zero genesis/masters leakage)
    const atlasAll = await captureCli(["atlas", "inspect", "atlas", "--limit", "565", "--json"]);
    assert.equal(atlasAll.code, 0, atlasAll.stderr);
    const atlasAllJson = parseJson(atlasAll.stdout);
    assert.equal(atlasAllJson.mode, "search");
    assert.equal(atlasAllJson.tree, "atlas");
    assert.equal(atlasAllJson.count, 281);
    assert.ok(
      isUnknownArray(atlasAllJson.matches) &&
        atlasAllJson.matches.every((m) => isRecord(m) && m.tree === "atlas"),
    );

    // 6. `atlas inspect atlas --tree genesis` searches for "atlas" inside Genesis instead of dumping all 248 Genesis nodes
    const crossTree = await captureCli([
      "atlas",
      "inspect",
      "atlas",
      "--tree",
      "genesis",
      "--limit",
      "565",
      "--json",
    ]);
    assert.equal(crossTree.code, 0, crossTree.stderr);
    const crossTreeJson = parseJson(crossTree.stdout);
    assert.equal(crossTreeJson.tree, "genesis");
    assert.equal(crossTreeJson.query, "atlas");
    assert.ok(
      typeof crossTreeJson.count === "number" && crossTreeJson.count < 248,
      `expected 'atlas inspect atlas --tree genesis' to filter by query 'atlas' rather than dumping all 248 genesis nodes, got count=${String(crossTreeJson.count)}`,
    );

    // 7. Matching tree overview (`atlas inspect genesis --tree genesis`) still lists all 248 Genesis nodes
    const genesisAll = await captureCli([
      "atlas",
      "inspect",
      "genesis",
      "--tree",
      "genesis",
      "--limit",
      "565",
      "--json",
    ]);
    assert.equal(genesisAll.code, 0, genesisAll.stderr);
    const genesisAllJson = parseJson(genesisAll.stdout);
    assert.equal(genesisAllJson.tree, "genesis");
    assert.equal(genesisAllJson.count, 248);
  });

  it("applies --atlas-allocated dynamic Genesis point caps on both inspect URL and route --tree genesis", async () => {
    const currency13 = [
      2149, 2792, 3273, 4903, 6671, 8280, 8504, 8685, 8893, 11051, 11189, 15542, 16590,
    ];
    const ring12 = [640, 1919, 2945, 4849, 5299, 7193, 7883, 8102, 10176, 10469, 12073, 12716];
    const genesisUrl = buildPoe2dbAtlasUrl("genesis", { nodeIds: [...currency13, ...ring12] });
    const atlasBonusUrl = buildPoe2dbAtlasUrl("atlas", { nodeIds: [29245, 53248, 21252] });

    const findEntry = (caps: unknown, id: string): Record<string, unknown> => {
      assert.ok(isRecord(caps) && isUnknownArray(caps.entries));
      const found = caps.entries.find((e) => isRecord(e) && e.id === id);
      assert.ok(isRecord(found), `Missing cap entry '${id}'`);
      return found;
    };

    // 1. No --atlas-allocated: base caps (10 each) -> both currency (13) and ring (12) exceed
    const baseRes = await captureCli(["atlas", "inspect", genesisUrl, "--json"]);
    assert.equal(baseRes.code, 0, baseRes.stderr);
    const baseJson = parseJson(baseRes.stdout);
    assert.ok(isRecord(baseJson.caps) && baseJson.caps.ok === false);
    assert.equal(findEntry(baseJson.caps, "currency").maxPoints, 10);
    assert.equal(findEntry(baseJson.caps, "ring").maxPoints, 10);
    assert.ok(isUnknownArray(baseJson.caps.violations) && baseJson.caps.violations.length === 2);

    // 2. Growing Wealth (29245, +5 currency) + Exquisite Design (53248, +5 amulet)
    const gwRes = await captureCli([
      "atlas",
      "inspect",
      genesisUrl,
      "--atlas-allocated",
      "29245,53248",
      "--json",
    ]);
    assert.equal(gwRes.code, 0, gwRes.stderr);
    const gwJson = parseJson(gwRes.stdout);
    assert.ok(isRecord(gwJson.caps) && gwJson.caps.ok === false);
    assert.equal(findEntry(gwJson.caps, "currency").maxPoints, 15);
    assert.equal(findEntry(gwJson.caps, "currency").exceeded, false);
    assert.equal(findEntry(gwJson.caps, "amulet").maxPoints, 15);
    assert.equal(findEntry(gwJson.caps, "ring").maxPoints, 10);
    assert.equal(findEntry(gwJson.caps, "ring").exceeded, true);
    assert.ok(isUnknownArray(gwJson.caps.violations) && gwJson.caps.violations.length === 1);

    // 3. Diverse Control (21252, +2 to every Womb)
    const dcRes = await captureCli([
      "atlas",
      "inspect",
      genesisUrl,
      "--atlas-allocated",
      "21252",
      "--json",
    ]);
    assert.equal(dcRes.code, 0, dcRes.stderr);
    const dcJson = parseJson(dcRes.stdout);
    assert.ok(isRecord(dcJson.caps) && dcJson.caps.ok === false);
    assert.equal(findEntry(dcJson.caps, "currency").maxPoints, 12);
    assert.equal(findEntry(dcJson.caps, "currency").exceeded, true);
    assert.equal(findEntry(dcJson.caps, "ring").maxPoints, 12);
    assert.equal(findEntry(dcJson.caps, "ring").exceeded, false);
    assert.ok(isUnknownArray(dcJson.caps.violations) && dcJson.caps.violations.length === 1);

    // 4. poe2db Atlas URL containing all 3 bonuses -> currency 17, amulet 17, ring 12 -> ok=true
    const urlBonusRes = await captureCli([
      "atlas",
      "inspect",
      genesisUrl,
      "--atlas-allocated",
      atlasBonusUrl,
      "--json",
    ]);
    assert.equal(urlBonusRes.code, 0, urlBonusRes.stderr);
    const urlBonusJson = parseJson(urlBonusRes.stdout);
    assert.ok(isRecord(urlBonusJson.caps) && urlBonusJson.caps.ok === true);
    assert.equal(findEntry(urlBonusJson.caps, "currency").maxPoints, 17);
    assert.equal(findEntry(urlBonusJson.caps, "amulet").maxPoints, 17);
    assert.equal(findEntry(urlBonusJson.caps, "ring").maxPoints, 12);
    assert.ok(
      isUnknownArray(urlBonusJson.caps.violations) && urlBonusJson.caps.violations.length === 0,
    );

    // 5. `atlas route --tree genesis` respects --atlas-allocated
    const routeNoBonus = await captureCli([
      "atlas",
      "route",
      "16590",
      "--tree",
      "genesis",
      "--from",
      currency13.slice(0, 12).join(","),
      "--json",
    ]);
    assert.equal(routeNoBonus.code, 0, routeNoBonus.stderr);
    const rNoJson = parseJson(routeNoBonus.stdout);
    assert.ok(isRecord(rNoJson.caps) && rNoJson.caps.ok === false);

    const routeWithBonus = await captureCli([
      "atlas",
      "route",
      "16590",
      "--tree",
      "genesis",
      "--from",
      currency13.slice(0, 12).join(","),
      "--atlas-allocated",
      "29245",
      "--json",
    ]);
    assert.equal(routeWithBonus.code, 0, routeWithBonus.stderr);
    const rWithJson = parseJson(routeWithBonus.stdout);
    assert.ok(isRecord(rWithJson.caps) && rWithJson.caps.ok === true);
    assert.equal(findEntry(rWithJson.caps, "currency").maxPoints, 15);

    // 6. Genesis URL Markdown renders each bonus branch ONCE (no duplicate currency line; keeps 0-spent amulet bonus)
    const gwMd = await captureCli([
      "atlas",
      "inspect",
      genesisUrl,
      "--atlas-allocated",
      "29245,53248",
      "--lang",
      "en",
    ]);
    assert.equal(gwMd.code, 0, gwMd.stderr);
    const currencyLines = gwMd.stdout.split(/\r?\n/).filter((l) => l.startsWith("- currency: "));
    const amuletLines = gwMd.stdout.split(/\r?\n/).filter((l) => l.startsWith("- amulet: "));
    assert.equal(
      currencyLines.length,
      1,
      `expected exactly one currency cap line, got: ${JSON.stringify(currencyLines)}`,
    );
    assert.ok(currencyLines[0]?.includes("13/15"));
    assert.ok(currencyLines[0]?.includes("["));
    assert.equal(
      amuletLines.length,
      1,
      `expected zero-spent amulet bonus line once, got: ${JSON.stringify(amuletLines)}`,
    );
    assert.ok(amuletLines[0]?.includes("0/15"));

    // 7. --atlas-allocated on non-genesis trees emits explicit warning in both JSON and Markdown
    const atlasUrl = buildPoe2dbAtlasUrl("atlas", { nodeIds: [49430] });
    const atlasUrlWarn = await captureCli([
      "atlas",
      "inspect",
      atlasUrl,
      "--atlas-allocated",
      "29245",
      "--lang",
      "en",
      "--json",
    ]);
    assert.equal(atlasUrlWarn.code, 0, atlasUrlWarn.stderr);
    const atlasUrlWarnJson = parseJson(atlasUrlWarn.stdout);
    assert.ok(
      isUnknownArray(atlasUrlWarnJson.warnings) &&
        atlasUrlWarnJson.warnings.some((w) => String(w).includes("--atlas-allocated")),
    );

    const atlasRouteWarn = await captureCli([
      "atlas",
      "route",
      "49430",
      "--tree",
      "atlas",
      "--atlas-allocated",
      "29245",
      "--lang",
      "en",
    ]);
    assert.equal(atlasRouteWarn.code, 0, atlasRouteWarn.stderr);
    assert.ok(atlasRouteWarn.stdout.includes("--atlas-allocated"));

    const nodeInspectWarn = await captureCli([
      "atlas",
      "inspect",
      "49430",
      "--atlas-allocated",
      "29245",
      "--json",
    ]);
    assert.equal(nodeInspectWarn.code, 0, nodeInspectWarn.stderr);
    const nodeInspectWarnJson = parseJson(nodeInspectWarn.stdout);
    assert.ok(
      isUnknownArray(nodeInspectWarnJson.warnings) &&
        nodeInspectWarnJson.warnings.some((w) => String(w).includes("--atlas-allocated")),
    );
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

    // Markdown avoids duplicating [避坑红牌] in pitfallReason bullet
    const pitMd = await captureCli([
      "atlas",
      "choices",
      "--subtree",
      "main",
      "--realm",
      "global",
      "--offline",
      "--price",
      "chaos_orb=14.37",
      "--price",
      "exalted_orb=1",
    ]);
    assert.equal(pitMd.code, 0, pitMd.stderr);
    assert.ok(pitMd.stdout.includes("[避坑红牌]"));
    assert.equal(pitMd.stdout.includes("   - [避坑红牌]"), false);

    // Markdown preserves [国服OCR低置信] from CN poecurrency.top OCR fallback
    const ocrPayload = Buffer.from(
      JSON.stringify({
        "0": {
          category_label: "通货",
          items: [
            {
              item_name: "神圣石",
              engname: "Divine Orb",
              latest_buy1: 420,
              latest_sell1: 400,
              buy_avg_12h: 410,
              sell_avg_12h: 405,
              buy_avg_24h: 408,
              sell_avg_24h: 402,
              error: false,
              error_info: "",
              currency_unit: "e",
              latest_datetime: "2026-12-24 23:00:00",
            },
            {
              item_name: "裂隙石",
              engname: "Breachstone",
              latest_buy1: 260,
              latest_sell1: 0,
              buy_avg_12h: 320,
              sell_avg_12h: 300,
              buy_avg_24h: 315,
              sell_avg_24h: 295,
              error: true,
              error_info: "OCR anomaly",
              currency_unit: "e",
              latest_datetime: "2026-12-24 23:00:00",
            },
          ],
        },
      }),
      "utf8",
    );
    const cnOcrMd = await captureCli(
      ["atlas", "choices", "--subtree", "breach", "--realm", "cn", "--league", "Standard"],
      {
        env: { POB2_OFFLINE: "" },
        httpTransport: async () => ({ status: 200, headers: {}, body: ocrPayload }),
      },
    );
    assert.equal(cnOcrMd.code, 0, cnOcrMd.stderr);
    const ocrOptionLines = cnOcrMd.stdout
      .split(/\r?\n/)
      .filter((line) => /^\d+\.\s+\[effect:\d+\]/.test(line));
    assert.ok(ocrOptionLines.length > 0, "expected rendered atlas choice option lines");
    assert.ok(
      ocrOptionLines.some((line) => line.includes(CN_OCR_LOW_CONFIDENCE_TAG)),
      `expected CN OCR low-confidence tag on a choice option line, got:\n${ocrOptionLines.join("\n")}`,
    );
  });

  it("enforces consistent pre-flight --proxy validation on both global and cn online while ignoring proxy offline", async () => {
    let calls = 0;
    const spyTransport = async () => {
      calls += 1;
      return { status: 200, headers: {}, body: Buffer.from("{}") };
    };

    for (const realm of ["global", "cn"] as const) {
      for (const badProxy of ["socks5://127.0.0.1:1080", "http://", ""]) {
        const res = await captureCli(
          [
            "atlas",
            "choices",
            "--subtree",
            "breach",
            "--realm",
            realm,
            "--proxy",
            badProxy,
            "--json",
          ],
          {
            env: { POB2_OFFLINE: "" },
            httpTransport: spyTransport,
          },
        );
        assert.equal(res.code, 1, `Expected exit 1 for realm=${realm} proxy='${badProxy}'`);
        const json = parseJson(res.stdout);
        assert.equal(json.ok, false);
        assert.equal(json.code, "POE2-INVALID-ARGS");
      }

      // Offline mode consistently ignores proxy values (including socks5 and empty/blank "") with zero network calls
      for (const offProxy of ["socks5://127.0.0.1:1080", "", "   "] as const) {
        const offRes = await captureCli(
          [
            "atlas",
            "choices",
            "--subtree",
            "breach",
            "--realm",
            realm,
            "--offline",
            "--proxy",
            offProxy,
            "--json",
          ],
          {
            httpTransport: spyTransport,
          },
        );
        assert.equal(
          offRes.code,
          0,
          `Expected offline exit 0 for realm=${realm} proxy='${offProxy}': ${offRes.stderr}`,
        );
        const offJson = parseJson(offRes.stdout);
        assert.equal(offJson.ok, true);
      }

      // POB2_OFFLINE=1 env + `--proxy ""` matches explicit `--offline --proxy ""`
      const envOffRes = await captureCli(
        ["atlas", "choices", "--subtree", "breach", "--realm", realm, "--proxy", "", "--json"],
        {
          env: { POB2_OFFLINE: "1" },
          httpTransport: spyTransport,
        },
      );
      assert.equal(envOffRes.code, 0, envOffRes.stderr);
      assert.equal(parseJson(envOffRes.stdout).ok, true);
    }
    assert.equal(calls, 0);
  });

  it("rejects unknown subcommands (incl. ev/build-check), bad flags, and prototype-key price overrides", async () => {
    const genesisUrlForError = buildPoe2dbAtlasUrl("genesis", { nodeIds: [54649] });
    for (const argv of [
      ["atlas", "--json"],
      ["atlas", "ev", "49430", "--json"],
      ["atlas", "build-check", "--json"],
      ["atlas", "inspect", "--json"],
      ["atlas", "inspect", "49430", "--tree", "bogus", "--json"],
      ["atlas", "inspect", "49430", "--atlas-allocated", "", "--json"],
      ["atlas", "inspect", "49430", "--atlas-allocated", "abc", "--json"],
      ["atlas", "inspect", "49430", "--atlas-allocated", "999999", "--json"],
      ["atlas", "inspect", "49430", "--atlas-allocated", "__proto__", "--json"],
      ["atlas", "inspect", "49430", "--atlas-allocated", genesisUrlForError, "--json"],
      ["atlas", "choices", "--subtree", "bogus", "--json"],
      ["atlas", "choices", "--realm", "tw", "--json"],
      ["atlas", "choices", "--league", "   ", "--json"],
      ["atlas", "choices", "--price", "badformat", "--json"],
      ["atlas", "choices", "--price", "__proto__=10", "--json"],
      ["atlas", "choices", "--price", "constructor=10", "--json"],
      ["atlas", "choices", "--div-rate", "-5", "--json"],
      ["atlas", "route", "--json"],
      ["atlas", "route", "49430", "--budget", "-1", "--json"],
      ["atlas", "route", "9999999", "--json"],
      [
        "atlas",
        "route",
        "54649",
        "--tree",
        "genesis",
        "--atlas-allocated",
        "29245,,53248",
        "--json",
      ],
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

    // Verify error wording clarity for --tree and --realm
    const badTree = await captureCli(["atlas", "inspect", "49430", "--tree", "bogus", "--json"]);
    assert.ok(badTree.stdout.includes("all"));
    const badRealm = await captureCli(["atlas", "choices", "--realm", "tw", "--json"]);
    assert.ok(badRealm.stdout.includes("intl"));
  });
});
