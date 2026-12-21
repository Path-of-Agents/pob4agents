// SPDX-License-Identifier: GPL-3.0-only
import {
  makeNoOpError,
  parseConfigValue,
  parseKeyValueConfigOverrides,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  ownValue,
  resolveSchemaErrorCode,
} from "@pob4agents/core";
import { normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import {
  MAX_CHARACTER_LEVEL,
  MAX_GEM_LEVEL,
  MAX_GEM_QUALITY,
  MAX_NODE_ALLOC_MODE,
} from "@pob4agents/schema";
import { parseJsonOrFile } from "../../../assets/data_loader.js";
import { callDaemon } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { handleWhatIfSet } from "./what_if_set.js";

const LEGACY_WHATIF_FLAG_DOMAIN: Readonly<Record<string, string>> = {
  "--tree-node": "tree",
  "--alloc-mode": "tree",
  "--attribute-node": "tree",
  "--isolated-node": "tree",
  "--anoint-preview": "tree",
  "--slot": "equip",
  "--item-file": "equip",
  "--item-text": "equip",
  "--unequip": "equip",
  "--weapon-swap": "equip",
  "--mod-edit": "equip",
  "--gem": "skill",
  "--gem-group": "skill",
  "--gem-index": "skill",
  "--gem-level": "skill",
  "--gem-quality": "skill",
  "--gem-enabled": "skill",
  "--set1": "skill",
  "--set2": "skill",
  "--set3": "skill",
  "--main-socket-group": "skill",
  "--main-active-skill": "skill",
  "--level": "config",
  "--config-key": "config",
  "--config-value": "config",
  "--custom-mods": "config",
  "--spec": "apply",
  "--spec-file": "apply",
  "--ops": "apply",
  "--variants": "apply",
};

const UNEQUIP_USE_SLOT_SENTINEL = "__USE_SLOT__";

function parseBoolOption(raw: string | undefined, flagName: string): boolean | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const low = raw.trim().toLowerCase();
  if (low === "true" || low === "1" || low === "yes") {
    return true;
  }
  if (low === "false" || low === "0" || low === "no") {
    return false;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Option '${flagName}' expects true|false (got '${echoArg(raw)}').`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function preprocessUnequipArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === undefined) continue;
    if (tok === "--unequip") {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("-")) {
        out.push("--unequip", UNEQUIP_USE_SLOT_SENTINEL);
        continue;
      }
    }
    out.push(tok);
  }
  return out;
}

function formatWhatIfMarkdown(res: Readonly<Record<string, unknown>>): string {
  const mode = typeof res.mode === "string" ? res.mode : "cow";
  const applied = res.applied === true;
  const target = typeof res.target === "string" ? res.target : "main";
  const lines = [`### PoE2 CoW What-If (${mode} | slot=\`${target}\` | applied=${applied})`];
  if (typeof res.label === "string" && res.label.length > 0) {
    lines.push(`> ${res.label}`);
  }
  if (Array.isArray(res.results)) {
    for (let i = 0; i < res.results.length; i += 1) {
      const entry = res.results[i];
      if (isRecord(entry) && typeof entry.label === "string" && entry.label.length > 0) {
        lines.push(`- Variant #${i + 1}: ${entry.label}`);
      }
    }
  }

  const delta = isRecord(res.delta) ? res.delta : {};
  for (const [metric, entry] of Object.entries(delta)) {
    if (!isRecord(entry)) continue;
    const before = typeof entry.before === "number" ? entry.before : 0;
    const after = typeof entry.after === "number" ? entry.after : 0;
    const d = typeof entry.delta === "number" ? entry.delta : 0;
    const pct =
      typeof entry.deltaPct === "number" ? ` (${d >= 0 ? "+" : ""}${entry.deltaPct}%)` : "";
    lines.push(`- ${metric}: ${before} -> ${after} (${d >= 0 ? "+" : ""}${d}${pct})`);
  }
  if (typeof res.restoreFallback === "string" && res.restoreFallback.length > 0) {
    lines.push(`- [restoreFallback] ${res.restoreFallback}`);
  }
  const warnings = Array.isArray(res.warnings) ? res.warnings : [];
  for (const w of warnings) {
    if (typeof w === "string" && w.length > 0) {
      lines.push(`- [warning] ${w}`);
    }
  }
  return lines.join("\n");
}

async function dispatchWhatIf(
  ctx: CliCommandContext,
  target: string,
  apply: boolean,
  params: Readonly<Record<string, unknown>>,
): Promise<number> {
  const res = await callDaemon(
    "what_if",
    {
      target: resolveTargetSlot(target, ctx.env),
      apply,
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
      ...params,
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform, timeoutMs: 90_000 },
  );
  return emitCommandOutput(ctx, res, formatWhatIfMarkdown(res));
}

async function handleWhatIfEquip(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    preprocessUnequipArgs(args),
    {
      booleans: ["--apply", "--clipboard"],
      strings: ["--target", "--slot", "--item-text", "--item-file", "--unequip", "--weapon-swap"],
      multiples: ["--mod-edit"],
    },
    "what-if equip",
  );
  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const apply = parsed.booleans.get("--apply") === true;
  const rawSlot = parsed.strings.get("--slot");
  const itemText = parsed.strings.get("--item-text");
  const itemFile = parsed.strings.get("--item-file");
  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const rawUnequip = parsed.strings.get("--unequip");
  const weaponSwap = parseBoolOption(parsed.strings.get("--weapon-swap"), "--weapon-swap");
  const rawModEdits = parsed.multiples.get("--mod-edit") ?? [];

  if (
    rawSlot === undefined &&
    rawUnequip === undefined &&
    weaponSwap === undefined &&
    rawModEdits.length === 0
  ) {
    throw makeNoOpError(
      "what-if equip requires at least one mutation (--slot with --item-text/--item-file/--clipboard, --unequip, --weapon-swap, or --mod-edit).",
    );
  }
  if (itemText !== undefined && itemFile !== undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Use either --item-text or --item-file, not both.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  let canonSlot =
    rawSlot !== undefined
      ? normalizePoe2EquipmentSlot(rawSlot, { command: "what-if equip" })
      : undefined;
  let canonUnequip: string | undefined;
  if (rawUnequip === UNEQUIP_USE_SLOT_SENTINEL) {
    if (canonSlot === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        '--unequip requires --slot "<SLOT>" or an explicit slot name (--unequip "<SLOT>").',
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    canonUnequip = canonSlot;
    canonSlot = undefined;
  } else if (rawUnequip !== undefined) {
    canonUnequip = normalizePoe2EquipmentSlot(rawUnequip, { command: "what-if equip" });
  }

  let resolvedItemText: string | undefined;
  if (itemText !== undefined || itemFile !== undefined || useClipboard) {
    resolvedItemText = resolveCliInput({
      inline: itemText,
      filePath: itemFile,
      useClipboard,
      cwd: ctx.cwd,
      io: ctx.io,
      platform: ctx.options.platform,
      clipboardRunner: ctx.options.clipboardRunner,
    }).content;
  }

  if (
    canonSlot !== undefined &&
    resolvedItemText === undefined &&
    canonUnequip === undefined &&
    weaponSwap === undefined &&
    rawModEdits.length === 0
  ) {
    throw makeNoOpError(
      "`--slot` requires --item-text, --item-file, --clipboard, --unequip, or --mod-edit (POE2-NO-OP).",
    );
  }

  const modEdits = rawModEdits.map((raw) => parseJsonOrFile(raw, ctx.cwd));
  return dispatchWhatIf(ctx, target, apply, {
    ...(canonSlot !== undefined ? { slot: canonSlot } : {}),
    ...(resolvedItemText !== undefined ? { item_text: resolvedItemText } : {}),
    ...(canonUnequip !== undefined ? { unequip_slot: canonUnequip } : {}),
    ...(weaponSwap !== undefined ? { weapon_swap: weaponSwap } : {}),
    ...(modEdits.length > 0 ? { mod_edits: modEdits } : {}),
  });
}

async function handleWhatIfTree(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--apply", "--isolated-node", "--anoint-preview"],
      strings: ["--target", "--tree-node", "--alloc-mode", "--attribute-node", "--attribute"],
    },
    "what-if tree",
  );
  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const apply = parsed.booleans.get("--apply") === true;
  const treeNode = parseIntFlag(parsed.strings.get("--tree-node"), "--tree-node", { min: 1 });
  const allocMode = parseIntFlag(parsed.strings.get("--alloc-mode"), "--alloc-mode", {
    min: 0,
    max: MAX_NODE_ALLOC_MODE,
  });
  const attributeNode = parseIntFlag(parsed.strings.get("--attribute-node"), "--attribute-node", {
    min: 1,
  });
  const attribute = parsed.strings.get("--attribute");
  const anointPreview =
    parsed.booleans.get("--isolated-node") === true ||
    parsed.booleans.get("--anoint-preview") === true;

  if (treeNode === undefined && allocMode === undefined && attributeNode === undefined) {
    throw makeNoOpError(
      "what-if tree requires at least one of --tree-node, --alloc-mode, or --attribute-node (POE2-NO-OP).",
    );
  }
  return dispatchWhatIf(ctx, target, apply, {
    ...(treeNode !== undefined ? { tree_node: treeNode } : {}),
    ...(allocMode !== undefined ? { alloc_mode: allocMode } : {}),
    ...(anointPreview ? { anoint_preview: true } : {}),
    ...(attributeNode !== undefined ? { attribute_node: attributeNode } : {}),
    ...(attribute !== undefined ? { attribute } : {}),
  });
}

