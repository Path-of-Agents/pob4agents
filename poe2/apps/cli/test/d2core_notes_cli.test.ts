// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import type { HttpTransport } from "@pob4agents/importers";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function createMockD2CoreTransport(): {
  readonly transport: HttpTransport;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const transport: HttpTransport = async (req) => {
    const rawBody =
      typeof req.body === "string"
        ? req.body
        : req.body !== undefined
          ? Buffer.from(req.body).toString("utf8")
          : "{}";
    const outer = parseJsonObj(rawBody);
    const fn = typeof outer.function_name === "string" ? outer.function_name : "";
    calls.push(fn);

    const inner =
      fn === "function-planner-queryplandetail"
        ? {
            data: {
              _id: "269O",
              game: "poe2",
              season: "poe2-conquerors",
              title: "Fubgun 1.0 锐眼冰射开荒翻译攻略",
              owner: "uid_zhanqing",
              owner_nick: "盏青",
              char: "Ranger",
              ascendancy: "Deadeye",
              _updateTime: 1796800000000,
              buildGuide: {
                mode: "sections",
                sections: [
                  {
                    id: "overview",
                    scope: "build",
                    title: "构筑总览",
                    content:
                      '<p>核心技能<span data-w-e-type="mention" data-value="冰霜射击" tooltip="poe2_db:gem|Metadata%2FItems%2FGem%2FSkillGemIceShot">[冰霜射击]</span>，商人正则：<code>"!Mace|Staff" "movem"</code></p>',
                  },
                  { id: "variantOverview", scope: "variant", title: "变体说明" },
                ],
              },
              variants: [
                {
                  name: "1-14级（第一章）",
                  level: 14,
                  guideSections: [{ id: "variantOverview", content: "<p>第一章冰射起步。</p>" }],
                },
                {
                  name: "60+级",
                  level: 65,
                  guideSections: [{ id: "variantOverview", content: "<p>终局双武器组切换。</p>" }],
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
                from_uid: "uid_user1",
                from_nick: "提问玩家",
                likeCount: 7,
                content: "武器组2怎么绑定？",
                pic_list: [],
                reply_count: 1,
                replyList: [
                  {
                    _id: "r1",
                    from_uid: "uid_zhanqing",
                    from_nick: "盏青",
                    to_nick: "提问玩家",
                    likeCount: 15,
                    content: "冰冻印记绑定武器组2即可。",
                  },
                ],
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
  return { transport, calls };
}

describe("CLI pob2 notes <d2core_url> zero-engine direct reader", () => {
  it("reads full guide notes and comments with zero daemon startup and supports --var, --no-comments, --section, --json, --fields", async () => {
    const emptyRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-d2core-notes-cli-"));
    try {
      const mock = createMockD2CoreTransport();
      const baseOpts = {
        runtimeDir: emptyRuntime,
        env: { POB2_ENGINE_DIR: path.join(emptyRuntime, "no-engine-here") },
        httpTransport: mock.transport,
      };

      // 1. Default Markdown output with comments ON
      const mdRes = await captureCli(
        ["notes", "https://www.d2core.com/poe2/planner?bd=269O"],
        baseOpts,
      );
      assert.equal(mdRes.code, 0, mdRes.stderr);
      assert.ok(mdRes.stdout.includes("Fubgun 1.0 锐眼冰射开荒翻译攻略"));
      assert.ok(mdRes.stdout.includes("[冰霜射击]"));
      assert.ok(mdRes.stdout.includes('`"!Mace|Staff" "movem"`'));
      assert.ok(mdRes.stdout.includes("[置顶] **提问玩家**"));
      assert.ok(mdRes.stdout.includes("[作者] **盏青** 回复 提问玩家"));
      // Proof zero daemon state file was created
      assert.equal(fs.existsSync(path.join(emptyRuntime, "daemon_poe2.json")), false);

      // 2. --no-comments skips comment cloud function call completely
      mock.calls.length = 0;
      const noComments = await captureCli(
        [
          "notes",
          "https://www.d2core.com/poe2/planner?bd=269O",
          "--var",
          "1",
          "--no-comments",
          "--json",
        ],
        baseOpts,
      );
      assert.equal(noComments.code, 0, noComments.stderr);
      assert.deepEqual(mock.calls, ["function-planner-queryplandetail"]);
      const ncObj = parseJsonObj(noComments.stdout);
      assert.equal(ncObj.ok, true);
      assert.equal(ncObj.sourceKind, "d2core_notes");
      assert.equal(ncObj.commentsIncluded, false);
      assert.ok(Array.isArray(ncObj.variantNotes) && ncObj.variantNotes.length === 1);

      // 3. --section overview + --fields projection
      const proj = await captureCli(
        [
          "notes",
          "https://www.d2core.com/poe2/planner?bd=269O",
          "--section",
          "overview",
          "--fields",
          "meta.title,commentsIncluded,globalSections.id",
          "--json",
        ],
        baseOpts,
      );
      assert.equal(proj.code, 0, proj.stderr);
      const projObj = parseJsonObj(proj.stdout);
      assert.equal(projObj.ok, true);
      assert.equal(projObj.commentsIncluded, false);
      assert.ok(isRecord(projObj.meta) && projObj.meta.title === "Fubgun 1.0 锐眼冰射开荒翻译攻略");
    } finally {
      fs.rmSync(emptyRuntime, { recursive: true, force: true });
    }
  });

  it("rejects incompatible flag combinations cleanly with POE2-INVALID-ARGS", async () => {
    const emptyRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-d2core-notes-err-"));
    try {
      const opts = { runtimeDir: emptyRuntime, env: {} };

      const targetWithUrl = await captureCli(
        ["notes", "https://www.d2core.com/poe2/planner?bd=269O", "--target", "main", "--json"],
        opts,
      );
      assert.equal(targetWithUrl.code, 1);
      assert.equal(parseJsonObj(targetWithUrl.stdout).code, "POE2-INVALID-ARGS");

      const varWithoutUrl = await captureCli(["notes", "--var", "2", "--json"], opts);
      assert.equal(varWithoutUrl.code, 1);
      assert.equal(parseJsonObj(varWithoutUrl.stdout).code, "POE2-INVALID-ARGS");

      const noCommentsWithoutUrl = await captureCli(["notes", "--no-comments", "--json"], opts);
      assert.equal(noCommentsWithoutUrl.code, 1);
      assert.equal(parseJsonObj(noCommentsWithoutUrl.stdout).code, "POE2-INVALID-ARGS");

      const sectionWithoutUrl = await captureCli(
        ["notes", "--section", "overview", "--json"],
        opts,
      );
      assert.equal(sectionWithoutUrl.code, 1);
      assert.equal(parseJsonObj(sectionWithoutUrl.stdout).code, "POE2-INVALID-ARGS");

      const nonD2CoreUrl = await captureCli(["notes", "https://pobb.in/abc123", "--json"], opts);
      assert.equal(nonD2CoreUrl.code, 1);
      assert.equal(parseJsonObj(nonD2CoreUrl.stdout).code, "POE2-INVALID-ARGS");
    } finally {
      fs.rmSync(emptyRuntime, { recursive: true, force: true });
    }
  });
});

if (process.env.POB2_LIVE_D2CORE_TESTS === "1") {
  describe("Live d2core 6-sample direct notes & import regression", () => {
    const LIVE_IDS = ["25Q7", "269O", "26dZ", "26fx", "26cF", "1BxR"] as const;
    for (const id of LIVE_IDS) {
      it(`fetches live notes & converts d2core sample ${id}`, async () => {
        const url = `https://www.d2core.com/poe2/planner?bd=${id}`;
        const notesRes = await captureCli(["notes", url, "--json"], { env: process.env });
        assert.equal(notesRes.code, 0, notesRes.stderr);
        const notesObj = parseJsonObj(notesRes.stdout);
        assert.equal(notesObj.ok, true);
        assert.equal(notesObj.sourceKind, "d2core_notes");

        const impRes = await captureCli(["import", url, "--json"], { env: process.env });
        assert.equal(impRes.code, 0, impRes.stderr);
        const impObj = parseJsonObj(impRes.stdout);
        assert.equal(impObj.ok, true);
        assert.equal(impObj.sourceKind, "d2core_url");
        const warnings = Array.isArray(impObj.warnings)
          ? impObj.warnings.filter((w): w is string => typeof w === "string")
          : [];
        const unmappedSoulCores = warnings.filter((w) => w.includes("Unmapped SoulCore"));
        assert.deepEqual(
          unmappedSoulCores,
          [],
          `Expected 0 unmapped SoulCore warnings for ${id}, got: ${unmappedSoulCores.join("; ")}`,
        );
      });
    }
  });
}
