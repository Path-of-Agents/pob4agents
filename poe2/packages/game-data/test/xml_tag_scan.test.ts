// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ensurePoe2XmlSkeletonSections,
  escapeQuotedGtInXmlTags,
  findXmlOpenTagEnd,
  scanXmlOpenTags,
  scanXmlTagBlocks,
} from "../src/index.js";

describe("xml_tag_scan & escapeQuotedGtInXmlTags", () => {
  it("escapes bare '>' inside double- and single-quoted attributes while keeping clean XML untouched", () => {
    const clean =
      '<PathOfBuilding2><Tree activeSpec="1"><Spec title="Act 1 -&gt; Endgame" nodes="1,2"/></Tree></PathOfBuilding2>';
    assert.equal(escapeQuotedGtInXmlTags(clean), clean);

    const doubleQuoted =
      '<PathOfBuilding2><Tree activeSpec="1"><Spec title="Act 1 -> Act 3 -> Endgame" nodes="54447"/></Tree></PathOfBuilding2>';
    assert.equal(
      escapeQuotedGtInXmlTags(doubleQuoted),
      '<PathOfBuilding2><Tree activeSpec="1"><Spec title="Act 1 -&gt; Act 3 -&gt; Endgame" nodes="54447"/></Tree></PathOfBuilding2>',
    );

    const singleQuoted =
      "<PathOfBuilding2><Tree activeSpec='1'><Spec title='Starter -> Endgame' nodes='54447'/></Tree></PathOfBuilding2>";
    assert.equal(
      escapeQuotedGtInXmlTags(singleQuoted),
      "<PathOfBuilding2><Tree activeSpec='1'><Spec title='Starter -&gt; Endgame' nodes='54447'/></Tree></PathOfBuilding2>",
    );
  });

  it("preserves XML comments, CDATA sections, and <Notes> body verbatim", () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <!-- <Spec title="Act 1 -> Comment" nodes="1"/> -->',
      '  <Build level="90" className="Witch" title="A -> B"/>',
      '  <Notes label="x -> y">Swap wand -> staff, keep <Fake a="1 -> 2"/> untouched</Notes>',
      '  <Extra><![CDATA[<Spec title="CDATA -> Keep"/>]]></Extra>',
      '  <Tree activeSpec="1"><Spec title="Act 1 -> Endgame" nodes="54447"/></Tree>',
      "</PathOfBuilding2>",
    ].join("\n");

    const normalized = escapeQuotedGtInXmlTags(xml);
    assert.ok(normalized.includes('<!-- <Spec title="Act 1 -> Comment" nodes="1"/> -->'));
    assert.ok(normalized.includes('<Build level="90" className="Witch" title="A -&gt; B"/>'));
    assert.ok(
      normalized.includes(
        '<Notes label="x -&gt; y">Swap wand -> staff, keep <Fake a="1 -> 2"/> untouched</Notes>',
      ),
    );
    assert.ok(normalized.includes('<![CDATA[<Spec title="CDATA -> Keep"/>]]>'));
    assert.ok(normalized.includes('<Spec title="Act 1 -&gt; Endgame" nodes="54447"/>'));
  });

  it("does not corrupt malformed XML with an unclosed quote", () => {
    const broken =
      '<PathOfBuilding2><Spec title="unclosed -> tail"/><Build level="1"/></PathOfBuilding2>';
    // Since `"unclosed -> tail"` closes at the quote after `tail`, test truly unclosed quote:
    const trulyUnclosed = '<PathOfBuilding2><Spec title="unclosed -> end';
    assert.equal(escapeQuotedGtInXmlTags(trulyUnclosed), trulyUnclosed);
    assert.ok(escapeQuotedGtInXmlTags(broken).includes('title="unclosed -&gt; tail"'));
  });

  it("findXmlOpenTagEnd, scanXmlOpenTags, and scanXmlTagBlocks respect quoted '>' and skip comments/CDATA", () => {
    const tag = '<Spec title="Act 1 -> Endgame" treeVersion="1_0" nodes="54447"/>';
    assert.equal(findXmlOpenTagEnd(tag, 0), tag.length);

    const doc = [
      "<PathOfBuilding2>",
      '  <!-- <Spec title="ignored -> 1" nodes="999"/> -->',
      '  <Tree activeSpec="1" note="a -> b">',
      '    <Spec title="Act 1 -> Endgame" treeVersion="1_0" nodes="54447">',
      '      <Sockets><Socket nodeId="1" itemId="2" note="x -> y"/></Sockets>',
      "    </Spec>",
      "  </Tree>",
      "</PathOfBuilding2>",
    ].join("\n");

    const trees = scanXmlTagBlocks(doc, "Tree", { caseInsensitive: true });
    assert.equal(trees.length, 1);
    assert.ok(trees[0]?.header.includes('note="a -> b"'));

    const specs = scanXmlTagBlocks(trees[0]?.inner ?? "", "Spec", { caseInsensitive: true });
    assert.equal(specs.length, 1);
    assert.ok(specs[0]?.header.includes('treeVersion="1_0"'));
    assert.ok(specs[0]?.header.includes('nodes="54447"'));

    const sockets = scanXmlOpenTags(specs[0]?.inner ?? "", "Socket", { caseInsensitive: true });
    assert.equal(sockets.length, 1);
    assert.ok(sockets[0]?.header.includes('itemId="2"'));
  });

  it("ensurePoe2XmlSkeletonSections handles <Build> attributes containing quoted '>'", () => {
    const minimal =
      '<PathOfBuilding2><Build level="80" title="Act 1 -> Maps" className="Witch" ascendClassName="None"/></PathOfBuilding2>';
    const res = ensurePoe2XmlSkeletonSections(minimal);
    assert.equal(res.changed, true);
    assert.ok(res.xml.includes('targetVersion="0_1"'));
    assert.ok(
      res.xml.includes(
        '<Build level="80" title="Act 1 -> Maps" className="Witch" ascendClassName="None" targetVersion="0_1"/>',
      ),
    );
    assert.deepEqual(res.addedSections, ["Tree", "Skills", "Items"]);
  });
});
