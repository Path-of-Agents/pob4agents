// SPDX-License-Identifier: GPL-3.0-only
import type { LazyCommandSpec } from "./command_specs_core.js";

export const ATLAS_COMMAND_SPECS: readonly LazyCommandSpec[] = [
  {
    group: "atlas",
    name: "atlas",
    summary:
      "PoE2 1.0 Atlas, Genesis & Masters 565-node inspector, 47-choice live-price ranker, and BFS/Steiner router.",
    usage: "<inspect|choices|route> [options]",
    subcommands: [
      {
        name: "inspect",
        usage:
          "<query-or-id-or-url> [--tree atlas|genesis|masters] [--atlas-allocated <ids|url>] [--lang zh-CN|zh-TW|en] [--limit 20]",
        summary:
          "Inspect Atlas/Genesis/Masters nodes by ID, EN/CN name, subtree, or decode & cap-check a poe2db Atlas/Genesis URL.",
      },
      {
        name: "choices",
        usage:
          "[--subtree all|main|breach|delirium|ritual|abyss|incursion|expedition] [--realm global|cn] [--league <name>] [--offline] [--proxy <url>] [--timeout <ms>] [--price <item>=<ex>]... [--div-rate <ex>] [--all] [--lang zh-CN|zh-TW|en]",
        summary:
          "Rank economic multi-choice (variantEffects) nodes with dual-realm live prices, negative-EV red cards, and explicit missing-quote disclosure.",
      },
      {
        name: "route",
        usage:
          "<targets...> [--tree atlas|genesis] [--from <ids-or-url>] [--atlas-allocated <ids|url>] [--budget <N>] [--lang zh-CN|zh-TW|en]",
        summary:
          "Solve shortest BFS/Steiner allocation path across Atlas or Genesis trees with cap checks and clickable poe2db share link.",
      },
    ],
  },
];
