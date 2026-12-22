// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { AnalyzerWorker } from "@pob4agents/analyzer";
import { inspectItemText } from "@pob4agents/craft";
import { allHardFloorsMet, buildTreeGraph, MANIFOLD_MASTER_NODE_ID } from "@pob4agents/solvers";
import { loadCraftEngine, loadRuneInstillCatalog } from "../src/assets/data_loader.js";
import { formatItemsMarkdown } from "../src/cli/commands/builds/inspect_format.js";
import { statSnapshotFromBuildSummary } from "../src/cli/commands/builds/rebalance_xml.js";
import { formatAblationMarkdown, formatInspectMarkdown } from "../src/cli/commands/craft/format.js";
import { emitCommandOutput } from "../src/cli/output.js";
import type { CliCommandContext } from "../src/cli/types.js";
import { runLiveSpiritAudit } from "../src/daemon/handlers/rebalance_rune.js";
import { detectMainSkillDamageStyle } from "../src/daemon/handlers/spirit_live_helpers.js";
import { resolveBuildWeaponSetBudget } from "../src/daemon/handlers/tree_weapon_set_live.js";
import { captureCli } from "./support/cli.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(THIS_DIR, "../../../../assets");

describe("items --full/--include-raw and item inspect Markdown fidelity", () => {
  const craftEngine = loadCraftEngine({ assetsDir: ASSETS_DIR });

  it("renders raw lines including {enchant}, {rune}, Catalyst, Implicits, Runic Ward, and Twice Corrupted when full/includeRaw is set while preserving default summary", () => {
    const rawWeapon = [
      "Rarity: RARE",
      "Cataclysm Maul",
      "Expert Great Hammer",
      "Quality (Attack Modifiers): +20%",
      "Runic Ward: 140",
      "Sockets: S S",
      "Rune: Greater Iron Rune",
      "Implicits: 2",
      "{enchant}{rune}20% increased Physical Damage",
      "{enchant}Allocates Crushing Blow",
      "Adds 40 to 80 Physical Damage",
      "Twice Corrupted",
    ].join("\n");
    const payload = {
      slots: [{ name: "Weapon 1", selItemId: 1 }],
      items: [{ id: 1, name: "Cataclysm Maul", baseName: "Expert Great Hammer", raw: rawWeapon }],
      raw: rawWeapon,
    };

    const defaultMd = formatItemsMarkdown(payload, "Weapon 1", "en");
    assert.ok(defaultMd.includes("[Weapon 1] #1 Cataclysm Maul"));
    assert.equal(defaultMd.includes("{enchant}"), false);

    const fullMd = formatItemsMarkdown(payload, "Weapon 1", "en", { full: true });
    const rawMd = formatItemsMarkdown(payload, "Weapon 1", "en", { includeRaw: true });
    for (const md of [fullMd, rawMd]) {
      assert.ok(md.includes("{enchant}{rune}20% increased Physical Damage"), md);
      assert.ok(md.includes("{enchant}Allocates Crushing Blow"), md);
      assert.ok(md.includes("Quality (Attack Modifiers): +20%"), md);
      assert.ok(md.includes("Implicits: 2"), md);
      assert.ok(md.includes("Runic Ward: 140"), md);
      assert.ok(md.includes("Twice Corrupted"), md);
    }
  });

  it("preserves Catalyst, Implicits/{enchant}/{rune}, and Twice Corrupted in formatInspectMarkdown", () => {
    const rawAmulet = [
      "Rarity: RARE",
      "Miracle Choker",
      "Solar Amulet",
      "Item Level: 82",
      "Quality (Life Modifiers): +20%",
      "Implicits: 2",
      "{enchant}Allocates Pure Power",
      "+15 to Spirit",
      "+90 to maximum Life",
      "Twice Corrupted",
    ].join("\n");
    const rep = inspectItemText(rawAmulet, craftEngine);
    const md = formatInspectMarkdown(rep);
    assert.ok(md.includes("Catalyst"), md);
    assert.ok(md.includes("{enchant}Allocates Pure Power"), md);
    assert.ok(md.includes("Twice Corrupted"), md);
    assert.ok(md.includes("Implicits (2)"), md);
  });

  it("keeps an untagged base implicit when a {rune}/{enchant} line has identical stat text", () => {
    const rawRing = [
      "Rarity: RARE",
      "Ember Band",
      "Ruby Ring",
      "Item Level: 80",
      "Implicits: 2",
      "{enchant}{rune}+20% to Fire Resistance",
      "+20% to Fire Resistance",
      "+60 to maximum Life",
    ].join("\n");
    const rep = inspectItemText(rawRing, craftEngine);
    const md = formatInspectMarkdown(rep);
    assert.ok(md.includes("Implicits (2)"), md);
    assert.ok(md.includes("  - {enchant}{rune}+20% to Fire Resistance"), md);
    assert.ok(md.includes("  - +20% to Fire Resistance"), md);
  });
});

