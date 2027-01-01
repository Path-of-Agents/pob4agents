// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildStrictAndRelaxedLinks,
  verifyRelaxedLinkPreservesHardFloors,
} from "../src/trade/relax_link.js";
import {
  buildTrade2Shortlink,
  decodeTrade2Shortlink,
  lockSecurableQuery,
} from "../src/trade/securable.js";

describe("relax_link hard load-bearing floor protection and fail-closed verification", () => {
  it("preserves all hard 'and' floors (resistances, attributes, Spirit) while relaxing soft weight and count goals", () => {
    const strictQuery = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        filters: {
          type_filters: { filters: { category: { option: "accessory.ring" } } },
        },
        stats: [
          {
            type: "weight",
            value: { min: 100 },
            filters: [
              { id: "explicit.stat_3299347043", value: { weight: 10 } },
              { id: "explicit.stat_1509134228", value: { weight: 9 } },
              { id: "explicit.stat_681332047", value: { weight: 8 } },
              { id: "explicit.stat_587431675", value: { weight: 7 } },
              { id: "explicit.stat_4052037485", value: { weight: 6 } },
              { id: "explicit.stat_2154246560", value: { weight: 5 } },
              { id: "explicit.stat_2974417149", value: { weight: 4 } },
              { id: "explicit.stat_3962278098", value: { weight: 3 } },
              { id: "explicit.stat_3291658075", value: { weight: 2 } },
            ],
          },
          {
            type: "and",
            filters: [
              { id: "pseudo.pseudo_total_fire_resistance", value: { min: 35 } },
              { id: "pseudo.pseudo_total_cold_resistance", value: { min: 30 } },
              { id: "pseudo.pseudo_total_strength", value: { min: 25 } },
              { id: "explicit.stat_3981240776", value: { min: 40 } },
            ],
          },
          {
            type: "count",
            value: { min: 2 },
            filters: [
              { id: "explicit.stat_1050105434", value: { min: 60 } },
              { id: "explicit.stat_3299347043", value: { min: 80 } },
            ],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    });

    const dual = buildStrictAndRelaxedLinks("intl", "Standard", strictQuery);
    assert.equal(dual.relaxedWithdrawn, undefined);
    assert.ok(dual.relaxedUrl !== null);
    assert.ok(dual.relaxedQuery !== null);

    const decStrict = decodeTrade2Shortlink(dual.strictUrl);
    const decRelax = decodeTrade2Shortlink(dual.relaxedUrl);
    assert.equal(decStrict.query.status.option, "securable");
    assert.equal(decRelax.query.status.option, "securable");

    // Soft weight group relaxed: filters trimmed 9->8 and min 100->85.
    const relaxWeight = decRelax.query.stats?.[0];
    assert.equal(relaxWeight?.type, "weight");
    assert.equal(relaxWeight?.filters.length, 8);
    assert.equal(relaxWeight?.value?.min, 85);

    // Hard 'and' group MUST remain 100% intact (zero lowering, zero drops).
    const relaxAnd = decRelax.query.stats?.[1];
    assert.equal(relaxAnd?.type, "and");
    assert.deepEqual(relaxAnd?.filters, [
      { id: "pseudo.pseudo_total_fire_resistance", value: { min: 35 } },
      { id: "pseudo.pseudo_total_cold_resistance", value: { min: 30 } },
      { id: "pseudo.pseudo_total_strength", value: { min: 25 } },
      { id: "explicit.stat_3981240776", value: { min: 40 } },
    ]);

    // Soft count group relaxed: count.min 2->1.
    const relaxCount = decRelax.query.stats?.[2];
    assert.equal(relaxCount?.type, "count");
    assert.equal(relaxCount?.value?.min, 1);
  });

  it("withdraws the relaxed link fail-closed when post-decode hard floor verification fails", () => {
    const strictQuery = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "and",
            filters: [
              { id: "pseudo.pseudo_total_fire_resistance", value: { min: 35 } },
              { id: "explicit.stat_3981240776", value: { min: 40 } },
            ],
          },
        ],
      },
    });

    // Simulate a faulty encoder that lowers a hard floor from 35 to 25.
    const loweredLink = buildTrade2Shortlink(
      "intl",
      "Standard",
      lockSecurableQuery({
        query: {
          status: { option: "securable" },
          stats: [
            {
              type: "and",
              filters: [
                { id: "pseudo.pseudo_total_fire_resistance", value: { min: 25 } },
                { id: "explicit.stat_3981240776", value: { min: 40 } },
              ],
            },
          ],
        },
      }),
      { format: "gzip_path" },
    );

    const checkLowered = verifyRelaxedLinkPreservesHardFloors(strictQuery, loweredLink.url);
    assert.equal(checkLowered.ok, false);
    assert.ok(checkLowered.violations.some((v) => v.includes("lowered (35->25)")));

    const withdrawn = buildStrictAndRelaxedLinks("intl", "Standard", strictQuery, {
      buildShortlink: () => loweredLink,
    });
    assert.equal(withdrawn.relaxedUrl, null);
    assert.equal(withdrawn.relaxedQuery, null);
    assert.equal(withdrawn.relaxedWithdrawn, true);
    assert.ok(withdrawn.relaxedWithdrawnReason?.includes("35->25"));
    assert.ok(withdrawn.strictUrl.includes("/trade2/search/poe2/"));

    // Missing Spirit floor or max-only collapse also fails verification.
    const maxOnlyLink = buildTrade2Shortlink(
      "intl",
      "Standard",
      lockSecurableQuery({
        query: {
          status: { option: "securable" },
          stats: [
            {
              type: "and",
              filters: [{ id: "pseudo.pseudo_total_fire_resistance", value: { max: 60 } }],
            },
          ],
        },
      }),
      { format: "gzip_path" },
    );
    const checkMaxOnly = verifyRelaxedLinkPreservesHardFloors(strictQuery, maxOnlyLink.url);
    assert.equal(checkMaxOnly.ok, false);
    assert.ok(checkMaxOnly.violations.some((v) => v.includes("lost its lower bound")));
    assert.ok(checkMaxOnly.violations.some((v) => v.includes("explicit.stat_3981240776")));
  });
});
