// SPDX-License-Identifier: GPL-3.0-only
import type { SetSwitchTargetSpec, WhatIfMutationSpec } from "@pob4agents/analyzer";
import { isPrototypePollutionKey, isRecord } from "@pob4agents/core";
import { MAX_GEM_LEVEL, MAX_GEM_QUALITY, MAX_NODE_ALLOC_MODE } from "@pob4agents/schema";
import { z } from "zod";
import { assertNoCookiesOrSecrets, assertSafeTextInput, McpGuardError } from "../security.js";
import { MCP_LANG_DESCRIPTION, MCP_LANG_SCHEMA } from "../term_glossary.js";
import {
  assertAllowedBranchKeys,
  requireNonEmptyParam,
  wrapDualGeminiInputSchema,
} from "./schema_compat.js";

const WHAT_IF_ACTIONS = ["equip", "tree", "skill", "config", "switch_set"] as const;
export type WhatIfAction = (typeof WHAT_IF_ACTIONS)[number];

export type ParsedWhatIfCommand =
  | { readonly kind: "mutation"; readonly spec: WhatIfMutationSpec }
  | { readonly kind: "switch_set"; readonly targetSpec: SetSwitchTargetSpec };

const CONFIG_VAR_ENTRY_SCHEMA = z
  .object({
    key: z.string().min(1).describe("PoB2 config variable key."),
    value: z
      .string()
      .describe(
        "Config value as string ('true'/'false' and finite numeric strings are auto-coerced).",
      ),
  })
  .strict();

const WHAT_IF_JSON_FIELDS = {
  action: z
    .enum(WHAT_IF_ACTIONS)
    .describe("Mutation type: 'equip', 'tree', 'skill', 'config', or 'switch_set'."),
  build_id: z.string().min(1).describe("Build ID returned by poe2_import_build."),
  commit: z
    .boolean()
    .optional()
    .describe(
      "When true, persist the mutated build back to your tenant-isolated cache (requires explicit red_text_ack when the red-text gate applies). Defaults to false (dry-run).",
    ),
  red_text_ack: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Explicit 12-char red-text gateKey confirmed by the user. Required when commit=true and core red-text lines are present; never auto-fill.",
    ),
  slot: z.string().min(1).optional().describe("Equipment slot (required for action='equip')."),
  item_text: z
    .string()
    .min(1)
    .optional()
    .describe("Raw PoE2 item text (required for action='equip')."),
  add_nodes: z
    .array(z.number().int().min(1))
    .optional()
    .describe("Passive node IDs to allocate (action='tree')."),
  remove_nodes: z
    .array(z.number().int().min(1))
    .optional()
    .describe("Passive node IDs to deallocate (action='tree')."),
  alloc_mode: z
    .number()
    .int()
    .min(0)
    .max(MAX_NODE_ALLOC_MODE)
    .optional()
    .describe("Weapon-set passive allocation mode 0|1|2|3 (action='tree')."),
  gem_group: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("1-based skill socket group index (action='skill')."),
  gem_index: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("1-based gem index inside gem_group (action='skill')."),
  gem_level: z
    .number()
    .int()
    .min(1)
    .max(MAX_GEM_LEVEL)
    .optional()
    .describe("Gem level 1..40 (action='skill')."),
  gem_quality: z
    .number()
    .int()
    .min(0)
    .max(MAX_GEM_QUALITY)
    .optional()
    .describe("Gem quality 0..50 (action='skill')."),
  gem_enabled: z.boolean().optional().describe("Enable or disable gem (action='skill')."),
  set1: z.boolean().optional().describe("Enable skill group for weapon set 1 (action='skill')."),
  set2: z.boolean().optional().describe("Enable skill group for weapon set 2 (action='skill')."),
  set3: z.boolean().optional().describe("Enable skill group for weapon set 3 (action='skill')."),
  config_key: z
    .string()
    .min(1)
    .optional()
    .describe("Single PoB2 config key (action='config'; requires config_value)."),
  config_value: z
    .string()
    .optional()
    .describe(
      "Value for config_key as string ('true'/'false' and finite numbers are auto-coerced; action='config').",
    ),
  config_vars: z
    .array(CONFIG_VAR_ENTRY_SCHEMA)
    .optional()
    .describe("Batch PoB2 config key/value entries [{ key, value }] (action='config')."),
  custom_mods: z
    .string()
    .optional()
    .describe(
      "Hypothetical player-side custom modifier lines (action='config'; injects into player modList only—never pass enemy/map mods or unconfirmed red-text guesses).",
    ),
  itemSetId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Target ItemSet ID to switch to (action='switch_set'; numeric string or ID from view='sets').",
    ),
  skillSetId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Target SkillSet ID to switch to (action='switch_set'; numeric string or ID from view='sets').",
    ),
  specId: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Target 1-based passive TreeSpec index to switch to (action='switch_set')."),
  configSetId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Target ConfigSet ID to switch to (action='switch_set'; numeric string or ID from view='sets').",
    ),
  lang: MCP_LANG_SCHEMA.optional().describe(MCP_LANG_DESCRIPTION),
} as const;

