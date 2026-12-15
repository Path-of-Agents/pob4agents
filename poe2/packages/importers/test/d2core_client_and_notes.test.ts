// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { describe, it } from "node:test";
import { AppError, isRecord } from "@pob4agents/core";
import { classifyImportInput } from "../src/build_import/classify.js";
import {
  buildD2CoreAuthHeader,
  D2CORE_COMMENT_QUERY_FN,
  D2CORE_PLAN_DETAIL_FN,
  DEFAULT_D2CORE_APP_ACCESS_KEY,
  fetchD2CoreComments,
  fetchD2CorePlanDetail,
  resolveD2CoreAppAccessKey,
} from "../src/build_import/d2core/client.js";
import {
  extractD2CoreNotesDocument,
  fetchD2CoreNotes,
  formatD2CoreNotesForPob2Xml,
  renderD2CoreNotesMarkdown,
} from "../src/build_import/d2core/notes.js";
import { convertD2CoreRichTextToMarkdown } from "../src/build_import/d2core/richtext.js";
import { classifyD2CoreUrl } from "../src/build_import/d2core/url.js";

function makeTcbResponse(inner: unknown): string {
  return JSON.stringify({
    code: "0",
    data: { response_data: JSON.stringify(inner) },
  });
}

function createRealisticPlanPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    data: {
      _id: "25Q7",
      game: "poe2",
      season: "poe2-conquerors",
      title: "Fubgun 1.0 锐眼闪电箭开荒攻略",
      owner: "uid_author_001",
      owner_nick: "盏青",
      char: "Ranger",
      ascendancy: "Deadeye",
      _updateTime: 1796800000000,
      video: "https://www.bilibili.com/video/BV1test123/",
      buildGuide: {
        mode: "sections",
        sections: [
          {
            id: "overview",
            scope: "build",
            title: "构筑总览",
            content:
              '<p>核心技能<span data-w-e-type="mention" data-value="闪电箭矢" tooltip="poe2_db:gem|Metadata%2FItems%2FGems%2FSkillGemLightningArrow">[闪电箭矢]</span>，商人正则：<code>"!Mace|Staff" "[3-9]\\d% to.*Bow Skill"</code></p>' +
              '<p><a href="https://www.d2core.com/poe2/planner?bd=269O&var=6">冰射版本</a> <a href="javascript:alert(1)">badlink</a></p>' +
              '<p><img src="https://cdn.d2core.com/ugc/demo.png" alt="配图"/><img src="data:image/png;base64,AAAA" alt="内联"/></p>',
          },
          { id: "variantOverview", scope: "variant", title: "变体说明" },
        ],
      },
      variants: [
        {
          name: "1-14级",
          level: 14,
          guideSections: [
            { id: "variantOverview", content: "<p>第一章优先拿弓与移速鞋。</p>" },
          ],
          passives: JSON.stringify({
            passive_tree: {
              charClass: "DexFour",
              ascendancy: "Ranger1",
              active: 0,
              variants: [{ history: [100, 101], notes: "前期先走投射物伤害" }],
            },
          }),
          skill: { "0_0": { key: "Metadata/Items/Gems/SkillGemLightningArrow", level: 5 } },
        },
        {
          name: "53级+",
          level: 54,
          guideSections: [
            { id: "variantOverview", content: "<p>异界前补齐三抗。</p>" },
          ],
          passives: JSON.stringify({
            passive_tree: {
              charClass: "DexFour",
              ascendancy: "Ranger1",
              active: 0,
              variants: [{ history: [100, 101, 102] }],
            },
          }),
          skill: { "0_0": { key: "Metadata/Items/Gems/SkillGemLightningArrow", level: 13 } },
        },
      ],
      comment_count: 2,
      ...overrides,
    },
  };
}

function createRealisticCommentsPayload(): Record<string, unknown> {
  return {
    data: [
      {
        _id: "c_pinned",
        top: 1,
        from_uid: "uid_author_001",
        from_nick: "盏青",
        likeCount: 42,
        _createTime: 1796800100000,
        content: "置顶提醒：1.0 弓基底请优先挑高物理底材。",
        pic_list: ["https://cdn.d2core.com/ugc/c1.jpg"],
        reply_count: 1,
        replyList: [
          {
            _id: "r_1",
            from_uid: "uid_reader_002",
            from_nick: "流放老哥",
            to_nick: "盏青",
            likeCount: 5,
            _createTime: 1796800200000,
            content: "收到，感谢搬运！",
          },
        ],
      },
      {
        _id: "c_q",
        top: 0,
        from_uid: "uid_reader_003",
        from_nick: "萌新弓手",
        likeCount: 9,
        _createTime: 1796800300000,
        content: "请问武器组2怎么切？",
        pic_list: [],
        reply_count: 1,
        replyList: [
          {
            _id: "r_author",
            from_uid: "uid_author_001",
            from_nick: "盏青",
            to_nick: "萌新弓手",
            likeCount: 11,
            _createTime: 1796800400000,
            content: "流电印记绑武器组2，点对应天赋即可自动切。",
          },
        ],
      },
    ],
    total: 2,
    pageIndex: 1,
    pageSize: 20,
    hasNextPage: false,
  };
}

