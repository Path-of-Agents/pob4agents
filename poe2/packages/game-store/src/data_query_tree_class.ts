// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, foldHan, isPrototypePollutionKey } from "@pob4agents/core";
import {
  POE2_CLASSES_AND_ASCENDANCIES_I18N,
  resolvePoe2ClassOrAscendancyEn,
} from "@pob4agents/game-data";
import {
  resolveSwitchableNodeFields,
  type TreeLuaClassOption,
  type TreeNodeSwitchContext,
} from "@pob4agents/lua-bridge";

export interface ResolvedTreeClassFilter {
  /** Canonical English class or ascendancy name (e.g. "Duelist", "Mercenary", "Abyssal Lich"). */
  readonly resolvedClass: string;
  /** Base class name matching `PassiveSpec.lua` `curClassName`. */
  readonly className: string;
  /** Ascendancy name when the filter targets an ascendancy; omitted for base classes. */
  readonly ascendClassName?: string | undefined;
  readonly switchContext: TreeNodeSwitchContext;
}

export interface NormalizedSwitchVariant {
  readonly key: string;
  readonly name: string;
  readonly ascendancyName: string;
  readonly stats: readonly string[];
  readonly joinedStats: string;
  readonly optionId?: number | undefined;
}

export interface SwitchVariantSummary {
  readonly name: string;
  readonly ascendancyName?: string | undefined;
  readonly stats: readonly string[];
  readonly optionId?: number | undefined;
}

export interface ResolvedTreeNodeDisplay {
  readonly name: string;
  readonly stats: readonly string[];
  readonly ascendancyName: string;
  readonly switched: boolean;
  /** True when class switching actually changed name, ascendancyName, or normalized stats. */
  readonly switchedDiff: boolean;
  readonly resolvedClass?: string | undefined;
  readonly switchVariants?: Readonly<Record<string, SwitchVariantSummary>> | undefined;
}

const CLASS_FILTER_BY_EN_LOWER = new Map<string, ResolvedTreeClassFilter>();
const PLACEHOLDER_CLASS_ALIASES = new Map<string, string>();

for (const entry of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
  const filter: ResolvedTreeClassFilter =
    entry.kind === "ascendancy"
      ? {
          resolvedClass: entry.en,
          className: entry.className,
          ascendClassName: entry.en,
          switchContext: { className: entry.className, ascendClassName: entry.en },
        }
      : {
          resolvedClass: entry.en,
          className: entry.en,
          switchContext: { className: entry.en },
        };
  CLASS_FILTER_BY_EN_LOWER.set(entry.en.toLowerCase(), filter);
}

for (const [en, aliases] of [
  ["Marauder", ["野蛮人", "野蠻人"]],
  ["Templar", ["圣堂武僧", "聖堂武僧", "圣宗"]],
] as const) {
  const filter: ResolvedTreeClassFilter = {
    resolvedClass: en,
    className: en,
    switchContext: { className: en },
  };
  CLASS_FILTER_BY_EN_LOWER.set(en.toLowerCase(), filter);
  PLACEHOLDER_CLASS_ALIASES.set(en.toLowerCase(), en);
  for (const alias of aliases) {
    const low = alias.toLowerCase();
    PLACEHOLDER_CLASS_ALIASES.set(low, en);
    PLACEHOLDER_CLASS_ALIASES.set(foldHan(low), en);
  }
}

export function normalizeWhitespaceAndEscapes(raw: string): string {
  const unescaped = raw.replaceAll("\\n", " ").replaceAll("\\r", " ").replaceAll("\\t", " ");
  let out = "";
  let prevSpace = true;
  for (let i = 0; i < unescaped.length; i += 1) {
    const code = unescaped.charCodeAt(i);
    const isWs = code === 32 || code === 9 || code === 10 || code === 13 || code === 160;
    if (isWs) {
      if (!prevSpace) {
        out += " ";
        prevSpace = true;
      }
    } else {
      out += unescaped.charAt(i);
      prevSpace = false;
    }
  }
  return prevSpace && out.length > 0 ? out.slice(0, -1) : out;
}

