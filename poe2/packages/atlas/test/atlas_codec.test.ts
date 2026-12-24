// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeBase64Url } from "@pob4agents/core";
import {
  buildPoe2dbAtlasUrl,
  decodePoe2dbAtlasPayload,
  decodePoe2dbAtlasUrl,
  encodePoe2dbAtlasPayload,
  MAX_ATLAS_PAYLOAD_CHARS,
} from "../src/index.js";

describe("@pob4agents/atlas poe2db base64url bidirectional codec", () => {
  it("round-trips Atlas tree nodeIds and variantEffects selections across payload and URL", () => {
    const nodeIds = [25703, 49430, 63810, 26988, 717];
    const variants = new Map<number, number>([
      [49430, 60555],
      [63810, 44036],
    ]);

    const payload = encodePoe2dbAtlasPayload({ nodeIds, variantSelections: variants });
    const decoded = decodePoe2dbAtlasPayload(payload);
    assert.equal(decoded.version, 6);
    assert.deepEqual(
      [...decoded.nodeIds],
      [...nodeIds].sort((a, b) => a - b),
    );
    assert.equal(decoded.variantSelections.get(49430), 60555);
    assert.equal(decoded.variantSelections.get(63810), 44036);
    assert.equal(decoded.trailingBytes, 0);

    const cnUrl = buildPoe2dbAtlasUrl("atlas", { nodeIds, variantSelections: variants }, "zh-CN");
    assert.ok(cnUrl.startsWith("https://poe2db.tw/cn/atlas-skill-tree/"));
    const fromUrl = decodePoe2dbAtlasUrl(cnUrl);
    assert.equal(fromUrl.treeType, "atlas");
    assert.deepEqual(fromUrl.nodeIds, decoded.nodeIds);
    assert.equal(fromUrl.variantSelections.get(49430), 60555);

    const genesisUrl = buildPoe2dbAtlasUrl("genesis", { nodeIds: [36599, 11051, 54649] }, "en");
    assert.ok(genesisUrl.startsWith("https://poe2db.tw/us/the-genesis-tree/"));
    const decodedGen = decodePoe2dbAtlasUrl(genesisUrl);
    assert.equal(decodedGen.treeType, "genesis");
    assert.deepEqual(decodedGen.nodeIds, [11051, 36599, 54649]);
  });

  it("decodes v4 and v7 poe2db binary payloads accurately", () => {
    // v4 payload: version=4, class=0, asc=0, nodes=[49430, 717]
    const v4Bytes = Uint8Array.from([0, 0, 0, 4, 0, 0, 0xc1, 0x16, 0x02, 0xcd]);
    const v4 = decodePoe2dbAtlasPayload(encodeBase64Url(v4Bytes));
    assert.equal(v4.version, 4);
    assert.deepEqual(v4.nodeIds, [49430, 717]);

    // v7 payload: version=7, class=0, asc=0, count=1, nodeId=49430, flags=2 (variant), effectId=60555
    const v7Bytes = Uint8Array.from([0, 0, 0, 7, 0, 0, 0, 1, 0xc1, 0x16, 0, 2, 0xec, 0x8b]);
    const v7 = decodePoe2dbAtlasPayload(encodeBase64Url(v7Bytes));
    assert.equal(v7.version, 7);
    assert.deepEqual(v7.nodeIds, [49430]);
    assert.equal(v7.variantSelections.get(49430), 60555);
  });

  it("rejects malformed, oversized, truncated, non-poe2db, and prototype-pollution inputs", () => {
    assert.throws(() => decodePoe2dbAtlasPayload(""), /empty/i);
    assert.throws(
      () => decodePoe2dbAtlasPayload("A".repeat(MAX_ATLAS_PAYLOAD_CHARS + 4)),
      /exceeds/i,
    );
    assert.throws(() => decodePoe2dbAtlasPayload("bad!char$"), /illegal base64url/i);
    assert.throws(
      () => decodePoe2dbAtlasPayload(encodeBase64Url(Uint8Array.from([0, 0, 0]))),
      /Truncated/i,
    );
    assert.throws(
      () => decodePoe2dbAtlasPayload(encodeBase64Url(Uint8Array.from([0, 0, 0, 99, 0, 0]))),
      /Unsupported/i,
    );
    assert.throws(
      () => decodePoe2dbAtlasPayload(encodeBase64Url(Uint8Array.from([0, 0, 0, 6, 0, 0, 5, 0, 1]))),
      /Truncated/i,
    );
    assert.throws(
      () => decodePoe2dbAtlasUrl("https://evil.example/us/atlas-skill-tree/AAAA"),
      /Unsupported/i,
    );
    assert.throws(
      () => decodePoe2dbAtlasUrl("https://user:pass@poe2db.tw/us/atlas-skill-tree/AAAA"),
      /credentials/i,
    );
    assert.throws(
      () => decodePoe2dbAtlasUrl("https://poe2db.tw:8443/us/atlas-skill-tree/AAAA"),
      /port/i,
    );

    // Prototype pollution key guard in record-shaped variantSelections
    const pollutedRecord: Record<string, number> = JSON.parse('{"constructor":1,"49430":60555}');
    assert.throws(
      () => encodePoe2dbAtlasPayload({ nodeIds: [49430], variantSelections: pollutedRecord }),
      /Forbidden prototype key/i,
    );
    const protoRecord: Record<string, number> = JSON.parse('{"__proto__":1}');
    assert.throws(
      () => encodePoe2dbAtlasPayload({ nodeIds: [49430], variantSelections: protoRecord }),
      /Forbidden prototype key/i,
    );

    // Out-of-range nodeId and >255 nodes guard
    assert.throws(() => encodePoe2dbAtlasPayload({ nodeIds: [70_000] }), /Invalid nodeId/i);
    const tooMany = Array.from({ length: 256 }, (_, i) => i + 1);
    assert.throws(() => encodePoe2dbAtlasPayload({ nodeIds: tooMany }), /max 255/i);
  });
});
