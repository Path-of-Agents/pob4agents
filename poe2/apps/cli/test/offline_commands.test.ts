// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import { type CliRunOptions, createDefaultCommandRegistry } from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema, TabletInspectOutputSchema } from "@pob4agents/schema";
import { type CliCapture, captureCli as captureCliWith } from "./support/cli.js";

const POE2_SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" />
  <Notes>^7Stage 2B test build notes line 1</Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101,102" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>`;

const POE1_SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" className="Witch" ascendClassName="Necromancer" />
</PathOfBuilding>`;

const CN_RITUAL_TABLET_TEXT = `物品类别: 先驱石板
稀有度: 魔法
驱灵仪式石板
--------
剩余使用次数: 7
--------
你的地图中的驱灵仪式祭坛有 18% 几率包含额外贡品
地图中的怪物群大小增加 12%
`;

const RARE_HELMET_TEXT = `Item Class: Helmets
Rarity: Rare
Blight Crown
Kamasan Tiara
--------
Energy Shield: 240
--------
Item Level: 82
--------
+82 to maximum Life
+38% to Fire Resistance
+34% to Cold Resistance
`;

function parseJsonUnknown(raw: string): unknown {
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed = parseJsonUnknown(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function captureCli(argv: readonly string[], options: CliRunOptions = {}): Promise<CliCapture> {
  return captureCliWith(argv, {
    env: { POB2_NO_CHANGELOG_NOTICE: "1", ...(options.env ?? {}) },
    ...options,
  });
}

describe("Stage 2B CLI Contract Matrix & Offline Commands", () => {
  it("verifies --help, help <cmd> [sub], and CliErrorEnvelope across EVERY registered leaf subcommand", async () => {
    const registry = createDefaultCommandRegistry();
    const visible = registry.list();
    assert.ok(visible.length >= 25, `Expected >=25 top-level commands, got ${visible.length}`);

    let leafCount = 0;
    for (const def of visible) {
      const h1 = await captureCli(["help", def.name]);
      assert.equal(h1.code, 0, `help ${def.name} failed: ${h1.stderr}`);
      assert.ok(h1.stdout.includes(def.name));

      const h2 = await captureCli([def.name, "--help"]);
      assert.equal(h2.code, 0, `${def.name} --help failed: ${h2.stderr}`);

      if (def.subcommands !== undefined && def.subcommands.length > 0) {
        for (const sub of def.subcommands) {
          leafCount += 1;
          const hs = await captureCli(["help", def.name, sub.name]);
          assert.equal(hs.code, 0, `help ${def.name} ${sub.name} failed: ${hs.stderr}`);
          assert.ok(hs.stdout.includes(sub.name));

          const hs2 = await captureCli([def.name, sub.name, "--help"]);
          assert.equal(hs2.code, 0, `${def.name} ${sub.name} --help failed: ${hs2.stderr}`);

          const bad = await captureCli([def.name, sub.name, "--unknown-contract-flag", "--json"]);
          assert.equal(bad.code, 1, `${def.name} ${sub.name} unknown flag should exit 1`);
          const envl = CliErrorEnvelopeSchema.parse(parseJsonUnknown(bad.stdout));
          assert.equal(envl.ok, false);
          assert.equal(envl.game, "poe2");
        }
      } else {
        leafCount += 1;
        // Skip commands that legitimately accept arbitrary freeform positional args or ignore unknown flags
        if (def.name !== "help" && def.name !== "version" && def.name !== "about") {
          const bad = await captureCli([def.name, "--unknown-contract-flag", "--json"]);
          assert.equal(bad.code, 1, `${def.name} unknown flag should exit 1`);
          const envl = CliErrorEnvelopeSchema.parse(parseJsonUnknown(bad.stdout));
          assert.equal(envl.ok, false);
          assert.equal(envl.game, "poe2");
        }
      }
    }
    assert.ok(leafCount >= 65, `Expected >=65 leaf commands/subcommands, got ${leafCount}`);
  });

  it("executes daemon-free ground (<15ms warm) and full data encyclopedia subcommands (#40/#20/#34)", async () => {
    // Warm up ground index and exact query path once so V8 JIT compiles the hot path, then sample
    // 7 warm calls to guard against single-quantum (~15.6ms) Windows CI thread preemption
    const warm0 = await captureCli(["ground", "armour", "--limit", "5", "--json"]);
    assert.equal(warm0.code, 0, warm0.stdout);
    const warm0Obj = parseJsonObj(warm0.stdout);
    assert.equal(warm0Obj.ok, true);
    assert.equal(warm0Obj.game, "poe2");

    const warmZh = await captureCli(["ground", "驱灵仪式石板", "--limit", "5", "--json"]);
    assert.equal(warmZh.code, 0, warmZh.stdout);

    const samples: number[] = [];
    let g1 = warmZh;
    for (let i = 0; i < 7; i++) {
      const t0 = performance.now();
      g1 = await captureCli(["ground", "驱灵仪式石板", "--limit", "5", "--json"]);
      samples.push(performance.now() - t0);
      assert.equal(g1.code, 0, g1.stdout);
    }
    samples.sort((a, b) => a - b);
    const minMs = samples[0] ?? Number.POSITIVE_INFINITY;
    const medianMs = samples[3] ?? Number.POSITIVE_INFINITY;
    const formatted = samples.map((ms) => `${ms.toFixed(2)}ms`).join(", ");
    const rawSlack = process.env.POB2_TEST_PERF_SLACK;
    const parsedSlack = rawSlack !== undefined ? Number(rawSlack.trim()) : Number.NaN;
    const perfSlack = Number.isFinite(parsedSlack) && parsedSlack > 0 ? parsedSlack : 1;
    const minLimitMs = 15 * perfSlack;
    const medianLimitMs = 25 * perfSlack;
    assert.ok(
      minMs < minLimitMs,
      `Expected best warm ground <${minLimitMs}ms (POB2_TEST_PERF_SLACK=${perfSlack}), got ${minMs.toFixed(2)}ms (samples: [${formatted}])`,
    );
    assert.ok(
      medianMs < medianLimitMs,
      `Expected median warm ground <${medianLimitMs}ms (POB2_TEST_PERF_SLACK=${perfSlack}), got ${medianMs.toFixed(2)}ms (samples: [${formatted}])`,
    );
    const g1Obj = parseJsonObj(g1.stdout);
    assert.equal(g1Obj.ok, true);
    assert.ok(Array.isArray(g1Obj.cards));

    // #34-B3 stale Expert base warning in data base
    const baseRes = await captureCli(["data", "base", "Expert Hexer's Robe", "--json"]);
    assert.equal(baseRes.code, 0, baseRes.stdout);
    const baseObj = parseJsonObj(baseRes.stdout);
    assert.equal(baseObj.ok, true);
    assert.ok(
      JSON.stringify(baseObj).toLowerCase().includes("expert") ||
        JSON.stringify(baseObj).toLowerCase().includes("stale"),
    );

    // #20 data companion (619 Spectres/Beasts + R-05 disclosure)
    const compRes = await captureCli(["data", "companion", "--limit", "5", "--json"]);
    assert.equal(compRes.code, 0, compRes.stdout);
    const compObj = parseJsonObj(compRes.stdout);
    assert.equal(compObj.ok, true);
    assert.ok(Array.isArray(compObj.items));

    // data gem, unique, mod, rune, translate, tree
    for (const sub of [
      ["data", "gem", "Spark", "--limit", "3", "--json"],
      ["data", "unique", "Headhunter", "--limit", "3", "--json"],
      ["data", "mod", "Life", "--limit", "3", "--json"],
      ["data", "rune", "Iron", "--limit", "3", "--json"],
      ["data", "translate", "驱灵仪式石板", "--json"],
      ["data", "tree", "Chaos", "--limit", "3", "--json"],
    ]) {
      const res = await captureCli(sub);
      assert.equal(res.code, 0, `${sub.join(" ")} failed: ${res.stdout} ${res.stderr}`);
      const obj = parseJsonObj(res.stdout);
      assert.equal(obj.ok, true);
      assert.equal(obj.game, "poe2");
    }

    // Positional numeric node ID with --neighbors matches explicit --id 49363 --neighbors
    const [posTreeRes, flagTreeRes] = await Promise.all([
      captureCli(["data", "tree", "49363", "--neighbors", "--json"]),
      captureCli(["data", "tree", "--id", "49363", "--neighbors", "--json"]),
    ]);
    assert.equal(posTreeRes.code, 0, posTreeRes.stderr || posTreeRes.stdout);
    assert.equal(flagTreeRes.code, 0, flagTreeRes.stderr || flagTreeRes.stdout);
    const posTreeObj = parseJsonObj(posTreeRes.stdout);
    const flagTreeObj = parseJsonObj(flagTreeRes.stdout);
    assert.equal(posTreeObj.query, "49363");
    assert.equal(flagTreeObj.query, "");
    assert.equal(posTreeObj.count, 1);
    assert.equal(flagTreeObj.count, 1);
    assert.deepEqual(posTreeObj.items, flagTreeObj.items);
    assert.deepEqual(posTreeObj.warnings, flagTreeObj.warnings);
  });

  it("supports #32 zero-auth local Builds/*.xml listing/import and enforces #TG-TS1 & cross-game blocks", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-builds-"));
    try {
      const poe2Path = path.join(tmpDir, "Infernalist92.xml");
      const poe1Path = path.join(tmpDir, "Poe1Necro.xml");
      fs.writeFileSync(poe2Path, POE2_SAMPLE_XML, "utf8");
      fs.writeFileSync(poe1Path, POE1_SAMPLE_XML, "utf8");

      const listRes = await captureCli([
        "import",
        "--list-local",
        "--builds-dir",
        tmpDir,
        "--json",
      ]);
      assert.equal(listRes.code, 0, listRes.stdout);
      const listObj = parseJsonObj(listRes.stdout);
      assert.equal(listObj.ok, true);
      const builds = Array.isArray(listObj.builds) ? listObj.builds : [];
      assert.equal(builds.length, 1, "PoE1 XML must be skipped while PoE2 XML is indexed");
      assert.ok(JSON.stringify(builds[0]).includes("Infernalist92"));

      // Import by local name into code and summary formats
      const impCode = await captureCli([
        "import",
        "Infernalist92",
        "--builds-dir",
        tmpDir,
        "--format",
        "code",
        "--json",
      ]);
      assert.equal(impCode.code, 0, impCode.stdout);
      const impCodeObj = parseJsonObj(impCode.stdout);
      assert.equal(impCodeObj.ok, true);
      assert.equal(typeof impCodeObj.code, "string");
      assert.ok(String(impCodeObj.code).length > 20);

      // Import from share code directly
      const code = xmlToShareCode(POE2_SAMPLE_XML);
      const impSum = await captureCli(["import", code, "--format", "summary", "--json"]);
      assert.equal(impSum.code, 0, impSum.stdout);
      const impSumObj = parseJsonObj(impSum.stdout);
      assert.equal(impSumObj.ok, true);

      // PoE1 XML -> POE2-CROSS-GAME-BLOCK exit 1 (both import and daemon-free fast-fail load)
      for (const crossCmd of [
        ["import", "--file", poe1Path, "--json"],
        ["load", "--file", poe1Path, "--json"],
        ["load", "https://poedb.tw/us/Spark", "--json"],
      ]) {
        const crossRes = await captureCli(crossCmd, { runtimeDir: tmpDir });
        assert.equal(crossRes.code, 1, `${crossCmd.join(" ")} must exit 1`);
        const crossEnv = CliErrorEnvelopeSchema.parse(parseJsonUnknown(crossRes.stdout));
        assert.equal(crossEnv.errorKind, "CrossGameBlock");
        assert.equal(crossEnv.code, "POE2-CROSS-GAME-BLOCK");
      }

      // #TG-TS1 >4,096-char bare inline string -> POE2-INPUT-TOO-LARGE exit 1 ZERO echo
      const sentinel = "SECRET_INLINE_SENTINEL_XYZ_98765";
      const huge = `${sentinel}_${"A".repeat(4200)}`;
      for (const cmd of ["load", "import"]) {
        const res = await captureCli([cmd, huge, "--json"]);
        assert.equal(res.code, 1, `${cmd} huge inline must exit 1`);
        const envl = CliErrorEnvelopeSchema.parse(parseJsonUnknown(res.stdout));
        assert.equal(envl.code, "POE2-INPUT-TOO-LARGE");
        assert.ok(!res.stdout.includes(sentinel), "stdout must NEVER echo huge inline input");
        assert.ok(!res.stderr.includes(sentinel), "stderr must NEVER echo huge inline input");
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("auto-delegates item inspect on Tablet text to Tablet Inspector and supports item inspect/db", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-item-"));
    try {
      const tabFile = path.join(tmpDir, "cn_tablet.txt");
      const helmFile = path.join(tmpDir, "helm.txt");
      fs.writeFileSync(tabFile, CN_RITUAL_TABLET_TEXT, "utf8");
      fs.writeFileSync(helmFile, RARE_HELMET_TEXT, "utf8");

      const tabRes = await captureCli([
        "item",
        "inspect",
        "--file",
        tabFile,
        "--realm",
        "cn",
        "--json",
      ]);
      assert.equal(tabRes.code, 0, tabRes.stdout);
      const tabObj = parseJsonObj(tabRes.stdout);
      assert.equal(tabObj.delegatedTo, "tablet inspect");
      const validated = TabletInspectOutputSchema.parse(tabObj);
      assert.equal(validated.canonicalBase, "Ritual Tablet");
      assert.equal(validated.realm, "cn");
      assert.ok(validated.verdict.length > 0);

      const helmRes = await captureCli(["item", "inspect", "--file", helmFile, "--json"]);
      assert.equal(helmRes.code, 0, helmRes.stdout);
      const helmObj = parseJsonObj(helmRes.stdout);
      assert.equal(helmObj.ok, true);
      assert.equal(helmObj.game, "poe2");

      const dbRes = await captureCli([
        "item",
        "db",
        "--search",
        "Headhunter",
        "--offline-catalog",
        "--json",
      ]);
      assert.equal(dbRes.code, 0, dbRes.stdout);
      const dbObj = parseJsonObj(dbRes.stdout);
      assert.equal(dbObj.ok, true);
      assert.ok(Array.isArray(dbObj.results));

      // `item inspect --base <name> --ilvl <n>` must render the shared multi-line Markdown base summary
      // (matching `craft inspect --base`) and keep the JSON payload stable.
      const itemBaseMd = await captureCli([
        "item",
        "inspect",
        "--base",
        "Attuned Wand",
        "--ilvl",
        "82",
      ]);
      const craftBaseMd = await captureCli([
        "craft",
        "inspect",
        "--base",
        "Attuned Wand",
        "--ilvl",
        "82",
      ]);
      assert.equal(itemBaseMd.code, 0, itemBaseMd.stderr || itemBaseMd.stdout);
      assert.equal(craftBaseMd.code, 0, craftBaseMd.stderr || craftBaseMd.stdout);
      assert.equal(itemBaseMd.stdout, craftBaseMd.stdout);
      const mdLines = itemBaseMd.stdout.trim().split(/\r?\n/);
      assert.ok(
        mdLines.length >= 3,
        `Expected multi-line Markdown overview:\n${itemBaseMd.stdout}`,
      );
      assert.match(itemBaseMd.stdout, /Category:/);
      assert.match(itemBaseMd.stdout, /Slots:\s*\d+P\/\d+S/);
      assert.match(itemBaseMd.stdout, /Families:\s*\d+\s*\|\s*Total weight:\s*\d+/);

      const itemBaseJson = await captureCli([
        "item",
        "inspect",
        "--base",
        "Attuned Wand",
        "--ilvl",
        "82",
        "--json",
      ]);
      assert.equal(itemBaseJson.code, 0, itemBaseJson.stderr || itemBaseJson.stdout);
      const itemBaseObj = parseJsonObj(itemBaseJson.stdout);
      assert.equal(itemBaseObj.ok, true);
      assert.equal(itemBaseObj.mode, "base_pool");
      assert.equal(itemBaseObj.baseType, "Attuned Wand");
      assert.equal(itemBaseObj.ilvl, 82);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports craft M2/M3 (#23 buy-vs-craft, --compare-market, #18 for-slot) offline securable", async () => {
    const bvc = await captureCli([
      "craft",
      "buy-vs-craft",
      "--base",
      "Kamasan Tiara",
      "--ilvl",
      "82",
      "--want",
      "Life",
      "--sims",
      "40",
      "--offline",
      "--json",
    ]);
    assert.equal(bvc.code, 0, bvc.stdout);
    const bvcObj = parseJsonObj(bvc.stdout);
    assert.equal(bvcObj.ok, true);
    assert.ok(isRecord(bvcObj.comparison));
    assert.ok(isRecord(bvcObj.normalPlan));

    const planCmp = await captureCli([
      "craft",
      "plan",
      "--base",
      "Kamasan Tiara",
      "--ilvl",
      "82",
      "--want",
      "Life",
      "--sims",
      "40",
      "--compare-market",
      "--offline",
      "--json",
    ]);
    assert.equal(planCmp.code, 0, planCmp.stdout);
    const planObj = parseJsonObj(planCmp.stdout);
    assert.ok(isRecord(planObj.buyVsCraft));

    const forSlot = await captureCli([
      "craft",
      "for-slot",
      "--slot",
      "Helmet",
      "--budget",
      "120",
      "--candidates",
      JSON.stringify([
        { label: "Life Tiara", baseName: "Kamasan Tiara", ilvl: 82, targets: ["Life"] },
      ]),
      "--sims",
      "40",
      "--offline",
      "--json",
    ]);
    assert.equal(forSlot.code, 0, forSlot.stdout);
    const fsObj = parseJsonObj(forSlot.stdout);
    assert.equal(fsObj.ok, true);
    assert.equal(fsObj.slot, "Helmet");
    assert.ok(Array.isArray(fsObj.candidates) && fsObj.candidates.length === 1);

    const forSlotUnmeasured = await captureCli([
      "craft",
      "for-slot",
      "--slot",
      "Weapon 1",
      "--budget",
      "120",
      "--candidates",
      JSON.stringify([
        {
          label: "Unmeasured Wand",
          baseName: "Attuned Wand",
          ilvl: 82,
          targets: ["T2 Spell Damage"],
        },
      ]),
      "--sims",
      "40",
      "--offline",
    ]);
    assert.equal(forSlotUnmeasured.code, 0, forSlotUnmeasured.stdout);
    assert.match(forSlotUnmeasured.stdout, /#1 \[UNMEASURED\] Unmeasured Wand:/);
    assert.doesNotMatch(forSlotUnmeasured.stdout, /\[OVER\] Unmeasured Wand:/);
  });

  it("supports rune, instill, offline tree graph optimizers (#29/#30), trade L0, and #TG-TS3 POE2-NO-OP", async () => {
    const rList = await captureCli(["rune", "list", "--limit", "5", "--json"]);
    assert.equal(rList.code, 0, rList.stdout);
    const rListObj = parseJsonObj(rList.stdout);
    assert.ok(Array.isArray(rListObj.runes) && rListObj.runes.length > 0);
    const firstRune = isRecord(rListObj.runes[0]) ? String(rListObj.runes[0].name ?? "") : "";
    assert.ok(firstRune.length > 0);

    const rInsp = await captureCli(["rune", "inspect", firstRune, "--json"]);
    assert.equal(rInsp.code, 0, rInsp.stdout);

    const rRank = await captureCli([
      "rune",
      "rank",
      "--type",
      "Wand",
      "--offline-heuristic",
      "--json",
    ]);
    assert.equal(rRank.code, 0, rRank.stdout);
    const rRankObj = parseJsonObj(rRank.stdout);
    assert.equal(rRankObj.ok, true);

    const iLook = await captureCli(["instill", "lookup", "Life", "--json"]);
    assert.equal(iLook.code, 0, iLook.stdout);
    const iBridge = await captureCli(["instill", "bridge", "Greed", "--json"]);
    assert.equal(iBridge.code, 0, iBridge.stdout);
    const iRank = await captureCli(["instill", "rank", "--offline-heuristic", "--json"]);
    assert.equal(iRank.code, 0, iRank.stdout);

    // Offline tree graph optimizers
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-"));
    try {
      const graphFile = path.join(tmpDir, "graph.json");
      fs.writeFileSync(
        graphFile,
        JSON.stringify({
          nodes: [
            { id: 1, name: "Start", kind: "start", groupId: 1, stats: [], neighbors: [2, 3] },
            {
              id: 2,
              name: "Path A",
              kind: "small",
              groupId: 2,
              stats: ["+10% increased Spell Damage"],
              neighbors: [1, 4],
              metricGain: 2.0,
            },
            {
              id: 3,
              name: "Dead Leaf",
              kind: "small",
              groupId: 3,
              stats: ["+5 to Strength"],
              neighbors: [1],
              metricGain: 0.2,
            },
            {
              id: 4,
              name: "Big Notable",
              kind: "notable",
              groupId: 2,
              stats: ["+35% increased Spell Damage"],
              neighbors: [2],
              metricGain: 8.5,
            },
          ],
          allocatedIds: [1, 2, 3],
          candidates: [
            { nodeId: 4, preferredSet: 1, metricGain: 8.5, metricName: "CombinedDPS" },
            { nodeId: 3, preferredSet: 2, metricGain: 1.5, metricName: "CombinedDPS" },
          ],
        }),
        "utf8",
      );

      for (const cmd of [
        ["tree", "rank-wheels", "--graph-file", graphFile, "--json"],
        ["tree", "prune", "--graph-file", graphFile, "--json"],
        ["tree", "steiner", "--graph-file", graphFile, "--targets", "4", "--json"],
        ["tree", "weapon-set", "--graph-file", graphFile, "--json"],
      ]) {
        const res = await captureCli(cmd);
        assert.equal(res.code, 0, `${cmd.join(" ")} failed: ${res.stdout}`);
        const obj = parseJsonObj(res.stdout);
        assert.equal(obj.ok, true);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Trade L0 securable lock + forbidden flags
    const tLink = await captureCli([
      "trade",
      "link",
      "--slot",
      "Helmet",
      "--realm",
      "intl",
      "--offline",
      "--json",
    ]);
    assert.equal(tLink.code, 0, tLink.stdout);
    const tLinkObj = parseJsonObj(tLink.stdout);
    assert.equal(tLinkObj.ok, true);
    const qp = isRecord(tLinkObj.queryPayload) ? tLinkObj.queryPayload : {};
    const qInner = isRecord(qp.query) ? qp.query : {};
    const statusObj = isRecord(qInner.status) ? qInner.status : {};
    assert.equal(statusObj.option, "securable");

    for (const badTrade of [
      ["trade", "link", "--status", "online", "--json"],
      ["trade", "search", "--cookie", "POESESSID=abc", "--json"],
      ["trade", "price", "--poesessid", "abc123", "--json"],
    ]) {
      const res = await captureCli(badTrade);
      assert.equal(res.code, 1, `${badTrade.join(" ")} must exit 1`);
      CliErrorEnvelopeSchema.parse(parseJsonUnknown(res.stdout));
    }

    // #TG-TS3 POE2-NO-OP exit 1
    for (const noOpArgs of [
      ["what-if", "apply", "--spec", '{"ops":[]}', "--json"],
      ["what-if", "apply", "--variants", "[]", "--json"],
      ["what-if", "equip", "--json"],
      ["what-if", "tree", "--json"],
      ["what-if", "skill", "--json"],
      ["what-if", "skill", "--gem-group", "1", "--json"],
      ["what-if", "config", "--json"],
    ]) {
      const res = await captureCli(noOpArgs);
      assert.equal(res.code, 1, `${noOpArgs.join(" ")} must exit 1`);
      const envl = CliErrorEnvelopeSchema.parse(parseJsonUnknown(res.stdout));
      assert.equal(envl.code, "POE2-NO-OP");
    }
  });
});
