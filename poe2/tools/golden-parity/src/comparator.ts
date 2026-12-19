// SPDX-License-Identifier: GPL-3.0-only
import {
  type CommandRunResult,
  type CompareOptions,
  DEFAULT_VOLATILE_KEYS,
  isRecord,
  type NumericTolerance,
  type ParityComparisonResult,
  type ParityDiff,
} from "./types.js";

function valueTypeTag(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  return typeof value;
}

function numbersMatch(
  a: number,
  b: number,
  tol: NumericTolerance | undefined,
  defaultAbs: number,
): boolean {
  if (Number.isNaN(a) && Number.isNaN(b)) {
    return true;
  }
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return a === b;
  }
  const diff = Math.abs(a - b);
  const absTol = tol?.abs ?? defaultAbs;
  if (diff <= absTol) {
    return true;
  }
  if (tol?.rel !== undefined) {
    const scale = Math.max(Math.abs(a), Math.abs(b), 1e-12);
    return diff / scale <= tol.rel;
  }
  return false;
}

function diffValues(
  oracleVal: unknown,
  candVal: unknown,
  currentPath: string,
  ignoreKeys: ReadonlySet<string>,
  defaultAbsTol: number,
  pathTolerances: Readonly<Record<string, NumericTolerance>>,
  allowExtraInCandidate: boolean,
  diffs: ParityDiff[],
): void {
  const typeA = valueTypeTag(oracleVal);
  const typeB = valueTypeTag(candVal);

  if (typeA !== typeB) {
    diffs.push({
      path: currentPath,
      kind: "type_mismatch",
      oracleValue: oracleVal,
      candidateValue: candVal,
      detail: `Expected type '${typeA}', received '${typeB}'.`,
    });
    return;
  }

  if (typeof oracleVal === "number" && typeof candVal === "number") {
    const tol = pathTolerances[currentPath];
    if (!numbersMatch(oracleVal, candVal, tol, defaultAbsTol)) {
      diffs.push({
        path: currentPath,
        kind: "value_mismatch",
        oracleValue: oracleVal,
        candidateValue: candVal,
        detail: `Numeric mismatch: oracle=${oracleVal}, candidate=${candVal}.`,
      });
    }
    return;
  }

  if (Array.isArray(oracleVal) && Array.isArray(candVal)) {
    if (oracleVal.length !== candVal.length) {
      diffs.push({
        path: currentPath,
        kind: "array_length_mismatch",
        oracleValue: oracleVal.length,
        candidateValue: candVal.length,
        detail: `Array length mismatch: oracle=${oracleVal.length}, candidate=${candVal.length}.`,
      });
      return;
    }
    for (let i = 0; i < oracleVal.length; i += 1) {
      diffValues(
        oracleVal[i],
        candVal[i],
        `${currentPath}[${i}]`,
        ignoreKeys,
        defaultAbsTol,
        pathTolerances,
        allowExtraInCandidate,
        diffs,
      );
    }
    return;
  }

  if (isRecord(oracleVal) && isRecord(candVal)) {
    const keys = new Set([...Object.keys(oracleVal), ...Object.keys(candVal)]);
    const sortedKeys = [...keys].sort();
    for (const key of sortedKeys) {
      if (ignoreKeys.has(key)) {
        continue;
      }
      const nextPath = currentPath.length > 0 ? `${currentPath}.${key}` : key;
      const inOracle = Object.hasOwn(oracleVal, key);
      const inCand = Object.hasOwn(candVal, key);
      if (inOracle && !inCand) {
        diffs.push({
          path: nextPath,
          kind: "missing_in_candidate",
          oracleValue: oracleVal[key],
          candidateValue: undefined,
          detail: `Key '${key}' missing in candidate output.`,
        });
      } else if (!inOracle && inCand) {
        if (!allowExtraInCandidate) {
          diffs.push({
            path: nextPath,
            kind: "extra_in_candidate",
            oracleValue: undefined,
            candidateValue: candVal[key],
            detail: `Unexpected extra key '${key}' in candidate output.`,
          });
        }
      } else {
        diffValues(
          oracleVal[key],
          candVal[key],
          nextPath,
          ignoreKeys,
          defaultAbsTol,
          pathTolerances,
          allowExtraInCandidate,
          diffs,
        );
      }
    }
    return;
  }

  if (oracleVal !== candVal) {
    diffs.push({
      path: currentPath,
      kind: "value_mismatch",
      oracleValue: oracleVal,
      candidateValue: candVal,
      detail: `Value mismatch: oracle=${JSON.stringify(oracleVal)}, candidate=${JSON.stringify(candVal)}.`,
    });
  }
}

