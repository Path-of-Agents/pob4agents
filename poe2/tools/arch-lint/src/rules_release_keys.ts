// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import type { ArchViolation } from "./types.js";

// The Ed25519 release public keys are copied by hand from the updater into both installers,
// which must verify a release `SHA256SUMS.txt` exactly as the CLI does: a drifted copy rejects
// valid releases or trusts a key the CLI does not. Each list is read line by line from its one
// top-level declaration, one base64 raw 32-byte key per line, so any other shape fails loudly
// instead of being read loosely. Any other unindented assignment to the list (`+=`, a one-line
// list, an element) fails too, since the installer would trust keys this rule never read; the
// installers' self-tests reassign the list indented, inside functions, and are left alone.
// The patterns see one line's start only, by design: an assignment through `Set-Variable` or
// stacked attributes, after `declare --`, `&&` or `;`, or by `read -a` is left to review.

const RULE_FILE = "tools/arch-lint/src/rules_release_keys.ts";

interface KeyListCopy {
  /** Relative to the PoE2 root; the installers sit in the repository root above it. */
  readonly file: string;
  /** What the file holds, for the message when it is missing. */
  readonly holds: string;
  readonly declaration: string;
  /** Any top-level assignment to the list; the one there may be must also match `open`. */
  readonly assigns: RegExp;
  readonly open: RegExp;
  readonly entry: RegExp;
  readonly close: RegExp;
}

const BASE64_KEY = "[A-Za-z0-9+/]{43}=";

const SOURCE: KeyListCopy = {
  file: "packages/updater/src/net/signature.ts",
  holds: "the release keys' source of truth",
  declaration: "export const RELEASE_PUBLIC_KEYS: readonly string[] = [",
  assigns: /^(?:export\s+)?(?:const|let|var)\s+RELEASE_PUBLIC_KEYS\b/,
  open: /^export const RELEASE_PUBLIC_KEYS\b[^=]*= \[$/,
  entry: new RegExp(`^\\s+"(${BASE64_KEY})",?$`),
  close: /^\](?: as const)?;$/,
};

const INSTALLERS: readonly KeyListCopy[] = [
  {
    file: "../install-poe2.sh",
    holds: "a copy of the release keys",
    declaration: "RELEASE_PUBLIC_KEYS=(",
    // `declare -a`, `readonly` and the like also assign; `[i]=` sets one element.
    assigns:
      /^(?:(?:declare|typeset|readonly|export|local)(?:\s+-[A-Za-z]+)*\s+)?RELEASE_PUBLIC_KEYS(?:\[[^\]]*\])?\+?=/,
    open: /^RELEASE_PUBLIC_KEYS=\($/,
    entry: new RegExp(`^\\s+(["']?)(${BASE64_KEY})\\1$`),
    close: /^\)$/,
  },
  {
    file: "../install-poe2.ps1",
    holds: "a copy of the release keys",
    declaration: "$ReleasePublicKeys = @(",
    // PowerShell names are case-insensitive, and may be braced (`${...}`); a scope, a type
    // constraint or an index may come too.
    assigns:
      /^(?:\[[\w.]+(?:\[\])?\]\s*)?\$\{?(?:(?:script|global|local|private):)?ReleasePublicKeys\}?\s*(?:\[[^\]]*\]\s*)?\+?=/i,
    open: /^\$ReleasePublicKeys = @\($/,
    entry: new RegExp(`^\\s+"(${BASE64_KEY})",?$`),
    close: /^\)$/,
  },
];

interface KeyList {
  readonly keys: readonly { readonly key: string; readonly line: number }[];
  readonly closeLine: number;
}

function violation(file: string, line: number, message: string, fix: string): ArchViolation {
  return { rule: "release-keys", file, line, message, fix };
}

function shapeFix(copy: KeyListCopy): string {
  return `Keep the keys in one top-level '${copy.declaration}' list, one base64 key per line, closed on its own line.`;
}