async function handleWhatIfSkill(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--apply"],
      strings: [
        "--target",
        "--gem-group",
        "--gem-index",
        "--gem-level",
        "--gem-quality",
        "--gem-enabled",
        "--set1",
        "--set2",
        "--set3",
        "--main-socket-group",
        "--main-active-skill",
      ],
    },
    "what-if skill",
  );
  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const apply = parsed.booleans.get("--apply") === true;
  const gemGroup = parseIntFlag(parsed.strings.get("--gem-group"), "--gem-group", { min: 1 });
  const gemIndex = parseIntFlag(parsed.strings.get("--gem-index"), "--gem-index", { min: 1 });
  const gemLevel = parseIntFlag(parsed.strings.get("--gem-level"), "--gem-level", {
    min: 1,
    max: MAX_GEM_LEVEL,
  });
  const gemQuality = parseIntFlag(parsed.strings.get("--gem-quality"), "--gem-quality", {
    min: 0,
    max: MAX_GEM_QUALITY,
  });
  const gemEnabled = parseBoolOption(parsed.strings.get("--gem-enabled"), "--gem-enabled");
  const set1 = parseBoolOption(parsed.strings.get("--set1"), "--set1");
  const set2 = parseBoolOption(parsed.strings.get("--set2"), "--set2");
  const set3 = parseBoolOption(parsed.strings.get("--set3"), "--set3");
  const mainSocketGroup = parseIntFlag(
    parsed.strings.get("--main-socket-group"),
    "--main-socket-group",
    { min: 1 },
  );
  const mainActiveSkill = parseIntFlag(
    parsed.strings.get("--main-active-skill"),
    "--main-active-skill",
    { min: 1 },
  );

  const hasGemOrWeaponSetEdit =
    gemIndex !== undefined ||
    gemLevel !== undefined ||
    gemQuality !== undefined ||
    gemEnabled !== undefined ||
    set1 !== undefined ||
    set2 !== undefined ||
    set3 !== undefined;
  const hasMainSkillEdit = mainSocketGroup !== undefined || mainActiveSkill !== undefined;

  if (!hasGemOrWeaponSetEdit && !hasMainSkillEdit) {
    throw makeNoOpError(
      "what-if skill requires at least one skill edit (--main-socket-group, --main-active-skill, --gem-level, --gem-quality, --gem-enabled, --set1, --set2, or --set3) (POE2-NO-OP).",
    );
  }
  if (hasGemOrWeaponSetEdit && gemGroup === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "what-if skill requires --gem-group <1-based index> for gem or weapon-set edits.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  return dispatchWhatIf(ctx, target, apply, {
    ...(gemGroup !== undefined ? { gem_group: gemGroup } : {}),
    ...(gemIndex !== undefined ? { gem_index: gemIndex } : {}),
    ...(gemLevel !== undefined ? { gem_level: gemLevel } : {}),
    ...(gemQuality !== undefined ? { gem_quality: gemQuality } : {}),
    ...(gemEnabled !== undefined ? { gem_enabled: gemEnabled } : {}),
    ...(set1 !== undefined ? { set1 } : {}),
    ...(set2 !== undefined ? { set2 } : {}),
    ...(set3 !== undefined ? { set3 } : {}),
    ...(mainSocketGroup !== undefined ? { main_socket_group: mainSocketGroup } : {}),
    ...(mainActiveSkill !== undefined ? { main_active_skill: mainActiveSkill } : {}),
  });
}

