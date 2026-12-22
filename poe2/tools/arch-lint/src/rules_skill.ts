// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import type { ArchViolation } from "./types.js";

export const SKILL_MD_BUDGET_LIMITS = {
  maxCrlfBytes: 6_500,
  maxLfBytes: 6_250,
  maxLines: 160,
  maxLineCodePoints: 220,
  maxDescriptionChars: 420,
  topGuardrailScanLines: 25,
} as const;

const INLINE_PASTE_BAN_RE =
  /(?:禁复写长导出码|禁把长导出码复写|4,?096|inline\s+(?:code|export)|never\s+paste\s+(?:long\s+)?export)/i;

const SKILL_REFERENCE_LINK_RE = /`(references\/[A-Za-z0-9_.-]+\.md)`/g;
const MAX_ECHO_KEY_CHARS = 64;

function isKeyStartChar(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isKeyBodyChar(code: number): boolean {
  return (
    isKeyStartChar(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 || // -
    code === 46 // .
  );
}

function parseTopLevelMappingLine(
  line: string,
): { readonly key: string; readonly value: string } | null {
  if (line.length === 0 || !isKeyStartChar(line.charCodeAt(0))) {
    return null;
  }
  let i = 1;
  while (i < line.length && isKeyBodyChar(line.charCodeAt(i))) {
    i += 1;
  }
  const key = line.slice(0, i);
  while (i < line.length && (line[i] === " " || line[i] === "\t")) {
    i += 1;
  }
  if (i >= line.length || line[i] !== ":") {
    return null;
  }
  const value = line.slice(i + 1).trim();
  return { key, value };
}

function isTrailingWhitespaceOrComment(value: string, startIdx: number): boolean {
  if (startIdx >= value.length) {
    return true;
  }
  let i = startIdx;
  while (i < value.length && (value[i] === " " || value[i] === "\t")) {
    i += 1;
  }
  if (i >= value.length) {
    return true;
  }
  return i > startIdx && value[i] === "#";
}

interface QuotedScalarScan {
  readonly ok: boolean;
  readonly endIdx: number;
}

function scanDoubleQuotedScalar(
  fmLines: readonly string[],
  startIdx: number,
  firstLineValue: string,
): QuotedScalarScan {
  let lineIdx = startIdx;
  let text = firstLineValue;
  let pos = 1;
  while (lineIdx < fmLines.length) {
    let escaped = false;
    for (let i = pos; i < text.length; i += 1) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        return { ok: isTrailingWhitespaceOrComment(text, i + 1), endIdx: lineIdx };
      }
    }
    lineIdx += 1;
    if (lineIdx >= fmLines.length) {
      break;
    }
    text = (fmLines[lineIdx] ?? "").trimEnd();
    pos = 0;
  }
  return { ok: false, endIdx: fmLines.length - 1 };
}

function scanSingleQuotedScalar(
  fmLines: readonly string[],
  startIdx: number,
  firstLineValue: string,
): QuotedScalarScan {
  let lineIdx = startIdx;
  let text = firstLineValue;
  let pos = 1;
  while (lineIdx < fmLines.length) {
    let i = pos;
    while (i < text.length) {
      if (text[i] === "'") {
        if (text[i + 1] === "'") {
          i += 2;
          continue;
        }
        return { ok: isTrailingWhitespaceOrComment(text, i + 1), endIdx: lineIdx };
      }
      i += 1;
    }
    lineIdx += 1;
    if (lineIdx >= fmLines.length) {
      break;
    }
    text = (fmLines[lineIdx] ?? "").trimEnd();
    pos = 0;
  }
  return { ok: false, endIdx: fmLines.length - 1 };
}

function stripPlainScalarInlineComment(value: string): string {
  for (let i = 1; i < value.length; i += 1) {
    if (value[i] === "#" && (value[i - 1] === " " || value[i - 1] === "\t")) {
      return value.slice(0, i).trimEnd();
    }
  }
  return value.trimEnd();
}

function boundFrontmatterKey(key: string): string {
  return key.length <= MAX_ECHO_KEY_CHARS ? key : `${key.slice(0, MAX_ECHO_KEY_CHARS - 3)}...`;
}

/**
 * Reject frontmatter scalars that YAML cannot parse.
 *
 * Intentionally standalone from `apps/cli/src/skill/skill_sync_guards.ts`: `@pob4agents/arch-lint`
 * has zero workspace dependencies per `TOOL_DAG_ALLOWLIST` in `types.ts`.
 */
