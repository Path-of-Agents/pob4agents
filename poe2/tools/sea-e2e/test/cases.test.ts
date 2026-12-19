// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  BINARY_ENV,
  defaultBinaryPath,
  findWorkspaceRoot,
  goldenDir,
  MissingBinaryError,
  readBundledSkillFiles,
  readProductVersion,
  resolveBinary,
} from "../src/binary.js";
import { groupCases, RERUN_ROOM_PREFIX } from "../src/case_types.js";
import { ALL_CASES, EXTRA_GOLDENS, expectedGoldenNames } from "../src/cases.js";
import { KNOWN_DEFECTS } from "../src/known_defects.js";

describe("case table", () => {
  it("gives every case a unique slug that can name a room and a golden", () => {
    const ids = ALL_CASES.map((item) => item.id);
    assert.deepEqual(
      ids.filter((id, index) => ids.indexOf(id) !== index),
      [],
    );
    for (const item of ALL_CASES) {
      assert.match(item.id, /^[a-z0-9][a-z0-9-]*$/);
      assert.match(item.room ?? item.id, /^[a-z0-9][a-z0-9-]*$/);
      assert.ok(item.area.length > 0, item.id);
    }
    const rooms = groupCases(ALL_CASES).filter((group) => group.cases.length > 1);
    const clash = rooms.filter((group) => ids.includes(group.room));
    assert.deepEqual(clash, [], "a shared room is named like a case");
    assert.deepEqual(
      groupCases(ALL_CASES).filter((group) => group.room.startsWith(RERUN_ROOM_PREFIX)),
      [],
      "the runner keeps this prefix for the rooms it runs a failed case in again",
    );
  });

  it("compares by shape only a --json answer that also pins facts, with no scrub", () => {
    const shaped = ALL_CASES.filter((item) => item.stdout.kind === "shape");
    assert.ok(shaped.length > 0);
    for (const item of shaped) {
      assert.ok(item.argv.includes("--json"), `${item.id}: a shape needs a --json answer`);
      assert.equal(item.exit, 0, `${item.id}: an error answer is small enough for a full golden`);
      assert.equal(item.json?.ok, true, `${item.id}: a shape pins no value, so facts must`);
      assert.ok(Object.keys(item.json ?? {}).length > 1, `${item.id}: ok alone pins too little`);
      // The shape is taken from the raw output, so a scrub would have nothing to act on.
      assert.equal(item.scrub, undefined, item.id);
    }
  });

  it("gives every case that hides a catalog count a floor for it, and no other case one", () => {
    const hiding = ALL_CASES.filter((item) => item.scrub?.includes("catalogTotal") === true);
    assert.ok(hiding.length > 0);
    for (const item of hiding) {
      const floor = item.catalogFloor;
      assert.ok(floor !== undefined && Number.isInteger(floor) && floor > 0, item.id);
    }
    assert.deepEqual(
      ALL_CASES.filter((item) => item.catalogFloor !== undefined && !hiding.includes(item)),
      [],
      "a floor without the catalogTotal scrub has no count to hold",
    );
  });

  it("checks file content only of declared writes, against goldens an earlier case records", () => {
    const seen = new Map<string, (typeof ALL_CASES)[number]>();
    let checked = 0;
    for (const item of ALL_CASES) {
      for (const [rel, expectation] of Object.entries(item.files ?? {})) {
        checked += 1;
        assert.ok(item.writes?.includes(rel), `${item.id}: ${rel} is not a declared write`);
        if (expectation.kind === "stdout-of") {
          const source = seen.get(expectation.source.id);
          assert.ok(source !== undefined, `${item.id}: ${expectation.source.id} must come first`);
          assert.equal(source.stdout.kind, "golden", `${item.id}: ${source.id} has no full golden`);
          assert.deepEqual(expectation.source.scrub, source.scrub, item.id);
        }
      }
      seen.set(item.id, item);
    }
    assert.ok(checked >= 2, "the --out and --xml-out cases assert what they write");
  });

  it("holds no command that reads the clipboard, loads a build or serves", () => {
    const banned = new Set(["--clipboard", "--load", "serve", "bootstrap", "_daemon", "_lua-host"]);
    for (const item of ALL_CASES) {
      assert.deepEqual(
        item.argv.filter((arg) => banned.has(arg)),
        [],
        item.id,
      );
    }
  });

  it("lets a case's environment lift POB2_OFFLINE and change nothing else", () => {
    for (const item of ALL_CASES) {
      for (const [name, value] of Object.entries(item.env ?? {})) {
        assert.equal(name, "POB2_OFFLINE", item.id);
        assert.equal(value, undefined, item.id);
      }
    }
  });

  it("declares writes and seeds as room-relative paths under a room directory", () => {
    for (const item of ALL_CASES) {
      for (const rel of [...(item.writes ?? []), ...Object.keys(item.seed ?? {})]) {
        assert.match(rel, /^(?:rt|cwd|userhome|tmp)\/[^\\]+$/, `${item.id}: ${rel}`);
      }
    }
  });

  it("has a committed golden for every golden expectation, and no golden without a case", () => {
    const expected = expectedGoldenNames();
    assert.ok(EXTRA_GOLDENS.every((name) => expected.has(name)));
    const present = new Set(fs.readdirSync(goldenDir()));
    assert.deepEqual(
      [...expected].filter((name) => !present.has(name)),
      [],
      "goldens missing; run `pnpm sea-e2e:update` in poe2/",
    );
    assert.deepEqual(
      [...present].filter((name) => !expected.has(name)),
      [],
      "goldens no case reads; `pnpm sea-e2e:update` deletes them",
    );
  });

  it("keeps machine paths and volatile values out of the goldens", () => {
    const dir = goldenDir();
    // A drive letter stands alone; `one of:\n` inside a JSON string is not a path.
    const leak =
      /(?<![A-Za-z0-9])[A-Za-z]:\\|\/(?:Users|home|private|var|tmp)\/|pob2-sea-e2e-|\\\\/;
    for (const name of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, name), "utf8");
      const line = text.split("\n").find((candidate) => leak.test(candidate));
      assert.equal(line, undefined, `${name}: ${line}`);
    }
  });

  it("pins every known defect, and names only defects on the list", () => {
    const listed = KNOWN_DEFECTS.map((defect) => defect.id);
    assert.equal(new Set(listed).size, listed.length);
    const pinnedByCase = new Map(
      ALL_CASES.flatMap((item) =>
        item.knownDefect !== undefined ? [[item.knownDefect, item.id]] : [],
      ),
    );
    for (const defect of KNOWN_DEFECTS) {
      const caseId = pinnedByCase.get(defect.id);
      if (caseId !== undefined) {
        assert.equal(defect.pinnedBy, caseId);
      } else {
        const source = fs.readFileSync(
          path.join(findWorkspaceRoot(), "tools", "sea-e2e", "e2e", "sea.test.ts"),
          "utf8",
        );
        assert.ok(source.includes(`[known defect ${defect.id}]`), `${defect.id} has no pin`);
      }
    }
  });
});