describe("Output valve bypass for lossless XML and share-code export", () => {
  it("outputs >20KB XML without [POE2-OUTPUT-VALVE] header or 16,000-char truncation when bypassOutputValve=true", () => {
    const hugeXml = `<PathOfBuilding2><Notes>${"X".repeat(22_000)}</Notes></PathOfBuilding2>`;
    let capturedOut = "";
    const ctx: CliCommandContext = {
      cwd: process.cwd(),
      runtimeDir: os.tmpdir(),
      env: {},
      command: "export",
      rawArgv: ["export", "--xml"],
      subArgs: ["--xml"],
      version: "1.0.0",
      flags: {
        json: false,
        compact: false,
        fields: undefined,
        section: undefined,
        outPath: undefined,
        redTextAck: undefined,
        autonomous: false,
        quiet: false,
        offline: false,
        help: false,
        version: false,
      },
      io: {
        stdout: (s) => {
          capturedOut += s;
        },
        stderr: () => undefined,
        readStdin: () => "",
      },
      options: {},
      registry: {
        register: () => undefined,
        get: () => undefined,
        list: () => [],
        formatBriefHelp: () => "",
        formatFullHelp: () => "",
        formatCommandHelp: () => null,
      },
    };

    const rc = emitCommandOutput(
      ctx,
      { ok: true, game: "poe2", format: "xml", xml: hugeXml, code: "ABC" },
      hugeXml,
      { bypassOutputValve: true },
    );
    assert.equal(rc, 0);
    assert.equal(capturedOut.includes("[POE2-OUTPUT-VALVE]"), false);
    assert.equal(capturedOut.trim(), hugeXml);
    assert.ok(capturedOut.length > 22_000);
  });
});

