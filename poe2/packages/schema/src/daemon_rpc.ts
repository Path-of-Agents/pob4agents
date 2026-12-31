// SPDX-License-Identifier: GPL-3.0-only
/**
 * The daemon RPC actions and the params each accepts: the one list both the
 * client (compile-time types) and the daemon (validation before a handler
 * runs) use. Handlers still receive the raw params, so a key a schema does not
 * name passes through unread, as before; a named key of the wrong type is
 * refused. `null` counts as absent, as the handlers' readers treat it.
 */
import { z } from "zod";
import {
  ExtremeExportFormatSchema,
  ExtremeProfileSchema,
  ExtremeTierNameSchema,
  ExtremeUserOverridesSchema,
} from "./extreme.js";
import { MAX_GEM_LEVEL, MAX_GEM_QUALITY, WEAPON_SET_POINTS_CEILING } from "./game_rules.js";
import { Trade2RealmSchema } from "./trade.js";
import { TreeOptimizeMetricSchema } from "./tree_eval.js";
import { TreeApplySpecEntrySchema } from "./tree_route.js";

const str = z.string().nullish();
const nonBlankStr = z
  .string()
  .refine((v) => v.trim().length > 0, { message: "Value must be a non-empty string." })
  .nullish();
const num = z.number().nullish();
const posInt = z.number().int().positive().nullish();
const bool = z.boolean().nullish();

const NUMERIC_ID_TEXT_RE = /^-?\d+(?:\.\d+)?$/;
const POSITIVE_INT_TEXT_RE = /^[1-9]\d*$/;