describe("binary and workspace lookups", () => {
  const workspaceRoot = findWorkspaceRoot();

  it("finds the workspace and the files the suite reads from it", () => {
    assert.equal(fs.existsSync(path.join(workspaceRoot, "pnpm-workspace.yaml")), true);
    assert.match(readProductVersion(workspaceRoot), /^\d+\.\d+\.\d+/);
    const skills = readBundledSkillFiles(workspaceRoot);
    assert.ok(skills.includes("SKILL.md"), skills.join());
    assert.deepEqual([...skills].sort(), skills);
  });

  it("names the default binary per platform", () => {
    const posix = defaultBinaryPath(workspaceRoot, "linux");
    assert.equal(
      path.relative(workspaceRoot, posix),
      path.join("apps", "cli", "dist", "sea", "pob2"),
    );
    assert.equal(path.basename(defaultBinaryPath(workspaceRoot, "win32")), "pob2.exe");
  });

  it("fails loudly when there is no binary, saying how to build one", () => {
    const empty = fs.mkdtempSync(
      path.join(workspaceRoot, "tools", "sea-e2e", "dist", "no-binary-"),
    );
    try {
      assert.throws(
        () => resolveBinary({ env: {}, workspaceRoot: empty }),
        (err: unknown) =>
          err instanceof MissingBinaryError &&
          /No SEA binary at .*build:sea.*POB2_E2E_BINARY/.test(err.message),
      );
      assert.throws(
        () => resolveBinary({ env: { [BINARY_ENV]: path.join(empty, "pob2") } }),
        /POB2_E2E_BINARY names .* which is not a file/,
      );
      const explicit = path.join(empty, "pob2");
      fs.writeFileSync(explicit, "");
      assert.deepEqual(resolveBinary({ env: { [BINARY_ENV]: explicit } }), {
        path: explicit,
        source: "env",
      });
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});