/**
 * Normalize Lua stat strings: split true multi-stat `\n` boundaries (followed by uppercase/sign/digit)
 * into separate stat lines while joining mid-sentence line wraps (followed by lowercase) with a space.
 */
export function normalizeLuaStatLines(rawStats: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const raw of rawStats) {
    const normalizedBreaks = raw.replaceAll("\\r\\n", "\\n").replaceAll("\r\n", "\n");
    const pieces = normalizedBreaks.split(/\\n|\n/);
    let current = "";
    for (const rawPiece of pieces) {
      const piece = normalizeWhitespaceAndEscapes(rawPiece);
      if (piece.length === 0) {
        continue;
      }
      const firstCode = piece.charCodeAt(0);
      const isContinuation = firstCode >= 97 && firstCode <= 122;
      if (current.length > 0 && isContinuation) {
        current = `${current} ${piece}`;
      } else {
        if (current.length > 0) {
          out.push(current);
        }
        current = piece;
      }
    }
    if (current.length > 0) {
      out.push(current);
    }
  }
  return out;
}

/**
 * Validate and resolve an optional `--class <name>` argument (EN / ZH-CN / ZH-TW class or ascendancy)
 * into a canonical PoE2 switch context. Rejects unknown or prototype-key inputs with `InvalidArgs`.
 */
