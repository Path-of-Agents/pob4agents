// SPDX-License-Identifier: GPL-3.0-only

const RPN_OPERATORS: ReadonlySet<string> = new Set(["OR", "AND", "NOT"]);

export interface SupportMatcherSupportInput {
  readonly skillId: string;
  readonly name: string;
  readonly requireSkillTypes: readonly string[];
  readonly excludeSkillTypes: readonly string[];
  readonly addSkillTypes: readonly string[];
  readonly supportGemsOnly?: boolean | undefined;
  readonly ignoreMinionTypes?: boolean | undefined;
  readonly fromItem?: boolean | undefined;
}

export interface SupportMatcherActivePartInput {
  readonly skillId: string;
  readonly name: string;
  readonly skillTypes: ReadonlySet<string> | readonly string[];
  readonly minionSkillTypes?: ReadonlySet<string> | readonly string[] | undefined;
  readonly cannotBeSupported?: boolean | undefined;
  readonly isGem?: boolean | undefined;
  readonly fromItem?: boolean | undefined;
}

export type SupportRejectionReason =
  | "cannotBeSupported"
  | "supportGemsOnly"
  | "fromItemConflict"
  | "excludedBySkillType"
  | "missingRequiredSkillType";

export interface SupportMatchResult {
  readonly supported: boolean;
  readonly reason?: SupportRejectionReason | undefined;
  readonly matchedExcludeTypes?: readonly string[] | undefined;
  readonly expression?: string | undefined;
  readonly detail?: string | undefined;
}

export interface AppliedWithSupportEntry {
  readonly skillId: string;
  readonly name: string;
  readonly addedSkillTypes: readonly string[];
  readonly unlockedBy: readonly string[];
}

export interface RejectedWithSupportEntry {
  readonly skillId: string;
  readonly name: string;
  readonly match: SupportMatchResult;
}

export interface ActivePartWithSupportsState {
  readonly effectiveSkillTypes: ReadonlySet<string>;
  readonly addedSkillTypes: readonly string[];
  readonly addedTypeSources: ReadonlyMap<string, readonly string[]>;
  readonly appliedSupports: readonly AppliedWithSupportEntry[];
  readonly rejectedWithSupports: readonly RejectedWithSupportEntry[];
  readonly passes: number;
}

function toSkillTypeSet(
  input: ReadonlySet<string> | readonly string[] | undefined,
): ReadonlySet<string> {
  if (input === undefined) {
    return new Set<string>();
  }
  if (input instanceof Set) {
    return input;
  }
  return new Set(input);
}

/**
 * Extract unique non-operator SkillType tokens referenced by a postfix expression.
 */
export function extractExpressionSkillTypes(expr: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of expr) {
    if (RPN_OPERATORS.has(token) || seen.has(token)) {
      continue;
    }
    seen.add(token);
    out.push(token);
  }
  return out;
}

/**
 * Format a postfix SkillType expression for diagnostics and output.
 */
export function formatSkillTypeExpression(expr: readonly string[]): string {
  if (expr.length === 0) {
    return "(any)";
  }
  return expr.join(" ");
}

/**
 * Evaluate a PoB2 SkillType postfix (RPN) boolean expression.
 *
 * Mirrors PoB2 `Modules/CalcTools.lua:81-105` (`calcLib.doesTypeExpressionMatch`):
 * - Empty expression returns `false` (exact Lua parity: stackSize = 0 -> loop does not run).
 *   Callers (`canGrantedEffectSupportActiveSkill`) explicitly treat empty `requireSkillTypes`
 *   as unconstrained (`true`) and empty `excludeSkillTypes` as non-excluding (`false`).
 * - Operators: `OR` (pops 2), `AND` (pops 2), `NOT` (pops 1); empty-stack pops safely
 *   default to `false`.
 * - Operands: `skillTypes.has(t) || (minionTypes?.has(t) ?? false)`.
 * - Multi-root implicit OR: returns `true` if any remaining item on the stack is `true`.
 */
export function doesTypeExpressionMatch(
  checkTypes: readonly string[],
  skillTypes: ReadonlySet<string>,
  minionTypes?: ReadonlySet<string> | undefined,
): boolean {
  if (checkTypes.length === 0) {
    return false;
  }
  const stack: boolean[] = [];
  for (const token of checkTypes) {
    if (token === "OR") {
      const other = stack.pop() ?? false;
      const base = stack.pop() ?? false;
      stack.push(base || other);
    } else if (token === "AND") {
      const other = stack.pop() ?? false;
      const base = stack.pop() ?? false;
      stack.push(base && other);
    } else if (token === "NOT") {
      const top = stack.pop() ?? false;
      stack.push(!top);
    } else {
      stack.push(skillTypes.has(token) || (minionTypes?.has(token) ?? false));
    }
  }
  for (const val of stack) {
    if (val) {
      return true;
    }
  }
  return false;
}