export function compareJsonValues(
  oracleValue: unknown,
  candidateValue: unknown,
  options: CompareOptions = {},
): ParityComparisonResult {
  const ignoreKeys = options.ignoreKeys ?? DEFAULT_VOLATILE_KEYS;
  const defaultAbsTol = options.defaultNumericAbsTol ?? 0;
  const pathTolerances = options.pathTolerances ?? {};
  const allowExtraInCandidate = options.allowExtraInCandidate === true;
  const diffs: ParityDiff[] = [];

  diffValues(
    oracleValue,
    candidateValue,
    "$",
    ignoreKeys,
    defaultAbsTol,
    pathTolerances,
    allowExtraInCandidate,
    diffs,
  );
  return { passed: diffs.length === 0, diffs };
}

/**
 * Canonical JSON parity comparator (routes through `compareJsonValues` with volatile-key
 * filtering, numeric path tolerances, and optional extra-key tolerance for TS enrichments).
 */
export function compareParityJson(
  oracleValue: unknown,
  candidateValue: unknown,
  options: CompareOptions = {},
): ParityComparisonResult {
  return compareJsonValues(oracleValue, candidateValue, options);
}

export function compareCommandResults(
  oracle: CommandRunResult,
  candidate: CommandRunResult,
  options: CompareOptions = {},
): ParityComparisonResult {
  const diffs: ParityDiff[] = [];

  if (oracle.exitCode !== candidate.exitCode) {
    diffs.push({
      path: "$exitCode",
      kind: "exit_code_mismatch",
      oracleValue: oracle.exitCode,
      candidateValue: candidate.exitCode,
      detail: `Exit code mismatch: oracle=${oracle.exitCode}, candidate=${candidate.exitCode}.`,
    });
  }
  if (oracle.json !== null || candidate.json !== null) {
    const jsonCmp = compareParityJson(oracle.json, candidate.json, options);
    diffs.push(...jsonCmp.diffs);
  }
  return { passed: diffs.length === 0, diffs };
}

export function sameKeySet(obj: unknown, expectedKeys: readonly string[]): boolean {
  if (!isRecord(obj)) {
    return false;
  }
  const actual = Object.keys(obj).sort();
  const expected = [...expectedKeys].sort();
  return actual.length === expected.length && actual.every((k, i) => k === expected[i]);
}

export function validateEnvelope(payload: unknown, expectOk: boolean): string[] {
  const errors: string[] = [];
  if (!isRecord(payload)) {
    return ["Payload is not a JSON object."];
  }
  if (payload.ok !== expectOk) {
    errors.push(`envelope.ok=${String(payload.ok)} != ${String(expectOk)}`);
  }
  if (payload.game !== "poe2") {
    errors.push(`envelope.game=${String(payload.game)} != "poe2"`);
  }
  return errors;
}

export function validateGteRegex(pattern: string, threshold: number): string | null {
  try {
    const re = new RegExp(`^(?:${pattern})$`);
    const below = [0, 9, Math.max(0, threshold - 1)];
    const atOrAbove = [threshold, threshold + 5, 99, 100, 150];
    for (const value of below) {
      if (value < threshold && re.test(String(value))) {
        return `false positive on ${value}`;
      }
    }
    for (const value of atOrAbove) {
      if (value >= threshold && !re.test(String(value))) {
        return `false negative on ${value}`;
      }
    }
    return null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `invalid regex: ${msg}`;
  }
}

export interface TabletInspectExpected {
  readonly canonicalBase: string;
  readonly baseType?: string;
  readonly rarity: string;
  readonly uniqueName?: string | null;
  readonly usesRemaining: number;
  readonly maxUses: number;
  readonly corrupted?: boolean;
  readonly prefixCount?: number;
  readonly suffixCount?: number;
  readonly openPrefix?: number;
  readonly openSuffix?: number;
  readonly verdict: string;
  readonly synergyContains?: string;
  readonly reverseRollApplies?: boolean;
  readonly reverseRollValue?: number;
  readonly reverseRollAssessment?: string;
  readonly requireWeightDisclosure?: boolean;
}

