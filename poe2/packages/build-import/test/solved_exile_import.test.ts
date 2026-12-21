// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import { resolvePoe2BuildSource } from "@pob4agents/build-import";
import { AppError, CrossGameError, xmlToShareCode } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";
import { classifyImportInput, parseShareUrl } from "../src/build_import/classify.js";
import { decodeSolvedExileHtmlBuild } from "../src/build_import/solved_exile.js";
import {
  classifySolvedExileUrl,
  extractSolvedExileSharedBuildJson,
  extractSolvedExileSharedBuildPayload,
} from "../src/build_import/solved_exile_pure.js";

const VALID_POE2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="96" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1">
    <PlayerStat stat="Life" value="2400"/>
    <PlayerStat stat="Mana" value="5800"/>
    <PlayerStat stat="CombinedDPS" value="625000"/>
  </Build>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="9" ascendClassId="2" nodes="1001,1002,1003,1004"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true"><Gem enabled="true" nameSpec="Spark" level="20" quality="20"/></Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE\nMana Staff\nChiming Staff\n+4 to Level of all Spell Skills</Item>
    <ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet>
  </Items>
</PathOfBuilding2>`;

const VALID_POE2_CODE = xmlToShareCode(VALID_POE2_XML);

const POE1_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" className="Witch" ascendClassName="Necromancer" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="3_26" classId="3" ascendClassId="2" nodes="101,102"/>
  </Tree>
</PathOfBuilding>`;

const POE1_CODE = xmlToShareCode(POE1_XML);

