// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { MAX_ITEM_QUALITY } from "@pob4agents/schema";
import { emulateDeserialize, emulateSerialize, emulateStart } from "../src/index.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

const SESSION_FIELD = "Invalid emulate session payload: 'quality'";

function refusal(message: string): (err: unknown) => boolean {
  return (err: unknown) =>
    err instanceof AppError &&
    err.code === "POE2-INVALID-ARGS" &&
    err.exitCode === 1 &&
    err.message === message;
}

describe("item quality read from a saved emulate session", () => {
  const engine = loadRealEngine();
  const saved = emulateSerialize(emulateStart(engine, { base: "Amethyst Ring", ilvl: 79 }));

  /** The saved session with its `quality` replaced by the JSON text `quality`. */
  function sessionWithQuality(quality: string): string {
    const edited = saved.replace('"quality": 0', `"quality": ${quality}`);
    assert.notEqual(edited, saved, "the saved session must carry a quality to replace");
    return edited;
  }

  it("refuses a quality the --quality flag would refuse, naming the field", () => {
    const over = MAX_ITEM_QUALITY + 1;
    const cases: ReadonlyArray<readonly [string, string]> = [
      [String(over), `${SESSION_FIELD} must be <= ${MAX_ITEM_QUALITY} (got ${over}).`],
      ["100000", `${SESSION_FIELD} must be <= ${MAX_ITEM_QUALITY} (got 100000).`],
      ["-1", `${SESSION_FIELD} must be >= 0 (got -1).`],
      ["20.5", `${SESSION_FIELD} requires an integer value (got 20.5).`],
      ["1e999", `${SESSION_FIELD} requires an integer value (got Infinity).`],
      ['"20"', `${SESSION_FIELD} requires an integer value (got string).`],
      ["true", `${SESSION_FIELD} requires an integer value (got boolean).`],
    ];
    for (const [quality, message] of cases) {
      assert.throws(
        () => emulateDeserialize(engine, sessionWithQuality(quality)),
        refusal(message),
        quality,
      );
    }
  });

  it("keeps a quality inside the range and reads an absent one as 0", () => {
    assert.equal(emulateDeserialize(engine, saved).state.quality, 0);
    for (const quality of [1, 20, MAX_ITEM_QUALITY]) {
      const restored = emulateDeserialize(engine, sessionWithQuality(String(quality)));
      assert.equal(restored.state.quality, quality);
    }
    assert.equal(emulateDeserialize(engine, sessionWithQuality("null")).state.quality, 0);

    const withoutField: unknown = JSON.parse(saved);
    assert.ok(typeof withoutField === "object" && withoutField !== null);
    Reflect.deleteProperty(withoutField, "quality");
    assert.equal(emulateDeserialize(engine, JSON.stringify(withoutField)).state.quality, 0);
  });
});