export function validateTabletInspectOutput(
  actual: unknown,
  expected: TabletInspectExpected,
): string[] {
  const errors = validateEnvelope(actual, true);
  if (!isRecord(actual)) {
    return errors;
  }
  if (actual.canonicalBase !== expected.canonicalBase) {
    errors.push(`canonicalBase=${String(actual.canonicalBase)} != ${expected.canonicalBase}`);
  }
  if (expected.baseType !== undefined && actual.baseType !== expected.baseType) {
    errors.push(`baseType=${String(actual.baseType)} != ${expected.baseType}`);
  }
  if (actual.rarity !== expected.rarity) {
    errors.push(`rarity=${String(actual.rarity)} != ${expected.rarity}`);
  }
  if (expected.uniqueName !== undefined && (actual.uniqueName ?? null) !== expected.uniqueName) {
    errors.push(`uniqueName=${String(actual.uniqueName)} != ${String(expected.uniqueName)}`);
  }
  if (actual.usesRemaining !== expected.usesRemaining) {
    errors.push(`usesRemaining=${String(actual.usesRemaining)} != ${expected.usesRemaining}`);
  }
  if (actual.maxUses !== expected.maxUses) {
    errors.push(`maxUses=${String(actual.maxUses)} != ${expected.maxUses}`);
  }
  if (expected.corrupted !== undefined && actual.corrupted !== expected.corrupted) {
    errors.push(`corrupted=${String(actual.corrupted)} != ${String(expected.corrupted)}`);
  }
  if (expected.prefixCount !== undefined && actual.prefixCount !== expected.prefixCount) {
    errors.push(`prefixCount=${String(actual.prefixCount)} != ${expected.prefixCount}`);
  }
  if (expected.suffixCount !== undefined && actual.suffixCount !== expected.suffixCount) {
    errors.push(`suffixCount=${String(actual.suffixCount)} != ${expected.suffixCount}`);
  }

  const openSlots = isRecord(actual.openSlots) ? actual.openSlots : null;
  if (expected.openPrefix !== undefined && openSlots?.openPrefix !== expected.openPrefix) {
    errors.push(`openPrefix=${String(openSlots?.openPrefix)} != ${expected.openPrefix}`);
  }
  if (expected.openSuffix !== undefined && openSlots?.openSuffix !== expected.openSuffix) {
    errors.push(`openSuffix=${String(openSlots?.openSuffix)} != ${expected.openSuffix}`);
  }
  if (actual.verdict !== expected.verdict) {
    errors.push(`verdict=${String(actual.verdict)} != ${expected.verdict}`);
  }
  if (expected.synergyContains !== undefined) {
    const tags = Array.isArray(actual.synergyTags) ? actual.synergyTags : [];
    if (!tags.includes(expected.synergyContains)) {
      errors.push(`synergyTags missing '${expected.synergyContains}'`);
    }
  }
  if (expected.reverseRollApplies === true) {
    const rr = isRecord(actual.reverseRollAudit) ? actual.reverseRollAudit : null;
    if (rr === null || rr.applies !== true) {
      errors.push("reverseRollAudit missing or applies != true");
    } else {
      if (rr.value !== expected.reverseRollValue) {
        errors.push(
          `reverseRoll.value=${String(rr.value)} != ${String(expected.reverseRollValue)}`,
        );
      }
      if (rr.assessment !== expected.reverseRollAssessment) {
        errors.push(
          `reverseRoll.assessment=${String(rr.assessment)} != ${String(expected.reverseRollAssessment)}`,
        );
      }
    }
  }
  if (expected.requireWeightDisclosure === true || expected.verdict === "UPGRADE_CANDIDATE") {
    const disclosure = typeof actual.weightDisclosure === "string" ? actual.weightDisclosure : "";
    if (!/DropChance\s*=\s*1/i.test(disclosure) && !/R-10/i.test(disclosure)) {
      errors.push("weightDisclosure missing R-10/DropChance=1 disclosure");
    }
  }

  return errors;
}

