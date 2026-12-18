// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TRADE2_META_DIR_NAME = "trade2_meta";
const TRADE2_DRIFT_DIR_NAME = "drifted_1_0";

/** `tools/data-pipeline/fixtures`, found from this module whether it runs from `src/` or `dist/src/`. */
function resolveFixturesRoot(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  let cursor = moduleDir;
  for (let i = 0; i < 5; i += 1) {
    const candidate = path.join(cursor, "fixtures");
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return path.resolve(moduleDir, "../../fixtures");
}

/** The baseline Trade2 snapshots, `{intl,tw,cn}_{leagues,items,stats}.json`. */
export function resolveDefaultTrade2MetaDir(): string {
  return path.join(resolveFixturesRoot(), TRADE2_META_DIR_NAME);
}

/** The drifted copy of the snapshots that the drift check must tell apart from the baseline. */
export function resolveDefaultTrade2DriftDir(): string {
  return path.join(resolveFixturesRoot(), TRADE2_META_DIR_NAME, TRADE2_DRIFT_DIR_NAME);
}

/**
 * The drift directory written together with `metaDir`. The default snapshots pair with the default
 * drift fixture wherever each of them lives; a caller's own directory keeps its drift copy inside.
 */
export function resolveTrade2DriftDirFor(metaDir: string): string {
  return path.resolve(metaDir) === path.resolve(resolveDefaultTrade2MetaDir())
    ? resolveDefaultTrade2DriftDir()
    : path.join(metaDir, TRADE2_DRIFT_DIR_NAME);
}
