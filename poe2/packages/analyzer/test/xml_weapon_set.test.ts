// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inspectBuildXmlWeaponSets,
  parseWeaponSetIndex,
  stripWeaponSetFromBuildXml,
} from "../src/index.js";

const SAMPLE_MAA_THREE_WS_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="93" className="Duelist" ascendClassName="Master at Arms"/>',
  '  <Tree activeSpec="1">',
  '    <Spec title="Main" treeVersion="1_0" nodes="10,20,101,102,201,301,302,303,999">',
  '      <WeaponSet1 nodes="101,102,999"/>',
  '      <WeaponSet2 nodes="201,999"/>',
  '      <WeaponSet3 nodes="301,302,303,999"/>',
  "      <Overrides>",
  '        <AttributeOverride strNodes="101" dexNodes="999" intNodes="302">',
  '          <other id="301" dn="Test Override"/>',
  '          <other id="101" dn="Keep Override"/>',
  "        </AttributeOverride>",
  '        <VariantOverride nodeId="303" variantId="1"/>',
  "      </Overrides>",
  "      <Sockets>",
  '        <Socket nodeId="303" itemId="7"/>',
  '        <Socket nodeId="20" itemId="2"/>',
  "      </Sockets>",
  "    </Spec>",
  "  </Tree>",
  '  <Items activeItemSet="1" weaponSet="3">',
  '    <ItemSet id="1" weaponSet="3">',
  '      <Slot name="Weapon 1" itemId="1"/>',
  "    </ItemSet>",
  "  </Items>",
  "</PathOfBuilding2>",
].join("\r\n");

