// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  type TreeApplySpecEntry,
  TreeApplySpecEntrySchema,
  type TreeRouteSpecInput,
  type TreeRouteSpecInputSchema,
  type TreeRouteValidationResult,
  TreeRouteValidationResultSchema,
  type TreeSteinerBatchSpec,
  type TreeSteinerBatchSpecSchema,
} from "@pob4agents/schema";
import { solveTreeRoute, validateTreeRoute } from "@pob4agents/solvers";
import {
  applyTreeSpecsToBuildXml,
  loadOfflineRoutingTree,
  renderSpecXmlSnippet,
  resolveOfflineClassAndCap,
} from "../src/index.js";

const ASSETS_DIR = locatePoe2Assets().assetsRoot;

type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const _checkSpecSame: Same<
  TreeRouteSpecInput,
  ReturnType<typeof TreeRouteSpecInputSchema.parse>
> = true;
const _checkSteinerSame: Same<
  TreeSteinerBatchSpec,
  ReturnType<typeof TreeSteinerBatchSpecSchema.parse>
> = true;
const _checkApplySame: Same<
  TreeApplySpecEntry,
  ReturnType<typeof TreeApplySpecEntrySchema.parse>
> = true;
const _checkValSame: Same<
  TreeRouteValidationResult,
  ReturnType<typeof TreeRouteValidationResultSchema.parse>
> = true;

const BASE_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
\t<Build level="90" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1"/>
\t<Tree activeSpec="1">
\t\t<Spec title="Stage 1" treeVersion="1_0" classId="3" ascendClassId="1" secondaryAscendClassId="nil" nodes="50986,62386" masteryEffects="">
\t\t\t<WeaponSet1 nodes=""/>
\t\t\t<WeaponSet2 nodes=""/>
\t\t\t<Overrides>
\t\t\t\t<AttributeOverride strNodes="50986,9999" dexNodes="8888" intNodes=""/>
\t\t\t</Overrides>
\t\t\t<Sockets>
\t\t\t\t<Socket nodeId="11753" itemId="1"/>
\t\t\t</Sockets>
\t\t</Spec>
\t</Tree>
\t<Items activeItemSet="1" weaponSet="1"><ItemSet id="1" weaponSet="1"/></Items>
\t<Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
\t<Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;

