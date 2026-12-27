// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, readStringOr, shareCodeToXml } from "@pob4agents/core";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import { ExtremeOutputSchema } from "@pob4agents/schema";
import { runCli } from "../src/cli/index.js";
import { startDaemonServer } from "../src/daemon/server.js";

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      candidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    candidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const SENTINEL_MAIN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="70" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="1" ascendClassId="0" nodes="54447"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Spark" skillId="SparkPlayer" level="15" quality="0" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;

const DIRECT_INPUT_RANGER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec title="Default" treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143,46213,14354,55625"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" includeInFullDPS="true" mainActiveSkill="1" label="MainBow">
        <Gem nameSpec="Lightning Arrow" gemId="Metadata/Items/Gems/SkillGemLightningArrow" skillId="LightningArrowPlayer" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 35 to 70 Physical Damage
+60% to Fire Resistance
+60% to Cold Resistance
+60% to Lightning Resistance
+60% to Chaos Resistance</Item>
    <Item id="2">Rarity: RARE
Resist Ring
Ruby Ring
Implicits: 1
+30% to Fire Resistance
+45% to Fire Resistance
+45% to Cold Resistance
+45% to Lightning Resistance
+40% to Chaos Resistance</Item>
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Ring 1" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

async function runCliJson(
  argv: readonly string[],
  env: Readonly<NodeJS.ProcessEnv>,
  cwd: string,
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await runCli(
    argv,
    {
      stdout: (t) => {
        stdout += t;
      },
      stderr: (t) => {
        stderr += t;
      },
    },
    { env, cwd },
  );
  return { code, stdout, stderr };
}

async function assertDirectInvalidArgsPreserveMainSlot(
  directFile: string,
  env: Readonly<NodeJS.ProcessEnv>,
  runtimeDir: string,
): Promise<void> {
  const conflictClip = await runCliJson(
    ["extreme", `@${directFile}`, "--clipboard", "--offline", "--json"],
    env,
    runtimeDir,
  );
  assert.equal(conflictClip.code, 1);
  assert.equal(conflictClip.stderr, "");
  const conflictClipJson: unknown = JSON.parse(conflictClip.stdout);
  assert.ok(isRecord(conflictClipJson));
  assert.equal(conflictClipJson.code, "POE2-INVALID-ARGS");

  const directApplyNoTarget = await runCliJson(
    ["extreme", `@${directFile}`, "--apply", "--offline", "--json"],
    env,
    runtimeDir,
  );
  assert.equal(directApplyNoTarget.code, 1);
  assert.equal(directApplyNoTarget.stderr, "");
  const directApplyNoTargetJson: unknown = JSON.parse(directApplyNoTarget.stdout);
  assert.ok(isRecord(directApplyNoTargetJson));
  assert.equal(directApplyNoTargetJson.code, "POE2-INVALID-ARGS");

  const guardMainSummary = await runCliJson(
    ["summary", "--target", "main", "--json"],
    env,
    runtimeDir,
  );
  assert.equal(guardMainSummary.code, 0);
  const guardMainJson: unknown = JSON.parse(guardMainSummary.stdout);
  assert.ok(isRecord(guardMainJson) && isRecord(guardMainJson.build));
  assert.equal(guardMainJson.build.className, "Witch");
  assert.equal(guardMainJson.build.level, 70);
}