async function handleWhatIfConfig(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--apply"],
      multiples: ["--set"],
      strings: ["--target", "--level", "--config-key", "--config-value", "--custom-mods"],
    },
    "what-if config",
  );
  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const apply = parsed.booleans.get("--apply") === true;
  const level = parseIntFlag(parsed.strings.get("--level"), "--level", {
    min: 1,
    max: MAX_CHARACTER_LEVEL,
  });
  const configKey = parsed.strings.get("--config-key");
  const configValueRaw = parsed.strings.get("--config-value");
  const customMods = parsed.strings.get("--custom-mods");
  const setEntries = parsed.multiples.get("--set") ?? [];
  const configVars =
    setEntries.length > 0
      ? parseKeyValueConfigOverrides(setEntries, "--set", { allowCustomMods: true })
      : undefined;

  if (
    level === undefined &&
    configKey === undefined &&
    customMods === undefined &&
    configVars === undefined
  ) {
    throw makeNoOpError(
      "what-if config requires at least one of --level, --set key=val, --config-key, or --custom-mods (POE2-NO-OP).",
    );
  }
  return dispatchWhatIf(ctx, target, apply, {
    ...(level !== undefined ? { level } : {}),
    ...(configKey !== undefined ? { config_key: configKey } : {}),
    ...(configValueRaw !== undefined ? { config_value: parseConfigValue(configValueRaw) } : {}),
    ...(configVars !== undefined ? { config_vars: configVars } : {}),
    ...(customMods !== undefined ? { custom_mods: customMods } : {}),
  });
}

