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

const FRONTMATTER_KEY_VALUE_RE = /^([A-Za-z_][A-Za-z0-9_.-]*)\s*:\s*(.*)$/;

/**
 * Reject frontmatter scalars that YAML cannot parse.
 *
 * A plain (unquoted) block-mapping scalar must not contain `": "` (colon plus
 * space). YAML reads that colon as a nested mapping key and rejects the whole
 * document ("Nested mappings are not allowed in compact mappings"). Hosts that
 * load agent skills parse the frontmatter before registering the skill and drop
 * the file when the parse fails, so one stray colon silently disables the
 * skill for every user of that release. The remaining frontmatter checks in
 * this file are line-based and cannot see this class of failure, so the
 * scalar shape is validated here.
 */
function checkFrontmatterScalars(fmLines: readonly string[], relFile: string): ArchViolation[] {
  const violations: ArchViolation[] = [];

  for (let idx = 0; idx < fmLines.length; idx += 1) {
    const line = (fmLines[idx] ?? "").replace(/\s+$/, "");
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;

    const match = FRONTMATTER_KEY_VALUE_RE.exec(line);
    if (match === null) continue;

    const key = match[1] ?? "";
    const value = (match[2] ?? "").trim();
    const lineNo = idx + 2;
    if (value === "") continue;

    const first = value[0] ?? "";
    if (first === '"' || first === "'") {
      if (value.length < 2 || !value.endsWith(first)) {
        violations.push({
          rule: "skill-budget",
          file: relFile,
          line: lineNo,
          message: `SKILL.md frontmatter '${key}' has an unbalanced ${first} quote.`,
          fix: `Close the ${first} quote on the '${key}' value, or drop the quotes and remove any ': ' from the plain scalar.`,
        });
      }
      continue;
    }
    if (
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

    // A plain scalar ends at an inline comment; only the value part matters.
    const plain = value.split(" #")[0] ?? "";
    if (plain.includes(": ") || plain.endsWith(":")) {
      violations.push({
        rule: "skill-budget",
        file: relFile,
        line: lineNo,
        message: `SKILL.md frontmatter '${key}' is an unquoted YAML scalar containing ': ', so the frontmatter cannot be parsed.`,
        fix: `Wrap the '${key}' value in double quotes, or remove the colon from the plain scalar.`,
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