async function assertCompactAndFullExtremeExports(
  directFile: string,
  env: NodeJS.ProcessEnv,
  runtimeDir: string,
): Promise<void> {
  const baseArgs = [
    "extreme",
    `@${directFile}`,
    "--autonomous",
    "--profile",
    "budget",
    "--max-rounds",
    "1",
    "--max-seconds",
    "90",
    "--export-format",
    "code,build",
    "--offline",
    "--json",
  ];
  const ephRes = await runCliJson(baseArgs, env, runtimeDir);
  assert.equal(ephRes.code, 0, ephRes.stdout || ephRes.stderr);
  assert.equal(ephRes.stderr, "");
  assert.ok(
    Buffer.byteLength(ephRes.stdout, "utf8") < 18_000,
    `default extreme --export-format code,build --json exceeded 18 KB (${Buffer.byteLength(ephRes.stdout, "utf8")} B)`,
  );
  const ephParsed = ExtremeOutputSchema.parse(JSON.parse(ephRes.stdout));
  assert.equal(ephParsed.priceSnapshot.enabled, false);
  assert.equal(ephParsed.hygiene.sourceUnmodified, true);
  assert.ok(ephParsed.targetSlot.startsWith("extreme-tmp-"));
  assert.ok(ephParsed.tierExports !== undefined && ephParsed.tierExports.length === 1);
  assert.equal(ephParsed.tierExports[0]?.code, undefined);
  assert.equal(ephParsed.tierExports[0]?.buildJson, undefined);
  assert.equal(ephParsed.tierExports[0]?.truncated, true);
  assert.ok(
    typeof ephParsed.tierExports[0]?.codeBytes === "number" &&
      ephParsed.tierExports[0].codeBytes > 0,
  );
  assert.ok(
    typeof ephParsed.tierExports[0]?.buildBytes === "number" &&
      ephParsed.tierExports[0].buildBytes > 0,
  );
  assert.ok(
    typeof ephParsed.tierExports[0]?.sha256 === "string" &&
      ephParsed.tierExports[0].sha256.length === 64,
  );

  // Explicit --full inlines full share codes and .build JSON blobs.
  const ephFullRes = await runCliJson([...baseArgs, "--full"], env, runtimeDir);
  assert.equal(ephFullRes.code, 0, ephFullRes.stdout || ephFullRes.stderr);
  const ephFullParsed = ExtremeOutputSchema.parse(JSON.parse(ephFullRes.stdout));
  assert.ok(typeof ephFullParsed.tierExports?.[0]?.code === "string");
  assert.ok(typeof ephFullParsed.tierExports?.[0]?.buildJson === "string");
  assert.equal(ephFullParsed.tierExports?.[0]?.truncated, undefined);
}

