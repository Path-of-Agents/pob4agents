// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTreeDisconnectedWsContext, formatTreeDisconnectedWarning } from "../src/index.js";

describe("@pob4agents/importers data tree --id lookup and [tree-disconnected] formatting", () => {
  it("formats [tree-disconnected] warnings with exact dropped IDs (up to 20 + overflow) and WS context", () => {
    const xml = `<PathOfBuilding2><Tree activeSpec="1"><Spec nodes="1,2,101,102,201"><WeaponSet1 nodes="101,102"/><WeaponSet2 nodes="201"/></Spec></Tree></PathOfBuilding2>`;
    const wsCtx = buildTreeDisconnectedWsContext(xml, [101, 201, 999]);
    assert.deepEqual(wsCtx, { ws1Dropped: [101], ws2Dropped: [201] });

    const msg = formatTreeDisconnectedWarning(10, 7, [101, 201, 999], wsCtx);
    assert.ok(msg.includes("[tree-disconnected] 3 passive node(s)"), msg);
    assert.ok(msg.includes("dropped: [101, 201, 999]"), msg);
    assert.ok(msg.includes("WS1: [101]; WS2: [201]"), msg);

    const many = Array.from({ length: 25 }, (_, i) => i + 1);
    const truncated = formatTreeDisconnectedWarning(50, 25, many);
    assert.ok(
      truncated.includes(
        "dropped: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, +5 more]",
      ),
      truncated,
    );
  });
});
