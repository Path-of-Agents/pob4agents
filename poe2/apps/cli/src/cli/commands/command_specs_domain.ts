// SPDX-License-Identifier: GPL-3.0-only
import type { LazyCommandSpec } from "./command_specs_core.js";

const COOKBOOK_BASE_URL = "https://cookbook.moulei.win";

export const DOMAIN_COMMAND_SPECS: readonly LazyCommandSpec[] = [
  // item
  {
    group: "item",
    name: "item",
    summary:
      "Inspect PoE2 items (--slot/--slots/--text/--file/--clipboard, #37 --ablate, auto tablet delegation) & unique ranking/catalog (item db).",
    usage: "<inspect|db> [options]",
    subcommands: [
      {
        name: "inspect",
        usage:
          "[SLOT] [--slot <S> | --slots <S1,S2,...> | --text <T> | --file <F> | --clipboard] [--ablate] [--price] [--target main]",
        summary:
          "Inspect single or multi-slot item affixes/legality, run #37 marginal affix ablation, or auto-delegate Map Device Tablets.",
      },
      {
        name: "db",
        usage:
          "[--slot <S>] [--search <query>] [--sort <stat>] [--limit 15] [--full] [--offline-catalog]",
        summary: "Rank PoE2 uniques against loaded build slot or search offline unique catalog.",
      },
    ],
  },

  // craft
  {
    group: "craft",
    name: "craft",
    summary:
      "PoE2 1.0+ crafting inspector, odds, MDP/SSP-v2 planner, Buy-vs-Craft (#23), playbook verifier, and emulator.",
    usage:
      "<inspect|odds|plan|plan-v2|next|next-v2|sweetspot|buy-vs-craft|for-slot|omens|base-price|verify-playbook|emulate> [options]",
    subcommands: [
      {
        name: "inspect",
        usage: "[--text <txt> | --file <path> | --clipboard | --base <Base> [--ilvl 82]]",
        summary:
          "Inspect trilingual item affixes, open slots, stale-base warnings, and 1.0+ legality.",
      },
      {
        name: "odds",
        usage:
          "--base <Base> [--ilvl 82] [--text <txt> | --file <path> | --clipboard] (--want <mod>... | --outcomes) [--exclude <mod>...] [--lever <L>] [--omen <O>...] [--quality 0..50] [--catalyst <tag>] [--realm intl|tw|cn] [--league <L>]",
        summary:
          "Compute single-step currency + omen hit probabilities or full ModFamily breakdown.",
      },
      {
        name: "plan",
        usage:
          "--base <Base> [--ilvl 82] --want <mod>... [--base-cost 2] [--buy-price <P>] [--compare-market]",
        summary: "Solve optimal Bellman MDP crafting route with P50/P80/P95 replay & Buy-vs-Craft.",
      },
      {
        name: "plan-v2",
        usage:
          "--base <Base> [--ilvl 82] (--want <mod>... | --flex <a|b>...) [--base-cost <ex>] [--buy-price <ex>] [--fractured-buyout <ex> [--fractured-target <mod>]] [--compare-market [--base-rarity normal|magic|any]] [--jackpot [--jackpot-resale <id>=<ex>]] [--compare-v1]",
        summary:
          "Standalone Hypergraph SSP v2 planner: bidirectional pruning, flexible goals, 2D ergonomic gates & multi-routes.",
      },
      {
        name: "next",
        usage:
          "(--text <txt> | --file <path> | --clipboard) --want <mod>... [--protect-existing] [--compare-market]",
        summary: "Evaluate optimal next step and stop-loss verdict on an in-progress item.",
      },
      {
        name: "next-v2",
        usage:
          "(--text <txt> | --file <path> | --clipboard) (--want <mod>... | --flex <a|b>...) [--base-cost <ex>] [--buy-price <ex>] [--fractured-buyout <ex> [--fractured-target <mod>]] [--compare-market [--base-rarity normal|magic|any]] [--jackpot [--jackpot-resale <id>=<ex>]] [--compare-v1]",
        summary:
          "Standalone Hypergraph SSP v2 next-step & multi-route stop-loss evaluator on an in-progress item.",
      },
      {
        name: "sweetspot",
        usage: "--base <Base> --want <mod>... [--lever <L>] [--omen <O>...] [--max-ilvl 84]",
        summary: "Find optimal legal-low-ilvl window blocking high-ilvl dilution mods.",
      },
      {
        name: "buy-vs-craft",
        usage: "--base <Base> [--ilvl 82] --want <mod>... [--realm intl|tw|cn] [--base-cost <ex>]",
        summary: "Deterministic Buy-vs-Craft comparison against securable Trade2 quotes (#23).",
      },
      {
        name: "for-slot",
        usage:
          "--slot <S> --budget <ex> (--base <B> --want <mod>... | --candidates <json|@file>) [--target main]",
        summary: "Rank candidate crafting bundles for an equipment slot under budget (#18 M3).",
      },
      {
        name: "omens",
        usage: "[--modelled-only]",
        summary: "List every crafting omen with modelled/unsupported status, reason and price.",
      },
      {
        name: "base-price",
        usage: "--base <Base> [--realm intl|tw|cn] --league <L>",
        summary:
          "Live securable price of a normal base; a status instead of a guess when unreadable.",
      },
      {
        name: "verify-playbook",
        usage:
          "(--file <playbook.json> | --text '<json>') [--sims 1000] [--seed 42] [--compare-v2]",
        summary:
          "Validate 1.0+ legality and Monte Carlo verify a custom JSON crafting flowchart with per-step cost attribution.",
      },
      {
        name: "emulate",
        usage:
          "<start|hover|apply|inspect> [--session <path>] [--base <B> [--ilvl 82] [--seed 42]] [--lever <L>] [--omen <O>...] [--want <mod>...] [--quality 0..50] [--catalyst <tag>] [--realm intl|tw|cn] [--league <L>]",
        summary:
          "Stateful offline crafting workbench: start, non-mutating hover (removal/whittling preview), apply, and inspect.",
      },
    ],
  },

  // rune_instill
  {
    group: "rune_instill",
    name: "rune",
    summary: "Rank, list, and inspect PoE2 1.0+ runes, soul cores, and idols (live or offline).",
    usage: "<rank|list|inspect> [options]",
    subcommands: [
      {
        name: "rank",
        usage:
          "[--type <ItemType>] [--slot <S>] [--metric CombinedDPS|TotalEHP|Spirit] [--budget <ex>] [--offline-heuristic]",
        summary: "Pareto-rank legal runes/soul cores/idols (live daemon CoW or offline heuristic).",
      },
      {
        name: "list",
        usage: "[--kind <kind>] [--search <q>] [--limit 50]",
        summary: "List PoE2 runes, soul cores, and idols from offline catalog.",
      },
      {
        name: "inspect",
        usage: "<name>",
        summary:
          "Inspect a specific rune, soul core, or idol (slots, reqLevel, isSocketBound, price).",
      },
    ],
  },
  {
    group: "rune_instill",
    name: "instill",
    summary: "Pareto-rank, lookup, and bridge 875 ordered PoE2 1.0+ amulet instillations.",
    usage: "<rank|lookup|bridge> [options]",
    subcommands: [
      {
        name: "rank",
        usage:
          "[--metric CombinedDPS|TotalEHP|balanced] [--budget <ex>] [--limit 15] [--ignore-corrupted] [--offline-heuristic]",
        summary:
          "Pareto-rank all unlocked amulet instillations in one live Lua batch (use --ignore-corrupted for hypothetical corrupted-amulet ranking).",
      },
      {
        name: "lookup",
        usage: "[<query>] [--emotions E1,E2,E3] [--limit 10]",
        summary:
          "Lookup ordered [Slot 1 -> Slot 2 -> Slot 3] instillation recipe and emotion cost.",
      },
      {
        name: "bridge",
        usage: "<emotion>",
        summary: "Bridge short/legacy Distilled/live 1.0+ Liquid Emotion names.",
      },
    ],
  },

  // rebalance
  {
    group: "rebalance",
    name: "fix-gaps",
    summary:
      "5-stage zero-buy PoE2 attribute & resistance cap+overcap gap solver (never equalizes resists).",
    usage:
      "[--build <xml|json>] [--build-summary <path|json>] [--target <slot>] [--overcap 20] [--chaos-target 75] [--apply]",
  },
  {
    group: "rebalance",
    name: "spirit",
    summary:
      "Read-only Spirit planner for a loaded slot, an offline --budget, or a --build-summary.",
    usage:
      "[--budget <N>] [--build-summary <path|json>] [--target <slot>] [--metric CombinedDPS|TotalEHP] [--full-repack]",
  },

  // tablet
  {
    group: "tablet",
    name: "tablet",
    summary:
      "Map Device Tablet tri-realm planner, Ctrl+C inspector, and <=50-char regex compressor.",
    usage: "<plan|inspect|regex> [options]",
    subcommands: [
      {
        name: "plan",
        usage:
          "--strategy <S> [--realm intl|tw|cn] [--slots 1..6] [--waystone-mods N] [--budget starter|mid|endgame] [--build-summary <path|json> | --build <file> | --target <slot>] [--unique <name>] [--unique-map] [--tower] [--min-uses N]",
        summary:
          "Plan PoE2 1.0 tablet slots, endgame strategy notes, build conflict hints, and securable Trade2 links.",
      },
      {
        name: "inspect",
        usage: "(--text <txt> | --file <path> | --clipboard) [--realm intl|tw|cn] [--price]",
        summary:
          "Parse EN/TW/CN tablet Ctrl+C text, reverse-roll audit, optional L1 pricing, and R-10 disclosure.",
      },
      {
        name: "regex",
        usage:
          "--strategy <S> [--realm intl|tw|cn] [--preset strategy|full_charge|safe_exclude] [--bench-iterations N]",
        summary: "Compile <=50-rune decoy-safe tablet regex for in-game stash search.",
      },
    ],
  },

  // regex_relic
  {
    group: "regex_relic",
    name: "regex",
    summary: "Tri-realm <=50-rune regex compressor for Waystone rolling and starter vendor checks.",
    usage: "<waystone|starter> [options]",
    subcommands: [
      {
        name: "waystone",
        usage:
          "[--list|--list-bricks] [--avoid <b1,b2,...>] [--min-quant N] [--min-pack N] [--realm intl|tw|cn] [--bench-iterations N]",
        summary:
          "List brick keys or compile <=50-rune decoy-safe Waystone filter with exact gteIntRegex(N).",
      },
      {
        name: "starter",
        usage:
          "[--want <k1,k2,...>] [--max-level N] [--currency exalted|chaos|divine] [--realm intl|tw|cn]",
        summary: "Compile <=50-rune campaign vendor regex.",
      },
    ],
  },
  {
    group: "regex_relic",
    name: "relic",
    summary:
      "Tri-realm securable Trade2 links for Sekhema relics; with --pool, a 2D exact-cover board plan for your own relics.",
    usage:
      "plan [--pool <path> [--bench-iterations N]] [--realm intl|tw|cn] [--league <L>] [--shape <S>] [--stat <filter>]... [--budget <N>] [--currency exalted|chaos|divine]",
    subcommands: [
      {
        name: "plan",
        usage:
          "[--pool <path> [--bench-iterations N]] [--realm intl|tw|cn] [--league <L>] [--shape <S>] [--stat <filter>]... [--budget <N>] [--currency exalted|chaos|divine]",
        summary:
          "Emit a tri-realm securable sanctum.relic Trade2 shortlink; with --pool, also solve the board packing for those relics.",
      },
    ],
  },

  // trade
  {
    group: "trade",
    name: "trade",
    summary:
      "PoE2 Instant Buyout (securable-locked) Trade2 suite: stats, link, shopping-list, appraise, search, price, recommend.",
    usage: "<stats|link|shopping-list|appraise|search|price|recommend> [options]",
    subcommands: [
      {
        name: "stats",
        usage:
          "<query> [--realm intl|tw|cn] [--type explicit|implicit|enchant|...] [--compound-only] [--all-types] [--limit 20] [--meta-dir <dir>]",
        summary:
          "Search Trade2 stat IDs (scalar, stat|option compound IDs, and value.option entries).",
      },
      {
        name: "link",
        usage:
          "(--slot <S> | --category <C> | --type <B> | --name <U> | --query <json|@file> | --stat <phrase|id> | --stat-filter <spec>) [--stat <phrase|id>]... [--stat-filter <spec>]... [--stat-group and|count|not] [--stat-min-match N] [--no-slot-mods] [--realm intl|tw|cn] [--league <L>] [--budget <N>] [--currency any|exalted|chaos|divine]",
        summary: "Generate Instant Buyout (securable) Trade2 weighted or slot shortlink.",
      },
      {
        name: "shopping-list",
        usage:
          "[--realm intl|tw|cn] [--league <L>] [--currency exalted|chaos|divine] [--max-level N] [--build-file <json>]",
        summary:
          "Zero-quota L0 build shopping list with stripped runes/emotions (0 Search API calls).",
      },
      {
        name: "appraise",
        usage:
          "[--realm intl|tw|cn] [--league <L>] [--currency exalted|chaos|divine] [--build-file <json>]",
        summary: "Zero-quota L0 build cost appraisal (consumables + uniques + rare links).",
      },
      {
        name: "search",
        usage:
          "(--query <json|@file> | --category <C> | --type <B> | --name <U> | --slot <S> | --stat <phrase|id> | --stat-filter <spec>) [--stat <phrase|id>]... [--stat-filter <spec>]... [--stat-group and|count|not] [--stat-min-match N] [--no-slot-mods] [--realm intl|tw|cn] [--budget <N>] [--currency any|exalted|chaos|divine] [--target <slot>] [--top 10|--fetch 10]",
        summary:
          "Dual-mode Auth/Guest L1 securable Trade2 search with EN/CN stat-name resolution and graceful L0 degradation.",
        examples: [
          'pob2 trade search --category accessory.ring --stat-filter "explicit.stat_3299347043<=80"  # upper-bound (<=) filter',
          'pob2 trade search --type "Gold Ring" --stat-filter "explicit.stat_3299347043"            # bare-flag presence filter (no bound)',
          'pob2 trade search --category armour.boots --stat-group count --stat-min-match 2 --stat-filter "explicit.stat_3299347043>=60" --stat-filter "explicit.stat_2250533757>=25"',
        ],
      },
      {
        name: "price",
        usage:
          "(--text <T> | --file <F> | --clipboard | --query <json> | --type <B>) [--realm intl|tw|cn]",
        summary: "Single-item L1 securable pricing (1 Search + 1 Fetch <= 10 listings).",
      },
      {
        name: "recommend",
        usage:
          "--slot <S> [--realm intl|tw|cn] [--budget <N>] [--currency any|exalted|chaos|divine] [--fetch 20] [--limit 5] [--target main]",
        summary: "Recommend PoB2-evaluated Instant Buyout upgrades for an equipped slot.",
      },
    ],
  },

  // ground_data
  {
    group: "ground_data",
    name: "ground",
    summary:
      "Fast (<15ms, daemon-free) PoE2 mechanics grounding (single or `-q`/`--query` batch), formulas, trap checks, and `--verify` self-check.",
    usage:
      "[<query...>] [-q|--query <term>]... [--verbose] [--verify [--strict]] [--category <cat>] [--limit 5] [--patch <ver>] [--engine-dir <dir>]",
  },
  {
    group: "ground_data",
    name: "data",
    summary:
      "Offline PoE2 encyclopedia (#40 & #20 619 Spectres/Beasts, --queries batch & subcommand -q): gem, unique, mod, base, rune, companion, translate, tree, supports.",
    usage:
      "<gem|unique|mod|base|rune|companion|translate|tree|supports> [<query...> | -q <term>...] | --queries <json|@file|-> [--realm intl|tw|cn] [--limit 20] [--full]",
    examples: ['pob2 data --queries \'[{"domain":"gem","query":"Spark","realm":"cn"}]\' --json'],
    subcommands: [
      {
        name: "gem",
        usage: "[<query> | -q <term>...] [--limit 20] [--full] [--include-unobtainable]",
        summary: "Search PoE2 active & support gems (filters 1.0 unobtainable gems by default).",
      },
      {
        name: "unique",
        usage: "[<query> | -q <term>...] [--realm intl|tw|cn] [--limit 20] [--full]",
        summary: "Search PoE2 unique items & tablet uniques.",
      },
      {
        name: "mod",
        usage: "[<query> | -q <term>...] [--limit 20] [--full]",
        summary: "Search PoE2 crafting mod pool summaries.",
      },
      {
        name: "base",
        usage: "[<query> | -q <term>...] [--realm intl|tw|cn] [--limit 20] [--full]",
        summary: "Search PoE2 item/tablet/relic bases (with stale-base warnings).",
      },
      {
        name: "rune",
        usage: "[<query> | -q <term>...] [--limit 20] [--full]",
        summary: "Search PoE2 runes, soul cores, and idols.",
      },
      {
        name: "companion",
        usage: "[<query> | -q <term>...] [--tameable] [--max-spirit <N>] [--limit 20] [--full]",
        summary: "Query 619 PoE2 Spectres & Tame Beasts (#20, R-05 factual).",
      },
      {
        name: "translate",
        usage:
          "[<term>] [-q|--query <term>]... [--domain gem|unique|base|passive|currency|omen|rune|keyword|affinity|stat] [--realm intl|tw|cn] [--limit 20] [--include-unobtainable] [--export [--include-stats]]",
        summary:
          "Tri-realm EN/TW/CN term translator across 9 entity domains + stat, batch `-q`, disambiguation, NO_CN sentinel, and `--export --json`.",
      },
      {
        name: "tree",
        usage:
          "[<query> | -q <term>...] [--id <id1,id2,...> [--neighbors]] [--class <name>] [--limit 20] [--full]",
        summary:
          "Search passive tree notables/classes/sockets (incl. switchable variants) or look up exact node IDs (<15ms).",
      },
      {
        name: "supports",
        usage:
          '"<skill>" | -q "<skill>"... [--part <p>|--only-part <p>|--all-parts] [--exclude-part <p>] [--require-type <T>|--only-require <T>] [--lineage|--no-lineage] [--tier <n>] [--family <f>] [--with-supports "<a,b>"] [--limit 20] [--full] | --by "<support>" [--skill "<skill>"] [--limit 20] [--full]',
        summary:
          "Offline sub-skill support matcher (--part includes all-part supports; --only-part is exclusive to that part; bounded addSkillTypes fixed-point).",
      },
    ],
  },

  // knowledge
  {
    group: "knowledge",
    name: "knowledge",
    summary:
      "Inspect the bundled PoE2 fact knowledge and the locally learned memory (status, audit, show, remember, promote, forget).",
    usage: "<status|audit|show|remember|promote|forget> [options] [--json]",
    subcommands: [
      {
        name: "status",
        usage: "[--patch <p>] [--tree <t>] [--json]",
        summary: "Fact coverage by trust tier and memory health.",
      },
      {
        name: "audit",
        usage: "[--strict] [--patch <p>] [--tree <t>] [--json]",
        summary: "List provenance gaps, stale memory and unbacked claims.",
      },
      {
        name: "show",
        usage: "<topic|slug|id> [--json]",
        summary: "Show fact cards and memory for a topic.",
      },
      {
        name: "remember",
        usage: "--topic T --text S (--command C | --url U | --doc D) [--quoted-text Q] [--json]",
        summary: "Append an unverified memory entry.",
      },
      {
        name: "promote",
        usage: "<id> --evidence <json|@file> [--json]",
        summary: "Promote an entry to verified with engine evidence.",
      },
      { name: "forget", usage: "<id> [--json]", summary: "Delete one memory entry." },
    ],
  },

  // cookbook
  {
    group: "cookbook",
    name: "cookbook",
    summary: `Validate a PoE2 empirical mechanics submission (v2) locally and generate a pre-filled confirmation URL (default site: ${COOKBOOK_BASE_URL}).`,
    usage:
      "draft (--draft @<file>|- | --input @<file>|- | --json @<file>|- | --category <c> ...) [--json]",
    subcommands: [
      {
        name: "draft",
        usage:
          "(--draft @<file>|- | --input @<file>|- | --json @<file>|- | --category <c> --entity-kind <k> --entity-name-en <en> --entity-name-zh <zh> --trigger-skill <s> --trigger-item <i> --trigger-passive <p> --trigger-all-of <clause> --trigger-condition <c> --game-patch <ver> --severity <gate|advisory> [--gate-question-zh <q>] --pob-behavior <p> --actual-behavior <a> --summary-zh <zh> [--summary-en <en>] --evidence-type <t> --repro-steps <r> [--evidence-url <https>] [--contributor <name>])",
        summary: `Validate a v2 Cookbook draft locally and emit a prefill confirmation link (default: ${COOKBOOK_BASE_URL}).`,
      },
    ],
  },
];
