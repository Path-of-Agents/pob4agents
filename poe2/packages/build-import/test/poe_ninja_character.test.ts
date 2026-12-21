// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { resolvePoe2BuildSource } from "@pob4agents/build-import";
import { classifyImportInput, parseShareUrl } from "@pob4agents/build-import/pure";
import { AppError, xmlToShareCode } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";
import { isPoeNinjaCharacterUrl, parsePoeNinjaCharacterUrl } from "../src/build_import/classify.js";

const VALID_POE2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" className="Witch" ascendClassName="Lich" mainSocketGroup="1">
    <PlayerStat stat="Life" value="2850"/>
    <PlayerStat stat="EnergyShield" value="6420"/>
    <PlayerStat stat="CombinedDPS" value="412500.5"/>
  </Build>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="1" ascendClassId="3" nodes="1001,1002,1003,1004"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true"><Gem enabled="true" nameSpec="Essence Drain" level="20" quality="20"/></Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE\nDoom Wand\nAttuned Wand\n+4 to Level of all Chaos Spell Skills</Item>
    <ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet>
  </Items>
</PathOfBuilding2>`;

const VALID_POE2_CODE = xmlToShareCode(VALID_POE2_XML);

const SNAPSHOT_VERSIONS_PAYLOAD = JSON.stringify([
  {
    url: "forbiddenrites",
    name: "Forbidden Rites",
    timeMachineLabels: ["day-3", "week-1", "week-2"],
    version: "0.5.5-20261201",
    snapshotName: "forbidden-rites",
    overviewType: 0,
    passiveTree: "PassiveTree-0.5",
  },
  {
    url: "forbiddenrites",
    name: "Forbidden Rites",
    timeMachineLabels: ["week-1"],
    version: "0.5.5-20261201",
    snapshotName: "forbidden-rites-alt",
    overviewType: 1,
    passiveTree: "PassiveTree-0.5",
  },
]);

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function withLoopbackServer(
  handler: http.RequestListener,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

describe("poe.ninja/poe2 direct R-08 character URL import", () => {
  it("parses and classifies /builds/, /profile/, localized, poe2.ninja, and /pob/ URLs cleanly", () => {
    const buildsUrl =
      "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel-1675/WallOfFleshV?timemachine=week-1";
    assert.equal(isPoeNinjaCharacterUrl(buildsUrl), true);
    assert.equal(classifyImportInput(buildsUrl).kind, "poe_ninja");
    assert.deepEqual(parsePoeNinjaCharacterUrl(buildsUrl), {
      leagueSlug: "forbiddenrites",
      account: "Keiriel-1675",
      characterName: "WallOfFleshV",
      timeMachine: "week-1",
      type: "exp",
    });

    // Only #digits/ inside the account segment is pre-encoded; trailing #999/gear stays a fragment
    const profileUrl =
      "https://poe.ninja/zh-tw/poe2/profile/jarovva#5539/forbiddenrites/character/demonszkieletor/?timeMachine=day-3&type=hc#999/gear";
    assert.equal(isPoeNinjaCharacterUrl(profileUrl), true);
    assert.equal(classifyImportInput(profileUrl).kind, "poe_ninja");
    assert.deepEqual(parsePoeNinjaCharacterUrl(profileUrl), {
      leagueSlug: "forbiddenrites",
      account: "jarovva-5539",
      characterName: "demonszkieletor",
      timeMachine: "day-3",
      type: "hc",
    });

    const buildsFragUrl =
      "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel#1675/WallOfFleshV#123/section";
    assert.deepEqual(parsePoeNinjaCharacterUrl(buildsFragUrl), {
      leagueSlug: "forbiddenrites",
      account: "Keiriel-1675",
      characterName: "WallOfFleshV",
      type: "exp",
    });

    const pctHashUrl =
      "https://poe2.ninja/builds/forbiddenrites/character/Keiriel%231675/WallOfFleshV";
    assert.deepEqual(parsePoeNinjaCharacterUrl(pctHashUrl), {
      leagueSlug: "forbiddenrites",
      account: "Keiriel-1675",
      characterName: "WallOfFleshV",
      type: "exp",
    });

    // Localized /pob/<id> shortlinks map cleanly via parseShareUrl; /pob/raw without id is rejected
    const localizedPob = parseShareUrl("https://poe.ninja/zh-tw/poe2/pob/abc123_XYZ");
    assert.deepEqual(localizedPob, {
      kind: "poe_ninja",
      id: "abc123_XYZ",
      downloadUrl: "https://poe.ninja/poe2/pob/raw/abc123_XYZ",
    });
    assert.equal(parseShareUrl("https://poe.ninja/poe2/pob/raw"), null);
    assert.equal(parseShareUrl("https://poe.ninja/poe2/pob/raw/"), null);

    // Malformed percent-encoding throws AppError instead of leaking raw URIError
    assert.throws(
      () =>
        parsePoeNinjaCharacterUrl(
          "https://poe.ninja/poe2/builds/forbiddenrites/character/Bad%ZZAccount/WallOfFleshV",
        ),
      (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
    );
  });

  it("imports /poe2/builds/<league>/character/<account>/<name> via snapshot-versions + overview/code", async () => {
    const seenUrls: string[] = [];
    await withLoopbackServer(
      (req, res) => {
        const reqUrl = req.url ?? "";
        seenUrls.push(reqUrl);
        if (reqUrl.startsWith("/api/data/snapshot-versions")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(SNAPSHOT_VERSIONS_PAYLOAD);
          return;
        }
        if (reqUrl.startsWith("/pob/raw/overview/code")) {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end(`  "${VALID_POE2_CODE}" \n`);
          return;
        }
        res.writeHead(404);
        res.end();
      },
      async (baseUrl) => {
        const inputUrl =
          "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel-1675/WallOfFleshV";
        const resolved = await resolvePoe2BuildSource(inputUrl, {
          poeNinjaBaseUrl: baseUrl,
          allowLoopbackForTest: true,
        });
        assert.equal(resolved.sourceKind, "poe_ninja_url");
        assert.equal(resolved.sourceLabel, inputUrl);
        assert.ok(resolved.xml.includes("<PathOfBuilding2>"));
        assert.equal(resolved.code, VALID_POE2_CODE);
        assert.equal(seenUrls.length, 2);
        const codeReq = new URL(seenUrls[1] ?? "", "http://localhost");
        assert.equal(codeReq.pathname, "/pob/raw/overview/code");
        assert.equal(codeReq.searchParams.get("overview"), "forbidden-rites");
        assert.equal(codeReq.searchParams.get("type"), "exp");
        assert.equal(codeReq.searchParams.get("account"), "Keiriel-1675");
        assert.equal(codeReq.searchParams.get("name"), "WallOfFleshV");
        assert.equal(codeReq.searchParams.get("timeMachine"), null);
      },
    );
  });

  it("imports /poe2/profile/, /zh-tw/poe2/profile/, and poe2.ninja/profile/ URLs", async () => {
    const codeRequests: URL[] = [];
    await withLoopbackServer(
      (req, res) => {
        const reqUrl = req.url ?? "";
        if (reqUrl.startsWith("/api/data/snapshot-versions")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(SNAPSHOT_VERSIONS_PAYLOAD);
          return;
        }
        if (reqUrl.startsWith("/pob/raw/overview/code")) {
          codeRequests.push(new URL(reqUrl, "http://localhost"));
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end(VALID_POE2_CODE);
          return;
        }
        res.writeHead(404);
        res.end();
      },
      async (baseUrl) => {
        const urls = [
          "https://poe.ninja/poe2/profile/jarovva-5539/forbiddenrites/character/demonszkieletor",
          "https://poe.ninja/zh-tw/poe2/profile/jarovva-5539/forbiddenrites/character/demonszkieletor",
          "https://poe2.ninja/profile/jarovva-5539/forbiddenrites/character/demonszkieletor",
        ];
        for (const inputUrl of urls) {
          const resolved = await resolvePoe2BuildSource(inputUrl, {
            poeNinjaBaseUrl: baseUrl,
            allowLoopbackForTest: true,
          });
          assert.equal(resolved.sourceKind, "poe_ninja_url");
          assert.ok(resolved.xml.includes("<PathOfBuilding2>"));
        }
        assert.equal(codeRequests.length, 3);
        for (const reqUrl of codeRequests) {
          assert.equal(reqUrl.searchParams.get("overview"), "forbidden-rites");
          assert.equal(reqUrl.searchParams.get("account"), "jarovva-5539");
          assert.equal(reqUrl.searchParams.get("name"), "demonszkieletor");
        }
      },
    );
  });

  it("passes through timemachine, timeMachine, and custom type query params and normalizes #1675 and %231675", async () => {
    const codeRequests: URL[] = [];
    await withLoopbackServer(
      (req, res) => {
        const reqUrl = req.url ?? "";
        if (reqUrl.startsWith("/api/data/snapshot-versions")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(SNAPSHOT_VERSIONS_PAYLOAD);
          return;
        }
        if (reqUrl.startsWith("/pob/raw/overview/code")) {
          codeRequests.push(new URL(reqUrl, "http://localhost"));
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end(VALID_POE2_CODE);
          return;
        }
        res.writeHead(404);
        res.end();
      },
      async (baseUrl) => {
        await resolvePoe2BuildSource(
          "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel%231675/WallOfFleshV?timemachine=week-1",
          { poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
        );
        await resolvePoe2BuildSource(
          "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel#1675/WallOfFleshV?timeMachine=day-3&type=hc",
          { poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
        );

        assert.equal(codeRequests.length, 2);
        assert.equal(codeRequests[0]?.searchParams.get("account"), "Keiriel-1675");
        assert.equal(codeRequests[0]?.searchParams.get("timeMachine"), "week-1");
        assert.equal(codeRequests[0]?.searchParams.get("type"), "exp");

        assert.equal(codeRequests[1]?.searchParams.get("account"), "Keiriel-1675");
        assert.equal(codeRequests[1]?.searchParams.get("timeMachine"), "day-3");
        assert.equal(codeRequests[1]?.searchParams.get("type"), "hc");
      },
    );
  });

  it("caches snapshot-versions per cacheDir, preserves disk cachedAtMs, isolates custom-transport clients, and falls back on [] or HTTP 500", async () => {
    let snapshotCalls = 0;
    const tmp = makeTempDir("pob2-ninja-cache-");
    try {
      await withLoopbackServer(
        (req, res) => {
          const reqUrl = req.url ?? "";
          if (reqUrl.startsWith("/api/data/snapshot-versions")) {
            snapshotCalls += 1;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(SNAPSHOT_VERSIONS_PAYLOAD);
            return;
          }
          if (reqUrl.startsWith("/pob/raw/overview/code")) {
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end(VALID_POE2_CODE);
            return;
          }
          res.writeHead(404);
          res.end();
        },
        async (baseUrl) => {
          const client = createNetHttpClient({ cacheDir: tmp });
          await resolvePoe2BuildSource(
            "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel-1675/WallOfFleshV",
            { client, poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
          );
          await resolvePoe2BuildSource(
            "https://poe.ninja/poe2/profile/jarovva-5539/forbiddenrites/character/demonszkieletor",
            { client, poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
          );
          assert.equal(snapshotCalls, 1, "second import should hit snapshot-versions TTL cache");

          // Pre-seed an expired disk cache in a separate cacheDir -> must re-fetch rather than extending TTL
          const expiredDir = makeTempDir("pob2-ninja-expired-");
          try {
            const originLeagueKey = `${baseUrl.toLowerCase()}\0forbiddenrites`;
            const digest = crypto
              .createHash("sha256")
              .update(originLeagueKey)
              .digest("hex")
              .slice(0, 20);
            const diskFile = path.join(expiredDir, "http", `poe_ninja_snapshots_${digest}.json`);
            fs.mkdirSync(path.dirname(diskFile), { recursive: true });
            fs.writeFileSync(
              diskFile,
              JSON.stringify({
                cachedAtMs: Date.now() - 16 * 60 * 1000,
                entries: [{ url: "forbiddenrites", snapshotName: "stale-name", overviewType: 0 }],
              }),
              "utf8",
            );
            const freshClient = createNetHttpClient({ cacheDir: expiredDir });
            const resolved = await resolvePoe2BuildSource(
              "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel-1675/WallOfFleshV",
              { client: freshClient, poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
            );
            assert.ok(resolved.downloadUrl?.includes("overview=forbidden-rites"));
            assert.equal(snapshotCalls, 2);
          } finally {
            fs.rmSync(expiredDir, { recursive: true, force: true });
          }
        },
      );

      // Distinct custom-transport clients without an explicit shared cacheDir must NOT share memory cache
      let transportACalls = 0;
      let transportBCalls = 0;
      const clientA = createNetHttpClient({
        offline: false,
        transport: async (req) => {
          transportACalls += 1;
          if (req.url.includes("/api/data/snapshot-versions")) {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: Buffer.from(
                JSON.stringify([
                  { url: "forbiddenrites", snapshotName: "snap-a", overviewType: 0 },
                ]),
                "utf8",
              ),
            };
          }
          return { status: 200, headers: {}, body: Buffer.from(VALID_POE2_CODE, "utf8") };
        },
      });
      const clientB = createNetHttpClient({
        offline: false,
        transport: async (req) => {
          transportBCalls += 1;
          if (req.url.includes("/api/data/snapshot-versions")) {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: Buffer.from(
                JSON.stringify([
                  { url: "forbiddenrites", snapshotName: "snap-b", overviewType: 0 },
                ]),
                "utf8",
              ),
            };
          }
          return { status: 200, headers: {}, body: Buffer.from(VALID_POE2_CODE, "utf8") };
        },
      });
      const resA = await resolvePoe2BuildSource(
        "https://poe.ninja/poe2/builds/forbiddenrites/character/Acc-1234/HeroA",
        { client: clientA, resolveHost: async () => ["1.1.1.1"] },
      );
      const resB = await resolvePoe2BuildSource(
        "https://poe.ninja/poe2/builds/forbiddenrites/character/Acc-1234/HeroB",
        { client: clientB, resolveHost: async () => ["1.1.1.1"] },
      );
      assert.ok(resA.downloadUrl?.includes("overview=snap-a"));
      assert.ok(resB.downloadUrl?.includes("overview=snap-b"));
      assert.equal(transportACalls, 2);
      assert.equal(transportBCalls, 2);

      for (const failureMode of ["empty_array", "http_500"] as const) {
        const seenOverviews: string[] = [];
        await withLoopbackServer(
          (req, res) => {
            const reqUrl = req.url ?? "";
            if (reqUrl.startsWith("/api/data/snapshot-versions")) {
              if (failureMode === "empty_array") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end("[]");
              } else {
                res.writeHead(500, { "Content-Type": "text/plain" });
                res.end("Internal Server Error");
              }
              return;
            }
            if (reqUrl.startsWith("/pob/raw/overview/code")) {
              const u = new URL(reqUrl, "http://localhost");
              const ov = u.searchParams.get("overview") ?? "";
              seenOverviews.push(ov);
              if (ov === "customslug") {
                res.writeHead(200, { "Content-Type": "text/plain" });
                res.end(VALID_POE2_CODE);
                return;
              }
            }
            res.writeHead(404);
            res.end();
          },
          async (baseUrl) => {
            const resolved = await resolvePoe2BuildSource(
              "https://poe.ninja/poe2/builds/customslug/character/Acc-1234/Hero",
              { poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
            );
            assert.ok(resolved.xml.includes("<PathOfBuilding2>"));
            assert.deepEqual(seenOverviews, ["customslug"]);
          },
        );
      }

      // If snapshotName returns 404 and differs from leagueSlug, retry leagueSlug once
      const retryOverviews: string[] = [];
      await withLoopbackServer(
        (req, res) => {
          const reqUrl = req.url ?? "";
          if (reqUrl.startsWith("/api/data/snapshot-versions")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(SNAPSHOT_VERSIONS_PAYLOAD);
            return;
          }
          if (reqUrl.startsWith("/pob/raw/overview/code")) {
            const u = new URL(reqUrl, "http://localhost");
            const ov = u.searchParams.get("overview") ?? "";
            retryOverviews.push(ov);
            if (ov === "forbiddenrites") {
              res.writeHead(200, { "Content-Type": "text/plain" });
              res.end(VALID_POE2_CODE);
              return;
            }
          }
          res.writeHead(404);
          res.end();
        },
        async (baseUrl) => {
          const resolved = await resolvePoe2BuildSource(
            "https://poe.ninja/poe2/builds/forbiddenrites/character/Acc-1234/FallbackHero",
            { poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
          );
          assert.ok(resolved.xml.includes("<PathOfBuilding2>"));
          assert.deepEqual(retryOverviews, ["forbidden-rites", "forbiddenrites"]);
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("emits structured 404 guidance with Copy PoB Code and pob2 load --clipboard", async () => {
    await withLoopbackServer(
      (req, res) => {
        if ((req.url ?? "").startsWith("/api/data/snapshot-versions")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(SNAPSHOT_VERSIONS_PAYLOAD);
          return;
        }
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Character not found");
      },
      async (baseUrl) => {
        await assert.rejects(
          () =>
            resolvePoe2BuildSource(
              "https://poe.ninja/poe2/profile/nobody-0000/forbiddenrites/character/nonexistent_char_xyz?timemachine=week-2",
              { poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
            ),
          (err: unknown) => {
            assert.ok(err instanceof AppError);
            assert.equal(err.code, "POE2-IMPORT-ERROR");
            assert.equal(err.details?.reason, "poe_ninja_character_not_indexed");
            assert.equal(err.details?.league, "forbiddenrites");
            assert.equal(err.details?.overview, "forbidden-rites");
            assert.equal(err.details?.account, "nobody-0000");
            assert.equal(err.details?.character, "nonexistent_char_xyz");
            assert.equal(err.details?.timeMachine, "week-2");
            assert.ok(err.message.includes("Copy PoB Code"));
            assert.ok(err.message.includes("pob2 load --clipboard"));
            assert.ok(err.hint?.includes("Copy PoB Code"));
            assert.ok(err.hint?.includes("pob2 load --clipboard"));
            return true;
          },
        );
      },
    );
  });

  it("fails fast on HTTP 403/429/503, cf-mitigated, and HTTP 200 HTML challenge body without swallowing", async () => {
    // 1. HTTP 403, 429, 503 on snapshot-versions must fail fast without calling overview/code
    for (const status of [403, 429, 503] as const) {
      let codeHits = 0;
      await withLoopbackServer(
        (req, res) => {
          if ((req.url ?? "").startsWith("/api/data/snapshot-versions")) {
            res.writeHead(status, { "Content-Type": "text/html" });
            res.end("<html><title>Just a moment...</title></html>");
            return;
          }
          codeHits += 1;
          res.writeHead(200);
          res.end(VALID_POE2_CODE);
        },
        async (baseUrl) => {
          await assert.rejects(
            () =>
              resolvePoe2BuildSource(
                "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel-1675/WallOfFleshV",
                { poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
              ),
            (err: unknown) =>
              err instanceof AppError &&
              err.code === "POE2-IMPORT-ERROR" &&
              err.details?.reason === "poe_ninja_fetch_blocked" &&
              err.details?.status === status &&
              err.message.includes("[POE2-FETCH-BLOCKED]") &&
              err.message.includes("--clipboard") &&
              err.message.includes("poe.ninja/poe2/pob/"),
          );
          assert.equal(
            codeHits,
            0,
            `HTTP ${status} on snapshot-versions must not hit overview/code`,
          );
        },
      );
    }

    // 2. cf-mitigated: challenge on overview/code fails fast with structured guidance
    await withLoopbackServer(
      (req, res) => {
        if ((req.url ?? "").startsWith("/api/data/snapshot-versions")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(SNAPSHOT_VERSIONS_PAYLOAD);
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/html",
          "cf-mitigated": "challenge",
        });
        res.end("<!doctype html><html><title>Just a moment...</title></html>");
      },
      async (baseUrl) => {
        await assert.rejects(
          () =>
            resolvePoe2BuildSource(
              "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel-1675/WallOfFleshV",
              { poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
            ),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-IMPORT-ERROR" &&
            err.details?.reason === "poe_ninja_fetch_blocked" &&
            err.details?.cfMitigated === "challenge" &&
            err.message.includes("--clipboard") &&
            err.message.includes("poe.ninja/poe2/pob/"),
        );
      },
    );

    // 3. HTTP 200 HTML challenge body WITHOUT cf-mitigated header fails fast with poe_ninja_fetch_blocked
    await withLoopbackServer(
      (req, res) => {
        if ((req.url ?? "").startsWith("/api/data/snapshot-versions")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(SNAPSHOT_VERSIONS_PAYLOAD);
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          "<!doctype html><html><head><title>Just a moment...</title></head><body></body></html>",
        );
      },
      async (baseUrl) => {
        await assert.rejects(
          () =>
            resolvePoe2BuildSource(
              "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel-1675/WallOfFleshV",
              { poeNinjaBaseUrl: baseUrl, allowLoopbackForTest: true },
            ),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-IMPORT-ERROR" &&
            err.details?.reason === "poe_ninja_fetch_blocked" &&
            err.message.includes("[POE2-FETCH-BLOCKED]") &&
            err.hint?.includes("--clipboard") === true,
        );
      },
    );
  });

  it("rejects all non-character / non-/pob/<id> poe.ninja/poe2 & poe2.ninja URLs with 0 HTTP requests (R-08)", async () => {
    let transportCalls = 0;
    const guardClient = createNetHttpClient({
      transport: async () => {
        transportCalls += 1;
        return { status: 200, headers: {}, body: Buffer.from("") };
      },
    });

    for (const unsupportedUrl of [
      "https://poe.ninja/poe2",
      "https://poe2.ninja/",
      "https://poe.ninja/poe2/economy/dawn/currency",
      "https://poe.ninja/zh-tw/poe2/economy/dawn/currency",
      "https://poe.ninja/poe2/pob",
      "https://poe.ninja/poe2/pob/raw",
      "https://poe.ninja/poe2/builds/forbiddenrites",
      "https://poe2.ninja/builds/forbiddenrites",
      "https://poe.ninja/zh-tw/poe2/builds/forbiddenrites?class=Lich",
      "https://poe.ninja/poe2/profile/jarovva-5539",
      "https://poe2.ninja/profile/jarovva#5539",
    ]) {
      assert.equal(classifyImportInput(unsupportedUrl).kind, "poe_ninja", unsupportedUrl);
      await assert.rejects(
        () => resolvePoe2BuildSource(unsupportedUrl, { client: guardClient }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.details?.reason === "poe_ninja_overview_page_unsupported" &&
          err.message.includes("--clipboard") &&
          err.message.includes("poe.ninja/poe2/pob/"),
        unsupportedUrl,
      );
    }
    assert.equal(transportCalls, 0);
  });

  it("blocks PoE1 ninja URLs (including localized and /profile/) with POE2-CROSS-GAME-BLOCK", async () => {
    for (const poe1Url of [
      "https://poe.ninja/poe1/builds/settlers/character/Acc-1234/Char",
      "https://poe.ninja/builds/settlers/character/Acc-1234/Char",
      "https://poe.ninja/zh-tw/poe1/builds/settlers/character/Acc-1234/Char",
      "https://poe.ninja/profile/Acc-1234/settlers/character/Char",
      "https://poe.ninja/en/profile/Acc-1234",
    ]) {
      await assert.rejects(
        () => resolvePoe2BuildSource(poe1Url),
        (err: unknown) =>
          err instanceof AppError && err.code === "POE2-CROSS-GAME-BLOCK" && err.exitCode === 1,
        poe1Url,
      );
    }
  });

  it("blocks POB2_OFFLINE=1 and explicit offline:true even when snapshot-versions is cached, and never swallows SSRF blocks", async () => {
    const tmp = makeTempDir("pob2-ninja-offline-");
    let mockCalls = 0;
    let dnsCalls = 0;
    try {
      const mockClient = createNetHttpClient({
        cacheDir: tmp,
        offline: false,
        transport: async (req) => {
          mockCalls += 1;
          if (req.url.includes("/api/data/snapshot-versions")) {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: Buffer.from(SNAPSHOT_VERSIONS_PAYLOAD, "utf8"),
            };
          }
          return {
            status: 200,
            headers: { "content-type": "text/plain" },
            body: Buffer.from(VALID_POE2_CODE, "utf8"),
          };
        },
      });

      const targetUrl =
        "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel-1675/WallOfFleshV";

      // Prime in-memory & disk snapshot-versions cache for this isolated cacheDir
      const online = await resolvePoe2BuildSource(targetUrl, {
        client: mockClient,
        resolveHost: async () => ["1.1.1.1"],
      });
      assert.ok(online.xml.includes("<PathOfBuilding2>"));
      assert.equal(mockCalls, 2);

      // 1. POB2_OFFLINE=1 with same cacheDir -> immediate POE2-OFFLINE-BLOCKED, 0 DNS/HTTP calls
      await assert.rejects(
        () =>
          resolvePoe2BuildSource(targetUrl, {
            env: { POB2_OFFLINE: "1", POB2_CACHE_DIR: tmp },
            resolveHost: async () => {
              dnsCalls += 1;
              return ["1.1.1.1"];
            },
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-OFFLINE-BLOCKED",
      );

      // 2. Explicit offline: true with POB2_OFFLINE unset -> immediate POE2-OFFLINE-BLOCKED, 0 DNS/HTTP calls
      await assert.rejects(
        () =>
          resolvePoe2BuildSource(targetUrl, {
            env: { POB2_CACHE_DIR: tmp },
            offline: true,
            resolveHost: async () => {
              dnsCalls += 1;
              return ["1.1.1.1"];
            },
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-OFFLINE-BLOCKED",
      );
      assert.equal(dnsCalls, 0);

      // 3. DNS-rebinding SSRF block on snapshot-versions must NOT be swallowed (isolated cacheDir)
      const ssrfDir = makeTempDir("pob2-ninja-ssrf-");
      let ssrfHttpCalls = 0;
      try {
        const ssrfClient = createNetHttpClient({
          cacheDir: ssrfDir,
          offline: false,
          transport: async () => {
            ssrfHttpCalls += 1;
            return { status: 200, headers: {}, body: Buffer.from(VALID_POE2_CODE, "utf8") };
          },
        });
        await assert.rejects(
          () =>
            resolvePoe2BuildSource(targetUrl, {
              client: ssrfClient,
              resolveHost: async () => ["127.0.0.1"],
            }),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-IMPORT-ERROR" &&
            err.message.includes("Refusing to fetch"),
        );
        assert.equal(ssrfHttpCalls, 0);
      } finally {
        fs.rmSync(ssrfDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects future-timestamped disk snapshot cache on clock rollback (cachedAtMs > nowMs) and refetches", async () => {
    const tmp = makeTempDir("pob2-ninja-clock-rollback-");
    const leagueSlug = "clockrollbackleague";
    const baseUrl = "https://poe.ninja/poe2";
    const originLeagueKey = `${baseUrl.toLowerCase()}\0${leagueSlug}`;
    const digest = crypto.createHash("sha256").update(originLeagueKey).digest("hex").slice(0, 20);
    const cacheFile = path.join(tmp, "http", `poe_ninja_snapshots_${digest}.json`);
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const futureMs = Date.now() + 60 * 60 * 1000;
    fs.writeFileSync(
      cacheFile,
      JSON.stringify({
        cachedAtMs: futureMs,
        entries: [
          {
            url: leagueSlug,
            name: "Stale Future",
            snapshotName: "stale-future-snap",
            overviewType: 0,
          },
        ],
      }),
      "utf8",
    );

    const requestedUrls: string[] = [];
    try {
      const client = createNetHttpClient({
        cacheDir: tmp,
        offline: false,
        transport: async (req) => {
          requestedUrls.push(req.url);
          if (req.url.includes("/api/data/snapshot-versions")) {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: Buffer.from(
                JSON.stringify([
                  {
                    url: leagueSlug,
                    name: "Fresh League",
                    snapshotName: "fresh-snap",
                    overviewType: 0,
                  },
                ]),
                "utf8",
              ),
            };
          }
          return {
            status: 200,
            headers: { "content-type": "text/plain" },
            body: Buffer.from(VALID_POE2_CODE, "utf8"),
          };
        },
      });

      const resolved = await resolvePoe2BuildSource(
        `https://poe.ninja/poe2/builds/${leagueSlug}/character/TestAcc-1234/Hero`,
        {
          client,
          resolveHost: async () => ["1.1.1.1"],
        },
      );
      assert.ok(resolved.xml.includes("<PathOfBuilding2>"));
      assert.ok(
        requestedUrls.some((u) => u.includes("/api/data/snapshot-versions")),
        "expected snapshot-versions refetch when disk cache cachedAtMs > nowMs",
      );
      assert.ok(
        resolved.downloadUrl?.includes("overview=fresh-snap"),
        `expected fresh-snap overview, got ${resolved.downloadUrl ?? "<undefined>"}`,
      );
      const rewritten: unknown = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      assert.equal(typeof rewritten === "object" && rewritten !== null, true);
      const rewrittenAt =
        typeof rewritten === "object" && rewritten !== null && "cachedAtMs" in rewritten
          ? rewritten.cachedAtMs
          : undefined;
      assert.equal(typeof rewrittenAt === "number" && rewrittenAt <= Date.now(), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