describe("pob2 extreme CLI + Daemon live closed loop: direct @xml ephemeral isolation, offline export, --apply and undo", () => {
  const engineDir = resolveLiveEngineDir();

  it("executes direct @xml in ephemeral slot without touching main, exports offline code+build, then commits --apply and reverts cleanly via undo", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-cli-live-"));
    const sentinelFile = path.join(runtimeDir, "sentinel.xml");
    const directFile = path.join(runtimeDir, "direct.xml");
    fs.writeFileSync(sentinelFile, SENTINEL_MAIN_XML, "utf8");
    fs.writeFileSync(directFile, DIRECT_INPUT_RANGER_XML, "utf8");

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: engineDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    const daemon = await startDaemonServer({
      runtimeDir,
      engineDir,
      offline: true,
      env,
      disableGlobalIdle: true,
    });

    try {
      // 1. Load sentinel build into default `main` slot.
      const loadSentinel = await runCliJson(
        ["load", `@${sentinelFile}`, "--json"],
        env,
        runtimeDir,
      );
      assert.equal(loadSentinel.code, 0, loadSentinel.stdout || loadSentinel.stderr);

      // 1b. Direct [source] + --clipboard and [source] + --apply without explicit --target must
      // exit 1 with POE2-INVALID-ARGS and leave the loaded `main` slot completely untouched.
      await assertDirectInvalidArgsPreserveMainSlot(directFile, env, runtimeDir);

      // 2. Run direct `@xml` extreme WITHOUT --target and WITHOUT --apply: must use ephemeral slot & leave `main` untouched.
      await assertCompactAndFullExtremeExports(directFile, env, runtimeDir);

      // Confirm `main` still holds Lv70 Witch sentinel AND ephemeral slot was dropped from daemon status.
      const statusRes = await runCliJson(["status", "--json"], env, runtimeDir);
      assert.equal(statusRes.code, 0);
      const statusJson: unknown = JSON.parse(statusRes.stdout);
      assert.ok(isRecord(statusJson) && isRecord(statusJson.slots));
      assert.ok(
        !Object.keys(statusJson.slots).some((k) => k.startsWith("extreme-tmp-")),
        `ephemeral slot leaked in daemon status: ${Object.keys(statusJson.slots).join(", ")}`,
      );
      const mainSummary = await runCliJson(
        ["summary", "--target", "main", "--json"],
        env,
        runtimeDir,
      );
      assert.equal(mainSummary.code, 0);
      const mainJson: unknown = JSON.parse(mainSummary.stdout);
      assert.ok(isRecord(mainJson) && isRecord(mainJson.build));
      assert.equal(mainJson.build.className, "Witch");
      assert.equal(mainJson.build.level, 70);

      // 3. Load direct XML into explicit slot `optslot`, capture pre-apply export, run `--apply`, then revert via `pob2 undo`.
      const loadOpt = await runCliJson(
        ["load", `@${directFile}`, "--target", "optslot", "--json"],
        env,
        runtimeDir,
      );
      assert.equal(loadOpt.code, 0);
      const beforeExport = await runCliJson(
        ["export", "--target", "optslot", "--json"],
        env,
        runtimeDir,
      );
      assert.equal(beforeExport.code, 0);
      const beforeExportParsed: unknown = JSON.parse(beforeExport.stdout);
      assert.ok(isRecord(beforeExportParsed));
      const beforeCode = readStringOr(beforeExportParsed, "code");
      assert.ok(shareCodeToXml(beforeCode).includes("Lightning Arrow"));

      const beforeSummaryRes = await runCliJson(
        ["summary", "--target", "optslot", "--json"],
        env,
        runtimeDir,
      );
      assert.equal(beforeSummaryRes.code, 0);
      const beforeSummaryParsed: unknown = JSON.parse(beforeSummaryRes.stdout);
      assert.ok(isRecord(beforeSummaryParsed));

      const applyRes = await runCliJson(
        [
          "extreme",
          "--target",
          "optslot",
          "--autonomous",
          "--profile",
          "budget",
          "--max-rounds",
          "1",
          "--max-seconds",
          "90",
          "--apply",
          "--offline",
          "--json",
        ],
        env,
        runtimeDir,
      );
      assert.equal(applyRes.code, 0, applyRes.stdout || applyRes.stderr);
      const applyParsed = ExtremeOutputSchema.parse(JSON.parse(applyRes.stdout));
      assert.ok(applyParsed.applied !== undefined);
      assert.ok(applyParsed.applied !== null, "expected --apply to commit a surviving budget tier");
      assert.equal(applyParsed.applied.slot, "optslot");
      assert.equal(applyParsed.hygiene.sourceUnmodified, false);
      assert.notEqual(applyParsed.applied.sha256, applyParsed.hygiene.sourceSha256Before);

      const postApplyExportRaw: unknown = JSON.parse(
        (await runCliJson(["export", "--target", "optslot", "--json"], env, runtimeDir)).stdout,
      );
      assert.ok(isRecord(postApplyExportRaw));
      const postApplyXml = shareCodeToXml(readStringOr(postApplyExportRaw, "code"));
      const beforeXml = shareCodeToXml(beforeCode);
      assert.notEqual(postApplyXml, beforeXml, "expected --apply to mutate optslot XML");

      const undoRes = await runCliJson(["undo", "--target", "optslot", "--json"], env, runtimeDir);
      assert.equal(undoRes.code, 0, undoRes.stdout || undoRes.stderr);
      const afterUndoExport = await runCliJson(
        ["export", "--target", "optslot", "--json"],
        env,
        runtimeDir,
      );
      assert.equal(afterUndoExport.code, 0);
      const afterUndoParsed: unknown = JSON.parse(afterUndoExport.stdout);
      assert.ok(isRecord(afterUndoParsed));
      const afterUndoXml = shareCodeToXml(readStringOr(afterUndoParsed, "code"));
      const afterUndoSummaryRes = await runCliJson(
        ["summary", "--target", "optslot", "--json"],
        env,
        runtimeDir,
      );
      assert.equal(afterUndoSummaryRes.code, 0);
      const afterUndoSummaryParsed: unknown = JSON.parse(afterUndoSummaryRes.stdout);
      assert.ok(isRecord(afterUndoSummaryParsed));
      assert.equal(afterUndoSummaryParsed.primaryDps, beforeSummaryParsed.primaryDps);
      assert.equal(afterUndoSummaryParsed.totalEhp, beforeSummaryParsed.totalEhp);
      assert.equal(
        (afterUndoXml.match(/<Gem\b/g) ?? []).length,
        (beforeXml.match(/<Gem\b/g) ?? []).length,
        "expected undo to restore exact pre-apply gem count",
      );
      assert.equal(
        (afterUndoXml.match(/<Item\b/g) ?? []).length,
        (beforeXml.match(/<Item\b/g) ?? []).length,
        "expected undo to restore exact pre-apply item count",
      );
    } finally {
      await daemon.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