describe("CLI fix-gaps --build-summary, live spirit archetype filtering, and Titan 2-set budget cap", () => {
  it("reports HardFloorsMet=false for Lightning 54/75, Fire +8% overcap, and Dex 93/94 in diagnose JSON", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-rebal-"));
    try {
      const diagJson = JSON.stringify({
        summary: {
          build: { level: 93, ascendClassName: "Titan" },
          defence: {
            FireResist: 75,
            FireResistOverCap: 8,
            FireResistMax: 75,
            FireResistTotal: null,
            ColdResist: 75,
            ColdResistOverCap: 25,
            ColdResistMax: 75,
            LightningResist: 54,
            LightningResistOverCap: 0,
            LightningResistMax: 75,
            ChaosResist: 25,
            Spirit: 100,
            SpiritUnreserved: 20,
          },
          coreStats: { Str: 350, Dex: 93, Int: 70 },
        },
        treeHealthHints: {
          attributeDeficits: [{ attribute: "Dex", current: 93, required: 94, deficit: 1 }],
        },
      });
      const res = await captureCli(
        ["fix-gaps", "--build-summary", diagJson, "--overcap", "20", "--json"],
        { env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" } },
      );
      assert.equal(res.code, 0, res.stderr);
      const parsed: unknown = JSON.parse(res.stdout);
      assert.ok(typeof parsed === "object" && parsed !== null);
      const rec = Object.fromEntries(Object.entries(parsed));
      assert.equal(rec.allHardFloorsMet, false);
      assert.equal(rec.chaosTarget, 75);

      const floorRes = await captureCli(
        [
          "fix-gaps",
          "--build-summary",
          diagJson,
          "--overcap",
          "20",
          "--chaos-floor",
          "50",
          "--json",
        ],
        { env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" } },
      );
      assert.equal(floorRes.code, 0, floorRes.stderr);
      const floorParsed: unknown = JSON.parse(floorRes.stdout);
      assert.ok(typeof floorParsed === "object" && floorParsed !== null);
      assert.equal(Object.fromEntries(Object.entries(floorParsed)).chaosTarget, 50);

      const zeroFloorRes = await captureCli(
        [
          "fix-gaps",
          "--build-summary",
          diagJson,
          "--overcap",
          "20",
          "--chaos-floor",
          "0",
          "--json",
        ],
        { env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" } },
      );
      assert.equal(zeroFloorRes.code, 0, zeroFloorRes.stderr);
      const zeroFloorParsed: unknown = JSON.parse(zeroFloorRes.stdout);
      assert.ok(typeof zeroFloorParsed === "object" && zeroFloorParsed !== null);
      assert.equal(Object.fromEntries(Object.entries(zeroFloorParsed)).chaosTarget, 0);

      const ablMd = formatAblationMarkdown({
        slot: "Body Armour",
        itemName: "Test Armour",
        evaluationMode: "trade_eval_batch",
        baselineDps: 1000,
        baselineEhp: 20000,
        ablations: [],
        warnings: ["Skipped removing Rune: header because 2 Rune headers do not map 1:1."],
      });
      assert.ok(ablMd.includes("[Warning] Skipped removing Rune: header"), ablMd);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("does not double-add overcap on top-level PascalCase FireResistTotal or nested camelCase fireTotal", () => {
    const topPascalSnap = statSnapshotFromBuildSummary({
      FireResistTotal: 83,
      FireResistOverCap: 8,
      ColdResistTotal: 96,
      ColdResistOverCap: 21,
      LightningResistTotal: 54,
      LightningResistOverCap: 0,
      ChaosResistTotal: 15,
    });
    assert.equal(topPascalSnap.fireTotal, 83);
    assert.equal(topPascalSnap.coldTotal, 96);
    assert.equal(topPascalSnap.lightningTotal, 54);
    assert.equal(allHardFloorsMet(topPascalSnap, 0, 20), false);

    const nestedCamelSnap = statSnapshotFromBuildSummary({
      defence: {
        fireTotal: 83,
        fireOvercap: 8,
        coldResist: 75,
        coldOvercap: 8,
        lightningTotal: 95,
        lightningOvercap: 20,
      },
    });
    assert.equal(nestedCamelSnap.fireTotal, 83);
    assert.equal(nestedCamelSnap.coldTotal, 83);
    assert.equal(nestedCamelSnap.lightningTotal, 95);
  });

  it("prevents custom group label 'Spell' on Titan Earthshatter from leaking Archmage and passes build-summary context in CLI spirit", async () => {
    // 1. detectMainSkillDamageStyle layered precedence: structured tags -> gem names -> label fallback.
    const withTags = detectMainSkillDamageStyle(
      [
        {
          label: "Spell",
          enabled: true,
          gems: [{ name: "Earthshatter", enabled: true, support: false }],
        },
      ],
      1,
      [{ groupIndex: 1, name: "Earthshatter", skillTypes: ["Attack", "Melee", "Slam"] }],
    );
    assert.equal(withTags.mainSkillIsAttack, true);
    assert.equal(withTags.mainSkillIsSpell, false);
    assert.deepEqual(withTags.mainSkillTags, ["Attack", "Melee", "Slam"]);

    const withGemNameOnly = detectMainSkillDamageStyle(
      [
        {
          label: "Spell",
          enabled: true,
          gems: [{ name: "Earthshatter", enabled: true, support: false }],
        },
      ],
      1,
    );
    assert.equal(withGemNameOnly.mainSkillIsAttack, true);
    assert.equal(withGemNameOnly.mainSkillIsSpell, false);

    const labelFallbackOnly = detectMainSkillDamageStyle(
      [{ label: "Spark", enabled: true, gems: [] }],
      1,
    );
    assert.equal(labelFallbackOnly.mainSkillIsSpell, true);

    // 2. Offline CLI `spirit --build-summary` excludes Archmage for Titan and allows it for Stormweaver.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-spirit-ctx-"));
    try {
      const titanSummary = JSON.stringify({
        summary: {
          build: { level: 93, className: "Warrior", ascendClassName: "Titan" },
          defence: {
            Life: 3600,
            Mana: 320,
            EnergyShield: 0,
            Evasion: 0,
            Armour: 8000,
            Spirit: 160,
            SpiritUnreserved: 160,
          },
        },
      });
      const titanRes = await captureCli(["spirit", "--build-summary", titanSummary, "--json"], {
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(titanRes.code, 0, titanRes.stderr);
      const titanParsed: unknown = JSON.parse(titanRes.stdout);
      assert.ok(
        typeof titanParsed === "object" && titanParsed !== null && "selected" in titanParsed,
      );
      const titanSel = Array.isArray(titanParsed.selected) ? titanParsed.selected : [];
      assert.equal(
        titanSel.some(
          (s) =>
            typeof s === "object" &&
            s !== null &&
            "optionId" in s &&
            s.optionId === "buff_archmage",
        ),
        false,
      );

      const casterSummary = JSON.stringify({
        summary: {
          build: { level: 93, className: "Sorceress", ascendClassName: "Stormweaver" },
          defence: {
            Life: 1100,
            Mana: 4200,
            EnergyShield: 3000,
            Spirit: 160,
            SpiritUnreserved: 160,
          },
          mainSkillIsSpell: true,
        },
      });
      const casterRes = await captureCli(["spirit", "--build-summary", casterSummary, "--json"], {
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(casterRes.code, 0, casterRes.stderr);
      const casterParsed: unknown = JSON.parse(casterRes.stdout);
      assert.ok(
        typeof casterParsed === "object" && casterParsed !== null && "selected" in casterParsed,
      );
      const casterSel = Array.isArray(casterParsed.selected) ? casterParsed.selected : [];
      assert.equal(
        casterSel.some(
          (s) =>
            typeof s === "object" &&
            s !== null &&
            "optionId" in s &&
            s.optionId === "buff_archmage",
        ),
        true,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("classifies offline CLI spirit --build-summary via mainSkillName fallback when tags and explicit booleans are absent", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-spirit-name-"));
    const hasArchmage = (stdout: string): boolean => {
      const parsed: unknown = JSON.parse(stdout);
      if (typeof parsed !== "object" || parsed === null || !("selected" in parsed)) {
        return false;
      }
      const sel = Array.isArray(parsed.selected) ? parsed.selected : [];
      return sel.some(
        (s) =>
          typeof s === "object" && s !== null && "optionId" in s && s.optionId === "buff_archmage",
      );
    };
    try {
      // 1. Stormweaver (Mana 4200, Life 1100, ES 3000, Spirit 160) with mainSkillName="Lightning Arrow" -> NO Archmage.
      const stormweaverArrow = JSON.stringify({
        summary: {
          build: { level: 93, className: "Sorceress", ascendClassName: "Stormweaver" },
          defence: {
            Life: 1100,
            Mana: 4200,
            EnergyShield: 3000,
            Spirit: 160,
            SpiritUnreserved: 160,
          },
          mainSkillName: "Lightning Arrow",
        },
      });
      const swRes = await captureCli(["spirit", "--build-summary", stormweaverArrow, "--json"], {
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(swRes.code, 0, swRes.stderr);
      assert.equal(hasArchmage(swRes.stdout), false);

      // 2. High-mana Warrior with mainSkillName="Spark" -> Archmage MUST be allowed (not killed by class fallback).
      const warriorSpark = JSON.stringify({
        summary: {
          build: { level: 93, className: "Warrior", ascendClassName: "Titan" },
          defence: {
            Life: 1500,
            Mana: 3500,
            EnergyShield: 500,
            Spirit: 160,
            SpiritUnreserved: 160,
          },
          mainSkillName: "Spark",
        },
      });
      const warRes = await captureCli(["spirit", "--build-summary", warriorSpark, "--json"], {
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(warRes.code, 0, warRes.stderr);
      assert.equal(hasArchmage(warRes.stdout), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("excludes Archmage in live spirit --full-repack for Warrior/Titan Earthshatter while allowing it for Stormweaver Spark", async () => {
    const catalog = loadRuneInstillCatalog({ assetsDir: ASSETS_DIR });

    const makeSpiritWorker = (cfg: {
      readonly className: string;
      readonly ascendClassName: string;
      readonly skillName: string;
      readonly groupLabel?: string | undefined;
      readonly life: number;
      readonly mana: number;
      readonly es: number;
    }): AnalyzerWorker => ({
      slotName: "main",
      lastGoodCode: "",
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 0,
      getCaps: () => ({}),
      async call(method: string) {
        if (method === "get_build_info") {
          return {
            level: 93,
            className: cfg.className,
            ascendClassName: cfg.ascendClassName,
            treeVersion: "1_0",
          };
        }
        if (method === "get_stats") {
          return {
            stats: {
              Life: cfg.life,
              Mana: cfg.mana,
              EnergyShield: cfg.es,
              Evasion: 0,
              Armour: 8000,
              Spirit: 150,
              SpiritReserved: 0,
              SpiritUnreserved: 150,
            },
          };
        }
        if (method === "list_skills") {
          return {
            mainSocketGroup: 1,
            groups: [
              {
                label: cfg.groupLabel ?? cfg.skillName,
                enabled: true,
                gems: [
                  { name: cfg.skillName, nameSpec: cfg.skillName, enabled: true, support: false },
                ],
              },
            ],
          };
        }
        if (method === "get_spirit_breakdown") return { entries: [] };
        if (method === "list_config") return { inputs: {} };
        if (method === "get_notes") return { text: "" };
        if (method === "get_weapon_set_state") return {};
        return {};
      },
    });

    const titanOut = await runLiveSpiritAudit(
      makeSpiritWorker({
        className: "Warrior",
        ascendClassName: "Titan",
        skillName: "Earthshatter",
        groupLabel: "Spell",
        life: 3600,
        mana: 320,
        es: 0,
      }),
      { target: "main", metric: "CombinedDPS", fullRepack: true, catalog },
    );
    const titanSelected = Array.isArray(titanOut.selected) ? titanOut.selected : [];
    assert.equal(
      titanSelected.some(
        (s) =>
          typeof s === "object" && s !== null && "optionId" in s && s.optionId === "buff_archmage",
      ),
      false,
    );

    const stormweaverOut = await runLiveSpiritAudit(
      makeSpiritWorker({
        className: "Sorceress",
        ascendClassName: "Stormweaver",
        skillName: "Spark",
        life: 1100,
        mana: 4200,
        es: 3000,
      }),
      { target: "main", metric: "CombinedDPS", fullRepack: true, catalog },
    );
    const casterSelected = Array.isArray(stormweaverOut.selected) ? stormweaverOut.selected : [];
    assert.equal(
      casterSelected.some(
        (s) =>
          typeof s === "object" && s !== null && "optionId" in s && s.optionId === "buff_archmage",
      ),
      true,
    );
  });

  it("hard-caps resolveBuildWeaponSetBudget to 2 weapon sets / 24 pts for Titan even if engine payload lists 3 sets", () => {
    const graphWithManifold = buildTreeGraph([
      {
        id: MANIFOLD_MASTER_NODE_ID,
        name: "Manifold Master",
        kind: "ascendancy",
        isAscendancy: true,
        ascendancyName: "Master at Arms",
        isClassStart: false,
        isAscendancyStart: false,
        isJewelSocket: false,
        groupId: 1,
        stats: [],
        neighbors: [],
      },
    ]);
    const titanBudget = resolveBuildWeaponSetBudget(
      {
        ascendClassName: "Titan",
        allocatedNodes: [1],
        points: {
          weaponSets: [
            { used: 10, max: 24 },
            { used: 10, max: 24 },
            { used: 0, max: 24 },
          ],
        },
        weaponSetState: {
          weaponSetCount: 3,
          activeWeaponSet: 1,
          skillWeaponSets: [{ label: "Slam", enabled: true, set1: true, set3: true }],
        },
      },
      undefined,
      graphWithManifold,
    );
    assert.equal(titanBudget.weaponSetCount, 2);
    assert.equal(titanBudget.maxWeaponSetPoints, 24);
  });
});