describe("PoE2 XML weapon-set inspection and stripping", () => {
  it("inspects WeaponSet1/2/3 across specs including CRLF builds", () => {
    const info = inspectBuildXmlWeaponSets(SAMPLE_MAA_THREE_WS_XML);
    assert.equal(info.hasWeaponSet3, true);
    assert.equal(info.totalWs3Count, 4);
    assert.equal(info.activeWs1Count, 3);
    assert.equal(info.activeWs2Count, 2);
    assert.equal(info.activeWs3Count, 4);
    assert.equal(info.specs.length, 1);
    assert.equal(info.specs[0]?.ws1Count, 3);
    assert.equal(info.specs[0]?.ws2Count, 2);
    assert.equal(info.specs[0]?.ws3Count, 4);
  });

  it("strips WeaponSet3 exclusive nodes, overrides, sockets, and active weaponSet while preserving shared nodes", () => {
    const res = stripWeaponSetFromBuildXml(SAMPLE_MAA_THREE_WS_XML, 3);
    assert.equal(res.changed, true);
    assert.equal(res.weaponSet, 3);
    assert.deepEqual(res.removedNodeIds, [301, 302, 303]);
    assert.deepEqual(res.removedAttributeOverrideIds, [301, 302]);
    assert.deepEqual(res.removedSocketNodeIds, [303]);

    // <WeaponSet3> removed; WS1/WS2 tags and shared node 999 preserved.
    assert.ok(!res.xml.includes("<WeaponSet3"));
    assert.ok(res.xml.includes('<WeaponSet1 nodes="101,102,999"/>'));
    assert.ok(res.xml.includes('<WeaponSet2 nodes="201,999"/>'));
    assert.ok(res.xml.includes('nodes="10,20,101,102,201,999"'));

    // Overrides/Sockets for 301/302/303 removed; 101/999/20 preserved.
    assert.ok(!res.xml.includes('id="301"'));
    assert.ok(!res.xml.includes('intNodes="302"'));
    assert.ok(!res.xml.includes('nodeId="303"'));
    assert.ok(res.xml.includes('<AttributeOverride strNodes="101" dexNodes="999" intNodes="">'));
    assert.ok(res.xml.includes('<other id="101" dn="Keep Override"/>'));
    assert.ok(res.xml.includes('<Socket nodeId="20" itemId="2"/>'));

    // Active weaponSet="3" reset to "1".
    assert.ok(!res.xml.includes('weaponSet="3"'));
    assert.ok(res.xml.includes('<Items activeItemSet="1" weaponSet="1">'));
    assert.ok(res.xml.includes('<ItemSet id="1" weaponSet="1">'));

    // Re-inspecting confirms WS3 is gone, and a second strip is an idempotent no-op.
    const after = inspectBuildXmlWeaponSets(res.xml);
    assert.equal(after.hasWeaponSet3, false);
    assert.equal(after.totalWs3Count, 0);
    const second = stripWeaponSetFromBuildXml(res.xml, 3);
    assert.equal(second.changed, false);
    assert.deepEqual(second.removedNodeIds, []);
  });

  it("clears WeaponSet1 nodes without deleting the <WeaponSet1> element or nodes shared with WS2/WS3", () => {
    const res = stripWeaponSetFromBuildXml(SAMPLE_MAA_THREE_WS_XML, 1);
    assert.equal(res.changed, true);
    assert.deepEqual(res.removedNodeIds, [101, 102]);
    assert.deepEqual(res.removedAttributeOverrideIds, [101]);
    assert.ok(res.xml.includes('<WeaponSet1 nodes=""/>'));
    assert.ok(res.xml.includes('nodes="10,20,201,301,302,303,999"'));
    assert.ok(res.xml.includes('strNodes="" dexNodes="999" intNodes="302"'));
    assert.ok(!res.xml.includes('id="101"'));
  });

  it("validates weapon set indices strictly", () => {
    assert.equal(parseWeaponSetIndex("1", "--drop-weapon-set"), 1);
    assert.equal(parseWeaponSetIndex("2", "--drop-weapon-set"), 2);
    assert.equal(parseWeaponSetIndex("3", "--drop-weapon-set"), 3);
    for (const bad of ["", "0", "4", "ws3", "1.5", "-1"]) {
      assert.throws(
        () => parseWeaponSetIndex(bad, "--drop-weapon-set"),
        /Invalid --drop-weapon-set/,
      );
    }
  });

  it('marks changed=true when removing an empty <WeaponSet3 nodes=""/> tag', () => {
    const emptyWs3Xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Build level="93" className="Duelist" ascendClassName="Master at Arms"/>',
      '  <Tree activeSpec="1">',
      '    <Spec title="Main" treeVersion="1_0" nodes="10,20,101">',
      '      <WeaponSet1 nodes="101"/>',
      '      <WeaponSet2 nodes=""/>',
      '      <WeaponSet3 nodes=""/>',
      "    </Spec>",
      "  </Tree>",
      "</PathOfBuilding2>",
    ].join("\n");
    const res = stripWeaponSetFromBuildXml(emptyWs3Xml, 3);
    assert.equal(res.changed, true);
    assert.deepEqual(res.removedNodeIds, []);
    assert.ok(!res.xml.includes("<WeaponSet3"));
    assert.ok(res.xml.includes('<WeaponSet1 nodes="101"/>'));
    // Second run is a no-op now that <WeaponSet3> is gone.
    assert.equal(stripWeaponSetFromBuildXml(res.xml, 3).changed, false);
  });

  it("preserves global <SocketIdURL> in multi-Spec builds when another Spec still allocates that socket", () => {
    const multiSpecXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Build level="93" className="Duelist" ascendClassName="Master at Arms"/>',
      '  <Tree activeSpec="1">',
      '    <Spec title="Spec 1" treeVersion="1_0" nodes="10,303,304">',
      '      <WeaponSet3 nodes="303,304"/>',
      "      <Sockets>",
      '        <Socket nodeId="303" itemId="7"/>',
      '        <Socket nodeId="304" itemId="8"/>',
      "      </Sockets>",
      "    </Spec>",
      '    <Spec title="Spec 2" treeVersion="1_0" nodes="10,303">',
      "      <Sockets>",
      '        <Socket nodeId="303" itemId="7"/>',
      "      </Sockets>",
      "    </Spec>",
      "  </Tree>",
      '  <Items activeItemSet="1">',
      '    <ItemSet id="1">',
      '      <SocketIdURL nodeId="303" name="Jewel 303" itemPbURL=""/>',
      '      <SocketIdURL nodeId="304" name="Jewel 304" itemPbURL=""/>',
      "    </ItemSet>",
      "  </Items>",
      "</PathOfBuilding2>",
    ].join("\n");
    const res = stripWeaponSetFromBuildXml(multiSpecXml, 3);
    assert.equal(res.changed, true);
    assert.deepEqual(res.removedSocketNodeIds, [303, 304]);
    // Spec 2 still has Socket 303 -> global SocketIdURL 303 must stay, while orphan 304 is removed.
    assert.ok(res.xml.includes('<SocketIdURL nodeId="303"'));
    assert.ok(!res.xml.includes('<SocketIdURL nodeId="304"'));
  });

  it("strips weapon set cleanly when <Tree>, <Spec>, <Overrides>, <Sockets>, and <ItemSet> attributes contain literal '>'", () => {
    const arrowXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Build level="93" className="Duelist" ascendClassName="Master at Arms"/>',
      '  <Tree note="Lv 70 -> 93" activeSpec="1">',
      '    <Spec title="Act 1 -> 2" treeVersion="1_0" nodes="10,20,101,301">',
      '      <WeaponSet1 note="A -> B" nodes="101"/>',
      '      <WeaponSet2 nodes=""/>',
      '      <WeaponSet3 nodes="301"/>',
      '      <Overrides note="Attr -> Clean">',
      '        <AttributeOverride note="Int -> Drop" strNodes="101" dexNodes="" intNodes="301"/>',
      "      </Overrides>",
      '      <Sockets note="Jewel -> Drop">',
      '        <Socket nodeId="301" itemId="7"/>',
      '        <Socket nodeId="20" itemId="2"/>',
      "      </Sockets>",
      "    </Spec>",
      "  </Tree>",
      '  <Items note="Set -> Reset" activeItemSet="1" weaponSet="3">',
      '    <ItemSet title="Act 1 -> 2" id="1" weaponSet="3">',
      '      <Slot name="Weapon 1" itemId="1"/>',
      "    </ItemSet>",
      "  </Items>",
      "</PathOfBuilding2>",
    ].join("\n");

    const res = stripWeaponSetFromBuildXml(arrowXml, 3);
    assert.equal(res.changed, true);
    assert.deepEqual(res.removedNodeIds, [301]);
    assert.deepEqual(res.removedAttributeOverrideIds, [301]);
    assert.deepEqual(res.removedSocketNodeIds, [301]);
    assert.ok(res.xml.includes('<Spec title="Act 1 -> 2" treeVersion="1_0" nodes="10,20,101">'));
    assert.ok(
      res.xml.includes(
        '<AttributeOverride note="Int -> Drop" strNodes="101" dexNodes="" intNodes=""/>',
      ),
    );
    assert.ok(res.xml.includes('<ItemSet title="Act 1 -> 2" id="1" weaponSet="1">'));
    assert.ok(res.xml.includes('<Items note="Set -> Reset" activeItemSet="1" weaponSet="1">'));
    assert.ok(!res.xml.includes("<WeaponSet3"));
  });
});
