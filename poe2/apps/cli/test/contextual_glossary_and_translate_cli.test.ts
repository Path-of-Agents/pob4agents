// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { extractContextualGlossaryTerms } from "../src/cli/glossary_footer.js";
import { captureCli } from "./support/cli.js";

const OFFLINE = { POB2_OFFLINE: "1", POB2_NO_CHANGELOG_NOTICE: "1" } as const;

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

describe("CLI data translate flags, craft CN rendering, and contextual glossary footer", () => {
  it("supports --domain, -q batch, --include-unobtainable, and --export --json via CLI", async () => {
    const batch = await captureCli(
      ["data", "translate", "-q", "Omen of Whittling", "-q", "瘫痪", "--realm", "cn", "--json"],
      { env: OFFLINE },
    );
    assert.equal(batch.code, 0, batch.stderr || batch.stdout);
    const batchObj = parseJsonObj(batch.stdout);
    assert.equal(batchObj.mode, "batch");
    assert.ok(Array.isArray(batchObj.results) && batchObj.results.length === 2);

    const badDomain = await captureCli(
      ["data", "translate", "Spark", "--domain", "bogus_domain", "--json"],
      { env: OFFLINE },
    );
    assert.equal(badDomain.code, 1);
    assert.equal(parseJsonObj(badDomain.stdout).code, "POE2-INVALID-ARGS");

    const exp = await captureCli(["data", "translate", "--export", "--domain", "omen", "--json"], {
      env: OFFLINE,
    });
    assert.equal(exp.code, 0, exp.stderr || exp.stdout);
    const expObj = parseJsonObj(exp.stdout);
    assert.equal(expObj.schemaVersion, 1);
    assert.equal(expObj.mode, "export");
    assert.ok(isRecord(expObj.entries));
    const whittling = expObj.entries["Omen of Whittling"];
    assert.ok(isRecord(whittling));
    assert.equal(whittling.cn, "消减预兆");
    assert.equal(whittling.domain, "omen");
  });

  it("renders official CN craft terms in zh-CN Markdown while preserving EN in en mode and canonical JSON", async () => {
    const omensCn = await captureCli(["craft", "omens"], {
      env: { ...OFFLINE, POB2_LANG: "zh-CN" },
    });
    assert.equal(omensCn.code, 0, omensCn.stderr);
    assert.ok(omensCn.stdout.includes("消减预兆"), "expected CN 消减预兆 in zh-CN craft omens");
    assert.ok(omensCn.stdout.includes("光明预兆"), "expected CN 光明预兆 in zh-CN craft omens");
    assert.equal(omensCn.stdout.includes("削切预兆"), false);

    const omensEn = await captureCli(["craft", "omens"], {
      env: { ...OFFLINE, POB2_LANG: "en" },
    });
    assert.equal(omensEn.code, 0, omensEn.stderr);
    assert.ok(omensEn.stdout.includes("Omen of Whittling"));
    assert.equal(omensEn.stdout.includes("[国服官译锚定]"), false);

    const omensJson = await captureCli(["craft", "omens", "--json"], {
      env: { ...OFFLINE, POB2_LANG: "zh-CN" },
    });
    assert.equal(omensJson.code, 0, omensJson.stderr);
    const omensObj = parseJsonObj(omensJson.stdout);
    assert.ok(Array.isArray(omensObj.omens));
    const whittleRow = omensObj.omens.find(
      (o): o is Record<string, unknown> => isRecord(o) && o.name === "Omen of Whittling",
    );
    assert.ok(whittleRow !== undefined);
    assert.equal(whittleRow.nameCn, "消减预兆");
  });

  it("appends [国服官译锚定] only in zh-CN Markdown for residual game-text English terms and respects --max-output-bytes", async () => {
    // ground fox idol has English proper nouns in poe2LiveRule (e.g. Fox Idol, Body Armour)
    const groundCn = await captureCli(["ground", "fox idol bonded"], {
      env: { ...OFFLINE, POB2_LANG: "zh-CN" },
    });
    assert.equal(groundCn.code, 0, groundCn.stderr);
    assert.ok(
      groundCn.stdout.includes("[国服官译锚定]"),
      `expected glossary footer in zh-CN ground Markdown, got:\n${groundCn.stdout}`,
    );
    assert.ok(groundCn.stdout.includes("Rune of Liberation=解放符文"));
    assert.ok(groundCn.stdout.includes("Wisdom of the Maji=众神之智"));
    // Already-translated terms in the body (e.g. Fox Idol / 狐狸雕像) are not duplicated in footer
    assert.equal(groundCn.stdout.includes("Fox Idol=狐狸雕像"), false);
    // Original English text in card is untouched
    assert.ok(groundCn.stdout.includes("Fox Idol"));
    // Footer is at most 2 lines
    const footerLines = groundCn.stdout.split("\n").filter((ln) => ln.startsWith("[国服官译锚定]"));
    assert.ok(footerLines.length >= 1 && footerLines.length <= 2);

    // en mode gets ZERO footer injection
    const groundEn = await captureCli(["ground", "fox idol bonded"], {
      env: { ...OFFLINE, POB2_LANG: "en" },
    });
    assert.equal(groundEn.code, 0);
    assert.equal(groundEn.stdout.includes("[国服官译锚定]"), false);

    // zh-TW mode gets ZERO CN footer injection (strict realm isolation)
    const groundTw = await captureCli(["ground", "fox idol bonded"], {
      env: { ...OFFLINE, POB2_LANG: "zh-TW" },
    });
    assert.equal(groundTw.code, 0);
    assert.equal(groundTw.stdout.includes("[国服官译锚定]"), false);

    // --json gets ZERO footer injection
    const groundJson = await captureCli(["ground", "fox idol bonded", "--json"], {
      env: { ...OFFLINE, POB2_LANG: "zh-CN" },
    });
    assert.equal(groundJson.code, 0);
    assert.equal(groundJson.stdout.includes("[国服官译锚定]"), false);
    parseJsonObj(groundJson.stdout);

    // --max-output-bytes enforces exact bytes INCLUDING the footer (body-only byte count must refuse)
    const bodyWithoutFooter = groundCn.stdout
      .split("\n")
      .filter((ln) => !ln.startsWith("[国服官译锚定]"))
      .join("\n");
    const bodyOnlyBytes = Buffer.byteLength(bodyWithoutFooter, "utf8");
    const fullBytes = Buffer.byteLength(groundCn.stdout, "utf8");
    assert.ok(fullBytes > bodyOnlyBytes + 20, "expected footer to add >20 UTF-8 bytes");
    const under = await captureCli(
      ["ground", "fox idol bonded", "--max-output-bytes", String(bodyOnlyBytes)],
      { env: { ...OFFLINE, POB2_LANG: "zh-CN" } },
    );
    assert.equal(under.code, 1);
    assert.match(under.stderr, /POE2-OUTPUT-BUDGET/);

    const fits = await captureCli(
      ["ground", "fox idol bonded", "--max-output-bytes", String(fullBytes + 16)],
      { env: { ...OFFLINE, POB2_LANG: "zh-CN" } },
    );
    assert.equal(fits.code, 0);
    assert.ok(fits.stdout.includes("[国服官译锚定]"));
  });

  it("scans only targeted game-text fields (ignoring headers/paths) with O(n) warm latency", () => {
    // Non-targeted fields (title, path, header) must never trigger matches
    const ignored = extractContextualGlossaryTerms(
      {
        title: "Omen of Whittling",
        filePath: "builds/Omen of Light/Mageblood.xml",
        header: "Chaos Inoculation",
      },
      "Omen of Whittling Omen of Light Mageblood Chaos Inoculation",
    );
    assert.deepEqual(ignored, []);

    // Warm up trie once, then verify O(n) scan speed on realistic payload
    const samplePayload = {
      cards: [
        {
          poe2LiveRule:
            "Omen of Whittling pairs with Chaos Orb, while Essence of the Breach is fractured and Fox Idol allows Body Armour.",
          mods: [
            "Triggers Thunderous Impact on landing",
            "Grants Pale Sovereign's Demand and Chaos Inoculation",
          ],
        },
      ],
    };
    const md =
      "Omen of Whittling / Chaos Orb / Essence of the Breach / Fox Idol / Thunderous Impact / Pale Sovereign's Demand / Chaos Inoculation";
    const warm = extractContextualGlossaryTerms(samplePayload, md);
    assert.ok(warm.some((h) => h.en === "Omen of Whittling" && h.cn === "消减预兆"));
    assert.ok(warm.some((h) => h.en === "Essence of the Breach" && h.cn === "裂隙精华"));
    assert.ok(warm.some((h) => h.en === "Chaos Inoculation" && h.cn === "异灵之体"));

    const iters = 100;
    const t0 = performance.now();
    for (let i = 0; i < iters; i += 1) {
      extractContextualGlossaryTerms(samplePayload, md);
    }
    const avgMs = (performance.now() - t0) / iters;
    assert.ok(avgMs < 0.3, `Expected <0.3ms O(n) glossary scan, got avg=${avgMs.toFixed(3)}ms`);
  });
});
