// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { CookbookEntryFrontmatterSchema } from "@pob4agents/schema";
import { parseCookbookMarkdown } from "../src/index.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REAL_ENTRIES_DIR = path.resolve(TEST_DIR, "..", "..", "..", "..", "cookbook", "entries");

describe("parseCookbookMarkdown frontmatter SSOT", () => {
  it("parses BOM, CRLF, quotes, escapes, inline comments, inline collections, and nested zero-indent sequences", () => {
    const raw = [
      "\uFEFF---",
      "# leading comment",
      "slug: sample-entry # inline comment",
      'title: "Quoted: #not-comment \\"inner\\" \\\\ slash" # trailing',
      "title_zh: 'Single ''quoted'' #kept'",
      "bare_hash: foo#bar",
      "inline_empty_list: []",
      "inline_empty_map: {}",
      "inline_list: [\"a, b\", 'c, d', plain]",
      'inline_map: { first: "x: y", second: [1, 2] }',
      "zero_indent_list:",
      "- item-one",
      "- item-two",
      "nested_seq:",
      "  - skills:",
      '    - "Glacial Bolt"',
      "    items:",
      '    - "Widowhail"',
      "    empty_sub:",
      "  -",
      "    nested_key: nested_val",
      "  -",
      "empty_section:",
      "---",
      "",
      "## Body Heading",
      "Line 1",
      "Line 2",
      "",
    ].join("\r\n");

    const parsed = parseCookbookMarkdown(raw);
    assert.equal(Object.getPrototypeOf(parsed.frontmatter), null);
    assert.equal(parsed.frontmatter.slug, "sample-entry");
    assert.equal(parsed.frontmatter.title, 'Quoted: #not-comment "inner" \\ slash');
    assert.equal(parsed.frontmatter.title_zh, "Single 'quoted' #kept");
    assert.equal(parsed.frontmatter.bare_hash, "foo#bar");
    assert.deepEqual(parsed.frontmatter.inline_empty_list, []);
    assert.equal(Object.getPrototypeOf(parsed.frontmatter.inline_empty_map), null);
    assert.deepEqual(JSON.parse(JSON.stringify(parsed.frontmatter.inline_empty_map)), {});
    assert.deepEqual(parsed.frontmatter.inline_list, ["a, b", "c, d", "plain"]);
    assert.equal(Object.getPrototypeOf(parsed.frontmatter.inline_map), null);
    assert.deepEqual(JSON.parse(JSON.stringify(parsed.frontmatter.inline_map)), {
      first: "x: y",
      second: ["1", "2"],
    });
    assert.deepEqual(parsed.frontmatter.zero_indent_list, ["item-one", "item-two"]);
    assert.deepEqual(JSON.parse(JSON.stringify(parsed.frontmatter.nested_seq)), [
      { skills: ["Glacial Bolt"], items: ["Widowhail"], empty_sub: [] },
      { nested_key: "nested_val" },
      "",
    ]);
    assert.equal(Object.getPrototypeOf(parsed.frontmatter.empty_section), null);
    assert.deepEqual(JSON.parse(JSON.stringify(parsed.frontmatter.empty_section)), {});
    assert.equal(parsed.body, "## Body Heading\nLine 1\nLine 2");
  });

  it("rejects prototype pollution keys and duplicate YAML keys across block, sequence, and inline scopes", () => {
    for (const forbidden of ["__proto__", "constructor", "prototype"]) {
      assert.throws(
        () => parseCookbookMarkdown(`---\n${forbidden}: bad\n---\nbody`),
        /Forbidden prototype key/,
      );
      assert.throws(
        () => parseCookbookMarkdown(`---\nwrap:\n  ${forbidden}: bad\n---\nbody`),
        /Forbidden prototype key/,
      );
      assert.throws(
        () => parseCookbookMarkdown(`---\nlist:\n  - ${forbidden}: bad\n---\nbody`),
        /Forbidden prototype key/,
      );
      assert.throws(
        () => parseCookbookMarkdown(`---\ninline: { ${forbidden}: bad }\n---\nbody`),
        /Forbidden prototype key/,
      );
    }

    assert.throws(
      () => parseCookbookMarkdown("---\nslug: a\nslug: b\n---\n"),
      /Duplicate YAML key 'slug'/,
    );
    assert.throws(
      () => parseCookbookMarkdown("---\nsources:\n  - type: wiki\n    type: video\n---\n"),
      /Duplicate YAML key 'type'/,
    );
    assert.throws(
      () => parseCookbookMarkdown("---\nmap: { a: 1, a: 2 }\n---\n"),
      /Duplicate YAML key 'a'/,
    );
  });

  it("rejects malformed delimiters, tabs, bad indentation, and invalid mapping syntax with bounded echoes", () => {
    assert.throws(
      () => parseCookbookMarkdown("slug: no-header\n---\nbody"),
      /must start with YAML frontmatter delimiter/,
    );
    assert.throws(
      () => parseCookbookMarkdown("---\nslug: unclosed\n"),
      /missing closing frontmatter delimiter/,
    );
    assert.throws(
      () => parseCookbookMarkdown("---\n\tslug: tabbed\n---\n"),
      /Tabs are forbidden in YAML frontmatter/,
    );
    assert.throws(
      () => parseCookbookMarkdown("---\nslug: ok\n  orphan: bad\n---\n"),
      /Unexpected indentation/,
    );
    assert.throws(
      () => parseCookbookMarkdown("---\nnot-a-mapping\n---\n"),
      /Expected 'key: value'/,
    );
    assert.throws(
      () => parseCookbookMarkdown("---\nitems:\n  - a: 1\n    not_a_pair\n---\n"),
      /Invalid nested mapping line/,
    );

    const oversized = "x".repeat(80);
    assert.throws(
      () => parseCookbookMarkdown(`---\ninline: { ${oversized} }\n---\n`),
      (err: unknown) =>
        err instanceof Error &&
        err.message.includes("Invalid inline mapping entry") &&
        err.message.includes("<80-char argument>") &&
        !err.message.includes(oversized),
    );
  });

  it("parses every real committed poe2/cookbook/entries markdown file cleanly against the frontmatter schema", () => {
    const files = fs
      .readdirSync(REAL_ENTRIES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
    assert.ok(files.length >= 13, `Expected at least 13 cookbook entries, found ${files.length}`);

    for (const fileName of files) {
      const raw = fs.readFileSync(path.join(REAL_ENTRIES_DIR, fileName), "utf8");
      const parsed = parseCookbookMarkdown(raw);
      assert.equal(Object.getPrototypeOf(parsed.frontmatter), null);
      const checked = CookbookEntryFrontmatterSchema.safeParse(parsed.frontmatter);
      assert.equal(
        checked.success,
        true,
        `Schema failed for ${fileName}: ${checked.success ? "" : checked.error.message}`,
      );
    }
  });
});
