// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canonicalizePob2XmlForHash, sha256Hex } from "../src/extreme/p0_hygiene.js";

describe("extreme I1 XML canonicalization linear bounds and malformed rejection", () => {
  it("stays strictly linear on 100k repeated ampersands with trailing semicolon and 20k deep nested streaming elements", () => {
    const repeatedAmps = `<Notes>${"&".repeat(100_000)};</Notes>`;
    const t0 = performance.now();
    const ampsOut = canonicalizePob2XmlForHash(repeatedAmps);
    const ampsMs = performance.now() - t0;
    assert.ok(ampsOut.startsWith("<Notes>&amp;"));
    assert.ok(
      ampsMs < 250,
      `Expected 100k repeated ampersands to finish in linear time, took ${ampsMs.toFixed(1)}ms`,
    );

    const deepStreaming = `${"<a>x".repeat(20_000)}${"</a>".repeat(20_000)}`;
    const t1 = performance.now();
    const deepOut = canonicalizePob2XmlForHash(deepStreaming);
    const deepMs = performance.now() - t1;
    assert.equal(deepOut, deepStreaming);
    assert.ok(
      deepMs < 250,
      `Expected 20k deep streaming elements to finish in linear time, took ${deepMs.toFixed(1)}ms`,
    );

    const deepUnordered = `${"<Build>x".repeat(20_000)}${"</Build>".repeat(20_000)}`;
    const t2 = performance.now();
    const deepUnorderedOut = canonicalizePob2XmlForHash(deepUnordered);
    const deepUnorderedMs = performance.now() - t2;
    assert.equal(deepUnorderedOut, deepUnordered);
    assert.ok(
      deepUnorderedMs < 250,
      `Expected 20k deep unordered container nesting to finish in linear time, took ${deepUnorderedMs.toFixed(1)}ms`,
    );
  });

  it("rejects whitespace immediately after </ while still allowing valid trailing whitespace before >", () => {
    const validClose = "<A>body</A>";
    const validTrailingSpace = "<A>body</A  \t\n>";
    assert.equal(
      sha256Hex(canonicalizePob2XmlForHash(validClose)),
      sha256Hex(canonicalizePob2XmlForHash(validTrailingSpace)),
    );

    const invalidCloseVariants = ["<A>body</ A>", "<A>body</\tA>", "<A>body</\nA>"];
    const validHash = sha256Hex(canonicalizePob2XmlForHash(validClose));
    for (const malformed of invalidCloseVariants) {
      assert.notEqual(
        sha256Hex(canonicalizePob2XmlForHash(malformed)),
        validHash,
        `Expected malformed closing tag '${malformed}' not to collide with valid XML`,
      );
    }
  });

  it("prevents parse-failure branches from colliding with escaped literal text while remaining sensitive to tail mutations", () => {
    const collisionPairs: readonly [string, string, string][] = [
      ["unclosed processing instruction", "<A><?broken</A>", "<A>&lt;?broken</A>"],
      ["invalid closing tag", "<A></</A>", "<A>&lt;/</A>"],
      ["malformed open tag", "<A><B</A>", "<A>&lt;B</A>"],
    ];
    for (const [label, malformed, escapedValid] of collisionPairs) {
      assert.notEqual(
        sha256Hex(canonicalizePob2XmlForHash(malformed)),
        sha256Hex(canonicalizePob2XmlForHash(escapedValid)),
        `Expected malformed ${label} not to collide with escaped valid XML`,
      );
    }

    // Tail mutations after parse-failure triggers MUST still change SHA-256
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash("<A><?broken tail1</A>")),
      sha256Hex(canonicalizePob2XmlForHash("<A><?broken tail2</A>")),
    );
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash("<A></ tail1</A>")),
      sha256Hex(canonicalizePob2XmlForHash("<A></ tail2</A>")),
    );
    assert.notEqual(
      sha256Hex(canonicalizePob2XmlForHash("<A><B tail1</A>")),
      sha256Hex(canonicalizePob2XmlForHash("<A><B tail2</A>")),
    );
  });

  it("preserves byte-identical canonical output for nested children inside all unordered containers", () => {
    const variantA = [
      "<PathOfBuilding2>",
      '<Build level="93">',
      '<PlayerStat stat="TotalEHP" value="50000"/>',
      '<PlayerStat stat="CombinedDPS" value="10000.0"/>',
      "</Build>",
      '<Tree><Spec nodes="20,10"><Sockets>',
      '<Socket nodeId="20" itemId="2"/>',
      '<Socket nodeId="10" itemId="1"/>',
      "</Sockets></Spec></Tree>",
      '<Skills><SkillSet id="1"><Skill enabled="true">',
      '<Gem nameSpec="Arc" level="20">',
      '<StatSetCalcsIndex grantedEffect="B" index="2"/>',
      '<StatSetIndex grantedEffect="A" index="1"/>',
      "</Gem>",
      "</Skill></SkillSet></Skills>",
      '<Config><ConfigSet id="1">',
      '<CustomModifierBlock title="M1"><Line>first</Line></CustomModifierBlock>',
      '<Placeholder name="p2" number="2"/>',
      '<Placeholder name="p1" number="1"/>',
      '<Input name="z" boolean="true"/>',
      '<Input name="a" number="5.0"/>',
      '<CustomModifierBlock title="M2"><Line>second</Line></CustomModifierBlock>',
      "</ConfigSet></Config>",
      "<Calcs>",
      '<Section id="S1"/>',
      '<Input name="k2" string="v2"/>',
      '<Input name="k1" string="v1"/>',
      "</Calcs>",
      "</PathOfBuilding2>",
    ].join("\n");

    const variantB = [
      "<PathOfBuilding2>",
      '<Build level="93">',
      '<PlayerStat value="10000" stat="CombinedDPS"></PlayerStat>',
      '<PlayerStat value="50000" stat="TotalEHP"/>',
      "</Build>",
      '<Tree><Spec nodes="10,20"><Sockets>',
      '<Socket itemId="1" nodeId="10"></Socket>',
      '<Socket itemId="2" nodeId="20"/>',
      "</Sockets></Spec></Tree>",
      '<Skills><SkillSet id="1"><Skill enabled="true">',
      '<Gem level="20" nameSpec="Arc">',
      '<StatSetIndex index="1" grantedEffect="A"/>',
      '<StatSetCalcsIndex index="2" grantedEffect="B"/>',
      "</Gem>",
      "</Skill></SkillSet></Skills>",
      '<Config><ConfigSet id="1" title="Default">',
      '<Input number="5" name="a"/>',
      '<Input boolean="true" name="z"/>',
      '<Placeholder number="1" name="p1"/>',
      '<Placeholder number="2" name="p2"/>',
      '<CustomModifierBlock title="M1"><Line>first</Line></CustomModifierBlock>',
      '<CustomModifierBlock title="M2"><Line>second</Line></CustomModifierBlock>',
      "</ConfigSet></Config>",
      "<Calcs>",
      '<Input string="v1" name="k1"/>',
      '<Input string="v2" name="k2"/>',
      '<Section id="S1"></Section>',
      "</Calcs>",
      "</PathOfBuilding2>",
    ].join("\r\n");

    const canonA = canonicalizePob2XmlForHash(variantA);
    const canonB = canonicalizePob2XmlForHash(variantB);
    assert.equal(canonA, canonB);
    assert.equal(sha256Hex(canonA), sha256Hex(canonB));
  });
});
