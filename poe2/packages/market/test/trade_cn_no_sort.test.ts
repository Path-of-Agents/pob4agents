// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prepareDualModeQuery } from "../src/trade/complexity.js";
import {
  buildTrade2Shortlink,
  decodeTrade2Shortlink,
  lockSecurableQuery,
  realmRejectsTrade2Sort,
  withDefaultTrade2Sort,
  withoutRejectedTrade2Sort,
} from "../src/trade/securable.js";

const CN_LEAGUE = "永久";

function securableBody(sort?: Record<string, string>) {
  return lockSecurableQuery({
    query: {
      filters: {
        type_filters: { filters: { category: { option: "armour" } } },
        misc_filters: { disabled: false, filters: { mirrored: false } },
      },
    },
    ...(sort !== undefined ? { sort } : {}),
  });
}

describe("@pob4agents/market CN Trade2 refuses a sort key", () => {
  it("knows which realms refuse the key", () => {
    assert.equal(realmRejectsTrade2Sort("cn"), true);
    assert.equal(realmRejectsTrade2Sort("intl"), false);
    assert.equal(realmRejectsTrade2Sort("tw"), false);
  });

  it("drops a caller's sort for CN and keeps it everywhere else", () => {
    const body = securableBody({ "equipment.dps": "desc" });
    assert.deepEqual(body.sort, { "equipment.dps": "desc" });

    assert.equal(withDefaultTrade2Sort(body, "cn").sort, undefined);
    assert.deepEqual(withDefaultTrade2Sort(body, "intl").sort, { "equipment.dps": "desc" });
    assert.deepEqual(withDefaultTrade2Sort(body, "tw").sort, { "equipment.dps": "desc" });
    assert.deepEqual(withoutRejectedTrade2Sort(body, "cn").query.status.option, "securable");
  });

  it("omits the default price sort for CN only", () => {
    const bare = securableBody();
    assert.deepEqual(withDefaultTrade2Sort(bare, "intl").sort, { price: "asc" });
    assert.deepEqual(withDefaultTrade2Sort(bare, "tw").sort, { price: "asc" });
    assert.equal(withDefaultTrade2Sort(bare, "cn").sort, undefined);
  });

  it("keeps the sort out of every CN query mode", () => {
    const body = securableBody({ price: "asc" });
    for (const authTier of ["guest", "auth", "none"] as const) {
      const plan = prepareDualModeQuery(body, { realm: "cn", league: CN_LEAGUE, authTier });
      assert.equal(plan.l0Query.sort, undefined);
      assert.equal(plan.l0Query.query.status.option, "securable");
      if (plan.liveQuery !== null) {
        assert.equal(plan.liveQuery.sort, undefined);
      }
    }
  });

  it("keeps the sort out of the CN shortlink payload", () => {
    const body = securableBody({ price: "asc" });
    const link = buildTrade2Shortlink("cn", CN_LEAGUE, body);
    assert.equal(link.queryPayload.sort, undefined);
    const decoded = decodeTrade2Shortlink(link.url);
    assert.equal(decoded.sort, undefined);
    assert.equal(decoded.query.status.option, "securable");
  });

  it("still sorts an intl shortlink", () => {
    // A custom sort selects the `query_json` format, which is the one shortlink
    // format that carries the sort key.
    const body = securableBody({ "equipment.dps": "desc" });
    const link = buildTrade2Shortlink("intl", "Standard", body);
    assert.equal(link.format, "query_json");
    assert.deepEqual(link.queryPayload.sort, { "equipment.dps": "desc" });
    assert.deepEqual(decodeTrade2Shortlink(link.url).sort, { "equipment.dps": "desc" });
  });
});
