// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countCodepoints } from "@pob4agents/core";
import { parseD2CorePlanDetailPayload } from "../src/build_import/d2core/client.js";
import { extractD2CoreNotesDocument } from "../src/build_import/d2core/notes.js";
import { renderD2CoreNotesMarkdown } from "../src/build_import/d2core/notes_render.js";

describe("d2core notes default volume governance and --full mode", () => {
  it("bounds oversized guides under 12,000 codepoints with safe section TOC while preserving full mode", () => {
    const bigBody = "装备核心词缀与机制详解，包含武器组切换与天赋优先级。".repeat(320);
    const plan = parseD2CorePlanDetailPayload(
      {
        data: {
          _id: "BIG1",
          game: "poe2",
          season: "poe2-conquerors",
          title: "超大测试攻略",
          owner: "uid_author",
          owner_nick: "作者大佬",
          char: "Warrior",
          ascendancy: "Titan",
          buildGuide: {
            mode: "sections",
            sections: [
              {
                id: "overview",
                scope: "build",
                title: "构筑|总览\\测试",
                content: `<p>${bigBody}</p>`,
              },
              {
                id: "equipment",
                scope: "build",
                title: "装备与配装",
                content: `<p>${bigBody}</p>`,
              },
              { id: "skills", scope: "build", title: "技能与连法", content: `<p>${bigBody}</p>` },
            ],
          },
          variants: [
            {
              name: "终局版",
              level: 95,
              guideSections: [{ id: "variantOverview", content: `<p>${bigBody}</p>` }],
            },
          ],
          comment_count: 15,
        },
      },
      "BIG1",
    );
    const comments = {
      comments: [
        {
          id: "c_pin",
          top: 1,
          fromUid: "uid_user",
          fromNick: "置顶提问",
          likeCount: 50,
          createdAt: 1796800100000,
          content: "置顶关键问答：武器组2必须绑定战吼。",
          picList: [],
          replyCount: 1,
          replies: [
            {
              id: "r_auth",
              fromUid: "uid_author",
              fromNick: "作者大佬",
              toNick: "置顶提问",
              likeCount: 30,
              createdAt: 1796800200000,
              content: "是的，这样触发余震最稳。",
              picList: [],
            },
          ],
        },
        ...Array.from({ length: 14 }, (_, idx) => ({
          id: `c_fill_${idx}`,
          top: 0,
          fromUid: `uid_${idx}`,
          fromNick: `路人${idx}`,
          likeCount: idx,
          createdAt: 1796800300000 + idx * 1000,
          content: `这是一条较长的普通水评内容编号${idx}，用来测试评论区裁剪策略。`.repeat(8),
          picList: [],
          replyCount: 0,
          replies: [],
        })),
      ],
      total: 15,
      fetchedPages: 1,
      hasMore: false,
    };

    const doc = extractD2CoreNotesDocument(plan, comments);
    const compactMd = renderD2CoreNotesMarkdown(doc);
    const fullMd = renderD2CoreNotesMarkdown(doc, { full: true });

    assert.ok(
      countCodepoints(fullMd) > 20_000,
      `Expected fullMd > 20000 chars, got ${countCodepoints(fullMd)}`,
    );
    assert.ok(
      countCodepoints(compactMd) < 12_000,
      `Expected compactMd < 12000 chars, got ${countCodepoints(compactMd)}`,
    );
    assert.ok(compactMd.includes("## 章节目录"));
    // Verify Markdown table cell escaping: backslash escaped BEFORE pipe
    assert.ok(compactMd.includes("构筑\\|总览\\\\测试"));
    assert.ok(compactMd.includes("--section"));
    assert.ok(compactMd.includes("--full"));
    assert.ok(compactMd.includes("[置顶] **置顶提问**"));
    assert.ok(compactMd.includes("[作者] **作者大佬**"));
  });
});
