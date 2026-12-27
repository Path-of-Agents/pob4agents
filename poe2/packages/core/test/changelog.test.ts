// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AppError,
  buildChangelogPayload,
  CHANGELOG_BEGIN_MARKER,
  CHANGELOG_END_MARKER,
  compareSemver,
  formatChangelogText,
  normalizeChangelogLang,
  parseChangelog,
  parseChangelogLang,
  parseSemverTuple,
  RELEASES_URL,
} from "@pob4agents/core";

const SAMPLE_CHANGELOG = `# Changelog

<!-- announce -->

## poe2-v0.1.3

### zh-CN
静默修复补丁 0.1.3，不弹窗。

### en
Silent hotfix 0.1.3 without announcement.

## v0.1.2
<!--  ANNOUNCE  -->

### 中文
重大版本 0.1.2：新增碑牌规划器。

### English
Major release 0.1.2: added tablet planner.

## 0.1.1

### zh-TW
小型修復 0.1.1。

## poe2-v0.1.0
<!-- announce -->

### 中文
初始版本 0.1.0。

### English
Initial release 0.1.0.
`;

describe("@pob4agents/core changelog", () => {
  it("parses and compares semver strings with v, poe2-v, and prerelease tags", () => {
    assert.deepEqual(parseSemverTuple("0.1.0"), [0, 1, 0, 1]);
    assert.deepEqual(parseSemverTuple("v0.1.0"), [0, 1, 0, 1]);
    assert.deepEqual(parseSemverTuple("poe2-v0.1.0"), [0, 1, 0, 1]);
    assert.deepEqual(parseSemverTuple("poe2-v0.1.0-rc.1"), [0, 1, 0, 0]);
    assert.equal(parseSemverTuple("not-a-version"), null);

    assert.equal(compareSemver("v0.1.0", "poe2-v0.1.0"), 0);
    assert.equal(compareSemver("0.1.0-rc.1", "0.1.0"), -1);
    assert.equal(compareSemver("0.1.0", "0.1.0-rc.1"), 1);
    assert.equal(compareSemver("0.1.0-rc.1", "0.1.0-rc.2"), -1);
    assert.equal(compareSemver("0.1.0-alpha.1", "0.1.0-beta.1"), -1);
    assert.equal(compareSemver("0.1.2", "0.1.1"), 1);
  });

  it("parses opt-in <!-- announce --> markers, headings, and newest-first order", () => {
    const entries = parseChangelog(SAMPLE_CHANGELOG);
    assert.deepEqual(
      entries.map((entry) => [entry.version, entry.announced]),
      [
        ["0.1.3", false],
        ["0.1.2", true],
        ["0.1.1", false],
        ["0.1.0", true],
      ],
    );
    assert.equal(entries[1]?.zh, "重大版本 0.1.2：新增碑牌规划器。");
    assert.equal(entries[1]?.en, "Major release 0.1.2: added tablet planner.");
    assert.equal(entries[2]?.zh, "小型修復 0.1.1。");
    assert.equal(entries[2]?.en, "");
  });

  it("strips <!-- announce --> even when placed inside a language section", () => {
    const md = [
      "## v0.2.0",
      "### 中文",
      "<!-- announce -->",
      "正文内容",
      "### English",
      "Body text",
    ].join("\n");
    const entries = parseChangelog(md);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.announced, true);
    assert.equal(entries[0]?.zh, "正文内容");
    assert.equal(entries[0]?.en, "Body text");
  });

  it("handles silent patches and skipped multi-version jump 0.1.0 -> 0.1.3", () => {
    const silentOnly = buildChangelogPayload({
      installed: "0.1.1",
      markdown: SAMPLE_CHANGELOG,
      since: "0.1.0",
      upTo: "0.1.1",
      announcedOnly: true,
    });
    assert.deepEqual(silentOnly.versions, []);
    assert.equal(silentOnly.text, "");
    assert.equal(silentOnly.announcedOnly, true);

    const jumpedAnnounced = buildChangelogPayload({
      installed: "0.1.3",
      markdown: SAMPLE_CHANGELOG,
      since: "0.1.0",
      upTo: "0.1.3",
      announcedOnly: true,
      lang: "zh-CN",
    });
    assert.deepEqual(jumpedAnnounced.versions, ["0.1.2"]);
    assert.equal(jumpedAnnounced.notes.length, 1);
    assert.equal(jumpedAnnounced.notes[0]?.announced, true);
    assert.match(jumpedAnnounced.text, /重大版本 0\.1\.2/);

    const jumpedAll = buildChangelogPayload({
      installed: "0.1.3",
      markdown: SAMPLE_CHANGELOG,
      since: "poe2-v0.1.0",
      announcedOnly: false,
      lang: "en",
    });
    assert.deepEqual(jumpedAll.versions, ["0.1.3", "0.1.2", "0.1.1"]);
    assert.equal(jumpedAll.since, "0.1.0");
    assert.equal(jumpedAll.truncated, false);
    assert.equal(jumpedAll.releasesUrl, RELEASES_URL);
    // 0.1.1 has no English section, so it falls back to zh text
    assert.equal(jumpedAll.notes[2]?.text, "小型修復 0.1.1。");
  });

  it("applies default limits, truncation links, and language fallbacks", () => {
    const latestOnly = buildChangelogPayload({
      installed: "0.1.3",
      markdown: SAMPLE_CHANGELOG,
    });
    assert.deepEqual(latestOnly.versions, ["0.1.3"]);
    assert.equal(latestOnly.truncated, true);
    assert.match(latestOnly.text, /更多历史更新说明请见：/);

    const enOnlyEntry = parseChangelog("## v0.5.0\n### English\nEnglish only note\n");
    const zhFallback = buildChangelogPayload({
      installed: "0.5.0",
      entries: enOnlyEntry,
      lang: "zh-CN",
    });
    assert.equal(zhFallback.text, "## v0.5.0\n\nEnglish only note");
    assert.equal(zhFallback.notes[0]?.text, "English only note");

    assert.equal(parseChangelogLang("zh-TW"), "zh-TW");
    assert.equal(parseChangelogLang("en"), "en");
    assert.equal(parseChangelogLang("fr"), null);
    assert.equal(normalizeChangelogLang("en-US"), "en");
    assert.equal(normalizeChangelogLang(undefined), "zh-CN");
  });

  it("formats non-empty payloads with markers and empty payloads without markers", () => {
    const announced = buildChangelogPayload({
      installed: "0.1.2",
      markdown: SAMPLE_CHANGELOG,
      since: "0.1.0",
      announcedOnly: true,
      lang: "en",
    });
    const rendered = formatChangelogText(announced);
    assert.ok(rendered.includes(CHANGELOG_BEGIN_MARKER));
    assert.ok(rendered.includes(CHANGELOG_END_MARKER));
    assert.ok(rendered.includes("## v0.1.2\n\nMajor release 0.1.2"));

    const multi = buildChangelogPayload({
      installed: "0.1.3",
      markdown: SAMPLE_CHANGELOG,
      limit: 2,
      lang: "en",
    });
    const renderedMulti = formatChangelogText(multi);
    const idx013 = renderedMulti.indexOf("## v0.1.3");
    const idx012 = renderedMulti.indexOf("## v0.1.2");
    assert.ok(
      idx013 >= 0 && idx012 > idx013,
      "multi-version output must include ordered ## vX.Y.Z headings",
    );
    assert.ok(multi.text.includes("## v0.1.3\n\nSilent hotfix 0.1.3 without announcement."));
    assert.ok(multi.text.includes("## v0.1.2\n\nMajor release 0.1.2: added tablet planner."));

    // Direct entries with v-/poe2-v-prefixed versions normalize without producing `## vv...`,
    // and entries whose text already starts with `## ` are not double-prefixed.
    const normalizedHeadings = buildChangelogPayload({
      installed: "0.5.2",
      entries: [
        { version: "poe2-v0.5.2", announced: true, zh: "新版本说明", en: "Normalized tag note" },
        { version: "v0.5.1", announced: true, zh: "已有 v 前缀", en: "Already v-prefixed" },
        {
          version: "0.5.0",
          announced: true,
          zh: "## v0.5.0\n\n自带标题行",
          en: "## v0.5.0\n\nPre-headed note",
        },
      ],
      limit: 3,
      lang: "en",
    });
    assert.equal(normalizedHeadings.text.includes("## vv"), false);
    assert.equal(normalizedHeadings.text.includes("## vpoe2-"), false);
    assert.ok(normalizedHeadings.text.includes("## v0.5.2\n\nNormalized tag note"));
    assert.ok(normalizedHeadings.text.includes("## v0.5.1\n\nAlready v-prefixed"));
    assert.ok(normalizedHeadings.text.includes("## v0.5.0\n\nPre-headed note"));
    assert.equal(
      normalizedHeadings.text.split("## v0.5.0").length - 1,
      1,
      "pre-headed entry must not receive a duplicate ## v0.5.0 heading",
    );

    const emptySinceZh = buildChangelogPayload({
      installed: "0.1.3",
      markdown: SAMPLE_CHANGELOG,
      since: "0.1.3",
      lang: "zh-CN",
    });
    const renderedEmptyZh = formatChangelogText(emptySinceZh);
    assert.equal(renderedEmptyZh.includes(CHANGELOG_BEGIN_MARKER), false);
    assert.equal(renderedEmptyZh.includes(CHANGELOG_END_MARKER), false);
    assert.match(renderedEmptyZh, /0\.1\.3/);

    const emptyAllEn = buildChangelogPayload({
      installed: "0.1.3",
      markdown: "",
      lang: "en",
    });
    const renderedEmptyEn = formatChangelogText(emptyAllEn);
    assert.equal(renderedEmptyEn.includes(CHANGELOG_BEGIN_MARKER), false);
    assert.equal(renderedEmptyEn, "No release notes available (installed: 0.1.3).");
  });

  it("throws AppError on invalid since or limit options", () => {
    assert.throws(
      () =>
        buildChangelogPayload({
          installed: "0.1.0",
          since: "invalid",
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    assert.throws(
      () =>
        buildChangelogPayload({
          installed: "0.1.0",
          limit: 0,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
  });
});