function checkFrontmatterScalars(fmLines: readonly string[], relFile: string): ArchViolation[] {
  const violations: ArchViolation[] = [];

  for (let idx = 0; idx < fmLines.length; idx += 1) {
    const line = (fmLines[idx] ?? "").trimEnd();
    const trimmed = line.trimStart();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const parsed = parseTopLevelMappingLine(line);
    if (parsed === null || parsed.value.length === 0) {
      continue;
    }

    const safeKey = boundFrontmatterKey(parsed.key);
    const value = parsed.value;
    const lineNo = idx + 2;
    const first = value[0] ?? "";

    if (first === '"' || first === "'") {
      const scan =
        first === '"'
          ? scanDoubleQuotedScalar(fmLines, idx, value)
          : scanSingleQuotedScalar(fmLines, idx, value);
      if (!scan.ok) {
        violations.push({
          rule: "skill-budget",
          file: relFile,
          line: lineNo,
          message: `SKILL.md frontmatter '${safeKey}' has an unbalanced ${first} quote.`,
          fix: `Close the ${first} quote on the '${safeKey}' value, or use a plain scalar without ': '.`,
        });
      }
      idx = scan.endIdx;
      continue;
    }

    if (
      first === "#" ||
      first === "[" ||
      first === "{" ||
      first === "|" ||
      first === ">" ||
      first === "&" ||
      first === "*" ||
      first === "!"
    ) {
      continue;
    }

    const plain = stripPlainScalarInlineComment(value);
    if (plain.includes(": ") || plain.includes(":\t") || plain.endsWith(":")) {
      violations.push({
        rule: "skill-budget",
        file: relFile,
        line: lineNo,
        message: `SKILL.md frontmatter '${safeKey}' is an unquoted YAML scalar containing ': ' or ending with ':', so the frontmatter cannot be parsed.`,
        fix: `Wrap the '${safeKey}' value in double quotes, or remove the colon from the plain scalar.`,
      });
    }
  }

  return violations;
}

function checkFrontmatter(lines: readonly string[], relFile: string): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const firstLine = (lines[0] ?? "").trim();
  const endFmIdx =
    firstLine === "---" ? lines.findIndex((ln, idx) => idx > 0 && ln.trim() === "---") : -1;

  if (endFmIdx <= 0) {
    violations.push({
      rule: "skill-budget",
      file: relFile,
      line: 1,
      message: "SKILL.md is missing valid YAML frontmatter delimited by '---'.",
      fix: "Add YAML frontmatter with 'name' and 'description' (<= 420 chars) at the top of skill/SKILL.md.",
    });
    return violations;
  }

  const fmLines = lines.slice(1, endFmIdx);
  violations.push(...checkFrontmatterScalars(fmLines, relFile));
  const descMatches = fmLines
    .map((ln, idx) => ({ line: idx + 2, text: ln }))
    .filter((entry) => /^description\s*:/i.test(entry.text));

  if (descMatches.length !== 1) {
    violations.push({
      rule: "skill-budget",
      file: relFile,
      line: 2,
      message: `SKILL.md YAML frontmatter must declare exactly one 'description' field (found ${descMatches.length}).`,
      fix: "Declare a single concise 'description:' line (<= 420 chars) inside YAML frontmatter.",
    });
    return violations;
  }

  const descEntry = descMatches[0];
  if (descEntry !== undefined) {
    const colonIdx = descEntry.text.indexOf(":");
    const descVal = colonIdx >= 0 ? descEntry.text.slice(colonIdx + 1).trim() : "";
    const descLen = Array.from(descVal).length;
    if (descLen === 0 || descLen > SKILL_MD_BUDGET_LIMITS.maxDescriptionChars) {
      violations.push({
        rule: "skill-budget",
        file: relFile,
        line: descEntry.line,
        message: `SKILL.md frontmatter description length is ${descLen} chars (must be 1..${SKILL_MD_BUDGET_LIMITS.maxDescriptionChars}).`,
        fix: "Keep YAML frontmatter description between 1 and 420 characters to prevent harness truncation.",
      });
    }
  }
  return violations;
}

/**
 * Enforce Wave 3 `#39` L6 `SKILL.md` byte/line/code-point/frontmatter budget & top guardrail gate.
 */
