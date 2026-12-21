// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  findWorkspaceRoot,
  goldenDir,
  readBundledSkillFiles,
  readProductVersion,
  resolveBinary,
  UPDATE_ENV,
} from "../src/binary.js";
import { type E2eCase, groupCases, ONLINE, RERUN_ROOM_PREFIX } from "../src/case_types.js";
import { ALL_CASES } from "../src/cases.js";
import {
  buildRoomEnv,
  createRoom,
  diffTrees,
  type Room,
  type RunResult,
  removeStage,
  runInRoom,
  type Stage,
  seedRoom,
  snapshotTree,
  stageBundle,
  type TreeDiff,
  type TreeSnapshot,
} from "../src/clean_room.js";
import {
  ANSWERED_OUTSIDE_TABLE,
  answeredUnits,
  listCommandUnits,
  NO_ANSWER,
  shapeOnlyUnits,
} from "../src/coverage.js";
import { recordedDaemons, stopRecordedDaemons } from "../src/daemons.js";
import { checkGolden } from "../src/golden.js";
import { normalizeOutput, toLf } from "../src/normalize.js";
import {
  type CaseContext,
  describeFailure,
  explainProxyEffect,
  normalizeContext,
  readJsonPath,
  reportRerun,
  runCase,
} from "../src/run_case.js";
import { closedLoopbackUrl, startTripwire, type Tripwire, tripwireEnv } from "../src/tripwire.js";

const SKILL_HOSTS = [".claude", ".dsh", ".agents"] as const;
/** Written by `setup` beside the skill files, listing what it installed. */
const SKILL_MANIFEST = ".pob2-skill-manifest.json";
const NO_DIFF: TreeDiff = { added: [], changed: [], removed: [] };

/** Where a run keeps its copy of a changed `SKILL.md` of the skill folder `folderId`. */
function skillBackupPattern(folderId: string): RegExp {
  return new RegExp(`^rt/backups/skills/\\d{8}T\\d{9}Z/${folderId}/SKILL\\.md$`);
}

function addedFiles(diff: TreeDiff): string[] {
  return diff.added.filter((rel) => !rel.endsWith("/"));
}

