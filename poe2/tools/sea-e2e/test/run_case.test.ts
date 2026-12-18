// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  type E2eCase,
  EMPTY,
  fileText,
  GOLDEN,
  groupCases,
  JSON_SHAPE,
  matching,
  stdoutOf,
} from "../src/case_types.js";
import { createRoom, type Stage } from "../src/clean_room.js";
import { ACCEPT_HINT, goldenFileName } from "../src/golden.js";
import {
  type CaseContext,
  checkCatalogFloor,
  checkJsonFact,
  checkJsonOutput,
  checkWrites,
  describeFailure,
  describeProxyEffect,
  explainProxyEffect,
  readJsonPath,
  reportRerun,
  runCase,
} from "../src/run_case.js";

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sea-e2e-case-")));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("JSON facts", () => {
  const doc = { ok: true, cli: { latest: null }, builds: [{ name: "a" }, { name: "b" }] };

  it("reads dot paths through objects and arrays", () => {
    assert.equal(readJsonPath(doc, "cli.latest"), null);
    assert.equal(readJsonPath(doc, "builds.1.name"), "b");
    assert.equal(readJsonPath(doc, "builds.name"), undefined);
    assert.equal(readJsonPath(doc, "ok.deeper"), undefined);
    assert.equal(readJsonPath(doc, "toString"), undefined);
  });

  it("compares exact values, and strings against a pattern", () => {
    assert.equal(checkJsonFact(doc, "ok", true), null);
    assert.equal(checkJsonFact(doc, "builds.0.name", /^a$/), null);
    assert.match(checkJsonFact(doc, "ok", "true") ?? "", /expected "true", got true/);
    assert.match(checkJsonFact(doc, "cli.latest", /x/) ?? "", /expected a string matching/);
    assert.match(checkJsonFact(doc, "missing", null) ?? "", /expected null, got undefined/);
  });

  it("requires the PoE2 envelope on every --json answer", () => {
    assert.deepEqual(checkJsonOutput('{"ok":true,"game":"poe2"}', {}), []);
    assert.match(checkJsonOutput("not json", {}).join(), /stdout is not JSON/);
    assert.match(checkJsonOutput("[1]", {}).join(), /not an object/);
    assert.match(checkJsonOutput('{"ok":true,"game":"poe1"}', {}).join(), /json game/);
    assert.match(checkJsonOutput('{"game":"poe2"}', {}).join(), /json ok/);
    assert.match(
      checkJsonOutput('{"ok":false,"game":"poe2"}', { ok: true }).join(),
      /json ok: expected true/,
    );
  });
});

describe("checkWrites", () => {
  const none = { added: [], changed: [], removed: [] };

  it("accepts exactly the declared paths and the directories leading to them", () => {
    const diff = {
      ...none,
      added: ["rt/memory/", "rt/memory/memory.json"],
      changed: ["rt/seen.txt"],
    };
    assert.deepEqual(checkWrites(diff, ["rt/memory/memory.json", "rt/seen.txt"]), []);
    assert.deepEqual(checkWrites({ ...none, added: ["rt/engine/"] }, ["rt/engine/"]), []);
  });

  it("reports an undeclared write, a missing one and a removal", () => {
    assert.deepEqual(
      checkWrites({ ...none, added: ["userhome/.cache/", "userhome/.cache/x"] }, []),
      [
        "wrote 'userhome/.cache/', which the case does not declare",
        "wrote 'userhome/.cache/x', which the case does not declare",
      ],
    );
    assert.deepEqual(checkWrites(none, ["rt/config.json"]), [
      "declared write 'rt/config.json' did not happen",
    ]);
    assert.deepEqual(checkWrites({ ...none, removed: ["cwd/build.xml"] }, []), [
      "removed 'cwd/build.xml'",
    ]);
  });

  it("lets * stand for part of one path segment, never for a separator", () => {
    const cache = {
      ...none,
      added: [
        "rt/cache/",
        "rt/cache/overlay/",
        "rt/cache/overlay/1_0/",
        "rt/cache/overlay/1_0/tree.0a1b.lua",
      ],
    };
    assert.deepEqual(checkWrites(cache, ["rt/cache/overlay/*/tree.*.lua"]), []);
    assert.deepEqual(checkWrites(cache, ["rt/cache/*/tree.*.lua"]), [
      "wrote 'rt/cache/', which the case does not declare",
      "wrote 'rt/cache/overlay/', which the case does not declare",
      "wrote 'rt/cache/overlay/1_0/', which the case does not declare",
      "wrote 'rt/cache/overlay/1_0/tree.0a1b.lua', which the case does not declare",
      "declared write 'rt/cache/*/tree.*.lua' did not happen",
    ]);
    assert.deepEqual(checkWrites({ ...none, added: ["rt/a.b.json"] }, ["rt/a?b.json"]), [
      "wrote 'rt/a.b.json', which the case does not declare",
      "declared write 'rt/a?b.json' did not happen",
    ]);
  });
});

