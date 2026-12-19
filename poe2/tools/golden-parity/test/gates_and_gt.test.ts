// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { runGtFixturesVerification } from "../src/gt_fixtures_runner.js";
import { loadOracleSnapshots, missingOracleSnapshotKeys } from "../src/oracle/snapshots.js";
import {
  createTempWorkDir,
  discoverRepoRoot,
  removeDirSafe,
  resolveCandidateTarget,
  resolveParityPaths,
} from "../src/oracle/targets.js";
import { runParityCli, runParitySuite } from "../src/run_parity.js";

function writeFixtureFile(root: string, relPosix: string, content: string): void {
  const full = path.join(root, ...relPosix.split("/"));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function buildSyntheticGtFixtureTree(rootDir: string): void {
  writeFixtureFile(
    rootDir,
    "clipboard/en/gear/rare-bow.txt",
    [
      "Item Class: Bow",
      "Rarity: Rare",
      "Rare Bow",
      "Warmonger Bow",
      "--------",
      "Item Level: 82",
      "--------",
      "144% increased Physical Damage",
      "15% increased Attack Speed",
      "",
    ].join("\n"),
  );
  writeFixtureFile(
    rootDir,
    "clipboard/cn/gear/rare-bow.txt",
    [
      "物 品 类 别: 弓",
      "稀 有 度: 稀有",
      "Rare Bow",
      "寻战之弓",
      "--------",
      "物品等级: 82",
      "--------",
      "物理伤害提高 144%",
      "攻击速度提高 15%",
      "",
    ].join("\n"),
  );
  writeFixtureFile(
    rootDir,
    "clipboard/tw/gear/rare-bow.txt",
    [
      "物 品 類 別: 弓",
      "稀 有 度: 稀有",
      "Rare Bow",
      "好戰者之弓",
      "--------",
      "物品等級: 82",
      "--------",
      "增加 144% 物理傷害",
      "增加 15% 攻擊速度",
      "",
    ].join("\n"),
  );

  writeFixtureFile(
    rootDir,
    "clipboard/en/tablet/ritual-tablet.txt",
    [
      "Item Class: Tablet",
      "Rarity: Rare",
      "Ritual Tablet",
      "Ritual Tablet",
      "--------",
      "Item Level: 82",
      "--------",
      "Map contains 2 additional Rare Chests",
      "",
    ].join("\n"),
  );
  writeFixtureFile(
    rootDir,
    "clipboard/cn/tablet/ritual-tablet.txt",
    [
      "物 品 类 别: 碑牌",
      "稀 有 度: 稀有",
      "Ritual Tablet",
      "驱灵仪式石板",
      "--------",
      "物品等级: 82",
      "--------",
      "地图包含 2 个额外的稀有宝箱",
      "",
    ].join("\n"),
  );
  writeFixtureFile(
    rootDir,
    "clipboard/tw/tablet/ritual-tablet.txt",
    [
      "物 品 類 別: 碑牌",
      "稀 有 度: 稀有",
      "Ritual Tablet",
      "祭祀碑牌",
      "--------",
      "物品等級: 82",
      "--------",
      "地圖內含有額外的2個稀有箱子",
      "",
    ].join("\n"),
  );

  writeFixtureFile(
    rootDir,
    "clipboard/negative/poe1-contaminated.txt",
    "Rarity: RARE\nSol Breath\nViridian Jewel\n--------\nItem Level: 84\n--------\n+12% to Fire Resistance\n",
  );
  writeFixtureFile(
    rootDir,
    "clipboard/negative/stale-expert-base.txt",
    "Rarity: RARE\nDoom Shell\nExpert Hexer's Robe\n--------\nItem Level: 82\n--------\n120% increased Energy Shield\n",
  );
  writeFixtureFile(
    rootDir,
    "clipboard/negative/double-crafted-cn.txt",
    "稀 有 度: 稀有\n虚空魔杖\nAttuned Wand\n--------\n物品等级: 82\n--------\n+3 to Level of all Spell Skills (crafted)\n30% increased Spell Damage (crafted)\n",
  );

  writeFixtureFile(
    rootDir,
    "tablet-l10n.json",
    JSON.stringify({
      bases: {
        "Irradiated Tablet": { cn: "能量辐照石板", tw: "輻照碑牌" },
        "Breach Tablet": { cn: "裂隙石板", tw: "裂痕碑牌" },
        "Ritual Tablet": { cn: "驱灵仪式石板", tw: "祭祀碑牌" },
        "Delirium Tablet": { cn: "惊悸迷雾石板", tw: "譫妄碑牌" },
        "Expedition Tablet": { cn: "先祖秘藏石板", tw: "探險碑牌" },
        "Abyss Tablet": { cn: "深渊石板", tw: "深淵碑牌" },
        "Overseer Tablet": { cn: "霸主石板", tw: "總督碑牌" },
        "Temple Tablet": { cn: "神庙石板", tw: "神廟碑牌" },
      },
    }),
  );
  writeFixtureFile(
    rootDir,
    "tablet-uniques.json",
    JSON.stringify({
      one_use: [
        "Mastered Domain",
        "The Grand Project",
        "Visions of Paradise",
        "Unforeseen Consequences",
      ],
    }),
  );
}

describe("golden-parity live Gates 1-3, Workloads S1-S4, #34-B1~B6, and GT fixtures runner", () => {
  it("runs --suite gates end-to-end against built apps/cli with zero failures", async () => {
    const repoRoot = discoverRepoRoot();
    const paths = resolveParityPaths(repoRoot);
    const candidate = resolveCandidateTarget(paths);

    const report = await runParitySuite("gates", { repoRoot });
    assert.equal(
      report.ok,
      true,
      JSON.stringify(
        report.checks.filter((c) => !c.passed),
        null,
        2,
      ),
    );
    assert.equal(report.failedCount, 0);

    if (candidate.ready) {
      const byName = new Map(report.checks.map((c) => [c.name, c]));
      assert.equal(byName.get("gate1.version_and_about")?.passed, true);
      assert.equal(byName.get("gate1.fields_projection")?.passed, true);
      assert.equal(byName.get("gate1.cross_game_xml_block")?.passed, true);
      assert.equal(byName.get("gate2.tablet_inspect_manifest")?.passed, true);
      assert.equal(byName.get("gate2.tablet_plan_securable_and_1use_uniques")?.passed, true);
      assert.equal(byName.get("gate2.tablet_plan_scenario_c_amplifiers")?.passed, true);
      assert.equal(byName.get("gate2.tablet_plan_drifted_1_0_breaker")?.passed, true);
      assert.equal(byName.get("gate2.cn_401_l0_fallback_zero_leak")?.passed, true);
      assert.equal(byName.get("gate3.tablet_regex_tri_realm")?.passed, true);
      assert.equal(byName.get("gate3.waystone_regex_tri_realm")?.passed, true);
      assert.equal(byName.get("gate3.waystone_regex_chinese_aliases")?.passed, true);
      assert.equal(byName.get("workloads.s1_craft_inspect_and_plan")?.passed, true);
      assert.equal(byName.get("workloads.s2_relic_plan_exact_965")?.passed, true);
      assert.equal(byName.get("workloads.s4_tg_ts1_inline_too_large_zero_echo")?.passed, true);
      assert.equal(byName.get("workloads.s4_tg_ts2_proxy_redaction_no_crash")?.passed, true);
      assert.equal(byName.get("workloads.s4_forbidden_flags_rejected")?.passed, true);
      assert.equal(byName.get("workloads.s4_tg_ts5_setup_4_skill_paths")?.passed, true);
      assert.equal(byName.get("empirical_34.b1_cn_numeric_tiers")?.passed, true);
      assert.equal(byName.get("empirical_34.b2_tencent_prefix_norm")?.passed, true);
      assert.equal(byName.get("empirical_34.b6_cn_tw_tablet_bases")?.passed, true);
      assert.equal(byName.get("empirical_34.b3_stale_expert_base_warning")?.passed, true);
      assert.equal(byName.get("empirical_34.b5_tablet_relic_boundary_disclosure")?.passed, true);
    }
  });

  it("verifies external --gt-fixtures-dir batch runner on a synthetic trilingual fixture tree", async () => {
    const repoRoot = discoverRepoRoot();
    const paths = resolveParityPaths(repoRoot);
    const candidate = resolveCandidateTarget(paths);
    const tmpGtDir = createTempWorkDir("pob2-synth-gt-");

    try {
      buildSyntheticGtFixtureTree(tmpGtDir);
      const res = await runGtFixturesVerification(paths, tmpGtDir);
      for (const check of res.checks) {
        assert.equal(check.passed, true, `${check.name}: ${check.detail}`);
      }
      if (candidate.ready) {
        assert.ok(res.summary !== undefined);
        assert.equal(res.summary.totalFiles, 9);
        assert.equal(res.summary.unhandledCrashes, 0);
        assert.equal(res.summary.cnOfficialTabletsOk, 1);
        assert.equal(res.summary.twOfficialTabletsOk, 1);
        assert.equal(res.summary.trilingualGroupsTotal, 2);
        assert.equal(res.summary.trilingualGroupsConsistent, 2);
      }

      const cliRc = await runParityCli([
        "--suite",
        "gt",
        "--root",
        repoRoot,
        "--gt-fixtures-dir",
        tmpGtDir,
      ]);
      assert.equal(cliRc, 0);
    } finally {
      removeDirSafe(tmpGtDir);
    }
  });

  it("runs Python-free --suite smoke and --suite oracle against committed golden snapshots with zero skips", async () => {
    const repoRoot = discoverRepoRoot();
    const paths = resolveParityPaths(repoRoot);
    const candidate = resolveCandidateTarget(paths);

    const snapshots = loadOracleSnapshots(paths.oracleSnapshotsPath);
    assert.ok(snapshots !== null, "committed oracle_snapshots.json must load");
    assert.deepEqual(missingOracleSnapshotKeys(snapshots), []);
    assert.ok(
      snapshots.entries["oracle.about"]?.stdout.includes(
        "https://github.com/lifan-builds/poe2brain",
      ),
      "oracle.about snapshot must preserve upstream attribution URL",
    );

    const smokeReport = await runParitySuite("smoke", { repoRoot, env: {} });
    assert.equal(smokeReport.oracleReady, true);
    assert.equal(smokeReport.ok, true, JSON.stringify(smokeReport.checks, null, 2));
    assert.equal(smokeReport.failedCount, 0);
    if (candidate.ready) {
      assert.equal(smokeReport.skippedCount, 0);
      assert.equal(smokeReport.passedCount, 2);
    }

    const oracleReport = await runParitySuite("oracle", { repoRoot, env: {} });
    assert.equal(oracleReport.oracleReady, true);
    assert.equal(
      oracleReport.ok,
      true,
      JSON.stringify(
        oracleReport.checks.filter((c) => !c.passed),
        null,
        2,
      ),
    );
    assert.equal(oracleReport.failedCount, 0);
    if (candidate.ready) {
      assert.equal(oracleReport.skippedCount, 0);
      assert.equal(oracleReport.passedCount, 9);
    }
  });

  it("handles CLI flags cleanly (--help, invalid --suite, skipped --suite gt without env)", async () => {
    const repoRoot = discoverRepoRoot();
    assert.equal(await runParityCli(["--help"]), 0);
    assert.equal(await runParityCli(["--suite", "bogus"]), 1);
    const skippedGt = await runParitySuite("gt", { repoRoot, env: {} });
    assert.equal(skippedGt.ok, true);
    assert.equal(skippedGt.skippedCount, 1);
  });
});
