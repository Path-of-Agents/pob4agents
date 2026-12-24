// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { loadExistingCatalogState } from "../src/assets/soul_cores_metadata.js";
import { parseCliArgs, runRegenerateCli } from "../src/cli.js";
import {
  alignTrade2InstillsCnNames,
  applyCnTrade2L10nRefresh,
  loadRawDualSourceTrade2Dir,
  runRegeneratePipeline,
  type Trade2StatsDoc,
} from "../src/index.js";

const DEFAULT_META_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "assets",
  "data",
  "trade2_meta",
);

function writeGzJson(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8")));
}

function seedMinimalTree10Root(tmpRoot: string): {
  readonly poe2Root: string;
  readonly luaDataDir: string;
} {
  const poe2Root = path.join(tmpRoot, "PoE2");
  const luaDataDir = path.join(poe2Root, "Data");
  fs.mkdirSync(path.join(poe2Root, "TreeData", "1_0"), { recursive: true });
  fs.mkdirSync(luaDataDir, { recursive: true });
  fs.writeFileSync(
    path.join(poe2Root, "TreeData", "1_0", "tree.json"),
    JSON.stringify({
      classes: [],
      jewelSlots: [],
      nodes: {
        "27417": {
          skill: 27417,
          name: "Explosives Expert",
          isNotable: true,
          recipe: ["Isolation", "Envy", "Envy"],
          stats: ["15% increased Area of Effect"],
        },
        "9609": {
          skill: 9609,
          name: "Prospero's Pact",
          isNotable: true,
          recipe: ["Disgust", "Disgust", "Guilt"],
          stats: ["Traps Triggered by breaking Stealth grant 10% of Maximum Life"],
        },
      },
    }),
    "utf8",
  );
  return { poe2Root, luaDataDir };
}

function makeCatalogJson(params: {
  readonly instills: ReadonlyArray<{
    readonly node_id: number;
    readonly name: string;
    readonly zh_cn: string;
    readonly recipe: readonly [string, string, string];
  }>;
  readonly soulCoreMap?: Readonly<Record<string, string>> | undefined;
}): Record<string, unknown> {
  return {
    version: "1.0.0",
    source: "test",
    runes: [],
    emotions: [],
    excluded_jewel_emotions: [],
    instills: params.instills.map((i) => ({ ...i, stats: [] })),
    gold_respec_prices: [],
    spirit_supports: [],
    ...(params.soulCoreMap !== undefined ? { soul_core_metadata_to_en: params.soulCoreMap } : {}),
  };
}