const WHAT_IF_JSON_SCHEMA = z.object(WHAT_IF_JSON_FIELDS).strict();

const RUNTIME_SCALAR_SCHEMA = z.union([z.string(), z.number().finite(), z.boolean()]);
const RUNTIME_CONFIG_VAR_ENTRY = z
  .object({
    key: z.string().min(1),
    value: RUNTIME_SCALAR_SCHEMA,
  })
  .strict();

const RUNTIME_CONFIG_VARS_RECORD = z.custom<Readonly<Record<string, string | number | boolean>>>(
  (val): val is Readonly<Record<string, string | number | boolean>> => {
    if (!isRecord(val)) {
      return false;
    }
    for (const v of Object.values(val)) {
      const okVal =
        typeof v === "string" ||
        typeof v === "boolean" ||
        (typeof v === "number" && Number.isFinite(v));
      if (!okVal) {
        return false;
      }
    }
    return true;
  },
  {
    message:
      "config_vars must be an array of { key, value } entries or a plain object of string/number/boolean values.",
  },
);

const POSITIVE_INT_TEXT_RE = /^[1-9]\d*$/;
const NUMERIC_TEXT_RE = /^-?\d+(?:\.\d+)?$/;

function parsePositiveSafeIntString(raw: string): number | null {
  const trimmed = raw.trim();
  if (!POSITIVE_INT_TEXT_RE.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && String(parsed) === trimmed ? parsed : null;
}

function isValidSetIdString(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (NUMERIC_TEXT_RE.test(trimmed)) {
    return parsePositiveSafeIntString(trimmed) !== null;
  }
  return true;
}

const RUNTIME_SET_ID_SCHEMA = z.union([
  z.string().min(1).refine(isValidSetIdString, {
    message: "Set ID must be a positive safe integer (>= 1) or a non-numeric set identifier.",
  }),
  z.number().int().min(1),
]);
const RUNTIME_SPEC_ID_SCHEMA = z.union([
  z.number().int().min(1),
  z
    .string()
    .min(1)
    .refine((s) => parsePositiveSafeIntString(s) !== null, {
      message: "Parameter 'specId' must be a positive safe integer.",
    }),
]);

const WHAT_IF_RUNTIME_SCHEMA = z
  .object({
    ...WHAT_IF_JSON_FIELDS,
    config_value: RUNTIME_SCALAR_SCHEMA.optional(),
    config_vars: z
      .union([z.array(RUNTIME_CONFIG_VAR_ENTRY), RUNTIME_CONFIG_VARS_RECORD])
      .optional(),
    itemSetId: RUNTIME_SET_ID_SCHEMA.optional(),
    skillSetId: RUNTIME_SET_ID_SCHEMA.optional(),
    specId: RUNTIME_SPEC_ID_SCHEMA.optional(),
    configSetId: RUNTIME_SET_ID_SCHEMA.optional(),
  })
  .strict();

export type WhatIfRuntimeArgs = z.infer<typeof WHAT_IF_RUNTIME_SCHEMA>;

export const WHAT_IF_TOOL_INPUT_SCHEMA = wrapDualGeminiInputSchema(
  WHAT_IF_JSON_SCHEMA,
  WHAT_IF_RUNTIME_SCHEMA,
);

const COMMON_KEYS: readonly string[] = ["action", "build_id", "commit", "red_text_ack", "lang"];
const ALLOWED_KEYS_BY_ACTION: Readonly<Record<WhatIfAction, ReadonlySet<string>>> = {
  equip: new Set([...COMMON_KEYS, "slot", "item_text"]),
  tree: new Set([...COMMON_KEYS, "add_nodes", "remove_nodes", "alloc_mode"]),
  skill: new Set([
    ...COMMON_KEYS,
    "gem_group",
    "gem_index",
    "gem_level",
    "gem_quality",
    "gem_enabled",
    "set1",
    "set2",
    "set3",
  ]),
  config: new Set([...COMMON_KEYS, "config_key", "config_value", "config_vars", "custom_mods"]),
  switch_set: new Set([...COMMON_KEYS, "itemSetId", "skillSetId", "specId", "configSetId"]),
};

const FINITE_NUMBER_TEXT_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function assertValidConfigKey(rawKey: string, fieldName: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length === 0 || isPrototypePollutionKey(trimmed)) {
    throw new McpGuardError("POE2-INVALID-ARGS", `Invalid ${fieldName} '${rawKey}'.`);
  }
  assertSafeTextInput(trimmed, fieldName);
  return trimmed;
}

