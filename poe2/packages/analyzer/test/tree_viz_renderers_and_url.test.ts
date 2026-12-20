// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTreeScene,
  decodePoe2DbTreeUrl,
  encodePoe2DbTreeUrl,
  escapeInlineJson,
  escapeXml,
  layoutCalloutBoxes,
  loadTreeVizBaseMap,
  MAX_CALLOUT_COUNT,
  MAX_CALLOUT_TEXT_CHARS,
  MAX_SCENE_TITLE_CHARS,
  MAX_TREE_VIZ_HTML_BYTES,
  POE2DB_V7_WS_BYTE,
  renderTreeSceneHtml,
  renderTreeSceneSvg,
  UNDYING_HATE_R01_DISCLAIMER,
} from "@pob4agents/analyzer";
import { decodeBase64Url } from "@pob4agents/core";

describe("Tier 1 HTML, Tier 2 SVG, callout repulsion, and Tier 3 PoE2DB v6/v7 codec", () => {
  it("renders full 1.0 interactive HTML under 512KB with 0 external URLs, 0 innerHTML, safe XSS escaping, and moveTo before every arc", () => {
    const baseMap = loadTreeVizBaseMap({ className: "Duelist", ascendClassName: "Master at Arms" });
    const xssPayload = '</script><img src=x onerror="alert(1)">\u2028\u2029&<>';
    const oversizedCallouts = Array.from({ length: MAX_CALLOUT_COUNT + 12 }, (_, idx) => ({
      nodeId: baseMap.mainNodeIds[idx % baseMap.mainNodeIds.length] ?? 58953,
      text: `${"A".repeat(120)} ${xssPayload}`,
      accent: "gold" as const,
    }));

    const scene = buildTreeScene(baseMap, {
      title: `${"受控蜕变6孔对比".repeat(25)} ${xssPayload}`,
      subtitle: `Duelist Master at Arms ${xssPayload}`,
      className: "Duelist",
      ascendClassName: "Master at Arms",
      allocated: [50986, 58953, 4985, 8881],
      diff: {
        added: [4985, 6544],
        removed: [35876],
        kept: [50986, 58953],
      },
      weaponSets: {
        ws1: [4985],
        ws2: [8881],
        ws3: [6544],
      },
      anoints: [44017],
      jewels: [
        {
          kind: "controlled_metamorphosis",
          socketNodeId: 58953,
          tier: "ring_large",
          shortestPathNodeIds: [50986, 58953],
        },
        { kind: "time_lost", socketNodeId: 38296, tier: "large" },
        { kind: "against_the_darkness", socketNodeId: 32671, tier: "large" },
        { kind: "from_nothing", keystoneNodeId: 14540, tier: "small" },
        { kind: "megalomaniac", targetNodeIds: [16626, 64525] },
        { kind: "undying_hate", socketNodeId: 45196, tier: "large" },
      ],
      callouts: oversizedCallouts,
      tabs: [
        {
          id: "sock-58953",
          label: "孔位 #58953 (战士中环)",
          allocated: [50986, 58953],
          jewels: [{ kind: "controlled_metamorphosis", socketNodeId: 58953, tier: "ring_large" }],
        },
        {
          id: "sock-60234",
          label: "孔位 #60234 (德鲁伊外环)",
          allocated: [50986, 60234],
          jewels: [{ kind: "controlled_metamorphosis", socketNodeId: 60234, tier: "ring_large" }],
        },
      ],
    });

    // Enforce field length & count caps
    assert.ok(scene.title.length <= MAX_SCENE_TITLE_CHARS);
    assert.equal(scene.callouts.length, MAX_CALLOUT_COUNT);
    for (const c of scene.callouts) {
      assert.ok(c.text.length <= MAX_CALLOUT_TEXT_CHARS);
    }

    // Undying Hate strictly carries R-01 disclaimer and no fabricated mod table
    const uh = scene.jewels.find((j) => j.kind === "undying_hate");
    assert.ok(uh !== undefined);
    assert.equal(uh.r01Disclaimer, UNDYING_HATE_R01_DISCLAIMER);

    // From Nothing centered on Keystone #14540
    const fn = scene.jewels.find((j) => j.kind === "from_nothing");
    assert.ok(fn !== undefined);
    assert.equal(fn.keystoneNodeId, 14540);
    assert.equal(fn.centerX, baseMap.nodes.get(14540)?.x);

    const rendered = renderTreeSceneHtml(baseMap, scene);
    assert.ok(
      rendered.byteLength < MAX_TREE_VIZ_HTML_BYTES,
      `HTML byte size ${rendered.byteLength} exceeded 512KB budget`,
    );
    assert.ok(rendered.nodeCount > 4_000);
    assert.ok(rendered.edgeCount > 4_500);
    assert.equal(rendered.tabCount, 2);

    // Zero external network requests & zero innerHTML
    assert.equal(
      /https?:\/\//i.test(rendered.html),
      false,
      "HTML must make zero external requests",
    );
    assert.equal(/innerHTML/i.test(rendered.html), false, "HTML must never use innerHTML");

    // XSS payload must never appear raw inside HTML or inline JSON script block
    assert.equal(rendered.html.includes("</script><img"), false);
    assert.equal(rendered.html.includes("\u2028"), false);
    assert.equal(rendered.html.includes("\u2029"), false);
    const escapedCheck = escapeInlineJson({ x: xssPayload });
    assert.equal(escapedCheck.includes("<"), false);
    assert.equal(escapedCheck.includes(">"), false);
    assert.equal(escapedCheck.includes("&"), false);

    // Every batched Canvas2D `.arc(` call in client script must be immediately preceded by `.moveTo(`
    const scriptStart = rendered.html.lastIndexOf("<script>");
    const clientCode = rendered.html.slice(scriptStart);
    const arcMatches = [...clientCode.matchAll(/\.arc\(/g)];
    assert.ok(arcMatches.length >= 6);
    for (const m of arcMatches) {
      const before = clientCode.slice(Math.max(0, (m.index ?? 0) - 96), m.index ?? 0);
      assert.ok(
        before.includes(".moveTo("),
        `Canvas2D arc() must be preceded by explicit moveTo(): context=${before}`,
      );
    }
  });

  it("renders Tier 2 focused SVG with minimap, Chinese legend, non-overlapping callouts, and safe XML escaping", () => {
    const baseMap = loadTreeVizBaseMap();
    const xssTitle = '对比 <script>&"bad"\'</script>\u0007';
    const scene = buildTreeScene(baseMap, {
      title: xssTitle,
      allocated: [50986, 58953, 4985],
      diff: { added: [4985, 6544], removed: [35876], kept: [58953] },
      jewels: [
        { kind: "controlled_metamorphosis", socketNodeId: 58953, tier: "ring_large" },
        { kind: "undying_hate", socketNodeId: 58953, tier: "small" },
      ],
      callouts: [
        { nodeId: 58953, text: "核心孔位 #58953", accent: "amber" },
        { nodeId: 4985, text: "新增大点 <Flip>", accent: "green" },
        { nodeId: 6544, text: "燃烧打击 & 收益", accent: "green" },
        { nodeId: 35876, text: "移除旧点", accent: "red" },
      ],
    });

    const result = renderTreeSceneSvg(baseMap, scene, { width: 1080, height: 680 });
    assert.ok(result.svg.startsWith("<svg "));
    assert.ok(result.svg.endsWith("</svg>"));
    assert.ok(result.svg.includes('id="minimap"'));
    assert.ok(result.svg.includes('id="legend"'));
    assert.ok(result.svg.includes("R-01"));
    assert.equal(result.svg.includes("<script>"), false);
    assert.equal(result.svg.includes("\u0007"), false);
    assert.equal(escapeXml(`<a & "b" 'c'>`), "&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;");

    // Focus bounding box must be tightly cropped (much smaller than full main tree 26400x26400)
    const focusW = result.focusBounds.maxX - result.focusBounds.minX;
    const focusH = result.focusBounds.maxY - result.focusBounds.minY;
    assert.ok(
      focusW < 10_000 && focusH < 10_000,
      `expected tight focus crop, got ${focusW}x${focusH}`,
    );

    // Verify 2D callout repulsion produces zero overlapping AABBs for stacked anchors
    const stacked = layoutCalloutBoxes(
      [
        { nodeId: 1, anchorX: 300, anchorY: 300, text: "标签一：核心大点" },
        { nodeId: 2, anchorX: 302, anchorY: 301, text: "标签二：次级大点" },
        { nodeId: 3, anchorX: 299, anchorY: 303, text: "标签三：珠宝孔位" },
        { nodeId: 4, anchorX: 301, anchorY: 298, text: "标签四：路线起点" },
      ],
      { minX: 0, maxX: 800, minY: 0, maxY: 600 },
    );
    assert.equal(stacked.length, 4);
    for (let i = 0; i < stacked.length; i += 1) {
      const a = stacked[i];
      if (a === undefined) {
        assert.fail(`missing callout box ${i}`);
      }
      assert.ok(a.boxX >= 0 && a.boxX + a.width <= 800);
      assert.ok(a.boxY >= 0 && a.boxY + a.height <= 600);
      for (let j = i + 1; j < stacked.length; j += 1) {
        const b = stacked[j];
        if (b === undefined) {
          assert.fail(`missing callout box ${j}`);
        }
        const overlaps: boolean =
          a.boxX < b.boxX + b.width &&
          a.boxX + a.width > b.boxX &&
          a.boxY < b.boxY + b.height &&
          a.boxY + a.height > b.boxY;
        assert.equal(overlaps, false, `callout ${i} and ${j} must not overlap`);
      }
    }
  });

  it("round-trips PoE2DB v6 (compact) and v7 (WS1/2/3 + attrOverrides + >255 nodes) with verified wsByte mapping and capability degradation flags", () => {
    // 1. Compact v6 (no WS3, no overrides, <= 255 nodes)
    const v6 = encodePoe2DbTreeUrl({
      classId: 9,
      ascendClassId: 2,
      secondaryAscendClassId: 1,
      nodes: [50986, 58953, 4985],
      weaponSets: { ws1: [58953], ws2: [4985] },
      locale: "cn",
    });
    assert.equal(v6.version, 6);
    assert.ok(v6.url.startsWith("https://poe2db.tw/cn/passive-skill-tree/"));
    assert.equal(v6.recommendLocalHtml, false);
    assert.deepEqual(v6.omittedVisualFeatures, []);

    const dec6 = decodePoe2DbTreeUrl(v6.url);
    assert.equal(dec6.version, 6);
    assert.equal(dec6.classId, 9);
    assert.equal(dec6.ascendClassId, 2);
    assert.equal(dec6.secondaryAscendClassId, 1);
    assert.deepEqual(dec6.nodes, [50986, 58953, 4985]);
    assert.deepEqual(dec6.weaponSets, { ws1: [58953], ws2: [4985], ws3: [] });

    // 2. Full 1.0 v7 with WS1/WS2/WS3 + attribute overrides: verify exact wsByte = 2, 3, 4!
    const v7 = encodePoe2DbTreeUrl({
      classId: 3, // Duelist
      ascendClassId: 2, // Master at Arms
      nodes: [50986, 50042, 4985, 8881, 6544],
      weaponSets: { ws1: [4985], ws2: [8881], ws3: [6544] },
      attrOverrides: new Map([
        [50986, 1],
        [6544, 3],
      ]),
      locale: "us",
    });
    assert.equal(v7.version, 7);
    assert.ok(v7.url.startsWith("https://poe2db.tw/us/passive-skill-tree/"));
    assert.deepEqual(v7.weaponSetCounts, { ws1: 1, ws2: 1, ws3: 1 });
    assert.equal(v7.overrideCount, 2);

    // Inspect raw v7 wire bytes directly against PoE2DB `i = readInt8() - 1` -> `weaponset1/2/3`
    const raw = decodeBase64Url(v7.payload);
    assert.equal(raw[3], 7);
    assert.equal(POE2DB_V7_WS_BYTE.ws1, 2);
    assert.equal(POE2DB_V7_WS_BYTE.ws2, 3);
    assert.equal(POE2DB_V7_WS_BYTE.ws3, 4);

    const dec7 = decodePoe2DbTreeUrl(v7.url);
    assert.equal(dec7.version, 7);
    assert.equal(dec7.classId, 3);
    assert.equal(dec7.ascendClassId, 2);
    assert.deepEqual(dec7.nodes, [50986, 50042, 4985, 8881, 6544]);
    assert.deepEqual(dec7.weaponSets, { ws1: [4985], ws2: [8881], ws3: [6544] });
    assert.equal(dec7.attrOverrides.get(50986), 1);
    assert.equal(dec7.attrOverrides.get(6544), 3);

    // 3. Auto-upgrade to v7 when node count > 255
    const manyNodes = Array.from({ length: 260 }, (_, idx) => idx + 100);
    const v7Many = encodePoe2DbTreeUrl({ classId: 6, nodes: manyNodes });
    assert.equal(v7Many.version, 7);
    const decMany = decodePoe2DbTreeUrl(v7Many.payload);
    assert.equal(decMany.nodes.length, 260);

    // 4. Explicit capability degradation metadata when encoding a rich Diff + Jewel scene
    const baseMap = loadTreeVizBaseMap();
    const richScene = buildTreeScene(baseMap, {
      title: "Diff + 双环",
      allocated: [50986, 58953],
      diff: { added: [4985], removed: [35876], kept: [58953] },
      jewels: [
        { kind: "controlled_metamorphosis", socketNodeId: 58953, tier: "ring_large" },
        { kind: "undying_hate", socketNodeId: 45196, tier: "large" },
      ],
      callouts: [{ nodeId: 58953, text: "目标孔" }],
    });
    const degraded = encodePoe2DbTreeUrl({
      classId: 6,
      nodes: [50986, 58953, 4985],
      scene: richScene,
    });
    assert.equal(degraded.recommendLocalHtml, true);
    assert.ok(degraded.omittedVisualFeatures.includes("diff_overlay"));
    assert.ok(degraded.omittedVisualFeatures.includes("jewel_dual_rings"));
    assert.ok(degraded.omittedVisualFeatures.includes("undying_hate_r01_badge"));
    assert.ok(degraded.omittedVisualFeatures.includes("callouts"));
    assert.ok(degraded.degradationNotes.length >= 2);
  });
});
