// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  AppError,
  applyTextOutputValve,
  checkInlineInputGuard,
  countCodepoints,
  EXIT_CODES,
  encodeBase64Url,
  foldHan,
  foldSearchText,
  MAX_INLINE_INPUT_CHARS,
  normalizeClipboardModLine,
  OUTPUT_HIGH_WATER_CHARS,
  redactJsonValue,
  redactSecrets,
  redactUrlCredentials,
  shareCodeToXml,
  sliceCodepoints,
  stripLocalModPrefixes,
  xmlToShareCode,
} from "@pob4agents/core";

describe("@pob4agents/core foundation (han_fold, share_codec, token-guard)", () => {
  it("folds Traditional Chinese and normalizes Tencent CN / TW local mod prefixes (#34-B2)", () => {
    assert.equal(foldHan("驅靈儀式石板"), "驱灵仪式石板");
    assert.equal(foldHan("鍊金石與工藝檯"), "链金石与工艺台");
    assert.equal(foldSearchText("Éxpert — 驅靈儀式石板"), "expert - 驱灵仪式石板");
    assert.equal(stripLocalModPrefixes("该装备的物理伤害提高 145%"), "物理伤害提高 145%");
    assert.equal(stripLocalModPrefixes("此物品的能量护盾提高 80%"), "能量护盾提高 80%");
    assert.equal(stripLocalModPrefixes("該裝備的物理傷害提高 145%"), "物理傷害提高 145%");
    assert.equal(
      normalizeClipboardModLine("^xFFFFFF該裝備的物理傷害提高 145％", { foldToSimplified: true }),
      "物理伤害提高 145%",
    );
  });

  it("round-trips PoB2 XML share codes in pure TypeScript, decodes the C15 PoE1 code and blocks C16 zip bombs", () => {
    const xml =
      '<PathOfBuilding2><Build level="92" className="Mercenary" ascendClassName="Gemling Legionnaire"/><Notes>中文测试: 驱灵仪式石板 &amp; 偏转值</Notes></PathOfBuilding2>';
    const code = xmlToShareCode(xml);
    assert.ok(!code.includes("+") && !code.includes("/"));
    const decoded = shareCodeToXml(code);
    assert.equal(decoded, xml);

    // Real C15 PoE1 zlib share code from tools/golden-parity/fixtures/workloads/chaos_payloads.json
    const c15Code =
      "eNqzCUgsyfBPcyrNzEnJzEu3swGzFHJSy1JzbJUsTZUUknMSi4v9EnNTbZXCM0uSM5T07Wz00XQBAFgaF_s=";
    const c15Xml = shareCodeToXml(c15Code);
    assert.ok(c15Xml.includes("<PathOfBuilding>"));

    // Real C16 2 MiB streaming zlib bomb from chaos_payloads.json
    const c16Code = `eNrtwTEBAAAAwqBK65_OGD5AAQ${"A".repeat(2644)}HwNk8xaAQ==`;
    assert.throws(
      () => shareCodeToXml(c16Code, { maxBytes: 1_048_576 }),
      (caught: unknown) => {
        assert.ok(caught instanceof AppError);
        assert.equal(caught.code, "POE2-ZIP-BOMB");
        assert.equal(caught.exitCode, EXIT_CODES.INVALID_ARGS);
        return true;
      },
    );
  });

  it("enforces #TG-TS1 inline input guard with zero input echo", () => {
    assert.doesNotThrow(() => checkInlineInputGuard("-"));
    assert.doesNotThrow(() => checkInlineInputGuard(`@${"a".repeat(5000)}`));
    assert.doesNotThrow(() => checkInlineInputGuard(`https://pobb.in/${"a".repeat(5000)}`));
    assert.doesNotThrow(() => checkInlineInputGuard("x".repeat(MAX_INLINE_INPUT_CHARS)));

    const sentinel = "SECRET_BUILD_PAYLOAD_TOKEN_987654321";
    const oversized = `${sentinel}${"A".repeat(MAX_INLINE_INPUT_CHARS)}`;
    assert.throws(
      () => checkInlineInputGuard(oversized),
      (caught: unknown) => {
        assert.ok(caught instanceof AppError);
        assert.equal(caught.code, "POE2-INPUT-TOO-LARGE");
        assert.equal(caught.exitCode, EXIT_CODES.INVALID_ARGS);
        assert.equal(caught.message.includes(sentinel), false);
        assert.equal(JSON.stringify(caught.toCliErrorEnvelope()).includes(sentinel), false);
        return true;
      },
    );
  });

  it("enforces #TG-TS2 safe credential redaction without bare new URL() crashes on malformed ports", () => {
    const badPort1 = "http://user:secret@127.0.0.1:notaport/api";
    const badPort2 = "http://user:secret@127.0.0.1:99999/trade2";
    assert.equal(redactUrlCredentials(badPort1), "http://***@127.0.0.1:notaport/api");
    assert.equal(redactUrlCredentials(badPort2), "http://***@127.0.0.1:99999/trade2");
    assert.equal(
      redactUrlCredentials("https://user:p@ss@pathofexile.com/passive-skill-tree/3.25.0/AAAABg=="),
      "https://***@pathofexile.com/passive-skill-tree/3.25.0/AAAABg==",
    );
    assert.equal(
      redactUrlCredentials(
        "https://www.pathofexile.com/passive-skill-tree/1.0.0/AAAABg==?email=foo@bar.com#note@1",
      ),
      "https://www.pathofexile.com/passive-skill-tree/1.0.0/AAAABg==?email=foo@bar.com#note@1",
    );

    const mixed = `Proxy ${badPort1} failed with Cookie: POESESSID=deadbeef1234567890; X-PoB2-Token: tok_999`;
    const scrubbed = redactSecrets(mixed);
    assert.equal(scrubbed.includes("user:secret"), false);
    assert.equal(scrubbed.includes("deadbeef1234567890"), false);
    assert.equal(scrubbed.includes("tok_999"), false);
    assert.ok(scrubbed.includes("http://***@127.0.0.1:notaport/api"));
    assert.ok(scrubbed.includes("POESESSID=<REDACTED>"));

    // Arbitrary multi-pair Cookie headers, JSON Cookie fields, skey, and short (len >= 3) extraSecrets
    const multiCookie =
      'Header Cookie: a=foo; other_cookie=SECRET_ABC; skey=SECRET_CN; POESESSID=TOK_123 and json {"Cookie":"x=VAL_X; y=VAL_Y"}';
    const scrubbedMulti = redactSecrets(multiCookie);
    for (const secret of ["foo", "SECRET_ABC", "SECRET_CN", "TOK_123", "VAL_X", "VAL_Y"]) {
      assert.equal(
        scrubbedMulti.includes(secret),
        false,
        `expected '${secret}' to be redacted from '${scrubbedMulti}'`,
      );
    }
    const shortScrubbed = redactSecrets("leaked TOK and RED here", ["TOK", "RED"]);
    assert.equal(shortScrubbed, "leaked <REDACTED> and <REDACTED> here");

    // Every string leaf of a JSON value, at any depth; other leaves untouched; deep nesting capped.
    assert.deepEqual(
      redactJsonValue({ a: ["Cookie: POESESSID=TOK_LEAF", 3, null], b: { c: true } }),
      { a: ["Cookie: POESESSID=<REDACTED>", 3, null], b: { c: true } },
    );
    // Prototype-pollution keys (__proto__, constructor, prototype) are dropped safely without polluting Object.prototype.
    const protoParsed: unknown = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"bad":1},"hideout_token":"secret-tok","ok":1}',
    );
    const protoRedacted = redactJsonValue(protoParsed);
    assert.ok(typeof protoRedacted === "object" && protoRedacted !== null);
    assert.equal(Object.hasOwn(protoRedacted, "__proto__"), false);
    assert.equal(Object.hasOwn(protoRedacted, "constructor"), false);
    assert.equal(Object.getPrototypeOf(protoRedacted), Object.prototype);
    assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
    assert.deepEqual(protoRedacted, { hideout_token: "<REDACTED>", ok: 1 });
    let deep: unknown = "x";
    for (let i = 0; i < 40; i += 1) {
      deep = [deep];
    }
    assert.ok(JSON.stringify(redactJsonValue(deep)).includes("[TRUNCATED]"));
  });

  it("enforces #TG-TS4 stateless high-water text safety valve with 16,000-codepoint boundary and untouched --json", () => {
    assert.equal(OUTPUT_HIGH_WATER_CHARS, 16_000);
    const astralPair = "\u{20000}";
    const emoji = "🔥";
    assert.equal(astralPair.length, 2);
    assert.equal(emoji.length, 2);
    assert.equal(countCodepoints(astralPair), 1);
    assert.equal(countCodepoints(emoji), 1);
    assert.equal(sliceCodepoints(`甲${astralPair}乙`, 2), `甲${astralPair}`);
    assert.equal(sliceCodepoints(`汉${emoji}字`, 2), `汉${emoji}`);
    assert.equal(sliceCodepoints("a🔥b", 2), "a🔥");

    const atLimit = `汉${emoji}`.repeat(OUTPUT_HIGH_WATER_CHARS / 2);
    assert.equal(countCodepoints(atLimit), OUTPUT_HIGH_WATER_CHARS);
    const overLimit = `${atLimit}${astralPair}`;
    assert.equal(countCodepoints(overLimit), OUTPUT_HIGH_WATER_CHARS + 1);

    // Exact <= 16,000 codepoints passes through unchanged
    const passRes = applyTextOutputValve(atLimit, { isJson: false });
    assert.equal(passRes.action, "passthrough");
    assert.equal(passRes.truncated, false);
    assert.equal(passRes.codepoints, OUTPUT_HIGH_WATER_CHARS);
    assert.equal(passRes.text, atLimit);

    // JSON mode must NEVER be altered even above 16,000 codepoints
    const jsonRes = applyTextOutputValve(overLimit, { isJson: true });
    assert.equal(jsonRes.action, "passthrough");
    assert.equal(jsonRes.truncated, false);
    assert.equal(jsonRes.text, overLimit);

    // Text mode > 16,000 codepoints (16,001) triggers guidance without splitting surrogate pairs
    const guided = applyTextOutputValve(overLimit, { isJson: false });
    assert.equal(guided.action, "high_water_guided");
    assert.equal(guided.truncated, true);
    assert.equal(guided.codepoints, OUTPUT_HIGH_WATER_CHARS + 1);
    assert.ok(countCodepoints(guided.text) < countCodepoints(overLimit));
    assert.ok(guided.text.includes("[POE2-OUTPUT-VALVE]"));
    assert.ok(guided.text.includes("--fields"));
    assert.ok(guided.text.includes("--section"));
    assert.ok(guided.text.includes("--slot"));
    assert.ok(guided.text.includes("--limit"));
    assert.ok(guided.text.includes("--out <file>"));
    assert.equal(guided.text.includes("\ufffd"), false);
    assert.equal(
      /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(guided.text),
      false,
      "must never split UTF-16 surrogate pairs",
    );
  });

  it("interoperates with Node zlib/gzip/deflateRaw and redacts or rejects the C21/C22/C23 chaos payloads", () => {
    const sampleXml = `<PathOfBuilding2><Build level="95" className="Monk"/>${'<Node id="12345"/>'.repeat(60)}</PathOfBuilding2>`;
    const tsCode = xmlToShareCode(sampleXml);
    const stdB64 = tsCode.replaceAll("-", "+").replaceAll("_", "/");
    const nodeInflated = zlib.inflateSync(Buffer.from(stdB64, "base64")).toString("utf8");
    assert.equal(nodeInflated, sampleXml);

    const gzCode = encodeBase64Url(new Uint8Array(zlib.gzipSync(Buffer.from(sampleXml, "utf8"))));
    assert.equal(shareCodeToXml(gzCode), sampleXml);

    const rawDeflateCode = encodeBase64Url(
      new Uint8Array(zlib.deflateRawSync(Buffer.from(sampleXml, "utf8"))),
    );
    assert.equal(shareCodeToXml(rawDeflateCode), sampleXml);

    const here = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(here, "../../../..");

    // Verify chaos_payloads.json C21/C22/C23 directly against @pob4agents/core helpers
    const chaosPath = path.join(
      repoRoot,
      "tools/golden-parity/fixtures/workloads/chaos_payloads.json",
    );
    const chaosDoc: unknown = JSON.parse(fs.readFileSync(chaosPath, "utf8"));
    assert.ok(typeof chaosDoc === "object" && chaosDoc !== null && "cases" in chaosDoc);
    const casesVal = Reflect.get(chaosDoc, "cases");
    assert.ok(Array.isArray(casesVal));
    for (const item of casesVal) {
      if (typeof item !== "object" || item === null) {
        continue;
      }
      const id = Reflect.get(item, "id");
      const payload = Reflect.get(item, "payload");
      if (typeof payload !== "object" || payload === null) {
        continue;
      }
      if (id === "C21" || id === "C22") {
        const rawUrl = String(Reflect.get(payload, "rawProxyUrl"));
        const expected = String(Reflect.get(payload, "expectedRedactedUrl"));
        const redacted = redactSecrets(rawUrl);
        assert.equal(redacted, expected);
        assert.equal(redacted.includes("secret"), false);
      } else if (id === "C23") {
        const inlineInput = String(Reflect.get(payload, "inlineInput"));
        const sentinel = String(Reflect.get(payload, "sentinel"));
        assert.throws(
          () => checkInlineInputGuard(inlineInput),
          (caught: unknown) => {
            assert.ok(caught instanceof AppError);
            assert.equal(caught.code, "POE2-INPUT-TOO-LARGE");
            assert.equal(caught.exitCode, EXIT_CODES.INVALID_ARGS);
            assert.equal(caught.message.includes(sentinel), false);
            return true;
          },
        );
      }
    }
  });
});
