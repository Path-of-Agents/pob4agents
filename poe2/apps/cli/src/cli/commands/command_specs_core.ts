// SPDX-License-Identifier: GPL-3.0-only
import {
  EXTREME_EXPERIMENTAL_WARNING_EN,
  EXTREME_EXPERIMENTAL_WARNING_ZH,
} from "@pob4agents/schema/constants";
import type { CliSubcommandSummary } from "../types.js";

export type CommandGroupId =
  | "core"
  | "lifecycle"
  | "build_io"
  | "import_cmd"
  | "inspect"
  | "compare_diff"
  | "tree"
  | "what_if"
  | "verify"
  | "ablate"
  | "extreme"
  | "item"
  | "craft"
  | "rune_instill"
  | "rebalance"
  | "tablet"
  | "atlas"
  | "regex_relic"
  | "trade"
  | "ground_data"
  | "knowledge"
  | "cookbook";

export interface LazyCommandSpec {
  readonly group: CommandGroupId;
  readonly name: string;
  readonly summary: string;
  readonly usage: string;
  readonly helpNotice?: string | undefined;
  readonly examples?: readonly string[] | undefined;
  readonly subcommands?: readonly CliSubcommandSummary[] | undefined;
  readonly hidden?: boolean | undefined;
}

export const CORE_AND_BUILD_COMMAND_SPECS: readonly LazyCommandSpec[] = [
  // core
  {
    group: "core",
    name: "help",
    summary: "Show compact 1-screen PoE2 CLI cheat-sheet (--brief) or command help.",
    usage: "[--brief|-b] [--full] [command [subcommand]]",
  },
  {
    group: "core",
    name: "version",
    summary: "Show CLI version and runtime info.",
    usage: "[--json]",
  },
  {
    group: "core",
    name: "about",
    summary:
      "Show version, license (GPL-3.0-only), runtime profile, and poe2brain §7(b) attribution.",
    usage: "[--json]",
  },
  {
    group: "core",
    name: "lang",
    summary: "Get or set display language (zh-CN, zh-TW, en).",
    usage: "[zh-CN|zh-TW|en] [--json]",
  },
  {
    group: "core",
    name: "changelog",
    summary: "Show bundled bilingual PoE2 release notes and manage seen watermark.",
    usage:
      "[--since <ver>] [--lang <zh-CN|zh-TW|en>] [--source <github|gitcode>] [--limit <n>] [--announced-only] [--mark-seen]",
  },
  {
    group: "core",
    name: "assets",
    summary: "Locate PoE2 SSOT lua/ and data/ assets.",
    usage: "[--json]",
  },
  {
    group: "core",
    name: "setup",
    summary:
      "Deploy bundled skill/ offline (workspace-only by default; --global/--all for home dirs; --refresh-existing to sync installed copies).",
    usage:
      "[--workspace <dir>] [--workspace-only | --global | --global-only | --all | --refresh-existing] [--json]",
  },

  // lifecycle
  {
    group: "lifecycle",
    name: "bootstrap",
    summary: "Install or seed the headless PoB2 Slim LuaJIT engine.",
    usage:
      "[--from-dir <dir>] [--target-dir <dir>] [--proxy <url>] [--mirror <url>] [--source <src>] [--engine-ref <branch>] [--force]",
  },
  {
    group: "lifecycle",
    name: "update",
    summary:
      "Check for or apply PoB2 engine updates, or with '--check --cli' the CLI's own release.",
    usage:
      "[--check [--cli]] [--force] [--proxy <url>] [--mirror <url>] [--source <src>] [--engine-ref <branch>]",
  },
  {
    group: "lifecycle",
    name: "status",
    summary: "Show PoB2 daemon status, capabilities, and loaded build slots.",
    usage: "[--no-start] [--json]",
  },
  {
    group: "lifecycle",
    name: "stop",
    summary: "Stop the running local PoB2 daemon cleanly.",
    usage: "[--json]",
  },
  {
    group: "lifecycle",
    name: "serve",
    summary: "Run the PoB2 headless HTTP daemon in the foreground.",
    usage: "[--runtime-dir <dir>] [--engine-dir <dir>] [--lua-dir <dir>] [--port <n>]",
  },
  {
    group: "lifecycle",
    name: "_daemon",
    summary: "Internal hidden persistent daemon entrypoint.",
    usage: "--runtime-dir <dir> [--engine-dir <dir>] [--lua-dir <dir>] [--port <n>]",
    hidden: true,
  },

  // build_io
  {
    group: "build_io",
    name: "load",
    summary:
      "Load a PoE2 build (code, XML, @file, stdin, --clipboard, pobb.in/poe2db/pob.codes/poe.ninja/solvedexile/d2core.com/WeGame, or local Builds/*.xml); add --intake for single-shot composite triage.",
    usage:
      "[<source>] [--intake] [--card [vet|self-fix]] [--card-format md|qq|json] [--var <N>] [--strict] [--clipboard] [--file <path>] [--target main|compare] [--builds-dir <dir>] [--force]",
  },
  {
    group: "build_io",
    name: "export",
    summary:
      "Export the active PoE2 build slot as a PoB2 share code, XML, in-game .build JSON, or PoE2DB share link.",
    usage:
      "[--format code|xml|build] [--xml] [--merge-stages] [--write-game-dir] [--share poe2db] [--lang en|zh-CN|zh-TW] [--drop-weapon-set 1|2|3] [--target main|compare]",
  },
  {
    group: "build_io",
    name: "notes",
    summary:
      "Show loaded build Notes (daemon) or read full d2core.com PoE2 guide & comments directly without starting the engine.",
    usage:
      "[<d2core_url>] [--var <N>] [--no-comments] [--full] [--section <id>] [--target main|compare]",
  },
  {
    group: "build_io",
    name: "undo",
    summary: "Undo the last committed edit on the target PoE2 build slot.",
    usage: "[--target main|compare]",
  },
  {
    group: "build_io",
    name: "redo",
    summary: "Redo the previously undone edit on the target PoE2 build slot.",
    usage: "[--target main|compare]",
  },

  // import_cmd
  {
    group: "import_cmd",
    name: "import",
    summary:
      "Daemon-free PoE2 build importer: desktop Builds/*.xml scan (--list-local), d2core.com, WeGame, pobb.in/poe2db/pob.codes/poe.ninja/solvedexile, XML, or share code.",
    usage:
      "[<source>] [--var <N>] [--strict] [--clipboard] [--list-local] [--builds-dir <dir>] [--format xml|code|summary] [--xml-out <file>] [--load]",
  },

  // inspect
  {
    group: "inspect",
    name: "summary",
    summary: "Show PoE2 build headline summary (DPS, EHP, Life, Spirit, Resists, version stamp).",
    usage: "[--target main|compare] [--full]",
  },
  {
    group: "inspect",
    name: "diagnose",
    summary:
      "One-shot PoE2 build diagnosis (optional <source>/--clipboard load + summary + deep audit + notes; --include items,skills,spirit for compact triage).",
    usage:
      "[<source>] [--clipboard] [--card [vet|self-fix]] [--card-format md|qq|json] [--target main|compare] [--overcap 15] [--chaos-floor 0] [--include items,skills,spirit] [--node-power] [--all-red] [--full]",
  },
  {
    group: "inspect",
    name: "audit",
    summary:
      "Run PoE2 deep audit (4-dim dehydration, red-text/unsimulated triage, QuestRewards, Lineage conflicts, OOM curve, Vaal limbs).",
    usage: "[--target main|compare] [--overcap 15] [--chaos-floor 0] [--all-red] [--full]",
  },
  {
    group: "inspect",
    name: "items",
    summary: "Inspect equipped PoE2 items and slots (use --squire for Knight Squire 6-slot gear).",
    usage: "[--squire] [--slot <slot>] [--include-raw] [--full] [--target main|compare]",
  },
  {
    group: "inspect",
    name: "skills",
    summary: "Inspect PoE2 skill groups, gems, weapon-set bindings, and live CoW support ranking.",
    usage: "[supports ...] [--target main|compare] [--full]",
    subcommands: [
      {
        name: "supports",
        usage:
          "[--group <n>] [--part <p>|--only-part <p>|--all-parts] [--exclude-part <p>] [--require-type <T>|--only-require <T>] [--lineage|--no-lineage] [--tier <n>] [--family <f>] [--include-rage] [--replace <gemIdx>] [--config key=val]... [--rank dps|ehp] [--top 15] [--max-candidates 150] [--gem-level <n>] [--gem-quality <n>] [--full] [--target main|compare]",
        summary:
          "Zero-residue CoW batch ranking of compatible support gems for a build skill group.",
      },
    ],
  },
  {
    group: "inspect",
    name: "config",
    summary: "Inspect PoB2 Configuration toggles and custom modifiers.",
    usage: "[--target main|compare] [--full]",
  },

  // compare_diff
  {
    group: "compare_diff",
    name: "compare",
    summary:
      "5-dimension Compare Power Report (Items/Tree/Main Skill/Supports/Config), PinnacleSustained config normalization, per-slot CoW gaps, prereq diff, and treeDiff.",
    usage:
      "[<slot|other-source>] [<ref-slot|other-source>] [--ref-target <slot>] [--target main|ref|compare] [--normalize-config] [--slot-gaps] [--clipboard]",
  },
  {
    group: "compare_diff",
    name: "diff",
    summary:
      "Diff the active PoE2 build slot against another build (stats + passive/WS1-WS3/gold respec).",
    usage: "<other-source> [--target main|compare] [--clipboard]",
  },

  // tree
  {
    group: "tree",
    name: "tree",
    summary:
      "Inspect, plan, prune, route, visualize (HTML/SVG/PoE2DB/Layer 0 anchors), split weapon sets, and run Special Jewel Radar on the PoE2 passive tree.",
    usage: "[inspect|plan|rank-wheels|prune|steiner|route|weapon-set|jewel-radar|view] [options]",
    subcommands: [
      {
        name: "inspect",
        usage: "[--target main|compare] [--full]",
        summary: "Inspect allocated PoE2 passive tree nodes, overrides, and weapon-set state.",
      },
      {
        name: "plan",
        usage:
          "[--target main] [--metric CombinedDPS|TotalEHP|balanced] [--max-points 12] [--limit 8] [--max-cluster 14] [--protect <ids>] [--full] [--viz]",
        summary:
          "One-stop PoE2 tree planner: safe prune, distance-tiered global notables, wheel ROI & proxy jewel socket traffic light.",
      },
      {
        name: "rank-wheels",
        usage:
          "[--target main] [--metric CombinedDPS] [--max-points 12] [--full] [--graph-file <json>]",
        summary: "Rank reachable unallocated passive wheels by gain-per-point (#29).",
      },
      {
        name: "prune",
        usage:
          "[--target main] [--metric CombinedDPS] [--max-cluster 14] [--protect <ids>] [--include-unsafe] [--full] [--viz]",
        summary:
          "Identify safe multi-dim prunable passive branches (empty sockets, dead twigs, low-ROI detours) with PoE2 guardrails.",
      },
      {
        name: "steiner",
        usage:
          "--targets <id1,id2,...> [--from <ids|class>] [--forbid <ids>] [--weapon-set-eligible] [--spec <json|@file>] [--target main] [--graph-file <json>] [--viz]",
        summary:
          "Solve shortest Steiner tree path connecting target passive nodes (offline or live).",
      },
      {
        name: "route",
        usage:
          "[--class <name|id>] [--ascendancy <name>] [--from <ids>] [--shared <ids>] [--ws1 <ids>] [--ws2 <ids>] [--ws3 <ids>] [--ws-cap 24|30] [--forbid <ids>] [--auto-promote-bridges] [--validate] [--xml-snippet] [--spec <json|@file>] [--spec-title <title>] [--live] [--apply [--target <slot>] [--spec-index <n> | --create-spec] [--active-spec <n>] [--force]] [--engine-dir <dir>] [--viz]",
        summary:
          "Daemon-free constrained Shared + WS1/WS2/WS3 passive tree router, offline PoB2 validator (rc=1 on failure), and atomic --apply committer. --spec accepts strict JSON (no unknown keys): single stage {title?,class?,ascendancy?,from?,shared?,ws1?,ws2?,ws3?,forbid?,wsCap?,autoPromoteBridges?,validate?} or batch {class?,ascendancy?,forbid?,wsCap?,autoPromoteBridges?,validate?,activeSpec?,stages:[...]}.",
      },
      {
        name: "weapon-set",
        usage:
          "[clear <1|2|3> [--apply] [--target main]] | [--target main] [--max-points <N>] [--level 90] [--metric CombinedDPS|TotalEHP|balanced] [--graph-file <json>]",
        summary:
          "Plan WS1/WS2/WS3 weapon-set split allocations (auto-detects 2-set 24-pt vs 3-set 30-pt caps) or clear a weapon set.",
      },
      {
        name: "jewel-radar",
        usage:
          "[--target main] [--families <csv>] [--radius large] [--include-timeless] [--full] [--trade [--realm intl|tw|cn] [--league <L>] [--budget <N>] [--currency exalted|chaos|divine]] [--viz]",
        summary:
          "Dynamic anti-1.0 Special Jewel Radar across runtime jewel sockets (#14) with optional --trade securable search (#21).",
      },
      {
        name: "view",
        usage:
          "[--last] [--diff] [--jewel <socketId>:<tier>]... [--nodes <csv>] [--class <name|id>] [--ascendancy <name>] [--html [path]] [--svg [path]] [--poe2db] [--open] [--lang en|zh-CN|zh-TW] [--target main]",
        summary:
          "Render passive tree visualizations from last_tree_scene.json or offline nodes/jewels: Layer 0 anchors, Tier 1 interactive HTML, Tier 2 focused SVG, and Tier 3 PoE2DB URL.",
      },
    ],
  },

  // what_if
  {
    group: "what_if",
    name: "what-if",
    summary:
      "Run CoW what-if mutations by domain (equip|tree|skill|config|set|apply); fails with exit 1 if an edit makes no change.",
    usage: "<equip|tree|skill|config|set|apply> [options]",
    subcommands: [
      {
        name: "equip",
        usage:
          "[--slot <S> (--item-text <T>|--item-file <F>|--clipboard)] [--unequip [S]] [--weapon-swap true|false] [--apply] [--full]",
        summary:
          "Test equipping/unequipping items (incl. WS1/WS2/WS3 slots) or toggling Weapon Set 2 in CoW.",
      },
      {
        name: "tree",
        usage:
          "[--tree-node <id>] [--remove [id[,id...]]] [--alloc-mode 0|1|2|3] [--isolated-node] [--attribute-node <id> --attribute str|dex|int] [--apply] [--full]",
        summary:
          "Test passive tree node add/remove, WS1/WS2/WS3 allocMode, or +5 attribute overrides.",
      },
      {
        name: "skill",
        usage:
          "[--main-socket-group <n>] [--main-active-skill <n>] [--gem-group <n> [--gem-index <n>] [--gem-level <n>] [--gem-quality <n>] [--gem-enabled true|false] [--set1 true|false] [--set2 true|false] [--set3 true|false]] [--apply] [--full]",
        summary:
          "Switch main skill group/active skill, test gem edits, or edit WS1/WS2/WS3 bindings (fails if the edit makes no change).",
      },
      {
        name: "config",
        usage:
          "[--level <n>] [--set key=val]... [--config-key <k> --config-value <v>] [--custom-mods <txt>] [--apply] [--full]",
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
          "(--spec <json|@file> | --spec-file <path> | --ops <json|@file> | --variants <json|@file>) [--apply|--commit] [--full]",
        summary: "Execute atomic multi-domain CoW mutation or variant batch.",
        examples: [
          `pob2 what-if apply --ops '[{"config":{"enemyDistance":1,"enemyLightningResist":0}}]'`,
          `pob2 what-if apply --ops '[{"tree":{"addNodes":[12345]}},{"skill":{"gemGroup":1,"gemIndex":2,"gemLevel":21}}]' --apply`,
          `pob2 what-if apply --ops '[{"equip":{"slot":"Ring 1","unequip":true}}]'`,
          "Supported --ops keys: config ({level, customMods, <configVar>}), equip ({slot, itemText, unequip, weaponSwap, modEdits}), tree ({treeNode, addNodes, removeNodes, treeAction, allocMode, attributeNode, attribute, replace}), skill ({gemGroup, gemIndex, gemLevel, gemQuality, gemEnabled, set1, set2, set3, mainSocketGroup, mainActiveSkill}).",
        ],
      },
    ],
  },

  // verify
  {
    group: "verify",
    name: "verify",
    summary:
      "Assert a predicted change (--expect up|down|flat) on an item, tree node, gem or config, with rollback proof.",
    usage: "<item|tree|gem|config> [options] --expect up|down|flat [--fail-on-mismatch] [--json]",
    subcommands: [
      {
        name: "item",
        usage: "--slot S (--text T | --file F | --clipboard) [--expect e]",
        summary: "Compare equipping an item against the current slot.",
      },
      {
        name: "tree",
        usage:
          "--node N [--deallocate] | --attribute-node N --attribute str|dex|int | --alloc-mode 0|1|2|3",
        summary: "Compare allocating or removing a passive node.",
      },
      {
        name: "gem",
        usage: "[--group G] [--gem-index I] (--gem-level L | --gem-quality Q | --gem-enabled b)",
        summary: "Compare a gem level, quality or enabled change.",
      },
      {
        name: "config",
        usage: "(--config-key K --config-value V | --custom-mods TEXT)",
        summary: "Compare a Config-tab or custom-mods change.",
      },
    ],
  },

  // ablate
  {
    group: "ablate",
    name: "ablate",
    summary:
      "Rank what the build loses without each passive node, gem, item or config switch (self vs path contribution is labelled).",
    usage:
      "[--kind all|node|gem|item|config] [--metric dps|ehp] [--top N] [--pairs K] [--max-singles N] [--pair-pool K] [--config key=val]... [--dry-run] [--target <slot>] [--json]",
  },

  // extreme
  {
    group: "extreme",
    name: "extreme",
    summary:
      "[Beta · xQc Mode] Native 7-phase CoW Pareto optimizer & 7-gate veto auditor (~1-2 min, read-only by default).",
    usage:
      "[source] [--clipboard] [--target <slot>] [--autonomous] [--profile <budget|balanced|endgame|boss|all>] [--budget-div <n>] [--overcap <n>] [--chaos-floor <n>] [--max-rounds <n>] [--max-seconds <n>] [--inject-allocates <slot:n1,n2>]... [--override-json <file|json>] [--allow-in-game-unverified] [--export-format <code|build|poe2db>]... [--apply] [--apply-tier <budget|balanced|endgame|boss>] [--realm <intl|tw|cn>] [--out-dir <path>] [--full] [--json]",
    helpNotice: [EXTREME_EXPERIMENTAL_WARNING_EN, EXTREME_EXPERIMENTAL_WARNING_ZH].join("\n"),
  },
];