export function checkSkillMdBudget(repoRoot: string): ArchViolation[] {
  const skillPath = path.join(repoRoot, "skill", "SKILL.md");
  if (!fs.existsSync(skillPath)) {
    return [];
  }
  const stat = fs.lstatSync(skillPath);
  if (!stat.isFile()) {
    return [];
  }

  const relFile = "skill/SKILL.md";
  const violations: ArchViolation[] = [];
  const rawBuffer = fs.readFileSync(skillPath);
  const text = rawBuffer.toString("utf8");
  const lfText = text.replace(/\r\n/g, "\n");
  const crlfText = lfText.replace(/\n/g, "\r\n");

  const lfBytes = Buffer.byteLength(lfText, "utf8");
  const crlfBytes = Buffer.byteLength(crlfText, "utf8");
  const rawBytes = rawBuffer.byteLength;

  if (
    crlfBytes > SKILL_MD_BUDGET_LIMITS.maxCrlfBytes ||
    rawBytes > SKILL_MD_BUDGET_LIMITS.maxCrlfBytes
  ) {
    const worst = Math.max(crlfBytes, rawBytes);
    violations.push({
      rule: "skill-budget",
      file: relFile,
      line: 1,
      message: `SKILL.md CRLF byte size is ${worst} bytes (max ${SKILL_MD_BUDGET_LIMITS.maxCrlfBytes}).`,
      fix: "Trim SKILL.md and move deep details into skill/references/*.md progressive-disclosure guides.",
    });
  }

  if (lfBytes > SKILL_MD_BUDGET_LIMITS.maxLfBytes) {
    violations.push({
      rule: "skill-budget",
      file: relFile,
      line: 1,
      message: `SKILL.md LF byte size is ${lfBytes} bytes (max ${SKILL_MD_BUDGET_LIMITS.maxLfBytes}).`,
      fix: "Trim SKILL.md so LF size stays <= 6,250 bytes.",
    });
  }

  const lines = lfText.length === 0 ? [] : lfText.replace(/\n$/, "").split("\n");
  if (lines.length > SKILL_MD_BUDGET_LIMITS.maxLines) {
    violations.push({
      rule: "skill-budget",
      file: relFile,
      line: lines.length,
      message: `SKILL.md has ${lines.length} lines (max ${SKILL_MD_BUDGET_LIMITS.maxLines}).`,
      fix: "Keep SKILL.md <= 160 lines by moving reference tables into skill/references/*.md.",
    });
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const codePoints = Array.from(line).length;
    if (codePoints > SKILL_MD_BUDGET_LIMITS.maxLineCodePoints) {
      violations.push({
        rule: "skill-budget",
        file: relFile,
        line: i + 1,
        message: `SKILL.md line ${i + 1} has ${codePoints} Unicode code points (max ${SKILL_MD_BUDGET_LIMITS.maxLineCodePoints}).`,
        fix: "Wrap or tighten long lines in SKILL.md so every line is <= 220 code points.",
      });
    }
  }

  violations.push(...checkFrontmatter(lines, relFile));

  const topLines = lines.slice(0, SKILL_MD_BUDGET_LIMITS.topGuardrailScanLines).join("\n");
  if (!topLines.includes("POB2_RUNTIME_DIR")) {
    violations.push({
      rule: "skill-budget",
      file: relFile,
      line: 1,
      message:
        "SKILL.md is missing mandatory top guardrail 'POB2_RUNTIME_DIR' sandbox permission escape.",
      fix: "Keep the POB2_RUNTIME_DIR sandbox-permission guardrail near the top of skill/SKILL.md.",
    });
  }

  if (!INLINE_PASTE_BAN_RE.test(topLines)) {
    violations.push({
      rule: "skill-budget",
      file: relFile,
      line: 1,
      message:
        "SKILL.md is missing mandatory top guardrail forbidding inline long export-code pasting.",
      fix: "Keep the inline long-export paste ban (>4,096 chars / --clipboard / @file) near the top of skill/SKILL.md.",
    });
  }

  const skillDir = path.join(repoRoot, "skill");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    SKILL_REFERENCE_LINK_RE.lastIndex = 0;
    let match = SKILL_REFERENCE_LINK_RE.exec(line);
    while (match !== null) {
      const relRef = match[1];
      if (relRef !== undefined) {
        const absRef = path.join(skillDir, relRef);
        if (!fs.existsSync(absRef) || !fs.statSync(absRef).isFile()) {
          violations.push({
            rule: "skill-budget",
            file: relFile,
            line: i + 1,
            message: `SKILL.md links to missing progressive-disclosure reference '${relRef}'.`,
            fix: `Create 'skill/${relRef}' or fix the reference link in skill/SKILL.md.`,
          });
        }
      }
      match = SKILL_REFERENCE_LINK_RE.exec(line);
    }
  }

  return violations;
}
