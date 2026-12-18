// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  compileStarterVendorRegex,
  compileTabletRegex,
  compileWaystoneRegex,
  deriveWaystoneBricksForBuild,
  gteIntRegex,
  listWaystoneBricks,
  lteIntRegex,
  MAX_REGEX_CHARS,
  parseWaystoneBricksDoc,
  type RawTrade2RealmDocs,
  type Realm,
  resolveRealmMetaBundle,
  resolveWaystoneBrickKey,
  runeCount,
  TABLET_STRATEGIES,
} from "@pob4agents/solvers";

function findRepoRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, "tools", "golden-parity", "fixtures"))) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  throw new Error("Could not locate repository root from test directory");
}

function readJson(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function loadMetaDocs(metaDir: string, realm: Realm): RawTrade2RealmDocs {
  return {
    leagues: readJson(path.join(metaDir, `${realm}_leagues.json`)),
    items: readJson(path.join(metaDir, `${realm}_items.json`)),
    stats: readJson(path.join(metaDir, `${realm}_stats.json`)),
  };
}

describe("Gate 3 (#26) Tri-Realm <=50-Rune Regex Compressor", () => {
  const repoRoot = findRepoRoot();
  const bricksPath = path.join(repoRoot, "assets", "data", "waystone_bricks.json");
  const metaDir = path.join(repoRoot, "assets", "data", "trade2_meta");

  it("gteIntRegex(N) matches every decimal integer >= N with zero false positives", () => {
    const thresholds = [0, 1, 5, 9, 10, 19, 25, 40, 50, 79, 80, 99, 100, 105, 120, 150, 200];
    for (const n of thresholds) {
      const re = new RegExp(`^(?:${gteIntRegex(n)})$`);
      for (let v = 0; v <= 300; v += 1) {
        const expected = v >= n;
        assert.equal(re.test(String(v)), expected, `gteIntRegex(${n}) failed on ${v}: ${re}`);
      }
    }
  });

  it("lteIntRegex(N) matches every decimal integer in 1..N with zero false positives", () => {
    const thresholds = [1, 5, 9, 10, 15, 45, 60, 75, 82, 99, 100];
    for (const n of thresholds) {
      const re = new RegExp(`^(?:${lteIntRegex(n)})$`);
      assert.equal(re.test("0"), false, `lteIntRegex(${n}) should not match 0`);
      for (let v = 1; v <= 150; v += 1) {
        const expected = v <= n;
        assert.equal(re.test(String(v)), expected, `lteIntRegex(${n}) failed on ${v}: ${re}`);
      }
    }
  });

  it("compiles waystone brick regex across intl/tw/cn with 0 decoy collisions and <=50 runes", () => {
    const parsedDoc = parseWaystoneBricksDoc(readJson(bricksPath));
    assert.equal(parsedDoc.ok, true);
    if (!parsedDoc.ok) {
      return;
    }
    const bricksDoc = parsedDoc.value;
    const avoid = ["no_regen", "minus_max_res", "ele_pen", "temporal_chains"];

    for (const realm of ["intl", "tw", "cn"] as const) {
      const res = compileWaystoneRegex({
        bricksDoc,
        realm,
        avoidKeys: avoid,
        minQuant: 80,
        minPack: 30,
      });
      assert.equal(res.ok, true);
      if (!res.ok) {
        continue;
      }
      assert.ok(
        res.value.charCount <= MAX_REGEX_CHARS,
        `${realm} exceeded 50 runes: ${res.value.regex}`,
      );
      assert.equal(res.value.charCount, runeCount(res.value.regex));
      assert.equal(res.value.numericFilters.minQuant, 80);
      assert.equal(res.value.numericFilters.minPack, 30);

      const decoys = bricksDoc.decoys.map((d) => d[realm].toLowerCase());
      for (const b of bricksDoc.bricks) {
        if (!avoid.includes(b.key)) {
          decoys.push(b[realm].toLowerCase());
        }
      }
      for (const term of res.value.terms) {
        for (const decoy of decoys) {
          assert.equal(
            decoy.includes(term),
            false,
            `${realm} term '${term}' collided with decoy '${decoy}'`,
          );
        }
      }
      const brickTextByKey = new Map(bricksDoc.bricks.map((b) => [b.key, b[realm].toLowerCase()]));
      for (const cov of res.value.coveredTargets) {
        const txt = brickTextByKey.get(cov) ?? "";
        assert.equal(
          res.value.terms.some((t) => txt.includes(t)),
          true,
          `${realm} covered target '${cov}' not matched by terms`,
        );
      }
    }
  });

  it("enforces hard <=50-rune truncation with omittedTargets & truncated=true under heavy load", () => {
    const parsedDoc = parseWaystoneBricksDoc(readJson(bricksPath));
    assert.equal(parsedDoc.ok, true);
    if (!parsedDoc.ok) {
      return;
    }
    const allBrickKeys = parsedDoc.value.bricks.map((b) => b.key);
    const res = compileWaystoneRegex({
      bricksDoc: parsedDoc.value,
      realm: "intl",
      avoidKeys: allBrickKeys,
      minQuant: 85,
      minPack: 35,
    });
    assert.equal(res.ok, true);
    if (!res.ok) {
      return;
    }
    assert.ok(res.value.charCount <= MAX_REGEX_CHARS);
    assert.equal(res.value.truncated, true);
    assert.ok(res.value.omittedTargets.length > 0);
  });

  it('supports listWaystoneBricks, expanded 0.5.5 bricks, and Chinese/English aliases with official "!..." syntax', () => {
    const parsedDoc = parseWaystoneBricksDoc(readJson(bricksPath));
    assert.equal(parsedDoc.ok, true);
    if (!parsedDoc.ok) {
      return;
    }
    const bricksDoc = parsedDoc.value;
    assert.ok(bricksDoc.bricks.length >= 23);

    const listedCn = listWaystoneBricks(bricksDoc, "cn");
    assert.equal(listedCn.ok, true);
    assert.equal(listedCn.game, "poe2");
    assert.equal(listedCn.realm, "cn");
    assert.equal(listedCn.count, bricksDoc.bricks.length);
    const listedKeys = new Set(listedCn.bricks.map((b) => b.key));
    for (const reqKey of [
      "no_regen",
      "minus_max_res",
      "stun_buildup",
      "abyss_invulnerable",
      "monster_crit",
      "armor_break",
      "cooldown_recovery",
      "temporal_chains",
      "enfeeble",
      "vulnerability",
      "burning_ground",
      "chilled_ground",
      "shocked_ground",
    ]) {
      assert.ok(listedKeys.has(reqKey), `Missing waystone brick '${reqKey}'`);
    }

    // Alias & case-insensitive resolution checks (CN/TW/EN + localized substring fallback).
    assert.equal(resolveWaystoneBrickKey("最大抗性", bricksDoc), "minus_max_res");
    assert.equal(resolveWaystoneBrickKey("无法回复", bricksDoc), "no_regen");
    assert.equal(resolveWaystoneBrickKey("无回复", bricksDoc), "no_regen");
    assert.equal(resolveWaystoneBrickKey("不回复", bricksDoc), "no_regen");
    assert.equal(resolveWaystoneBrickKey("不回", bricksDoc), "no_regen");
    assert.equal(resolveWaystoneBrickKey("不能回复", bricksDoc), "no_regen");
    assert.equal(resolveWaystoneBrickKey("回复率", bricksDoc), "less_recovery");
    assert.equal(resolveWaystoneBrickKey("抗性穿透", bricksDoc), "ele_pen");
    assert.equal(resolveWaystoneBrickKey("元素要害", bricksDoc), "ele_weakness");
    assert.equal(resolveWaystoneBrickKey("异常状态门槛", bricksDoc), "ailment_threshold");
    assert.equal(resolveWaystoneBrickKey("怪物晕眩积累", bricksDoc), "stun_buildup");
    assert.equal(resolveWaystoneBrickKey("stun", bricksDoc), "stun_buildup");
    assert.equal(resolveWaystoneBrickKey("深渊无伤", bricksDoc), "abyss_invulnerable");
    assert.equal(resolveWaystoneBrickKey("abyss", bricksDoc), "abyss_invulnerable");
    assert.equal(resolveWaystoneBrickKey("MINUS_MAX_RES", bricksDoc), "minus_max_res");
    assert.equal(resolveWaystoneBrickKey("粉碎护甲", bricksDoc), "armor_break");
    assert.equal(resolveWaystoneBrickKey("totally_unknown_brick_xyz", bricksDoc), null);

    // Compile Chinese GT-26 combo and confirm "!..." syntax, 0 decoy collisions, <=50 runes.
    const cnRes = compileWaystoneRegex({
      bricksDoc,
      realm: "cn",
      avoidKeys: ["最大抗性", "无法回复", "怪物晕眩积累", "深渊无伤"],
    });
    assert.equal(cnRes.ok, true);
    if (cnRes.ok) {
      assert.ok(cnRes.value.regex.startsWith('"!'));
      assert.ok(cnRes.value.charCount <= MAX_REGEX_CHARS);
      assert.deepEqual(cnRes.value.avoid, [
        "minus_max_res",
        "no_regen",
        "stun_buildup",
        "abyss_invulnerable",
      ]);
      assert.equal(cnRes.value.coveredTargets.length, 4);
      assert.equal(cnRes.value.omittedTargets.length, 0);
    }

    // Confirm "无回复" & "不回复" compile directly to no_regen with "!..." quote syntax preserved.
    for (const alias of ["无回复", "不回复"] as const) {
      const aliasRes = compileWaystoneRegex({
        bricksDoc,
        realm: "cn",
        avoidKeys: [alias],
      });
      assert.equal(aliasRes.ok, true, `Expected '${alias}' to compile for cn realm`);
      if (aliasRes.ok) {
        assert.deepEqual(aliasRes.value.avoid, ["no_regen"]);
        assert.ok(aliasRes.value.regex.startsWith('"!'));
        assert.ok(aliasRes.value.charCount <= MAX_REGEX_CHARS);
      }
    }

    // Every single brick in the expanded catalog must compile individually across all 3 realms!
    for (const realm of ["intl", "tw", "cn"] as const) {
      for (const brick of bricksDoc.bricks) {
        const single = compileWaystoneRegex({
          bricksDoc,
          realm,
          avoidKeys: [brick.key],
        });
        assert.equal(single.ok, true, `${realm}/${brick.key} failed to compile`);
        if (single.ok) {
          assert.equal(
            single.value.omittedTargets.length,
            0,
            `${realm}/${brick.key} had omitted targets (decoy collision?)`,
          );
          assert.ok(single.value.regex.startsWith('"!'));
          assert.ok(single.value.charCount <= MAX_REGEX_CHARS);
        }
      }
    }

    const unknownRes = compileWaystoneRegex({
      bricksDoc,
      realm: "cn",
      avoidKeys: ["totally_unknown_brick_xyz"],
    });
    assert.equal(unknownRes.ok, false);
    if (!unknownRes.ok) {
      assert.equal(unknownRes.error.code, "POE2-INVALID-ARGS");
      assert.ok(unknownRes.error.message.includes("--list"));
    }
  });

  it("auto-derives build-aware bricks for low overcap / Blood Magic / non-CI low Chaos", () => {
    const derived = deriveWaystoneBricksForBuild({
      overcapPct: 5,
      bloodMagic: true,
      chaosInoculation: false,
      chaosResist: 10,
      reliesOnArmour: true,
    });
    assert.ok(derived.includes("no_regen"));
    assert.ok(derived.includes("ele_weakness"));
    assert.ok(derived.includes("extra_chaos"));
    assert.ok(derived.includes("random_mods"));
    assert.ok(derived.includes("less_armour"));

    const ciDerived = deriveWaystoneBricksForBuild({
      overcapPct: 30,
      chaosInoculation: true,
      chaosResist: 0,
    });
    assert.equal(ciDerived.includes("extra_chaos"), false);
  });

  it("compiles tablet regex across all 9 strategies and all 3 realms within <=50 runes", () => {
    const intlDocs = loadMetaDocs(metaDir, "intl");
    for (const realm of ["intl", "tw", "cn"] as const) {
      const targetDocs = realm === "intl" ? intlDocs : loadMetaDocs(metaDir, realm);
      const bundle = resolveRealmMetaBundle(realm, targetDocs, intlDocs);
      assert.equal(bundle.ok, true);
      if (!bundle.ok) {
        continue;
      }
      for (const strategy of TABLET_STRATEGIES) {
        const res = compileTabletRegex({
          strategyRaw: strategy,
          realm,
          targetMeta: bundle.value.targetMeta,
          intlMeta: bundle.value.intlMeta,
        });
        assert.equal(res.ok, true, `tablet regex failed for ${realm}/${strategy}`);
        if (res.ok) {
          assert.ok(
            res.value.charCount <= MAX_REGEX_CHARS,
            `${realm}/${strategy} exceeded 50 runes: ${res.value.regex}`,
          );
          assert.ok(res.value.coveredTargets.length > 0);
        }
      }

      const fullCharge = compileTabletRegex({
        strategyRaw: "breach",
        realm,
        targetMeta: bundle.value.targetMeta,
        intlMeta: bundle.value.intlMeta,
        preset: "full_charge",
      });
      assert.equal(fullCharge.ok, true);
      if (fullCharge.ok) {
        assert.ok(fullCharge.value.charCount <= MAX_REGEX_CHARS);
      }

      const safeExcl = compileTabletRegex({
        strategyRaw: "safe",
        realm,
        targetMeta: bundle.value.targetMeta,
        intlMeta: bundle.value.intlMeta,
        preset: "safe_exclude",
      });
      assert.equal(safeExcl.ok, true);
      if (safeExcl.ok) {
        assert.ok(safeExcl.value.charCount <= MAX_REGEX_CHARS);
        assert.ok(safeExcl.value.regex.startsWith('"!'));
      }
    }
  });

  it("compiles 1.0 F2P starter vendor regex with --max-level & --currency within <=50 runes", () => {
    for (const realm of ["intl", "tw", "cn"] as const) {
      const res = compileStarterVendorRegex({
        realm,
        maxLevel: 45,
        currency: "exalted",
        wantedKeys: ["movement_speed", "max_life", "elemental_res"],
      });
      assert.equal(res.ok, true);
      if (res.ok) {
        assert.equal(res.value.mode, "vendor");
        assert.ok(res.value.charCount <= MAX_REGEX_CHARS);
        assert.equal(res.value.numericFilters.maxLevel, 45);
        assert.equal(res.value.numericFilters.currency, "exalted");
        assert.ok(res.value.numericFilters.maxLevelRegex !== null);
      }
    }
  });
});