function isValidRpcSetIdString(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (NUMERIC_ID_TEXT_RE.test(trimmed)) {
    if (!POSITIVE_INT_TEXT_RE.test(trimmed)) {
      return false;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && String(parsed) === trimmed;
  }
  return true;
}

const idVal = z
  .union([
    z.number().int().positive(),
    z.string().refine(isValidRpcSetIdString, {
      message: "Set ID must be a positive safe integer or a non-empty identifier.",
    }),
  ])
  .nullish();
const record = z.record(z.string(), z.unknown()).nullish();
const configOverrides = z
  .record(z.string(), z.union([z.boolean(), z.number().finite(), z.string()]))
  .nullish();

/** The slot an action works on; the daemon normalises the name. */
const target = { target: str };

const NoParams = z.object({});
const TargetOnly = z.object(target);

export const DIAGNOSE_INCLUDE_SECTIONS = ["items", "skills", "spirit"] as const;
export const DiagnoseIncludeSectionSchema = z.enum(DIAGNOSE_INCLUDE_SECTIONS);
export type DiagnoseIncludeSection = z.infer<typeof DiagnoseIncludeSectionSchema>;

const LoadParams = z.object({
  ...target,
  // The first string of code, xml, xml_code, source is the build to load.
  code: str,
  xml: str,
  xml_code: str,
  source: str,
  sourceLabel: str,
  builds_dir: str,
  proxy: str,
  offline: bool,
  force: bool,
  intake: bool,
  overcap: num,
  chaos_floor: num,
  red_text_ack: str,
  autonomous: bool,
  consume_soft_banner: bool,
  buildInfo: record,
});

export const MIN_BRIDGE_RPC_TIMEOUT_MS = 1;
export const MAX_BRIDGE_RPC_TIMEOUT_MS = 300_000;

const EngineRpcParams = z.object({
  ...target,
  method: z.string(),
  params: record,
  red_text_ack: str,
  autonomous: bool,
  timeoutMs: z
    .number()
    .int()
    .min(MIN_BRIDGE_RPC_TIMEOUT_MS)
    .max(MAX_BRIDGE_RPC_TIMEOUT_MS)
    .nullish(),
});

const CraftCandidate = z.object({
  baseName: z.string(),
  targets: z.array(z.string()).readonly(),
  label: str,
  ilvl: num,
  estimatedDpsGainPct: num,
  estimatedEhpGainPct: num,
});

export const DAEMON_RPC_PARAMS = {
  ping: NoParams,
  status: NoParams,
  stop: NoParams,
  load: LoadParams,
  slot_load: LoadParams,
  undo: TargetOnly,
  slot_undo: TargetOnly,
  redo: TargetOnly,
  slot_redo: TargetOnly,

  update: z.object({
    check_only: bool,
    offline: bool,
    force: bool,
    proxy: str,
    mirror: str,
    source: str,
    engine_ref: str,
  }),
  lang: z.object({ lang: str }),
  bridge_rpc: EngineRpcParams,
  rpc: EngineRpcParams,

  export: z.object({ ...target, include_xml: bool, format: str }),
  notes: TargetOnly,
  summary: z.object({ ...target, full: bool }),
  audit: z.object({
    ...target,
    overcap: num,
    chaos_floor: num,
    all_red: bool,
    red_text_ack: str,
    autonomous: bool,
    consume_soft_banner: bool,
  }),
  slot_red_text_gate: z.object({ ...target, red_text_ack: str, autonomous: bool }),
  diagnose: z.object({
    ...target,
    source: str,
    xml: str,
    code: str,
    sourceLabel: str,
    overcap: num,
    chaos_floor: num,
    node_power: bool,
    all_red: bool,
    full: bool,
    offline: bool,
    include: z.array(DiagnoseIncludeSectionSchema).readonly().nullish(),
    red_text_ack: str,
    autonomous: bool,
    consume_soft_banner: bool,
  }),
  compare: z.object({
    ...target,
    ref_source: str,
    ref_xml: str,
    ref_target: str,
    offline: bool,
    normalize_config: bool,
    slot_gaps: bool,
  }),
  diff: z.object({ ...target, source: str, xml: str, offline: bool }),
  items: z.object({ ...target, slot: str, include_raw: bool, full: bool, squire: bool }),
  skills: z.object({ ...target, full: bool }),
  skills_supports: z.object({
    ...target,
    group: posInt,
    part: nonBlankStr,
    only_part: nonBlankStr,
    all_parts: bool,
    exclude_part: nonBlankStr,
    require_type: nonBlankStr,
    only_require: nonBlankStr,
    lineage: bool,
    no_lineage: bool,
    tier: z.number().int().min(0).max(10).nullish(),
    family: nonBlankStr,
    include_unobtainable: bool,
    include_rage: bool,
    replace: posInt,
    rank: z.enum(["dps", "ehp"]).nullish(),
    top: z.number().int().min(1).max(120).nullish(),
    max_candidates: z.number().int().min(1).max(400).nullish(),
    gem_level: z.number().int().min(1).max(MAX_GEM_LEVEL).nullish(),
    gem_quality: z.number().int().min(0).max(MAX_GEM_QUALITY).nullish(),
    realm: Trade2RealmSchema.nullish(),
    config_overrides: configOverrides,
    red_text_ack: nonBlankStr,
    autonomous: bool,
  }),
  config: z.object({ ...target, full: bool }),
  config_list: z.object({ ...target, full: bool }),
  tree: z.object({ ...target, full: bool }),
  sets: TargetOnly,
  switch_set: z.object({
    ...target,
    item_set_id: idVal,
    skill_set_id: idVal,
    spec_id: posInt,
    config_set_id: idVal,
    commit: bool,
    apply: bool,
    red_text_ack: str,
    autonomous: bool,
  }),
  tree_jewel_radar: z.object({
    ...target,
    families: z.array(z.string()).readonly().nullish(),
    radiusTier: str,
    topStage2: num,
    includeTimelessQuery: bool,
    mainSkillName: str,
    red_text_ack: str,
    autonomous: bool,
  }),
  tree_optimize: z.object({
    ...target,
    mode: z
      .enum(["plan", "rank-wheels", "prune", "steiner", "weapon-set", "weapon-set-clear"])
      .nullish(),
    metric: TreeOptimizeMetricSchema.nullish(),
    limit: z.number().int().min(1).max(100).nullish(),
    maxPoints: z.number().int().min(1).max(50).nullish(),
    maxClusterSize: z.number().int().min(1).max(24).nullish(),
    maxWeaponSetPoints: z.number().int().min(0).max(WEAPON_SET_POINTS_CEILING).nullish(),
    weaponSet: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullish(),
    apply: bool,
    includeUnsafe: bool,
    includeOccupiedSockets: bool,
    protectedNodeIds: z.array(z.number().int().positive()).readonly().nullish(),
    targetNodeIds: z.array(z.number().int().positive()).readonly().nullish(),
    forbidNodeIds: z.array(z.number().int().positive()).readonly().nullish(),
    weaponSetEligibleOnly: bool,
    red_text_ack: str,
    autonomous: bool,
  }),
  tree_apply: z.object({
    ...target,
    shared: z.array(z.number().int().positive()).readonly().nullish(),
    ws1: z.array(z.number().int().positive()).readonly().nullish(),
    ws2: z.array(z.number().int().positive()).readonly().nullish(),
    ws3: z.array(z.number().int().positive()).readonly().nullish(),
    specs: z.array(TreeApplySpecEntrySchema).min(1).max(16).readonly().nullish(),
    specTitle: str,
    specIndex: posInt,
    createSpec: bool,
    activeSpec: posInt,
    classId: z.number().int().nonnegative().nullish(),
    ascendClassId: z.number().int().nonnegative().nullish(),
    ascendancyInternalId: str,
    wsCap: z.number().int().min(0).max(WEAPON_SET_POINTS_CEILING).nullish(),
    useEngineTree: bool,
    apply: bool,
    force: bool,
    red_text_ack: str,
    autonomous: bool,
  }),
  // Every other key is the mutation spec, which the analyzer validates.
  what_if: z.looseObject({
    ...target,
    apply: bool,
    full: bool,
    variants: z.array(z.unknown()).readonly().nullish(),
    red_text_ack: str,
    autonomous: bool,
  }),
  item_ablate: z.object({ ...target, slot: str, raw_item_text: str, include_implicits: bool }),
  ablate: z.object({
    ...target,
    kind: str,
    metric: str,
    top: num,
    pairs: num,
    max_singles: num,
    pair_pool: num,
    dry_run: bool,
    config_overrides: configOverrides,
    red_text_ack: str,
    autonomous: bool,
  }),
  uniques: z.object({
    ...target,
    slot: str,
    stat: str,
    top: num,
    eval_sanctified: bool,
    max_scan: num,
  }),
  item_db: z.object({
    ...target,
    slot: str,
    stat: str,
    top: num,
    eval_sanctified: bool,
    max_scan: num,
  }),

  rune_rank: z.object({
    ...target,
    slot: str,
    item_type: str,
    base_name: str,
    metric: str,
    level: num,
    shaman: bool,
    budget: num,
    limit: num,
    top_live_eval: num,
    red_text_ack: str,
    autonomous: bool,
  }),
  rank_instill: z.object({
    ...target,
    metric: str,
    budget: num,
    limit: num,
    top_live_eval: num,
    ignore_corrupted: bool,
    red_text_ack: str,
    autonomous: bool,
  }),
  fix_gaps: z.object({
    ...target,
    overcap: num,
    chaos_target: num,
    chaos_floor: num,
    apply: bool,
    red_text_ack: str,
    autonomous: bool,
  }),
  // Keep `apply` for RPC compatibility. Spirit planning is read-only and the CLI rejects --apply.
  spirit: z.object({ ...target, metric: str, full_repack: bool, apply: bool }),
  craft_for_slot: z.object({
    ...target,
    slot: str,
    budgetEx: num,
    candidates: z.array(CraftCandidate).readonly().nullish(),
    realm: str,
    nSims: num,
    seed: num,
    red_text_ack: str,
    autonomous: bool,
  }),
  extreme: z.object({
    ...target,
    source: str,
    source_label: str,
    ephemeral_slot: bool,
    profile: ExtremeProfileSchema.nullish(),
    budget_div: z.number().nonnegative().nullish(),
    overcap: num,
    chaos_floor: num,
    max_rounds: z.number().int().min(1).max(10).nullish(),
    max_seconds: z.number().min(5).max(3600).nullish(),
    inject_allocates: z.array(z.string()).readonly().nullish(),
    user_overrides: ExtremeUserOverridesSchema.nullish(),
    allow_in_game_unverified: bool,
    out_dir: str,
    export_formats: z.array(ExtremeExportFormatSchema).readonly().nullish(),
    apply: bool,
    apply_tier: ExtremeTierNameSchema.nullish(),
    realm: Trade2RealmSchema.nullish(),
    lang: str,
    offline: bool,
    red_text_ack: str,
    autonomous: bool,
  }),
} as const;

export type DaemonRpcAction = keyof typeof DAEMON_RPC_PARAMS;

/** What a client may send for `action`. */
export type DaemonRpcParams<A extends DaemonRpcAction> = z.input<(typeof DAEMON_RPC_PARAMS)[A]>;

export function isDaemonRpcAction(name: string): name is DaemonRpcAction {
  return Object.hasOwn(DAEMON_RPC_PARAMS, name);
}