export function validateTabletRegexOutput(
  actual: unknown,
  decoys: readonly string[],
  targetTexts?: ReadonlyMap<string, string>,
): string[] {
  const errors = validateEnvelope(actual, true);
  if (!isRecord(actual)) {
    return errors;
  }

  const regexStr = typeof actual.regex === "string" ? actual.regex : "";
  const runeLen = [...regexStr].length;
  if (runeLen <= 0 || runeLen > 50) {
    errors.push(`runeLen=${runeLen} out of 1..50`);
  }
  if (actual.charCount !== runeLen) {
    errors.push(`charCount=${String(actual.charCount)} != ${runeLen}`);
  }
  if (actual.maxChars !== 50) {
    errors.push(`maxChars=${String(actual.maxChars)} != 50`);
  }

  const quotedMatch = regexStr.match(/^"([^"]+)"/);
  if (quotedMatch === null || quotedMatch[1] === undefined) {
    errors.push(`quoted regex block missing in '${regexStr}'`);
    return errors;
  }
  const inner = quotedMatch[1].startsWith("!") ? quotedMatch[1].slice(1) : quotedMatch[1];

  let compiled: RegExp;
  try {
    compiled = new RegExp(inner, "i");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`regex compilation failed: ${msg}`);
    return errors;
  }

  if (targetTexts !== undefined) {
    const covered = Array.isArray(actual.coveredTargets) ? actual.coveredTargets : [];
    for (const key of covered) {
      if (typeof key !== "string") {
        continue;
      }
      const text = targetTexts.get(key);
      if (text !== undefined && !compiled.test(text)) {
        errors.push(`coveredTarget '${key}' failed to match emitted regex '${inner}'`);
      }
    }
  }

  for (const decoy of decoys) {
    if (compiled.test(decoy)) {
      errors.push(`emitted tablet regex matched decoy '${decoy}'`);
      break;
    }
  }

  return errors;
}

export function validateWaystoneRegexOutput(
  actual: unknown,
  targetTextByKey: ReadonlyMap<string, string>,
  decoys: readonly string[],
  expectedMinQuant: number | null,
): string[] {
  const errors = validateEnvelope(actual, true);
  if (!isRecord(actual)) {
    return errors;
  }

  const regexStr = typeof actual.regex === "string" ? actual.regex : "";
  const runeLen = [...regexStr].length;
  if (runeLen <= 0 || runeLen > 50) {
    errors.push(`runeLen=${runeLen} out of 1..50`);
  }
  if (actual.charCount !== runeLen) {
    errors.push(`charCount=${String(actual.charCount)} != ${runeLen}`);
  }
  if (actual.maxChars !== 50) {
    errors.push(`maxChars=${String(actual.maxChars)} != 50`);
  }

  const mainMatch = regexStr.match(/^"([^"]+)"/);
  if (mainMatch === null || mainMatch[1] === undefined || !mainMatch[1].startsWith("!")) {
    errors.push(`main negated regex block missing in '${regexStr}'`);
    return errors;
  }

  let compiledMain: RegExp;
  try {
    compiledMain = new RegExp(mainMatch[1].slice(1), "i");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`regex compilation failed: ${msg}`);
    return errors;
  }

  const covered = Array.isArray(actual.coveredTargets) ? actual.coveredTargets : [];
  for (const key of covered) {
    if (typeof key !== "string") {
      errors.push("coveredTargets contains non-string entry");
      continue;
    }
    const text = targetTextByKey.get(key);
    if (text === undefined) {
      errors.push(`coveredTarget '${key}' not found in expected target pool`);
      continue;
    }
    if (!compiledMain.test(text)) {
      errors.push(`coveredTarget '${key}' failed to match emitted regex`);
    }
  }

  for (const decoy of decoys) {
    if (compiledMain.test(decoy)) {
      errors.push(`emitted regex matched decoy '${decoy}'`);
      break;
    }
  }

  if (expectedMinQuant !== null) {
    const numFilters = isRecord(actual.numericFilters) ? actual.numericFilters : null;
    if (numFilters?.minQuant !== expectedMinQuant) {
      errors.push(`minQuant=${String(numFilters?.minQuant)} != ${expectedMinQuant}`);
    }
    const minQuantRe =
      typeof numFilters?.minQuantRegex === "string" ? numFilters.minQuantRegex : "";
    if (minQuantRe.length === 0) {
      errors.push("missing minQuantRegex");
    } else {
      const gteErr = validateGteRegex(minQuantRe, expectedMinQuant);
      if (gteErr !== null) {
        errors.push(`minQuantRegex invalid: ${gteErr}`);
      }
    }
  }

  return errors;
}