function coerceConfigScalarValue(
  raw: string | number | boolean,
  fieldName: string,
): string | number | boolean {
  if (typeof raw === "boolean") {
    return raw;
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      throw new McpGuardError("POE2-INVALID-ARGS", `Parameter '${fieldName}' must be finite.`);
    }
    return raw;
  }
  assertSafeTextInput(raw, fieldName);
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "true") {
    return true;
  }
  if (lower === "false") {
    return false;
  }
  if (FINITE_NUMBER_TEXT_RE.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return raw;
}

function normalizeConfigVars(
  rawVars: WhatIfRuntimeArgs["config_vars"],
): Record<string, string | number | boolean> | undefined {
  if (rawVars === undefined) {
    return undefined;
  }
  const entries: Array<[string, string | number | boolean]> = [];
  if (Array.isArray(rawVars)) {
    for (const entry of rawVars) {
      const k = assertValidConfigKey(entry.key, "config_vars key");
      entries.push([k, coerceConfigScalarValue(entry.value, "config_vars")]);
    }
    return Object.fromEntries(entries);
  }
  if (isRecord(rawVars)) {
    for (const [varKey, varVal] of Object.entries(rawVars)) {
      const k = assertValidConfigKey(varKey, "config_vars key");
      entries.push([k, coerceConfigScalarValue(varVal, "config_vars")]);
    }
    return Object.fromEntries(entries);
  }
  throw new McpGuardError("POE2-INVALID-ARGS", "Parameter 'config_vars' must be an array.");
}

function normalizeSetTargetId(
  raw: string | number | undefined,
  fieldName: string,
): number | string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 1) {
      throw new McpGuardError(
        "POE2-INVALID-ARGS",
        `Parameter '${fieldName}' must be a positive safe integer (>= 1).`,
      );
    }
    return raw;
  }
  assertSafeTextInput(raw, fieldName);
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new McpGuardError("POE2-INVALID-ARGS", `Parameter '${fieldName}' must be non-empty.`);
  }
  if (NUMERIC_TEXT_RE.test(trimmed)) {
    const parsed = parsePositiveSafeIntString(trimmed);
    if (parsed === null) {
      throw new McpGuardError(
        "POE2-INVALID-ARGS",
        `Parameter '${fieldName}' must be a positive safe integer (>= 1).`,
      );
    }
    return parsed;
  }
  return trimmed;
}

function normalizeSpecTargetId(raw: string | number | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 1) {
      throw new McpGuardError(
        "POE2-INVALID-ARGS",
        "Parameter 'specId' must be a positive safe integer.",
      );
    }
    return raw;
  }
  assertSafeTextInput(raw, "specId");
  const parsed = parsePositiveSafeIntString(raw);
  if (parsed === null) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      "Parameter 'specId' must be a positive safe integer.",
    );
  }
  return parsed;
}