async function handleWhatIfApply(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--apply", "--commit"],
      strings: ["--target", "--spec", "--spec-file", "--ops", "--variants"],
    },
    "what-if apply",
  );
  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const doApply =
    parsed.booleans.get("--apply") === true || parsed.booleans.get("--commit") === true;
  const specRaw = parsed.strings.get("--spec") ?? parsed.strings.get("--spec-file");
  const opsRaw = parsed.strings.get("--ops");
  const variantsRaw = parsed.strings.get("--variants");

  const modeCount =
    (specRaw !== undefined ? 1 : 0) +
    (opsRaw !== undefined ? 1 : 0) +
    (variantsRaw !== undefined ? 1 : 0);
  if (modeCount > 1) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Use only one of --spec/--spec-file, --ops, or --variants in `what-if apply`.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  if (variantsRaw !== undefined) {
    const parsedVariants = parseJsonOrFile(variantsRaw, ctx.cwd);
    if (!Array.isArray(parsedVariants) || parsedVariants.length === 0) {
      throw makeNoOpError(
        "Empty or non-array `--variants` passed to `what-if apply` (POE2-NO-OP).",
      );
    }
    return dispatchWhatIf(ctx, target, false, { variants: parsedVariants });
  }

  if (opsRaw !== undefined) {
    const parsedOps = parseJsonOrFile(opsRaw, ctx.cwd);
    if (!Array.isArray(parsedOps)) {
      throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "--ops must be a JSON array.", {
        exitCode: EXIT_CODES.INVALID_ARGS,
      });
    }
    if (parsedOps.length === 0) {
      throw makeNoOpError("Empty `--ops` array provided to `what-if apply` (POE2-NO-OP).");
    }
    return dispatchWhatIf(ctx, target, doApply, { ops: parsedOps });
  }

  if (specRaw === undefined) {
    throw makeNoOpError(
      "what-if apply requires --spec <json|@file>, --spec-file <path>, --ops <json|@file>, or --variants <json|@file> (POE2-NO-OP).",
    );
  }
  const parsedSpec = parseJsonOrFile(specRaw, ctx.cwd);
  if (!isRecord(parsedSpec)) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "--spec must be a JSON object.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }

  if (Array.isArray(parsedSpec.ops) && parsedSpec.ops.length === 0) {
    throw makeNoOpError("Empty `ops` array provided to `what-if apply` (POE2-NO-OP).");
  }
  if (Array.isArray(parsedSpec.variants) && parsedSpec.variants.length === 0) {
    throw makeNoOpError("Empty `variants` array provided to `what-if apply` (POE2-NO-OP).");
  }

  // The spec's `apply` only adds to --apply (as in the oracle); left in the spec it would
  // override the flag in the request. A spec `target` still names the slot, as there.
  const { apply: specApply, ...specFields } = parsedSpec;
  const effectiveApply = doApply || specApply === true;
  const mutationKeys = Object.keys(specFields).filter((k) => k !== "target");
  if (mutationKeys.length === 0) {
    throw makeNoOpError("`--spec` contains no mutation fields (POE2-NO-OP).");
  }
  return dispatchWhatIf(ctx, target, effectiveApply, specFields);
}

