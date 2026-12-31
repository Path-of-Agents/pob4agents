// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue } from "@pob4agents/core";
import { ENTWINED_REALITIES_NODE_ID } from "@pob4agents/game-data";
import {
  findDisconnectedPassiveNodes,
  isValidEngineDir,
  locatePoe2Assets,
  parseTreeGraphFromLua,
} from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

function resolveLiveEngineDir(): string {
  const envCandidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  const defaultCandidates: string[] = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      defaultCandidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    defaultCandidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME?.trim() ?? "";
    if (xdgData.length > 0) {
      defaultCandidates.push(path.join(xdgData, APP_DIR_NAME, "engine"));
    }
    defaultCandidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of [...envCandidates, ...defaultCandidates]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

const DRUID_TO_MOM_PATH = [
  61525, 13855, 64370, 53396, 10156, 59795, 3041, 19240, 46358, 30979, 44733, 1433, 31238, 45918,
] as const;
const ORACLE_ENTWINED_PATH = [42761, 11335, 5571, 47190, ENTWINED_REALITIES_NODE_ID] as const;
const NODE_IN_VERY_LARGE_REGEN = 34248;
const NODE_OUTSIDE_VERY_LARGE_PRE_1_0 = 38596;

const SHIELD_HARNESS_CASES_EFD_LUA = `
-- Case E: Pre-0.28.0 engine on 1_0 with Medium radius (radiusIndex = 2) -> retired=false, explicit upgrade warning
local mock_tree_med_10 = {
  treeVersion = "1_0",
  nodes = {
    [32905] = {
      id = 32905, stringId = "AscendancyDruid1Notable1", name = "Entwined Realities", ascendancyName = "Oracle", connectedToStart = true,
      sd = { MEDIUM },
      modList = { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 2, to = { "Notable", "Normal" } } } },
    },
  },
}
local mock_spec_med_10 = {
  treeVersion = "1_0",
  tree = mock_tree_med_10,
  nodes = mock_tree_med_10.nodes,
  allocNodes = { [32905] = mock_tree_med_10.nodes[32905] },
}
local shield_e = ER.create(function() return { BuildAllDependsAndPaths = function() end } end, { get_build = function() return { spec = mock_spec_med_10 } end })
shield_e.ensure_hooks()
local diag_e = shield_e.get_diagnostics()
local warns_e = shield_e.get_warnings()

-- Case F: 1_0 spec where #32905 radius cannot be read (modList empty / missing) -> retired=false, explicit warning
local mock_tree_unreadable = {
  treeVersion = "1_0",
  nodes = {
    [32905] = {
      id = 32905, stringId = "AscendancyDruid1Notable1", name = "Entwined Realities", ascendancyName = "Oracle", connectedToStart = true,
      sd = {},
      modList = {},
    },
  },
}
local mock_spec_unreadable = {
  treeVersion = "1_0",
  tree = mock_tree_unreadable,
  nodes = mock_tree_unreadable.nodes,
  allocNodes = { [32905] = mock_tree_unreadable.nodes[32905] },
}
local shield_f = ER.create(function() return { BuildAllDependsAndPaths = function() end } end, { get_build = function() return { spec = mock_spec_unreadable } end })
shield_f.ensure_hooks()
local diag_f = shield_f.get_diagnostics()
local warns_f = shield_f.get_warnings()

-- Case D: Env-disabled on 1_0 -> keeps upstream=4, effective=4, overrideActive=false, zero pruning, zero warnings
env_override["POB2_DISABLE_ENTWINED_REALITIES_SHIELD"] = "1"
local disabled_vl_deallocs = 0
local orphan_d = { id = 99931, type = "Normal", connectedToStart = false, intuitiveLeapLikesAffecting = {} }
local mock_spec_d = {
  treeVersion = "1_0",
  tree = mock_tree_vl,
  nodes = mock_tree_vl.nodes,
  allocNodes = { [32905] = mock_tree_vl.nodes[32905], [99931] = orphan_d },
  DeallocSingleNode = function(self, nd) disabled_vl_deallocs = disabled_vl_deallocs + 1; self.allocNodes[nd.id] = nil end,
}
local current_build_d = { spec = mock_spec_d }
local mock_spec_cls_d = { BuildAllDependsAndPaths = function() end }
local shield_d = ER.create(function() return mock_spec_cls_d end, { get_build = function() return current_build_d end })
shield_d.ensure_hooks()
mock_spec_cls_d.BuildAllDependsAndPaths(mock_spec_d)
local diag_d = shield_d.get_diagnostics()
local warns_d = shield_d.get_warnings()

io.stdout:write(dkjson.encode({
  caseA = {
    overrideActive = diag_a.overrideActive,
    overrideSnake = diag_a.entwined_realities_override_active,
    retired = diag_a.retired,
    orphanPruneGuardActive = diag_a.orphanPruneGuardActive,
    unallocKeystoneOrphansPruned = diag_a.unallocKeystoneOrphansPruned,
    reason = diag_a.reason,
    warningCount = #warns_a,
    diagWarning = diag_a.warning,
    modCount = #mock_tree_vl.nodes[32905].modList,
    radiusIndex = mock_tree_vl.nodes[32905].modList[1].value.radiusIndex,
    retiredDeallocs = retired_deallocs,
    orphanKept = mock_spec_a.allocNodes[99901] ~= nil,
  },
  caseB = {
    overrideActive = diag_b.overrideActive,
    retired = diag_b.retired,
    upstreamRadius = diag_b.upstreamRadiusIndex,
    effectiveRadius = diag_b.effectiveRadiusIndex,
    globalMedOuter = _G.data.jewelRadius[2].outer,
    cascadeDeallocs = cascade_deallocs,
    buildCallsBeforeFirst = build_calls_before_first,
    orphan1Pruned = mock_spec_b.allocNodes[99911] == nil,
    orphan2Pruned = mock_spec_b.allocNodes[99912] == nil,
  },
  caseC = {
    overrideActive = diag_05.overrideActive,
    retired = diag_05.retired,
    orphanPruneGuardActive = diag_05.orphanPruneGuardActive,
    reason = diag_05.reason,
    warningCount = #warns_05,
    node05Radius = mock_tree_05.nodes[32905].modList[1].value.radiusIndex,
    deallocs05 = deallocs_05,
    orphanKept = mock_spec_05.allocNodes[99915] ~= nil,
  },
  caseD = {
    overrideActive = diag_d.overrideActive,
    retired = diag_d.retired,
    orphanPruneGuardActive = diag_d.orphanPruneGuardActive,
    reason = diag_d.reason,
    warningCount = #warns_d,
    upstreamRadius = diag_d.upstreamRadiusIndex,
    effectiveRadius = diag_d.effectiveRadiusIndex,
    nodeRadius = mock_tree_vl.nodes[32905].modList[1].value.radiusIndex,
    disabledVlDeallocs = disabled_vl_deallocs,
    orphanKept = mock_spec_d.allocNodes[99931] ~= nil,
  },
  caseE = {
    overrideActive = diag_e.overrideActive,
    retired = diag_e.retired,
    reason = diag_e.reason,
    upstreamRadius = diag_e.upstreamRadiusIndex,
    effectiveRadius = diag_e.effectiveRadiusIndex,
    diagWarning = diag_e.warning,
    warningCount = #warns_e,
    warningCode = warns_e[1] and warns_e[1].code or nil,
    warningMessage = warns_e[1] and warns_e[1].message or nil,
  },
  caseF = {
    overrideActive = diag_f.overrideActive,
    retired = diag_f.retired,
    reason = diag_f.reason,
    upstreamRadius = diag_f.upstreamRadiusIndex,
    effectiveRadius = diag_f.effectiveRadiusIndex,
    diagWarning = diag_f.warning,
    warningCount = #warns_f,
    warningCode = warns_f[1] and warns_f[1].code or nil,
    warningMessage = warns_f[1] and warns_f[1].message or nil,
  },
}), "\\n")
io.stdout:flush()
`;

function buildShieldHarnessLua(luaDir: string): string {
  return `
local ER = dofile(${JSON.stringify(`${luaDir}/poe2_entwined_realities_shield.lua`)})
local MEDIUM = "Non-Keystone Passive Skills in Medium Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree"
local VERY_LARGE = "Non-Keystone Passive Skills in Very Large Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree"

local env_override = {}
local orig_getenv = os.getenv
os.getenv = function(k)
  if env_override[k] ~= nil then return env_override[k] end
  return orig_getenv(k)
end

-- Case A: Upstream 1_0 native Very Large (radiusIndex = 4) -> retired=true, zero warnings,
-- decoupled unallocated-keystone orphan guard remains active and prunes orphan_a
_G.data = { jewelRadius = { { outer = 1000 }, { outer = 1150 }, { outer = 1300 }, { outer = 1500 } } }
local mock_tree_vl = {
  treeVersion = "1_0",
  nodes = {
    [32905] = {
      id = 32905, stringId = "AscendancyDruid1Notable1", name = "Entwined Realities", ascendancyName = "Oracle", connectedToStart = true,
      sd = { VERY_LARGE },
      modList = { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 4, to = { "Notable", "Normal" } } } },
    },
  },
}
local retired_deallocs = 0
local mock_spec_cls_a = { BuildAllDependsAndPaths = function() end }
local orphan_a = { id = 99901, type = "Normal", connectedToStart = false, intuitiveLeapLikesAffecting = {} }
local mock_spec_a = {
  treeVersion = "1_0",
  tree = mock_tree_vl,
  nodes = mock_tree_vl.nodes,
  allocNodes = { [32905] = mock_tree_vl.nodes[32905], [99901] = orphan_a },
  DeallocSingleNode = function(self, nd) retired_deallocs = retired_deallocs + 1; self.allocNodes[nd.id] = nil end,
}
local mock_build_a = { spec = mock_spec_a }
local shield_a = ER.create(function() return mock_spec_cls_a end, { get_build = function() return mock_build_a end })
shield_a.ensure_hooks()
mock_spec_cls_a.BuildAllDependsAndPaths(mock_spec_a)
local diag_a = shield_a.get_diagnostics()
local warns_a = shield_a.get_warnings()

-- Case B: Cascading multi-pass orphan convergence on 1_0 without mutating modList or global jewelRadius
local cascade_deallocs = 0
local build_calls_b = 0
local orphan_b1 = { id = 99911, type = "Normal", connectedToStart = false, intuitiveLeapLikesAffecting = {} }
local orphan_b2 = { id = 99912, type = "Normal", connectedToStart = true, intuitiveLeapLikesAffecting = {} }
local mock_spec_cls_b = {
  BuildAllDependsAndPaths = function(self)
    build_calls_b = build_calls_b + 1
    if self.allocNodes[99911] == nil and self.allocNodes[99912] ~= nil then
      self.allocNodes[99912].connectedToStart = false
    end
  end,
}
local mock_spec_b = {
  treeVersion = "1_0",
  tree = mock_tree_vl,
  nodes = mock_tree_vl.nodes,
  allocNodes = { [32905] = mock_tree_vl.nodes[32905], [99911] = orphan_b1, [99912] = orphan_b2 },
  DeallocSingleNode = function(self, nd) cascade_deallocs = cascade_deallocs + 1; self.allocNodes[nd.id] = nil end,
}
local current_build = { spec = mock_spec_b }
local shield_b = ER.create(function() return mock_spec_cls_b end, { get_build = function() return current_build end })
shield_b.ensure_hooks()
local build_calls_before_first = build_calls_b
mock_spec_cls_b.BuildAllDependsAndPaths(mock_spec_b)
local diag_b = shield_b.get_diagnostics()

-- Case C: Switch active spec to 0_5 on SAME shield -> non-1_0 isolated, zero orphan pruning, zero warnings
local mock_tree_05 = {
  treeVersion = "0_5",
  nodes = {
    [32905] = {
      id = 32905, stringId = "AscendancyDruid1Notable1", name = "Entwined Realities", ascendancyName = "Oracle", connectedToStart = true,
      sd = { MEDIUM },
      modList = { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 2, to = { "Notable", "Normal" } } } },
    },
  },
}
local deallocs_05 = 0
local orphan_c = { id = 99915, type = "Normal", connectedToStart = false, intuitiveLeapLikesAffecting = {} }
local mock_spec_05 = {
  treeVersion = "0_5",
  tree = mock_tree_05,
  nodes = mock_tree_05.nodes,
  allocNodes = { [32905] = mock_tree_05.nodes[32905], [99915] = orphan_c },
  DeallocSingleNode = function(self, nd) deallocs_05 = deallocs_05 + 1; self.allocNodes[nd.id] = nil end,
}
current_build.spec = mock_spec_05
mock_spec_cls_b.BuildAllDependsAndPaths(mock_spec_05)
local diag_05 = shield_b.get_diagnostics()
local warns_05 = shield_b.get_warnings()
${SHIELD_HARNESS_CASES_EFD_LUA}`;
}

describe("Entwined Realities LuaJIT orphan-prune guard harness and 4-quadrant parity", () => {
  it("verifies decoupled orphan pruning, <0.28.0 Medium and unreadable radius warnings, non-1_0 isolation, and env opt-out", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-entwined-retire-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const res = runLuajitHarness(
        LIVE_ENGINE_DIR,
        runtimeDir,
        "entwined-retire",
        buildShieldHarnessLua(luaDir),
      );
      const caseA = ownValue(res, "caseA");
      const caseB = ownValue(res, "caseB");
      const caseC = ownValue(res, "caseC");
      const caseD = ownValue(res, "caseD");
      const caseE = ownValue(res, "caseE");
      const caseF = ownValue(res, "caseF");
      assert.ok(isRecord(caseA));
      assert.ok(isRecord(caseB));
      assert.ok(isRecord(caseC));
      assert.ok(isRecord(caseD));
      assert.ok(isRecord(caseE));
      assert.ok(isRecord(caseF));

      // Case A: radius override retired on 1_0 native Very Large (4), zero warnings, orphan guard prunes orphan_a
      assert.equal(ownValue(caseA, "overrideActive"), false);
      assert.equal(ownValue(caseA, "overrideSnake"), false);
      assert.equal(ownValue(caseA, "retired"), true);
      assert.equal(ownValue(caseA, "orphanPruneGuardActive"), true);
      assert.equal(ownValue(caseA, "unallocKeystoneOrphansPruned"), 1);
      assert.equal(ownValue(caseA, "reason"), "upstream_very_large");
      assert.equal(ownValue(caseA, "warningCount"), 0);
      assert.equal(ownValue(caseA, "diagWarning"), undefined);
      assert.equal(ownValue(caseA, "modCount"), 1);
      assert.equal(ownValue(caseA, "radiusIndex"), 4);
      assert.equal(ownValue(caseA, "retiredDeallocs"), 1);
      assert.equal(ownValue(caseA, "orphanKept"), false);

      // Case B: cascading multi-pass orphan convergence without mutating global jewelRadius
      assert.equal(ownValue(caseB, "overrideActive"), false);
      assert.equal(ownValue(caseB, "retired"), true);
      assert.equal(ownValue(caseB, "upstreamRadius"), 4);
      assert.equal(ownValue(caseB, "effectiveRadius"), 4);
      assert.equal(ownValue(caseB, "globalMedOuter"), 1150);
      assert.equal(ownValue(caseB, "buildCallsBeforeFirst"), 0);
      assert.equal(ownValue(caseB, "cascadeDeallocs"), 2);
      assert.equal(ownValue(caseB, "orphan1Pruned"), true);
      assert.equal(ownValue(caseB, "orphan2Pruned"), true);

      // Case C: 0_5 isolated alongside 1_0 (zero orphan pruning, zero warnings)
      assert.equal(ownValue(caseC, "overrideActive"), false);
      assert.equal(ownValue(caseC, "retired"), false);
      assert.equal(ownValue(caseC, "orphanPruneGuardActive"), false);
      assert.equal(ownValue(caseC, "reason"), "non_1_0_tree_version");
      assert.equal(ownValue(caseC, "warningCount"), 0);
      assert.equal(ownValue(caseC, "node05Radius"), 2);
      assert.equal(ownValue(caseC, "deallocs05"), 0);
      assert.equal(ownValue(caseC, "orphanKept"), true);

      // Case D: env disabled + upstream native Very Large -> keeps upstream=4, effective=4, zero pruning, zero warnings
      assert.equal(ownValue(caseD, "overrideActive"), false);
      assert.equal(ownValue(caseD, "retired"), false);
      assert.equal(ownValue(caseD, "orphanPruneGuardActive"), false);
      assert.equal(ownValue(caseD, "reason"), "env_disabled");
      assert.equal(ownValue(caseD, "warningCount"), 0);
      assert.equal(ownValue(caseD, "upstreamRadius"), 4);
      assert.equal(ownValue(caseD, "effectiveRadius"), 4);
      assert.equal(ownValue(caseD, "nodeRadius"), 4);
      assert.equal(ownValue(caseD, "disabledVlDeallocs"), 0);
      assert.equal(ownValue(caseD, "orphanKept"), true);

      // Case E: Medium radius (radiusIndex = 2) on 1_0 (<0.28.0 engine) -> NEVER retired, explicit upgrade warning
      assert.equal(ownValue(caseE, "overrideActive"), false);
      assert.equal(ownValue(caseE, "retired"), false);
      assert.equal(ownValue(caseE, "reason"), "upstream_below_very_large");
      assert.notEqual(ownValue(caseE, "reason"), "upstream_very_large");
      assert.equal(ownValue(caseE, "upstreamRadius"), 2);
      assert.equal(ownValue(caseE, "effectiveRadius"), 2);
      assert.equal(ownValue(caseE, "warningCount"), 1);
      assert.equal(ownValue(caseE, "warningCode"), "entwined_realities_radius_below_very_large");
      const warnMsgE = ownValue(caseE, "warningMessage");
      assert.ok(typeof warnMsgE === "string" && warnMsgE.includes("pob2 update"));
      assert.equal(ownValue(caseE, "diagWarning"), warnMsgE);

      // Case F: Unreadable / missing radius (nil) on 1_0 -> NEVER retired, explicit upgrade warning
      assert.equal(ownValue(caseF, "overrideActive"), false);
      assert.equal(ownValue(caseF, "retired"), false);
      assert.equal(ownValue(caseF, "reason"), "upstream_radius_unreadable");
      assert.notEqual(ownValue(caseF, "reason"), "upstream_very_large");
      assert.equal(ownValue(caseF, "upstreamRadius"), undefined);
      assert.equal(ownValue(caseF, "effectiveRadius"), undefined);
      assert.equal(ownValue(caseF, "warningCount"), 1);
      assert.equal(ownValue(caseF, "warningCode"), "entwined_realities_radius_unreadable");
      const warnMsgF = ownValue(caseF, "warningMessage");
      assert.ok(typeof warnMsgF === "string" && warnMsgF.includes("pob2 update"));
      assert.equal(ownValue(caseF, "diagWarning"), warnMsgF);

      // 4-quadrant parseTreeGraphFromLua parity using real 1_0 tree.lua (synthesizes both Medium & Very Large)
      const tree10Path = path.join(LIVE_ENGINE_DIR, "PoE2", "TreeData", "1_0", "tree.lua");
      const rawTree10 = fs.readFileSync(tree10Path, "utf8");
      const MED_STAT =
        "Non-Keystone Passive Skills in Medium Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree";
      const VL_STAT =
        "Non-Keystone Passive Skills in Very Large Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree";
      const hasMed = rawTree10.includes(MED_STAT);
      const hasVl = rawTree10.includes(VL_STAT);
      assert.ok(
        hasMed || hasVl,
        "1_0 tree.lua must contain Medium or Very Large Entwined Realities stat",
      );
      const medLua = hasMed ? rawTree10 : rawTree10.replace(VL_STAT, MED_STAT);
      const vlLua = hasVl ? rawTree10 : rawTree10.replace(MED_STAT, VL_STAT);
      assert.notEqual(vlLua, medLua);
      const baseNodes = [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH];
      const probeNodes = [
        ...baseNodes,
        27674,
        NODE_IN_VERY_LARGE_REGEN,
        NODE_OUTSIDE_VERY_LARGE_PRE_1_0,
      ];
      const checkOpts = { className: "Druid", classId: 11, ascendClassName: "Oracle" } as const;

      const gVlDisabled = parseTreeGraphFromLua(vlLua, {
        treeVersion: "1_0",
        previewDisabled: true,
      });
      assert.deepEqual(
        findDisconnectedPassiveNodes(probeNodes, gVlDisabled, checkOpts).droppedNodeIds,
        [NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
        "native Very Large + disabled must still keep d=971 & d=1243 and drop d=1306",
      );
      const gVlEnabled = parseTreeGraphFromLua(vlLua, {
        treeVersion: "1_0",
        previewDisabled: false,
      });
      assert.deepEqual(
        findDisconnectedPassiveNodes(probeNodes, gVlEnabled, checkOpts).droppedNodeIds,
        [NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
      );
      const gMedDisabled = parseTreeGraphFromLua(medLua, {
        treeVersion: "1_0",
        previewDisabled: true,
      });
      assert.deepEqual(
        findDisconnectedPassiveNodes(probeNodes, gMedDisabled, checkOpts).droppedNodeIds,
        [27674, NODE_IN_VERY_LARGE_REGEN, NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
        "native Medium + disabled must drop d=971 & d=1243 & d=1306",
      );
      const gMedEnabled = parseTreeGraphFromLua(medLua, {
        treeVersion: "1_0",
        previewDisabled: false,
      });
      assert.deepEqual(
        findDisconnectedPassiveNodes(probeNodes, gMedEnabled, checkOpts).droppedNodeIds,
        [NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
      );
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
