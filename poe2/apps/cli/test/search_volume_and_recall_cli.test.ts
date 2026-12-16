// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { countCodepoints, isRecord } from "@pob4agents/core";
import type { HttpTransport } from "@pob4agents/importers";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("CLI offline recall, output volume governance, Haste isolation, and CN trade stats folding", () => {
  it("keeps 5-term batch ground Markdown under 10,000 chars by default, supports --verbose, and isolates Haste", async () => {
    const tmp = makeTempDir("pob2-cli-ground-vol-");
    try {
      const env = {
        POB2_RUNTIME_DIR: path.join(tmp, "rt"),
        POB2_ENGINE_DIR: path.join(tmp, "no-eng"),
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      const compact = await captureCli(
        [
          "ground",
          "-q",
          "armour",
          "-q",
          "evasion",
          "-q",
          "energy shield",
          "-q",
          "block",
          "-q",
          "crit",
        ],
        { env, runtimeDir: env.POB2_RUNTIME_DIR },
      );
      assert.equal(compact.code, 0, compact.stderr);
      const compactLen = countCodepoints(compact.stdout);
      assert.ok(
        compactLen < 10_000,
        `Expected 5-term batch ground compact Markdown < 10,000 chars, got ${compactLen}`,
      );
      assert.ok(compact.stdout.includes("Compact Batch Mode"));
      assert.ok(compact.stdout.includes("armour_formula_and_before_resistances"));

      const verboseOut = path.join(tmp, "ground-verbose.md");
      const verbose = await captureCli(
        [
          "ground",
          "-q",
          "armour",
          "-q",
          "evasion",
          "-q",
          "energy shield",
          "-q",
          "block",
          "-q",
          "crit",
          "--verbose",
          "--out",
          verboseOut,
        ],
        { env, runtimeDir: env.POB2_RUNTIME_DIR },
      );
      assert.equal(verbose.code, 0, verbose.stderr);
      const verboseText = fs.readFileSync(verboseOut, "utf8");
      assert.ok(
        countCodepoints(verboseText) > compactLen,
        `Expected --verbose batch output (${countCodepoints(verboseText)}) to be richer than compact default (${compactLen})`,
      );
      assert.ok(verboseText.includes("**Live Rule**"));

      // Haste in a batch isolates only Haste without killing sibling valid PoE2 queries
      const withHaste = await captureCli(
        ["ground", "-q", "armour", "-q", "Haste", "-q", "spirit"],
        { env, runtimeDir: env.POB2_RUNTIME_DIR },
      );
      assert.equal(withHaste.code, 0, withHaste.stderr);
      assert.ok(withHaste.stdout.includes("2 hit / 0 miss / 1 isolated"));
      assert.ok(withHaste.stdout.includes("POE1_HASTE_AURA_VS_POE2_HASTE"));
      assert.ok(withHaste.stdout.includes("armour_formula_and_before_resistances"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("renders >20 data unique items with --limit, surfaces missing-engine guidance, and recalls full Rage nodes for data tree '怒火'", async () => {
    const tmp = makeTempDir("pob2-cli-data-recall-");
    try {
      const uniquesDir = path.join(tmp, "engine", "PoE2", "Data", "Uniques");
      fs.mkdirSync(uniquesDir, { recursive: true });
      const blocks = Array.from(
        { length: 25 },
        (_, idx) => `[[
Solar Band ${idx + 1}
Gold Ring
Implicits: 0
+20% to Fire Resistance
Unique Zenith Marker ${idx + 1}
]]`,
      );
      fs.writeFileSync(
        path.join(uniquesDir, "ring.lua"),
        `return {\n${blocks.join(",\n")}\n}\n`,
        "utf8",
      );
      const env = {
        POB2_RUNTIME_DIR: path.join(tmp, "rt"),
        POB2_ENGINE_DIR: path.join(tmp, "engine"),
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      const over20Md = await captureCli(
        ["data", "unique", "Unique Zenith Marker", "--limit", "30"],
        { env, runtimeDir: env.POB2_RUNTIME_DIR },
      );
      assert.equal(over20Md.code, 0, over20Md.stderr);
      assert.ok(over20Md.stdout.includes("Solar Band 25"));

      const missing10 = await captureCli(["data", "unique", "为了乌托邦"], {
        env,
        runtimeDir: env.POB2_RUNTIME_DIR,
      });
      assert.equal(missing10.code, 0, missing10.stderr);
      assert.ok(missing10.stdout.includes("For Utopia"));
      assert.ok(missing10.stdout.includes("pob2 trade search"));

      const treeRage = await captureCli(["data", "tree", "怒火", "--limit", "50", "--json"], {
        env,
        runtimeDir: env.POB2_RUNTIME_DIR,
      });
      assert.equal(treeRage.code, 0, treeRage.stderr);
      const treeObj = parseJsonObj(treeRage.stdout);
      assert.equal(treeObj.ok, true);
      assert.ok(
        typeof treeObj.count === "number" && treeObj.count >= 30,
        `Expected >= 30 Rage nodes via CLI, got ${String(treeObj.count)}`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("caps oversized d2core notes Markdown under 12,000 chars by default while supporting --full and lossless --json", async () => {
    const tmp = makeTempDir("pob2-cli-d2core-vol-");
    try {
      const longPara = "终局配装与技能循环详细说明，涵盖武器组切换与天赋路线。".repeat(300);
      const transport: HttpTransport = async (req) => {
        const rawBody =
          typeof req.body === "string"
            ? req.body
            : req.body !== undefined
              ? Buffer.from(req.body).toString("utf8")
              : "{}";
        const outer = parseJsonObj(rawBody);
        const fn = typeof outer.function_name === "string" ? outer.function_name : "";
        const inner =
          fn === "function-planner-queryplandetail"
            ? {
                data: {
                  _id: "VOL1",
                  game: "poe2",
                  season: "poe2-conquerors",
                  title: "超长构筑攻略测试",
                  owner: "uid_a",
                  owner_nick: "攻略作者",
                  char: "Ranger",
                  ascendancy: "Deadeye",
                  buildGuide: {
                    mode: "sections",
                    sections: [
                      {
                        id: "overview",
                        scope: "build",
                        title: "构筑总览",
                        content: `<p>${longPara}</p>`,
                      },
                      {
                        id: "equipment",
                        scope: "build",
                        title: "装备推荐",
                        content: `<p>${longPara}</p>`,
                      },
                      {
                        id: "skills",
                        scope: "build",
                        title: "技能连法",
                        content: `<p>${longPara}</p>`,
                      },
                    ],
                  },
                  variants: [
                    {
                      name: "90级终局",
                      level: 90,
                      guideSections: [{ id: "variantOverview", content: `<p>${longPara}</p>` }],
                    },
                  ],
                  comment_count: 1,
                },
              }
            : {
                data: [
                  {
                    _id: "c1",
                    top: 1,
                    from_uid: "uid_a",
                    from_nick: "攻略作者",
                    likeCount: 99,
                    content: "置顶作者补充：1.0 弓基底优先高物伤。",
                    pic_list: [],
                    reply_count: 0,
                    replyList: [],
                  },
                ],
                total: 1,
                hasNextPage: false,
              };
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(
            JSON.stringify({ code: "0", data: { response_data: JSON.stringify(inner) } }),
            "utf8",
          ),
        };
      };

      const opts = {
        runtimeDir: tmp,
        env: { POB2_ENGINE_DIR: path.join(tmp, "no-eng"), POB2_NO_CHANGELOG_NOTICE: "1" },
        httpTransport: transport,
      };
      const url = "https://www.d2core.com/poe2/planner?bd=VOL1";

      const defaultMd = await captureCli(["notes", url], opts);
      assert.equal(defaultMd.code, 0, defaultMd.stderr);
      assert.ok(
        countCodepoints(defaultMd.stdout) < 12_000,
        `Expected default notes < 12,000 chars, got ${countCodepoints(defaultMd.stdout)}`,
      );
      assert.ok(defaultMd.stdout.includes("## 章节目录"));
      assert.ok(defaultMd.stdout.includes("--section"));
      assert.ok(defaultMd.stdout.includes("--full"));

      const fullOut = path.join(tmp, "d2core-full.md");
      const fullMd = await captureCli(["notes", url, "--full", "--out", fullOut], opts);
      assert.equal(fullMd.code, 0, fullMd.stderr);
      const fullText = fs.readFileSync(fullOut, "utf8");
      assert.ok(
        countCodepoints(fullText) > 20_000,
        `Expected --full output > 20,000 chars, got ${countCodepoints(fullText)}`,
      );

      const jsonRes = await captureCli(["notes", url, "--json"], opts);
      assert.equal(jsonRes.code, 0, jsonRes.stderr);
      const jsonObj = parseJsonObj(jsonRes.stdout);
      assert.ok(Array.isArray(jsonObj.globalSections) && jsonObj.globalSections.length === 3);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("folds CN trade stats variants by default and supports --all-types for '最大生命'", async () => {
    const tmp = makeTempDir("pob2-cli-trade-fold-");
    const metaDir = path.join(tmp, "meta");
    fs.mkdirSync(metaDir, { recursive: true });
    try {
      const prefixes = [
        "explicit",
        "crafted",
        "desecrated",
        "enchant",
        "fractured",
        "rune",
      ] as const;
      const makeStats = (label: string) => ({
        result: prefixes.map((pfx) => ({
          id: pfx,
          label: pfx,
          entries: [{ id: `${pfx}.stat_3299347043`, text: label, type: pfx }],
        })),
      });
      const emptyItems = { result: [] };
      const leagues = { result: [{ id: "Standard", text: "Standard" }] };
      for (const realm of ["intl", "cn", "tw"] as const) {
        fs.writeFileSync(
          path.join(metaDir, `${realm}_stats.json`),
          JSON.stringify(makeStats(realm === "cn" ? "# 生命上限" : "# to maximum Life")),
          "utf8",
        );
        fs.writeFileSync(
          path.join(metaDir, `${realm}_items.json`),
          JSON.stringify(emptyItems),
          "utf8",
        );
        fs.writeFileSync(
          path.join(metaDir, `${realm}_leagues.json`),
          JSON.stringify(leagues),
          "utf8",
        );
      }

      const folded = await captureCli([
        "trade",
        "stats",
        "最大生命",
        "--realm",
        "cn",
        "--meta-dir",
        metaDir,
        "--offline",
      ]);
      assert.equal(folded.code, 0, folded.stderr);
      assert.ok(folded.stdout.includes("explicit.stat_3299347043"));
      assert.ok(
        folded.stdout.includes(
          "[variants: explicit, crafted, fractured, desecrated, enchant, rune]",
        ),
      );

      const allTypes = await captureCli([
        "trade",
        "stats",
        "最大生命",
        "--realm",
        "cn",
        "--meta-dir",
        metaDir,
        "--all-types",
        "--offline",
        "--json",
      ]);
      assert.equal(allTypes.code, 0, allTypes.stderr);
      const parsed = parseJsonObj(allTypes.stdout);
      assert.equal(parsed.count, 6);
      assert.equal(parsed.allTypes, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
