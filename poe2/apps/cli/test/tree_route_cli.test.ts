// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, TOKEN_HEADER } from "@pob4agents/core";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { CLI_VERSION, startDaemonServer, writeDaemonState } from "@pob4agents/pob2-cli";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 240)}`);
  return parsed;
}

function resolveLiveEngineDir(): string {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  const candidates = [
    process.env.POB2_ENGINE_DIR,
    process.env.POB2_ROOT,
    localAppData ? path.join(localAppData, "pob4agents2", "engine") : undefined,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const DUELIST_BASE_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1"><Spec title="Starter" treeVersion="1_0" classId="3" ascendClassId="1" nodes="50986,62386,34463,50042"/></Tree>',
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Items activeItemSet="1" weaponSet="1"><ItemSet id="1" weaponSet="1"/></Items>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

async function verifyCreateSpecAndWhatIfReplace(params: {
  readonly runtimeDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly sharedArr: readonly unknown[];
  readonly ws1Expected: readonly unknown[];
  readonly baselineAllocCount: number;
}): Promise<void> {
  const { runtimeDir, env, sharedArr, ws1Expected, baselineAllocCount } = params;
  const whatIfSpec = JSON.stringify({
    tree: { replace: { shared: sharedArr, ws1: ws1Expected, ws2: [], ws3: [] } },
  });
  const trialRes = await captureCli(
    ["what-if", "apply", "--spec", whatIfSpec, "--autonomous", "--json"],
    {
      runtimeDir,
      env,
    },
  );
  assert.equal(trialRes.code, 0, trialRes.stdout + trialRes.stderr);
  const trialBody = parseJsonObj(trialRes.stdout);
  assert.equal(trialBody.applied, false);
  assert.equal(trialBody.verified, true);

  const treeAfterTrial = parseJsonObj(
    (await captureCli(["tree", "--json"], { runtimeDir, env })).stdout,
  );
  assert.equal(
    Array.isArray(treeAfterTrial.allocatedNodes) ? treeAfterTrial.allocatedNodes.length : -1,
    baselineAllocCount,
  );

  // --create-spec --apply appends a second spec without false [tree-disconnected] warnings
  const createSpecRes = await captureCli(
    [
      "tree",
      "route",
      "--class",
      "Duelist",
      "--ascendancy",
      "Master at Arms",
      "--shared",
      "56910",
      "--ws1",
      "50609",
      "--spec-title",
      "Stage 2 Alt",
      "--create-spec",
      "--apply",
      "--autonomous",
      "--json",
    ],
    { runtimeDir, env },
  );
  assert.equal(createSpecRes.code, 0, createSpecRes.stdout + createSpecRes.stderr);
  const createSpecBody = parseJsonObj(createSpecRes.stdout);
  assert.ok(isRecord(createSpecBody.applyResult));
  assert.equal(createSpecBody.applyResult.addedSpecCount, 1);
  assert.equal(createSpecBody.applyResult.droppedNodeIds, undefined);
  const createSpecWarnings = Array.isArray(createSpecBody.applyResult.warnings)
    ? createSpecBody.applyResult.warnings.filter((w): w is string => typeof w === "string")
    : [];
  assert.equal(
    createSpecWarnings.some((w) => w.includes("[tree-disconnected]")),
    false,
    `Unexpected [tree-disconnected] warning on --create-spec: ${JSON.stringify(createSpecWarnings)}`,
  );

  // Committed what-if apply --spec tree.replace --apply mutates tree cleanly and undo restores it
  const commitWhatIfRes = await captureCli(
    ["what-if", "apply", "--spec", whatIfSpec, "--apply", "--autonomous", "--json"],
    { runtimeDir, env },
  );
  assert.equal(commitWhatIfRes.code, 0, commitWhatIfRes.stdout + commitWhatIfRes.stderr);
  assert.equal(parseJsonObj(commitWhatIfRes.stdout).applied, true);

  const treeAfterCommit = parseJsonObj(
    (await captureCli(["tree", "--json"], { runtimeDir, env })).stdout,
  );
  assert.equal(
    Array.isArray(treeAfterCommit.allocatedNodes) ? treeAfterCommit.allocatedNodes.length : -1,
    sharedArr.length + ws1Expected.length,
  );

  const undoCommitRes = await captureCli(["undo", "--json"], { runtimeDir, env });
  assert.equal(undoCommitRes.code, 0, undoCommitRes.stdout + undoCommitRes.stderr);
  const treeAfterUndoCommit = parseJsonObj(
    (await captureCli(["tree", "--json"], { runtimeDir, env })).stdout,
  );
  assert.equal(
    Array.isArray(treeAfterUndoCommit.allocatedNodes)
      ? treeAfterUndoCommit.allocatedNodes.length
      : -1,
    baselineAllocCount,
  );
}

async function verifyLiveBatchActiveSpecAndNoOp(params: {
  readonly runtimeDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
}): Promise<void> {
  const { runtimeDir, env } = params;
  const batchDoc = JSON.stringify({
    class: "Duelist",
    ascendancy: "Master at Arms",
    stages: [
      { title: "Starter", shared: [56910, 50042], ws1: [50609] },
      { title: "Batch Endgame", shared: [56910, 44605, 50042], ws1: [50609], ws2: [44836] },
    ],
  });
  // Combining --spec-index with multi-stage batch --apply fails closed with POE2-INVALID-ARGS
  const badSpecIdx = await captureCli(
    ["tree", "route", "--spec", batchDoc, "--spec-index", "1", "--apply", "--autonomous", "--json"],
    { runtimeDir, env },
  );
  assert.equal(badSpecIdx.code, 1);
  assert.ok(
    badSpecIdx.stdout.includes("POE2-INVALID-ARGS") ||
      badSpecIdx.stderr.includes("POE2-INVALID-ARGS"),
  );

  // Batch --apply --active-spec 3 activates the newly appended "Batch Endgame" spec (Starter + Stage 2 Alt + Batch Endgame)
  const batchApply = await captureCli(
    [
      "tree",
      "route",
      "--spec",
      batchDoc,
      "--active-spec",
      "3",
      "--apply",
      "--autonomous",
      "--json",
    ],
    { runtimeDir, env },
  );
  assert.equal(batchApply.code, 0, batchApply.stdout + batchApply.stderr);
  const batchBody = parseJsonObj(batchApply.stdout);
  assert.ok(isRecord(batchBody.applyResult));
  assert.equal(batchBody.applyResult.applied, true);
  assert.equal(batchBody.applyResult.activeSpecIndex, 3);
  assert.equal(batchBody.applyResult.droppedNodeIds, undefined);

  // Re-applying identical batch with same activeSpec returns POE2-NO-OP
  const batchNoOp = await captureCli(
    [
      "tree",
      "route",
      "--spec",
      batchDoc,
      "--active-spec",
      "3",
      "--apply",
      "--autonomous",
      "--json",
    ],
    { runtimeDir, env },
  );
  assert.equal(batchNoOp.code, 1);
  assert.ok(batchNoOp.stdout.includes("POE2-NO-OP") || batchNoOp.stderr.includes("POE2-NO-OP"));
}

describe("@pob4agents/pob2-cli tree route, steiner, data tree --id, and live apply", () => {
  const assetsDir = locatePoe2Assets().assetsRoot;

  it("solves Duelist / Master at Arms 3-WS route offline, validates, emits XML snippet, and handles batch --spec", async () => {
    const env = { POB2_NO_CHANGELOG_NOTICE: "1", POB2_ASSETS_DIR: assetsDir };
    const routeRes = await captureCli(
      [
        "tree",
        "route",
        "--class",
        "Duelist",
        "--ascendancy",
        "Master at Arms",
        "--shared",
        "56910,44605,50042",
        "--ws1",
        "50609",
        "--ws2",
        "44836",
        "--ws3",
        "41210",
        "--xml-snippet",
        "--json",
      ],
      { env },
    );
    assert.equal(routeRes.code, 0, routeRes.stderr);
    const body = parseJsonObj(routeRes.stdout);
    assert.equal(body.ok, true);
    assert.equal(body.topologySource, "bundled_tree_1_0");
    assert.ok(typeof body.xmlSnippet === "string" && body.xmlSnippet.includes("<WeaponSet3"));
    const shared = Array.isArray(body.shared) ? body.shared : [];
    const ws1 = Array.isArray(body.ws1) ? body.ws1 : [];
    const ws2 = Array.isArray(body.ws2) ? body.ws2 : [];
    const ws3 = Array.isArray(body.ws3) ? body.ws3 : [];
    assert.ok(shared.includes(50986) && shared.includes(50042));
    assert.ok(ws1.includes(50609) && ws2.includes(44836) && ws3.includes(41210));

    // Offline --validate passes on routed result
    const valRes = await captureCli(
      [
        "tree",
        "route",
        "--class",
        "Duelist",
        "--ascendancy",
        "Master at Arms",
        "--shared",
        shared.join(","),
        "--ws1",
        ws1.join(","),
        "--ws2",
        ws2.join(","),
        "--ws3",
        ws3.join(","),
        "--validate",
        "--json",
      ],
      { env },
    );
    assert.equal(valRes.code, 0, valRes.stderr);
    const valBody = parseJsonObj(valRes.stdout);
    assert.equal(valBody.ok, true);
    assert.equal(valBody.validatedOnly, true);

    // Multi-stage batch --spec
    const batchSpec = JSON.stringify({
      class: "Duelist",
      ascendancy: "Master at Arms",
      stages: [
        { title: "Stage 1", shared: [56910], ws1: [50609] },
        {
          title: "Stage 2",
          shared: [56910, 44605, 50042],
          ws1: [50609],
          ws2: [44836],
          ws3: [41210],
        },
      ],
    });
    const batchRes = await captureCli(["tree", "route", "--spec", batchSpec, "--json"], { env });
    assert.equal(batchRes.code, 0, batchRes.stderr);
    const batchBody = parseJsonObj(batchRes.stdout);
    assert.equal(batchBody.ok, true);
    assert.equal(batchBody.mode, "route-batch");
    assert.ok(Array.isArray(batchBody.stages) && batchBody.stages.length === 2);

    // Single-stage --spec merges CLI --spec-title and --forbid, and --live extracts className even with 0 nodes
    const liveRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-route-live0-"));
    const liveToken = "test-route-live0-token";
    const liveSrv = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if (req.headers[TOKEN_HEADER.toLowerCase()] !== liveToken) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            result: { className: "Duelist", ascendClassName: "None", allocatedNodes: [] },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => liveSrv.listen(0, "127.0.0.1", () => resolve()));
    try {
      const addr = liveSrv.address();
      assert.ok(addr !== null && typeof addr === "object");
      writeDaemonState(liveRuntime, {
        game: "poe2",
        protocol: DAEMON_PROTOCOL_VERSION,
        cli_version: CLI_VERSION,
        pid: process.pid,
        host: "127.0.0.1",
        port: addr.port,
        token: liveToken,
        started_at: new Date().toISOString(),
        pob_dir: liveRuntime,
      });
      const singleSpecRes = await captureCli(
        [
          "tree",
          "route",
          "--live",
          "--spec",
          JSON.stringify({ shared: [56910] }),
          "--spec-title",
          "Live Zero",
          "--xml-snippet",
          "--json",
        ],
        { env: { ...env, POB2_RUNTIME_DIR: liveRuntime } },
      );
      assert.equal(singleSpecRes.code, 0, singleSpecRes.stderr);
      const singleSpecBody = parseJsonObj(singleSpecRes.stdout);
      assert.equal(singleSpecBody.ok, true);
      assert.ok(
        Array.isArray(singleSpecBody.shared) && singleSpecBody.shared.includes(50986),
        "Expected Duelist class start #50986 resolved from --live className on 0-node build",
      );
      assert.ok(
        typeof singleSpecBody.xmlSnippet === "string" &&
          singleSpecBody.xmlSnippet.includes('title="Live Zero"') &&
          singleSpecBody.xmlSnippet.includes('classId="3"'),
      );
    } finally {
      await new Promise<void>((resolve) => liveSrv.close(() => resolve()));
      fs.rmSync(liveRuntime, { recursive: true, force: true });
    }
  });

  it("enforces rc=1 on --validate failure, wsCap=24 without #50042, non-WS3 --ws3 block, and full tree route --help summary", async () => {
    const env = { POB2_NO_CHANGELOG_NOTICE: "1", POB2_ASSETS_DIR: assetsDir };

    // Offline --validate failure exits rc=1 with structured error envelope & full diagnostics in details
    const badValRes = await captureCli(
      ["tree", "route", "--class", "Duelist", "--shared", "50986,41210", "--validate", "--json"],
      { env },
    );
    assert.equal(badValRes.code, 1, `Expected rc=1 on --validate failure: ${badValRes.stdout}`);
    const badValBody = parseJsonObj(badValRes.stdout);
    assert.equal(badValBody.ok, false);
    assert.equal(badValBody.code, "POE2-INVALID-ARGS");
    assert.ok(isRecord(badValBody.details));
    assert.equal(badValBody.details.validatedOnly, true);
    assert.ok(
      isRecord(badValBody.details.validation) &&
        Array.isArray(badValBody.details.validation.droppedIfLoaded) &&
        badValBody.details.validation.droppedIfLoaded.includes(41210),
    );

    // Master at Arms without #50042 defaults wsCap to 24 (weaponSetCount=2) and blocks --ws3
    const maaNoManifoldRes = await captureCli(
      [
        "tree",
        "route",
        "--class",
        "Duelist",
        "--ascendancy",
        "Master at Arms",
        "--shared",
        "56910",
        "--json",
      ],
      { env },
    );
    assert.equal(maaNoManifoldRes.code, 0, maaNoManifoldRes.stderr);
    const maaNoManifoldBody = parseJsonObj(maaNoManifoldRes.stdout);
    assert.ok(isRecord(maaNoManifoldBody.points));
    assert.equal(maaNoManifoldBody.points.wsCap, 24);
    assert.equal(maaNoManifoldBody.points.weaponSetCount, 2);

    const noWs3Res = await captureCli(
      [
        "tree",
        "route",
        "--class",
        "Duelist",
        "--ascendancy",
        "Master at Arms",
        "--shared",
        "56910",
        "--ws3",
        "41210",
        "--json",
      ],
      { env },
    );
    assert.equal(noWs3Res.code, 1, noWs3Res.stdout);
    assert.equal(parseJsonObj(noWs3Res.stdout).code, "POE2-INVALID-ARGS");

    // tree route --help lists key flags and strict --spec schema summary
    const helpRes = await captureCli(["tree", "route", "--help"], { env });
    assert.equal(helpRes.code, 0, helpRes.stderr);
    for (const tok of [
      "--spec",
      "--spec-title",
      "--create-spec",
      "--spec-index",
      "--active-spec",
      "--validate",
      "--live",
      "--ws-cap",
      "--auto-promote-bridges",
    ]) {
      assert.ok(
        helpRes.stdout.includes(tok),
        `tree route --help missing ${tok}:\n${helpRes.stdout}`,
      );
    }
  });

  it("supports offline tree steiner (--from, --forbid, --weapon-set-eligible, --spec) and prints addedNodeIds + unreachableTargets in live Markdown", async () => {
    const env = { POB2_NO_CHANGELOG_NOTICE: "1", POB2_ASSETS_DIR: assetsDir };
    const offRes = await captureCli(
      ["tree", "steiner", "--from", "Duelist", "--targets", "56910,9085", "--weapon-set-eligible"],
      { env },
    );
    assert.equal(offRes.code, 0, offRes.stderr);
    assert.ok(offRes.stdout.includes("56910"), offRes.stdout);
    assert.ok(offRes.stdout.includes("Unreachable targets: [9085]"), offRes.stdout);

    // Batch steiner --spec
    const batchSpec = JSON.stringify({
      from: "Duelist",
      queries: [
        { label: "BH", targets: [56910] },
        { label: "Remorse", targets: [44605] },
      ],
    });
    const batchRes = await captureCli(["tree", "steiner", "--spec", batchSpec, "--json"], { env });
    assert.equal(batchRes.code, 0, batchRes.stderr);
    const batchBody = parseJsonObj(batchRes.stdout);
    assert.equal(batchBody.mode, "steiner-batch");
    assert.ok(Array.isArray(batchBody.results) && batchBody.results.length === 2);

    // Live daemon default Markdown regression: prints addedNodeIds and unreachableTargets
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-steiner-md-"));
    const token = "test-steiner-md-token";
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer | string) =>
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, "utf8")),
      );
      req.on("end", () => {
        if (req.headers[TOKEN_HEADER.toLowerCase()] !== token) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            result: {
              ok: true,
              game: "poe2",
              mode: "steiner",
              algorithm: "exact_dreyfus_wagner",
              totalPoints: 3,
              addedNodeIds: [101, 102, 103],
              unreachableTargets: [9085],
              connectedTargets: [103],
              targetNodeIds: [103, 9085],
            },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const addr = server.address();
      assert.ok(addr !== null && typeof addr === "object");
      writeDaemonState(runtimeDir, {
        game: "poe2",
        protocol: DAEMON_PROTOCOL_VERSION,
        cli_version: CLI_VERSION,
        pid: process.pid,
        host: "127.0.0.1",
        port: addr.port,
        token,
        started_at: new Date().toISOString(),
        pob_dir: runtimeDir,
      });
      const liveMd = await captureCli(["tree", "steiner", "--targets", "103,9085"], {
        env: { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(liveMd.code, 0, liveMd.stderr);
      assert.ok(liveMd.stdout.includes("-> [101, 102, 103]"), liveMd.stdout);
      assert.ok(liveMd.stdout.includes("Unreachable targets: [9085]"), liveMd.stdout);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("supports daemon-free data tree --id and --neighbors, and rejects invalid IDs or flags on other kinds", async () => {
    const env = { POB2_NO_CHANGELOG_NOTICE: "1", POB2_ASSETS_DIR: assetsDir };
    const okRes = await captureCli(
      ["data", "tree", "--id", "56910,9085,56910", "--neighbors", "--json"],
      { env },
    );
    assert.equal(okRes.code, 0, okRes.stderr);
    const body = parseJsonObj(okRes.stdout);
    assert.equal(body.count, 2);
    const items = Array.isArray(body.items) ? body.items : [];
    assert.equal(isRecord(items[0]) ? items[0].nodeId : 0, 56910);
    assert.equal(isRecord(items[0]) ? items[0].weaponSetEligible : null, true);
    assert.equal(isRecord(items[1]) ? items[1].nodeId : 0, 9085);
    assert.equal(isRecord(items[1]) ? items[1].weaponSetEligible : null, false);

    const badId = await captureCli(["data", "tree", "--id", "0,-5"], { env });
    assert.equal(badId.code, 1);

    const badKind = await captureCli(["data", "gem", "--id", "56910"], { env });
    assert.equal(badKind.code, 1);
  });

  it("live PoB2 v0.26.0 round-trip: tree route --apply commits 3-WS with 0 dropped nodes, undo reverts, and what-if tree.replace dry-run leaves zero residue", {
    timeout: 120_000,
  }, async (t) => {
    const engineDir = resolveLiveEngineDir();
    if (engineDir.length === 0) {
      t.skip("Local PoB2 v0.26.0 engine not installed");
      return;
    }

    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-route-live-"));
    const xmlFile = path.join(runtimeDir, "duelist.xml");
    fs.writeFileSync(xmlFile, DUELIST_BASE_XML, "utf8");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: engineDir,
      POB2_ASSETS_DIR: assetsDir,
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    const daemon = await startDaemonServer({
      runtimeDir,
      engineDir,
      assetsDir,
      env,
      port: 0,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });
    try {
      // 1. Load Duelist / Master at Arms starter build
      const loadRes = await captureCli(["load", `@${xmlFile}`, "--json"], { runtimeDir, env });
      assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

      // 2a. Unacknowledged tree route --apply on Master at Arms (Manifold Master core red-text)
      //     fails closed with exit 2 and RED_TEXT_GATE_REQUIRED.
      const route3WsArgs = [
        "tree",
        "route",
        "--class",
        "Duelist",
        "--ascendancy",
        "Master at Arms",
        "--shared",
        "56910,44605,50042",
        "--ws1",
        "50609",
        "--ws2",
        "44836",
        "--ws3",
        "41210",
        "--apply",
        "--json",
      ];
      const blockedApplyRes = await captureCli(route3WsArgs, { runtimeDir, env });
      assert.equal(blockedApplyRes.code, 2, blockedApplyRes.stdout + blockedApplyRes.stderr);
      assert.equal(parseJsonObj(blockedApplyRes.stdout).code, "RED_TEXT_GATE_REQUIRED");

      // 2b. Route + atomic --apply --autonomous for Shared + WS1 + WS2 + WS3
      const applyRes = await captureCli([...route3WsArgs, "--autonomous"], { runtimeDir, env });
      assert.equal(applyRes.code, 0, applyRes.stdout + applyRes.stderr);
      const applyBody = parseJsonObj(applyRes.stdout);
      assert.equal(applyBody.ok, true);
      assert.ok(isRecord(applyBody.applyResult));
      assert.equal(applyBody.applyResult.applied, true);
      assert.equal(applyBody.applyResult.droppedNodeIds, undefined);

      // 3. Verify live PoB2 engine accepted 100% of nodes with exact WS1/WS2/WS3 counts
      const treeAfter = await captureCli(["tree", "--json"], { runtimeDir, env });
      assert.equal(treeAfter.code, 0, treeAfter.stdout + treeAfter.stderr);
      const treeBody = parseJsonObj(treeAfter.stdout);
      const allocAfter = Array.isArray(treeBody.allocatedNodes) ? treeBody.allocatedNodes : [];
      const expectedAll = Array.isArray(applyBody.allAllocated) ? applyBody.allAllocated : [];
      for (const id of expectedAll) {
        assert.ok(allocAfter.includes(id), `Engine dropped routed node #${String(id)}`);
      }
      const ws1Expected = Array.isArray(applyBody.ws1) ? applyBody.ws1 : [];
      const ws2Expected = Array.isArray(applyBody.ws2) ? applyBody.ws2 : [];
      const ws3Expected = Array.isArray(applyBody.ws3) ? applyBody.ws3 : [];
      const wsState = isRecord(treeBody.weaponSetState) ? treeBody.weaponSetState : {};
      const nodeModes = isRecord(wsState.nodeModes)
        ? wsState.nodeModes
        : isRecord(treeBody.nodeModes)
          ? treeBody.nodeModes
          : {};
      for (const id of ws1Expected) assert.equal(nodeModes[String(id)], 1);
      for (const id of ws2Expected) assert.equal(nodeModes[String(id)], 2);
      for (const id of ws3Expected) assert.equal(nodeModes[String(id)], 3);

      // 4. Re-applying identical allocation fails fast with POE2-NO-OP
      const noopRes = await captureCli([...route3WsArgs, "--autonomous"], { runtimeDir, env });
      assert.equal(noopRes.code, 1);
      assert.ok(noopRes.stdout.includes("POE2-NO-OP") || noopRes.stderr.includes("POE2-NO-OP"));

      // 4b. Re-applying a non-ascendancy-node route on an ascended build returns POE2-NO-OP (not removedNodeIds:[62386])
      const noAscArgs = [
        "tree",
        "route",
        "--class",
        "Duelist",
        "--ascendancy",
        "Master at Arms",
        "--shared",
        "56910",
        "--ws1",
        "50609",
        "--apply",
        "--autonomous",
        "--json",
      ];
      const noAscFirst = await captureCli(noAscArgs, { runtimeDir, env });
      assert.equal(noAscFirst.code, 0, noAscFirst.stdout + noAscFirst.stderr);
      const noAscSecond = await captureCli(noAscArgs, { runtimeDir, env });
      assert.equal(noAscSecond.code, 1, noAscSecond.stdout + noAscSecond.stderr);
      assert.ok(
        noAscSecond.stdout.includes("POE2-NO-OP") || noAscSecond.stderr.includes("POE2-NO-OP"),
      );
      // Restore full 3-WS allocation before downstream steps
      const restoreFull = await captureCli(["undo", "--json"], { runtimeDir, env });
      assert.equal(restoreFull.code, 0, restoreFull.stdout + restoreFull.stderr);

      // 5. Dry-run rollback, --create-spec --apply, and committed what-if tree.replace + undo
      const sharedArr = Array.isArray(applyBody.shared) ? applyBody.shared : [];
      await verifyCreateSpecAndWhatIfReplace({
        runtimeDir,
        env,
        sharedArr,
        ws1Expected,
        baselineAllocCount: allocAfter.length,
      });

      // 5b. Batch multi-stage --spec --apply --active-spec activation + POE2-NO-OP idempotency
      await verifyLiveBatchActiveSpecAndNoOp({ runtimeDir, env });

      // 6. Undo reverts back to starter build
      const undoRes = await captureCli(["undo", "--json"], { runtimeDir, env });
      assert.equal(undoRes.code, 0, undoRes.stdout + undoRes.stderr);
    } finally {
      await daemon.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
