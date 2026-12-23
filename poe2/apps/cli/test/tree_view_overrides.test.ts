// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray } from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  loadLastTreeScene,
  resolveLastTreeScenePath,
  saveLastTreeScene,
} from "../src/cli/commands/builds/tree_viz_store.js";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 240)}`);
  return parsed;
}

function extractEmbeddedHtmlData(html: string): Record<string, unknown> {
  const startMarker = '<script id="tree-viz-data" type="application/json">';
  const startIdx = html.indexOf(startMarker);
  assert.ok(startIdx >= 0, "Expected embedded #tree-viz-data JSON script in HTML");
  const jsonStart = startIdx + startMarker.length;
  const endIdx = html.indexOf("</script>", jsonStart);
  assert.ok(endIdx > jsonStart, "Expected closing </script> for #tree-viz-data");
  return parseJsonObj(html.slice(jsonStart, endIdx));
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("pob2 tree view R2 overrides: stale tabs, stale diff, and synthetic graph-file protection", () => {
  const assetsDir = locatePoe2Assets().assetsRoot;
  assert.ok(assetsDir !== undefined && assetsDir.length > 0, "expected bundled PoE2 assets");

  it("drops stale tabs on --last --nodes and propagates --last --jewel / --class overrides into HTML and SVG", async () => {
    const tmp = makeTempDir("pob2-tree-view-tabs-");
    const runtimeDir = path.join(tmp, "rt");
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ASSETS_DIR: assetsDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    try {
      saveLastTreeScene(runtimeDir, {
        sourceCommand: "tree route",
        sceneInput: {
          title: "Multi-Stage Duelist",
          className: "Duelist",
          ascendClassName: "Master at Arms",
          classId: 3,
          ascendClassId: 1,
          allocated: [50986, 59915, 56910],
          tabs: [
            {
              id: "stage-1",
              label: "Act3",
              allocated: [50986, 59915],
              focusNodeIds: [59915],
              ascendancyName: "Master at Arms",
            },
            {
              id: "stage-2",
              label: "Endgame",
              allocated: [50986, 59915, 56910],
              focusNodeIds: [56910],
              ascendancyName: "Master at Arms",
            },
          ],
        },
      });

      // 1. --last --nodes drops saved tabs so HTML D.tabs and SVG resolveActiveTab render the new nodes.
      const nodesHtmlPath = path.join(tmp, "nodes.html");
      const nodesSvgPath = path.join(tmp, "nodes.svg");
      const nodesRes = await captureCli(
        [
          "tree",
          "view",
          "--last",
          "--nodes",
          "50986,41210",
          "--html",
          nodesHtmlPath,
          "--svg",
          nodesSvgPath,
          "--json",
        ],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(nodesRes.code, 0, nodesRes.stderr);
      const nodesJson = parseJsonObj(nodesRes.stdout);
      assert.equal(nodesJson.tabCount, 0);
      assert.equal(nodesJson.allocatedCount, 2);

      const nodesHtmlData = extractEmbeddedHtmlData(fs.readFileSync(nodesHtmlPath, "utf8"));
      assert.equal(nodesHtmlData.activeTabId, "root");
      assert.ok(isUnknownArray(nodesHtmlData.tabs) && nodesHtmlData.tabs.length === 0);
      assert.ok(isRecord(nodesHtmlData.rootView));
      assert.deepEqual(nodesHtmlData.rootView.alloc, [50986, 41210]);

      const nodesSvg = fs.readFileSync(nodesSvgPath, "utf8");
      assert.ok(nodesSvg.includes("已点天赋 (2)"), "SVG must reflect new 2-node allocation");
      assert.equal(nodesSvg.includes("Act3"), false, "SVG must not render stale tabs[0] label");

      // 2. --last --jewel updates multi-tab scene so HTML D.tabs and SVG resolveActiveTab render the new jewel.
      const jewelHtmlPath = path.join(tmp, "jewel.html");
      const jewelSvgPath = path.join(tmp, "jewel.svg");
      const jewelTab2SvgPath = path.join(tmp, "jewel-tab2.svg");
      const jewelRes = await captureCli(
        [
          "tree",
          "view",
          "--last",
          "--jewel",
          "58953:ring_large",
          "--html",
          jewelHtmlPath,
          "--svg",
          jewelSvgPath,
          "--json",
        ],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(jewelRes.code, 0, jewelRes.stderr);
      const jewelJson = parseJsonObj(jewelRes.stdout);
      assert.equal(jewelJson.jewelCount, 1);
      assert.equal(jewelJson.tabCount, 2);

      const jewelHtmlData = extractEmbeddedHtmlData(fs.readFileSync(jewelHtmlPath, "utf8"));
      assert.ok(isUnknownArray(jewelHtmlData.tabs) && jewelHtmlData.tabs.length === 2);
      for (const tabEntry of jewelHtmlData.tabs) {
        assert.ok(isRecord(tabEntry));
        assert.ok(isUnknownArray(tabEntry.jewels) && tabEntry.jewels.length === 1);
        const firstJewel = tabEntry.jewels[0];
        assert.ok(isRecord(firstJewel));
        assert.equal(firstJewel.kind, "controlled_metamorphosis");
        assert.ok(String(firstJewel.label).includes("#58953"));
      }

      const jewelSvg = fs.readFileSync(jewelSvgPath, "utf8");
      assert.ok(jewelSvg.includes("#58953"), "SVG legend must include new --jewel overlay");
      assert.ok(
        jewelSvg.includes('fill-rule="evenodd"'),
        "SVG must render Controlled Metamorphosis dual ring",
      );

      const jewelTab2Res = await captureCli(
        [
          "tree",
          "view",
          "--last",
          "--jewel",
          "58953:ring_large",
          "--tab",
          "stage-2",
          "--svg",
          jewelTab2SvgPath,
          "--json",
        ],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(jewelTab2Res.code, 0, jewelTab2Res.stderr);
      const jewelTab2Svg = fs.readFileSync(jewelTab2SvgPath, "utf8");
      assert.ok(jewelTab2Svg.includes("Endgame"));
      assert.ok(jewelTab2Svg.includes("#58953"));

      // 3. --last --class clears stale ascendancyName on both root and saved tabs.
      const clsHtmlPath = path.join(tmp, "merc.html");
      const clsRes = await captureCli(
        ["tree", "view", "--last", "--class", "Mercenary", "--html", clsHtmlPath, "--json"],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(clsRes.code, 0, clsRes.stderr);
      const clsJson = parseJsonObj(clsRes.stdout);
      assert.equal(clsJson.className, "Mercenary");
      assert.equal("ascendClassName" in clsJson, false);
      const clsHtmlData = extractEmbeddedHtmlData(fs.readFileSync(clsHtmlPath, "utf8"));
      assert.equal(
        "ascIsland" in clsHtmlData,
        false,
        "HTML must not render stale Duelist ascendancy island after --class Mercenary",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("drops stale diff on --last --nodes without --diff and recomputes exact diff with --diff", async () => {
    const tmp = makeTempDir("pob2-tree-view-diff-");
    const runtimeDir = path.join(tmp, "rt");
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ASSETS_DIR: assetsDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    try {
      saveLastTreeScene(runtimeDir, {
        sourceCommand: "tree plan",
        sceneInput: {
          title: "Saved Plan With Diff",
          className: "Duelist",
          allocated: [50986, 59915, 56910],
          diff: {
            added: [56910],
            removed: [50609],
            kept: [50986, 59915],
          },
        },
      });

      // Without --diff: saved diff must be cleared across JSON, HTML, and SVG.
      const noDiffHtmlPath = path.join(tmp, "nodiff.html");
      const noDiffSvgPath = path.join(tmp, "nodiff.svg");
      const noDiffRes = await captureCli(
        [
          "tree",
          "view",
          "--last",
          "--nodes",
          "50986,41210",
          "--html",
          noDiffHtmlPath,
          "--svg",
          noDiffSvgPath,
          "--json",
        ],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(noDiffRes.code, 0, noDiffRes.stderr);
      const noDiffJson = parseJsonObj(noDiffRes.stdout);
      assert.equal("diff" in noDiffJson, false, "stale diff must be removed when --diff omitted");
      const noDiffHtmlData = extractEmbeddedHtmlData(fs.readFileSync(noDiffHtmlPath, "utf8"));
      assert.ok(isRecord(noDiffHtmlData.rootView));
      assert.equal("diff" in noDiffHtmlData.rootView, false);
      const noDiffSvg = fs.readFileSync(noDiffSvgPath, "utf8");
      assert.equal(noDiffSvg.includes("新增节点"), false);
      assert.equal(noDiffSvg.includes("移除节点"), false);

      // With --diff: exact added/removed/kept must be recomputed against saved allocated.
      const withDiffHtmlPath = path.join(tmp, "withdiff.html");
      const withDiffSvgPath = path.join(tmp, "withdiff.svg");
      const withDiffRes = await captureCli(
        [
          "tree",
          "view",
          "--last",
          "--nodes",
          "50986,41210",
          "--diff",
          "--html",
          withDiffHtmlPath,
          "--svg",
          withDiffSvgPath,
          "--json",
        ],
        { cwd: tmp, runtimeDir, env },
      );
      assert.equal(withDiffRes.code, 0, withDiffRes.stderr);
      const withDiffJson = parseJsonObj(withDiffRes.stdout);
      assert.ok(isRecord(withDiffJson.diff));
      assert.deepEqual(withDiffJson.diff.added, [41210]);
      assert.deepEqual(withDiffJson.diff.removed, [59915, 56910]);
      assert.equal(withDiffJson.diff.addedCount, 1);
      assert.equal(withDiffJson.diff.removedCount, 2);
      assert.equal(withDiffJson.diff.keptCount, 1);

      const withDiffHtmlData = extractEmbeddedHtmlData(fs.readFileSync(withDiffHtmlPath, "utf8"));
      assert.ok(isRecord(withDiffHtmlData.rootView) && isRecord(withDiffHtmlData.rootView.diff));
      assert.deepEqual(withDiffHtmlData.rootView.diff.added, [41210]);
      assert.deepEqual(withDiffHtmlData.rootView.diff.removed, [59915, 56910]);
      assert.deepEqual(withDiffHtmlData.rootView.diff.kept, [50986]);

      const withDiffSvg = fs.readFileSync(withDiffSvgPath, "utf8");
      assert.ok(withDiffSvg.includes("新增节点 (+1)"));
      assert.ok(withDiffSvg.includes("移除节点 (-2)"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("never overwrites or creates last_tree_scene.json on synthetic --graph-file runs", async () => {
    const tmp = makeTempDir("pob2-tree-synth-guard-");
    const emptyRt = path.join(tmp, "empty-rt");
    const savedRt = path.join(tmp, "saved-rt");
    const graphFile = path.join(tmp, "toy-graph.json");
    fs.writeFileSync(
      graphFile,
      JSON.stringify({
        nodes: [
          { id: 1, name: "Start", allocated: true, isStart: true, edges: [2] },
          { id: 2, name: "Travel", allocated: true, edges: [1, 3, 4] },
          { id: 3, name: "Leaf", allocated: true, stats: ["+10% damage"], edges: [2] },
          { id: 4, name: "Goal", allocated: false, stats: ["+20% damage"], edges: [2] },
        ],
      }),
      "utf8",
    );

    const makeEnv = (rt: string): Record<string, string> => ({
      POB2_RUNTIME_DIR: rt,
      POB2_ASSETS_DIR: assetsDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    });

    try {
      // 1. Fresh runtime dir: synthetic --graph-file runs must not create last_tree_scene.json.
      const steinerEmpty = await captureCli(
        ["tree", "steiner", "--graph-file", graphFile, "--targets", "4", "--json"],
        { cwd: tmp, runtimeDir: emptyRt, env: makeEnv(emptyRt) },
      );
      assert.equal(steinerEmpty.code, 0, steinerEmpty.stderr);
      assert.equal(fs.existsSync(resolveLastTreeScenePath(emptyRt)), false);

      const pruneEmpty = await captureCli(["tree", "prune", "--graph-file", graphFile, "--json"], {
        cwd: tmp,
        runtimeDir: emptyRt,
        env: makeEnv(emptyRt),
      });
      assert.equal(pruneEmpty.code, 0, pruneEmpty.stderr);
      assert.equal(fs.existsSync(resolveLastTreeScenePath(emptyRt)), false);

      // 2. Existing real scene must survive synthetic --graph-file steiner & prune runs intact.
      saveLastTreeScene(savedRt, {
        sourceCommand: "tree route",
        sceneInput: {
          title: "Real Duelist Build",
          className: "Duelist",
          ascendClassName: "Master at Arms",
          allocated: [50986, 56910],
        },
      });
      const before = loadLastTreeScene(savedRt);
      assert.ok(before !== null);

      const steinerSaved = await captureCli(
        ["tree", "steiner", "--graph-file", graphFile, "--targets", "4"],
        { cwd: tmp, runtimeDir: savedRt, env: makeEnv(savedRt) },
      );
      assert.equal(steinerSaved.code, 0, steinerSaved.stderr);

      const pruneSaved = await captureCli(["tree", "prune", "--graph-file", graphFile, "--json"], {
        cwd: tmp,
        runtimeDir: savedRt,
        env: makeEnv(savedRt),
      });
      assert.equal(pruneSaved.code, 0, pruneSaved.stderr);

      const after = loadLastTreeScene(savedRt);
      assert.ok(after !== null);
      assert.equal(after.sourceCommand, "tree route");
      assert.equal(after.sceneInput.title, "Real Duelist Build");
      assert.deepEqual(after.sceneInput.allocated, [50986, 56910]);
      assert.equal(after.savedAt, before.savedAt);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
