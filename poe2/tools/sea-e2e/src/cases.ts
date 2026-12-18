// SPDX-License-Identifier: GPL-3.0-only
import type { E2eCase } from "./case_types.js";
import { BUILD_CASES } from "./cases_build.js";
import { CORE_CASES } from "./cases_core.js";
import { CRAFT_CASES } from "./cases_craft.js";
import { ERROR_CASES } from "./cases_errors.js";
import { MARKET_CASES } from "./cases_market.js";
import { QUERY_CASES } from "./cases_queries.js";
import { goldenFileName } from "./golden.js";

/**
 * The daemon-free surface of `pob2`: every command here answers with no engine, no daemon and
 * no network. A command that would start the daemon, read the clipboard or reach the network
 * does not belong in this table.
 */
export const ALL_CASES: readonly E2eCase[] = [
  ...CORE_CASES,
  ...QUERY_CASES,
  ...MARKET_CASES,
  ...CRAFT_CASES,
  ...BUILD_CASES,
  ...ERROR_CASES,
];

/** Goldens the e2e tests outside the table own. */
export const EXTRA_GOLDENS: readonly string[] = [goldenFileName("setup-workspace-text", "stdout")];

/** Every golden file the suite reads; anything else in `goldens/` is an orphan. */
export function expectedGoldenNames(cases: readonly E2eCase[] = ALL_CASES): Set<string> {
  const expected = new Set(EXTRA_GOLDENS);
  for (const item of cases) {
    if (item.stdout.kind === "golden") {
      expected.add(goldenFileName(item.id, "stdout"));
    }
    if (item.stdout.kind === "shape") {
      expected.add(goldenFileName(item.id, "stdout.shape"));
    }
    if (item.stderr?.kind === "golden") {
      expected.add(goldenFileName(item.id, "stderr"));
    }
  }
  return expected;
}