describe("groupCases", () => {
  it("gives each case a room unless cases share one, keeping table order", () => {
    const make = (id: string, room?: string): E2eCase => ({
      id,
      area: "x",
      argv: [],
      exit: 0,
      stdout: EMPTY,
      ...(room !== undefined ? { room } : {}),
    });
    const groups = groupCases([make("a"), make("b", "shared"), make("c"), make("d", "shared")]);
    assert.deepEqual(
      groups.map((group) => [group.room, group.cases.map((item) => item.id)]),
      [
        ["a", ["a"]],
        ["shared", ["b", "d"]],
        ["c", ["c"]],
      ],
    );
  });
});

describe("runCase, with Node.js standing in for the binary", () => {
  const stageDir = path.join(scratch, "stage");
  fs.mkdirSync(path.join(stageDir, "rooms"), { recursive: true });
  const stage: Stage = {
    dir: stageDir,
    appDir: path.join(stageDir, "app"),
    exe: process.execPath,
    dirSpellings: [stageDir],
  };
  const goldens = path.join(scratch, "goldens");
  const ctx: CaseContext = {
    stage,
    goldenDir: goldens,
    mode: "check",
    version: "9.8.7",
    platform: process.platform,
  };
  let roomCount = 0;
  const run = (item: E2eCase, mode: CaseContext["mode"] = "check") => {
    roomCount += 1;
    return runCase(item, createRoom(stage, `room-${roomCount}`), { ...ctx, mode });
  };
  const script = (body: string, ...rest: string[]): string[] => ["-e", body, "--", ...rest];
  const base = { area: "unit", exit: 0, stdout: EMPTY } as const;

  it("passes a command that meets every expectation", async () => {
    const body =
      "const fs = require('node:fs');" +
      "fs.writeFileSync(process.env.POB2_RUNTIME_DIR + '/state.json', '{}');" +
      "console.log(JSON.stringify({ok: true, game: 'poe2', version: '9.8.7', dir: process.cwd()}, null, 2));";
    const item: E2eCase = {
      ...base,
      id: "meets",
      argv: script(body, "--json"),
      stdout: GOLDEN,
      json: { ok: true },
      scrub: ["version"],
      writes: ["rt/state.json"],
    };
    assert.match((await run(item)).problems.join("\n"), /golden meets\.stdout\.txt is missing/);
    assert.deepEqual((await run(item, "update")).problems, []);
    assert.equal(
      fs.readFileSync(path.join(goldens, goldenFileName("meets", "stdout")), "utf8"),
      '{\n  "ok": true,\n  "game": "poe2",\n  "version": "<VERSION>",\n  "dir": "<ROOM>/cwd"\n}\n',
    );
    assert.deepEqual((await run(item)).problems, []);
  });

  it("lists every miss of one command together", async () => {
    const body =
      "const fs = require('node:fs');" +
      "fs.writeFileSync(process.env.HOME + '/leak.bak', 'x');" +
      "console.log('SECRET unexpected'); console.error('noise'); process.exitCode = 3;";
    const outcome = await run({
      ...base,
      id: "misses",
      argv: script(body),
      forbid: ["SECRET"],
      scrub: ["today"],
      writes: ["rt/never.json"],
    });
    assert.deepEqual(
      outcome.problems.map((problem) => problem.replace(/[:;,].*$/s, "")),
      [
        "exit code",
        "stdout",
        "stderr",
        "scrub today matched nothing",
        "output echoes forbidden text 'SECRET'",
        "wrote 'userhome/leak.bak'",
        "declared write 'rt/never.json' did not happen",
      ],
    );
  });

  it("checks patterns for output that changes by design", async () => {
    const item: E2eCase = {
      ...base,
      id: "patterns",
      argv: script("console.log('notes for 1.2.3')"),
      stdout: matching(/^notes for /, /absent/),
    };
    assert.deepEqual((await run(item)).problems, [
      "stdout: no match for /absent/ in: notes for 1.2.3\n",
    ]);
  });

  it("compares a JSON answer by its shape, whatever the values", async () => {
    const print = (doc: string): string => `console.log(JSON.stringify(${doc}, null, 2));`;
    const item: E2eCase = {
      ...base,
      id: "shaped",
      argv: script(
        print("{ok: true, game: 'poe2', count: 2, rows: [{name: 'a', cost: 1.5}]}"),
        "--json",
      ),
      stdout: JSON_SHAPE,
      json: { ok: true },
    };
    assert.match(
      (await run(item)).problems.join("\n"),
      /^stdout\.shape: golden shaped\.stdout\.shape\.txt is missing$/,
    );
    assert.deepEqual((await run(item, "update")).problems, []);
    assert.equal(
      fs.readFileSync(path.join(goldens, goldenFileName("shaped", "stdout.shape")), "utf8"),
      "count: number\ngame: string\nok: boolean\nrows: array\nrows[]: object\n" +
        "rows[].cost: number\nrows[].name: string\n",
    );
    assert.equal(fs.existsSync(path.join(goldens, goldenFileName("shaped", "stdout"))), false);

    const otherData =
      "{ok: true, game: 'poe2', count: 7, rows: [{name: 'b', cost: 9}, {name: 'c', cost: 0}]}";
    assert.deepEqual(
      (await run({ ...item, argv: script(print(otherData), "--json") })).problems,
      [],
    );
    const renamed = "{ok: true, game: 'poe2', count: 2, rows: [{title: 'a', cost: '1.5'}]}";
    const changed = await run({ ...item, argv: script(print(renamed), "--json") });
    assert.deepEqual(changed.problems, [
      "stdout.shape differs from golden shaped.stdout.shape.txt: " +
        "2 removed, 2 added (- golden, + output)\n" +
        "  - rows[].cost: number\n  + rows[].cost: string\n" +
        "  - rows[].name: string\n  + rows[].title: string",
    ]);

    const notJson = await run({ ...item, argv: script("console.log('plain text')", "--json") });
    assert.match(
      notJson.problems.join("\n"),
      /stdout\.shape: stdout is not JSON, so it has no shape/,
    );
  });

  it("checks the content of a written file against a text or an earlier golden", async () => {
    const source: E2eCase = {
      ...base,
      id: "printed",
      argv: script("console.log('pob2 9.8.7 (poe2)\\nfrom ' + process.cwd())"),
      stdout: GOLDEN,
      scrub: ["version"],
    };
    assert.deepEqual((await run(source, "update")).problems, []);
    const write = (text: string): string[] =>
      script(`require('node:fs').writeFileSync('out.txt', ${text})`);
    const item: E2eCase = {
      ...base,
      id: "written",
      argv: write("'pob2 9.8.7 (poe2)\\nfrom ' + process.cwd() + '\\n'"),
      writes: ["cwd/out.txt"],
      files: { "cwd/out.txt": stdoutOf(source) },
    };
    assert.deepEqual((await run(item)).problems, []);
    assert.deepEqual((await run({ ...item, files: { "cwd/out.txt": fileText("x") } })).problems, [
      "file 'cwd/out.txt' differs from the text the case expects: " +
        "first difference at line 1 (- expected, 1 lines; + file, 3 lines)\n" +
        "  - x\n  + pob2 9.8.7 (poe2)",
    ]);
    const truncated = await run({ ...item, argv: write("'pob2 9.8.7 (poe2)\\n'") });
    assert.match(
      truncated.problems.join("\n"),
      /^file 'cwd\/out\.txt' differs from golden printed\.stdout\.txt \(what case printed prints\)/,
    );
    const missing = await run({ ...item, argv: script(""), writes: [] });
    assert.deepEqual(missing.problems, ["file 'cwd/out.txt' was not written"]);
  });

  it("ends a failure report with how to accept the change, whatever failed", async () => {
    const outcome = await run({ ...base, id: "exit-only", argv: script("process.exitCode = 4") });
    assert.deepEqual(outcome.problems, ["exit code: expected 0, got 4"]);
    const report = describeFailure("exit-only (pob2 x)", outcome.problems);
    assert.equal(report, `exit-only (pob2 x):\nexit code: expected 0, got 4\n${ACCEPT_HINT}`);
  });

  it("holds the catalog count a scrub hides over the floor of the case", async () => {
    const print = (count: number): string =>
      `console.log('{"ok": true, "game": "poe2", "totalInCatalog": ${count}}')`;
    const item: E2eCase = {
      ...base,
      id: "catalog",
      argv: script(print(318), "--json"),
      stdout: GOLDEN,
      scrub: ["catalogTotal"],
      catalogFloor: 150,
    };
    assert.deepEqual((await run(item, "update")).problems, []);
    assert.equal(
      fs.readFileSync(path.join(goldens, goldenFileName("catalog", "stdout")), "utf8"),
      '{"ok": true, "game": "poe2", "totalInCatalog": "<COUNT>"}\n',
    );
    assert.deepEqual((await run({ ...item, argv: script(print(150), "--json") })).problems, []);
    // The golden is the same for any count: only the floor sees a catalog that loads short.
    assert.deepEqual((await run({ ...item, argv: script(print(12), "--json") })).problems, [
      "catalog count 12 is under the floor of 150 the case declares",
    ]);
    assert.deepEqual(checkCatalogFloor(150, [960, 149, 3]), [
      "catalog count 149 is under the floor of 150 the case declares",
      "catalog count 3 is under the floor of 150 the case declares",
    ]);
    assert.deepEqual(checkCatalogFloor(150, []), [
      "catalogFloor is declared, but the catalogTotal scrub hid no count",
    ]);
  });

  it("runs a failed command again with a closed port as its proxy and shows what differs", async () => {
    const body =
      "if (process.env.POB2_PROXY === 'http://127.0.0.1:9') { console.log('answered'); process.exitCode = 7; }" +
      " else { console.log(['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'SEA_E2E_KEPT'].map((name) => process.env[name]).join(' ')); }";
    const first: E2eCase = { ...base, id: "seeds", argv: script("") };
    const item: E2eCase = {
      ...base,
      id: "proxied",
      argv: script(body),
      stdout: matching(/refused/),
    };
    roomCount += 1;
    const tripwired = {
      ...ctx,
      env: { POB2_PROXY: "http://127.0.0.1:9", SEA_E2E_KEPT: "kept" },
    };
    const outcome = await runCase(item, createRoom(stage, `room-${roomCount}`), tripwired);
    assert.equal(outcome.view.exitCode, 7);
    const closed = "http://127.0.0.1:1";
    const effect = await explainProxyEffect(
      [first, item],
      item,
      outcome.view,
      createRoom(stage, "rerun-proxied"),
      tripwired,
      closed,
    );
    assert.equal(
      effect,
      "Run again with the proxy variables pointing at a closed port, the command differs " +
        "(because of what the tripwire listener answers, or in a value that changes on every " +
        "run): exit code 0 with the closed port, 7 with the tripwire; stdout differs, " +
        "first difference at line 1 (- closed port, 2 lines; + tripwire, 2 lines)\n" +
        `  - ${closed} ${closed} ${closed} kept\n  + answered`,
    );
    const same = { exitCode: 1, stdout: "a\n", stderr: "" };
    assert.match(
      describeProxyEffect(same, same),
      /what the tripwire listener answers is not the cause/,
    );
  });

  it("does not take the pid in a Node warning for a difference between two runs", () => {
    const warned = (pid: number, hint = "pob2 --trace-warnings ..."): string =>
      `(node:${pid}) Warning: Code cache data rejected.\n` +
      `(Use \`${hint}\` to show where the warning was created)\n`;
    const view = (stderr: string) => ({ exitCode: 0, stdout: "answer\n", stderr });
    assert.equal(
      describeProxyEffect(view(warned(292)), view(warned(300))),
      "Run again with the proxy variables pointing at a closed port, the command gives the " +
        "same exit code, stdout and stderr: what the tripwire listener answers is not the cause.",
    );
    // Anything else that differs is still shown, beside the blanked pid.
    assert.match(
      describeProxyEffect(view(warned(292)), view(warned(300, "node --trace-warnings ..."))),
      /stderr differs, first difference at line 2 .*\n {4}\(node:<PID>\) Warning: Code cache data rejected\.\n {2}- \(Use `node /,
    );
    // A timing in an answer whose case scrubs nothing (one compared by shape) is no difference
    // either; a value the suite has no per-run rule for is one.
    const timed = (ms: number, count: number) => ({
      exitCode: 0,
      stdout: `{\n  "elapsedMs": ${ms},\n  "count": ${count}\n}\n`,
      stderr: "",
    });
    assert.match(describeProxyEffect(timed(25.703, 2), timed(24.949, 2)), /gives the same exit/);
    assert.match(
      describeProxyEffect(timed(25.703, 2), timed(24.949, 3)),
      /stdout differs, first difference at line 3 .*\n {4}\{\n {4} {2}"elapsedMs": "<ELAPSED_MS>",\n {2}- {3}"count": 3,?\n {2}\+ {3}"count": 2/,
    );
    // The pid counts only where Node puts it: at the head of a line of stderr.
    const inStdout = (pid: number) => ({ exitCode: 0, stdout: `(node:${pid}) x\n`, stderr: "" });
    assert.match(describeProxyEffect(inStdout(1), inStdout(2)), /stdout differs/);
    assert.match(
      describeProxyEffect(view("pid (node:1) late\n"), view("pid (node:2) late\n")),
      /stderr differs/,
    );
  });

  it("keeps the problems of a command when running it again fails", async () => {
    const item: E2eCase = { ...base, id: "unstartable", argv: script("") };
    const gone = { ...stage, exe: path.join(scratch, "no-such-binary") };
    const line = await reportRerun(() =>
      explainProxyEffect(
        [item],
        item,
        { exitCode: 0, stdout: "", stderr: "" },
        createRoom(stage, "rerun-unstartable"),
        { ...ctx, stage: gone },
        "http://127.0.0.1:1",
      ),
    );
    assert.match(
      line,
      /^The run with a closed port as its proxy failed itself, so it explains nothing: Could not run .*no-such-binary: /,
    );
    const report = describeFailure("unstartable (pob2 x)", ["exit code: expected 0, got 4", line]);
    assert.match(
      report,
      /^unstartable \(pob2 x\):\nexit code: expected 0, got 4\nThe run with a closed port/,
    );
    assert.equal(await reportRerun(async () => "the same"), "the same");
    assert.equal(
      await reportRerun(() => Promise.reject("not an Error")),
      "The run with a closed port as its proxy failed itself, so it explains nothing: not an Error",
    );
  });

  it("fails JSON facts on a command that printed no JSON answer, and reports a timeout", async () => {
    const silent = await run({ ...base, id: "silent", argv: script(""), json: { ok: true } });
    assert.match(silent.problems.join("\n"), /printed no --json answer/);
    roomCount += 1;
    const slow = await runCase(
      { ...base, id: "slow", argv: script("setInterval(() => {}, 1000)") },
      createRoom(stage, `room-${roomCount}`),
      { ...ctx, timeoutMs: 300 },
    );
    assert.match(slow.problems.join("\n"), /timed out after \d+ ms/);
  });
});
