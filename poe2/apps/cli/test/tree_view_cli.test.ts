// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { decodePoe2DbTreeUrl } from "@pob4agents/analyzer";
import { isRecord, TOKEN_HEADER, xmlToShareCode } from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { HttpTransport } from "@pob4agents/platform";
import { CLI_VERSION, writeDaemonState } from "@pob4agents/pob2-cli";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import {
  buildBrowserOpenCommand,
  openTargetInBrowser,
} from "../src/cli/commands/builds/tree_viz_open.js";
import {
  finalizeTreeCommandViz,
  loadLastTreeScene,
  resolveLastTreeScenePath,
  saveLastTreeScene,
} from "../src/cli/commands/builds/tree_viz_store.js";
import type { BrowserOpenRequest, CliCommandContext } from "../src/cli/types.js";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 240)}`);
  return parsed;
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeShareXml(withWs3: boolean): string {
  const ws3Tag = withWs3 ? '<WeaponSet3 nodes="50609"/>' : "";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    '  <Build level="90" targetVersion="0_1" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1"/>',
    `  <Tree activeSpec="1"><Spec title="Default" treeVersion="1_0" classId="3" ascendClassId="1" nodes="50986,56910">${ws3Tag}</Spec></Tree>`,
    '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
    '  <Items activeItemSet="1" weaponSet="1"><ItemSet id="1" weaponSet="1"/></Items>',
    '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
    "</PathOfBuilding2>",
  ].join("\n");
}

async function startMockRpcServer(
  runtimeDir: string,
  responder: (action: string, params: Record<string, unknown>) => Record<string, unknown>,
): Promise<{ readonly close: () => Promise<void> }> {
  const token = "mock-tree-view-token";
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
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const parsedBody: unknown = rawBody.length > 0 ? JSON.parse(rawBody) : {};
      const bodyObj = isRecord(parsedBody) ? parsedBody : {};
      const action = typeof bodyObj.action === "string" ? bodyObj.action : "";
      const params = isRecord(bodyObj.params) ? bodyObj.params : {};
      const result = responder(action, params);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, game: "poe2", result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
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
  return {
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("pob2 tree view CLI: --last, --viz, Layer 0 anchors, multi-jewel, --poe2db, --open seam", () => {
  const assetsDir = locatePoe2Assets().assetsRoot;
  assert.ok(assetsDir !== undefined && assetsDir.length > 0, "expected bundled PoE2 assets");

  it("renders offline tree view (--nodes, --html, --svg, --json), switches 175 isSwitchable nodes by class, and rejects --png", async () => {
    const tmp = makeTempDir("pob2-tree-view-offline-");
    const runtimeDir = path.join(tmp, "rt");
    const htmlOut = path.join(tmp, "out", "duelist.html");
    const svgOut = path.join(tmp, "out", "duelist.svg");
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ASSETS_DIR: assetsDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    try {
      const duelistRes = await captureCli(
        [
          "tree",
          "view",
          "--nodes",
          "50986,59915,41210,56910",
          "--class",
          "Duelist",
          "--ascendancy",
          "Master at Arms",
          "--html",
          htmlOut,
          "--svg",
          svgOut,
          "--json",
        ],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(duelistRes.code, 0, duelistRes.stderr);
      const duelistJson = parseJsonObj(duelistRes.stdout);
      assert.equal(duelistJson.ok, true);
      assert.equal(duelistJson.mode, "view");
      assert.equal(duelistJson.className, "Duelist");
      assert.equal(duelistJson.ascendClassName, "Master at Arms");
      assert.ok(fs.existsSync(htmlOut), "HTML file should be written");
      assert.ok(fs.existsSync(svgOut), "SVG file should be written");
      const htmlText = fs.readFileSync(htmlOut, "utf8");
      const svgText = fs.readFileSync(svgOut, "utf8");
      assert.ok(htmlText.includes("<!DOCTYPE html>"));
      assert.ok(svgText.startsWith("<svg ") && svgText.endsWith("</svg>"));
      assert.equal(svgText.includes("NaN"), false);

      // Compare isSwitchable node #41210 anchor displayName between Duelist and Mercenary.
      const mercRes = await captureCli(
        ["tree", "view", "--nodes", "41210", "--class", "Mercenary", "--json"],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(mercRes.code, 0, mercRes.stderr);
      const duelist41210Res = await captureCli(
        ["tree", "view", "--nodes", "41210", "--class", "Duelist", "--json"],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(duelist41210Res.code, 0, duelist41210Res.stderr);
      const dAnchors = parseJsonObj(duelist41210Res.stdout).anchors;
      const mAnchors = parseJsonObj(mercRes.stdout).anchors;
      assert.ok(Array.isArray(dAnchors) && Array.isArray(mAnchors));
      const dFirst = isRecord(dAnchors[0]) ? dAnchors[0] : {};
      const mFirst = isRecord(mAnchors[0]) ? mAnchors[0] : {};
      assert.notEqual(dFirst.displayName, mFirst.displayName);

      // tree view explicitly forbids --png.
      const pngRes = await captureCli(["tree", "view", "--nodes", "56910", "--png", "--json"], {
        cwd: tmp,
        runtimeDir,
        env,
      });
      assert.equal(pngRes.code, 1);
      assert.equal(parseJsonObj(pngRes.stdout).code, "POE2-INVALID-ARGS");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports repeatable --jewel overlays, computes overlap hotspots, and advises --html --open on --poe2db", async () => {
    const tmp = makeTempDir("pob2-tree-view-jewel-");
    const runtimeDir = path.join(tmp, "rt");
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ASSETS_DIR: assetsDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };
    try {
      const res = await captureCli(
        [
          "tree",
          "view",
          "--class",
          "Duelist",
          "--nodes",
          "50986,58953,38296,32671",
          "--jewel",
          "58953:ring_large",
          "--jewel",
          "38296:large",
          "--jewel",
          "32671:large",
          "--poe2db",
          "--json",
        ],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(res.code, 0, res.stderr);
      const json = parseJsonObj(res.stdout);
      assert.equal(json.jewelCount, 3);
      assert.ok(isRecord(json.poe2db));
      assert.equal(json.poe2db.mode, "offline_tree_url");
      assert.equal(json.poe2db.recommendLocalHtml, true);
      assert.equal(json.poe2db.adviseHtmlCommand, "pob2 tree view --html --open");
      assert.ok(Array.isArray(json.poe2db.omittedVisualFeatures));
      assert.ok(json.poe2db.omittedVisualFeatures.includes("jewel_dual_rings"));
      assert.ok(json.poe2db.omittedVisualFeatures.includes("jewel_circles"));

      // Markdown output also surfaces the advisory for --html --open.
      const mdRes = await captureCli(
        [
          "tree",
          "view",
          "--class",
          "Duelist",
          "--jewel",
          "58953:ring_large",
          "--jewel",
          "38296:large",
          "--poe2db",
        ],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(mdRes.code, 0, mdRes.stderr);
      assert.ok(mdRes.stdout.includes("pob2 tree view --html --open"), mdRes.stdout);
      assert.ok(mdRes.stdout.includes("方位地标 (Layer 0)"), mdRes.stdout);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("persists last_tree_scene.json, appends Layer 0 anchors without breaking --json, supports --viz, --last, and --diff", async () => {
    const tmp = makeTempDir("pob2-tree-last-");
    const runtimeDir = path.join(tmp, "rt");
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ASSETS_DIR: assetsDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };
    try {
      // 1. tree route persists last_tree_scene.json and appends Layer 0 anchors in Markdown.
      const routeMd = await captureCli(
        [
          "tree",
          "route",
          "--class",
          "Duelist",
          "--ascendancy",
          "Master at Arms",
          "--shared",
          "56910,50042",
          "--ws1",
          "50609",
        ],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(routeMd.code, 0, routeMd.stderr);
      assert.ok(routeMd.stdout.includes("方位地标 (Layer 0)"), routeMd.stdout);
      assert.ok(routeMd.stdout.includes("点钟"), routeMd.stdout);
      assert.ok(fs.existsSync(path.join(runtimeDir, "last_tree_scene.json")));

      // 2. tree view --last (and bare tree view) reads persisted scene cleanly.
      const viewLast = await captureCli(["tree", "view", "--last", "--json"], {
        cwd: tmp,
        runtimeDir,
        env,
      });
      assert.equal(viewLast.code, 0, viewLast.stderr);
      const lastJson = parseJsonObj(viewLast.stdout);
      assert.equal(lastJson.className, "Duelist");
      assert.equal(lastJson.ascendClassName, "Master at Arms");
      assert.ok(String(lastJson.source).includes("tree route"));

      // 3. tree view --diff against --last with new --nodes computes added/removed/kept.
      const diffRes = await captureCli(
        ["tree", "view", "--diff", "--nodes", "50986,59915,41210", "--json"],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(diffRes.code, 0, diffRes.stderr);
      const diffJson = parseJsonObj(diffRes.stdout);
      assert.ok(isRecord(diffJson.diff));
      assert.ok(Number(diffJson.diff.addedCount) + Number(diffJson.diff.removedCount) > 0);

      // 4. tree steiner --viz emits valid JSON with viz attachment and renders HTML.
      const steinerViz = await captureCli(
        ["tree", "steiner", "--from", "Duelist", "--targets", "56910", "--viz", "--json"],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(steinerViz.code, 0, steinerViz.stderr);
      const steinerJson = parseJsonObj(steinerViz.stdout);
      assert.equal(steinerJson.mode, "steiner");
      assert.ok(isRecord(steinerJson.viz));
      const htmlPath = String(steinerJson.viz.htmlPath);
      assert.ok(fs.existsSync(htmlPath), `expected --viz HTML at ${htmlPath}`);

      // 5. Without --viz, --json stays clean (no viz key injected).
      const steinerPlain = await captureCli(
        ["tree", "steiner", "--from", "Duelist", "--targets", "56910", "--json"],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(steinerPlain.code, 0, steinerPlain.stderr);
      const plainJson = parseJsonObj(steinerPlain.stdout);
      assert.equal("viz" in plainJson, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reuses shareBuildToPoe2Db for online non-WS3 full builds and falls back to offline v7 for WS3", async () => {
    const tmp = makeTempDir("pob2-tree-poe2db-");
    const runtimeDir = path.join(tmp, "rt");
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ASSETS_DIR: assetsDir,
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    let shareCalls = 0;
    const mockTransport: HttpTransport = async (req) => {
      shareCalls += 1;
      assert.ok(req.url.includes("poe2db.tw"));
      return {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: Buffer.from("https://poe2db.tw/pob/mockShare123\n", "utf8"),
      };
    };

    let includeWs3 = false;
    const daemon = await startMockRpcServer(runtimeDir, (action) => {
      if (action === "tree") {
        return {
          ok: true,
          game: "poe2",
          classId: 3,
          className: "Duelist",
          ascendClassId: 1,
          ascendClassName: "Master at Arms",
          allocatedNodes: [50986, 56910],
          weaponSetState: includeWs3 ? { nodeModes: { "50609": 3 } } : { nodeModes: {} },
          overrides: {},
        };
      }
      if (action === "export") {
        return {
          ok: true,
          game: "poe2",
          code: xmlToShareCode(makeShareXml(includeWs3)),
        };
      }
      if (action === "tree_jewel_radar") {
        return {
          ok: true,
          game: "poe2",
          topologySource: "bridge_runtime",
          discoveredSocketCount: 1,
          stage2EvaluatedCount: 1,
          r01Disclosure: "R-01",
          overlapHotspots: [],
          candidates: [
            {
              rank: 1,
              jewelFamily: "Controlled Metamorphosis",
              socketNodeId: 58953,
              radiusTier: "ring_large",
              allocated: false,
              prefilterScore: 10,
              affectedNodeCount: 5,
              allocatedInRadiusCount: 2,
              unallocatedNotablesInRadius: [],
              evaluatedInStage2: true,
              deltaDpsPct: 4.2,
              deltaEhpPct: 0.5,
            },
          ],
        };
      }
      return { ok: true, game: "poe2" };
    });

    try {
      // Run jewel-radar first so last_tree_scene.json has a live-build dual-ring scene.
      const radarRes = await captureCli(["tree", "jewel-radar", "--json"], {
        cwd: tmp,
        runtimeDir,
        env,
      });
      assert.equal(radarRes.code, 0, radarRes.stderr);

      // Online non-WS3 full build -> reuses shareBuildToPoe2Db AND advises --html --open for dual ring.
      const onlineRes = await captureCli(["tree", "view", "--last", "--poe2db", "--json"], {
        cwd: tmp,
        runtimeDir,
        env,
        httpTransport: mockTransport,
      });
      assert.equal(onlineRes.code, 0, onlineRes.stderr);
      const onlineJson = parseJsonObj(onlineRes.stdout);
      assert.ok(isRecord(onlineJson.poe2db));
      assert.equal(onlineJson.poe2db.mode, "online_full_build");
      assert.equal(onlineJson.poe2db.url, "https://poe2db.tw/cn/pob/mockShare123");
      assert.equal(onlineJson.poe2db.recommendLocalHtml, true);
      assert.equal(onlineJson.poe2db.adviseHtmlCommand, "pob2 tree view --html --open");
      assert.equal(shareCalls, 1);

      // WS3 present -> bypasses shareBuildToPoe2Db and encodes offline v7 URL carrying WS3.
      includeWs3 = true;
      await captureCli(["tree", "jewel-radar", "--json"], { cwd: tmp, runtimeDir, env });
      const ws3Res = await captureCli(["tree", "view", "--last", "--poe2db", "--json"], {
        cwd: tmp,
        runtimeDir,
        env,
        httpTransport: mockTransport,
      });
      assert.equal(ws3Res.code, 0, ws3Res.stderr);
      const ws3Json = parseJsonObj(ws3Res.stdout);
      assert.ok(isRecord(ws3Json.poe2db));
      assert.equal(ws3Json.poe2db.mode, "offline_tree_url");
      assert.equal(ws3Json.poe2db.version, 7);
      assert.equal(shareCalls, 1, "WS3 scene must not upload via shareBuildToPoe2Db");
      const decoded = decodePoe2DbTreeUrl(String(ws3Json.poe2db.url));
      assert.equal(decoded.version, 7);
      assert.deepEqual(decoded.weaponSets.ws3, [50609]);
    } finally {
      await daemon.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("opens generated HTML via injectable argv-only browserOpener seam and builds shell-free commands per platform", async () => {
    const tmp = makeTempDir("pob2-tree-open-");
    const runtimeDir = path.join(tmp, "rt");
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ASSETS_DIR: assetsDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };
    const openedCalls: BrowserOpenRequest[] = [];
    try {
      const res = await captureCli(
        ["tree", "view", "--nodes", "50986,56910", "--html", "--open", "--json"],
        {
          cwd: tmp,
          runtimeDir,
          env,
          platform: "linux",
          browserOpener: (req) => {
            openedCalls.push(req);
            return { opened: true, command: req.command, args: req.args };
          },
        },
      );
      assert.equal(res.code, 0, res.stderr);
      assert.equal(openedCalls.length, 1);
      const call = openedCalls[0];
      assert.ok(call !== undefined);
      assert.equal(call.kind, "file");
      assert.equal(call.command, "xdg-open");
      assert.equal(call.args.length, 1);
      assert.ok(call.args[0]?.endsWith("tree_view.html"));
      assert.ok(fs.existsSync(call.target));

      // Verify argv-only commands across win32/darwin/linux (never cmd /c start).
      const winFile = buildBrowserOpenCommand(call.target, "file", "win32");
      assert.equal(winFile.command, "rundll32.exe");
      assert.equal(winFile.args[0], "url.dll,FileProtocolHandler");
      assert.ok(winFile.args[1]?.startsWith("file://"));

      const macUrl = buildBrowserOpenCommand(
        "https://poe2db.tw/cn/passive-skill-tree/abc",
        "url",
        "darwin",
      );
      assert.equal(macUrl.command, "open");
      assert.deepEqual(macUrl.args, ["https://poe2db.tw/cn/passive-skill-tree/abc"]);

      // Reject non-HTTPS URLs, C0/C1/Unicode line-break control chars, disallowed extensions, and UNC paths.
      assert.throws(() => buildBrowserOpenCommand("javascript:alert(1)", "url", "linux"));
      assert.throws(() =>
        buildBrowserOpenCommand("https://poe2db.tw/cn\nrm -rf /", "url", "linux"),
      );
      assert.throws(() =>
        buildBrowserOpenCommand("https://poe2db.tw/cn\u2028inject", "url", "linux"),
      );
      assert.throws(() =>
        buildBrowserOpenCommand("https://poe2db.tw/cn\u0085inject", "url", "linux"),
      );
      assert.throws(() => buildBrowserOpenCommand(path.join(tmp, "evil.exe"), "file", "win32"));
      assert.throws(() => buildBrowserOpenCommand(path.join(tmp, "evil.bat"), "file", "win32"));
      assert.throws(() => buildBrowserOpenCommand(path.join(tmp, "evil.sh"), "file", "linux"));
      assert.throws(() =>
        buildBrowserOpenCommand("\\\\attacker\\share\\view.html", "file", "win32"),
      );
      assert.throws(() => buildBrowserOpenCommand("//attacker/share/view.html", "file", "linux"));
      assert.throws(() =>
        buildBrowserOpenCommand("file://attacker/share/view.html", "file", "linux"),
      );

      // Allow .htm and .svg (case-insensitive) as file open targets.
      const htmCmd = buildBrowserOpenCommand(path.join(tmp, "view.HTM"), "file", "linux");
      assert.equal(htmCmd.command, "xdg-open");
      const svgCmd = buildBrowserOpenCommand(path.join(tmp, "view.svg"), "file", "darwin");
      assert.equal(svgCmd.command, "open");

      // openTargetInBrowser rejects symlinked files, directories, and missing files BEFORE browserOpener.
      let openerInvoked = false;
      const trackingOpener = (req: BrowserOpenRequest) => {
        openerInvoked = true;
        return { opened: true, command: req.command, args: req.args };
      };
      const symPath = path.join(tmp, "link.html");
      let createdFileSymlink = false;
      try {
        fs.symlinkSync(call.target, symPath);
        createdFileSymlink = true;
      } catch (err) {
        if (!(err instanceof Error && "code" in err && err.code === "EPERM")) {
          throw err;
        }
      }
      if (createdFileSymlink) {
        assert.throws(
          () =>
            openTargetInBrowser(symPath, "file", {
              platform: "linux",
              browserOpener: trackingOpener,
            }),
          /non-regular or symlinked/,
        );
      }
      const dirAsHtml = path.join(tmp, "dir.html");
      fs.mkdirSync(dirAsHtml);
      assert.throws(
        () =>
          openTargetInBrowser(dirAsHtml, "file", {
            platform: "linux",
            browserOpener: trackingOpener,
          }),
        /non-regular or symlinked/,
      );
      assert.throws(
        () =>
          openTargetInBrowser(path.join(tmp, "missing.html"), "file", {
            platform: "linux",
            browserOpener: trackingOpener,
          }),
        /missing or unreadable/,
      );
      assert.equal(
        openerInvoked,
        false,
        "browserOpener must never be called for unsafe file targets",
      );

      // handleTreeView enforces extension allowlist & UNC rejection before writing.
      const badHtmlRes = await captureCli(
        ["tree", "view", "--nodes", "56910", "--html", path.join(tmp, "bad.svg"), "--json"],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(badHtmlRes.code, 1);
      assert.equal(parseJsonObj(badHtmlRes.stdout).code, "POE2-INVALID-ARGS");
      assert.equal(fs.existsSync(path.join(tmp, "bad.svg")), false);

      const badSvgRes = await captureCli(
        ["tree", "view", "--nodes", "56910", "--svg", path.join(tmp, "bad.html"), "--json"],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(badSvgRes.code, 1);
      assert.equal(parseJsonObj(badSvgRes.stdout).code, "POE2-INVALID-ARGS");
      assert.equal(fs.existsSync(path.join(tmp, "bad.html")), false);

      const uncHtmlRes = await captureCli(
        ["tree", "view", "--nodes", "56910", "--html", "\\\\evil\\share\\view.html", "--json"],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(uncHtmlRes.code, 1);
      assert.equal(parseJsonObj(uncHtmlRes.stdout).code, "POE2-INVALID-ARGS");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("hardens loadLastTreeScene against symlinks, >2MiB files, prototype pollution, strictObject violations, and bad record keys", () => {
    const tmp = makeTempDir("pob2-tree-store-safe-");
    try {
      // Valid round-trip with positive-integer attrOverrides & variantOverrides keys.
      const validRt = path.join(tmp, "valid");
      const savedPath = saveLastTreeScene(validRt, {
        sourceCommand: "tree route",
        targetSlot: "compare",
        sceneInput: {
          title: "Valid Scene",
          allocated: [50986],
          attrOverrides: { "50986": "str" },
          variantOverrides: { "50986": 2 },
        },
      });
      assert.ok(savedPath !== null);
      const loaded = loadLastTreeScene(validRt);
      assert.ok(loaded !== null);
      assert.equal(loaded.targetSlot, "compare");
      assert.equal(loaded.sceneInput.attrOverrides?.["50986"], "str");
      assert.equal(loaded.sceneInput.variantOverrides?.["50986"], 2);

      // Symlink rejection (skip only symlink creation on unprivileged Windows EPERM).
      const symRt = path.join(tmp, "sym");
      fs.mkdirSync(symRt, { recursive: true });
      let createdStoreSymlink = false;
      try {
        fs.symlinkSync(savedPath, resolveLastTreeScenePath(symRt));
        createdStoreSymlink = true;
      } catch (err) {
        if (!(err instanceof Error && "code" in err && err.code === "EPERM")) {
          throw err;
        }
      }
      if (createdStoreSymlink) {
        assert.throws(() => loadLastTreeScene(symRt), /regular non-symlink/);
      }

      // Oversized (> 2 MiB) rejection.
      const bigRt = path.join(tmp, "big");
      fs.mkdirSync(bigRt, { recursive: true });
      fs.writeFileSync(resolveLastTreeScenePath(bigRt), " ".repeat(2_097_153), "utf8");
      assert.throws(() => loadLastTreeScene(bigRt), /exceeds the 2097152-byte limit/);

      // Prototype pollution key rejection before safeParse.
      const protoRt = path.join(tmp, "proto");
      fs.mkdirSync(protoRt, { recursive: true });
      fs.writeFileSync(
        resolveLastTreeScenePath(protoRt),
        '{"version":1,"sourceCommand":"tree route","savedAt":"2026-01-01T00:00:00Z","sceneInput":{"title":"X","__proto__":{"polluted":true}}}',
        "utf8",
      );
      assert.throws(() => loadLastTreeScene(protoRt), /forbidden object keys/);

      // Strict schema rejects unknown properties (top-level & nested).
      const extraRt = path.join(tmp, "extra");
      fs.mkdirSync(extraRt, { recursive: true });
      fs.writeFileSync(
        resolveLastTreeScenePath(extraRt),
        JSON.stringify({
          version: 1,
          sourceCommand: "tree route",
          savedAt: "2026-01-01T00:00:00Z",
          unexpectedTop: true,
          sceneInput: { title: "X" },
        }),
        "utf8",
      );
      assert.throws(() => loadLastTreeScene(extraRt), /failed schema validation/);

      // Non-positive-int keys in attrOverrides / variantOverrides are rejected.
      const badKeyRt = path.join(tmp, "badkey");
      fs.mkdirSync(badKeyRt, { recursive: true });
      fs.writeFileSync(
        resolveLastTreeScenePath(badKeyRt),
        JSON.stringify({
          version: 1,
          sourceCommand: "tree route",
          savedAt: "2026-01-01T00:00:00Z",
          sceneInput: { title: "X", attrOverrides: { "0": "str" } },
        }),
        "utf8",
      );
      assert.throws(() => loadLastTreeScene(badKeyRt), /failed schema validation/);

      const badVarRt = path.join(tmp, "badvar");
      fs.mkdirSync(badVarRt, { recursive: true });
      fs.writeFileSync(
        resolveLastTreeScenePath(badVarRt),
        JSON.stringify({
          version: 1,
          sourceCommand: "tree route",
          savedAt: "2026-01-01T00:00:00Z",
          sceneInput: { title: "X", variantOverrides: { abc: 1 } },
        }),
        "utf8",
      );
      assert.throws(() => loadLastTreeScene(badVarRt), /failed schema validation/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("isolates offline --nodes/--jewel views from corrupt last_tree_scene.json and clears stale ascendancy on --class override", async () => {
    const tmp = makeTempDir("pob2-tree-offline-iso-");
    const runtimeDir = path.join(tmp, "rt");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(resolveLastTreeScenePath(runtimeDir), "{corrupt json!!!", "utf8");
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ASSETS_DIR: assetsDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    try {
      // Offline --nodes and --jewel succeed without reading corrupt last_tree_scene.json.
      const nodesRes = await captureCli(["tree", "view", "--nodes", "50986,56910", "--json"], {
        cwd: tmp,
        runtimeDir,
        env,
      });
      assert.equal(nodesRes.code, 0, nodesRes.stderr);
      assert.equal(parseJsonObj(nodesRes.stdout).source, "offline_nodes");

      const jewelRes = await captureCli(["tree", "view", "--jewel", "58953:ring_large", "--json"], {
        cwd: tmp,
        runtimeDir,
        env,
      });
      assert.equal(jewelRes.code, 0, jewelRes.stderr);
      assert.equal(parseJsonObj(jewelRes.stdout).source, "offline_jewels");

      // Explicit --last or --diff still validates last_tree_scene.json and reports invalid JSON.
      const lastRes = await captureCli(["tree", "view", "--last", "--json"], {
        cwd: tmp,
        runtimeDir,
        env,
      });
      assert.equal(lastRes.code, 1);
      assert.equal(parseJsonObj(lastRes.stdout).code, "POE2-INVALID-ARGS");

      // Save Duelist / Master at Arms, then override --class Mercenary without --ascendancy.
      saveLastTreeScene(runtimeDir, {
        sourceCommand: "tree route",
        sceneInput: {
          title: "Saved Duelist",
          className: "Duelist",
          ascendClassName: "Master at Arms",
          classId: 3,
          ascendClassId: 1,
          allocated: [50986, 41210],
        },
      });
      const switchedRes = await captureCli(
        ["tree", "view", "--last", "--class", "Mercenary", "--json"],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(switchedRes.code, 0, switchedRes.stderr);
      const switchedJson = parseJsonObj(switchedRes.stdout);
      assert.equal(switchedJson.className, "Mercenary");
      assert.equal(
        "ascendClassName" in switchedJson,
        false,
        "stale ascendClassName must be cleared",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("uses savedDoc.targetSlot in --last --poe2db when --target/--slot omitted and skips loadBaseMapForCli on --json without --viz", async () => {
    const tmp = makeTempDir("pob2-tree-slot-json-");
    const runtimeDir = path.join(tmp, "rt");
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ASSETS_DIR: assetsDir,
      POB2_NO_CHANGELOG_NOTICE: "1",
    };
    const exportTargets: string[] = [];
    const mockTransport: HttpTransport = async () => ({
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: Buffer.from("https://poe2db.tw/pob/slotCheck123\n", "utf8"),
    });
    const daemon = await startMockRpcServer(runtimeDir, (action, params) => {
      if (action === "export") {
        exportTargets.push(String(params.target ?? ""));
        return { ok: true, game: "poe2", code: xmlToShareCode(makeShareXml(false)) };
      }
      return { ok: true, game: "poe2" };
    });

    try {
      saveLastTreeScene(runtimeDir, {
        sourceCommand: "tree plan",
        targetSlot: "compare",
        sceneInput: {
          title: "Compare Plan",
          className: "Duelist",
          ascendClassName: "Master at Arms",
          classId: 3,
          ascendClassId: 1,
          allocated: [50986, 56910],
        },
      });

      const autoSlotRes = await captureCli(["tree", "view", "--last", "--poe2db", "--json"], {
        cwd: tmp,
        runtimeDir,
        env,
        httpTransport: mockTransport,
      });
      assert.equal(autoSlotRes.code, 0, autoSlotRes.stderr);
      assert.equal(exportTargets[0], "compare");

      const explicitSlotRes = await captureCli(
        ["tree", "view", "--last", "--poe2db", "--target", "main", "--json"],
        { cwd: tmp, runtimeDir, env, httpTransport: mockTransport },
      );
      assert.equal(explicitSlotRes.code, 0, explicitSlotRes.stderr);
      assert.equal(exportTargets[1], "main");

      // finalizeTreeCommandViz skips loadBaseMapForCli when ctx.flags.json && !emitViz.
      const jsonRt = path.join(tmp, "json-skip-rt");
      const mockCtx: CliCommandContext = {
        command: "tree",
        rawArgv: ["tree", "route", "--json"],
        subArgs: ["route", "--json"],
        flags: {
          json: true,
          compact: false,
          fields: undefined,
          section: undefined,
          outPath: undefined,
          redTextAck: undefined,
          autonomous: false,
          offline: true,
          quiet: false,
          help: false,
          version: false,
        },
        version: CLI_VERSION,
        io: { stdout: () => {}, stderr: () => {} },
        options: { assetsDir },
        env: { POB2_RUNTIME_DIR: jsonRt, POB2_ASSETS_DIR: assetsDir },
        cwd: tmp,
        runtimeDir: jsonRt,
        registry: {
          register: () => {},
          get: () => undefined,
          list: () => [],
          formatBriefHelp: () => "",
          formatFullHelp: () => "",
          formatCommandHelp: () => null,
        },
      };
      const vizOut = finalizeTreeCommandViz(mockCtx, {
        sourceCommand: "tree route",
        sceneInput: { title: "JSON Skip", className: "Duelist", allocated: [50986] },
        anchorNodeIds: [50986],
        emitViz: false,
      });
      assert.equal(vizOut.markdownSuffix, "");
      assert.equal(vizOut.viz, undefined);
      assert.deepEqual(fs.readdirSync(jsonRt), ["last_tree_scene.json"]);
    } finally {
      await daemon.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