describe("instill CN identity guard, cross-directory catalog state, and rollback protection", () => {
  it("prevents unverified auto-loaded R1 pollution in overlay-free regenerate, prioritizes zhPassive, allows explicit trusted migration, and stays 0-diff on repeat", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-instill-guard-regen-"));
    try {
      const { poe2Root, luaDataDir } = seedMinimalTree10Root(tmpRoot);
      const outDir = path.join(tmpRoot, "out");
      fs.mkdirSync(outDir, { recursive: true });

      // (a) Auto-loaded R1 poisoned outDir without trade2CnDir must NOT write stale CN onto 27417
      writeGzJson(
        path.join(outDir, "rune_instill_catalog.json.gz"),
        makeCatalogJson({
          instills: [
            {
              node_id: 27417,
              name: "Explosives Expert",
              zh_cn: "普洛斯彼罗契约",
              recipe: ["Isolation", "Envy", "Envy"],
            },
            {
              node_id: 9609,
              name: "Prospero's Pact",
              zh_cn: "",
              recipe: ["Disgust", "Disgust", "Guilt"],
            },
          ],
        }),
      );
      const resPoison = runRegeneratePipeline({
        metaDir: DEFAULT_META_DIR,
        luaDataDir,
        poe2RootDir: poe2Root,
        outDir,
        profile: "engine-only",
        emitSsot: false,
      });
      assert.equal(resPoison.ok, true);
      const poisonInstills = resPoison.ssotArtifacts.runeInstillCatalog.instills;
      assert.equal(poisonInstills.find((i) => i.node_id === 27417)?.zh_cn, "");
      assert.equal(poisonInstills.find((i) => i.node_id === 9609)?.zh_cn, "");

      // (b) Trusted zhPassive takes precedence over previousInstills even when trusted history exists
      const zhDir = path.join(tmpRoot, "zh");
      fs.mkdirSync(path.join(zhDir, "zh-rCN"), { recursive: true });
      fs.writeFileSync(
        path.join(zhDir, "zh-rCN", "passives.json"),
        JSON.stringify({ "Explosives Expert": "爆破专家", "Prospero's Pact": "普洛斯彼罗契约" }),
        "utf8",
      );
      const resZhPassive = runRegeneratePipeline({
        metaDir: DEFAULT_META_DIR,
        luaDataDir,
        poe2RootDir: poe2Root,
        zhDir,
        outDir,
        profile: "engine-only",
        emitSsot: false,
        previousInstills: [
          { nodeId: 27417, name: "Explosives Expert", zhCn: "陈旧错译" },
          { nodeId: 9609, name: "Prospero's Pact", zhCn: "旧契约译名" },
        ],
        previousInstillsTrusted: true,
      });
      assert.equal(resZhPassive.ok, true);
      assert.equal(
        resZhPassive.ssotArtifacts.runeInstillCatalog.instills.find((i) => i.node_id === 27417)
          ?.zh_cn,
        "爆破专家",
      );
      assert.equal(
        resZhPassive.ssotArtifacts.runeInstillCatalog.instills.find((i) => i.node_id === 9609)
          ?.zh_cn,
        "普洛斯彼罗契约",
      );

      // (c) Explicit trusted clean history migrates 9609 -> 普洛斯彼罗契约 while keeping 27417 empty
      // (d) Consecutive regenerate runs with emitSsot are byte-for-byte 0-diff idempotent
      const trustedOutDir = path.join(tmpRoot, "trusted-out");
      const trustedPrev = [
        { nodeId: 27417, name: "Prospero's Pact", zhCn: "普洛斯彼罗契约" },
      ] as const;
      const run1 = runRegeneratePipeline({
        metaDir: DEFAULT_META_DIR,
        luaDataDir,
        poe2RootDir: poe2Root,
        outDir: trustedOutDir,
        profile: "engine-only",
        emitSsot: true,
        previousInstills: trustedPrev,
        previousInstillsTrusted: true,
      });
      assert.equal(run1.ok, true);
      const run1Instills = run1.ssotArtifacts.runeInstillCatalog.instills;
      assert.equal(run1Instills.find((i) => i.node_id === 27417)?.zh_cn, "");
      assert.equal(run1Instills.find((i) => i.node_id === 9609)?.zh_cn, "普洛斯彼罗契约");
      const bytes1 = fs.readFileSync(path.join(trustedOutDir, "rune_instill_catalog.json.gz"));

      const run2 = runRegeneratePipeline({
        metaDir: DEFAULT_META_DIR,
        luaDataDir,
        poe2RootDir: poe2Root,
        outDir: trustedOutDir,
        profile: "engine-only",
        emitSsot: true,
        previousInstills: trustedPrev,
        previousInstillsTrusted: true,
      });
      assert.equal(run2.ok, true);
      const bytes2 = fs.readFileSync(path.join(trustedOutDir, "rune_instill_catalog.json.gz"));
      assert.equal(Buffer.compare(bytes1, bytes2), 0);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("loads previousInstills and soulCoreMetadataToEn independently across custom outDir and default SSOT dir without cross-source leakage", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dual-dir-catalog-state-"));
    try {
      const customOutDir = path.join(tmpRoot, "custom-out");
      const defaultDataDir = path.join(tmpRoot, "default-data");

      // Custom outDir has instills only (empty soul_core_metadata_to_en)
      writeGzJson(
        path.join(customOutDir, "rune_instill_catalog.json.gz"),
        makeCatalogJson({
          instills: [
            {
              node_id: 9609,
              name: "Prospero's Pact",
              zh_cn: "普洛斯彼罗契约",
              recipe: ["Disgust", "Disgust", "Guilt"],
            },
          ],
          soulCoreMap: {},
        }),
      );
      // Default data dir has distinct instills AND full soul_core_metadata_to_en
      writeGzJson(
        path.join(defaultDataDir, "rune_instill_catalog.json.gz"),
        makeCatalogJson({
          instills: [
            {
              node_id: 99999,
              name: "Default Only Notable",
              zh_cn: "默认目录大点",
              recipe: ["A", "B", "C"],
            },
          ],
          soulCoreMap: {
            "Metadata/Items/SoulCores/IdolBat": "Bat Idol",
          },
        }),
      );

      const state = loadExistingCatalogState(customOutDir, defaultDataDir);
      assert.deepEqual(state.previousInstills, [
        { nodeId: 9609, name: "Prospero's Pact", zhCn: "普洛斯彼罗契约" },
      ]);
      assert.deepEqual(state.soulCoreMetadataToEn, {
        "Metadata/Items/SoulCores/IdolBat": "Bat Idol",
      });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("blocks CN snapshot rollback onto verified independent translations (S7) while allowing legitimate official CN homonyms", () => {
    const syncedIntl: Trade2StatsDoc = {
      result: [
        {
          id: "enchant",
          label: "Enchant",
          entries: [
            {
              id: "enchant.stat_2954116742|27417",
              text: "Allocates Explosives Expert",
              type: "enchant",
            },
            {
              id: "enchant.stat_2954116742|9609",
              text: "Allocates Prospero's Pact",
              type: "enchant",
            },
            { id: "enchant.stat_2954116742|64525", text: "Allocates Easy Target", type: "enchant" },
            {
              id: "enchant.stat_2954116742|12906",
              text: "Allocates Sitting Duck",
              type: "enchant",
            },
          ],
        },
      ],
    };
    const rolledBackCn: Trade2StatsDoc = {
      result: [
        {
          id: "enchant",
          label: "附魔",
          entries: [
            // S7 rollback: CN erroneously reverts 27417 to 普洛斯彼罗契约 while keeping 9609
            { id: "enchant.stat_2954116742|27417", text: "配置 普洛斯彼罗契约", type: "enchant" },
            { id: "enchant.stat_2954116742|9609", text: "配置 普洛斯彼罗契约", type: "enchant" },
            // Legitimate official CN homonym shared by Easy Target & Sitting Duck
            { id: "enchant.stat_2954116742|64525", text: "配置 活靶子", type: "enchant" },
            { id: "enchant.stat_2954116742|12906", text: "配置 活靶子", type: "enchant" },
          ],
        },
      ],
    };

    const aligned = alignTrade2InstillsCnNames(
      rolledBackCn,
      [
        { nodeId: 27417, name: "Explosives Expert" },
        { nodeId: 9609, name: "Prospero's Pact" },
        { nodeId: 64525, name: "Easy Target" },
        { nodeId: 12906, name: "Sitting Duck" },
      ],
      {
        intlStats: syncedIntl,
        previousInstills: [
          { nodeId: 27417, name: "Explosives Expert", zhCn: "爆破专家" },
          { nodeId: 9609, name: "Prospero's Pact", zhCn: "普洛斯彼罗契约" },
          { nodeId: 64525, name: "Easy Target", zhCn: "活靶子" },
          { nodeId: 12906, name: "Sitting Duck", zhCn: "活靶子" },
        ],
      },
    );

    assert.equal(aligned.nodeIdToCn.get(27417), "爆破专家");
    assert.equal(aligned.nodeIdToCn.get(9609), "普洛斯彼罗契约");
    assert.equal(aligned.rejectedStaleCnByNodeId.get(27417), "普洛斯彼罗契约");
    assert.equal(aligned.invalidatedNodeIds.has(27417), false);
    assert.equal(aligned.nodeIdToCn.get(64525), "活靶子");
    assert.equal(aligned.nodeIdToCn.get(12906), "活靶子");

    // End-to-end production applyCnTrade2L10nRefresh on S7 rollback keeps both independent names intact
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-s7-rollback-refresh-"));
    try {
      const assetsDir = path.join(tmpRoot, "assets");
      const dataDir = path.join(assetsDir, "data");
      const rawDir = path.join(tmpRoot, "raw");
      fs.mkdirSync(dataDir, { recursive: true });
      fs.mkdirSync(rawDir, { recursive: true });
      writeGzJson(path.join(dataDir, "poe2_craft_l10n.json.gz"), {
        version: "1.0.0",
        source: "test",
        base_to_slug: {},
        zh_to_base: {},
        zh_stat_templates: {},
      });
      writeGzJson(
        path.join(dataDir, "rune_instill_catalog.json.gz"),
        makeCatalogJson({
          instills: [
            {
              node_id: 27417,
              name: "Explosives Expert",
              zh_cn: "爆破专家",
              recipe: ["Isolation", "Envy", "Envy"],
            },
            {
              node_id: 9609,
              name: "Prospero's Pact",
              zh_cn: "普洛斯彼罗契约",
              recipe: ["Disgust", "Disgust", "Guilt"],
            },
            {
              node_id: 64525,
              name: "Easy Target",
              zh_cn: "活靶子",
              recipe: ["A", "B", "C"],
            },
            {
              node_id: 12906,
              name: "Sitting Duck",
              zh_cn: "活靶子",
              recipe: ["D", "E", "F"],
            },
          ],
        }),
      );
      writeGzJson(path.join(dataDir, "wegame_runes_gems.json.gz"), {
        version: "1.0.0",
        source: "test",
        bases: [],
        runes: [],
        gems: [],
      });
      writeGzJson(path.join(dataDir, "wegame_cn_stat_patch.json.gz"), {
        schema_version: 1,
        patch: "1.0.0",
        source: "test",
        max_placeholders: 1,
        stat_count: 0,
        multiline_count: 0,
        rejected_multi_hash_count: 0,
        templates: {},
        zh_to_unique: {},
      });
      fs.writeFileSync(
        path.join(assetsDir, "manifest.json"),
        JSON.stringify({
          schemaVersion: 1,
          game: "poe2",
          counts: { lua: 0, data: 0, total: 0 },
          files: [],
        }),
        "utf8",
      );

      const empty = { result: [] };
      fs.writeFileSync(path.join(rawDir, "intl_leagues.json"), JSON.stringify(empty), "utf8");
      fs.writeFileSync(path.join(rawDir, "cn_leagues.json"), JSON.stringify(empty), "utf8");
      fs.writeFileSync(path.join(rawDir, "intl_static.json"), JSON.stringify(empty), "utf8");
      fs.writeFileSync(path.join(rawDir, "cn_static.json"), JSON.stringify(empty), "utf8");
      fs.writeFileSync(path.join(rawDir, "intl_items.json"), JSON.stringify(empty), "utf8");
      fs.writeFileSync(path.join(rawDir, "cn_items.json"), JSON.stringify(empty), "utf8");
      fs.writeFileSync(path.join(rawDir, "intl_stats.json"), JSON.stringify(syncedIntl), "utf8");
      fs.writeFileSync(path.join(rawDir, "cn_stats.json"), JSON.stringify(rolledBackCn), "utf8");

      applyCnTrade2L10nRefresh({
        docs: loadRawDualSourceTrade2Dir(rawDir),
        assetsDataDir: dataDir,
        write: true,
      });
      const outCatalog: unknown = JSON.parse(
        zlib
          .gunzipSync(fs.readFileSync(path.join(dataDir, "rune_instill_catalog.json.gz")))
          .toString("utf8"),
      );
      assert.ok(typeof outCatalog === "object" && outCatalog !== null);
      const outInstills: unknown = Reflect.get(outCatalog, "instills");
      assert.ok(Array.isArray(outInstills));
      assert.equal(outInstills.find((i) => i.node_id === 27417)?.zh_cn, "爆破专家");
      assert.equal(outInstills.find((i) => i.node_id === 9609)?.zh_cn, "普洛斯彼罗契约");
      assert.equal(outInstills.find((i) => i.node_id === 64525)?.zh_cn, "活靶子");
      assert.equal(outInstills.find((i) => i.node_id === 12906)?.zh_cn, "活靶子");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("exposes --previous-instills-trusted through real CLI parsing and execution without changing default conservative behavior", () => {
    const defaultParsed = parseCliArgs(["--profile", "engine-only", "--offline"]);
    assert.equal(defaultParsed.options.previousInstillsTrusted, undefined);

    const trustedParsed = parseCliArgs([
      "--profile",
      "engine-only",
      "--offline",
      "--previous-instills-trusted",
    ]);
    assert.equal(trustedParsed.options.previousInstillsTrusted, true);

    const readOutInstills = (dir: string): ReadonlyArray<{ node_id: number; zh_cn: string }> => {
      const parsed: unknown = JSON.parse(
        zlib
          .gunzipSync(fs.readFileSync(path.join(dir, "rune_instill_catalog.json.gz")))
          .toString("utf8"),
      );
      assert.ok(typeof parsed === "object" && parsed !== null);
      const rows: unknown = Reflect.get(parsed, "instills");
      assert.ok(Array.isArray(rows));
      return rows.map((row) => {
        assert.ok(typeof row === "object" && row !== null);
        const nodeId: unknown = Reflect.get(row, "node_id");
        const zhCn: unknown = Reflect.get(row, "zh_cn");
        assert.equal(typeof nodeId, "number");
        assert.equal(typeof zhCn, "string");
        return { node_id: Number(nodeId), zh_cn: String(zhCn) };
      });
    };

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-prev-trusted-"));
    try {
      const { poe2Root, luaDataDir } = seedMinimalTree10Root(tmpRoot);
      const baseArgs = (dir: string): string[] => [
        "--profile",
        "engine-only",
        "--offline",
        "--meta-dir",
        DEFAULT_META_DIR,
        "--lua-dir",
        luaDataDir,
        "--pob2-dir",
        poe2Root,
        "--out-dir",
        dir,
        "--emit-ssot",
        "--json",
      ];

      // (a) Poisoned catalog without --previous-instills-trusted: refuses stale CN writeback
      const outPoison = path.join(tmpRoot, "out-poison");
      writeGzJson(
        path.join(outPoison, "rune_instill_catalog.json.gz"),
        makeCatalogJson({
          instills: [
            {
              node_id: 27417,
              name: "Explosives Expert",
              zh_cn: "普洛斯彼罗契约",
              recipe: ["Isolation", "Envy", "Envy"],
            },
            {
              node_id: 9609,
              name: "Prospero's Pact",
              zh_cn: "",
              recipe: ["Disgust", "Disgust", "Guilt"],
            },
          ],
        }),
      );
      assert.equal(runRegenerateCli(baseArgs(outPoison)), 0);
      const poisonRows = readOutInstills(outPoison);
      assert.equal(poisonRows.find((r) => r.node_id === 27417)?.zh_cn, "");
      assert.equal(poisonRows.find((r) => r.node_id === 9609)?.zh_cn, "");

      // (b) Clean catalog without --previous-instills-trusted: stays conservative (no auto-trust)
      const outCleanDefault = path.join(tmpRoot, "out-clean-default");
      writeGzJson(
        path.join(outCleanDefault, "rune_instill_catalog.json.gz"),
        makeCatalogJson({
          instills: [
            {
              node_id: 27417,
              name: "Prospero's Pact",
              zh_cn: "普洛斯彼罗契约",
              recipe: ["Disgust", "Disgust", "Guilt"],
            },
          ],
        }),
      );
      assert.equal(runRegenerateCli(baseArgs(outCleanDefault)), 0);
      const cleanDefaultRows = readOutInstills(outCleanDefault);
      assert.equal(cleanDefaultRows.find((r) => r.node_id === 27417)?.zh_cn, "");
      assert.equal(cleanDefaultRows.find((r) => r.node_id === 9609)?.zh_cn, "");

      // (c) Clean catalog with explicit --previous-instills-trusted: migrates 9609 by English name
      const outCleanTrusted = path.join(tmpRoot, "out-clean-trusted");
      writeGzJson(
        path.join(outCleanTrusted, "rune_instill_catalog.json.gz"),
        makeCatalogJson({
          instills: [
            {
              node_id: 27417,
              name: "Prospero's Pact",
              zh_cn: "普洛斯彼罗契约",
              recipe: ["Disgust", "Disgust", "Guilt"],
            },
          ],
        }),
      );
      assert.equal(
        runRegenerateCli([...baseArgs(outCleanTrusted), "--previous-instills-trusted"]),
        0,
      );
      const cleanTrustedRows = readOutInstills(outCleanTrusted);
      assert.equal(cleanTrustedRows.find((r) => r.node_id === 27417)?.zh_cn, "");
      assert.equal(cleanTrustedRows.find((r) => r.node_id === 9609)?.zh_cn, "普洛斯彼罗契约");

      // (d) Even with --previous-instills-trusted, non-empty zhPassive strictly beats history
      const outZhPriority = path.join(tmpRoot, "out-zh-priority");
      const zhDir = path.join(tmpRoot, "zh");
      fs.mkdirSync(path.join(zhDir, "zh-rCN"), { recursive: true });
      fs.writeFileSync(
        path.join(zhDir, "zh-rCN", "passives.json"),
        JSON.stringify({ "Explosives Expert": "爆破专家", "Prospero's Pact": "普洛斯彼罗契约" }),
        "utf8",
      );
      writeGzJson(
        path.join(outZhPriority, "rune_instill_catalog.json.gz"),
        makeCatalogJson({
          instills: [
            {
              node_id: 27417,
              name: "Explosives Expert",
              zh_cn: "旧错译",
              recipe: ["Isolation", "Envy", "Envy"],
            },
            {
              node_id: 9609,
              name: "Prospero's Pact",
              zh_cn: "旧契约译名",
              recipe: ["Disgust", "Disgust", "Guilt"],
            },
          ],
        }),
      );
      assert.equal(
        runRegenerateCli([
          ...baseArgs(outZhPriority),
          "--zh-dir",
          zhDir,
          "--previous-instills-trusted",
        ]),
        0,
      );
      const zhPriorityRows = readOutInstills(outZhPriority);
      assert.equal(zhPriorityRows.find((r) => r.node_id === 27417)?.zh_cn, "爆破专家");
      assert.equal(zhPriorityRows.find((r) => r.node_id === 9609)?.zh_cn, "普洛斯彼罗契约");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("scopes --previous-instills-trusted strictly to overlay-free CLI runs so --trade2-cn-dir ignores it", () => {
    const readOutInstills = (dir: string): ReadonlyArray<{ node_id: number; zh_cn: string }> => {
      const parsed: unknown = JSON.parse(
        zlib
          .gunzipSync(fs.readFileSync(path.join(dir, "rune_instill_catalog.json.gz")))
          .toString("utf8"),
      );
      assert.ok(typeof parsed === "object" && parsed !== null);
      const rows: unknown = Reflect.get(parsed, "instills");
      assert.ok(Array.isArray(rows));
      return rows.map((row) => {
        assert.ok(typeof row === "object" && row !== null);
        const nodeId: unknown = Reflect.get(row, "node_id");
        const zhCn: unknown = Reflect.get(row, "zh_cn");
        assert.equal(typeof nodeId, "number");
        assert.equal(typeof zhCn, "string");
        return { node_id: Number(nodeId), zh_cn: String(zhCn) };
      });
    };

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-overlay-scope-"));
    try {
      const { poe2Root, luaDataDir } = seedMinimalTree10Root(tmpRoot);
      const trade2CnDir = path.join(tmpRoot, "trade2-cn");
      fs.mkdirSync(trade2CnDir, { recursive: true });
      const empty = { result: [] };
      fs.writeFileSync(path.join(trade2CnDir, "intl_static.json"), JSON.stringify(empty), "utf8");
      fs.writeFileSync(path.join(trade2CnDir, "cn_static.json"), JSON.stringify(empty), "utf8");
      fs.writeFileSync(path.join(trade2CnDir, "intl_items.json"), JSON.stringify(empty), "utf8");
      fs.writeFileSync(path.join(trade2CnDir, "cn_items.json"), JSON.stringify(empty), "utf8");
      // Valid Trade2 CN overlay omitting target node 27417
      fs.writeFileSync(
        path.join(trade2CnDir, "intl_stats.json"),
        JSON.stringify({
          result: [
            {
              id: "enchant",
              label: "Enchant",
              entries: [
                {
                  id: "enchant.stat_2954116742|60878",
                  text: "Allocates Lightning Storm",
                  type: "enchant",
                },
              ],
            },
          ],
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(trade2CnDir, "cn_stats.json"),
        JSON.stringify({
          result: [
            {
              id: "enchant",
              label: "附魔",
              entries: [
                {
                  id: "enchant.stat_2954116742|60878",
                  text: "配置 闪电风暴",
                  type: "enchant",
                },
              ],
            },
          ],
        }),
        "utf8",
      );

      const zhDir = path.join(tmpRoot, "zh");
      fs.mkdirSync(path.join(zhDir, "zh-rCN"), { recursive: true });
      fs.writeFileSync(
        path.join(zhDir, "zh-rCN", "passives.json"),
        JSON.stringify({ "Explosives Expert": "爆破专家" }),
        "utf8",
      );

      // Ambiguous historical entries leave 27417 absent from instillsCn.nodeIdToCn while
      // prevLookup(27417, "Explosives Expert") still resolves by node_id if trusted leaks.
      const seedAmbiguousHistory = (dir: string): void => {
        writeGzJson(
          path.join(dir, "rune_instill_catalog.json.gz"),
          makeCatalogJson({
            instills: [
              {
                node_id: 27417,
                name: "Explosives Expert",
                zh_cn: "旧历史译名甲",
                recipe: ["Isolation", "Envy", "Envy"],
              },
              {
                node_id: 88888,
                name: "Explosives Expert",
                zh_cn: "旧历史译名乙",
                recipe: ["Isolation", "Envy", "Envy"],
              },
            ],
          }),
        );
      };

      const overlayArgs = (dir: string, extra: readonly string[]): string[] => [
        "--profile",
        "engine-only",
        "--offline",
        "--meta-dir",
        DEFAULT_META_DIR,
        "--lua-dir",
        luaDataDir,
        "--pob2-dir",
        poe2Root,
        "--trade2-cn-dir",
        trade2CnDir,
        "--out-dir",
        dir,
        "--emit-ssot",
        "--json",
        ...extra,
      ];

      // With --zh-dir + --trade2-cn-dir: both default and --previous-instills-trusted return zhPassive
      const outWithZhDefault = path.join(tmpRoot, "out-zh-default");
      seedAmbiguousHistory(outWithZhDefault);
      assert.equal(runRegenerateCli(overlayArgs(outWithZhDefault, ["--zh-dir", zhDir])), 0);
      assert.equal(
        readOutInstills(outWithZhDefault).find((r) => r.node_id === 27417)?.zh_cn,
        "爆破专家",
      );

      const outWithZhTrusted = path.join(tmpRoot, "out-zh-trusted");
      seedAmbiguousHistory(outWithZhTrusted);
      assert.equal(
        runRegenerateCli(
          overlayArgs(outWithZhTrusted, ["--zh-dir", zhDir, "--previous-instills-trusted"]),
        ),
        0,
      );
      assert.equal(
        readOutInstills(outWithZhTrusted).find((r) => r.node_id === 27417)?.zh_cn,
        "爆破专家",
      );

      // Without --zh-dir: passing --previous-instills-trusted under --trade2-cn-dir must NOT recover unverified history
      const outNoZhTrusted = path.join(tmpRoot, "out-no-zh-trusted");
      seedAmbiguousHistory(outNoZhTrusted);
      assert.equal(
        runRegenerateCli(overlayArgs(outNoZhTrusted, ["--previous-instills-trusted"])),
        0,
      );
      assert.equal(readOutInstills(outNoZhTrusted).find((r) => r.node_id === 27417)?.zh_cn, "");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