export function parseWhatIfCommand(args: WhatIfRuntimeArgs): ParsedWhatIfCommand {
  assertAllowedBranchKeys(args, "action", args.action, ALLOWED_KEYS_BY_ACTION, "poe2_what_if");
  if (args.red_text_ack !== undefined) {
    assertNoCookiesOrSecrets(args.red_text_ack, "red_text_ack");
  }

  switch (args.action) {
    case "equip": {
      const slot = requireNonEmptyParam(args.slot, "slot", "what_if action='equip'");
      const itemText = requireNonEmptyParam(args.item_text, "item_text", "what_if action='equip'");
      assertSafeTextInput(itemText, "item_text");
      return { kind: "mutation", spec: { slot, itemText } };
    }

    case "tree":
      if (
        (args.add_nodes === undefined || args.add_nodes.length === 0) &&
        (args.remove_nodes === undefined || args.remove_nodes.length === 0) &&
        args.alloc_mode === undefined
      ) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "what_if action='tree' requires add_nodes, remove_nodes, or alloc_mode.",
        );
      }
      return {
        kind: "mutation",
        spec: {
          ...(args.add_nodes !== undefined ? { addNodes: args.add_nodes } : {}),
          ...(args.remove_nodes !== undefined ? { removeNodes: args.remove_nodes } : {}),
          ...(args.alloc_mode !== undefined ? { allocMode: args.alloc_mode } : {}),
        },
      };

    case "skill": {
      const hasGemField =
        args.gem_level !== undefined ||
        args.gem_quality !== undefined ||
        args.gem_enabled !== undefined;
      if (hasGemField && (args.gem_group === undefined || args.gem_index === undefined)) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "what_if action='skill' with gem_level, gem_quality, or gem_enabled requires both gem_group and gem_index.",
        );
      }
      if (
        !hasGemField &&
        args.set1 === undefined &&
        args.set2 === undefined &&
        args.set3 === undefined
      ) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "what_if action='skill' requires at least one of gem_level, gem_quality, gem_enabled, set1, set2, or set3.",
        );
      }
      return {
        kind: "mutation",
        spec: {
          ...(args.gem_group !== undefined ? { gemGroup: args.gem_group } : {}),
          ...(args.gem_index !== undefined ? { gemIndex: args.gem_index } : {}),
          ...(args.gem_level !== undefined ? { gemLevel: args.gem_level } : {}),
          ...(args.gem_quality !== undefined ? { gemQuality: args.gem_quality } : {}),
          ...(args.gem_enabled !== undefined ? { gemEnabled: args.gem_enabled } : {}),
          ...(args.set1 !== undefined ? { set1: args.set1 } : {}),
          ...(args.set2 !== undefined ? { set2: args.set2 } : {}),
          ...(args.set3 !== undefined ? { set3: args.set3 } : {}),
        },
      };
    }

    case "config": {
      if (args.config_key !== undefined && args.config_value === undefined) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "what_if action='config' with config_key requires config_value.",
        );
      }
      if (args.config_value !== undefined && args.config_key === undefined) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "what_if action='config' with config_value requires config_key.",
        );
      }
      const cleanConfigKey =
        args.config_key !== undefined
          ? assertValidConfigKey(args.config_key, "config_key")
          : undefined;
      const coercedVal =
        args.config_value !== undefined
          ? coerceConfigScalarValue(args.config_value, "config_value")
          : undefined;
      const normalizedVars = normalizeConfigVars(args.config_vars);
      if (args.custom_mods !== undefined) {
        assertSafeTextInput(args.custom_mods, "custom_mods");
      }
      return {
        kind: "mutation",
        spec: {
          ...(cleanConfigKey !== undefined ? { configKey: cleanConfigKey } : {}),
          ...(coercedVal !== undefined ? { configValue: coercedVal } : {}),
          ...(normalizedVars !== undefined ? { configVars: normalizedVars } : {}),
          ...(args.custom_mods !== undefined ? { customMods: args.custom_mods } : {}),
        },
      };
    }

    case "switch_set": {
      const itemSetId = normalizeSetTargetId(args.itemSetId, "itemSetId");
      const skillSetId = normalizeSetTargetId(args.skillSetId, "skillSetId");
      const specId = normalizeSpecTargetId(args.specId);
      const configSetId = normalizeSetTargetId(args.configSetId, "configSetId");
      if (
        itemSetId === undefined &&
        skillSetId === undefined &&
        specId === undefined &&
        configSetId === undefined
      ) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          "what_if action='switch_set' requires at least one of itemSetId, skillSetId, specId, or configSetId.",
        );
      }
      return {
        kind: "switch_set",
        targetSpec: {
          ...(itemSetId !== undefined ? { itemSetId } : {}),
          ...(skillSetId !== undefined ? { skillSetId } : {}),
          ...(specId !== undefined ? { specId } : {}),
          ...(configSetId !== undefined ? { configSetId } : {}),
        },
      };
    }
  }
}