const FORBIDDEN_CROSS_GAME_TOKEN_RE =
  /[`'"]pob [a-z]|[`'"]POB_[A-Z]|env\.POB_|\bpob [a-z]|\bPOB_[A-Z]/;

function buildSolvedExileHtml(
  payload: Readonly<Record<string, unknown>>,
  options: {
    readonly assignmentSpacing?: string;
    readonly trailingScript?: string;
    readonly padToBytes?: number;
    readonly preludeMention?: boolean;
  } = {},
): string {
  const spacing = options.assignmentSpacing ?? "=";
  const trailing = options.trailingScript ?? ';var c={"a":"}"};';
  const json = JSON.stringify(payload);
  const prelude =
    options.preludeMention === true
      ? "<!-- reference note: window.__SE_SHARED_BUILD__ is hydrated below -->"
      : "";
  const padSize = Math.max(0, (options.padToBytes ?? 0) - json.length - 512);
  const padding = padSize > 0 ? `<!-- ${"x".repeat(padSize)} -->` : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Solved Exile - Shared Build</title>
  ${prelude}
  <script>window.__SE_SHARED_BUILD__${spacing}${json}${trailing}</script>
</head>
<body>
  <div id="root"></div>
  ${padding}
</body>
</html>`;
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

describe("Solved Exile PoE2 build share import", () => {
  it("classifies and normalizes vanity (/u/<h>/<s>), short (/b/<id>), apex domain, trailing slash, and query URLs", () => {
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      [
        "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
        "zamo/gemlingmanastacker",
        "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
      ],
      ["https://app.solvedexile.com/b/9p9gqfa", "9p9gqfa", "https://app.solvedexile.com/b/9p9gqfa"],
      [
        "https://solvedexile.com/u/zamo/gemlingmanastacker",
        "zamo/gemlingmanastacker",
        "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
      ],
      ["https://solvedexile.com/b/9p9gqfa", "9p9gqfa", "https://app.solvedexile.com/b/9p9gqfa"],
      [
        "https://SOLVEDEXILE.COM/u/zamo/gemlingmanastacker/?creator=foo&tab=skills#tree",
        "zamo/gemlingmanastacker",
        "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
      ],
      [
        "http://APP.SOLVEDEXILE.COM/b/9p9gqfa///?creator=bar",
        "9p9gqfa",
        "https://app.solvedexile.com/b/9p9gqfa",
      ],
      [
        "https://www.solvedexile.com/b/9p9gqfa/",
        "9p9gqfa",
        "https://app.solvedexile.com/b/9p9gqfa",
      ],
    ];

    for (const [rawUrl, expectedId, expectedCanonical] of cases) {
      const classified = classifyImportInput(rawUrl);
      assert.equal(classified.kind, "solvedexile", rawUrl);
      assert.equal(classified.id, expectedId, rawUrl);
      assert.equal(classified.normalized, expectedCanonical, rawUrl);
      assert.equal(classified.downloadUrl, expectedCanonical, rawUrl);

      const parsedShare = parseShareUrl(rawUrl);
      assert.deepEqual(parsedShare, {
        kind: "solvedexile",
        id: expectedId,
        downloadUrl: expectedCanonical,
      });
    }

    // Lookalike non-Solved-Exile hosts must never match.
    assert.equal(classifySolvedExileUrl("https://evilsolvedexile.com/b/9p9gqfa"), null);
    assert.equal(classifySolvedExileUrl("https://solvedexile.com.evil.example/b/9p9gqfa"), null);
    assert.equal(classifyImportInput("https://evilsolvedexile.com/b/9p9gqfa").kind, "https_url");
  });

  it("extracts balanced JSON safely despite same-<script> ;var c={...};, escaped quotes, braces in strings, and </script> text", () => {
    const trickyName = 'Gemling "Mana" {Stacker} \\\\ </script><script>alert(1)</script>';
    const html = buildSolvedExileHtml(
      {
        code: VALID_POE2_CODE,
        gameId: "poe2",
        name: trickyName,
        ref: "u/zamo/gemlingmanastacker",
        ruleset: "poe2-0.5.5",
        updatedAt: "2026-12-08T10:00:00Z",
        extra: { nested: { closingBrace: "}}}", escapedBackslashQuote: '\\\\"' } },
      },
      {
        assignmentSpacing: " = ",
        trailingScript: ';var c={"a":"}","b":"{not-part-of-build}"};window.__OTHER__={"x":1};',
        preludeMention: true,
        padToBytes: 115_000,
      },
    );
    assert.ok(Buffer.byteLength(html, "utf8") >= 111_000);

    const extractedJson = extractSolvedExileSharedBuildJson(html);
    assert.ok(extractedJson !== null);
    assert.equal(extractedJson.includes('var c={"a":"}"'), false);

    const payload = extractSolvedExileSharedBuildPayload(
      html,
      "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
    );
    assert.equal(payload.code, VALID_POE2_CODE);
    assert.equal(payload.gameId, "poe2");
    assert.equal(payload.name, trickyName);
    assert.equal(payload.ref, "u/zamo/gemlingmanastacker");
    assert.equal(payload.ruleset, "poe2-0.5.5");
    assert.equal(payload.updatedAt, "2026-12-08T10:00:00Z");

    const decoded = decodeSolvedExileHtmlBuild(
      html,
      "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
    );
    assert.ok(decoded.xml.includes("<PathOfBuilding2>"));
    assert.equal(decoded.code, VALID_POE2_CODE);
    assert.equal(decoded.metadata.provider, "solvedexile");
    assert.equal(decoded.metadata.name, trickyName);
  });

  it("imports vanity (/u/<h>/<s>), short (/b/<id>), and normalized apex/query URLs via mocked HTTPS transport", async () => {
    const requestedUrls: string[] = [];
    const html = buildSolvedExileHtml(
      {
        code: VALID_POE2_CODE,
        gameId: "poe2",
        name: "Gemling Mana Stacker",
        ref: "9p9gqfa",
        ruleset: "0.5.5",
        updatedAt: "2026-12-08T12:00:00Z",
      },
      { padToBytes: 112_000 },
    );

    const client = createNetHttpClient({
      offline: false,
      transport: async (req) => {
        requestedUrls.push(req.url);
        assert.equal(req.method, "GET");
        assert.equal(
          req.url.includes("/api/"),
          false,
          "must fetch only public share HTML pages and never call private /api/ endpoints",
        );
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: Buffer.from(html, "utf8"),
        };
      },
    });
    const resolveHost = async () => ["93.184.216.34"];

    const vanityRes = await resolvePoe2BuildSource(
      "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
      { client, resolveHost },
    );
    assert.equal(vanityRes.sourceKind, "solvedexile_url");
    assert.equal(vanityRes.downloadUrl, "https://app.solvedexile.com/u/zamo/gemlingmanastacker");
    assert.ok(vanityRes.xml.includes("<PathOfBuilding2>"));
    assert.equal(vanityRes.code, VALID_POE2_CODE);
    assert.equal(vanityRes.summary.name, "Gemling Mana Stacker");

    const shortRes = await resolvePoe2BuildSource("https://app.solvedexile.com/b/9p9gqfa", {
      client,
      resolveHost,
    });
    assert.equal(shortRes.sourceKind, "solvedexile_url");
    assert.equal(shortRes.downloadUrl, "https://app.solvedexile.com/b/9p9gqfa");
    assert.ok(shortRes.xml.includes("<PathOfBuilding2>"));

    const apexVanityRes = await resolvePoe2BuildSource(
      "https://solvedexile.com/u/zamo/gemlingmanastacker/?creator=foo",
      { client, resolveHost },
    );
    assert.equal(
      apexVanityRes.downloadUrl,
      "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
    );

    const apexShortRes = await resolvePoe2BuildSource(
      "http://SOLVEDEXILE.COM/b/9p9gqfa/?creator=bar",
      { client, resolveHost },
    );
    assert.equal(apexShortRes.downloadUrl, "https://app.solvedexile.com/b/9p9gqfa");

    assert.deepEqual(requestedUrls, [
      "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
      "https://app.solvedexile.com/b/9p9gqfa",
      "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
      "https://app.solvedexile.com/b/9p9gqfa",
    ]);
  });

  it("works end-to-end against a real loopback HTTP server via solvedExileBaseUrl", async () => {
    const seenPaths: string[] = [];
    const html = buildSolvedExileHtml({
      code: VALID_POE2_CODE,
      gameId: "poe2",
      name: "Loopback Gemling",
    });

    await withLoopbackServer(
      (req, res) => {
        const urlPath = req.url ?? "";
        seenPaths.push(urlPath);
        if (urlPath === "/b/9p9gqfa") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(html);
          return;
        }
        res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><body>Not found</body></html>");
      },
      async (baseUrl) => {
        const res = await resolvePoe2BuildSource(
          "https://solvedexile.com/b/9p9gqfa/?creator=test",
          {
            solvedExileBaseUrl: baseUrl,
            allowLoopbackForTest: true,
          },
        );
        assert.equal(res.sourceKind, "solvedexile_url");
        assert.ok(res.xml.includes("<PathOfBuilding2>"));
        assert.equal(res.summary.name, "Loopback Gemling");

        await assert.rejects(
          () =>
            resolvePoe2BuildSource("https://app.solvedexile.com/b/missing404", {
              solvedExileBaseUrl: baseUrl,
              allowLoopbackForTest: true,
            }),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-IMPORT-ERROR" &&
            err.details?.reason === "solvedexile_not_found" &&
            err.message.includes("'C'") &&
            err.message.includes("--clipboard"),
        );
      },
    );
    assert.deepEqual(seenPaths, ["/b/9p9gqfa", "/b/missing404"]);
  });

  it("rejects profile pages (/u/<handle>) and invalid Solved Exile paths with 0 HTTP and 0 DNS requests", async () => {
    let transportCalls = 0;
    let dnsCalls = 0;
    const guardClient = createNetHttpClient({
      offline: false,
      transport: async () => {
        transportCalls += 1;
        return { status: 200, headers: {}, body: Buffer.from("") };
      },
    });
    const guardResolveHost = async () => {
      dnsCalls += 1;
      return ["93.184.216.34"];
    };

    const profileUrls = [
      "https://app.solvedexile.com/u/zamo",
      "https://app.solvedexile.com/u/zamo/",
      "https://solvedexile.com/u/zamo",
      "https://solvedexile.com/u/zamo/?creator=foo",
    ];
    for (const url of profileUrls) {
      const classified = classifyImportInput(url);
      assert.equal(classified.kind, "solvedexile", url);
      assert.equal(classified.downloadUrl, undefined, url);

      await assert.rejects(
        () => resolvePoe2BuildSource(url, { client: guardClient, resolveHost: guardResolveHost }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.details?.reason === "solvedexile_profile_page_unsupported" &&
          err.message.includes("/u/<handle>/<slug>") &&
          err.message.includes("/b/<id>"),
        url,
      );
    }

    const otherInvalidUrls = [
      "https://app.solvedexile.com/",
      "https://solvedexile.com/",
      "https://app.solvedexile.com/b",
      "https://app.solvedexile.com/b/",
      "https://app.solvedexile.com/u",
      "https://app.solvedexile.com/u/zamo/build/extra",
      "https://app.solvedexile.com/b/9p9gqfa/extra",
      "https://app.solvedexile.com/api/builds/9p9gqfa",
      "https://user:pass@app.solvedexile.com/b/9p9gqfa",
      "https://app.solvedexile.com:8443/b/9p9gqfa",
      "ftp://app.solvedexile.com/b/9p9gqfa",
      "https://app.solvedexile.com/u/zamo/%2e%2e",
      "https://app.solvedexile.com/b/%2e%2e",
      "https://app.solvedexile.com/b/foo%2fbar",
      "https://app.solvedexile.com/b/foo%5cbar",
      "https://app.solvedexile.com/b/bad%ZZid",
      "https://app.solvedexile.com//b/9p9gqfa",
      "https://app.solvedexile.com/u//gemlingmanastacker",
      "https://app.solvedexile.com/poe2/b/9p9gqfa",
    ];
    for (const url of otherInvalidUrls) {
      await assert.rejects(
        () => resolvePoe2BuildSource(url, { client: guardClient, resolveHost: guardResolveHost }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.details?.reason === "solvedexile_unsupported_url" &&
          err.message.includes("/u/<handle>/<slug>") &&
          err.message.includes("/b/<id>") &&
          err.message.includes("Share"),
        url,
      );
    }

    assert.equal(transportCalls, 0);
    assert.equal(dnsCalls, 0);
  });

  it("degrades gracefully with press-'C' and --clipboard guidance when 200 SPA shell lacks __SE_SHARED_BUILD__ or code", async () => {
    const resolveHost = async () => ["93.184.216.34"];

    const spaShellHtml =
      '<!doctype html><html><head><title>Solved Exile</title><script>var c={};</script></head><body><div id="root"></div></body></html>';
    const missingCodeHtml = buildSolvedExileHtml({ gameId: "poe2", name: "Empty Build" });
    const invalidJsonHtml =
      "<!doctype html><html><head><script>window.__SE_SHARED_BUILD__={not valid json};var c={};</script></head></html>";
    const corruptedCodeHtml = buildSolvedExileHtml({
      gameId: "poe2",
      code: "not_a_real_zlib_pob_share_code_12345",
    });

    const cases: ReadonlyArray<readonly [string, string]> = [
      [spaShellHtml, "solvedexile_payload_missing"],
      [missingCodeHtml, "solvedexile_missing_code"],
      [invalidJsonHtml, "solvedexile_payload_invalid_json"],
      [corruptedCodeHtml, "solvedexile_invalid_code"],
    ];

    for (const [bodyHtml, expectedReason] of cases) {
      const client = createNetHttpClient({
        offline: false,
        transport: async () => ({
          status: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from(bodyHtml, "utf8"),
        }),
      });

      await assert.rejects(
        () =>
          resolvePoe2BuildSource("https://app.solvedexile.com/b/private123", {
            client,
            resolveHost,
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.details?.reason === expectedReason &&
          err.message.includes("'C'") &&
          err.message.includes("--clipboard") &&
          err.hint?.includes("--clipboard") === true,
        expectedReason,
      );
    }
  });

  it("blocks PoE1 gameId and PoE1 XML with #TG-TS6 CrossGameError and zero forbidden cross-game strings", async () => {
    const resolveHost = async () => ["93.184.216.34"];

    const poe1GameIdHtml = buildSolvedExileHtml({
      gameId: "poe1",
      code: POE1_CODE,
      name: "PoE1 Necromancer",
    });
    const poe1MixedCaseGameIdHtml = buildSolvedExileHtml({
      gameId: "PoE1",
      code: VALID_POE2_CODE,
      name: "Mixed Case PoE1 Build",
    });
    const poe1XmlWithPoe2GameIdHtml = buildSolvedExileHtml({
      gameId: "poe2",
      code: POE1_CODE,
      name: "Mislabeled PoE1 Build",
    });
    const poe1XmlMissingGameIdHtml = buildSolvedExileHtml({
      code: POE1_CODE,
      name: "No GameId PoE1 Build",
    });

    for (const [label, bodyHtml] of [
      ["gameId=poe1", poe1GameIdHtml],
      ["gameId=PoE1 (mixed case)", poe1MixedCaseGameIdHtml],
      ["PoE1 XML under gameId=poe2", poe1XmlWithPoe2GameIdHtml],
      ["PoE1 XML with missing gameId", poe1XmlMissingGameIdHtml],
    ] as const) {
      const client = createNetHttpClient({
        offline: false,
        transport: async () => ({
          status: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from(bodyHtml, "utf8"),
        }),
      });

      let caught: unknown;
      try {
        await resolvePoe2BuildSource("https://app.solvedexile.com/b/poe1build", {
          client,
          resolveHost,
        });
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof CrossGameError, `${label}: expected CrossGameError`);
      assert.equal(caught.code, "POE2-CROSS-GAME-BLOCK", label);
      assert.equal(caught.category, "CrossGameBlock", label);
      assert.equal(caught.exitCode, 1, label);
      assert.equal(caught.details?.detectedGame, "poe1", label);
      assert.equal(caught.equivalentCommand, undefined, label);

      const serialized = JSON.stringify(caught.toCliErrorEnvelope());
      assert.equal(
        FORBIDDEN_CROSS_GAME_TOKEN_RE.test(serialized),
        false,
        `${label}: must never mention forbidden PoE1 CLI/env tokens: ${serialized}`,
      );
    }

    // Non-poe1 / non-poe2 gameId fails with ImportError.
    const unknownGameHtml = buildSolvedExileHtml({
      gameId: "other_game",
      code: VALID_POE2_CODE,
    });
    assert.throws(
      () =>
        extractSolvedExileSharedBuildPayload(
          unknownGameHtml,
          "https://app.solvedexile.com/b/other1",
        ),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.details?.reason === "solvedexile_unsupported_game",
    );

    // Non-<PathOfBuilding2> XML root fails with solvedexile_invalid_xml_root.
    const invalidRootCode = xmlToShareCode(
      '<?xml version="1.0" encoding="UTF-8"?><OtherRoot><PathOfBuilding2/></OtherRoot>',
    );
    const invalidRootHtml = buildSolvedExileHtml({
      gameId: "poe2",
      code: invalidRootCode,
    });
    assert.throws(
      () => decodeSolvedExileHtmlBuild(invalidRootHtml, "https://app.solvedexile.com/b/badroot"),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.details?.reason === "solvedexile_invalid_xml_root" &&
        err.message.includes("--clipboard"),
    );
  });

  it("ignores decoy HTML comments, <meta> attributes, and preceding null/broken <script> blocks before real payload", () => {
    const realJson = JSON.stringify({
      code: VALID_POE2_CODE,
      gameId: "poe2",
      name: "Real Build After Decoys",
    });
    const decoyHtml = `<!doctype html>
<html>
<head>
  <!-- window.__SE_SHARED_BUILD__={broken -->
  <meta name="description" content='window.__SE_SHARED_BUILD__={demo}'>
  <script>window.__SE_SHARED_BUILD__ = null;</script>
  <script>window.__SE_SHARED_BUILD__={broken_unclosed;</script>
  <script>window.__SE_SHARED_BUILD__={not_valid_json};</script>
  <script>window.__SE_SHARED_BUILD__=${realJson};var c="</script>";</script>
</head>
<body>
  <p>window.__SE_SHARED_BUILD__={"code":"body_decoy"}</p>
</body>
</html>`;

    const extracted = extractSolvedExileSharedBuildJson(decoyHtml);
    assert.equal(extracted, realJson);
    const decoded = decodeSolvedExileHtmlBuild(
      decoyHtml,
      "https://app.solvedexile.com/b/afterdecoy",
    );
    assert.ok(decoded.xml.includes("<PathOfBuilding2>"));
    assert.equal(decoded.metadata.name, "Real Build After Decoys");

    // Fallback linear pass handles a JS regex literal containing a bare quote (`/"/`) in the same <script>,
    // and live PoE2 payloads carrying legacy `ruleset: "poe1"` are accepted because only `gameId` gates.
    const regexQuotePayload = JSON.stringify({
      code: VALID_POE2_CODE,
      gameId: "poe2",
      ruleset: "poe1",
      name: "Regex Quote Fallback Build",
    });
    const regexQuoteHtml = `<!doctype html>
<html>
<head>
  <!-- window.__SE_SHARED_BUILD__={comment_decoy -->
  <meta name="og:title" content='window.__SE_SHARED_BUILD__={meta_decoy}'>
  <script>var re=/"/;window.__SE_SHARED_BUILD__=${regexQuotePayload};var c={"a":"}"};</script>
</head>
</html>`;
    assert.equal(extractSolvedExileSharedBuildJson(regexQuoteHtml), regexQuotePayload);
    const decodedFallback = decodeSolvedExileHtmlBuild(
      regexQuoteHtml,
      "https://app.solvedexile.com/b/regexquote",
    );
    assert.ok(decodedFallback.xml.includes("<PathOfBuilding2>"));
    assert.equal(decodedFallback.metadata.name, "Regex Quote Fallback Build");
    assert.equal(decodedFallback.metadata.ruleset, "poe1");
  });

  it("enforces 4 MiB HTML size cap, maps 403/429/503/cf-mitigated to fetch_blocked, and maps 500 to http_error", async () => {
    const resolveHost = async () => ["93.184.216.34"];

    // 1. > 4 MiB HTML rejected via textFetcher and via loopback HTTP server
    const oversizedHtml = `<!doctype html><html><body>${"A".repeat(4 * 1024 * 1024 + 1024)}</body></html>`;
    await assert.rejects(
      () =>
        resolvePoe2BuildSource("https://app.solvedexile.com/b/huge1", {
          resolveHost,
          textFetcher: async () => oversizedHtml,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-ZIP-BOMB",
    );

    await withLoopbackServer(
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(oversizedHtml);
      },
      async (baseUrl) => {
        await assert.rejects(
          () =>
            resolvePoe2BuildSource("https://app.solvedexile.com/b/huge2", {
              solvedExileBaseUrl: baseUrl,
              allowLoopbackForTest: true,
            }),
          (err: unknown) => err instanceof AppError,
        );
      },
    );

    // 2. 403, 429, 503, and cf-mitigated -> solvedexile_fetch_blocked
    const blockedCases: ReadonlyArray<readonly [string, number, Readonly<Record<string, string>>]> =
      [
        ["HTTP 403", 403, {}],
        ["HTTP 429", 429, {}],
        ["HTTP 503", 503, {}],
        ["cf-mitigated", 200, { "cf-mitigated": "challenge" }],
      ];
    for (const [label, status, headers] of blockedCases) {
      const client = createNetHttpClient({
        offline: false,
        transport: async () => ({ status, headers, body: Buffer.from("blocked") }),
      });
      await assert.rejects(
        () =>
          resolvePoe2BuildSource("https://app.solvedexile.com/b/blocked1", {
            client,
            resolveHost,
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.details?.reason === "solvedexile_fetch_blocked" &&
          err.message.includes("[POE2-FETCH-BLOCKED]") &&
          err.message.includes("'C'") &&
          err.message.includes("--clipboard"),
        label,
      );
    }

    // 3. HTTP 500 -> solvedexile_http_error
    const err500Client = createNetHttpClient({
      offline: false,
      transport: async () => ({ status: 500, headers: {}, body: Buffer.from("boom") }),
    });
    await assert.rejects(
      () =>
        resolvePoe2BuildSource("https://app.solvedexile.com/b/err500", {
          client: err500Client,
          resolveHost,
        }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.details?.reason === "solvedexile_http_error" &&
        err.details?.status === 500 &&
        err.message.includes("--clipboard"),
    );
  });

  it("blocks 302 redirects to private IPs, external domains, or /api/ with 0 target requests while allowing valid same-site redirects", async () => {
    const resolveHost = async () => ["93.184.216.34"];

    const disallowedRedirects: ReadonlyArray<readonly [string, string]> = [
      ["private IPv4", "http://127.0.0.1/secret"],
      ["cloud metadata IP", "https://169.254.169.254/latest/meta-data/"],
      ["off-domain host", "https://evil.example/b/fake"],
      ["disallowed /api/ path", "/api/builds/9p9gqfa"],
      ["disallowed profile page", "https://app.solvedexile.com/u/zamo"],
    ];

    for (const [label, location] of disallowedRedirects) {
      const seenUrls: string[] = [];
      const client = createNetHttpClient({
        offline: false,
        transport: async (req) => {
          seenUrls.push(req.url);
          if (seenUrls.length === 1) {
            return { status: 302, headers: { location }, body: Buffer.alloc(0) };
          }
          throw new Error(`Unexpected second request to disallowed redirect target: ${req.url}`);
        },
      });

      await assert.rejects(
        () =>
          resolvePoe2BuildSource("https://app.solvedexile.com/b/9p9gqfa", {
            client,
            resolveHost,
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.details?.reason === "solvedexile_redirect_blocked" &&
          err.message.includes("--clipboard"),
        label,
      );
      assert.equal(
        seenUrls.length,
        1,
        `${label}: must issue 0 requests to rejected redirect target`,
      );
    }

    // Valid same-site redirect (/b/9p9gqfa -> /u/zamo/gemlingmanastacker) succeeds.
    const validHtml = buildSolvedExileHtml({
      code: VALID_POE2_CODE,
      gameId: "poe2",
      name: "Redirected Build",
    });
    const seenValid: string[] = [];
    const validRedirectClient = createNetHttpClient({
      offline: false,
      transport: async (req) => {
        seenValid.push(req.url);
        if (seenValid.length === 1) {
          return {
            status: 302,
            headers: { location: "https://app.solvedexile.com/u/zamo/gemlingmanastacker" },
            body: Buffer.alloc(0),
          };
        }
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from(validHtml, "utf8"),
        };
      },
    });
    const okRedirect = await resolvePoe2BuildSource("https://app.solvedexile.com/b/9p9gqfa", {
      client: validRedirectClient,
      resolveHost,
    });
    assert.ok(okRedirect.xml.includes("<PathOfBuilding2>"));
    assert.equal(okRedirect.summary.name, "Redirected Build");
    assert.deepEqual(seenValid, [
      "https://app.solvedexile.com/b/9p9gqfa",
      "https://app.solvedexile.com/u/zamo/gemlingmanastacker",
    ]);
  });

  it("blocks Solved Exile network fetches in --offline / POB2_OFFLINE=1 mode with 0 HTTP and 0 DNS calls", async () => {
    let transportCalls = 0;
    let dnsCalls = 0;
    const guardClient = createNetHttpClient({
      offline: false,
      transport: async () => {
        transportCalls += 1;
        return { status: 200, headers: {}, body: Buffer.from("") };
      },
    });
    const guardResolveHost = async () => {
      dnsCalls += 1;
      return ["93.184.216.34"];
    };

    await assert.rejects(
      () =>
        resolvePoe2BuildSource("https://app.solvedexile.com/b/9p9gqfa", {
          offline: true,
          client: guardClient,
          resolveHost: guardResolveHost,
        }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-OFFLINE-BLOCKED" &&
        err.category === "OfflineBlocked",
    );

    await assert.rejects(
      () =>
        resolvePoe2BuildSource("https://solvedexile.com/u/zamo/gemlingmanastacker", {
          env: { POB2_OFFLINE: "1" },
          resolveHost: guardResolveHost,
        }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-OFFLINE-BLOCKED" &&
        err.category === "OfflineBlocked",
    );

    assert.equal(transportCalls, 0);
    assert.equal(dnsCalls, 0);
  });
});