function isTruthy(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

function describeCommand(item: E2eCase): string {
  const shown = item.argv.map((arg) => (arg.length > 60 ? `${arg.slice(0, 24)}...` : arg));
  return `pob2 ${shown.join(" ")}`;
}

function parseJson(result: RunResult): unknown {
  const parsed: unknown = JSON.parse(result.stdout);
  return parsed;
}

function skillPaths(prefix: string, files: readonly string[]): string[] {
  return SKILL_HOSTS.flatMap((host) =>
    files.map((file) => `${prefix}/${host}/skills/pob2/${file}`),
  ).sort();
}

function writeRoomFile(room: Room, rel: string, text: string): void {
  fs.writeFileSync(path.join(room.dir, ...rel.split("/")), text, "utf8");
}

function readRoomFile(room: Room, rel: string): string {
  return toLf(fs.readFileSync(path.join(room.dir, ...rel.split("/")), "utf8"));
}

describe("pob2 SEA binary, black box", () => {
  const workspaceRoot = findWorkspaceRoot();
  const skillFiles = readBundledSkillFiles(workspaceRoot);
  let stage: Stage;
  let ctx: CaseContext;
  let bundleBefore: TreeSnapshot;
  /** Every command of the run has this listener as its proxy; none may reach it. */
  let tripwire: Tripwire;

  /** The `dir` of each entry in a setup report, as the goldens would spell it. */
  function reportedDirs(list: unknown, room: Room): string[] {
    const entries: readonly unknown[] = Array.isArray(list) ? list : [];
    return entries
      .map((entry) => String(readJsonPath(entry, "dir")))
      .map((dir) => normalizeOutput(dir, [], normalizeContext(ctx, room)).text)
      .sort();
  }

  /** Runs a command outside the case table and reports what it touched in its room. */
  async function run(
    room: Room,
    argv: readonly string[],
    extraEnv: Readonly<Record<string, string | undefined>> = {},
  ): Promise<{ result: RunResult; diff: TreeDiff }> {
    const snapshot = snapshotTree(room.dir);
    const result = await runInRoom(stage.exe, argv, room, {
      // The run's overlay goes last, so no test takes the tripwire away from its command.
      env: buildRoomEnv(room, { platform: ctx.platform, overlay: { ...extraEnv, ...ctx.env } }),
    });
    return { result, diff: diffTrees(snapshot, snapshotTree(room.dir)) };
  }

  /** What reached the tripwire since `connectionsBefore`, as problems of the command just run. */
  async function dialledOut(connectionsBefore: number, requestsBefore: number): Promise<string[]> {
    // The listener may learn of a connection one turn after the process that made it has gone.
    await nextTurn();
    if (tripwire.connections() === connectionsBefore) {
      return [];
    }
    const lines = tripwire.requests().slice(requestsBefore);
    return [`reached for the network while POB2_OFFLINE=1: ${lines.join(", ") || "connected"}`];
  }

  before(async () => {
    const update = isTruthy(process.env[UPDATE_ENV]);
    assert.ok(!(update && isTruthy(process.env.CI)), "Goldens are never rewritten in CI.");
    stage = stageBundle(resolveBinary({ workspaceRoot }).path);
    bundleBefore = snapshotTree(stage.appDir, "stat");
    tripwire = await startTripwire();
    const env = tripwireEnv(tripwire);
    const probeRoom = createRoom(stage, "probe");
    const probe = await runInRoom(stage.exe, ["--version", "--json"], probeRoom, {
      env: buildRoomEnv(probeRoom, { overlay: env }),
    });
    const version = readJsonPath(parseJson(probe), "version");
    assert.ok(typeof version === "string", `--version --json printed: ${probe.stdout}`);
    ctx = {
      stage,
      goldenDir: goldenDir(workspaceRoot),
      mode: update ? "update" : "check",
      version,
      platform: process.platform,
      env,
    };
  });

  after(async () => {
    if (stage === undefined) {
      return;
    }
    // Before the stage goes: a live daemon holds the staged executable open on Windows.
    const sweep = await stopRecordedDaemons(stage);
    for (const daemon of sweep.stopped) {
      process.stderr.write(
        `sea-e2e: stopped the daemon room '${daemon.room}' left running (pid ${daemon.pid}).\n`,
      );
    }
    for (const daemon of [...sweep.stubborn, ...sweep.unverified]) {
      process.stderr.write(
        `sea-e2e: room '${daemon.room}' records daemon pid ${daemon.pid}, which is still ` +
          "running and was not stopped; check it by hand.\n",
      );
    }
    await tripwire?.close();
    if (!removeStage(stage)) {
      process.stderr.write(`sea-e2e: could not remove ${stage.dir}; delete it by hand.\n`);
    }
  });

  it("reports the product version of this checkout", () => {
    assert.equal(
      ctx.version,
      readProductVersion(workspaceRoot),
      "The binary is not built from this checkout; rebuild it with build:sea.",
    );
  });

  describe("daemon-free commands", () => {
    for (const group of groupCases(ALL_CASES)) {
      const title =
        group.cases.length === 1
          ? `${group.room}: ${group.cases.map(describeCommand).join("")}`
          : `${group.room}: ${group.cases.map((item) => item.id).join(" -> ")}`;
      it(title, async () => {
        const room = createRoom(stage, group.room);
        for (const item of group.cases) {
          const connections = tripwire.connections();
          const requests = tripwire.requests().length;
          const outcome = await runCase(item, room, ctx);
          const dialled = await dialledOut(connections, requests);
          const problems = [...outcome.problems, ...dialled];
          if (problems.length > 0) {
            // Every command has the tripwire as its proxy: show what it does when the proxy is
            // a closed port instead. With no proxy at all, a command whose connection came too
            // late to be counted above would reach a real host.
            problems.push(
              await reportRerun(async () => {
                const rerunRoom = createRoom(stage, `${RERUN_ROOM_PREFIX}${group.room}`);
                const closed = await closedLoopbackUrl();
                return explainProxyEffect(group.cases, item, outcome.view, rerunRoom, ctx, closed);
              }),
            );
            assert.fail(describeFailure(`${item.id} (${describeCommand(item)})`, problems));
          }
        }
      });
    }
  });

  describe("setup", () => {
    it("installs exactly the bundled skill files into a workspace, and again without a trace", async () => {
      const room = createRoom(stage, "setup-workspace");
      const first = await run(room, ["setup", "--workspace", "ws", "--json"]);
      assert.equal(first.result.exitCode, 0, first.result.stderr);
      const expected = skillPaths("cwd/ws", skillFiles);
      assert.deepEqual(
        first.diff.added.filter((rel) => !rel.endsWith("/")),
        skillPaths("cwd/ws", [...skillFiles, SKILL_MANIFEST]),
        "installed files differ from apps/cli/sea-assets.json plus the manifest",
      );
      assert.deepEqual([first.diff.changed, first.diff.removed], [[], []]);
      const payload = parseJson(first.result);
      assert.equal(readJsonPath(payload, "ok"), true);
      assert.equal(readJsonPath(payload, "game"), "poe2");
      assert.deepEqual(readJsonPath(payload, "files"), skillFiles);
      assert.equal(readJsonPath(payload, "homeDir"), null);

      for (const rel of expected) {
        const source = path.join(workspaceRoot, "skill", ...rel.split("/").slice(5));
        assert.equal(
          readRoomFile(room, rel),
          toLf(fs.readFileSync(source, "utf8")),
          `${rel} differs from ${path.relative(workspaceRoot, source)}; rebuild the SEA if the skill changed`,
        );
      }
      for (const rel of skillPaths("cwd/ws", [SKILL_MANIFEST])) {
        const manifest: unknown = JSON.parse(readRoomFile(room, rel));
        assert.equal(readJsonPath(manifest, "schemaVersion"), 1, rel);
        const listed = readJsonPath(manifest, "files");
        assert.ok(Array.isArray(listed), rel);
        assert.deepEqual(
          [...listed].sort(),
          skillFiles,
          `${rel} lists other files than it sits beside`,
        );
      }

      const second = await run(room, ["setup", "--workspace", "ws", "--json"]);
      assert.equal(second.result.exitCode, 0, second.result.stderr);
      assert.deepEqual(second.diff, NO_DIFF);
      assert.deepEqual(readJsonPath(parseJson(second.result), "backedUpFiles"), []);

      const text = await run(room, ["setup", "--workspace", "ws"]);
      assert.equal(text.result.exitCode, 0, text.result.stderr);
      assert.equal(text.result.stderr, "");
      assert.deepEqual(text.diff, NO_DIFF);
      const normalized = normalizeOutput(text.result.stdout, [], normalizeContext(ctx, room));
      const problem = checkGolden({
        dir: ctx.goldenDir,
        id: "setup-workspace-text",
        part: "stdout",
        actual: normalized.text,
        mode: ctx.mode,
      });
      assert.equal(problem, null, describeFailure("pob2 setup --workspace ws", [problem ?? ""]));
    });

    it("takes the workspace as an absolute path", async () => {
      const room = createRoom(stage, "setup-workspace-absolute");
      const target = path.join(room.tmp, "ws-abs");
      const { result, diff } = await run(room, ["setup", "--workspace", target, "--json"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(
        diff.added.filter((rel) => !rel.endsWith("/")),
        skillPaths("tmp/ws-abs", [...skillFiles, SKILL_MANIFEST]),
      );
      assert.deepEqual([diff.changed, diff.removed], [[], []]);
      const reported = String(readJsonPath(parseJson(result), "workspaceDir"));
      assert.equal(
        normalizeOutput(reported, [], normalizeContext(ctx, room)).text,
        "<ROOM>/tmp/ws-abs",
      );
    });

    it("overwrites a changed workspace skill after keeping a copy under the runtime dir", async () => {
      const room = createRoom(stage, "setup-workspace-changed");
      await run(room, ["setup", "--workspace", "ws", "--json"]);
      const changed = "cwd/ws/.claude/skills/pob2/SKILL.md";
      const original = readRoomFile(room, changed);
      writeRoomFile(room, changed, "locally edited\n");
      const again = await run(room, ["setup", "--workspace", "ws", "--json"]);
      assert.equal(again.result.exitCode, 0, again.result.stderr);
      const [backup = "", ...more] = addedFiles(again.diff);
      assert.deepEqual(more, [], JSON.stringify(again.diff.added));
      assert.match(backup, skillBackupPattern("workspace-claude"));
      assert.deepEqual([again.diff.changed, again.diff.removed], [[changed], []]);
      assert.equal(readRoomFile(room, backup), "locally edited\n");
      assert.equal(readRoomFile(room, changed), original);
      const backedUp = readJsonPath(parseJson(again.result), "backedUpFiles");
      assert.ok(Array.isArray(backedUp) && backedUp.length === 1, JSON.stringify(backedUp));
    });

    it("installs into the home skill directories with --global-only, and again without a trace", async () => {
      const room = createRoom(stage, "setup-global");
      const first = await run(room, ["setup", "--global-only", "--json"]);
      assert.equal(first.result.exitCode, 0, first.result.stderr);
      assert.deepEqual(
        first.diff.added.filter((rel) => !rel.endsWith("/")),
        skillPaths("userhome", [...skillFiles, SKILL_MANIFEST]),
      );
      assert.equal(readJsonPath(parseJson(first.result), "workspaceDir"), null);

      const second = await run(room, ["setup", "--global-only", "--json"]);
      assert.equal(second.result.exitCode, 0, second.result.stderr);
      assert.deepEqual(second.diff, NO_DIFF);
    });

    // CONTRACT.md #TG-TS5: --all deploys to all six directories and keeps a copy of a changed
    // file, home or workspace, under the runtime dir's `backups/skills/`, never beside it.
    it("installs into workspace and home with --all, and backs up each changed file", async () => {
      const room = createRoom(stage, "setup-all");
      const first = await run(room, ["setup", "--all", "--json"]);
      assert.equal(first.result.exitCode, 0, first.result.stderr);
      assert.deepEqual(
        first.diff.added.filter((rel) => !rel.endsWith("/")),
        [
          ...skillPaths("cwd", [...skillFiles, SKILL_MANIFEST]),
          ...skillPaths("userhome", [...skillFiles, SKILL_MANIFEST]),
        ].sort(),
      );
      assert.deepEqual(readJsonPath(parseJson(first.result), "backedUpFiles"), []);

      const inHome = "userhome/.claude/skills/pob2/SKILL.md";
      const inWorkspace = "cwd/.claude/skills/pob2/SKILL.md";
      const original = readRoomFile(room, inHome);
      writeRoomFile(room, inHome, "locally edited\n");
      writeRoomFile(room, inWorkspace, "locally edited\n");
      const again = await run(room, ["setup", "--all", "--json"]);
      assert.equal(again.result.exitCode, 0, again.result.stderr);
      const [homeBackup = "", workspaceBackup = "", ...more] = addedFiles(again.diff);
      assert.deepEqual(more, [], JSON.stringify(again.diff.added));
      assert.match(homeBackup, skillBackupPattern("global-claude"));
      assert.match(workspaceBackup, skillBackupPattern("workspace-claude"));
      assert.ok(
        again.diff.added.every((rel) => rel.startsWith("rt/backups/")),
        JSON.stringify(again.diff.added),
      );
      assert.deepEqual([again.diff.changed, again.diff.removed], [[inWorkspace, inHome], []]);
      assert.equal(readRoomFile(room, homeBackup), "locally edited\n");
      assert.equal(readRoomFile(room, workspaceBackup), "locally edited\n");
      assert.equal(readRoomFile(room, inHome), original);
      assert.equal(readRoomFile(room, inWorkspace), original);
      const backedUp = readJsonPath(parseJson(again.result), "backedUpFiles");
      assert.ok(Array.isArray(backedUp), JSON.stringify(backedUp));
      const copies: readonly unknown[] = backedUp;
      assert.deepEqual(
        copies.map((copy) => normalizeOutput(String(copy), [], normalizeContext(ctx, room)).text),
        [`<ROOM>/${workspaceBackup}`, `<ROOM>/${homeBackup}`],
      );
    });

    it("restores only the drifted home skill with --refresh-existing, after keeping a copy", async () => {
      const room = createRoom(stage, "setup-refresh-existing");
      await run(room, ["setup", "--global-only", "--json"]);
      const changed = "userhome/.claude/skills/pob2/SKILL.md";
      const original = readRoomFile(room, changed);
      writeRoomFile(room, changed, "locally edited\n");
      const refresh = await run(room, ["setup", "--refresh-existing", "--json"]);
      assert.equal(refresh.result.exitCode, 0, refresh.result.stderr);
      const [backup = "", ...more] = addedFiles(refresh.diff);
      assert.deepEqual(more, [], JSON.stringify(refresh.diff.added));
      assert.match(backup, skillBackupPattern("global-claude"));
      assert.deepEqual([refresh.diff.changed, refresh.diff.removed], [[changed], []]);
      assert.equal(readRoomFile(room, backup), "locally edited\n");
      assert.equal(readRoomFile(room, changed), original);
      const payload = parseJson(refresh.result);
      assert.equal(readJsonPath(payload, "mode"), "refresh-existing");
      assert.deepEqual(readJsonPath(payload, "refreshed.0.updatedFiles"), ["SKILL.md"]);
      assert.deepEqual(reportedDirs(readJsonPath(payload, "refreshed"), room), [
        "<ROOM>/userhome/.claude/skills/pob2",
      ]);
      assert.deepEqual(reportedDirs(readJsonPath(payload, "upToDate"), room), [
        "<ROOM>/userhome/.agents/skills/pob2",
        "<ROOM>/userhome/.dsh/skills/pob2",
      ]);
      assert.deepEqual(readJsonPath(payload, "errors"), []);

      const again = await run(room, ["setup", "--refresh-existing", "--json"]);
      assert.equal(again.result.exitCode, 0, again.result.stderr);
      assert.deepEqual(again.diff, NO_DIFF);
      assert.deepEqual(readJsonPath(parseJson(again.result), "refreshed"), []);
    });

    it("an online text-mode command restores a drifted home skill once per version and says so; --json or offline leaves it", async () => {
      const room = createRoom(stage, "setup-auto-refresh");
      await run(room, ["setup", "--global-only", "--json"]);
      const changed = "userhome/.claude/skills/pob2/SKILL.md";
      const original = readRoomFile(room, changed);
      writeRoomFile(room, changed, "locally edited\n");

      const quiet = await run(room, ["lang", "--json"], ONLINE);
      assert.equal(quiet.result.exitCode, 0, quiet.result.stderr);
      assert.equal(quiet.result.stderr, "");
      assert.deepEqual(quiet.diff, NO_DIFF);

      // The suite's own POB2_OFFLINE=1: no scan, no notice, no watermark.
      const offline = await run(room, ["lang"]);
      assert.equal(offline.result.exitCode, 0, offline.result.stderr);
      assert.equal(offline.result.stderr, "");
      assert.deepEqual(offline.diff, NO_DIFF);

      const text = await run(room, ["lang"], ONLINE);
      assert.equal(text.result.exitCode, 0, text.result.stderr);
      const [readyStamp = "", backup = "", ...runtimeFiles] = addedFiles(text.diff);
      assert.equal(readyStamp, `rt/.ready-${ctx.version}`);
      assert.match(backup, skillBackupPattern("global-claude"));
      assert.deepEqual(runtimeFiles, ["rt/changelog_seen.txt", "rt/skill_synced_version.txt"]);
      assert.deepEqual([text.diff.changed, text.diff.removed], [[changed], []]);
      assert.equal(readRoomFile(room, backup), "locally edited\n");
      assert.equal(readRoomFile(room, changed), original);
      const notice = normalizeOutput(text.result.stderr, [], normalizeContext(ctx, room));
      assert.equal(
        notice.text,
        "[pob2] Auto-refreshed global agent skill: <ROOM>/userhome/.claude/skills/pob2\n",
      );

      const settled = await run(room, ["lang"], ONLINE);
      assert.equal(settled.result.stderr, "");
      assert.deepEqual(settled.diff, NO_DIFF);

      // This version has checked: a later edit waits for the next version or `pob2 setup`.
      writeRoomFile(room, changed, "edited again\n");
      const recorded = await run(room, ["lang"], ONLINE);
      assert.equal(recorded.result.stderr, "");
      assert.deepEqual(recorded.diff, NO_DIFF);
    });
  });

  // The Trade2 snapshot and the waystone bricks ship under the bundle's assets. An asset root the
  // user names replaces the bundle's: a command says what that directory lacks and never answers
  // from the copy next to the binary.
  describe("an assets directory without the Trade2 snapshot and the waystone bricks", () => {
    const ASSETS = "bare-assets";
    // What the asset locator requires of a root, and none of the data the commands below read.
    const BARE_ASSETS = {
      [`cwd/${ASSETS}/lua/headless_runner.lua`]: "{}",
      [`cwd/${ASSETS}/data/mechanics_facts.json`]: "{}",
      [`cwd/${ASSETS}/data/modsview_weights.json.gz`]: "{}",
    };

    async function refusal(
      roomName: string,
      argv: readonly string[],
    ): Promise<{ exitCode: number | null; code: unknown; answer: string }> {
      const room = createRoom(stage, roomName);
      seedRoom(room, BARE_ASSETS);
      const { result, diff } = await run(room, argv, {
        POB2_ASSETS_DIR: path.join(room.cwd, ASSETS),
      });
      assert.equal(result.stderr, "");
      assert.deepEqual(diff, NO_DIFF);
      return {
        exitCode: result.exitCode,
        code: readJsonPath(parseJson(result), "code"),
        answer: normalizeOutput(result.stdout, [], normalizeContext(ctx, room)).text,
      };
    }

    it("tablet plan reports the missing snapshot and names that directory", async () => {
      const { exitCode, code, answer } = await refusal("bare-assets-tablet-plan", [
        "tablet",
        "plan",
        "--strategy",
        "breach",
        "--slots",
        "3",
        "--json",
      ]);
      assert.deepEqual([exitCode, code], [5, "POE2-ASSET-NOT-FOUND"], answer);
      assert.ok(answer.includes(`'<ROOM>/cwd/${ASSETS}/data/trade2_meta'`), answer);
      assert.ok(!answer.includes("<APP>"), answer);
    });

    it("regex waystone reports the missing bricks and names that file", async () => {
      const { exitCode, code, answer } = await refusal("bare-assets-regex-waystone", [
        "regex",
        "waystone",
        "--list",
        "--json",
      ]);
      assert.deepEqual([exitCode, code], [5, "POE2-ASSET-NOT-FOUND"], answer);
      assert.ok(answer.includes(`'<ROOM>/cwd/${ASSETS}/data/waystone_bricks.json'`), answer);
      assert.ok(!answer.includes("<APP>"), answer);
    });

    // With the bundle's snapshot this command answers offline (case trade-stats-json). Without
    // one it has only the network to ask, which offline mode refuses.
    it("trade stats is refused offline, with no snapshot to answer from", async () => {
      const { exitCode, code, answer } = await refusal("bare-assets-trade-stats", [
        "trade",
        "stats",
        "maximum Life",
        "--limit",
        "2",
        "--json",
      ]);
      assert.deepEqual([exitCode, code], [1, "POE2-OFFLINE-BLOCKED"], answer);
      assert.ok(!answer.includes("<APP>"), answer);
    });
  });

  describe("coverage", () => {
    it("sees every command help registers answer, or states why it cannot", async () => {
      const { result } = await run(createRoom(stage, "coverage"), ["help", "--json"]);
      assert.equal(result.exitCode, 0, result.stderr);
      const units = listCommandUnits(parseJson(result));
      assert.deepEqual(
        shapeOnlyUnits(ALL_CASES, units),
        [],
        "commands with a shape golden and no text-mode case with a full golden: nothing pins their values",
      );
      const answered = answeredUnits(ALL_CASES, units);
      for (const unit of ANSWERED_OUTSIDE_TABLE) {
        answered.add(unit);
      }
      assert.deepEqual(
        units.filter((unit) => !answered.has(unit) && !Object.hasOwn(NO_ANSWER, unit)),
        [],
        "registered commands with neither a case that exits 0 nor a reason in NO_ANSWER (src/coverage.ts)",
      );
      assert.deepEqual(
        Object.keys(NO_ANSWER).filter((unit) => answered.has(unit) || !units.includes(unit)),
        [],
        "NO_ANSWER entries that a case answers now, or that name a command help no longer registers",
      );
    });
  });

  describe("purity", () => {
    it("dials out for no command while POB2_OFFLINE=1 (proxy tripwire)", async () => {
      // Every command above ran with this listener as its proxy, the ones outside the table too.
      await nextTurn();
      assert.deepEqual(tripwire.requests(), [], "commands reached for the network");
      assert.equal(tripwire.connections(), 0);
    });

    it("the tripwire does see a request once offline mode is off", async () => {
      // The control for the test above, on a listener of its own. With the proxy honoured the
      // request ends at the loopback listener; only a binary that ignores its proxy would reach
      // the real host.
      const control = await startTripwire();
      try {
        const room = createRoom(stage, "tripwire-control");
        const result = await runInRoom(stage.exe, ["update", "--check", "--cli", "--json"], room, {
          env: buildRoomEnv(room, {
            platform: ctx.platform,
            overlay: { ...tripwireEnv(control), POB2_OFFLINE: undefined },
          }),
        });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(readJsonPath(parseJson(result), "cli.latest"), null);
        assert.ok(control.connections() >= 1, "the release check never reached the proxy");
        assert.match(control.requests()[0] ?? "", /^CONNECT \S+:443 HTTP\/1\.1$/);
      } finally {
        await control.close();
      }
    });

    it("starts no daemon", () => {
      assert.deepEqual(recordedDaemons(stage), [], "rooms whose runtime directory names a daemon");
    });

    it("leaves its own bundle directory untouched", () => {
      assert.deepEqual(diffTrees(bundleBefore, snapshotTree(stage.appDir, "stat")), NO_DIFF);
    });
  });
});