async function startLoopbackTcbServer(
  handler: (
    fnName: string,
    reqData: Record<string, unknown>,
    headers: http.IncomingHttpHeaders,
    res: http.ServerResponse,
  ) => void,
): Promise<{ readonly baseUrl: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const parsed: unknown = JSON.parse(raw);
      assert.ok(isRecord(parsed));
      const fnName = typeof parsed.function_name === "string" ? parsed.function_name : "";
      const innerRaw = typeof parsed.request_data === "string" ? parsed.request_data : "{}";
      const innerParsed: unknown = JSON.parse(innerRaw);
      handler(fnName, isRecord(innerParsed) ? innerParsed : {}, req.headers, res);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/web?env=diablocore-4gkv4qjs9c6a0b40`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("d2core URL classification & CloudBase client", () => {
  it("classifies valid planner URLs, scheme-less inputs, var params, and rejects invalid/non-PoE2 paths", () => {
    const validFull = classifyD2CoreUrl("https://www.d2core.com/poe2/planner?bd=25Q7&var=5&active=1");
    assert.deepEqual(validFull, {
      status: "valid",
      id: "25Q7",
      variant: 5,
      canonicalUrl: "https://www.d2core.com/poe2/planner?bd=25Q7&var=5",
    });

    const schemeless = classifyD2CoreUrl("（d2core.com/poe2/planner?bd=269O。）");
    assert.deepEqual(schemeless, {
      status: "valid",
      id: "269O",
      canonicalUrl: "https://www.d2core.com/poe2/planner?bd=269O",
    });

    const classified = classifyImportInput("https://www.d2core.com/poe2/planner?bd=26dZ");
    assert.equal(classified.kind, "d2core");
    assert.equal(classified.id, "26dZ");

    const d4 = classifyD2CoreUrl("https://www.d2core.com/d4/planner?bd=1234");
    assert.equal(d4?.status, "unsupported");
    if (d4?.status === "unsupported") {
      assert.equal(d4.reason, "d2core_non_poe2_game");
      assert.equal(d4.detectedGame, "d4");
    }

    const missingBd = classifyD2CoreUrl("https://www.d2core.com/poe2/planner");
    assert.equal(missingBd?.status, "unsupported");
    const badVar = classifyD2CoreUrl("https://www.d2core.com/poe2/planner?bd=25Q7&var=0");
    assert.equal(badVar?.status, "unsupported");
    assert.equal(classifyD2CoreUrl("https://evild2core.com/poe2/planner?bd=25Q7"), null);
  });

  it("signs X-TCB-App-Source with standard HS256 JWT and honors POB2_D2CORE_APP_ACCESS_KEY override", () => {
    const customKey = "test-override-key-98765";
    assert.equal(
      resolveD2CoreAppAccessKey({ POB2_D2CORE_APP_ACCESS_KEY: customKey }),
      customKey,
    );
    assert.equal(resolveD2CoreAppAccessKey({}), DEFAULT_D2CORE_APP_ACCESS_KEY);

    const ts = 1796800123456;
    const header = buildD2CoreAuthHeader(customKey, ts);
    assert.ok(header.startsWith(`timestamp=${ts};appAccessKeyId=1;appSign=diablocore;sign=`));
    const jwt = header.slice(header.indexOf("sign=") + 5);
    const parts = jwt.split(".");
    assert.equal(parts.length, 3);
    const [h, p, s] = parts;
    assert.ok(h !== undefined && p !== undefined && s !== undefined);
    const expectedSig = crypto
      .createHmac("sha256", customKey)
      .update(`${h}.${p}`)
      .digest("base64url");
    assert.equal(s, expectedSig);
    const decodedPayload: unknown = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    assert.deepEqual(decodedPayload, {
      data: {},
      timestamp: ts,
      appAccessKeyId: 1,
      appSign: "diablocore",
    });
  });

  it("fetches plan & comments over loopback HTTP, rejects non-PoE2 games, 404s, redirects, offline and auth failures", async () => {
    let mode: "ok" | "not_found" | "d4_game" | "auth_401" | "redirect" = "ok";
    let sawAuthHeader = false;
    const srv = await startLoopbackTcbServer((fn, _reqData, headers, res) => {
      if (typeof headers["x-tcb-app-source"] === "string" && headers["x-tcb-app-source"].includes("sign=")) {
        sawAuthHeader = true;
      }
      if (mode === "auth_401") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: "INVALID_SIGN", message: "bad sign" }));
        return;
      }
      if (mode === "redirect") {
        res.writeHead(302, { Location: "https://example.com/evil" });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      if (fn === D2CORE_PLAN_DETAIL_FN) {
        if (mode === "not_found") {
          res.end(makeTcbResponse({ errMsg: "数据不存在" }));
        } else if (mode === "d4_game") {
          res.end(makeTcbResponse(createRealisticPlanPayload({ game: "d4" })));
        } else {
          res.end(makeTcbResponse(createRealisticPlanPayload()));
        }
        return;
      }
      if (fn === D2CORE_COMMENT_QUERY_FN) {
        res.end(makeTcbResponse(createRealisticCommentsPayload()));
        return;
      }
      res.end(makeTcbResponse({}));
    });

    try {
      const plan = await fetchD2CorePlanDetail("25Q7", {
        d2coreApiBaseUrl: srv.baseUrl,
        allowLoopbackForTest: true,
      });
      assert.equal(sawAuthHeader, true);
      assert.equal(plan.id, "25Q7");
      assert.equal(plan.variants.length, 2);

      const comments = await fetchD2CoreComments("25Q7", {
        d2coreApiBaseUrl: srv.baseUrl,
        allowLoopbackForTest: true,
      });
      assert.equal(comments.comments.length, 2);
      assert.equal(comments.comments[0]?.top, 1);
      assert.equal(comments.comments[1]?.replies[0]?.fromUid, "uid_author_001");

      mode = "not_found";
      await assert.rejects(
        () =>
          fetchD2CorePlanDetail("NOPE", {
            d2coreApiBaseUrl: srv.baseUrl,
            allowLoopbackForTest: true,
          }),
        (err: unknown) => err instanceof AppError && err.details?.reason === "d2core_not_found",
      );

      mode = "d4_game";
      await assert.rejects(
        () =>
          fetchD2CorePlanDetail("D4ID", {
            d2coreApiBaseUrl: srv.baseUrl,
            allowLoopbackForTest: true,
          }),
        (err: unknown) => err instanceof AppError && err.details?.reason === "d2core_cross_game",
      );

      mode = "auth_401";
      await assert.rejects(
        () =>
          fetchD2CorePlanDetail("25Q7", {
            d2coreApiBaseUrl: srv.baseUrl,
            allowLoopbackForTest: true,
          }),
        (err: unknown) =>
          err instanceof AppError && err.message.includes("POB2_D2CORE_APP_ACCESS_KEY"),
      );

      mode = "redirect";
      await assert.rejects(
        () =>
          fetchD2CorePlanDetail("25Q7", {
            d2coreApiBaseUrl: srv.baseUrl,
            allowLoopbackForTest: true,
          }),
        (err: unknown) => err instanceof AppError && err.message.includes("redirect"),
      );

      // SSRF block when loopback is NOT explicitly enabled
      await assert.rejects(
        () => fetchD2CorePlanDetail("25Q7", { d2coreApiBaseUrl: srv.baseUrl }),
        (err: unknown) => err instanceof AppError,
      );

      // Offline block for non-loopback endpoint
      await assert.rejects(
        () => fetchD2CorePlanDetail("25Q7", { offline: true }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-OFFLINE-BLOCKED",
      );
    } finally {
      await srv.close();
    }
  });
});

describe("d2core linear richtext & full notes extraction", () => {
  it("converts mentions, verbatim vendor regexes, safe links, images, and handles adversarial HTML linearly", () => {
    const html =
      '<p>技能<span data-w-e-type="mention" data-value="冰霜射击" tooltip="poe2_db:gem|Metadata%2FItems%2FGem%2FSkillGemIceShot">[冰霜射击]</span></p>' +
      '<p>正则：<code>"!Mace|Staff" "[3-9]\\d% to.*Bow Skill"</code></p>' +
      '<p><a href="https://www.d2core.com/poe2/planner?bd=26dZ">终局链接</a> <a href="javascript:void(0)">忽略协议</a></p>' +
      '<p><img src="https://cdn.d2core.com/a.jpg" alt="图示"/><img src="data:image/png;base64,iVBORw0KGgo=" alt="大内联"/></p>' +
      "<p>实体越界：&#99999999; &amp; &lt;ok&gt;</p>";

    const res = convertD2CoreRichTextToMarkdown(html);
    assert.ok(res.markdown.includes("[冰霜射击]"));
    assert.ok(!res.markdown.includes("[[冰霜射击]]"));
    assert.ok(res.markdown.includes('`"!Mace|Staff" "[3-9]\\d% to.*Bow Skill"`'));
    assert.ok(res.markdown.includes("[终局链接](https://www.d2core.com/poe2/planner?bd=26dZ)"));
    assert.ok(!res.markdown.includes("javascript:"));
    assert.ok(res.markdown.includes("![图示](https://cdn.d2core.com/a.jpg)"));
    assert.ok(res.markdown.includes("![大内联]([inline-image omitted])"));
    assert.ok(res.markdown.includes("&#99999999;"));
    assert.equal(res.entities[0]?.label, "冰霜射击");
    assert.equal(res.entities[0]?.kind, "gem");
    assert.equal(res.entities[0]?.ref, "Metadata/Items/Gem/SkillGemIceShot");
    assert.deepEqual(res.images, ["https://cdn.d2core.com/a.jpg"]);

    // Adversarial unclosed-tag input must complete linearly (never polynomial-ReDoS)
    const adversarial = `${"<span data-w-e-type=\"mention\" ".repeat(4000)}tail`;
    const advRes = convertD2CoreRichTextToMarkdown(adversarial);
    assert.ok(advRes.markdown.endsWith("tail"));
  });

  it("extracts full guide sections, comments with [置顶]/[作者]/replies, filtering, and bounded XML notes", async () => {
    const srv = await startLoopbackTcbServer((fn, _reqData, _headers, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        makeTcbResponse(
          fn === D2CORE_PLAN_DETAIL_FN
            ? createRealisticPlanPayload()
            : createRealisticCommentsPayload(),
        ),
      );
    });
    try {
      const full = await fetchD2CoreNotes("https://www.d2core.com/poe2/planner?bd=25Q7", {
        d2coreApiBaseUrl: srv.baseUrl,
        allowLoopbackForTest: true,
      });
      assert.equal(full.document.commentsIncluded, true);
      assert.equal(full.document.authorReplyCount, 2);
      assert.ok(full.markdown.includes("[置顶][作者] **盏青**"));
      assert.ok(full.markdown.includes("[作者] **盏青** 回复 萌新弓手"));
      assert.ok(full.markdown.includes('`"!Mace|Staff" "[3-9]\\d% to.*Bow Skill"`'));

      const noComments = await fetchD2CoreNotes("https://www.d2core.com/poe2/planner?bd=25Q7", {
        d2coreApiBaseUrl: srv.baseUrl,
        allowLoopbackForTest: true,
        includeComments: false,
        variant: 1,
      });
      assert.equal(noComments.document.commentsIncluded, false);
      assert.equal(noComments.document.comments.length, 0);
      assert.equal(noComments.document.variantNotes.length, 1);
      assert.equal(noComments.document.variantNotes[0]?.index, 1);

      const onlyOverview = await fetchD2CoreNotes("https://www.d2core.com/poe2/planner?bd=25Q7", {
        d2coreApiBaseUrl: srv.baseUrl,
        allowLoopbackForTest: true,
        section: "overview",
      });
      assert.equal(onlyOverview.document.globalSections.length, 1);
      assert.equal(onlyOverview.document.variantNotes.length, 0);
      assert.equal(onlyOverview.document.comments.length, 0);

      await assert.rejects(
        () =>
          fetchD2CoreNotes("https://www.d2core.com/poe2/planner?bd=25Q7", {
            d2coreApiBaseUrl: srv.baseUrl,
            allowLoopbackForTest: true,
            section: "nonexistent_sec",
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-SECTION",
      );

      // Verify XML notes formatting & truncation guard
      const plan = await fetchD2CorePlanDetail("25Q7", {
        d2coreApiBaseUrl: srv.baseUrl,
        allowLoopbackForTest: true,
      });
      const comments = await fetchD2CoreComments("25Q7", {
        d2coreApiBaseUrl: srv.baseUrl,
        allowLoopbackForTest: true,
      });
      const doc = extractD2CoreNotesDocument(plan, comments);
      assert.ok(renderD2CoreNotesMarkdown(doc).includes("关联视频"));
      const xmlNotes = formatD2CoreNotesForPob2Xml(plan, comments, 1, ["sample warning"]);
      assert.ok(xmlNotes.includes("变体 #2"));
      assert.ok(xmlNotes.includes("sample warning"));
    } finally {
      await srv.close();
    }
  });
});