function collectMatchedExcludeTypes(
  excludeExpr: readonly string[],
  skillTypes: ReadonlySet<string>,
): readonly string[] {
  const matched: string[] = [];
  const seen = new Set<string>();
  for (const token of excludeExpr) {
    if (RPN_OPERATORS.has(token) || seen.has(token)) {
      continue;
    }
    if (skillTypes.has(token)) {
      seen.add(token);
      matched.push(token);
    }
  }
  return matched;
}

/**
 * Check whether a support grantedEffect can support a specific active skill part.
 *
 * Mirrors PoB2 `Modules/CalcTools.lua:108-133` (`calcLib.canGrantedEffectSupportActiveSkill`):
 * 1. `cannotBeSupported` -> rejected (`cannotBeSupported`)
 * 2. `supportGemsOnly && isGem === false` -> rejected (`supportGemsOnly`)
 * 3. `support.fromItem && part.fromItem` -> rejected (`fromItemConflict`)
 * 4. `excludeSkillTypes` (when non-empty, evaluated on `skillTypes` only per `CalcTools.lua:126`)
 *    -> rejected (`excludedBySkillType`)
 * 5. `requireSkillTypes` (when non-empty, evaluated on `skillTypes` + `minionSkillTypes` unless
 *    `ignoreMinionTypes` is true) -> rejected (`missingRequiredSkillType`)
 */
export function canGrantedEffectSupportActiveSkill(
  support: SupportMatcherSupportInput,
  part: SupportMatcherActivePartInput,
): SupportMatchResult {
  if (part.cannotBeSupported === true) {
    return {
      supported: false,
      reason: "cannotBeSupported",
      detail: `Skill part '${part.name}' has cannotBeSupported=true.`,
    };
  }
  if (support.supportGemsOnly === true && part.isGem === false) {
    return {
      supported: false,
      reason: "supportGemsOnly",
      detail: `Support '${support.name}' only supports skill gems.`,
    };
  }
  if (support.fromItem === true && part.fromItem === true) {
    return {
      supported: false,
      reason: "fromItemConflict",
      detail: `Item-granted support '${support.name}' cannot support item-granted skill '${part.name}'.`,
    };
  }

  const skillSet = toSkillTypeSet(part.skillTypes);
  const effectiveMinionTypes =
    support.ignoreMinionTypes === true ? undefined : toSkillTypeSet(part.minionSkillTypes);

  if (
    support.excludeSkillTypes.length > 0 &&
    doesTypeExpressionMatch(support.excludeSkillTypes, skillSet)
  ) {
    const matchedExcludeTypes = collectMatchedExcludeTypes(support.excludeSkillTypes, skillSet);
    const expression = formatSkillTypeExpression(support.excludeSkillTypes);
    const matchedLabel =
      matchedExcludeTypes.length > 0 ? matchedExcludeTypes.join(", ") : expression;
    return {
      supported: false,
      reason: "excludedBySkillType",
      matchedExcludeTypes,
      expression,
      detail: `Excluded by SkillType (${matchedLabel}); excludeSkillTypes=[${expression}].`,
    };
  }

  if (
    support.requireSkillTypes.length > 0 &&
    !doesTypeExpressionMatch(support.requireSkillTypes, skillSet, effectiveMinionTypes)
  ) {
    const expression = formatSkillTypeExpression(support.requireSkillTypes);
    return {
      supported: false,
      reason: "missingRequiredSkillType",
      expression,
      detail: `Missing required SkillType expression [${expression}].`,
    };
  }

  return { supported: true };
}

function resolveAddedTypeUnlockers(
  support: SupportMatcherSupportInput,
  addedTypeSources: ReadonlyMap<string, readonly string[]>,
  appliedSupports: readonly AppliedWithSupportEntry[],
): readonly string[] {
  const unlockers: string[] = [];
  const seen = new Set<string>();
  for (const token of extractExpressionSkillTypes(support.requireSkillTypes)) {
    const sources = addedTypeSources.get(token);
    if (sources !== undefined) {
      for (const src of sources) {
        if (!seen.has(src)) {
          seen.add(src);
          unlockers.push(src);
        }
      }
    }
  }
  if (unlockers.length > 0) {
    return unlockers;
  }
  for (const entry of appliedSupports) {
    if (entry.addedSkillTypes.length > 0 && !seen.has(entry.name)) {
      seen.add(entry.name);
      unlockers.push(entry.name);
    }
  }
  return unlockers;
}

/**
 * Evaluate bounded chained `addSkillTypes` fixed-point resolution for `--with-supports`
 * (Pass 1 + bounded extra passes up to `max(2, withSupports.length)` until convergence,
 * followed by Pass 2 re-validation against final `effectiveSkillTypes`), matching PoB2
 * `Modules/CalcActiveSkill.lua:185-217`.
 */