async function handleWhatIfGroup(ctx: CliCommandContext): Promise<number> {
  const sub = ctx.subArgs[0];
  const rest = ctx.subArgs.slice(1);
  switch (sub) {
    case "equip":
      return handleWhatIfEquip(ctx, rest);
    case "tree":
      return handleWhatIfTree(ctx, rest);
    case "skill":
      return handleWhatIfSkill(ctx, rest);
    case "config":
      return handleWhatIfConfig(ctx, rest);
    case "set":
      return handleWhatIfSet(ctx, rest);
    case "apply":
      return handleWhatIfApply(ctx, rest);
    default: {
      if (sub?.startsWith("-")) {
        for (const rawTok of ctx.subArgs) {
          if (!rawTok.startsWith("-")) {
            continue;
          }
          const eqIdx = rawTok.indexOf("=");
          const flagName = (eqIdx >= 0 ? rawTok.slice(0, eqIdx) : rawTok).toLowerCase();
          const suggestedDomain = ownValue(LEGACY_WHATIF_FLAG_DOMAIN, flagName);
          if (suggestedDomain !== undefined) {
            throw new AppError(
              resolveSchemaErrorCode("POE2-CLI-MIGRATION", "POE2-INVALID-ARGS"),
              "InvalidArgs",
              `Legacy flat 'pob2 what-if ${flagName}' syntax requires an explicit domain subcommand (equip|tree|skill|config|set|apply).`,
              {
                exitCode: EXIT_CODES.INVALID_ARGS,
                hint: "Use 'pob2 what-if <tree|equip|skill|config|set|apply> ...'.",
                equivalentCommand: `pob2 what-if ${suggestedDomain} ${ctx.subArgs.map(echoArg).join(" ")}`,
                ruleId: "POE2_CLI_WHATIF_DOMAIN_SUBCOMMAND",
              },
            );
          }
        }
      }
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        sub === undefined
          ? "Missing what-if subcommand. Expected one of: equip, tree, skill, config, set, apply."
          : `Unknown what-if subcommand '${echoArg(sub)}'. Expected one of: equip, tree, skill, config, set, apply.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: "Use 'pob2 what-if <tree|equip|skill|config|set|apply> ...'.",
        },
      );
    }
  }
}

export function registerWhatIfCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "what-if",
    summary:
      "Run CoW what-if mutations by domain (equip|tree|skill|config|set|apply) with strict #TG-TS3 POE2-NO-OP exit 1.",
    usage: "<equip|tree|skill|config|set|apply> [options]",
    subcommands: [
      {
        name: "equip",
        usage:
          "[--slot <S> (--item-text <T>|--item-file <F>|--clipboard)] [--unequip [S]] [--weapon-swap true|false] [--apply]",
        summary:
          "Test equipping/unequipping items (incl. WS1/WS2/WS3 slots) or toggling Weapon Set 2 in CoW.",
      },
      {
        name: "tree",
        usage:
          "[--tree-node <id>] [--alloc-mode 0|1|2|3] [--isolated-node] [--attribute-node <id> --attribute str|dex|int] [--apply]",
        summary:
          "Test passive tree node toggles, WS1/WS2/WS3 allocMode, or +5 attribute overrides.",
      },
      {
        name: "skill",
        usage:
          "[--main-socket-group <n>] [--main-active-skill <n>] [--gem-group <n> [--gem-index <n>] [--gem-level <n>] [--gem-quality <n>] [--gem-enabled true|false] [--set1 true|false] [--set2 true|false] [--set3 true|false]] [--apply]",
        summary:
          "Switch main skill group/active skill, test gem edits, or edit WS1/WS2/WS3 bindings (enforces POE2-NO-OP).",
      },
      {
        name: "config",
        usage:
          "[--level <n>] [--set key=val]... [--config-key <k> --config-value <v>] [--custom-mods <txt>] [--apply]",
        summary:
          "Test character level, Configuration toggles (--set key=val), or custom mods (zero Tribute drift).",
      },
      {
        name: "set",
        usage:
          "[--list] [--item-set <id>] [--skill-set <id>] [--spec-id <n>] [--config-set <id>] [--apply|--commit]",
        summary:
          "List build sets or trial-switch/compare ItemSet, SkillSet, TreeSpec, and ConfigSet (reverts unless --apply/--commit).",
      },
      {
        name: "apply",
        usage:
          "(--spec <json|@file> | --spec-file <path> | --ops <json|@file> | --variants <json|@file>) [--apply|--commit]",
        summary: "Execute atomic multi-domain CoW mutation or variant batch.",
        examples: [
          `pob2 what-if apply --ops '[{"config":{"enemyDistance":1,"enemyLightningResist":0}}]'`,
          `pob2 what-if apply --ops '[{"tree":{"addNodes":[12345]}},{"skill":{"gemGroup":1,"gemIndex":2,"gemLevel":21}}]' --apply`,
          `pob2 what-if apply --ops '[{"equip":{"slot":"Ring 1","unequip":true}}]'`,
          "Supported --ops keys: config ({level, customMods, <configVar>}), equip ({slot, itemText, unequip, weaponSwap, modEdits}), tree ({treeNode, addNodes, removeNodes, treeAction, allocMode, attributeNode, attribute, replace}), skill ({gemGroup, gemIndex, gemLevel, gemQuality, gemEnabled, set1, set2, set3, mainSocketGroup, mainActiveSkill}).",
        ],
      },
    ],
    handler: handleWhatIfGroup,
  });
}
