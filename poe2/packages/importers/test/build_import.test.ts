// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { AppError, xmlToShareCode } from "@pob4agents/core";
import {
  applyPostLoadFixups,
  checkPublicHttpsUrl,
  createNetHttpClient,
  fetchPublicHttps,
  fetchWeGameShare,
  importLocalPob2Build,
  isPublicIpAddress,
  parseBuildMetaFromXml,
  resolvePoe2BuildSource,
  scanLocalPob2Builds,
} from "@pob4agents/importers";
import {
  classifyImportInput,
  convertWeGameBundleToPob2Xml,
  decodeBuildPayloadPure,
  decodeXmlEntities,
  extractActiveSpecNodeIds,
  sanitizeWeGameResponses,
  scanResOverrideLinesInItems,
  stripBondedLinesFromItemRaw,
  WeGameTranslator,
} from "@pob4agents/importers/pure";

const VALID_POE2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_4" classId="4" ascendClassId="1" nodes="101,102,103"/>
  </Tree>
</PathOfBuilding2>`;

const POE1_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" className="Witch" ascendClassName="Necromancer"/>
</PathOfBuilding>`;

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

describe("@pob4agents/importers build importers, SSRF guard, WeGame, res_override, #32 Builds/*.xml", () => {
  it("decodes PoB2 share codes & XML while hard-blocking PoE1 <PathOfBuilding> with POE2-CROSS-GAME-BLOCK", () => {
    const code = xmlToShareCode(VALID_POE2_XML);
    const decoded = decodeBuildPayloadPure(code, "pob_code");
    assert.ok(decoded.xml.includes("<PathOfBuilding2>"));

    const poe1Code = xmlToShareCode(POE1_XML);
    for (const bad of [POE1_XML, poe1Code]) {
      assert.throws(
        () => decodeBuildPayloadPure(bad, "inline"),
        (err: unknown) =>
          err instanceof AppError && err.code === "POE2-CROSS-GAME-BLOCK" && err.exitCode === 1,
      );
    }
  });

  it("blocks private/link-local/loopback/credential SSRF URLs and supports explicit loopback test override", async () => {
    const blockedUrls = [
      "http://pobb.in/test123",
      "https://127.0.0.1/secret",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.1/internal",
      "https://[::ffff:127.0.0.1]/secret",
      "https://[::127.0.0.1]/secret",
      "https://[::ffff:0:127.0.0.1]/secret",
      "https://[0000:0000:0000:0000:0000:ffff:7f00:1]/secret",
      "https://[2002:7f00:0001::]/secret",
      "https://[2001:0000:4136:e378::1]/secret",
      "https://198.18.0.1/secret",
      "https://0x7f000001/secret",
      "https://localhost/secret",
      "https://user:pass@pobb.in/secret",
    ];
    for (const url of blockedUrls) {
      await assert.rejects(
        () => checkPublicHttpsUrl(url),
        (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
        `Expected SSRF rejection for ${url}`,
      );
    }

    for (const badIp of [
      "::127.0.0.1",
      "::7f00:1",
      "::ffff:0:127.0.0.1",
      "0000:0000:0000:0000:0000:ffff:7f00:1",
      "2002:7f00:0001::",
      "2001:0000:4136:e378::1",
      "198.18.0.1",
    ]) {
      assert.equal(isPublicIpAddress(badIp), false, `Expected blocked IP: ${badIp}`);
    }

    // DNS pinning eliminates DNS rebinding TOCTOU: resolveHost is called once and lookup is pinned.
    let dnsCalls = 0;
    let capturedLookupPresent = false;
    const pinnedClient = createNetHttpClient({
      transport: async (req) => {
        capturedLookupPresent = typeof req.lookup === "function";
        return { status: 200, headers: {}, body: Buffer.from("ok") };
      },
    });
    const pinnedRes = await fetchPublicHttps(pinnedClient, "https://pobb.in/demo", {
      resolveHost: async () => {
        dnsCalls += 1;
        return ["93.184.216.34"];
      },
    });
    assert.equal(pinnedRes.status, 200);
    assert.equal(dnsCalls, 1);
    assert.equal(capturedLookupPresent, true);

    // Gzip zip-bomb decompression is capped by maxBytes (prevents OOM).
    const bombPayload = zlib.gzipSync(Buffer.alloc(256 * 1024, 0x41));
    assert.ok(bombPayload.byteLength < 4096);
    await withLoopbackServer(
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/plain", "Content-Encoding": "gzip" });
        res.end(bombPayload);
      },
      async (baseUrl) => {
        const client = createNetHttpClient({});
        await assert.rejects(
          () => client.request({ method: "GET", url: `${baseUrl}/bomb`, maxBytes: 16 * 1024 }),
          (err: unknown) => err instanceof AppError,
        );
      },
    );

    const shareCode = xmlToShareCode(VALID_POE2_XML);
    await withLoopbackServer(
      (req, res) => {
        if (req.url === "/ok-raw") {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end(shareCode);
          return;
        }
        res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
      },
      async (baseUrl) => {
        const resolved = await resolvePoe2BuildSource(`${baseUrl}/ok-raw`, {
          allowLoopbackForTest: true,
        });
        assert.ok(resolved.xml.includes("<PathOfBuilding2>"));

        await assert.rejects(
          () => resolvePoe2BuildSource(`${baseUrl}/redirect`, { allowLoopbackForTest: true }),
          (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
        );
      },
    );
  });

  it("imports CN WeGame zero-auth 5-endpoint share links, strips PII, preserves quest_stats, and warns on Spirit", async () => {
    const okResult = { error_code: 0, error_message: "" };
    const wegamePayloads: Record<string, unknown> = {
      GetRoleInfo: {
        result: okResult,
        role: {
          openid: "SECRET_OPENID_999",
          account_name: "SecretAccount",
          role_id: "987654321",
          nick_name: "PrivateNick",
          share_code: "SHARE_SECRET_1234567890",
          level: 94,
          class_name: "狱火师",
        },
      },
      GetEquipments: {
        result: okResult,
        equipments: [
          {
            inventoryId: "BodyArmour",
            frameType: 2,
            name: "测试法袍",
            baseType: "束缚法衣",
            typeLine: "束缚法衣",
            ilvl: 82,
            explicitMods: ["+100 最大生命", "羁绊：+15% 火焰抗性"],
            properties: [{ name: "品质", values: [["+20%", 1]] }],
          },
          {
            inventoryId: "Ring",
            frameType: 2,
            name: "测试戒指",
            baseType: "紫晶戒指",
            typeLine: "紫晶戒指",
            ilvl: 82,
            properties: [{ name: "品质 (生命)", values: [["+20%", 1]] }],
            explicitMods: ["+60 最大生命"],
          },
        ],
      },
      GetTalentTree: {
        result: okResult,
        talent_tree: {
          hashes: [101, 202, 303],
          specialisations: {},
          skill_overrides: {},
          quest_stats: ["+10% 冰霜抗性", "毁面首领：已击败 3/3"],
        },
      },
      GetJewels: {
        result: okResult,
        jewel_data: JSON.stringify([
          {
            x: 0,
            frameType: 2,
            name: "测试珠宝",
            baseType: "Metadata/Items/Jewels/JewelInt",
            typeLine: "Metadata/Items/Jewels/JewelInt",
            explicitMods: ["+12% 最大能量护盾"],
          },
        ]),
      },
      GetSkills: {
        result: okResult,
        skills: [
          {
            baseType: "电球",
            typeLine: "电球",
            support: false,
            properties: [
              { name: "等级", values: [["20", 0]] },
              { name: "品质", values: [["+20%", 1]] },
            ],
            socketedItems: [],
          },
        ],
      },
    };

    const seenCookies: Array<string | undefined> = [];
    await withLoopbackServer(
      (req, res) => {
        seenCookies.push(req.headers.cookie);
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const urlPath = req.url ?? "";
          const method = Object.keys(wegamePayloads).find((m) => urlPath.endsWith(`/${m}`));
          if (method === undefined) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(wegamePayloads[method]));
        });
      },
      async (baseUrl) => {
        // PoE1 WeGame URL must be blocked
        await assert.rejects(
          () =>
            fetchWeGameShare(
              "https://www.wegame.com.cn/helper/poe/#/share/test_poe1_share_code_1234",
              {
                apiBaseUrl: baseUrl,
                allowLoopbackForTest: true,
              },
            ),
          (err: unknown) => err instanceof AppError && err.code === "POE2-CROSS-GAME-BLOCK",
        );

        const shareUrl = "https://www.wegame.com.cn/helper/poe2/#/share/AbCdEfGhIjKlMnOpQrSt1234";
        const bundle = await fetchWeGameShare(shareUrl, {
          apiBaseUrl: baseUrl,
          allowLoopbackForTest: true,
        });

        // Zero cookies sent on zero-auth WeGame requests
        assert.ok(seenCookies.every((c) => c === undefined));

        const translator = new WeGameTranslator({
          gems: [
            {
              name: "Spark",
              zhCn: "电球",
              skillId: "SparkPlayer",
              gemId: "Metadata/Gems/Spark",
              variantId: "Spark",
              isSupport: false,
              isItemGranted: false,
            },
          ],
        });
        const converted = convertWeGameBundleToPob2Xml(bundle, { translator });

        // Zero PII leaked into bundle or XML
        const serialized = JSON.stringify({ bundle, converted });
        for (const pii of ["SECRET_OPENID_999", "SecretAccount", "987654321", "PrivateNick"]) {
          assert.ok(!serialized.includes(pii), `PII '${pii}' leaked into WeGame output!`);
        }

        // Valid <PathOfBuilding2> XML, quest_stats preserved (excluding 毁面首领 counter), Spirit warning present
        assert.ok(converted.xml.includes("<PathOfBuilding2>"));
        assert.ok(!converted.xml.includes("毁面首领"));
        assert.ok(converted.warnings.some((w) => w.toLowerCase().includes("spirit")));
        assert.ok(!converted.xml.includes("Bonded:"));

        // Direct sanitize all-or-nothing check: missing endpoints fail completely
        assert.throws(
          () =>
            sanitizeWeGameResponses({
              GetRoleInfo: wegamePayloads.GetRoleInfo,
              GetEquipments: wegamePayloads.GetEquipments,
            }),
          (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
        );
      },
    );
  });

  it("handles asymmetric res_override + non-Shaman bonded stripping + post_load_fixups", async () => {
    const negItem = `Rarity: UNIQUE
Veil of the Night
Greathelm
Variant: Pre 0.2.0
Variant: Current
Selected Variant: 2
{variant:1}Fire Resistance is -50%
{variant:2}Fire Resistance is -20%
Bonded: +10% to Fire Resistance`;

    const posItem = `Rarity: UNIQUE
Positive Test Helm
Greathelm
Fire Resistance is +30%`;

    const scan = scanResOverrideLinesInItems([
      { slotName: "Helmet", itemName: "Veil of the Night", rawText: negItem },
      { slotName: "Body Armour", itemName: "Positive Test Helm", rawText: posItem },
    ]);
    // Asymmetric rule: negative `-20%` is `override` in PoB2; positive `+30%` is `ignored` (+0%)!
    const negMatch = scan.matches.find((m) => m.value === -20);
    const posMatch = scan.matches.find((m) => m.value === 30);
    assert.equal(negMatch?.poB2Effect, "override");
    assert.equal(posMatch?.poB2Effect, "ignored");
    assert.ok(scan.warnings.length >= 1);

    const stripped = stripBondedLinesFromItemRaw(negItem);
    assert.equal(stripped.removed.length, 1);
    assert.ok(!stripped.cleaned.includes("Bonded:"));

    const mockWorker = {
      async call(method: string): Promise<Record<string, unknown>> {
        if (method === "get_build_info") {
          return { ascendClassName: "Infernalist" };
        }
        if (method === "get_config") {
          return { inputs: { customMods: "" }, placeholder: {} };
        }
        if (method === "get_items") {
          return { items: [{ slot: "Helmet", name: "Veil of the Night", raw: negItem }] };
        }
        if (method === "get_notes") {
          return { text: "^xFF0000Colored Note" };
        }
        return { ok: true };
      },
    };
    const fixupRes = await applyPostLoadFixups(mockWorker, { autoFix: true });
    assert.equal(fixupRes.notes.text, "Colored Note");
    assert.equal(fixupRes.notes.hasNotes, true);
  });

  it("scans and imports #32 local Desktop PoB2 Builds/*.xml with zero OAuth while blocking PoE1 XML", () => {
    const tmp = makeTempDir("pob2-local-builds-");
    try {
      const nested = path.join(tmp, "Leagues", "0.5.5");
      fs.mkdirSync(nested, { recursive: true });
      const goodPath = path.join(nested, "infernalist_minion.xml");
      const poe1Path = path.join(tmp, "old_poe1_build.xml");
      fs.writeFileSync(goodPath, VALID_POE2_XML, "utf8");
      fs.writeFileSync(poe1Path, POE1_XML, "utf8");

      const scan = scanLocalPob2Builds({ buildsDirs: [tmp] });
      assert.equal(scan.builds.length, 1);
      assert.equal(scan.skippedPoe1Count, 1);
      assert.equal(scan.builds[0]?.className, "Witch");
      assert.equal(scan.builds[0]?.ascendClassName, "Infernalist");
      assert.equal(scan.builds[0]?.level, 92);

      const imported = importLocalPob2Build(goodPath);
      assert.ok(imported.xml.includes("<PathOfBuilding2>"));
      assert.equal(imported.entry.name, "infernalist_minion");

      assert.throws(
        () => importLocalPob2Build(poe1Path),
        (err: unknown) =>
          err instanceof AppError && err.code === "POE2-CROSS-GAME-BLOCK" && err.exitCode === 1,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("picks the active spec by position among all specs, as PoB does", () => {
    const xml = (active: string) =>
      `<PathOfBuilding2><Tree activeSpec="${active}"><Spec title="empty"/>` +
      `<Spec nodes="30,10,20"><WeaponSet1 nodes="99"/></Spec><Spec nodes="5"/></Tree></PathOfBuilding2>`;
    // A spec without nodes= still counts towards activeSpec.
    assert.deepEqual(extractActiveSpecNodeIds(xml("2")), [10, 20, 30]);
    assert.deepEqual(extractActiveSpecNodeIds(xml("3")), [5]);
    // The active spec being empty never borrows another spec's nodes.
    assert.deepEqual(extractActiveSpecNodeIds(xml("1")), []);
    assert.deepEqual(extractActiveSpecNodeIds(xml("9")), []);
    assert.deepEqual(extractActiveSpecNodeIds(xml(" 3 ")), [5]);
    // A commented-out spec inside the tree does not count towards activeSpec.
    const commented = xml("2").replace("<Spec title", '<!-- <Spec nodes="7"/> --><Spec title');
    assert.deepEqual(extractActiveSpecNodeIds(commented), [10, 20, 30]);
    // An empty tree has no active nodes, even with a spec elsewhere.
    assert.deepEqual(
      extractActiveSpecNodeIds('<B><Tree activeSpec="1"/><Spec nodes="1"/></B>'),
      [],
    );
    // A file cut off inside the tree still yields the first spec's nodes.
    assert.deepEqual(
      extractActiveSpecNodeIds('<B><Tree activeSpec="1"><Spec nodes="4,2"/>'),
      [2, 4],
    );
  });

  it("treats an Object.prototype name as an unknown pob2:// site", () => {
    for (const site of ["constructor", "__proto__", "toString"]) {
      assert.equal(classifyImportInput(`pob2://${site}/abc`).kind, "unknown", site);
    }
  });

  it("decodes XML character references and leaves impossible ones as written", () => {
    assert.equal(decodeXmlEntities("&#65;&#x1F600;&amp;lt;&quot;"), 'A\u{1F600}&lt;"');
    for (const bad of ["&#99999999;", "&#x110000;", "&#0;", "&#1;", "&#xD800;", "&#xFFFE;"]) {
      assert.equal(decodeXmlEntities(`x${bad}y`), `x${bad}y`, bad);
    }
    assert.equal(decodeXmlEntities("&#9;&#10;&#13;&#xFFFD;&#x10FFFF;"), "\t\n\r\uFFFD\u{10FFFF}");
    const meta = parseBuildMetaFromXml(
      '<PathOfBuilding2><Build className="Witch&#99999999;" level="90"/></PathOfBuilding2>',
    );
    assert.equal(meta.className, "Witch&#99999999;");
  });
});
