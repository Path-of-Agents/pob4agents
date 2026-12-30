// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTreeScene,
  decodePoe2DbTreeUrl,
  encodePoe2DbTreeUrl,
  loadTreeVizBaseMap,
  renderTreeSceneHtml,
  renderTreeSceneSvg,
  UNDYING_HATE_R01_DISCLAIMER,
} from "@pob4agents/analyzer";
import { AppError, decodeBase64Url } from "@pob4agents/core";
import { layoutCalloutBoxes } from "../src/tree_viz/callout_layout.js";
import { escapeInlineJson, MAX_TREE_VIZ_HTML_BYTES } from "../src/tree_viz/html_renderer.js";
import { POE2DB_V7_WS_BYTE } from "../src/tree_viz/poe2db_tree_url.js";
import { sanitizeHexColor, sanitizeSingleLineText } from "../src/tree_viz/scene_builder.js";
import { escapeXml, fmtSvgNum } from "../src/tree_viz/svg_layers.js";
import {
  MAX_CALLOUT_COUNT,
  MAX_CALLOUT_TEXT_CHARS,
  MAX_SCENE_TITLE_CHARS,
  MAX_TREE_VIZ_TABS,
} from "../src/tree_viz/types.js";

describe("Tier 1 HTML, Tier 2 SVG, callout repulsion, security guards, and Tier 3 PoE2DB v6/v7 codec", () => {
  it("renders full 1.0 interactive HTML under 512KB with 0 external URLs, 0 innerHTML, safe XSS/color escaping, and moveTo before every arc", () => {
    const baseMap = loadTreeVizBaseMap({ className: "Duelist", ascendClassName: "Master at Arms" });
    const xssPayload = '</script><img src=x onerror="alert(1)">\u2028\u2029&<>';
    const evilUrlColor = "url(https://evil.example/x)";
    const evilJsColor = "javascript:alert(1)";
    const oversizedCallouts = Array.from({ length: MAX_CALLOUT_COUNT + 12 }, (_, idx) => ({
      nodeId: baseMap.mainNodeIds[idx % baseMap.mainNodeIds.length] ?? 58953,
      text: `${"🔥".repeat(85)} ${xssPayload}`,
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
      paths: [
        {
          id: "evil-path",
          label: "恶意颜色测试路线",
          nodeIds: [50986, 58953],
          color: evilUrlColor,
        },
      ],
      jewels: [
        {
          kind: "controlled_metamorphosis",
          socketNodeId: 58953,
          tier: "ring_large",
          shortestPathNodeIds: [50986, 58953],
          color: evilUrlColor,
        },
        { kind: "time_lost", socketNodeId: 38296, tier: "large", color: evilJsColor },
        { kind: "against_the_darkness", socketNodeId: 32671, tier: "large" },
        { kind: "from_nothing", keystoneNodeId: 14540, tier: "small" },
        { kind: "megalomaniac", targetNodeIds: [16626, 64525] },
        { kind: "undying_hate", socketNodeId: 45196, tier: "large" },
      ],
      callouts: oversizedCallouts,
      tabs: Array.from({ length: MAX_TREE_VIZ_TABS + 6 }, (_, idx) => ({
        id: `sock-${idx}`,
        label: `视图 #${idx + 1}`,
        allocated: [50986, 58953],
        jewels: [
          {
            kind: "controlled_metamorphosis" as const,
            socketNodeId: 58953,
            tier: "ring_large",
            color: evilUrlColor,
          },
        ],
      })),
    });

    // Enforce field length, Unicode code-point truncation, callout count, and tab count caps.
    assert.ok(Array.from(scene.title).length <= MAX_SCENE_TITLE_CHARS);
    assert.equal(scene.callouts.length, MAX_CALLOUT_COUNT);
    assert.equal(scene.tabs.length, MAX_TREE_VIZ_TABS);
    for (const c of scene.callouts) {
      assert.ok(Array.from(c.text).length <= MAX_CALLOUT_TEXT_CHARS);
      // Verify Unicode surrogate pairs (emoji) were never split mid-pair.
      assert.equal(
        /[\uD800-\uDFFF]/.test(c.text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "")),
        false,
      );
    }

    // Color whitelist rejects url(...) and javascript: payloads.
    assert.equal(sanitizeHexColor(evilUrlColor, "#f59e0b"), "#f59e0b");
    assert.equal(sanitizeHexColor(evilJsColor, "#38bdf8"), "#38bdf8");
    assert.equal(sanitizeHexColor("#0af", "#f59e0b"), "#0af");
    assert.equal(sanitizeHexColor("#112233ff", "#f59e0b"), "#112233ff");

    // Undying Hate strictly carries R-01 disclaimer and From Nothing centers on Keystone #14540.
    const uh = scene.jewels.find((j) => j.kind === "undying_hate");
    assert.ok(uh !== undefined);
    assert.equal(uh.r01Disclaimer, UNDYING_HATE_R01_DISCLAIMER);
    const fn = scene.jewels.find((j) => j.kind === "from_nothing");
    assert.ok(fn !== undefined);
    assert.equal(fn.keystoneNodeId, 14540);
    assert.equal(fn.centerX, baseMap.nodes.get(14540)?.x);

    const rendered = renderTreeSceneHtml(baseMap, scene);
    assert.ok(
      rendered.byteLength < MAX_TREE_VIZ_HTML_BYTES,
      `HTML byte size ${rendered.byteLength} exceeded 512KB budget`,
    );
    assert.equal(rendered.tabCount, MAX_TREE_VIZ_TABS);

    // Zero external network requests, zero innerHTML, zero injected url()/evil.example/javascript:.
    assert.equal(
      /https?:\/\//i.test(rendered.html),
      false,
      "HTML must make zero external requests",
    );
    assert.equal(/innerHTML/i.test(rendered.html), false, "HTML must never use innerHTML");
    assert.equal(rendered.html.includes("evil.example"), false);
    assert.equal(rendered.html.includes("javascript:"), false);
    assert.equal(rendered.html.includes("</script><img"), false);
    assert.equal(rendered.html.includes("\u2028"), false);
    assert.equal(rendered.html.includes("\u2029"), false);

    // Inline JSON escaping check.
    const escapedCheck = escapeInlineJson({ x: xssPayload });
    assert.equal(escapedCheck.includes("<"), false);
    assert.equal(escapedCheck.includes(">"), false);
    assert.equal(escapedCheck.includes("&"), false);

    // Every Canvas2D `.arc(` call in client script must be immediately preceded by `.moveTo(`.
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

    // Runtime MAX_TREE_VIZ_HTML_BYTES guard must reject oversized scenes explicitly.
    const allMainIds = baseMap.mainNodeIds;
    const oversizedScene = buildTreeScene(baseMap, {
      title: "Oversized Multi-Tab Budget Test",
      tabs: Array.from({ length: MAX_TREE_VIZ_TABS }, (_, idx) => ({
        id: `full-${idx}`,
        label: `全量视图 ${idx}`,
        allocated: allMainIds,
      })),
    });
    assert.throws(
      () => renderTreeSceneHtml(baseMap, oversizedScene),
      (err: unknown) => err instanceof AppError && err.ruleId === "POE2_TREE_VIZ_HTML_TOO_LARGE",
    );
  });

  it("renders Tier 2 focused SVG with minimap, Chinese legend, non-overlapping callouts, color whitelist, finite coords, and XML 1.0 surrogate/non-char hygiene", () => {
    const baseMap = loadTreeVizBaseMap();
    const evilUrlColor = "url(https://evil.example/x)";
    const xssTitle = '对比 <script>&"bad"\'</script>\u0007\uFFFE\uFFFF\uD800🔥';
    const scene = buildTreeScene(baseMap, {
      title: xssTitle,
      allocated: [50986, 58953, 4985],
      diff: { added: [4985, 6544], removed: [35876], kept: [58953] },
      paths: [{ id: "p1", label: "恶意色路线", nodeIds: [50986, 58953], color: evilUrlColor }],
      jewels: [
        {
          kind: "controlled_metamorphosis",
          socketNodeId: 58953,
          tier: "ring_large",
          color: evilUrlColor,
        },
        { kind: "undying_hate", socketNodeId: 58953, tier: "small", color: "javascript:bad" },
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
    assert.equal(result.svg.includes("evil.example"), false);
    assert.equal(result.svg.includes("javascript:"), false);
    assert.equal(result.svg.includes("\u0007"), false);
    assert.equal(result.svg.includes("\uFFFE"), false);
    assert.equal(result.svg.includes("\uFFFF"), false);
    assert.ok(result.svg.includes("🔥"));

    // Direct unit checks on escapeXml, fmtSvgNum, and Unicode code-point truncation.
    assert.equal(
      escapeXml(`<a & "b" 'c'>\uD800\uDC00\uD800\uFFFE\uFFFF🔥`),
      "&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;\uD800\uDC00🔥",
    );
    assert.equal(fmtSvgNum(Number.NaN), "0");
    assert.equal(fmtSvgNum(Number.POSITIVE_INFINITY), "0");
    assert.equal(fmtSvgNum(Number.NEGATIVE_INFINITY), "0");
    const emojiTrunc = sanitizeSingleLineText("🔥".repeat(10), 5);
    assert.equal(Array.from(emojiTrunc).length, 5);
    assert.equal(emojiTrunc, "🔥🔥🔥🔥🔥");

    const focusW = result.focusBounds.maxX - result.focusBounds.minX;
    const focusH = result.focusBounds.maxY - result.focusBounds.minY;
    assert.ok(focusW < 10_000 && focusH < 10_000);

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
      if (a === undefined) assert.fail(`missing callout box ${i}`);
      assert.ok(a.boxX >= 0 && a.boxX + a.width <= 800);
      assert.ok(a.boxY >= 0 && a.boxY + a.height <= 600);
      for (let j = i + 1; j < stacked.length; j += 1) {
        const b = stacked[j];
        if (b === undefined) assert.fail(`missing callout box ${j}`);
        const overlaps: boolean =
          a.boxX < b.boxX + b.width &&
          a.boxX + a.width > b.boxX &&
          a.boxY < b.boxY + b.height &&
          a.boxY + a.height > b.boxY;
        assert.equal(overlaps, false, `callout ${i} and ${j} must not overlap`);
      }
    }
  });

  it("round-trips PoE2DB v6/v7 with verified wsByte mapping and flags variantOverrides & unencoded sections", () => {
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

    const v7 = encodePoe2DbTreeUrl({
      classId: 3,
      ascendClassId: 2,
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

    const raw = decodeBase64Url(v7.payload);
    assert.equal(raw[3], 7);
    assert.equal(POE2DB_V7_WS_BYTE.ws1, 2);
    assert.equal(POE2DB_V7_WS_BYTE.ws2, 3);
    assert.equal(POE2DB_V7_WS_BYTE.ws3, 4);

    const dec7 = decodePoe2DbTreeUrl(v7.url);
    assert.equal(dec7.version, 7);
    assert.deepEqual(dec7.weaponSets, { ws1: [4985], ws2: [8881], ws3: [6544] });
    assert.equal(dec7.attrOverrides.get(50986), 1);
    assert.equal(dec7.attrOverrides.get(6544), 3);

    const manyNodes = Array.from({ length: 260 }, (_, idx) => idx + 100);
    const v7Many = encodePoe2DbTreeUrl({ classId: 6, nodes: manyNodes });
    assert.equal(v7Many.version, 7);
    assert.equal(decodePoe2DbTreeUrl(v7Many.payload).nodes.length, 260);

    // Explicit degradation markers for Diff, jewels, variantOverrides, extendedNodes, and masteryEffects.
    const baseMap = loadTreeVizBaseMap();
    const richScene = buildTreeScene(baseMap, {
      title: "Diff + 双环 + 变体",
      allocated: [50986, 58953],
      diff: { added: [4985], removed: [35876], kept: [58953] },
      variantOverrides: new Map([[50986, 2]]),
      jewels: [
        { kind: "controlled_metamorphosis", socketNodeId: 58953, tier: "ring_large" },
        { kind: "undying_hate", socketNodeId: 45196, tier: "large" },
      ],
      callouts: [{ nodeId: 58953, text: "目标孔" }],
    });
    const degraded = encodePoe2DbTreeUrl({
      classId: 6,
      nodes: [50986, 58953, 4985],
      extendedNodes: [65537],
      masteryEffects: [{ effectId: 123, nodeId: 50986 }],
      scene: richScene,
    });
    assert.equal(degraded.recommendLocalHtml, true);
    assert.ok(degraded.omittedVisualFeatures.includes("diff_overlay"));
    assert.ok(degraded.omittedVisualFeatures.includes("jewel_dual_rings"));
    assert.ok(degraded.omittedVisualFeatures.includes("undying_hate_r01_badge"));
    assert.ok(degraded.omittedVisualFeatures.includes("callouts"));
    assert.ok(degraded.omittedVisualFeatures.includes("variant_overrides"));
    assert.ok(degraded.omittedVisualFeatures.includes("extended_nodes"));
    assert.ok(degraded.omittedVisualFeatures.includes("mastery_effects"));
    assert.ok(degraded.degradationNotes.some((n) => n.includes("variantOverrides")));
  });

  it("defaults undying_hate radius tier to very_large while preserving the R-01 disclaimer", () => {
    const baseMap = loadTreeVizBaseMap();
    const defaultScene = buildTreeScene(baseMap, {
      title: "Undying Hate Default Radius",
      allocated: [45196],
      jewels: [{ kind: "undying_hate", socketNodeId: 45196 }],
    });
    const largeScene = buildTreeScene(baseMap, {
      title: "Undying Hate Large Radius",
      allocated: [45196],
      jewels: [{ kind: "undying_hate", socketNodeId: 45196, tier: "large" }],
    });
    const uhDefault = defaultScene.jewels.find((j) => j.kind === "undying_hate");
    const uhLarge = largeScene.jewels.find((j) => j.kind === "undying_hate");
    assert.ok(uhDefault !== undefined && uhLarge !== undefined);
    assert.equal(uhDefault.tier, "very_large");
    assert.ok(
      uhDefault.radius > uhLarge.radius,
      `expected very_large radius (${uhDefault.radius}) > large radius (${uhLarge.radius})`,
    );
    assert.equal(uhDefault.r01Disclaimer, UNDYING_HATE_R01_DISCLAIMER);
  });

  it("soft-retires blanket R-01 warning when liveSimulated is true and renders conquered/desecrated notable badges in SVG and HTML", () => {
    const baseMap = loadTreeVizBaseMap();
    const liveScene = buildTreeScene(baseMap, {
      title: "Undying Hate Live Simulated",
      allocated: [61834, 63659, 37688, 27417],
      jewels: [
        {
          kind: "undying_hate",
          socketNodeId: 61834,
          liveSimulated: true,
          conquerorType: "abyss",
          conqueredNotables: [
            {
              nodeId: 63659,
              name: "Grand Tribute",
              originalName: "Clever Construction",
              desecrated: true,
            },
            {
              nodeId: 27417,
              name: "Mystic Brew",
              originalName: "Explosives Expert",
            },
          ],
        },
      ],
    });
    const uhLive = liveScene.jewels.find((j) => j.kind === "undying_hate");
    assert.ok(uhLive !== undefined);
    assert.equal(uhLive.liveSimulated, true);
    assert.equal(uhLive.r01Disclaimer, undefined);
    assert.equal(uhLive.conqueredNotables?.length, 2);

    const svgLive = renderTreeSceneSvg(baseMap, liveScene, { width: 1080, height: 680 });
    assert.equal(svgLive.svg.includes("R-01"), false);
    assert.ok(svgLive.svg.includes("[亵渎]"));
    assert.ok(svgLive.svg.includes("Grand Tribute"));
    assert.ok(svgLive.svg.includes("Clever Construction"));
    assert.ok(svgLive.svg.includes("[征服]"));
    assert.ok(svgLive.svg.includes("Mystic Brew"));

    const htmlLive = renderTreeSceneHtml(baseMap, liveScene);
    assert.ok(htmlLive.html.includes("Grand Tribute"));
    assert.ok(htmlLive.html.includes("Clever Construction"));
    assert.equal(htmlLive.html.includes(UNDYING_HATE_R01_DISCLAIMER), false);

    // Guard-warning degradation restores R-01 disclaimer even if liveSimulated was requested.
    const guardScene = buildTreeScene(baseMap, {
      title: "Undying Hate Guard Degraded",
      allocated: [61834],
      jewels: [
        {
          kind: "undying_hate",
          socketNodeId: 61834,
          liveSimulated: true,
          guardWarning: "treeVersion 1_1 mismatch",
        },
      ],
    });
    const uhGuard = guardScene.jewels.find((j) => j.kind === "undying_hate");
    assert.ok(uhGuard !== undefined);
    assert.equal(uhGuard.liveSimulated, undefined);
    assert.ok((uhGuard.r01Disclaimer ?? "").includes("R-01"));
    const svgGuard = renderTreeSceneSvg(baseMap, guardScene, { width: 1080, height: 680 });
    assert.ok(svgGuard.svg.includes("R-01"));
  });
});
