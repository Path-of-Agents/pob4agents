// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { resolvePoe2BuildSource } from "@pob4agents/build-import";
import {
  AppError,
  CrossGameError,
  EXIT_CODES,
  encodeBase64Url,
  isRecord,
  ownValue,
  readOptionalString,
} from "@pob4agents/core";
import { validateBuildXml } from "@pob4agents/game-data";
import {
  BridgeClient,
  discoverLatestTreeVersion,
  isValidEngineDir,
  loadClassSpecsFromTree,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import { classifyImportInput, extractActiveSpecNodeIds } from "../src/build_import/classify.js";
import {
  classifyPassiveTreeUrl,
  decodePassiveTreePayload,
  MAX_PASSIVE_TREE_PAYLOAD_CHARS,
  synthesizePassiveTreeBuild,
} from "../src/build_import/passive_tree_url.js";

const FORBIDDEN_POE1_CMD_RE = /[`'"]pob [a-z]|[`'"]POB_[A-Z]|env\.POB_|\bpob [a-z]|\bPOB_[A-Z]/;

/**
 * Raw big-endian binary encoder matching PoB2 `Classes/PassiveSpec.lua` (`EncodeURL` / `DecodeURL`,
 * lines 525-615) for constructing versioned v3/v4/v5/v6 wire-format test fixtures.
 */
function encodeWireBytes(params: {
  readonly version: number;
  readonly classId: number;
  readonly ascendClassId?: number;
  readonly secondaryAscendClassId?: number;
  readonly fullscreenByte?: number;
  readonly nodeIds?: readonly number[];
  readonly clusterNodeIds?: readonly number[];
  readonly masteryEffects?: ReadonlyArray<readonly [number, number]>;
  readonly trailingBytes?: readonly number[];
}): Uint8Array {
  const ver = params.version;
  const nodes = params.nodeIds ?? [];
  const clusters = params.clusterNodeIds ?? [];
  const masteries = params.masteryEffects ?? [];
  const out: number[] = [
    (ver >>> 24) & 0xff,
    (ver >>> 16) & 0xff,
    (ver >>> 8) & 0xff,
    ver & 0xff,
    params.classId & 0xff,
  ];

  if (ver < 4) {
    out.push((params.fullscreenByte ?? 0) & 0xff);
    for (const id of nodes) {
      out.push((id >>> 8) & 0xff, id & 0xff);
    }
    return Uint8Array.from(out);
  }

  const ascByte =
    ((params.ascendClassId ?? 0) & 3) | (((params.secondaryAscendClassId ?? 0) & 3) << 2);
  out.push(ascByte);

  if (ver === 4) {
    out.push((params.fullscreenByte ?? 0) & 0xff);
    for (const id of nodes) {
      out.push((id >>> 8) & 0xff, id & 0xff);
    }
    return Uint8Array.from(out);
  }

  out.push(nodes.length & 0xff);
  for (const id of nodes) {
    out.push((id >>> 8) & 0xff, id & 0xff);
  }
  out.push(clusters.length & 0xff);
  for (const id of clusters) {
    const raw = id >= 65_536 ? id - 65_536 : id;
    out.push((raw >>> 8) & 0xff, raw & 0xff);
  }
  if (ver === 6) {
    out.push(masteries.length & 0xff);
    for (const [effectId, nodeId] of masteries) {
      out.push((effectId >>> 8) & 0xff, effectId & 0xff, (nodeId >>> 8) & 0xff, nodeId & 0xff);
    }
  }
  if (params.trailingBytes !== undefined) {
    out.push(...params.trailingBytes);
  }
  return Uint8Array.from(out);
}

function encodePayload(params: Parameters<typeof encodeWireBytes>[0]): string {
  return encodeBase64Url(encodeWireBytes(params)).replace(/=+$/, "");
}

describe("@pob4agents/build-import passive tree URL offline decoding & cross-game guardrails", () => {
  it("decodes hand-verified raw byte vectors across v3, v4, v5, and v6 matching PassiveSpec.lua", () => {
    // Hand-constructed v6 vector:
    // version=6 (00 00 00 06), classId=3 (Duelist = 03), ascByte=0x09 (asc=1 Master at Arms, sec=2),
    // nodeCount=2 (02), nodes=[0xC72A=50986, 0x027B=635],
    // clusterCount=1 (01), cluster=[0x002A=42 -> 65578],
    // masteryCount=1 (01), mastery=[effectId=0x0123=291, nodeId=0x4567=17767]
    const rawV6 = Uint8Array.from([
      0x00, 0x00, 0x00, 0x06, 0x03, 0x09, 0x02, 0xc7, 0x2a, 0x02, 0x7b, 0x01, 0x00, 0x2a, 0x01,
      0x01, 0x23, 0x45, 0x67,
    ]);
    const decodedV6 = decodePassiveTreePayload(encodeBase64Url(rawV6));
    assert.equal(decodedV6.version, 6);
    assert.equal(decodedV6.classId, 3);
    assert.equal(decodedV6.ascendClassId, 1);
    assert.equal(decodedV6.secondaryAscendClassId, 2);
    assert.deepEqual(decodedV6.nodeIds, [50986, 635]);
    assert.deepEqual(decodedV6.clusterNodeIds, [65_536 + 42]);
    assert.deepEqual(decodedV6.masteryEffects, [{ effectId: 0x0123, nodeId: 0x4567 }]);
    assert.equal(decodedV6.trailingBytes, 0);

    // v4: 0-based byte 6 is fullscreen flag (Lua 1-based byte 7); nodes start at 0-based offset 7
    const rawV4 = Uint8Array.from([
      0x00, 0x00, 0x00, 0x04, 0x04, 0x02, 0x01, 0xae, 0x8b, 0x14, 0x2a,
    ]);
    const decodedV4 = decodePassiveTreePayload(encodeBase64Url(rawV4));
    assert.equal(decodedV4.version, 4);
    assert.equal(decodedV4.classId, 4);
    assert.equal(decodedV4.ascendClassId, 2);
    assert.equal(decodedV4.secondaryAscendClassId, 0);
    assert.deepEqual(decodedV4.nodeIds, [0xae8b, 0x142a]);

    // v5: nodes + clusters, no mastery section, preserves first-seen deduplication order
    const v5Payload = encodePayload({
      version: 5,
      classId: 2,
      ascendClassId: 1,
      nodeIds: [13828, 50459, 13828],
      clusterNodeIds: [65_536 + 7],
    });
    const decodedV5 = decodePassiveTreePayload(v5Payload);
    assert.equal(decodedV5.version, 5);
    assert.equal(decodedV5.classId, 2);
    assert.equal(decodedV5.ascendClassId, 1);
    assert.deepEqual(decodedV5.nodeIds, [13828, 50459]);
    assert.deepEqual(decodedV5.clusterNodeIds, [65_536 + 7]);
    assert.deepEqual(decodedV5.masteryEffects, []);

    // v3: nodes start at 0-based offset 6, ascendancy ignored (0)
    const v3Payload = encodePayload({ version: 3, classId: 1, nodeIds: [1001, 2002] });
    const decodedV3 = decodePassiveTreePayload(v3Payload);
    assert.equal(decodedV3.version, 3);
    assert.equal(decodedV3.classId, 1);
    assert.equal(decodedV3.ascendClassId, 0);
    assert.deepEqual(decodedV3.nodeIds, [1001, 2002]);

    // v1 and v2: 6-byte header, nodes start at 0-based offset 6, ascendancy ignored (0)
    for (const ver of [1, 2]) {
      const legacyPayload = encodePayload({
        version: ver,
        classId: 2,
        fullscreenByte: 1,
        nodeIds: [50459, 13828],
      });
      const decodedLegacy = decodePassiveTreePayload(legacyPayload);
      assert.equal(decodedLegacy.version, ver);
      assert.equal(decodedLegacy.classId, 2);
      assert.equal(decodedLegacy.ascendClassId, 0);
      assert.deepEqual(decodedLegacy.nodeIds, [50459, 13828]);
    }

    // Empty tree (0 nodes -> nodes="" in synthesized XML) round-trip
    const emptyPayload = encodePayload({
      version: 6,
      classId: 2,
      ascendClassId: 1,
      nodeIds: [],
    });
    const emptyUrl = `https://www.pathofexile2.com/passive-skill-tree/${emptyPayload}`;
    const emptyParsed = classifyPassiveTreeUrl(emptyUrl);
    assert.ok(emptyParsed !== null && emptyParsed.status === "valid");
    const emptyBuild = synthesizePassiveTreeBuild(emptyUrl, emptyParsed);
    assert.equal(emptyBuild.stats.nodeCount, 0);
    assert.ok(emptyBuild.xml.includes('nodes=""'));
    assert.deepEqual(extractActiveSpecNodeIds(emptyBuild.xml), []);
    assert.doesNotThrow(() => validateBuildXml(emptyBuild.xml, { expectedGame: "poe2" }));

    // Exact 8,192-char payload passes; 8,193-char payload is rejected
    const exactMaxNodes = Array.from({ length: 3069 }, (_, i) => i + 1);
    const exact8192Payload = encodePayload({
      version: 3,
      classId: 2,
      nodeIds: exactMaxNodes,
    });
    assert.equal(exact8192Payload.length, MAX_PASSIVE_TREE_PAYLOAD_CHARS);
    const exact8192Classified = classifyPassiveTreeUrl(
      `https://www.pathofexile2.com/passive-skill-tree/${exact8192Payload}`,
    );
    assert.ok(exact8192Classified !== null && exact8192Classified.status === "valid");
    assert.equal(decodePassiveTreePayload(exact8192Payload).nodeIds.length, 3069);

    const over8193Payload = `${exact8192Payload}A`;
    assert.equal(over8193Payload.length, MAX_PASSIVE_TREE_PAYLOAD_CHARS + 1);
    const over8193Classified = classifyPassiveTreeUrl(
      `https://www.pathofexile2.com/passive-skill-tree/${over8193Payload}`,
    );
    assert.ok(over8193Classified !== null && over8193Classified.status === "invalid");
    assert.throws(
      () => decodePassiveTreePayload(over8193Payload),
      (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
    );
  });

  it("maps PoE2 1.0 classes and ascendancies (Duelist, Shadow, Ranger, Witch, Mercenary) across GGG and PoE2DB URLs", async () => {
    const cases: ReadonlyArray<{
      readonly urlPrefix: string;
      readonly urlSuffix?: string;
      readonly classId: number;
      readonly ascendClassId: number;
      readonly expectedClass: string;
      readonly expectedAscendancy: string;
      readonly expectedTreeVersion: string;
      readonly nodes: readonly number[];
    }> = [
      {
        urlPrefix: "https://www.pathofexile.com/passive-skill-tree/",
        classId: 3,
        ascendClassId: 1,
        expectedClass: "Duelist",
        expectedAscendancy: "Master at Arms",
        expectedTreeVersion: "1_0",
        nodes: [50986, 62386, 635, 19007, 15234],
      },
      {
        urlPrefix: "https://pathofexile.com/fullscreen-passive-skill-tree/1.0.0/",
        urlSuffix: "/?accountName=test#section",
        classId: 3,
        ascendClassId: 2,
        expectedClass: "Duelist",
        expectedAscendancy: "Knight",
        expectedTreeVersion: "1_0",
        nodes: [50986, 62386],
      },
      {
        urlPrefix: "https://www.pathofexile2.com/passive-skill-tree/",
        classId: 4,
        ascendClassId: 1,
        expectedClass: "Shadow",
        expectedAscendancy: "Assassin",
        expectedTreeVersion: "1_0",
        nodes: [44683, 5162],
      },
      {
        urlPrefix: "https://poe2db.tw/cn/passive-skill-tree/",
        classId: 4,
        ascendClassId: 2,
        expectedClass: "Shadow",
        expectedAscendancy: "Infiltrator",
        expectedTreeVersion: "1_0",
        nodes: [44683, 5162],
      },
      {
        urlPrefix: "https://www.poe2db.tw/zh-tw/fullscreen-passive-skill-tree/0.5.0/",
        classId: 2,
        ascendClassId: 1,
        expectedClass: "Ranger",
        expectedAscendancy: "Deadeye",
        expectedTreeVersion: "0_5",
        nodes: [50459, 13828],
      },
      {
        urlPrefix: "https://www.pathofexile.com/en/passive-skill-tree/",
        classId: 1,
        ascendClassId: 2,
        expectedClass: "Witch",
        expectedAscendancy: "Blood Mage",
        expectedTreeVersion: "1_0",
        nodes: [101, 202],
      },
      {
        urlPrefix: "https://pathofexile2.com/fullscreen-passive-skill-tree/",
        classId: 9,
        ascendClassId: 3,
        expectedClass: "Mercenary",
        expectedAscendancy: "Gemling Legionnaire",
        expectedTreeVersion: "1_0",
        nodes: [303, 404, 505],
      },
    ];

    let fetchCalls = 0;
    const forbiddenFetcher = async (): Promise<string> => {
      fetchCalls += 1;
      throw new Error("Network fetch must NEVER be called for passive tree URLs");
    };

    for (const tc of cases) {
      const payload = encodePayload({
        version: 6,
        classId: tc.classId,
        ascendClassId: tc.ascendClassId,
        nodeIds: tc.nodes,
      });
      const url = `${tc.urlPrefix}${payload}${tc.urlSuffix ?? ""}`;

      const classified = classifyImportInput(url);
      assert.equal(classified.kind, "passive_tree_url", url);
      assert.equal(classified.id, payload, url);

      const resolved = await resolvePoe2BuildSource(url, {
        offline: true,
        textFetcher: forbiddenFetcher,
      });
      assert.equal(resolved.sourceKind, "passive_tree_url");
      assert.equal(resolved.stats.nodeCount, tc.nodes.length);
      assert.equal(resolved.summary.className, tc.expectedClass);
      assert.equal(resolved.summary.ascendancyName, tc.expectedAscendancy);
      assert.equal(resolved.summary.treeVersion, tc.expectedTreeVersion);
      assert.ok(resolved.xml.includes("<PathOfBuilding2>"));
      assert.ok(resolved.xml.includes(`className="${tc.expectedClass}"`));
      assert.ok(resolved.xml.includes(`ascendClassName="${tc.expectedAscendancy}"`));
      assert.ok(resolved.xml.includes(`treeVersion="${tc.expectedTreeVersion}"`));
      assert.ok(resolved.code.length > 20);
      assert.ok(
        resolved.warnings.some((w) => w.toLowerCase().includes("no equipment")),
        `Expected tree-only warning for ${url}`,
      );
      assert.deepEqual(
        extractActiveSpecNodeIds(resolved.xml),
        [...tc.nodes].sort((a, b) => a - b),
      );
      assert.doesNotThrow(() => validateBuildXml(resolved.xml, { expectedGame: "poe2" }));
    }

    assert.equal(fetchCalls, 0);

    // Non-tree URLs on the same hosts must NOT be hijacked as passive_tree_url
    assert.equal(classifyImportInput("https://poe2db.tw/cn/pob/AbCd1234Ef").kind, "poe2db");
    assert.equal(classifyPassiveTreeUrl("https://poe2db.tw/cn/pob/AbCd1234Ef"), null);
    assert.equal(
      classifyPassiveTreeUrl("https://www.pathofexile.com/trade2/search/poe2/Standard"),
      null,
    );
  });

  it("hard-blocks PoE1 versioned tree URLs and PoE1/unreleased classes (0=Marauder, 5=Templar) with POE2-CROSS-GAME-BLOCK", async () => {
    const validDuelistPayload = encodePayload({
      version: 6,
      classId: 3,
      ascendClassId: 1,
      nodeIds: [50986],
    });

    const poe1VersionUrls = [
      `https://www.pathofexile.com/passive-skill-tree/3.25.0/${validDuelistPayload}`,
      `https://user:secret@pathofexile.com/passive-skill-tree/3.25.0/${validDuelistPayload}`,
      `https://pathofexile.com/fullscreen-passive-skill-tree/2.6/${validDuelistPayload}`,
      `https://www.pathofexile.com/en/passive-skill-tree/3.26.0/${validDuelistPayload}`,
      `https://poedb.tw/us/passive-skill-tree/${validDuelistPayload}`,
    ];
    for (const url of poe1VersionUrls) {
      await assert.rejects(
        () => resolvePoe2BuildSource(url, { offline: true }),
        (err: unknown) => {
          assert.ok(err instanceof CrossGameError, `Expected CrossGameError for ${url}`);
          assert.equal(err.code, "POE2-CROSS-GAME-BLOCK");
          assert.equal(err.exitCode, EXIT_CODES.INVALID_ARGS);
          assert.equal(FORBIDDEN_POE1_CMD_RE.test(err.message), false);
          assert.equal(err.message.includes("secret"), false);
          assert.equal(String(err.details?.trigger ?? "").includes("secret"), false);
          return true;
        },
      );
    }

    // PoE1 / unreleased classes: classId 0 (Marauder / PoE1 Scion) and classId 5 (Templar)
    for (const blockedClassId of [0, 5]) {
      const payload = encodePayload({
        version: 6,
        classId: blockedClassId,
        ascendClassId: 0,
        nodeIds: [1234, 5678],
      });
      const url = `https://www.pathofexile.com/passive-skill-tree/${payload}`;
      await assert.rejects(
        () => resolvePoe2BuildSource(url, { offline: true }),
        (err: unknown) => {
          assert.ok(err instanceof CrossGameError);
          assert.equal(err.code, "POE2-CROSS-GAME-BLOCK");
          assert.equal(err.ruleId, "TREE_URL_POE1_CLASS_IN_POB2");
          assert.equal(FORBIDDEN_POE1_CMD_RE.test(err.message), false);
          return true;
        },
      );

      // Even when dynamic TreeData lists Marauder(0)/Templar(5) with 0 ascendancies (as in 1_0/tree.lua),
      // they remain unplayable and must still throw TREE_URL_POE1_CLASS_IN_POB2.
      const parsed = classifyPassiveTreeUrl(url);
      assert.ok(parsed !== null && parsed.status === "valid");
      assert.throws(
        () =>
          synthesizePassiveTreeBuild(url, parsed, {
            treeVersion: "1_0",
            dynamicClassSpecs: [
              { className: "Marauder", ascendancyName: "", classId: 0, ascendId: 0 },
              { className: "Templar", ascendancyName: "", classId: 5, ascendId: 0 },
              { className: "Duelist", ascendancyName: "", classId: 3, ascendId: 0 },
              { className: "Duelist", ascendancyName: "Master at Arms", classId: 3, ascendId: 1 },
            ],
          }),
        (err: unknown) =>
          err instanceof CrossGameError &&
          err.code === "POE2-CROSS-GAME-BLOCK" &&
          err.ruleId === "TREE_URL_POE1_CLASS_IN_POB2",
      );
    }

    // Offline 0.x passive tree URLs must reject 1.0-only classes (Duelist=3, Shadow=4)
    // immediately during import with TREE_URL_POE1_CLASS_IN_POB2 instead of synthesizing invalid XML.
    for (const [sharedClassId, ascId] of [
      [3, 1],
      [4, 2],
    ] as const) {
      const payload = encodePayload({
        version: 6,
        classId: sharedClassId,
        ascendClassId: ascId,
        nodeIds: [1234],
      });
      for (const url of [
        `https://poe2db.tw/cn/passive-skill-tree/0.5.0/${payload}`,
        `https://www.pathofexile.com/passive-skill-tree/0.5.0/${payload}`,
      ]) {
        await assert.rejects(
          () => resolvePoe2BuildSource(url, { offline: true }),
          (err: unknown) =>
            err instanceof CrossGameError &&
            err.code === "POE2-CROSS-GAME-BLOCK" &&
            err.ruleId === "TREE_URL_POE1_CLASS_IN_POB2" &&
            !FORBIDDEN_POE1_CMD_RE.test(err.message),
          `Expected TREE_URL_POE1_CLASS_IN_POB2 for 0.5.0 classId=${sharedClassId} at ${url}`,
        );
      }
    }
  });

  it("keeps resolvedTreeVersion and loadClassSpecsFromTree aligned when POB2_DISABLE_TREE_1_0_OVERLAY=1 is set in env", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-url-env-"));
    try {
      const poe2Dir = path.join(tmp, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "Classes"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_5"), { recursive: true });
      fs.writeFileSync(path.join(poe2Dir, "Classes", "PassiveTree.lua"), "-- sentinel\n", "utf8");
      fs.writeFileSync(
        path.join(poe2Dir, "TreeData", "0_5", "tree.lua"),
        `return {
          classes = {
            [1] = {
              integerId = 2,
              name = "Ranger",
              ascendancies = {
                [1] = { id = "Deadeye", internalId = "Ranger1", name = "Deadeye" },
                [2] = { id = "Pathfinder", internalId = "Ranger3", name = "Pathfinder" },
              },
            },
          },
        }`,
        "utf8",
      );

      const disabledEnv: Readonly<NodeJS.ProcessEnv> = { POB2_DISABLE_TREE_1_0_OVERLAY: "1" };
      assert.equal(discoverLatestTreeVersion(tmp, "1_0", { env: disabledEnv }), "0_5");
      const specsDisabled = loadClassSpecsFromTree(tmp, "1_0", { env: disabledEnv });
      assert.ok(specsDisabled !== null && specsDisabled.length > 0);
      assert.equal(
        specsDisabled.some((s) => s.classId === 3 || s.classId === 4),
        false,
        "Disabled 1.0 overlay must not leak Duelist/Shadow from bundled tree_1_0.lua.gz",
      );

      const rangerPayload = encodePayload({
        version: 6,
        classId: 2,
        ascendClassId: 1,
        nodeIds: [50459, 13828],
      });
      const resolvedRanger = await resolvePoe2BuildSource(
        `https://www.pathofexile.com/passive-skill-tree/${rangerPayload}`,
        { engineDir: tmp, env: disabledEnv, offline: true },
      );
      assert.equal(resolvedRanger.summary.treeVersion, "0_5");
      assert.equal(resolvedRanger.summary.className, "Ranger");
      assert.equal(resolvedRanger.summary.ascendancyName, "Deadeye");

      const duelistPayload = encodePayload({
        version: 6,
        classId: 3,
        ascendClassId: 1,
        nodeIds: [59915],
      });
      // Unversioned URL resolves against active 0_5 tree -> Duelist blocked as TREE_URL_POE1_CLASS_IN_POB2
      await assert.rejects(
        () =>
          resolvePoe2BuildSource(
            `https://www.pathofexile.com/passive-skill-tree/${duelistPayload}`,
            { engineDir: tmp, env: disabledEnv, offline: true },
          ),
        (err: unknown) =>
          err instanceof CrossGameError &&
          err.code === "POE2-CROSS-GAME-BLOCK" &&
          err.ruleId === "TREE_URL_POE1_CLASS_IN_POB2",
      );
      // Explicit 1.0.0 URL when 1_0 TreeData is missing -> precise POE2-IMPORT-ERROR instead of silent 0_5 fallback
      await assert.rejects(
        () =>
          resolvePoe2BuildSource(
            `https://www.pathofexile.com/passive-skill-tree/1.0.0/${duelistPayload}`,
            { engineDir: tmp, env: disabledEnv, offline: true },
          ),
        (err: unknown) =>
          err instanceof AppError &&
          !(err instanceof CrossGameError) &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.message.includes("1_0") &&
          err.message.includes("POB2_DISABLE_TREE_1_0_OVERLAY"),
      );
      // Explicit 0.5.0 URL with Duelist/Shadow still rejects with TREE_URL_POE1_CLASS_IN_POB2
      await assert.rejects(
        () =>
          resolvePoe2BuildSource(
            `https://www.pathofexile.com/passive-skill-tree/0.5.0/${duelistPayload}`,
            { engineDir: tmp, env: disabledEnv, offline: true },
          ),
        (err: unknown) =>
          err instanceof CrossGameError &&
          err.code === "POE2-CROSS-GAME-BLOCK" &&
          err.ruleId === "TREE_URL_POE1_CLASS_IN_POB2",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("warns on unversioned pathofexile.com URLs, flags <50% PoE2 node hit rate, and recognizes .build planner JSON", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-url-guard-"));
    try {
      const poe2Dir = path.join(tmp, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "Classes"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(path.join(poe2Dir, "Classes", "PassiveTree.lua"), "-- sentinel\n", "utf8");
      fs.writeFileSync(
        path.join(poe2Dir, "TreeData", "1_0", "tree.lua"),
        `return {
          classes = {
            [1] = {
              integerId = 1,
              name = "Witch",
              ascendancies = { [1] = { id = "Infernalist", name = "Infernalist" } },
            },
          },
          nodes = {
            [101] = { name = "Valid A" },
            [102] = { name = "Valid B" },
            [103] = { name = "Valid C" },
          },
        }`,
        "utf8",
      );

      // 1/4 valid nodes (< 50%) on unversioned pathofexile.com -> [CROSS-GAME WARNING] at warnings[0]
      const poe1LikePayload = encodePayload({
        version: 6,
        classId: 1,
        ascendClassId: 1,
        nodeIds: [101, 55001, 55002, 55003],
      });
      const lowHitRes = await resolvePoe2BuildSource(
        `https://www.pathofexile.com/passive-skill-tree/${poe1LikePayload}`,
        { engineDir: tmp, offline: true },
      );
      assert.ok(lowHitRes.warnings[0]?.startsWith("[CROSS-GAME WARNING]"));
      assert.ok(lowHitRes.warnings[0]?.includes("1/4"));
      assert.ok(
        lowHitRes.warnings.some((w) => w.includes("shared by PoE1 and PoE2")),
        "Expected shared-prefix warning on unversioned pathofexile.com URL",
      );

      // 2/4 valid nodes (50%) on unversioned pathofexile.com -> shared warning only, no [CROSS-GAME WARNING]
      const halfHitPayload = encodePayload({
        version: 6,
        classId: 1,
        ascendClassId: 1,
        nodeIds: [101, 102, 55002, 55003],
      });
      const halfHitRes = await resolvePoe2BuildSource(
        `https://pathofexile.com/passive-skill-tree/${halfHitPayload}`,
        { engineDir: tmp, offline: true },
      );
      assert.equal(
        halfHitRes.warnings.some((w) => w.includes("[CROSS-GAME WARNING]")),
        false,
      );
      assert.ok(halfHitRes.warnings.some((w) => w.includes("shared by PoE1 and PoE2")));

      // Versioned pathofexile.com/1.0.0/ and pathofexile2.com do NOT emit shared-prefix warning
      const versionedRes = await resolvePoe2BuildSource(
        `https://www.pathofexile.com/passive-skill-tree/1.0.0/${poe1LikePayload}`,
        { engineDir: tmp, offline: true },
      );
      assert.equal(
        versionedRes.warnings.some((w) => w.includes("shared by PoE1 and PoE2")),
        false,
      );

      // Official PoE2 1.0 Build Planner .build JSON files (and .json with planner schema) emit guided error
      const plannerPayload = JSON.stringify({
        name: "My 1.0 Warrior",
        passives: ["strength89", "AscendancyWarrior1Small3"],
        skills: [],
        inventory_slots: {},
      });
      for (const fname of ["warrior.build", "planner_export.json"]) {
        const fpath = path.join(tmp, fname);
        fs.writeFileSync(fpath, plannerPayload, "utf8");
        await assert.rejects(
          () => resolvePoe2BuildSource(fpath, { offline: true }),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-IMPORT-ERROR" &&
            err.details?.format === "poe2_build_planner_json" &&
            err.message.includes("Build Planner") &&
            err.message.includes("poe2db.tw"),
          fname,
        );
      }

      // Inline / stdin Build Planner JSON must also emit the same guided POE2-IMPORT-ERROR
      await assert.rejects(
        () => resolvePoe2BuildSource(plannerPayload, { offline: true }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.details?.format === "poe2_build_planner_json" &&
          err.message.includes("Build Planner") &&
          err.message.includes("poe2db.tw"),
        "inline planner JSON",
      );

      // Explicit older 0.5.0 URL against a 1_0-only engine distinguishes older-than-engine error
      // without misleadingly suggesting `pob2 update` or `POB2_DISABLE_TREE_1_0_OVERLAY`.
      await assert.rejects(
        () =>
          resolvePoe2BuildSource(
            `https://www.pathofexile.com/passive-skill-tree/0.5.0/${poe1LikePayload}`,
            { engineDir: tmp, offline: true },
          ),
        (err: unknown) =>
          err instanceof AppError &&
          !(err instanceof CrossGameError) &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.message.includes("older than the TreeData installed") &&
          err.message.includes("0_5") &&
          err.message.includes("1_0") &&
          !err.message.includes("POB2_DISABLE_TREE_1_0_OVERLAY") &&
          !(err.hint ?? "").includes("pob2 update") &&
          !(err.hint ?? "").includes("POB2_DISABLE_TREE_1_0_OVERLAY"),
        "older 0.5.0 URL on 1.0-only engine",
      );

      // JSON-wrapped PoB2 share code inline must still decode cleanly (not hijacked as .build),
      // even when metadata keys like `name` and `skills` accompany `code`.
      for (const wrappedPayload of [
        { pobCode: versionedRes.code },
        { name: "Witch 1.0 Wrapper", skills: ["Spark"], code: versionedRes.code },
      ]) {
        const wrappedCodeRes = await resolvePoe2BuildSource(JSON.stringify(wrappedPayload), {
          offline: true,
        });
        assert.equal(wrappedCodeRes.sourceKind, "pob2_code");
        assert.ok(wrappedCodeRes.xml.includes("<PathOfBuilding2>"));
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects custom ports, credentials, oversized payloads, malformed base64, and truncated/out-of-range buffers", async () => {
    const okPayload = encodePayload({ version: 6, classId: 2, ascendClassId: 1, nodeIds: [100] });

    const invalidUrls = [
      `https://user:secret@www.pathofexile.com/passive-skill-tree/${okPayload}`,
      `https://www.pathofexile.com:8443/passive-skill-tree/${okPayload}`,
      "https://www.pathofexile.com/passive-skill-tree/",
      "https://www.pathofexile.com/passive-skill-tree/1.0.0/",
      `https://www.pathofexile.com/passive-skill-tree/9.0.0/${okPayload}`,
      `https://www.pathofexile.com/passive-skill-tree/1.0.0/${okPayload}/extra`,
      "https://www.pathofexile.com/passive-skill-tree/bad!chars*here",
      "https://www.pathofexile.com/passive-skill-tree/AAA=",
      "https://www.pathofexile.com/passive-skill-tree/A",
      `https://www.pathofexile.com/passive-skill-tree/${"A".repeat(MAX_PASSIVE_TREE_PAYLOAD_CHARS + 4)}`,
    ];

    let fetchCalls = 0;
    const forbiddenFetcher = async (): Promise<string> => {
      fetchCalls += 1;
      throw new Error("Network fetch must not run on invalid passive tree URLs");
    };

    for (const badUrl of invalidUrls) {
      await assert.rejects(
        () => resolvePoe2BuildSource(badUrl, { offline: true, textFetcher: forbiddenFetcher }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.exitCode === EXIT_CODES.INVALID_ARGS &&
          !err.message.includes("secret"),
        `Expected POE2-IMPORT-ERROR for ${badUrl.slice(0, 80)}`,
      );
    }
    assert.equal(fetchCalls, 0);

    const malformedPayloads: readonly Uint8Array[] = [
      Uint8Array.from([0, 0, 0, 6, 2]), // < 6 bytes
      Uint8Array.from([0, 0, 0, 0, 2, 0, 0]), // version 0
      Uint8Array.from([0, 0, 0, 7, 2, 0, 0]), // version 7
      Uint8Array.from([0, 0, 0, 4, 2, 1]), // v4 missing byte 6 (fullscreen)
      Uint8Array.from([0, 0, 0, 4, 2, 1, 0, 0x12]), // v4 odd trailing node byte
      Uint8Array.from([0, 0, 0, 3, 2, 0, 0x12]), // v3 odd trailing node byte
      Uint8Array.from([0, 0, 0, 6, 2, 1, 2, 0x00, 0x01]), // v6 truncated node list (declares 2, has 1)
      Uint8Array.from([0, 0, 0, 6, 2, 1, 0]), // v6 missing clusterCount
      Uint8Array.from([0, 0, 0, 6, 2, 1, 0, 1, 0x00]), // v6 truncated cluster list
      Uint8Array.from([0, 0, 0, 6, 2, 1, 0, 0]), // v6 missing masteryCount
      Uint8Array.from([0, 0, 0, 6, 2, 1, 0, 0, 1, 0x00, 0x01]), // v6 truncated mastery entry
    ];

    for (const raw of malformedPayloads) {
      assert.throws(
        () => decodePassiveTreePayload(encodeBase64Url(raw)),
        (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
      );
    }

    // Unknown classId (99) fails cleanly with POE2-IMPORT-ERROR
    const unknownClassUrl = `https://www.pathofexile.com/passive-skill-tree/${encodePayload({
      version: 6,
      classId: 99,
      ascendClassId: 0,
      nodeIds: [100],
    })}`;
    await assert.rejects(
      () => resolvePoe2BuildSource(unknownClassUrl, { offline: true }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
    );

    // Ignored cluster/mastery/trailing bytes + unknown ascendancy produce explicit warnings
    const noisyPayload = encodePayload({
      version: 6,
      classId: 2, // Ranger (only ascendancies 1 & 2)
      ascendClassId: 3, // out-of-range for Ranger
      nodeIds: [50459],
      clusterNodeIds: [65_536 + 11],
      masteryEffects: [[100, 200]],
      trailingBytes: [0xde, 0xad],
    });
    const noisyRes = await resolvePoe2BuildSource(
      `https://www.pathofexile.com/passive-skill-tree/${noisyPayload}`,
      { offline: true },
    );
    assert.equal(noisyRes.summary.ascendancyName, "");
    assert.ok(noisyRes.warnings.some((w) => w.includes("Unknown ascendancy ID 3")));
    assert.ok(noisyRes.warnings.some((w) => w.includes("cluster jewel")));
    assert.ok(noisyRes.warnings.some((w) => w.includes("mastery effect")));
    assert.ok(noisyRes.warnings.some((w) => w.includes("trailing byte")));
  });

  const liveEngineDir = process.env.POB2_ENGINE_DIR ?? "";
  const hasRealEngine = liveEngineDir.length > 0 && isValidEngineDir(liveEngineDir);

  it("loads a decoded 1.0 Duelist (Master at Arms) passive-skill-tree URL into live LuaJIT PoB2 with all nodes intact", {
    skip: !hasRealEngine,
  }, async () => {
    // Connected Duelist (50986) -> 59915 + Master at Arms (62386) -> 34463 -> 50042 (Manifold Master), 42459, 45394
    const duelistNodes = [59915, 34463, 50042, 42459, 45394];
    const payload = encodePayload({
      version: 6,
      classId: 3,
      ascendClassId: 1,
      nodeIds: duelistNodes,
    });
    const treeUrl = `https://www.pathofexile.com/passive-skill-tree/${payload}`;

    const resolved = await resolvePoe2BuildSource(treeUrl, {
      engineDir: liveEngineDir,
      offline: true,
    });
    assert.equal(resolved.sourceKind, "passive_tree_url");
    assert.equal(resolved.summary.className, "Duelist");
    assert.equal(resolved.summary.ascendancyName, "Master at Arms");
    assert.equal(resolved.summary.treeVersion, "1_0");
    assert.equal(resolved.stats.nodeCount, duelistNodes.length);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-url-live-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir: path.join(tmp, "rt"),
      assetsDir: assets.assetsRoot,
      slotName: "live-tree-url",
      env: { ...process.env, POB2_ASSETS_DIR: assets.assetsRoot },
    });
    try {
      const imp = await client.call(
        "import_code",
        { code: resolved.code, mode: "replace" },
        30_000,
      );
      assert.equal(readOptionalString(imp, "className"), "Duelist");
      assert.equal(readOptionalString(imp, "ascendClassName"), "Master at Arms");

      const saved = await client.call("save_xml", {});
      const savedXml = readOptionalString(saved, "xml") ?? "";
      assert.ok(savedXml.includes('treeVersion="1_0"'));
      const loadedNodes = new Set(extractActiveSpecNodeIds(savedXml));
      for (const nid of duelistNodes) {
        assert.equal(loadedNodes.has(nid), true, `Expected live engine to allocate node ${nid}`);
      }

      const diag = await client.call("get_engine_diagnostics", {});
      const mos = ownValue(diag, "mainOutputShield");
      assert.equal(isRecord(mos) && ownValue(mos, "triggered"), false);
    } finally {
      await client.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
