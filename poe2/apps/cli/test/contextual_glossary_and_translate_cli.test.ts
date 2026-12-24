// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { isRecord } from "@pob4agents/core";
import {
  extractContextualGlossaryTerms,
  formatContextualGlossaryFooter,
} from "../src/cli/glossary_footer.js";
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

  it("scans only targeted game-text fields deterministically with deduplication, caps, prototype-key safety, and order-independent unique CN", () => {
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

    // Realistic payload with repeated terms, Against the Darkness canonical CN, and max-8 cap
    const samplePayload = {
      cards: [
        {
          poe2LiveRule:
            "Omen of Whittling pairs with Chaos Orb and Omen of Whittling again, while Essence of the Breach, Fox Idol, Against the Darkness, Omen of Light, Omen of Sinistral Erasure, Omen of Dextral Erasure, Omen of Amelioration, and Chaos Inoculation appear.",
          mods: [
            "Triggers Thunderous Impact on landing",
            "Grants Pale Sovereign's Demand and Against the Darkness",
          ],
        },
      ],
    };
    const md =
      "Omen of Whittling / Chaos Orb / Essence of the Breach / Fox Idol / Against the Darkness / Omen of Light / Omen of Sinistral Erasure / Omen of Dextral Erasure / Omen of Amelioration / Thunderous Impact / Pale Sovereign's Demand / Chaos Inoculation";
    const hits = extractContextualGlossaryTerms(samplePayload, md);
    assert.equal(hits.length, 8, "glossary hits must cap deterministically at 8 terms");
    assert.equal(new Set(hits.map((h) => h.en)).size, hits.length, "terms must be deduplicated");
    assert.ok(hits.some((h) => h.en === "Omen of Whittling" && h.cn === "消减预兆"));
    assert.ok(hits.some((h) => h.en === "Essence of the Breach" && h.cn === "裂隙精华"));
    assert.ok(
      hits.some((h) => h.en === "Against the Darkness" && h.cn === "抗衡黑暗"),
      `expected Against the Darkness=抗衡黑暗, got ${JSON.stringify(hits)}`,
    );
    const footerLines = formatContextualGlossaryFooter(hits).split("\n");
    assert.equal(footerLines.length, 2, "8 terms must format into exactly 2 footer lines");

    // Prototype-key safety + bounded large input handling
    const protoPayload: Record<string, unknown> = Object.assign(Object.create(null), {
      __proto__: { line: "Chaos Inoculation" },
      constructor: "Omen of Light",
      toString: "Fox Idol",
      lines: [
        "__proto__ constructor toString hasOwnProperty Omen of Whittling",
        `${"padding ".repeat(8_000)} Against the Darkness`,
      ],
    });
    const protoHits = extractContextualGlossaryTerms(
      protoPayload,
      "Omen of Whittling Against the Darkness",
    );
    assert.ok(protoHits.some((h) => h.en === "Omen of Whittling" && h.cn === "消减预兆"));

    // Order-independent unique CN across two distinct temporary asset dirs in the same process
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-glossary-order-"));
    try {
      const makeDir = (name: string, zhToUnique: Record<string, string>): string => {
        const dir = path.join(tmpRoot, name, "data");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, "wegame_cn_stat_patch.json.gz"),
          zlib.gzipSync(JSON.stringify({ zh_to_unique: zhToUnique, static_en_to_cn: {} })),
        );
        fs.writeFileSync(
          path.join(dir, "poe2db_reference.json.gz"),
          zlib.gzipSync(
            JSON.stringify({
              entries: [
                {
                  kind: "unique",
                  slug: "unq_against_the_darkness",
                  name: "Against the Darkness Time-Lost Diamond",
                  nameZh: "抗衡黑暗",
                },
              ],
            }),
          ),
        );
        return path.join(tmpRoot, name);
      };
      const dirA = makeDir("a", {
        力抗黑暗: "Against the Darkness",
        抗衡黑暗: "Against the Darkness",
      });
      const dirB = makeDir("b", {
        抗衡黑暗: "Against the Darkness",
        力抗黑暗: "Against the Darkness",
      });
      const hitsA = extractContextualGlossaryTerms(
        { line: "Socket Against the Darkness here" },
        "Socket Against the Darkness here",
        dirA,
      );
      const hitsB = extractContextualGlossaryTerms(
        { line: "Socket Against the Darkness here" },
        "Socket Against the Darkness here",
        dirB,
      );
      assert.deepEqual(hitsA, [{ en: "Against the Darkness", cn: "抗衡黑暗", priority: 2 }]);
      assert.deepEqual(hitsB, hitsA);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("handles empty -q and blank queries cleanly in CLI data translate", async () => {
    const emptyQ = await captureCli(["data", "translate", "-q", "", "--json"], { env: OFFLINE });
    assert.equal(emptyQ.code, 0, emptyQ.stderr || emptyQ.stdout);
    const emptyQObj = parseJsonObj(emptyQ.stdout);
    assert.equal(emptyQObj.mode, "batch");
    assert.equal(emptyQObj.totalCount, 0);
    assert.deepEqual(emptyQObj.results, []);

    const protoCli = await captureCli(
      ["data", "translate", "__proto__", "--realm", "cn", "--json"],
      {
        env: OFFLINE,
      },
    );
    assert.equal(protoCli.code, 0, protoCli.stderr || protoCli.stdout);
    const protoObj = parseJsonObj(protoCli.stdout);
    assert.equal(protoObj.count, 0);
    assert.equal(protoObj.cnStatus, "NO_CN");
  });
});
