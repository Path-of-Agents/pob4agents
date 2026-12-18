// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type E2eCase, EMPTY, GOLDEN, JSON_SHAPE } from "../src/case_types.js";
import {
  ANSWERED_OUTSIDE_TABLE,
  answeredUnits,
  listCommandUnits,
  NO_ANSWER,
  shapeOnlyUnits,
} from "../src/coverage.js";

const HELP = {
  commands: [
    { name: "about", usage: "[--json]" },
    { name: "relic", usage: "plan [--pool <path>]", subcommands: [{ name: "plan" }] },
    {
      name: "tree",
      usage: "[inspect|route] [options]",
      subcommands: [{ name: "inspect" }, { name: "route" }],
    },
  ],
};

function make(argv: readonly string[], exit = 0): E2eCase {
  return { id: argv.join("-"), area: "x", argv, exit, stdout: EMPTY };
}

describe("command coverage", () => {
  it("lists a command, each subcommand, and the bare command where the subcommand is optional", () => {
    assert.deepEqual(listCommandUnits(HELP), [
      "about",
      "relic plan",
      "tree",
      "tree inspect",
      "tree route",
    ]);
  });

  it("refuses a help document it cannot read", () => {
    assert.throws(() => listCommandUnits({ ok: true }), /lists no commands/);
    assert.throws(() => listCommandUnits({ commands: [{ usage: "x" }] }), /without a name/);
  });

  it("counts a case that exits 0 for the command and subcommand it starts with", () => {
    const units = listCommandUnits(HELP);
    const answered = answeredUnits(
      [
        make(["about", "--json"]),
        make(["tree", "route", "--class", "Witch"]),
        make(["tree", "--full"]),
        make(["tree", "inspect"], 1),
        make(["relic", "plan", "--bench-iterations", "5"], 1),
      ],
      units,
    );
    assert.deepEqual([...answered].sort(), ["about", "tree route"]);
    assert.deepEqual(
      [...answeredUnits([make(["relic"]), make(["nonesuch"]), make([])], units)],
      [],
    );
  });

  it("names the commands whose answer is compared by shape and by no text-mode golden", () => {
    const units = listCommandUnits(HELP);
    const shape = (...argv: string[]): E2eCase => ({ ...make(argv), stdout: JSON_SHAPE });
    const full = (argv: readonly string[], exit = 0): E2eCase => ({
      ...make(argv, exit),
      stdout: GOLDEN,
    });
    const shaped = [shape("relic", "plan", "--json"), shape("tree", "route", "--json")];
    assert.deepEqual(shapeOnlyUnits(shaped, units), ["relic plan", "tree route"]);
    assert.deepEqual(
      shapeOnlyUnits(
        [
          ...shaped,
          // Another input of the same subcommand pins its values; a --json golden, a refusal
          // and a sibling subcommand do not.
          full(["relic", "plan", "--pool", "pool.json"]),
          full(["tree", "route", "--class", "Witch", "--json"]),
          full(["tree", "route", "--class", "Nobody"], 1),
          full(["tree", "inspect"]),
        ],
        units,
      ),
      ["tree route"],
    );
    assert.deepEqual(shapeOnlyUnits([full(["about"]), make(["about", "--json"])], units), []);
  });

  it("gives every command it never sees answer a reason, and none twice", () => {
    for (const [unit, reason] of Object.entries(NO_ANSWER)) {
      assert.ok(reason.length > 0, unit);
      assert.equal(ANSWERED_OUTSIDE_TABLE.includes(unit), false, unit);
    }
  });
});
