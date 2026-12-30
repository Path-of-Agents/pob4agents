-- SPDX-License-Identifier: GPL-3.0-only
-- Isolated node evaluation & toggle helpers for PoE2 (`node_power_kernel.lua`).
-- Refreshes PassiveSpec:BuildAllDependsAndPaths when toggling/evaluating a Timeless jewel socket.
local calcs = require("Modules.Calcs")
local H = require("pob_host")
local U = require("tree_unlock_constraint")
local get_build = H.get_build

local M = {}

local function tr_zh(s)
	if type(s) ~= "string" or s == "" or type(PobToolsTranslateDisplay) ~= "function" then return nil end
	local zh = PobToolsTranslateDisplay(s)
	return (type(zh) == "string" and zh ~= "" and zh ~= s) and zh or nil
end

local function primary_dps_pair(out)
	if (out.FullDPS or 0) > 0 then return out.FullDPS, "FullDPS" end
	return out.CombinedDPS or out.TotalDPS or 0, "CombinedDPS"
end

local function get_misc_calc(build)
	local ct = build and build.calcsTab
	local fn, base
	if ct and type(ct.GetMiscCalculator) == "function" then fn, base = ct:GetMiscCalculator() end
	if type(fn) ~= "function" then fn, base = calcs.getMiscCalculator(build) end
	return fn, base or {}
end

local function extract_stat_snapshot(out)
	local dps, dps_key = primary_dps_pair(out)
	return {
		primaryDpsKey = dps_key, primaryDps = dps, totalEhp = tonumber(out.TotalEHP) or 0,
		life = tonumber(out.Life) or 0, energyShield = tonumber(out.EnergyShield) or 0,
		spirit = tonumber(out.Spirit) or 0, spiritUnreserved = tonumber(out.SpiritUnreserved) or 0,
		fireResist = tonumber(out.FireResist) or 0, coldResist = tonumber(out.ColdResist) or 0,
		lightningResist = tonumber(out.LightningResist) or 0, chaosResist = tonumber(out.ChaosResist) or 0,
		str = tonumber(out.Str) or 0, dex = tonumber(out.Dex) or 0, int = tonumber(out.Int) or 0,
	}
end

local function socket_has_timeless_jewel(build, spec, nid, node)
	if type(node) ~= "table" or node.type ~= "Socket" then return false end
	local iid = (spec and type(spec.jewels) == "table" and spec.jewels[nid]) or 0
	if iid == 0 then
		local sc = build and build.itemsTab and build.itemsTab.sockets and build.itemsTab.sockets[nid]
		iid = sc and tonumber(sc.selItemId) or 0
	end
	local it = iid > 0 and build and build.itemsTab and build.itemsTab.items and build.itemsTab.items[iid] or nil
	if type(it) ~= "table" then return false end
	if type(it.jewelData) == "table" and it.jewelData.conqueredBy ~= nil then return true end
	if type(it.base) == "table" and it.base.subType == "Timeless" then return true end
	return type(it.baseName) == "string" and it.baseName:find("Timeless Jewel", 1, true) ~= nil
end

