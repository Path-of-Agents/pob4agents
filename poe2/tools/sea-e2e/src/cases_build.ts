// SPDX-License-Identifier: GPL-3.0-only
import { type E2eCase, GOLDEN, JSON_SHAPE, LAST_TREE_SCENE, TREE_V8_CACHE } from "./case_types.js";
import { BUILD_SUMMARY_JSON, TREE_GRAPH_JSON } from "./fixtures.js";

const GRAPH = { "cwd/graph.json": TREE_GRAPH_JSON } as const;
const SUMMARY = { "cwd/summary.json": BUILD_SUMMARY_JSON } as const;

// A Duelist layout the bundled 1.0 tree accepts: five shared points and two in weapon set 1.
const DUELIST = ["--class", "Duelist", "--ascendancy", "Master at Arms"] as const;
const DUELIST_SHARED = "97,34061,50986,52442,56910,59915";
const DUELIST_WS1 = "14926,50609";

/**
 * Build planners in the modes that need no loaded build: the tree optimisers on a graph file,
 * the router on the bundled tree, and the solvers that take a budget or a build summary.
 */
export const BUILD_CASES: readonly E2eCase[] = [
  // tree, on a graph file
  {
    id: "tree-steiner-graph-text",
    area: "tree",
    argv: ["tree", "steiner", "--graph-file", "graph.json", "--targets", "4"],
    seed: GRAPH,
    exit: 0,
    stdout: GOLDEN,
    writes: [LAST_TREE_SCENE],
  },
  {
    id: "tree-steiner-graph-json",
    area: "tree",
    argv: ["tree", "steiner", "--graph-file", "graph.json", "--targets", "4", "--json"],
    seed: GRAPH,
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, mode: "steiner", topologySource: "offline_graph_file", totalPoints: 1 },
    writes: [LAST_TREE_SCENE],
  },
  {
    id: "tree-rank-wheels-graph-json",
    area: "tree",
    argv: ["tree", "rank-wheels", "--graph-file", "graph.json", "--json"],
    seed: GRAPH,
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true },
  },
  {
    id: "tree-prune-graph-json",
    area: "tree",
    argv: ["tree", "prune", "--graph-file", "graph.json", "--json"],
    seed: GRAPH,
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true },
    writes: [LAST_TREE_SCENE],
  },
  {
    id: "tree-weapon-set-graph-json",
    area: "tree",
    argv: ["tree", "weapon-set", "--graph-file", "graph.json", "--json"],
    seed: GRAPH,
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true },
  },

  // tree route, on the bundled passive tree
  {
    id: "tree-route-json",
    area: "tree",
    argv: ["tree", "route", ...DUELIST, "--shared", "56910", "--ws1", "50609", "--json"],
    exit: 0,
    stdout: GOLDEN,
    // The ascendancy alone keeps two weapon sets; the next case allocates the notable that adds one.
    json: { ok: true, mode: "route", "points.ws1Points": 2, "points.weaponSetCount": 2 },
    writes: [TREE_V8_CACHE, LAST_TREE_SCENE],
  },
  {
    id: "tree-route-third-weapon-set-json",
    area: "tree",
    argv: ["tree", "route", ...DUELIST, "--shared", "56910,50042", "--ws1", "50609", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, mode: "route", "points.wsCap": 30, "points.weaponSetCount": 3 },
    writes: [TREE_V8_CACHE, LAST_TREE_SCENE],
  },
  {
    id: "tree-route-text",
    area: "tree",
    argv: ["tree", "route", "--class", "Witch", "--shared", "56910"],
    exit: 0,
    stdout: GOLDEN,
    writes: [TREE_V8_CACHE, LAST_TREE_SCENE],
  },
  {
    id: "tree-route-xml-snippet-json",
    area: "tree",
    argv: ["tree", "route", "--class", "Witch", "--shared", "56910", "--xml-snippet", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, mode: "route" },
    writes: [TREE_V8_CACHE, LAST_TREE_SCENE],
  },
  {
    id: "tree-route-validate-json",
    area: "tree",
    argv: [
      "tree",
      "route",
      ...DUELIST,
      "--shared",
      DUELIST_SHARED,
      "--ws1",
      DUELIST_WS1,
      "--validate",
      "--json",
    ],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, validatedOnly: true, "validation.valid": true },
    writes: [TREE_V8_CACHE, LAST_TREE_SCENE],
  },
  {
    // A layout that fails validation is refused; the validation report rides in `details`.
    id: "tree-route-validate-disconnected-json",
    area: "tree",
    argv: ["tree", "route", "--class", "Witch", "--shared", "56910", "--validate", "--json"],
    exit: 1,
    stdout: GOLDEN,
    json: {
      ok: false,
      code: "POE2-INVALID-ARGS",
      "details.validatedOnly": true,
      "details.validation.valid": false,
    },
    writes: [TREE_V8_CACHE],
  },
  {
    id: "tree-route-unknown-class-json",
    area: "tree",
    argv: ["tree", "route", "--class", "Nonesuch", "--shared", "56910", "--json"],
    exit: 1,
    stdout: GOLDEN,
    json: { ok: false, code: "POE2-INVALID-ARGS" },
    writes: [TREE_V8_CACHE],
  },

  // tree view, offline nodes + jewel overlay + Tier 3 PoE2DB URL
  {
    id: "tree-view-nodes-json",
    area: "tree",
    argv: [
      "tree",
      "view",
      ...DUELIST,
      "--nodes",
      "50986,59915,41210,56910",
      "--jewel",
      "58953:ring_large",
      "--poe2db",
      "--json",
    ],
    exit: 0,
    stdout: GOLDEN,
    json: {
      ok: true,
      mode: "view",
      className: "Duelist",
      jewelCount: 1,
      "poe2db.mode": "offline_tree_url",
      "poe2db.recommendLocalHtml": true,
    },
    writes: [TREE_V8_CACHE],
  },
  {
    id: "tree-view-nodes-text",
    area: "tree",
    argv: [
      "tree",
      "view",
      ...DUELIST,
      "--nodes",
      "50986,56910",
      "--jewel",
      "58953:ring_large",
      "--poe2db",
    ],
    exit: 0,
    stdout: GOLDEN,
    writes: [TREE_V8_CACHE],
  },

  // spirit and fix-gaps, from a budget or a build summary
  {
    id: "spirit-budget-json",
    area: "build",
    argv: ["spirit", "--budget", "100", "--json"],
    exit: 0,
    stdout: JSON_SHAPE,
    json: { ok: true, mode: "pack", targetSpirit: 100, applied: false },
  },
  {
    id: "spirit-budget-text",
    area: "build",
    argv: ["spirit", "--budget", "100"],
    exit: 0,
    stdout: GOLDEN,
  },
  {
    id: "fix-gaps-build-summary-json",
    area: "build",
    argv: ["fix-gaps", "--build-summary", "summary.json", "--json"],
    seed: SUMMARY,
    exit: 0,
    stdout: JSON_SHAPE,
    json: {
      ok: true,
      policy: "cap_plus_overcap_buffer_no_equalization",
      evalMode: "offline_summary",
      applied: false,
    },
  },
  {
    id: "fix-gaps-build-summary-text",
    area: "build",
    argv: ["fix-gaps", "--build-summary", "summary.json"],
    seed: SUMMARY,
    exit: 0,
    stdout: GOLDEN,
  },

  // extreme, help notice & invalid-argument refusal (daemon-free)
  {
    id: "extreme-help-text",
    area: "build",
    argv: ["help", "extreme"],
    exit: 0,
    stdout: GOLDEN,
  },
  {
    id: "extreme-invalid-profile-json",
    area: "build",
    argv: ["extreme", "--profile", "invalid_tier", "--json"],
    exit: 1,
    stdout: GOLDEN,
    json: { ok: false, code: "POE2-INVALID-ARGS" },
  },
];
