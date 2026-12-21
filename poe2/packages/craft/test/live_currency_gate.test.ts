// SPDX-License-Identifier: GPL-3.0-only
/**
 * Live-season currency whitelist structural gate for PoE2 1.0 (`live_currency_catalog.json`).
 * Strictly enforces that every active crafting lever is `"live"` (zero retired-omen exemptions),
 * every retired currency is inactive and excluded from baseline pricing, and retired omens fail
 * closed with `RemovedLeverError`.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "@pob4agents/core";
import { DEFAULT_CRAFTING_PRICES_EX, PriceBook } from "../src/price_book.js";
import { DEFAULT_CATALYST_REFILL_COST_EX } from "../src/rules/catalyst_rules.js";
import { RemovedLeverError } from "../src/rules/errors.js";
import { loadRealEngine, loadRealStore } from "./ssot_fixture_loader.js";

const RETIRED_OMEN_IDS = [
  "omen_of_corruption",
  "omen_of_dextral_alchemy",
  "omen_of_dextral_coronation",
  "omen_of_greater_annulment",
  "omen_of_sinistral_alchemy",
  "omen_of_sinistral_coronation",
] as const;

const KNOWN_CATALYST_TAGS: ReadonlySet<string> = new Set([
  "life",
  "mana",
  "defence",
  "physical",
  "fire",
  "cold",
  "lightning",
  "chaos",
  "attack",
  "caster",
  "speed",
  "attribute",
]);

interface CatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly status: "live" | "retired";
  readonly pricing_mode: "direct" | "category_fallback" | "catalyst_refill" | "retired_none";
  readonly removed_in_patch?: string;
  readonly catalyst_tag?: string;
}

interface CatalogDoc {
  readonly schema_version: 1;
  readonly patch: string;
  readonly source: string;
  readonly known_retired_pending_cleanup: readonly string[];
  readonly entries: readonly CatalogEntry[];
}

function resolveAssetsDataDir(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(dir, "pnpm-workspace.yaml"))) dir = path.dirname(dir);
  return path.join(dir, "assets", "data");
}

function parseEntry(raw: unknown, idx: number): CatalogEntry {
  assert.ok(isRecord(raw), `entry[${idx}] must be object`);
  assert.ok(typeof raw.id === "string" && /^[a-z0-9_]+$/.test(raw.id), `invalid id [${idx}]`);
  assert.ok(typeof raw.name === "string" && raw.name.trim() !== "", `invalid name [${idx}]`);
  assert.ok(typeof raw.category === "string" && raw.category !== "", `invalid category [${idx}]`);
  assert.ok(raw.status === "live" || raw.status === "retired", `invalid status '${raw.id}'`);
  const pm = raw.pricing_mode;
  const okPm =
    pm === "direct" ||
    pm === "category_fallback" ||
    pm === "catalyst_refill" ||
    pm === "retired_none";
  assert.ok(okPm, `invalid pricing_mode '${raw.id}'`);
  return {
    id: raw.id,
    name: raw.name,
    category: raw.category,
    status: raw.status,
    pricing_mode: pm,
    ...(typeof raw.removed_in_patch === "string" ? { removed_in_patch: raw.removed_in_patch } : {}),
    ...(typeof raw.catalyst_tag === "string" ? { catalyst_tag: raw.catalyst_tag } : {}),
  };
}

function loadCatalog(dataDir: string): CatalogDoc {
  const raw: unknown = JSON.parse(
    readFileSync(path.join(dataDir, "live_currency_catalog.json"), "utf8"),
  );
  assert.ok(isRecord(raw) && raw.schema_version === 1);
  assert.ok(typeof raw.patch === "string" && raw.patch.length > 0);
  assert.ok(typeof raw.source === "string" && raw.source.length > 0);
  assert.ok(Array.isArray(raw.known_retired_pending_cleanup));
  assert.ok(Array.isArray(raw.entries) && raw.entries.length > 0);
  const pending = raw.known_retired_pending_cleanup.map((x, i) => {
    assert.ok(typeof x === "string" && x.length > 0, `pending[${i}] must be string`);
    return x;
  });
  return {
    schema_version: 1,
    patch: raw.patch,
    source: raw.source,
    known_retired_pending_cleanup: pending,
    entries: raw.entries.map((row, idx) => parseEntry(row, idx)),
  };
}

describe("live season currency whitelist gate", () => {
  it("satisfies schema, uniqueness, and retired-metadata invariants", () => {
    const doc = loadCatalog(resolveAssetsDataDir());
    const byId = new Map<string, CatalogEntry>();
    const seenNames = new Set<string>();
    for (const e of doc.entries) {
      assert.ok(!byId.has(e.id), `duplicate currency id '${e.id}'`);
      byId.set(e.id, e);
      const lower = e.name.trim().toLowerCase();
      assert.ok(!seenNames.has(lower), `duplicate currency name '${e.name}'`);
      seenNames.add(lower);
      if (e.status === "live") {
        assert.equal(e.removed_in_patch, undefined, `live '${e.id}' has removed_in_patch`);
        assert.notEqual(e.pricing_mode, "retired_none", `live '${e.id}' needs pricing mode`);
      } else {
        assert.ok(e.removed_in_patch !== undefined, `retired '${e.id}' needs removed_in_patch`);
        assert.equal(e.pricing_mode, "retired_none", `retired '${e.id}' must use retired_none`);
      }
      if (e.category === "catalyst") {
        assert.ok(e.catalyst_tag !== undefined && KNOWN_CATALYST_TAGS.has(e.catalyst_tag));
        assert.equal(e.pricing_mode, "catalyst_refill");
      } else {
        assert.equal(e.catalyst_tag, undefined, `non-catalyst '${e.id}' has catalyst_tag`);
      }
    }
    for (const id of RETIRED_OMEN_IDS) {
      assert.equal(byId.get(id)?.status, "retired", `retired omen '${id}' must be retired`);
    }
    for (const id of doc.known_retired_pending_cleanup) {
      assert.equal(byId.get(id)?.status, "retired", `catalog retired '${id}' must be retired`);
    }
  });

  it("strictly aligns active craft levers, pricing quotes, and retired-omen exclusions with zero exemptions", () => {
    const dataDir = resolveAssetsDataDir();
    const doc = loadCatalog(dataDir);
    const store = loadRealStore();
    const engine = loadRealEngine();
    const priceBook = PriceBook.build();
    const byId = new Map(doc.entries.map((e) => [e.id, e]));
    const byName = new Map(doc.entries.map((e) => [e.name, e]));
    const leverByName = new Map(store.levers.map((l) => [l.name, l]));
    const leverById = new Map(store.levers.map((l) => [l.leverId, l]));

    for (const lever of store.levers) {
      const e = byId.get(lever.leverId);
      assert.ok(e !== undefined, `lever '${lever.leverId}' missing from catalog`);
      assert.equal(e.name, lever.name, `name mismatch for '${lever.leverId}'`);
      if (lever.isActiveDropInPatch) {
        assert.equal(e.status, "live", `active lever '${lever.leverId}' must be live (retired!)`);
      } else {
        assert.equal(e.status, "retired", `inactive lever '${lever.leverId}' must be retired`);
      }
    }
    for (const id of RETIRED_OMEN_IDS) {
      const lever = leverById.get(id);
      assert.ok(lever !== undefined, `retired omen '${id}' should remain registered as inactive`);
      assert.equal(lever.isActiveDropInPatch, false, `retired omen '${id}' must be inactive`);
      assert.throws(() => engine.resolveLever(lever.name), RemovedLeverError);
      assert.throws(() => engine.resolveLever(id), RemovedLeverError);
    }
    for (const e of doc.entries) {
      if (e.status === "retired") {
        assert.equal(
          Object.hasOwn(DEFAULT_CRAFTING_PRICES_EX, e.name),
          false,
          `retired currency '${e.name}' must not remain in DEFAULT_CRAFTING_PRICES_EX`,
        );
        continue;
      }
      if (e.pricing_mode === "direct") {
        assert.ok(Object.hasOwn(DEFAULT_CRAFTING_PRICES_EX, e.name), `missing price: ${e.name}`);
        const price = DEFAULT_CRAFTING_PRICES_EX[e.name];
        assert.ok(typeof price === "number" && Number.isFinite(price) && price > 0);
      } else if (e.pricing_mode === "category_fallback") {
        const lever = leverByName.get(e.name);
        assert.ok(lever !== undefined, `fallback currency '${e.name}' missing from store`);
        const price = priceBook.priceOf(lever, true);
        assert.ok(price !== null && Number.isFinite(price) && price > 0, `unpriced '${e.name}'`);
      } else {
        assert.ok(DEFAULT_CATALYST_REFILL_COST_EX > 0);
      }
    }
    const ov: unknown = JSON.parse(
      readFileSync(path.join(dataDir, "weights_overrides.json"), "utf8"),
    );
    assert.ok(isRecord(ov));
    for (const key of ["removed_levers_in_patch", "dormant_poe1_currencies_blacklist"] as const) {
      const list: unknown = ov[key];
      assert.ok(Array.isArray(list));
      for (const name of list) {
        if (typeof name === "string") assert.notEqual(byName.get(name)?.status, "live");
      }
    }
  });
});
