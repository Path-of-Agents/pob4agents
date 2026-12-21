// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findActiveSpecAttrs, parseShareUrl } from "../src/build_import/classify.js";
import {
  buildStatSkeleton,
  splitLeadingModTags,
} from "../src/build_import/wegame/template_index.js";

describe("@pob4agents/build-import linear parsing and XML comment sanitization", () => {
  it("trims slashes linearly in share URIs", () => {
    assert.equal(parseShareUrl("pob2://pobbin/abc123")?.downloadUrl, "https://pobb.in/pob/abc123");
  });

  it("strips XML comments linearly including re-formed nested comment boundaries", () => {
    const normal = '<Tree activeSpec="1"><!-- <Spec nodes="1"/> --><Spec nodes="42,99"/></Tree>';
    assert.ok(findActiveSpecAttrs(normal)?.includes('nodes="42,99"'));

    // Malicious nested comment boundaries that re-form `<!-- ... -->` across inner comments.
    const nested =
      '<Tree activeSpec="1"><!<!--x-->--<Spec nodes="999"/>--><Spec nodes="7"/></Tree>';
    const active = findActiveSpecAttrs(nested);
    assert.ok(active?.includes('nodes="7"'));
    assert.equal(active?.includes("999"), false);

    const nestedWithInnerComment =
      '<Tree activeSpec="1"><!<!--x-->--<!--y--><Spec nodes="999"/>--><Spec nodes="1"/></Tree>';
    assert.equal(findActiveSpecAttrs(nestedWithInnerComment), ' nodes="1"/');

    const nestedEmptyComment =
      '<Tree activeSpec="1"><!<!---->--><!--x--><Spec nodes="999"/>--><Spec nodes="1"/></Tree>';
    assert.equal(findActiveSpecAttrs(nestedEmptyComment), ' nodes="1"/');

    const splicedShortCommentClose =
      '<Tree activeSpec="1"><!<!-->-->--><Spec nodes="999"/><!--><Spec nodes="1"/></Tree>';
    assert.equal(findActiveSpecAttrs(splicedShortCommentClose), ' nodes="1"/');

    const threeLevelSplice =
      '<Tree activeSpec="1"><!<!<!--1-->--a-->--<!<!--2-->--b--><Spec nodes="999"/>--><Spec nodes="1"/></Tree>';
    assert.equal(findActiveSpecAttrs(threeLevelSplice), ' nodes="1"/');

    const literalInnerOpen =
      '<Tree activeSpec="1"><!-- outer <!-- inner --><Spec nodes="1"/></Tree>';
    assert.equal(findActiveSpecAttrs(literalInnerOpen), ' nodes="1"/');

    const deepSpliced50k = `<Tree activeSpec="1">${"<!".repeat(12_500)}<!--x-->${"--".repeat(12_500)}--><Spec nodes="7"/></Tree>`;
    assert.equal(findActiveSpecAttrs(deepSpliced50k), ' nodes="7"/');

    const deepClosingBomb50k = `<Tree activeSpec="1">${"<!".repeat(10_000)}<!--x-->${"-->".repeat(10_000)}<Spec nodes="7"/></Tree>`;
    assert.equal(findActiveSpecAttrs(deepClosingBomb50k), ' nodes="7"/');

    const unclosed = "<!--".repeat(12_500);
    assert.equal(findActiveSpecAttrs(unclosed), undefined);
  });

  it("parses WeGame tags, rich links, and numeric ranges linearly", () => {
    assert.deepEqual(splitLeadingModTags("{enchant}{rune}+15 to Spirit"), {
      tags: "{enchant}{rune}",
      body: "+15 to Spirit",
    });
    assert.deepEqual(splitLeadingModTags(`{{${" ".repeat(20_000)}`), {
      tags: "",
      body: "{{",
    });

    const skel = buildStatSkeleton("[Fire|附加] 10 - 20 点火焰伤害");
    assert.deepEqual(skel.vals, ["10", "20"]);
    assert.equal(buildStatSkeleton("[".repeat(20_000)).pat, "[".repeat(20_000));
    assert.deepEqual(buildStatSkeleton("0".repeat(20_000)).vals, ["0".repeat(20_000)]);
  });
});