const MOVED_FIX = `If the list moved to another file on purpose, update its path in ${RULE_FILE}.`;

/** The copy's key list, or the violation that says why it cannot be read. */
function readKeyList(rootDir: string, copy: KeyListCopy): KeyList | ArchViolation {
  const absPath = path.join(rootDir, copy.file);
  if (!fs.existsSync(absPath)) {
    return violation(
      copy.file,
      1,
      `File holding ${copy.holds} is missing.`,
      `Restore it. ${MOVED_FIX}`,
    );
  }
  const lines = fs.readFileSync(absPath, "utf8").split(/\r?\n/);
  const assigned = lines.flatMap((text, i) => (copy.assigns.test(text) ? [i] : []));
  const start = assigned[0];
  if (start === undefined) {
    return violation(
      copy.file,
      1,
      `The release key list '${copy.declaration}' is declared nowhere.`,
      `${shapeFix(copy)} ${MOVED_FIX}`,
    );
  }
  const again = assigned[1];
  if (again !== undefined) {
    return violation(
      copy.file,
      again + 1,
      `The release key list is assigned again at the top level (first at line ${start + 1}), so the keys in use may not be the ones read here.`,
      shapeFix(copy),
    );
  }
  if (!copy.open.test(lines[start] ?? "")) {
    return violation(
      copy.file,
      start + 1,
      `The release key list is assigned in a shape this rule does not read, not as '${copy.declaration}' with one key per line.`,
      shapeFix(copy),
    );
  }
  const keys: { key: string; line: number }[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const text = lines[i] ?? "";
    if (copy.close.test(text)) {
      return keys.length > 0
        ? { keys, closeLine: i + 1 }
        : violation(copy.file, i + 1, "The release key list is empty.", shapeFix(copy));
    }
    const match = copy.entry.exec(text);
    const key = match?.[match.length - 1];
    if (key === undefined) {
      return violation(
        copy.file,
        i + 1,
        "Line in the release key list is not one base64 Ed25519 public key.",
        shapeFix(copy),
      );
    }
    keys.push({ key, line: i + 1 });
  }
  return violation(copy.file, start + 1, "The release key list is never closed.", shapeFix(copy));
}

function isKeyList(value: KeyList | ArchViolation): value is KeyList {
  return "keys" in value;
}

/**
 * `install-poe2.sh` and `install-poe2.ps1` (in the repository root, above `rootDir`) list the
 * same release keys in the same order as `RELEASE_PUBLIC_KEYS` in the updater. A root without
 * any of the three files (a fixture tree) is not checked.
 */
export function checkReleaseKeyCopies(rootDir: string): ArchViolation[] {
  const copies = [SOURCE, ...INSTALLERS];
  if (!copies.some((copy) => fs.existsSync(path.join(rootDir, copy.file)))) {
    return [];
  }
  const source = readKeyList(rootDir, SOURCE);
  const violations: ArchViolation[] = isKeyList(source) ? [] : [source];
  for (const copy of INSTALLERS) {
    const list = readKeyList(rootDir, copy);
    if (!isKeyList(list)) {
      violations.push(list);
      continue;
    }
    if (!isKeyList(source)) {
      continue;
    }
    const length = Math.max(list.keys.length, source.keys.length);
    for (let i = 0; i < length; i += 1) {
      const got = list.keys[i];
      const want = source.keys[i];
      if (got?.key !== want?.key) {
        violations.push(
          violation(
            copy.file,
            got?.line ?? list.closeLine,
            `Release key ${i + 1} is ${got ? `'${got.key}'` : "missing"} here but ${want ? `'${want.key}'` : "absent"} in ${SOURCE.file}.`,
            `Copy RELEASE_PUBLIC_KEYS from ${SOURCE.file}, the source of truth, key for key and in its order.`,
          ),
        );
        break;
      }
    }
  }
  return violations;
}
