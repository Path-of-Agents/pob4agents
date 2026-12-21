// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { resolvePoe2BuildSource } from "@pob4agents/build-import";
import { AppError, POE1_INSTALL_URL, poe1Redirect, xmlToShareCode } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";
import { emitCliError, parseGlobalArgs } from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const POE1_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding><Build level="95" className="Witch" ascendClassName="Necromancer" /></PathOfBuilding>`;

function listSources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return listSources(full);
    }
    return /\.(?:ts|mts)$/.test(entry.name) ? [full] : [];
  });
}

describe("PoE1 input refusals", () => {
  it("names the pob4agents install page in every language", () => {
    for (const [lang, phrase] of [
      ["en", "pob2 supports Path of Exile 2 only"],
      ["zh-CN", "pob2 只支持"],
      ["zh-TW", "pob2 只支援"],
      ["xx", "Path of Exile 2 only"],
    ] as const) {
      const line = poe1Redirect(lang);
      assert.ok(line.includes(phrase) && line.includes(POE1_INSTALL_URL), line);
      assert.ok(line.includes("pob4agents"), line);
    }
  });

  it("adds otherProduct to JSON and the redirect line to human output", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-redirect-"));
    try {
      const poe1Xml = path.join(tmpDir, "poe1.xml");
      fs.writeFileSync(poe1Xml, POE1_XML, "utf8");

      const json = await captureCli(["fix-gaps", "--build", poe1Xml, "--json"]);
      assert.equal(json.code, 1);
      const env = CliErrorEnvelopeSchema.parse(JSON.parse(json.stdout));
      assert.equal(env.code, "POE2-CROSS-GAME-BLOCK");
      assert.deepEqual(env.details?.otherProduct, {
        name: "pob4agents",
        installUrl: POE1_INSTALL_URL,
      });
      assert.equal(env.equivalentCommand, undefined);

      const human = await captureCli(["fix-gaps", "--build", poe1Xml]);
      assert.equal(human.code, 1);
      assert.ok(human.stderr.includes(POE1_INSTALL_URL), human.stderr);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("attaches details.otherProduct and zero forbidden tokens for Solved Exile PoE1 refusals and enforces offline/profile gates in CLI", async () => {
    const poe1Code = xmlToShareCode(POE1_XML);
    const poe1Fixtures = [
      `<!doctype html><html><head><script>window.__SE_SHARED_BUILD__=${JSON.stringify({ code: poe1Code, gameId: "poe1", name: "PoE1 Build" })};var c={"a":"}"};</script></head></html>`,
      `<!doctype html><html><head><script>window.__SE_SHARED_BUILD__=${JSON.stringify({ code: poe1Code, name: "Missing GameId PoE1 Build" })};var c={"a":"}"};</script></head></html>`,
    ] as const;

    for (const fixtureHtml of poe1Fixtures) {
      const client = createNetHttpClient({
        offline: false,
        transport: async () => ({
          status: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from(fixtureHtml, "utf8"),
        }),
      });

      let caught: unknown;
      try {
        await resolvePoe2BuildSource("https://app.solvedexile.com/b/poe1demo", {
          client,
          resolveHost: async () => ["93.184.216.34"],
        });
      } catch (err) {
        caught = err;
      }

      let jsonOut = "";
      const jsonCode = emitCliError(caught, {
        flags: parseGlobalArgs(["--json"]).flags,
        io: {
          stdout: (s) => {
            jsonOut += s;
          },
          stderr: () => {},
        },
      });
      assert.equal(jsonCode, 1);
      const env = CliErrorEnvelopeSchema.parse(JSON.parse(jsonOut));
      assert.equal(env.code, "POE2-CROSS-GAME-BLOCK");
      assert.deepEqual(env.details?.otherProduct, {
        name: "pob4agents",
        installUrl: POE1_INSTALL_URL,
      });
      assert.equal(env.equivalentCommand, undefined);
      assert.equal(/[`'"]pob [a-z]|[`'"]POB_[A-Z]|env\.POB_/.test(jsonOut), false, jsonOut);

      let humanErr = "";
      const humanCode = emitCliError(caught, {
        flags: parseGlobalArgs([]).flags,
        io: {
          stdout: () => {},
          stderr: (s) => {
            humanErr += s;
          },
        },
      });
      assert.equal(humanCode, 1);
      assert.ok(humanErr.includes(POE1_INSTALL_URL), humanErr);
    }

    // Real CLI offline + profile-page fast-fail (zero network)
    const offlineCli = await captureCli([
      "import",
      "--offline",
      "https://app.solvedexile.com/b/9p9gqfa",
      "--json",
    ]);
    assert.equal(offlineCli.code, 1);
    const offlineEnv = CliErrorEnvelopeSchema.parse(JSON.parse(offlineCli.stdout));
    assert.equal(offlineEnv.code, "POE2-OFFLINE-BLOCKED");

    const profileCli = await captureCli(["import", "https://solvedexile.com/u/zamo", "--json"]);
    assert.equal(profileCli.code, 1);
    const profileEnv = CliErrorEnvelopeSchema.parse(JSON.parse(profileCli.stdout));
    assert.equal(profileEnv.code, "POE2-IMPORT-ERROR");
    assert.equal(profileEnv.details?.reason, "solvedexile_profile_page_unsupported");
  });

  // Many refusals open their message with their own code, and the text form used to add it again.
  it("prints the error code once in text mode", () => {
    const textOf = (err: AppError): string => {
      let out = "";
      emitCliError(err, {
        flags: parseGlobalArgs([]).flags,
        io: {
          stdout: () => {},
          stderr: (s) => {
            out += s;
          },
        },
      });
      return out;
    };
    assert.equal(
      textOf(new AppError("POE2-UNKNOWN-BASE", "UnknownBase", "[POE2-UNKNOWN-BASE] No such base.")),
      "[POE2-UNKNOWN-BASE] No such base.\n",
    );
    assert.equal(
      textOf(new AppError("POE2-INVALID-ARGS", "InvalidArgs", "Missing value for '--slot'.")),
      "[POE2-INVALID-ARGS] Missing value for '--slot'.\n",
    );
    // Only the message's own code is recognised: another bracketed tag still gets the prefix.
    assert.equal(
      textOf(new AppError("POE2-INVALID-ARGS", "InvalidArgs", "[Weapon 1] is not a slot.")),
      "[POE2-INVALID-ARGS] [Weapon 1] is not a slot.\n",
    );
  });

  it("never tells the agent to run a pob command or set a POB_ variable", () => {
    const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
    const roots = [
      path.join(workspace, "apps", "cli", "src"),
      ...fs
        .readdirSync(path.join(workspace, "packages"))
        .map((pkg) => path.join(workspace, "packages", pkg, "src")),
    ].filter((dir) => fs.existsSync(dir));
    const bad = /[`'"]pob [a-z]|[`'"]POB_[A-Z]|env\.POB_/;
    const hits = roots.flatMap((root) =>
      listSources(root).flatMap((file) =>
        fs
          .readFileSync(file, "utf8")
          .split("\n")
          .flatMap((line, i) =>
            bad.test(line) ? [`${path.relative(workspace, file)}:${i + 1}`] : [],
          ),
      ),
    );
    assert.deepEqual(hits, []);
  });
});
