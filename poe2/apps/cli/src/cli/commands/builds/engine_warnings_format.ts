// SPDX-License-Identifier: GPL-3.0-only

import { isRecord, isUnknownArray } from "@pob4agents/core";
import { RunicWardDiagnosticSchema } from "@pob4agents/schema";

const RUNIC_WARD_WARNING_CODES: ReadonlySet<string> = new Set([
  "legacy_runic_ward",
  "runic_ward_model_unknown",
]);

export function formatEngineWarningText(warning: unknown): string | null {
  if (!isRecord(warning)) {
    return null;
  }
  const msg = typeof warning.message === "string" ? warning.message.trim() : "";
  if (msg.length > 0) {
    return msg;
  }
  const code = typeof warning.code === "string" ? warning.code.trim() : "";
  const reason = typeof warning.reason === "string" ? warning.reason.trim() : "";
  if (code.length > 0 && reason.length > 0) {
    return `${code}: ${reason}`;
  }
  return code.length > 0 ? code : null;
}

export function collectEngineDiagnosticWarningTexts(
  engineDiagnostics: unknown,
  seen: Set<string>,
): readonly string[] {
  if (!isRecord(engineDiagnostics)) {
    return [];
  }
  const out: string[] = [];
  const pushUnique = (text: string | null): void => {
    if (text === null || text.length === 0 || seen.has(text)) {
      return;
    }
    seen.add(text);
    out.push(text);
  };
  const engWarns: readonly unknown[] = isUnknownArray(engineDiagnostics.engineWarnings)
    ? engineDiagnostics.engineWarnings
    : [];
  let hasWardWarning = false;
  for (const w of engWarns) {
    if (isRecord(w) && typeof w.code === "string" && RUNIC_WARD_WARNING_CODES.has(w.code.trim())) {
      hasWardWarning = true;
    }
    pushUnique(formatEngineWarningText(w));
  }
  if (!hasWardWarning) {
    const wardParsed = RunicWardDiagnosticSchema.safeParse(engineDiagnostics.runicWardModel);
    if (wardParsed.success && wardParsed.data.status === "legacy") {
      pushUnique(
        "Runic Ward engine model is legacy (pre-#2146); Total EHP and maximum hits involving Runic Ward may be inaccurate.",
      );
    } else if (wardParsed.success && wardParsed.data.status === "unknown") {
      pushUnique(
        "Unable to verify PoE2 Runic Ward hit model (#2146); Total EHP and maximum hits involving Runic Ward may be inaccurate.",
      );
    }
  }
  return out;
}