describe("@pob4agents/analyzer offline tree routing, Duelist/Master at Arms 3-WS fixture, and XML spec writer", () => {
  it("routes a real tree_1_0.lua.gz Duelist / Master at Arms 3-weapon-set build with auto 30-pt cap and zero conflicts", () => {
    assert.equal(_checkSpecSame && _checkSteinerSame && _checkApplySame && _checkValSame, true);

    const tree = loadOfflineRoutingTree({ assetsDir: ASSETS_DIR, preferBundled: true });
    assert.equal(tree.treeVersion, "1_0");
    assert.equal(tree.source, "bundled_tree_1_0");

    const resolved = resolveOfflineClassAndCap(tree, {
      classInput: "Duelist",
      ascendancyInput: "Master at Arms",
      sharedIds: [56910, 44605, 50042],
      ws3Ids: [41210],
    });
    assert.equal(resolved.classId, 3);
    assert.equal(resolved.ascendClassId, 1);
    assert.equal(resolved.wsCap, 30);
    assert.equal(resolved.weaponSetCount, 3);
    assert.ok(resolved.rootIds.includes(50986));
    assert.ok(resolved.ascendancyRootIds.includes(62386));

    const routed = solveTreeRoute({
      graph: tree.graph,
      rootIds: resolved.rootIds,
      ascendancyName: resolved.ascendancyName,
      ascendancyRootIds: resolved.ascendancyRootIds,
      sharedTargets: [56910, 44605, 50042],
      ws1Targets: [50609],
      ws2Targets: [44836],
      ws3Targets: [41210],
      wsCap: resolved.wsCap,
    });

    assert.equal(routed.ok, true, JSON.stringify(routed));
    assert.equal(routed.validation.valid, true);
    assert.ok(routed.shared.includes(50986));
    assert.ok(routed.shared.includes(62386));
    assert.ok(routed.shared.includes(50042));
    assert.ok(routed.shared.includes(56910));
    assert.ok(routed.ws1.includes(50609));
    assert.ok(routed.ws2.includes(44836));
    assert.ok(routed.ws3.includes(41210));
    assert.equal(routed.points.ascendancyPoints, 2); // 34463 + 50042
    assert.equal(routed.points.wsCap, 30);
    assert.equal(routed.overCap.length, 0);

    // Pairwise disjoint invariant across Shared, WS1, WS2, WS3
    const sSet = new Set(routed.shared);
    const w1Set = new Set(routed.ws1);
    const w2Set = new Set(routed.ws2);
    for (const id of routed.ws1) assert.equal(sSet.has(id), false);
    for (const id of routed.ws2) {
      assert.equal(sSet.has(id), false);
      assert.equal(w1Set.has(id), false);
    }
    for (const id of routed.ws3) {
      assert.equal(sSet.has(id), false);
      assert.equal(w1Set.has(id), false);
      assert.equal(w2Set.has(id), false);
    }

    // Strict Zod round-trip on validation output
    assert.doesNotThrow(() => TreeRouteValidationResultSchema.parse(routed.validation));

    // Re-validating with an injected cross-WS disconnected node fails cleanly
    const broken = validateTreeRoute({
      graph: tree.graph,
      rootIds: resolved.rootIds,
      ascendancyName: resolved.ascendancyName,
      ascendancyRootIds: resolved.ascendancyRootIds,
      shared: routed.shared,
      ws1: routed.ws1,
      ws2: [41210], // disconnected from shared without ws3 travel nodes
      wsCap: 30,
    });
    assert.equal(broken.valid, false);
    assert.ok(broken.disconnectedWs2.includes(41210));
  });

  it("rewrites single and multi-spec <Tree> XML atomically, prunes orphaned overrides/sockets, and detects no-op", () => {
    const snippet = renderSpecXmlSnippet({
      title: "Endgame",
      classId: 3,
      ascendClassId: 1,
      shared: [50986, 62386],
      ws1: [36252],
      ws2: [39383],
      ws3: [55536],
    });
    assert.ok(snippet.includes('<WeaponSet3 nodes="55536"/>'));
    assert.ok(snippet.includes('nodes="36252,39383,50986,55536,62386"'));

    const single = applyTreeSpecsToBuildXml(BASE_BUILD_XML, {
      specs: [
        {
          title: "Stage 1",
          shared: [50986, 62386],
          ws1: [36252],
          ws2: [39383],
          ws3: [],
        },
      ],
    });
    assert.equal(single.changed, true);
    assert.equal(single.updatedSpecCount, 1);
    assert.ok(single.xml.includes('<WeaponSet1 nodes="36252"/>'));
    assert.ok(!single.xml.includes("<WeaponSet3"));
    assert.ok(!single.xml.includes("9999"));
    assert.ok(!single.xml.includes("8888"));
    assert.ok(!single.xml.includes('nodeId="11753"'));

    // Applying identical spec again reports changed=false
    const noop = applyTreeSpecsToBuildXml(single.xml, {
      specs: [
        {
          title: "Stage 1",
          shared: [50986, 62386],
          ws1: [36252],
          ws2: [39383],
          ws3: [],
        },
      ],
    });
    assert.equal(noop.changed, false);

    // Multi-spec batch updates Stage 1 and appends Stage 2 atomically
    const multi = applyTreeSpecsToBuildXml(single.xml, {
      specs: [
        { title: "Stage 1", shared: [50986, 62386], ws1: [36252], ws2: [39383] },
        { title: "Stage 2", shared: [50986, 62386], ws1: [36252], ws2: [39383], ws3: [55536] },
      ],
      activeSpec: 2,
    });
    assert.equal(multi.changed, true);
    assert.equal(multi.addedSpecCount, 1);
    assert.equal(multi.activeSpecIndex, 2);
    assert.ok(multi.xml.includes('title="Stage 2"'));
    assert.ok(multi.xml.includes('activeSpec="2"'));

    // Special characters `$&` and `"A & B"` in spec titles never corrupt XML and stay idempotent on re-apply
    const specialTitle = "A & B $& $$ 'test'";
    const withSpecial = applyTreeSpecsToBuildXml(single.xml, {
      specs: [
        {
          title: specialTitle,
          classId: 2,
          treeVersion: "1_0",
          shared: [50986, 62386],
          ws1: [36252],
          ws2: [39383],
        },
      ],
    });
    assert.equal(withSpecial.changed, true);
    assert.ok(withSpecial.xml.includes('title="A &amp; B $&amp; $$ &apos;test&apos;"'));
    assert.ok(withSpecial.xml.includes('classId="2"'));
    assert.ok(withSpecial.xml.includes('classInternalId="2"'));
    const specialIdempotent = applyTreeSpecsToBuildXml(withSpecial.xml, {
      specs: [
        {
          title: specialTitle,
          classId: 2,
          treeVersion: "1_0",
          shared: [50986, 62386],
          ws1: [36252],
          ws2: [39383],
        },
      ],
    });
    assert.equal(specialIdempotent.changed, false);

    // Rejects conflicting specIndex + createSpec and out-of-range specIndex on empty <Tree>
    assert.throws(
      () =>
        applyTreeSpecsToBuildXml(single.xml, {
          specs: [{ shared: [50986] }],
          specIndex: 1,
          createSpec: true,
        }),
      /Cannot combine specIndex with createSpec/,
    );
    const emptyTreeXml = BASE_BUILD_XML.replace(
      /<Tree[\s\S]*?<\/Tree>/,
      '<Tree activeSpec="9"></Tree>',
    );
    assert.throws(
      () =>
        applyTreeSpecsToBuildXml(emptyTreeXml, {
          specs: [{ shared: [50986] }],
          specIndex: 1,
        }),
      /out of range/,
    );

    // Strict TreeApplySpecEntrySchema rejects unknown keys & non-positive node IDs
    assert.equal(
      TreeApplySpecEntrySchema.safeParse({ shared: [50986], extra: true }).success,
      false,
    );
    assert.equal(TreeApplySpecEntrySchema.safeParse({ shared: [0] }).success, false);

    // Duplicate <WeaponSet1> tags with both longer and shorter updated CSV never corrupt XML
    const dupWsXml = BASE_BUILD_XML.replace(
      '<WeaponSet1 nodes=""/>',
      '<WeaponSet1 nodes="11,22"/>\n\t\t\t<WeaponSet1 nodes="33,44"/>',
    );
    const dupLonger = applyTreeSpecsToBuildXml(dupWsXml, {
      specs: [
        { title: "Stage 1", shared: [50986, 62386], ws1: [10001, 20002, 30003], ws2: [39383] },
      ],
    });
    assert.equal(dupLonger.changed, true);
    assert.equal((dupLonger.xml.match(/<WeaponSet1\b/g) ?? []).length, 1);
    assert.ok(dupLonger.xml.includes('<WeaponSet1 nodes="10001,20002,30003"/>'));
    assert.ok(dupLonger.xml.includes('<WeaponSet2 nodes="39383"/>'));

    const dupShorter = applyTreeSpecsToBuildXml(dupWsXml, {
      specs: [{ title: "Stage 1", shared: [50986, 62386], ws1: [5], ws2: [39383] }],
    });
    assert.equal(dupShorter.changed, true);
    assert.equal((dupShorter.xml.match(/<WeaponSet1\b/g) ?? []).length, 1);
    assert.ok(dupShorter.xml.includes('<WeaponSet1 nodes="5"/>'));
    assert.ok(dupShorter.xml.includes('<WeaponSet2 nodes="39383"/>'));

    // Multi-spec without createSpec rejects untitled entries and rejects specIndex; repeated titled batch is idempotent
    assert.throws(
      () =>
        applyTreeSpecsToBuildXml(single.xml, {
          specs: [{ title: "Stage 1", shared: [50986] }, { shared: [50986, 62386] }],
        }),
      /missing a non-empty title/,
    );
    assert.throws(
      () =>
        applyTreeSpecsToBuildXml(single.xml, {
          specs: [
            { title: "Stage 1", shared: [50986] },
            { title: "Stage 2", shared: [50986, 62386] },
          ],
          specIndex: 1,
        }),
      /Cannot combine specIndex with multi-spec/,
    );
    const multiRepeat = applyTreeSpecsToBuildXml(multi.xml, {
      specs: [
        { title: "Stage 1", shared: [50986, 62386], ws1: [36252], ws2: [39383] },
        { title: "Stage 2", shared: [50986, 62386], ws1: [36252], ws2: [39383], ws3: [55536] },
      ],
      activeSpec: 2,
    });
    assert.equal(multiRepeat.changed, false);
    assert.equal(multiRepeat.activeSpecIndex, 2);
  });

  it("blocks real tree_1_0.lua.gz Oracle-locked node #479 in sharedTargets without Oracle ascendancy", () => {
    const tree = loadOfflineRoutingTree({ assetsDir: ASSETS_DIR, preferBundled: true });
    const resolved = resolveOfflineClassAndCap(tree, {
      classInput: "Duelist",
      sharedIds: [479],
    });
    const res = solveTreeRoute({
      graph: tree.graph,
      rootIds: resolved.rootIds,
      sharedTargets: [479],
      wsCap: 24,
    });
    assert.equal(res.ok, false);
    assert.ok(res.unreachable.shared.includes(479));
    assert.equal(res.shared.includes(479), false);
  });

  it("ignores engine auto-maintained class/ascendancy start nodes for idempotent re-apply without hiding real edits", () => {
    const tree = loadOfflineRoutingTree({ assetsDir: ASSETS_DIR, preferBundled: true });
    const startNodes = new Set<number>([
      ...tree.graph.classStartIds,
      ...tree.graph.ascendancyStartIds,
    ]);
    assert.ok(startNodes.has(50986)); // Duelist class start
    assert.ok(startNodes.has(62386)); // Master at Arms ascendancy start

    const engineExportedXml = BASE_BUILD_XML.replace(
      'nodes="50986,62386"',
      'nodes="50986,62386,56910,36252"',
    ).replace('<WeaponSet1 nodes=""/>', '<WeaponSet1 nodes="36252"/>');

    // Re-applying same real nodes while omitting ascendancy start #62386 reports changed=false (POE2-NO-OP).
    const omitAscStart = applyTreeSpecsToBuildXml(engineExportedXml, {
      specs: [
        {
          title: "Stage 1",
          classId: 3,
          ascendClassId: 1,
          shared: [50986, 56910],
          ws1: [36252],
          ws2: [],
        },
      ],
      ignoreStartNodeIds: startNodes,
    });
    assert.equal(omitAscStart.changed, false);
    assert.deepEqual(omitAscStart.removedNodeIds, []);
    assert.deepEqual(omitAscStart.addedNodeIds, []);

    // Omitting both class start #50986 and ascendancy start #62386 with identical real nodes also reports changed=false.
    const omitBothStarts = applyTreeSpecsToBuildXml(engineExportedXml, {
      specs: [
        {
          title: "Stage 1",
          classId: 3,
          ascendClassId: 1,
          shared: [56910],
          ws1: [36252],
          ws2: [],
        },
      ],
      ignoreStartNodeIds: startNodes,
    });
    assert.equal(omitBothStarts.changed, false);

    // Adding/removing real non-start nodes still triggers changed=true and excludes #62386 from removedNodeIds.
    const realEdit = applyTreeSpecsToBuildXml(engineExportedXml, {
      specs: [
        {
          title: "Stage 1",
          classId: 3,
          ascendClassId: 1,
          shared: [50986, 44605],
          ws1: [36252],
          ws2: [],
        },
      ],
      ignoreStartNodeIds: startNodes,
    });
    assert.equal(realEdit.changed, true);
    assert.deepEqual(realEdit.addedNodeIds, [44605]);
    assert.deepEqual(realEdit.removedNodeIds, [56910]);
  });

  it("defaults wsCap to 24 for Master at Arms without Manifold Master #50042, 30 with #50042, and blocks --ws3 without #50042", () => {
    const tree = loadOfflineRoutingTree({ assetsDir: ASSETS_DIR, preferBundled: true });

    const maaWithoutManifold = resolveOfflineClassAndCap(tree, {
      classInput: "Duelist",
      ascendancyInput: "Master at Arms",
      sharedIds: [56910],
    });
    assert.equal(maaWithoutManifold.wsCap, 24);
    assert.equal(maaWithoutManifold.weaponSetCount, 2);

    const maaAliasWithoutManifold = resolveOfflineClassAndCap(tree, {
      ascendancyInput: "Duelist1",
      sharedIds: [56910],
    });
    assert.equal(maaAliasWithoutManifold.wsCap, 24);
    assert.equal(maaAliasWithoutManifold.weaponSetCount, 2);

    const maaWithExplicitCap = resolveOfflineClassAndCap(tree, {
      classInput: "Duelist",
      ascendancyInput: "Master at Arms",
      sharedIds: [56910],
      explicitWsCap: 30,
    });
    assert.equal(maaWithExplicitCap.wsCap, 30);

    const maaWithManifold = resolveOfflineClassAndCap(tree, {
      classInput: "Duelist",
      ascendancyInput: "Master at Arms",
      sharedIds: [56910, 50042],
    });
    assert.equal(maaWithManifold.wsCap, 30);
    assert.equal(maaWithManifold.weaponSetCount, 3);

    assert.throws(
      () =>
        resolveOfflineClassAndCap(tree, {
          classInput: "Witch",
          sharedIds: [56910],
          ws3Ids: [41210],
        }),
      /Weapon Set 3/,
    );
    assert.throws(
      () =>
        resolveOfflineClassAndCap(tree, {
          classInput: "Duelist",
          ascendancyInput: "Master at Arms",
          sharedIds: [56910],
          ws3Ids: [41210],
        }),
      /Manifold Master/,
    );
  });

  it("updates <Tree>, <Spec>, and <WeaponSet1> cleanly when opening tag attributes contain literal '>'", () => {
    const arrowXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '\t<Build level="90" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1"/>',
      '\t<Tree note="Lv 70 -> 90" activeSpec="1">',
      '\t\t<Spec title="Act 1 -> 2" treeVersion="1_0" classId="3" ascendClassId="1" nodes="50986,62386">',
      '\t\t\t<WeaponSet1 note="WS1 -> Swap" nodes="50609"/>',
      '\t\t\t<WeaponSet2 nodes=""/>',
      "\t\t</Spec>",
      "\t</Tree>",
      "</PathOfBuilding2>",
    ].join("\n");

    const updated = applyTreeSpecsToBuildXml(arrowXml, {
      specs: [
        {
          shared: [50986, 62386, 56910],
          ws1: [50609, 44836],
          ws2: [],
        },
      ],
    });
    assert.equal(updated.changed, true);
    assert.ok(updated.xml.includes('title="Act 1 -> 2"'));
    assert.ok(updated.xml.includes('nodes="44836,50609,50986,56910,62386"'));
    assert.ok(updated.xml.includes('<WeaponSet1 note="WS1 -> Swap" nodes="44836,50609"/>'));
    assert.ok(updated.xml.includes('<Tree note="Lv 70 -> 90" activeSpec="1">'));
    assert.equal(updated.xml.includes("-> 2>"), false);
  });
});