export function resolveTreeClassFilter(
  rawClass: string | undefined,
): ResolvedTreeClassFilter | undefined {
  if (rawClass === undefined) {
    return undefined;
  }
  const trimmed = rawClass.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--class' requires a non-empty PoE2 class or ascendancy name.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Pass a PoE2 class or ascendancy name (EN/ZH), e.g. Duelist, Mercenary, Monk, Shadow, Witch, Sorceress, Ranger, Huntress, Warrior, Druid, Abyssal Lich.",
      },
    );
  }
  if (!isPrototypePollutionKey(trimmed)) {
    const low = trimmed.toLowerCase();
    const canonical =
      resolvePoe2ClassOrAscendancyEn(trimmed) ??
      PLACEHOLDER_CLASS_ALIASES.get(low) ??
      PLACEHOLDER_CLASS_ALIASES.get(foldHan(low));
    if (canonical !== undefined) {
      const hit = CLASS_FILTER_BY_EN_LOWER.get(canonical.toLowerCase());
      if (hit !== undefined) {
        return hit;
      }
    }
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unknown PoE2 class or ascendancy '${echoArg(rawClass)}'.`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: "Pass a PoE2 class or ascendancy name (EN/ZH), e.g. Duelist, Mercenary, Monk, Shadow, Witch, Sorceress, Ranger, Huntress, Warrior, Druid, Abyssal Lich.",
    },
  );
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Extract normalized differing `classOptions` variants from a parsed `TreeLuaNode`.
 * Skips no-op variants whose name, ascendancyName, and stats are identical to the base node.
 */
export function extractNormalizedSwitchVariants(
  node: {
    readonly name: string;
    readonly ascendancyName: string;
    readonly isSwitchable: boolean;
    readonly classOptions?: ReadonlyMap<string, TreeLuaClassOption> | undefined;
  },
  baseStats: readonly string[],
): readonly NormalizedSwitchVariant[] {
  if (!node.isSwitchable || node.classOptions === undefined || node.classOptions.size === 0) {
    return [];
  }
  const entries = [...node.classOptions.entries()].sort(([a], [b]) => a.localeCompare(b));
  const out: NormalizedSwitchVariant[] = [];
  for (const [key, opt] of entries) {
    if (key.length === 0 || key === "default" || isPrototypePollutionKey(key)) {
      continue;
    }
    const name = opt.name !== undefined ? opt.name : node.name;
    const stats = opt.stats !== undefined ? normalizeLuaStatLines(opt.stats) : baseStats;
    const ascendancyName =
      opt.ascendancyName !== undefined && opt.ascendancyName.length > 0
        ? opt.ascendancyName
        : node.ascendancyName;
    if (
      name === node.name &&
      ascendancyName === node.ascendancyName &&
      sameStringArray(stats, baseStats)
    ) {
      continue;
    }
    out.push({
      key,
      name,
      ascendancyName,
      stats,
      joinedStats: stats.join(" "),
      ...(opt.id !== undefined ? { optionId: opt.id } : {}),
    });
  }
  return out;
}

/**
 * Build a null-prototype `switchVariants` dictionary for JSON/Markdown output.
 * When `includeDefault` is true (node fields were switched by `--class`), also records `"default"`
 * so the caller retains visibility into the base/other-class variant.
 */
export function buildSwitchVariantsRecord(
  base: {
    readonly name: string;
    readonly ascendancyName: string;
    readonly stats: readonly string[];
  },
  variants: readonly NormalizedSwitchVariant[],
  includeDefault: boolean,
): Readonly<Record<string, SwitchVariantSummary>> | undefined {
  if (variants.length === 0) {
    return undefined;
  }
  const out: Record<string, SwitchVariantSummary> = Object.create(null);
  if (includeDefault) {
    out.default = {
      name: base.name,
      ...(base.ascendancyName.length > 0 ? { ascendancyName: base.ascendancyName } : {}),
      stats: base.stats,
    };
  }
  for (const v of variants) {
    if (isPrototypePollutionKey(v.key)) {
      continue;
    }
    out[v.key] = {
      name: v.name,
      ...(v.ascendancyName.length > 0 ? { ascendancyName: v.ascendancyName } : {}),
      stats: v.stats,
      ...(v.optionId !== undefined ? { optionId: v.optionId } : {}),
    };
  }
  return out;
}

/**
 * Resolve effective display fields + prototype-safe `switchVariants` for a tree node under an
 * optional `--class` filter, delegating precedence to Wave A `resolveSwitchableNodeFields`.
 */
export function resolveTreeNodeForClass(
  node: {
    readonly name: string;
    readonly stats: readonly string[];
    readonly ascendancyName: string;
    readonly isSwitchable: boolean;
    readonly classOptions?: ReadonlyMap<string, TreeLuaClassOption> | undefined;
  },
  baseStats: readonly string[],
  variants: readonly NormalizedSwitchVariant[],
  classFilter?: ResolvedTreeClassFilter | undefined,
): ResolvedTreeNodeDisplay {
  const base = {
    name: node.name,
    ascendancyName: node.ascendancyName,
    stats: baseStats,
  };
  if (classFilter === undefined) {
    const switchVariants = buildSwitchVariantsRecord(base, variants, false);
    return {
      name: node.name,
      stats: baseStats,
      ascendancyName: node.ascendancyName,
      switched: false,
      switchedDiff: false,
      ...(switchVariants !== undefined ? { switchVariants } : {}),
    };
  }
  const resolved = resolveSwitchableNodeFields(node, classFilter.switchContext);
  const resolvedStats = resolved.switched ? normalizeLuaStatLines(resolved.stats) : baseStats;
  const switchedDiff =
    resolved.switched &&
    (resolved.name !== node.name ||
      resolved.ascendancyName !== node.ascendancyName ||
      !sameStringArray(resolvedStats, baseStats));
  const switchVariants = buildSwitchVariantsRecord(base, variants, switchedDiff);
  return {
    name: resolved.name,
    stats: resolvedStats,
    ascendancyName: resolved.ascendancyName,
    switched: resolved.switched,
    switchedDiff,
    resolvedClass: classFilter.resolvedClass,
    ...(switchVariants !== undefined ? { switchVariants } : {}),
  };
}
