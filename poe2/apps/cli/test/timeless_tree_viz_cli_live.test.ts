// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { captureCli } from "./support/cli.js";

function resolveLiveEngineDir(): string {
  const envCandidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  const defaultCandidates: string[] = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      defaultCandidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    defaultCandidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME?.trim() ?? "";
    if (xdgData.length > 0) {
      defaultCandidates.push(path.join(xdgData, APP_DIR_NAME, "engine"));
    }
    defaultCandidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of [...envCandidates, ...defaultCandidates]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

const MONK_61834_NODES = [
  44683, 10364, 55342, 17248, 53960, 8975, 61196, 56045, 11604, 17088, 16387, 51741, 57821, 31765,
  59538, 34912, 4664, 43938, 37688, 34449, 27834, 63659, 61834, 62496, 8644, 27417,
] as const;

function makeUndyingHateMonkXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Monk" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="10" ascendClassId="0" nodes="${MONK_61834_NODES.join(",")}">
      <Overrides>
        <AttributeOverride strNodes="59538" dexNodes="" intNodes=""/>
      </Overrides>
      <Sockets>
        <Socket nodeId="61834" itemId="3"/>
      </Sockets>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Quarterstaff Strike" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Staff
Wrapped Quarterstaff
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <Item id="3">Rarity: UNIQUE
Undying Hate
Timeless Jewel
Limited to: 1 Historic
Radius: Very Large
Implicits: 0
Glorifying the defilement of 8205 souls in tribute to Amanamu
Passives in radius are Conquered by the Abyssals
One Conquered Notable Passive Skill becomes Grand Tribute
One Conquered Notable Passive Skill becomes Ephemeral Contact
Historic
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Jewel 61834" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

describe("Live CLI tree view & tree jewel-radar Timeless Jewel visualization", () => {
  it("renders conquered notables & [亵渎] badges across tree view, jewel-radar --viz, and --jewel --target while preserving R-01 on unequipped/cross-family queries", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const assets = locatePoe2Assets();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-cli-viz-"));
    const runtimeDir = path.join(tmpDir, "runtime");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: LIVE_ENGINE_DIR,
      POB2_ASSETS_DIR: assets.assetsRoot,
      POB2_NO_CHANGELOG_NOTICE: "1",
      POB2_NO_SKILL_SYNC: "1",
    };

    const server = await startDaemonServer({
      runtimeDir,
      engineDir: LIVE_ENGINE_DIR,
      env,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });
    const run = (argv: readonly string[]) =>
      captureCli(argv, { runtimeDir, cwd: tmpDir, env, homeDir: tmpDir });

    try {
      const code = xmlToShareCode(makeUndyingHateMonkXml());
      const loadRes = await run(["load", code, "--json"]);
      assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

      // 1. Live `tree view --html --svg` (live_slot branch) emits equipped Timeless conquered notables & [亵渎].
      const v1Html = path.join(tmpDir, "v1.html");
      const v1Svg = path.join(tmpDir, "v1.svg");
      const viewRes = await run(["tree", "view", "--html", v1Html, "--svg", v1Svg, "--json"]);
      assert.equal(viewRes.code, 0, viewRes.stdout + viewRes.stderr);
      const viewJson = parseJsonRecord(viewRes.stdout);
      assert.equal(ownValue(viewJson, "source"), "live_slot (main)");
      assert.ok(Number(ownValue(viewJson, "jewelCount")) >= 1);
      const v1SvgText = fs.readFileSync(v1Svg, "utf8");
      const v1HtmlText = fs.readFileSync(v1Html, "utf8");
      assert.ok(v1SvgText.includes("[亵渎]"), "live tree view SVG must show [亵渎] badge");
      assert.ok(v1SvgText.includes("Grand Tribute"));
      assert.ok(v1SvgText.includes("Ephemeral Contact"));
      assert.equal(v1SvgText.includes("R-01"), false);
      assert.ok(v1HtmlText.includes("Grand Tribute"));
      assert.ok(v1HtmlText.includes("Ephemeral Contact"));

      // 2. `tree view --jewel 61834:undying_hate --target main` matches equipped socket -> live conquered notables.
      const v2Html = path.join(tmpDir, "v2.html");
      const v2Svg = path.join(tmpDir, "v2.svg");
      const matchRes = await run([
        "tree",
        "view",
        "--jewel",
        "61834:undying_hate",
        "--target",
        "main",
        "--html",
        v2Html,
        "--svg",
        v2Svg,
        "--json",
      ]);
      assert.equal(matchRes.code, 0, matchRes.stdout + matchRes.stderr);
      const v2SvgText = fs.readFileSync(v2Svg, "utf8");
      assert.ok(v2SvgText.includes("[亵渎]"));
      assert.ok(v2SvgText.includes("Grand Tribute"));
      assert.ok(v2SvgText.includes("Ephemeral Contact"));
      assert.equal(v2SvgText.includes("R-01"), false);

      // 3. `tree view --jewel 60735:heroic_tragedy --target main` (unequipped/cross-family) succeeds & keeps R-01 with zero leak.
      const v3Svg = path.join(tmpDir, "v3.svg");
      const unequippedRes = await run([
        "tree",
        "view",
        "--jewel",
        "60735:heroic_tragedy",
        "--target",
        "main",
        "--svg",
        v3Svg,
        "--json",
      ]);
      assert.equal(unequippedRes.code, 0, unequippedRes.stdout + unequippedRes.stderr);
      const v3SvgText = fs.readFileSync(v3Svg, "utf8");
      assert.ok(v3SvgText.includes("R-01"), "unequipped heroic_tragedy must preserve R-01");
      assert.ok(v3SvgText.includes("英雄的悲歌"));
      assert.equal(v3SvgText.includes("Grand Tribute"), false);
      assert.equal(v3SvgText.includes("[亵渎]"), false);

      // 4. Same socket (61834) with mismatched family (`heroic_tragedy`) must NOT cross-contaminate Undying Hate notables.
      const v4Svg = path.join(tmpDir, "v4.svg");
      const wrongFamRes = await run([
        "tree",
        "view",
        "--jewel",
        "61834:heroic_tragedy",
        "--target",
        "main",
        "--svg",
        v4Svg,
        "--json",
      ]);
      assert.equal(wrongFamRes.code, 0, wrongFamRes.stdout + wrongFamRes.stderr);
      const v4SvgText = fs.readFileSync(v4Svg, "utf8");
      assert.ok(v4SvgText.includes("R-01"));
      assert.equal(v4SvgText.includes("Grand Tribute"), false);
      assert.equal(v4SvgText.includes("[亵渎]"), false);

      // 5. `tree jewel-radar --include-timeless --viz --autonomous --json` injects equipped live Timeless overlay
      //    while keeping timelessSeedLutFabricated=false.
      const radarRes = await run([
        "tree",
        "jewel-radar",
        "--include-timeless",
        "--viz",
        "--autonomous",
        "--json",
      ]);
      assert.equal(radarRes.code, 0, radarRes.stdout + radarRes.stderr);
      const radarJson = parseJsonRecord(radarRes.stdout);
      assert.equal(ownValue(radarJson, "timelessSeedLutFabricated"), false);
      const radarViz = ownValue(radarJson, "viz");
      assert.ok(isRecord(radarViz));
      const radarHtmlPath = String(ownValue(radarViz, "htmlPath") ?? "");
      assert.ok(radarHtmlPath.length > 0 && fs.existsSync(radarHtmlPath));
      const radarHtml = fs.readFileSync(radarHtmlPath, "utf8");
      assert.ok(
        radarHtml.includes("Grand Tribute"),
        "jewel-radar --viz HTML must include Grand Tribute",
      );
      assert.ok(
        radarHtml.includes("Ephemeral Contact"),
        "jewel-radar --viz HTML must include Ephemeral Contact",
      );
      assert.ok(radarHtml.includes("[亵渎]"), "jewel-radar --viz HTML must include [亵渎] badge");

      // 6. `tree jewel-radar --families "Undying Hate" --viz --autonomous --json` filters out non-Timeless noise
      //    and still renders the equipped Undying Hate overlay.
      const famRes = await run([
        "tree",
        "jewel-radar",
        "--families",
        "Undying Hate",
        "--viz",
        "--autonomous",
        "--json",
      ]);
      assert.equal(famRes.code, 0, famRes.stdout + famRes.stderr);
      const famJson = parseJsonRecord(famRes.stdout);
      assert.equal(ownValue(famJson, "timelessSeedLutFabricated"), false);
      const famCands = ownValue(famJson, "candidates");
      assert.ok(Array.isArray(famCands) && famCands.length === 0);
      const famViz = ownValue(famJson, "viz");
      assert.ok(isRecord(famViz));
      const famHtmlPath = String(ownValue(famViz, "htmlPath") ?? "");
      assert.ok(famHtmlPath.length > 0 && fs.existsSync(famHtmlPath));
      const famHtml = fs.readFileSync(famHtmlPath, "utf8");
      assert.ok(famHtml.includes("Grand Tribute"));
      assert.ok(famHtml.includes("[亵渎]"));

      // 7. `tree plan --max-points 4 --limit 3 --viz --autonomous --json` also preserves equipped Timeless overlays.
      const planRes = await run([
        "tree",
        "plan",
        "--max-points",
        "4",
        "--limit",
        "3",
        "--viz",
        "--autonomous",
        "--json",
      ]);
      assert.equal(planRes.code, 0, planRes.stdout + planRes.stderr);
      const planJson = parseJsonRecord(planRes.stdout);
      const planViz = ownValue(planJson, "viz");
      assert.ok(isRecord(planViz));
      const planHtmlPath = String(ownValue(planViz, "htmlPath") ?? "");
      assert.ok(planHtmlPath.length > 0 && fs.existsSync(planHtmlPath));
      const planHtml = fs.readFileSync(planHtmlPath, "utf8");
      assert.ok(planHtml.includes("Grand Tribute"));
      assert.ok(planHtml.includes("[亵渎]"));
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
