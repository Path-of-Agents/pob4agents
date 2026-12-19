// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { validateEnvelope } from "../comparator.js";
import {
  buildTargetEnv,
  createTempWorkDir,
  hasRegisteredCommand,
  removeDirSafe,
  runCommandAsync,
} from "../oracle/targets.js";
import {
  isRecord,
  type ParityCheckRecord,
  type ParityPaths,
  type ParityTarget,
  type RegisteredCommandsMap,
} from "../types.js";
import { runStage3SetupCheck } from "./stage3.js";

const EXPECTED_S2_TOP1_IDS = ["R01", "R02", "R03", "R04", "R05", "R06", "R07", "R09"] as const;

function readJsonFile(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function readFirstPrefixMod(payload: unknown): {
  readonly modId: string;
  readonly displayTier: number;
  readonly resolved: boolean;
} | null {
  if (!isRecord(payload) || !Array.isArray(payload.prefixes) || payload.prefixes.length === 0) {
    return null;
  }
  const first = payload.prefixes[0];
  if (
    !isRecord(first) ||
    typeof first.modId !== "string" ||
    typeof first.displayTier !== "number" ||
    typeof first.resolved !== "boolean"
  ) {
    return null;
  }
  return { modId: first.modId, displayTier: first.displayTier, resolved: first.resolved };
}

export async function runWorkloadS1Craft(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord> {
  const craftDoc = readJsonFile(paths.craftCasesPath);
  const cases = isRecord(craftDoc) && Array.isArray(craftDoc.cases) ? craftDoc.cases : [];
  const failures: string[] = [];

  for (const entry of cases) {
    if (
      !isRecord(entry) ||
      typeof entry.caseId !== "string" ||
      typeof entry.baseName !== "string" ||
      typeof entry.slug !== "string" ||
      typeof entry.ilvl !== "number"
    ) {
      failures.push("malformed craft_cases.json entry");
      continue;
    }
    const inspectRes = await runCommandAsync(
      candidate.buildCommand([
        "craft",
        "inspect",
        "--base",
        entry.baseName,
        "--ilvl",
        String(entry.ilvl),
        "--json",
      ]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 25_000 },
    );
    if (inspectRes.exitCode !== 0 || !isRecord(inspectRes.json)) {
      failures.push(`${entry.caseId} inspect: exit=${inspectRes.exitCode}`);
      continue;
    }
    const envErrs = validateEnvelope(inspectRes.json, true);
    if (envErrs.length > 0) {
      failures.push(`${entry.caseId} inspect: ${envErrs.join(",")}`);
    }
    if (inspectRes.json.baseSlug !== entry.slug) {
      failures.push(
        `${entry.caseId} inspect: baseSlug=${String(inspectRes.json.baseSlug)} != ${entry.slug}`,
      );
    }
  }

  const planRes = await runCommandAsync(
    candidate.buildCommand([
      "craft",
      "plan",
      "--base",
      "Attuned Wand",
      "--ilvl",
      "82",
      "--want",
      "T2 Spell Damage",
      "--sims",
      "100",
      "--seed",
      "42",
      "--json",
    ]),
    { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 30_000 },
  );
  if (planRes.exitCode !== 0 || !isRecord(planRes.json)) {
    failures.push(`craft plan: exit=${planRes.exitCode}`);
  } else {
    const envErrs = validateEnvelope(planRes.json, true);
    if (envErrs.length > 0) {
      failures.push(`craft plan: ${envErrs.join(",")}`);
    }
    if (typeof planRes.json.mdpStatesSolved !== "number" || planRes.json.mdpStatesSolved <= 0) {
      failures.push(`craft plan: invalid mdpStatesSolved=${String(planRes.json.mdpStatesSolved)}`);
    }
    if (typeof planRes.json.expectedCostEx !== "number" || planRes.json.expectedCostEx <= 0) {
      failures.push(`craft plan: invalid expectedCostEx=${String(planRes.json.expectedCostEx)}`);
    }
  }

  return {
    name: "workloads.s1_craft_inspect_and_plan",
    passed: failures.length === 0,
    skipped: false,
    detail:
      failures.length === 0
        ? `verified craft inspect across ${cases.length} craft_cases.json bases + craft plan MDP solve`
        : failures.join(" | "),
    diffs: [],
  };
}

export async function runWorkloadS2Relic(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord> {
  const res = await runCommandAsync(
    candidate.buildCommand(["relic", "plan", "--pool", paths.relicPoolPath, "--json"]),
    { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 30_000 },
  );
  const failures: string[] = [];
  if (res.exitCode !== 0 || !isRecord(res.json)) {
    failures.push(`exitCode=${res.exitCode}`);
  } else {
    failures.push(...validateEnvelope(res.json, true));
    if (res.json.bestScore !== 965) {
      failures.push(`bestScore=${String(res.json.bestScore)} != 965`);
    }
    if (res.json.nodesExplored !== 630442) {
      failures.push(`nodesExplored=${String(res.json.nodesExplored)} != 630442`);
    }
    const top5 = Array.isArray(res.json.top5) ? res.json.top5 : [];
    const top1 = top5[0];
    if (!isRecord(top1) || !Array.isArray(top1.relicIds)) {
      failures.push("missing top5[0].relicIds");
    } else {
      const ids = top1.relicIds.map(String);
      const matches =
        ids.length === EXPECTED_S2_TOP1_IDS.length &&
        ids.every((id, idx) => id === EXPECTED_S2_TOP1_IDS[idx]);
      if (!matches) {
        failures.push(`top5[0].relicIds=${JSON.stringify(ids)} mismatch`);
      }
    }
  }

  return {
    name: "workloads.s2_relic_plan_exact_965",
    passed: failures.length === 0,
    skipped: false,
    detail:
      failures.length === 0
        ? "verified relic plan on relic_pool_45.json (bestScore=965, nodesExplored=630442, exact top5[0])"
        : failures.join(" | "),
    diffs: [],
  };
}

async function runS4InlineGuardCheck(
  paths: ParityPaths,
  candidate: ParityTarget,
  registered: RegisteredCommandsMap,
  byId: ReadonlyMap<string, Record<string, unknown>>,
): Promise<ParityCheckRecord> {
  const c23 = byId.get("C23");
  const c23Payload = c23 !== undefined && isRecord(c23.payload) ? c23.payload : null;
  const inlineInput = typeof c23Payload?.inlineInput === "string" ? c23Payload.inlineInput : "";
  const sentinel = typeof c23Payload?.sentinel === "string" ? c23Payload.sentinel : "";
  const bodySlice = inlineInput.slice(sentinel.length + 1, sentinel.length + 33);
  const failures: string[] = [];

  if (inlineInput.length <= 4096 || sentinel.length === 0) {
    failures.push("C23 fixture payload missing or <= 4096 chars");
  } else {
    const targetsToProbe: Array<readonly string[]> = [["craft", "inspect", inlineInput, "--json"]];
    if (hasRegisteredCommand(registered, "load")) {
      targetsToProbe.push(["load", inlineInput, "--json"]);
    }
    for (const cliArgs of targetsToProbe) {
      const res = await runCommandAsync(candidate.buildCommand(cliArgs), {
        cwd: paths.repoRoot,
        env: candidate.env,
        timeoutMs: 20_000,
      });
      const label = cliArgs.slice(0, 2).join(" ");
      if (res.exitCode !== 1) {
        failures.push(`${label}: exitCode=${res.exitCode} != 1`);
      }
      if (
        !isRecord(res.json) ||
        res.json.code !== "POE2-INPUT-TOO-LARGE" ||
        validateEnvelope(res.json, false).length > 0
      ) {
        failures.push(`${label}: expected ok=false game=poe2 code=POE2-INPUT-TOO-LARGE`);
      }
      if (
        res.stdout.includes(sentinel) ||
        res.stderr.includes(sentinel) ||
        (bodySlice.length > 0 && (res.stdout.includes(bodySlice) || res.stderr.includes(bodySlice)))
      ) {
        failures.push(`${label}: echoed forbidden >4096-char inline payload!`);
      }
    }
  }
  return {
    name: "workloads.s4_tg_ts1_inline_too_large_zero_echo",
    passed: failures.length === 0,
    skipped: false,
    detail:
      failures.length === 0
        ? "verified C23 >4,096-char bare inline rejected (exit 1, POE2-INPUT-TOO-LARGE, 0 chars echoed)"
        : failures.join(" | "),
    diffs: [],
  };
}

async function runS4ProxyRedactionCheck(
  paths: ParityPaths,
  candidate: ParityTarget,
  byId: ReadonlyMap<string, Record<string, unknown>>,
): Promise<ParityCheckRecord> {
  const failures: string[] = [];
  const tmpRt = createTempWorkDir("pob2-parity-s4-rt-");
  try {
    const env = buildTargetEnv(paths, tmpRt);
    for (const cid of ["C21", "C22"] as const) {
      const entry = byId.get(cid);
      const payload = entry !== undefined && isRecord(entry.payload) ? entry.payload : null;
      const rawProxy = typeof payload?.rawProxyUrl === "string" ? payload.rawProxyUrl : "";
      const expectedRedacted =
        typeof payload?.expectedRedactedUrl === "string" ? payload.expectedRedactedUrl : "";
      const forbidden = Array.isArray(payload?.forbiddenSubstrings)
        ? payload.forbiddenSubstrings.map(String)
        : ["user:secret", "secret"];
      if (rawProxy.length === 0) {
        failures.push(`${cid}: missing rawProxyUrl`);
        continue;
      }
      const res = await runCommandAsync(
        candidate.buildCommand(["bootstrap", "--proxy", rawProxy, "--json"]),
        { cwd: paths.repoRoot, env, timeoutMs: 20_000 },
      );
      if (res.exitCode !== 1 || !isRecord(res.json)) {
        failures.push(`${cid}: expected structured exit 1 JSON, got exit=${res.exitCode}`);
        continue;
      }
      if (res.json.code !== "POE2-BOOTSTRAP-PRECHECK-FAILED") {
        failures.push(`${cid}: code=${String(res.json.code)} != POE2-BOOTSTRAP-PRECHECK-FAILED`);
      }
      const combined = `${res.stdout}\n${res.stderr}`;
      if (combined.includes("TypeError")) {
        failures.push(`${cid}: leaked uncaught TypeError`);
      }
      for (const secret of forbidden) {
        if (combined.includes(secret)) {
          failures.push(`${cid}: leaked credential substring '${secret}'`);
        }
      }
      if (expectedRedacted.length > 0 && !combined.includes(expectedRedacted)) {
        failures.push(`${cid}: missing redacted URL '${expectedRedacted}'`);
      }
    }
  } finally {
    removeDirSafe(tmpRt);
  }
  return {
    name: "workloads.s4_tg_ts2_proxy_redaction_no_crash",
    passed: failures.length === 0,
    skipped: false,
    detail:
      failures.length === 0
        ? "verified C21 (:notaport) and C22 (:99999) proxy credentials redacted cleanly without TypeError crash"
        : failures.join(" | "),
    diffs: [],
  };
}

async function runS4ForbiddenFlagsAndSetup(
  paths: ParityPaths,
  candidate: ParityTarget,
  precomputedSetupCheck?: ParityCheckRecord,
): Promise<ParityCheckRecord[]> {
  const flagFailures: string[] = [];
  const forbiddenProbeCases: ReadonlyArray<{
    readonly label: string;
    readonly args: readonly string[];
    readonly secret?: string;
  }> = [
    {
      label: "--status",
      args: ["tablet", "plan", "--strategy", "breach", "--status", "available", "--json"],
    },
    {
      label: "--cookie",
      args: ["about", "--cookie", "FORBIDDEN_COOKIE_VAL_777", "--json"],
      secret: "FORBIDDEN_COOKIE_VAL_777",
    },
    {
      label: "--poesessid",
      args: ["about", "--poesessid", "FORBIDDEN_SESS_VAL_888", "--json"],
      secret: "FORBIDDEN_SESS_VAL_888",
    },
  ];
  for (const probe of forbiddenProbeCases) {
    const res = await runCommandAsync(candidate.buildCommand(probe.args), {
      cwd: paths.repoRoot,
      env: candidate.env,
      timeoutMs: 15_000,
    });
    if (res.exitCode !== 1 || !isRecord(res.json) || res.json.ok !== false) {
      flagFailures.push(`${probe.label}: expected exit 1 ok=false, got exit=${res.exitCode}`);
    }
    if (
      probe.secret !== undefined &&
      (res.stdout.includes(probe.secret) || res.stderr.includes(probe.secret))
    ) {
      flagFailures.push(`${probe.label}: leaked secret value in output`);
    }
  }

  const setupCheck = precomputedSetupCheck ?? (await runStage3SetupCheck(paths, candidate)).check;

  return [
    {
      name: "workloads.s4_forbidden_flags_rejected",
      passed: flagFailures.length === 0,
      skipped: false,
      detail:
        flagFailures.length === 0
          ? "verified --status, --cookie, and --poesessid rejected (exit 1, zero secret echo)"
          : flagFailures.join(" | "),
      diffs: [],
    },
    setupCheck,
  ];
}

export async function runWorkloadS4ChaosAndTokenGuard(
  paths: ParityPaths,
  candidate: ParityTarget,
  registered: RegisteredCommandsMap,
  precomputedSetupCheck?: ParityCheckRecord,
): Promise<ParityCheckRecord[]> {
  const chaosDoc = readJsonFile(paths.chaosPayloadsPath);
  const cases = isRecord(chaosDoc) && Array.isArray(chaosDoc.cases) ? chaosDoc.cases : [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const entry of cases) {
    if (isRecord(entry) && typeof entry.id === "string") {
      byId.set(entry.id, entry);
    }
  }
  return [
    await runS4InlineGuardCheck(paths, candidate, registered, byId),
    await runS4ProxyRedactionCheck(paths, candidate, byId),
    ...(await runS4ForbiddenFlagsAndSetup(paths, candidate, precomputedSetupCheck)),
  ];
}

export async function runEmpirical34Checks(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord[]> {
  const checks: ParityCheckRecord[] = [];
  const tmpDir = createTempWorkDir("pob2-parity-34-");

  try {
    // #34-B1: 44% / 97% / 174% CN Warmonger Bow -> 3 distinct modIds and displayTiers
    const b1Failures: string[] = [];
    const b1ModIds: string[] = [];
    const b1Tiers: number[] = [];
    for (const pct of [44, 97, 174] as const) {
      const fp = path.join(tmpDir, `b1_bow_${pct}.txt`);
      fs.writeFileSync(
        fp,
        `稀 有 度: 稀有\n测试弓\nWarmonger Bow\n--------\n物品等级: 82\n--------\n物理伤害提高 ${pct}%\n`,
        "utf8",
      );
      const res = await runCommandAsync(
        candidate.buildCommand(["craft", "inspect", "--file", fp, "--json"]),
        { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
      );
      const pref = res.exitCode === 0 ? readFirstPrefixMod(res.json) : null;
      const envErrs = validateEnvelope(res.json, true);
      if (envErrs.length > 0) {
        b1Failures.push(`${pct}%: ${envErrs.join("; ")}`);
      } else if (pref === null || !pref.resolved) {
        b1Failures.push(`${pct}%: unresolved or failed (exit=${res.exitCode})`);
      } else {
        b1ModIds.push(pref.modId);
        b1Tiers.push(pref.displayTier);
      }
    }
    if (b1Failures.length === 0) {
      if (new Set(b1ModIds).size !== 3 || new Set(b1Tiers).size !== 3) {
        b1Failures.push(
          `tiers collapsed: modIds=${JSON.stringify(b1ModIds)}, tiers=${JSON.stringify(b1Tiers)}`,
        );
      }
    }
    checks.push({
      name: "empirical_34.b1_cn_numeric_tiers",
      passed: b1Failures.length === 0,
      skipped: false,
      detail:
        b1Failures.length === 0
          ? `verified 44%/97%/174% resolved to 3 distinct tiers: ${b1ModIds.map((m, i) => `${m}(T${b1Tiers[i]})`).join(", ")}`
          : b1Failures.join(" | "),
      diffs: [],
    });

    // #34-B2: Tencent CN prefix `该装备的物理伤害提高 145%`
    const b2File = path.join(tmpDir, "b2_tencent_prefix.txt");
    fs.writeFileSync(
      b2File,
      "稀 有 度: 稀有\n测试弓\nWarmonger Bow\n--------\n物品等级: 82\n--------\n该装备的物理伤害提高 145%\n",
      "utf8",
    );
    const b2Res = await runCommandAsync(
      candidate.buildCommand(["craft", "inspect", "--file", b2File, "--json"]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
    );
    const b2Pref = b2Res.exitCode === 0 ? readFirstPrefixMod(b2Res.json) : null;
    const b2EnvErrs = validateEnvelope(b2Res.json, true);
    const b2Ok =
      b2EnvErrs.length === 0 &&
      b2Pref?.resolved === true &&
      !b2Pref.modId.startsWith("Unresolved_");
    checks.push({
      name: "empirical_34.b2_tencent_prefix_norm",
      passed: b2Ok,
      skipped: false,
      detail:
        b2Ok && b2Pref !== null
          ? `verified '该装备的物理伤害提高 145%' -> ${b2Pref.modId} (T${b2Pref.displayTier})`
          : `failed to resolve Tencent prefix cleanly (exit=${b2Res.exitCode}, envelope=[${b2EnvErrs.join("; ")}], pref=${JSON.stringify(b2Pref)})`,
      diffs: [],
    });

    // #34-B6: CN/TW official tablet bases `驱灵仪式石板` & `祭祀碑牌`
    const b6Failures: string[] = [];
    const b6Cases: ReadonlyArray<readonly [string, string, string]> = [
      [
        "cn",
        "驱灵仪式石板",
        "物 品 类 别: 碑牌\n稀 有 度: 稀有\nRitual Tablet\n驱灵仪式石板\n--------\n物品等级: 82\n--------\n地图包含 2 个额外的稀有宝箱\n",
      ],
      [
        "tw",
        "祭祀碑牌",
        "物 品 類 別: 碑牌\n稀 有 度: 稀有\nRitual Tablet\n祭祀碑牌\n--------\n物品等級: 82\n--------\n地圖內含有額外的2個稀有箱子\n",
      ],
    ];
    for (const [tag, label, body] of b6Cases) {
      const fp = path.join(tmpDir, `b6_${tag}_ritual.txt`);
      fs.writeFileSync(fp, body, "utf8");
      const res = await runCommandAsync(
        candidate.buildCommand(["craft", "inspect", "--file", fp, "--json"]),
        { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
      );
      const envErrs = validateEnvelope(res.json, true);
      if (
        res.exitCode !== 0 ||
        !isRecord(res.json) ||
        envErrs.length > 0 ||
        res.json.baseSlug !== "Ritual_Tablet"
      ) {
        b6Failures.push(
          `${label}: exit=${res.exitCode}, envelope=[${envErrs.join("; ")}], baseSlug=${isRecord(res.json) ? String(res.json.baseSlug) : "null"}`,
        );
      }
    }
    checks.push({
      name: "empirical_34.b6_cn_tw_tablet_bases",
      passed: b6Failures.length === 0,
      skipped: false,
      detail:
        b6Failures.length === 0
          ? "verified 驱灵仪式石板 (CN) & 祭祀碑牌 (TW) resolve to Ritual_Tablet without POE2-UNKNOWN-BASE"
          : b6Failures.join(" | "),
      diffs: [],
    });

    // #34-B3: Expert Hexer's Robe structured stale-base warning
    const b3File = path.join(tmpDir, "b3_stale_expert.txt");
    fs.writeFileSync(
      b3File,
      "Rarity: RARE\nDoom Shell\nExpert Hexer's Robe\n--------\nItem Level: 82\n--------\n120% increased Energy Shield\n+90 to maximum Life\n",
      "utf8",
    );
    const b3Res = await runCommandAsync(
      candidate.buildCommand(["craft", "inspect", "--file", b3File, "--json"]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
    );
    const b3WarnObj =
      isRecord(b3Res.json) && isRecord(b3Res.json.staleBaseWarning)
        ? b3Res.json.staleBaseWarning
        : null;
    const b3StructWarns =
      isRecord(b3Res.json) && Array.isArray(b3Res.json.structuredWarnings)
        ? b3Res.json.structuredWarnings
        : [];
    const b3HasCode = b3StructWarns.some(
      (w) => isRecord(w) && typeof w.code === "string" && /STALE_BASE/i.test(w.code),
    );
    const b3EnvErrs = validateEnvelope(b3Res.json, true);
    const b3Ok = b3Res.exitCode === 0 && b3EnvErrs.length === 0 && b3WarnObj !== null && b3HasCode;
    checks.push({
      name: "empirical_34.b3_stale_expert_base_warning",
      passed: b3Ok,
      skipped: false,
      detail: b3Ok
        ? "verified Expert Hexer's Robe emits structured staleBaseWarning + STALE_BASE_PREFIX"
        : `staleBaseWarning missing (exit=${b3Res.exitCode}, envelope=[${b3EnvErrs.join("; ")}], hasWarnObj=${b3WarnObj !== null}, hasCode=${b3HasCode})`,
      diffs: [],
    });

    // #34-B5: Tablet & Relic boundary disclosure
    const b5Failures: string[] = [];
    for (const [baseName, expectedCat] of [
      ["Ritual Tablet", "tablet"],
      ["Urn Relic", "relic"],
    ] as const) {
      const res = await runCommandAsync(
        candidate.buildCommand(["craft", "inspect", "--base", baseName, "--ilvl", "82", "--json"]),
        { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
      );
      const disc =
        res.exitCode === 0 && isRecord(res.json) && isRecord(res.json.boundaryDisclosure)
          ? res.json.boundaryDisclosure
          : null;
      if (
        disc === null ||
        disc.itemCategory !== expectedCat ||
        disc.affixPoolSupported !== true ||
        disc.chargesModeled !== false ||
        disc.undisclosedWeightsR10 !== true
      ) {
        b5Failures.push(`${baseName}: missing or incomplete boundaryDisclosure`);
      }
    }
    checks.push({
      name: "empirical_34.b5_tablet_relic_boundary_disclosure",
      passed: b5Failures.length === 0,
      skipped: false,
      detail:
        b5Failures.length === 0
          ? "verified Ritual Tablet & Urn Relic emit structured boundaryDisclosure (affixPoolSupported=true, chargesModeled=false, R-10)"
          : b5Failures.join(" | "),
      diffs: [],
    });
  } finally {
    removeDirSafe(tmpDir);
  }

  return checks;
}
