// SPDX-License-Identifier: GPL-3.0-only
import { readOptionalBoolean, readOptionalString } from "@pob4agents/core";

/**
 * The capabilities the engine's `version` RPC advertises that TypeScript acts on. A flag that is
 * absent, or not a boolean, means the feature is off.
 */
export interface EngineCaps {
  /** `cow_snapshot` / `cow_restore` exist, so what-if runs restore instead of reimporting. */
  readonly cowSnapshot?: boolean;
  /** `direct_calc` exists for the skill-flag digest. */
  readonly directCalc?: boolean;
  /** `clear_derived_cache` exists for snapshot rollback. */
  readonly clearDerivedCache?: boolean;
  /** `get_tree_topology` exists for runtime passive tree topology discovery. */
  readonly treeTopology?: boolean;
  /** `eval_node_paths` exists for zero-residue batch CoW passive path evaluation. */
  readonly evalNodePaths?: boolean;
  /** `eval_unallocated_notables` exists for single-pass Notable+Keystone batch evaluation. */
  readonly evalUnallocatedNotables?: boolean;
  /** `node_power` is handled by `node_power_kernel.lua` with guaranteed state restoration. */
  readonly nodePowerKernel?: boolean;
  /** `rank_supports` exists for zero-residue batch CoW support-gem evaluation. */
  readonly supportRankKernel?: boolean;
  /** `rank_supports` supports in-place `shadowConfigs` evaluation per shard. */
  readonly supportRankShadows?: boolean;
  /** The deep-audit probe handlers are loaded. */
  readonly deepAuditProbe?: boolean;
  /** `set_locale` can switch the engine's language. */
  readonly localeSwitch?: boolean;
  /** `set_cn_override` accepts the single-source official 1.0 CN override table. */
  readonly cnOverride?: boolean;
  /** The self-retiring 1.0 passive tree overlay is active. */
  readonly tree10Overlay?: boolean;
  /** Native upstream `TreeData/1_0/tree.lua` is present and the overlay retired. */
  readonly tree10OverlayRetired?: boolean;
  readonly pobVersion?: string;
}

const CAP_FLAGS = [
  "cowSnapshot",
  "directCalc",
  "clearDerivedCache",
  "treeTopology",
  "evalNodePaths",
  "evalUnallocatedNotables",
  "nodePowerKernel",
  "supportRankKernel",
  "supportRankShadows",
  "deepAuditProbe",
  "localeSwitch",
  "cnOverride",
  "tree10Overlay",
  "tree10OverlayRetired",
] as const;

/** The known capabilities in a `version` reply's `caps` table; the rest are dropped. */
export function parseEngineCaps(raw: Readonly<Record<string, unknown>>): EngineCaps {
  const caps: { -readonly [K in keyof EngineCaps]: EngineCaps[K] } = {};
  for (const flag of CAP_FLAGS) {
    const value = readOptionalBoolean(raw, flag);
    if (value !== undefined) caps[flag] = value;
  }
  const pobVersion = readOptionalString(raw, "pobVersion");
  if (pobVersion !== undefined) caps.pobVersion = pobVersion;
  return caps;
}