export function resolveActivePartWithSupports(
  part: SupportMatcherActivePartInput,
  withSupports: readonly SupportMatcherSupportInput[],
): ActivePartWithSupportsState {
  const effectiveSkillTypes = new Set<string>(toSkillTypeSet(part.skillTypes));
  const baseSkillTypes = new Set<string>(effectiveSkillTypes);
  const addedSkillTypes: string[] = [];
  const addedTypeSources = new Map<string, string[]>();
  const provisionalApplied: Array<{
    readonly sup: SupportMatcherSupportInput;
    readonly entry: AppliedWithSupportEntry;
  }> = [];

  if (withSupports.length === 0) {
    return {
      effectiveSkillTypes,
      addedSkillTypes,
      addedTypeSources,
      appliedSupports: [],
      rejectedWithSupports: [],
      passes: 0,
    };
  }

  const recordApplied = (
    sup: SupportMatcherSupportInput,
    unlockedBy: readonly string[],
  ): readonly string[] => {
    const addedHere: string[] = [];
    for (const skillType of sup.addSkillTypes) {
      if (!effectiveSkillTypes.has(skillType)) {
        effectiveSkillTypes.add(skillType);
        if (!baseSkillTypes.has(skillType)) {
          addedSkillTypes.push(skillType);
        }
      }
      if (!baseSkillTypes.has(skillType)) {
        const list = addedTypeSources.get(skillType) ?? [];
        if (!list.includes(sup.name)) {
          list.push(sup.name);
          addedTypeSources.set(skillType, list);
        }
        if (!addedHere.includes(skillType)) {
          addedHere.push(skillType);
        }
      }
    }
    provisionalApplied.push({
      sup,
      entry: {
        skillId: sup.skillId,
        name: sup.name,
        addedSkillTypes: addedHere,
        unlockedBy,
      },
    });
    return addedHere;
  };

  let remainingIndices: number[] = [];
  let passes = 1;

  // Pass 1: apply all initially compatible supports in declaration order.
  for (let i = 0; i < withSupports.length; i += 1) {
    const sup = withSupports[i];
    if (sup === undefined) {
      continue;
    }
    const res = canGrantedEffectSupportActiveSkill(sup, {
      ...part,
      skillTypes: effectiveSkillTypes,
    });
    if (res.supported) {
      recordApplied(sup, []);
    } else {
      remainingIndices.push(i);
    }
  }

  // Subsequent fixed-point passes (CalcActiveSkill.lua:199-211) until no rejected support becomes eligible.
  const maxExtraPasses = Math.max(2, withSupports.length);
  for (let pass = 0; pass < maxExtraPasses && remainingIndices.length > 0; pass += 1) {
    let addedAny = false;
    const nextRemaining: number[] = [];
    for (const idx of remainingIndices) {
      const sup = withSupports[idx];
      if (sup === undefined) {
        continue;
      }
      const res = canGrantedEffectSupportActiveSkill(sup, {
        ...part,
        skillTypes: effectiveSkillTypes,
      });
      if (res.supported) {
        addedAny = true;
        const unlockedBy = resolveAddedTypeUnlockers(
          sup,
          addedTypeSources,
          provisionalApplied.map((item) => item.entry),
        );
        recordApplied(sup, unlockedBy);
      } else {
        nextRemaining.push(idx);
      }
    }
    passes += 1;
    remainingIndices = nextRemaining;
    if (!addedAny) {
      break;
    }
  }

  // Pass 2 re-check (CalcActiveSkill.lua:213-217): re-validate every provisionally applied
  // support against the final accumulated `effectiveSkillTypes`, moving any support that is
  // now excluded (e.g. another support injected a SkillType it excludes) into rejectedWithSupports.
  const appliedSupports: AppliedWithSupportEntry[] = [];
  const rejectedWithSupports: RejectedWithSupportEntry[] = [];
  const finalPart: SupportMatcherActivePartInput = {
    ...part,
    skillTypes: effectiveSkillTypes,
  };
  for (const item of provisionalApplied) {
    const finalMatch = canGrantedEffectSupportActiveSkill(item.sup, finalPart);
    if (finalMatch.supported) {
      appliedSupports.push(item.entry);
    } else {
      rejectedWithSupports.push({
        skillId: item.sup.skillId,
        name: item.sup.name,
        match: finalMatch,
      });
    }
  }

  for (const idx of remainingIndices) {
    const sup = withSupports[idx];
    if (sup === undefined) {
      continue;
    }
    const match = canGrantedEffectSupportActiveSkill(sup, finalPart);
    rejectedWithSupports.push({
      skillId: sup.skillId,
      name: sup.name,
      match,
    });
  }

  return {
    effectiveSkillTypes,
    addedSkillTypes,
    addedTypeSources,
    appliedSupports,
    rejectedWithSupports,
    passes,
  };
}

/**
 * Determine which `--with-supports` unlocked a candidate support on a part
 * when it was unsupported before `addSkillTypes` and became supported afterward.
 */
export function findSupportUnlockers(
  support: SupportMatcherSupportInput,
  withState: ActivePartWithSupportsState,
): readonly string[] {
  return resolveAddedTypeUnlockers(support, withState.addedTypeSources, withState.appliedSupports);
}
