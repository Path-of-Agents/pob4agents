// SPDX-License-Identifier: GPL-3.0-only

/** RPC methods that put a new build into the engine. */
const BUILD_LOADING_METHODS: ReadonlySet<string> = new Set([
  "import_code",
  "load_xml",
  "new_build",
]);

/** Strictly read-only engine methods that never mutate live build state. */
const READ_ONLY_ENGINE_METHODS: ReadonlySet<string> = new Set([
  "ping",
  "version",
  "get_engine_diagnostics",
  "export_code",
  "save_xml",
  "get_build_info",
  "get_build_header",
  "get_notes",
  "get_stats",
  "get_sidebar",
  "direct_calc",
  "list_skills",
  "list_config",
  "list_items",
  "list_specs",
  "item_raw",
  "item_tooltip",
  "get_weapon_set_state",
  "get_tree_state",
  "get_tree_topology",
  "tree_data",
  "eval_isolated_node",
  "node_power",
  "eval_node_paths",
  "eval_unallocated_notables",
  "eval_compare_slots",
  "rank_supports",
  "rank_uniques_slot",
  "trade_generate_query",
  "trade_eval_items",
  "compute_grad_build",
  "deep_audit_probe",
  "eval_honest_dehydration",
  "get_spirit_breakdown",
  "red_text_probe",
  "set_locale",
  "set_translate",
  "set_cn_override",
  "translate_text",
  "cow_snapshot",
  "cow_drop",
]);

/**
 * What one engine slot holds: the last share code known to load cleanly (kept across engine
 * restarts so the build can be restored), whether the live process has a build, and whether
 * the process has been written to since it started (then it is recycled before a different
 * build replaces it, so no state leaks between builds).
 */
export class BuildStateTracker {
  lastGoodCode: string | null = null;
  hasLoadedBuild = false;
  buildInfo: Record<string, unknown> | null = null;
  private dirty = false;
  private mutationSeq = 0;
  private recordedMutationSeq = -1;

  recordLoaded(shareCode: string, buildInfo?: Readonly<Record<string, unknown>>): void {
    this.lastGoodCode = shareCode;
    this.hasLoadedBuild = true;
    this.dirty = true;
    this.recordedMutationSeq = this.mutationSeq;
    this.buildInfo = buildInfo ? { ...buildInfo } : this.buildInfo;
  }

  /** A reply to `method` succeeded. */
  noteResult(method: string): void {
    if (BUILD_LOADING_METHODS.has(method)) {
      this.hasLoadedBuild = true;
      this.dirty = true;
      this.mutationSeq += 1;
      return;
    }
    if (!READ_ONLY_ENGINE_METHODS.has(method) && !method.startsWith("inspect_")) {
      this.mutationSeq += 1;
    }
  }

  /** True when live Lua state has had zero mutating RPCs since `recordLoaded()`. */
  isCleanSinceRecord(): boolean {
    return (
      this.hasLoadedBuild &&
      this.lastGoodCode !== null &&
      this.recordedMutationSeq === this.mutationSeq
    );
  }

  /** A batch that replaces the build is about to run. */
  noteReplacing(): void {
    this.dirty = true;
    this.mutationSeq += 1;
  }

  /** The engine process is gone (crash, close, recycle or a fresh start). */
  noteProcessGone(): void {
    this.hasLoadedBuild = false;
    this.dirty = false;
    this.recordedMutationSeq = -1;
  }

  /** The live process holds state that a different build must not inherit. */
  needsRecycle(): boolean {
    return this.hasLoadedBuild || this.dirty;
  }
}