function M.handle_eval_isolated_node(params)
	params = type(params) == "table" and params or {}
	local build = get_build()
	local spec = build.spec
	local nid = tonumber(params.id)
	local node = nid and spec and spec.nodes and spec.nodes[nid]
	if not node then error("no node " .. tostring(params.id), 0) end

	local was_alloc = node.alloc and true or false
	local req_action = tostring(params.action or "auto")
	local op = (req_action == "add" or req_action == "remove") and req_action or (was_alloc and "remove" or "add")
	if op == "add" and not was_alloc then
		local unlocked, lock_info = U.is_node_unlocked(spec, node)
		if not unlocked then error(U.format_lock_reason(spec, node, lock_info), 0) end
	end
	local calc_func, calc_base = get_misc_calc(build)
	local use_full_dps = (calc_base.FullDPS or 0) > 0
	local after_out
	if socket_has_timeless_jewel(build, spec, nid, node) then
		local p_alloc, p_mode, p_ent = node.alloc, node.allocMode, spec.allocNodes[nid]
		local saved_limits = {}
		local items = build and build.itemsTab and build.itemsTab.items
		if type(items) == "table" then
			for _, it in pairs(items) do
				if type(it) == "table" and type(it.jewelData) == "table" then
					saved_limits[#saved_limits + 1] = { jd = it.jewelData, val = it.jewelData.limitDisabled }
				end
			end
		end
		local ok_ev, res_ev = pcall(function()
			node.alloc, node.allocMode = (op == "add"), 0
			spec.allocNodes[nid] = (op == "add") and node or nil
			if type(spec.BuildAllDependsAndPaths) == "function" then spec:BuildAllDependsAndPaths() end
			local env = calcs.buildOutput(build, "MAIN")
			return env and env.player and env.player.output or {}
		end)
		node.alloc, node.allocMode, spec.allocNodes[nid] = p_alloc, p_mode, p_ent
		for i = 1, #saved_limits do
			saved_limits[i].jd.limitDisabled = saved_limits[i].val
		end
		if type(spec.BuildAllDependsAndPaths) == "function" then spec:BuildAllDependsAndPaths() end
		if type(wipeGlobalCache) == "function" then wipeGlobalCache() end
		if not ok_ev then error(res_ev, 0) end
		after_out = res_ev
	else
		local mod_req = (op == "remove") and { removeNodes = { [node] = true } } or { addNodes = { [node] = true } }
		after_out = calc_func(mod_req, use_full_dps) or {}
	end

	local before_s = extract_stat_snapshot(calc_base)
	local after_s = extract_stat_snapshot(after_out)
	local ddps = after_s.primaryDps - before_s.primaryDps
	local dehp = after_s.totalEhp - before_s.totalEhp
	local path_ids = {}
	for _, pn in ipairs(node.path or {}) do
		if type(pn) == "table" and type(pn.id) == "number" then path_ids[#path_ids + 1] = pn.id end
	end
	local is_reachable = was_alloc or (type(node.path) == "table" and #node.path > 0)
	local path_dist = tonumber(node.pathDist)
	if path_dist and path_dist >= 1000 then path_dist = nil end
	return {
		nodeId = nid, name = node.dn, nameZh = tr_zh(node.dn), type = node.type,
		sd = node.sd or {}, allocated = was_alloc, op = op, isReachable = is_reachable,
		connectedToStart = node.connectedToStart and true or false,
		pathDist = path_dist, pathIds = path_ids, before = before_s, after = after_s,
		delta = {
			primaryDps = ddps,
			primaryDpsPct = before_s.primaryDps > 1e-6 and (ddps / before_s.primaryDps * 100) or 0,
			totalEhp = dehp,
			totalEhpPct = before_s.totalEhp > 1e-6 and (dehp / before_s.totalEhp * 100) or 0,
			life = after_s.life - before_s.life, energyShield = after_s.energyShield - before_s.energyShield,
			spirit = after_s.spirit - before_s.spirit,
		},
	}
end

function M.handle_toggle_isolated_node(params)
	params = type(params) == "table" and params or {}
	local build = get_build()
	local spec = build.spec
	local nid = tonumber(params.id)
	local node = nid and spec and spec.nodes and spec.nodes[nid]
	if not node then error("no node " .. tostring(params.id), 0) end
	local was_alloc = node.alloc and true or false
	local op = was_alloc and "remove" or "add"
	if op == "add" then
		local unlocked, lock_info = U.is_node_unlocked(spec, node)
		if not unlocked then error(U.format_lock_reason(spec, node, lock_info), 0) end
	end
	local is_timeless_sock = socket_has_timeless_jewel(build, spec, nid, node)
	if was_alloc then
		node.alloc, node.allocMode, spec.allocNodes[nid] = false, 0, nil
	else
		node.alloc, node.allocMode, spec.allocNodes[nid] = true, 0, node
	end
	if is_timeless_sock and type(spec.BuildAllDependsAndPaths) == "function" then
		spec:BuildAllDependsAndPaths()
	end
	if type(wipeGlobalCache) == "function" then wipeGlobalCache() end
	build.buildFlag = true
	H.frame()
	return {
		ok = true, nodeId = nid, name = node.dn, nameZh = tr_zh(node.dn),
		type = node.type, op = op, allocated = node.alloc and true or false,
	}
end

M.socket_has_timeless_jewel = socket_has_timeless_jewel

return M
