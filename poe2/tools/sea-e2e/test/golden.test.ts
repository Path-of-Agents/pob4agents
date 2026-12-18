// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  ACCEPT_HINT,
  checkGolden,
  describeFirstDifference,
  describeShapeDifference,
  goldenFileName,
  pruneGoldens,
  readGolden,
} from "../src/golden.js";

describe("checkGolden", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sea-e2e-golden-"));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("passes on equal text, also when the checkout stored the golden with CRLF", () => {
    fs.writeFileSync(path.join(dir, goldenFileName("crlf", "stdout")), "a\r\nb\r\n", "utf8");
    assert.equal(
      checkGolden({ dir, id: "crlf", part: "stdout", actual: "a\nb\n", mode: "check" }),
      null,
    );
  });

  it("reports a difference and never writes in check mode", () => {
    const file = path.join(dir, goldenFileName("diff", "stderr"));
    fs.writeFileSync(file, "one\ntwo\nthree\n", "utf8");
    const problem = checkGolden({
      dir,
      id: "diff",
      part: "stderr",
      actual: "one\nTWO\nthree\n",
      mode: "check",
    });
    assert.match(problem ?? "", /stderr differs from golden diff\.stderr\.txt/);
    assert.match(problem ?? "", /first difference at line 2/);
    assert.match(problem ?? "", /\(- golden, 4 lines; \+ output, 4 lines\)/);
    assert.match(problem ?? "", /- two\n {2}\+ TWO/);
    assert.equal(fs.readFileSync(file, "utf8"), "one\ntwo\nthree\n");
  });

  it("reports a missing golden and does not create it in check mode", () => {
    const problem = checkGolden({
      dir,
      id: "absent",
      part: "stdout",
      actual: "x\n",
      mode: "check",
    });
    assert.match(problem ?? "", /golden absent\.stdout\.txt is missing/);
    assert.equal(fs.existsSync(path.join(dir, goldenFileName("absent", "stdout"))), false);
  });

  it("keeps the shape of a JSON answer in a file of its own", () => {
    assert.equal(goldenFileName("plan", "stdout.shape"), "plan.stdout.shape.txt");
    const shape = { dir, id: "plan", part: "stdout.shape", actual: "ok: boolean\n" } as const;
    assert.match(
      checkGolden({ ...shape, mode: "check" }) ?? "",
      /^stdout\.shape: golden plan\.stdout\.shape\.txt is missing$/,
    );
    assert.equal(checkGolden({ ...shape, mode: "update" }), null);
    assert.equal(readGolden(dir, "plan", "stdout.shape"), "ok: boolean\n");
    assert.equal(readGolden(dir, "plan", "stdout"), null);
    assert.equal(
      checkGolden({ ...shape, actual: "cost: number\nok: string\n", mode: "check" }),
      "stdout.shape differs from golden plan.stdout.shape.txt: " +
        "1 removed, 2 added (- golden, + output)\n  + cost: number\n  - ok: boolean\n  + ok: string",
    );
  });

  it("writes a new or changed golden in update mode, and leaves an equal one alone", () => {
    const file = path.join(dir, goldenFileName("fresh", "stdout"));
    assert.equal(
      checkGolden({ dir, id: "fresh", part: "stdout", actual: "v1\n", mode: "update" }),
      null,
    );
    assert.equal(fs.readFileSync(file, "utf8"), "v1\n");
    const firstWrite = fs.statSync(file).mtimeMs;
    assert.equal(
      checkGolden({ dir, id: "fresh", part: "stdout", actual: "v1\n", mode: "update" }),
      null,
    );
    assert.equal(fs.statSync(file).mtimeMs, firstWrite);
    checkGolden({ dir, id: "fresh", part: "stdout", actual: "v2\n", mode: "update" });
    assert.equal(fs.readFileSync(file, "utf8"), "v2\n");
  });
});

describe("pruneGoldens", () => {
  it("deletes the files no case reads, keeps the rest, and shrugs at a missing directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sea-e2e-prune-"));
    try {
      for (const name of ["kept.stdout.txt", "orphan.stdout.txt", "orphan.stderr.txt"]) {
        fs.writeFileSync(path.join(dir, name), "x\n", "utf8");
      }
      assert.deepEqual(pruneGoldens(dir, new Set(["kept.stdout.txt", "absent.stdout.txt"])), [
        "orphan.stderr.txt",
        "orphan.stdout.txt",
      ]);
      assert.deepEqual(fs.readdirSync(dir), ["kept.stdout.txt"]);
      assert.deepEqual(pruneGoldens(path.join(dir, "nowhere"), new Set()), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("describeFirstDifference", () => {
  it("names the line where a longer or shorter output departs", () => {
    assert.match(
      describeFirstDifference("a\nb\n", "a\nb\nc\n"),
      /line 3 .*\n {4}a\n {4}b\n {2}- \n {2}\+ c/,
    );
    assert.match(describeFirstDifference("a\nb", "a"), /- b\n {2}\+ <end of output>/);
  });

  it("names the two sides it is given", () => {
    assert.match(
      describeFirstDifference("a", "a\nb", ["without", "with"]),
      /\(- without, 1 lines; \+ with, 2 lines\)\n {4}a\n {2}- <end of without>\n {2}\+ b/,
    );
  });
});

describe("describeShapeDifference", () => {
  const golden = "cost: number\nname: string\nok: boolean\nrows: array\nrows[]: object\n";

  it("lists every key that went and came, the golden line of a changed type first", () => {
    const output = "cost: null | number\nok: boolean\nrows: array\nrows[]: string\ntier: string\n";
    assert.equal(
      describeShapeDifference(golden, output),
      [
        "3 removed, 3 added (- golden, + output)",
        "  - cost: number",
        "  + cost: null | number",
        "  - name: string",
        "  - rows[]: object",
        "  + rows[]: string",
        "  + tier: string",
      ].join("\n"),
    );
  });

  it("counts what it does not list once the list gets long", () => {
    const keys = Array.from({ length: 45 }, (_, index) => `k${String(index).padStart(2, "0")}`);
    const output = keys.map((key) => `${key}: number\n`).join("");
    const report = describeShapeDifference("ok: boolean\n", output).split("\n");
    assert.equal(report[0], "1 removed, 45 added (- golden, + output)");
    assert.equal(report.length, 42);
    assert.equal(report[40], "  + k39: number");
    assert.equal(report[41], "  ... and 6 more");
  });

  it("falls back to the first difference when only the order of the lines differs", () => {
    assert.match(
      describeShapeDifference("a: number\nb: number\n", "b: number\na: number\n"),
      /^first difference at line 1 /,
    );
  });
});

describe("ACCEPT_HINT", () => {
  it("names the one command that re-records, and what it does not change", () => {
    assert.match(ACCEPT_HINT, /`pnpm sea-e2e:update` in poe2\//);
    assert.match(
      ACCEPT_HINT,
      /exit code, JSON fact, catalog floor, declared write or file content/,
    );
  });
});
