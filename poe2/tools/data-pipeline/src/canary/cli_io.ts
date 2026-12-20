// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { echoArg } from "@pob4agents/core";

export interface ParsedCanaryFlags {
  readonly values: ReadonlyMap<string, string>;
  readonly printJson: boolean;
}

/** Strict CLI flag parser for canary scripts: rejects unknown flags and extra positionals. */
export function parseCanaryCliFlags(
  argv: readonly string[],
  allowedValueFlags: ReadonlySet<string>,
): ParsedCanaryFlags {
  const values = new Map<string, string>();
  let printJson = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--json") {
      printJson = true;
      continue;
    }
    if (arg !== undefined && allowedValueFlags.has(arg)) {
      const next = argv[i + 1];
      if (next === undefined || next.trim().length === 0) {
        throw new Error(`Missing value for ${echoArg(arg)}`);
      }
      values.set(arg, next);
      i += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${echoArg(arg ?? "")}`);
  }
  return { values, printJson };
}

export function writeFileWithParent(outPath: string | undefined, content: string): void {
  if (outPath === undefined) return;
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, content, "utf8");
}

const GITHUB_OUTPUT_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export function appendGithubOutputs(
  ghOutputPath: string | undefined,
  entries: Readonly<Record<string, string>>,
): void {
  if (ghOutputPath === undefined) return;
  const lines = Object.entries(entries).map(([k, v]) => {
    if (!GITHUB_OUTPUT_KEY_RE.test(k)) {
      throw new Error(`Invalid GitHub output key: ${echoArg(k)}`);
    }
    const safeValue = v.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
    return `${k}=${safeValue}`;
  });
  fs.appendFileSync(ghOutputPath, `${lines.join("\n")}\n`, "utf8");
}
