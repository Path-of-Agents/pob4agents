-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Node Power Ranking Kernel:
--   * Dynamic class metadata sourced from build.spec (no static class whitelist)
--   * Dual weapon-set allocMode (0 | 1 | 2) metadata per node and weapon-set summary
--   * PoE2 passive jewel sockets (no PoE1 cluster jewel subgraphs, 6-class quadrants, or masteries)
local calcs = require("Modules.Calcs")
local H = require("pob_host")
local U = require("tree_unlock_constraint")
local WS = require("weapon_set_abi")
local now_ms, get_build = H.now_ms, H.get_build

local M = {}

local function tr_zh(s)
	if type(s) ~= "string" or s == "" or type(PobToolsTranslateDisplay) ~= "function" then return nil end
	local zh = PobToolsTranslateDisplay(s)
	return (type(zh) == "string" and zh ~= "" and zh ~= s) and zh or nil
end

local function strip_color_codes(s)
	if type(s) ~= "string" then return s end
	return (s:gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", ""))
end

local function list_power_stat_names()
	local names = {}
	for _, entry in ipairs((data and data.powerStatList) or {}) do
		if entry.stat then names[#names + 1] = entry.stat end
	end
	return names
end

local function find_power_stat_exact(stat_name)
	for _, entry in ipairs((data and data.powerStatList) or {}) do
		if entry.stat == stat_name then return entry end
	end
	return nil
end

local function pick_power_stat(build, preferred, strict)
	if preferred and preferred ~= "" then
		local exact = find_power_stat_exact(preferred)
		if exact then return exact end
		if strict then error("unknown power stat: " .. tostring(preferred), 0) end
	end
	local out = (build.calcsTab and build.calcsTab.mainOutput) or {}
	if (out.FullDPS or 0) > 0 then
		local full = find_power_stat_exact("FullDPS")
		if full then return full end
	end
	return find_power_stat_exact("CombinedDPS")
		or find_power_stat_exact("TotalDPS")
		or (data and data.powerStatList and (data.powerStatList[3] or data.powerStatList[1]))
end

local function wrap_calcs_power_builder(calcs_tab)
	if not calcs_tab or calcs_tab._pob2_pb_wrapped then return end
	local mt = getmetatable(calcs_tab)
	local host = (type(mt) == "table" and type(mt.__index) == "table" and mt.__index.PowerBuilder)
		and mt.__index or calcs_tab
	if host._pob2_pb_wrapped or type(host.PowerBuilder) ~= "function" then return end
	local orig_pb = host.PowerBuilder
	host.PowerBuilder = function(self, ...)
		local b = self and self.build
		local saved_view = b and b.viewMode
		local stat_name = self and self.powerStat and self.powerStat.stat
		if b and stat_name and stat_name ~= "FullDPS" then b.viewMode = "CALCS" end
		local ok, err = pcall(orig_pb, self, ...)
		if b and saved_view ~= nil then b.viewMode = saved_view end
		if not ok then error(err, 0) end
	end
	host._pob2_pb_wrapped = true
	calcs_tab._pob2_pb_wrapped = true
end

local function resolve_spec_class(spec)
	local cid = spec and spec.curClassId
	local cname = spec and spec.curClassName
	if type(cname) ~= "string" or cname == "" then
		local classes = spec and spec.tree and type(spec.tree.classes) == "table" and spec.tree.classes or nil
		local entry = classes and cid ~= nil and classes[cid] or nil
		cname = (type(entry) == "table" and type(entry.name) == "string" and entry.name ~= "") and entry.name or "Unknown"
	end
	return cid, cname
end

local function collect_weapon_set_meta(build)
	local spec = build and build.spec
	local itab = build and build.itemsTab
	local aset = itab and itab.activeItemSet
	local ws1, ws2, ws3 = WS.count_weapon_set_nodes(spec)
	local active_ws = WS.read_active_weapon_set(aset)
	local meta = {
		activeAllocMode = spec and (spec.allocMode or 0) or 0,
		activeWeaponSet = active_ws,
		useSecondWeaponSet = active_ws == 2,
		weaponSet1Used = ws1,
		weaponSet2Used = ws2,
	}
	local env = build and build.calcsTab and build.calcsTab.mainEnv
	local mod_db = env and env.player and env.player.modDB or nil
	if ws3 > 0 or active_ws == 3 or WS.get_weapon_set_count(aset, itab, mod_db) >= 3 then
		meta.weaponSet3Used = ws3
	end
	return meta
end

local function is_poe2_jewel_socket(node)
	if node.type ~= "Socket" then return false end
	if node.charm or node.charmSocket or node.asc or node.ascendancyName then return false end
	if node.name == "Charm Socket" or node.dn == "Charm Socket" then return false end
	return true
end

local function collect_nearby_sockets(build, max_dist)
	local summary = {
		allocatedTotal = 0,
		allocatedOccupied = 0,
		allocatedEmptyIds = {},
	}
	local nearby = {}
	local spec = build and build.spec
	if not spec or type(spec.nodes) ~= "table" then return summary, nearby end
	local items_tab = build.itemsTab
	local sock_map = items_tab and items_tab.sockets or {}
	local lim = max_dist and math.min(math.max(math.floor(max_dist), 2), 8) or 4

	for id, node in pairs(spec.nodes) do
		if type(id) == "number" and is_poe2_jewel_socket(node) then
			local alloc = node.alloc and true or false
			local sock_ctrl = sock_map[id]
			local sel_id = sock_ctrl and tonumber(sock_ctrl.selItemId) or 0
			local occupied = sel_id > 0
			if alloc then
				summary.allocatedTotal = summary.allocatedTotal + 1
				if occupied then
					summary.allocatedOccupied = summary.allocatedOccupied + 1
				else
					summary.allocatedEmptyIds[#summary.allocatedEmptyIds + 1] = id
					nearby[#nearby + 1] = {
						nodeId = id, kind = "jewel_socket", allocMode = node.allocMode or 0,
						allocated = true, occupied = false, cost = 0, pathIds = {}, travelStats = {},
					}
				end
			else
				local dist = tonumber(node.pathDist)
				if dist and dist >= 1 and dist <= lim then
					local path_ids, travel_stats, seen_st = {}, {}, {}
					local raw_path = type(node.path) == "table" and node.path or {}
					for j = #raw_path, 1, -1 do
						local pn = raw_path[j]
						if type(pn) == "table" and type(pn.id) == "number" then
							path_ids[#path_ids + 1] = pn.id
							if pn.id ~= id and type(pn.sd) == "table" then
								for _, ln in ipairs(pn.sd) do
									local clean = tostring(ln or ""):gsub("%s*\r?\n%s*", " ")
									if clean ~= "" and not seen_st[clean] and #travel_stats < 4 then
										seen_st[clean] = true
										travel_stats[#travel_stats + 1] = clean
									end
								end
							end
						end
					end
					if #path_ids == 0 then path_ids[1] = id end
					nearby[#nearby + 1] = {
						nodeId = id, kind = "jewel_socket", allocMode = 0, allocated = false,
						occupied = false, cost = math.floor(dist), pathIds = path_ids, travelStats = travel_stats,
					}
				end
			end
		end
	end
	table.sort(summary.allocatedEmptyIds)
	table.sort(nearby, function(a, b)
		if a.cost ~= b.cost then return a.cost < b.cost end
		return a.nodeId < b.nodeId
	end)
	return summary, nearby
end

local function primary_dps_pair(out)
	if (out.FullDPS or 0) > 0 then return out.FullDPS, "FullDPS" end
	return out.CombinedDPS or out.TotalDPS or 0, "CombinedDPS"
end

local function find_display_stat_for(build, stat_name)
	for _, ds in ipairs((build and build.displayStats) or {}) do
		if ds and ds.stat == stat_name then return ds end
	end
	return nil
end

local function get_misc_calc(build)
	local ct = build and build.calcsTab
	local fn, base
	if ct and type(ct.GetMiscCalculator) == "function" then fn, base = ct:GetMiscCalculator() end
	if type(fn) ~= "function" then fn, base = calcs.getMiscCalculator(build) end
	return fn, base or {}
end

local function format_power_val(val, ds)
	local ok, s = pcall(string.format, "%" .. ((ds and ds.fmt) or ".1f"), val or 0)
	s = ok and s or string.format("%.1f", val or 0)
	if type(formatNumSep) == "function" then
		local ok2, s2 = pcall(formatNumSep, s)
		if ok2 and type(s2) == "string" then s = s2 end
	end
	return strip_color_codes(s)
end

local function eval_subset_node_power(build, power_stat, raw_ids, include_path_power)
	local spec = build.spec
	local spec_nodes = (spec and spec.nodes) or {}
	local main_env = build.calcsTab and build.calcsTab.mainEnv
	local granted = (main_env and main_env.grantedPassives) or {}
	local use_full_dps = (power_stat.stat == "FullDPS")
	local calc_func, calc_base = get_misc_calc(build)
	local display_stat = find_display_stat_for(build, power_stat.stat)
	local scale = (display_stat and (display_stat.pc or display_stat.mod)) and 100 or 1
	local report, seen, requested, missing, locked = {}, {}, {}, {}, {}

	for _, raw_id in ipairs(raw_ids) do
		local nid = tonumber(raw_id)
		if nid and not seen[nid] then
			seen[nid] = true
			requested[#requested + 1] = nid
			local node = spec_nodes[nid]
			if not node then
				missing[#missing + 1] = nid
			else
				local is_alloc = (node.alloc or granted[nid]) and true or false
				if not is_alloc and not U.is_node_unlocked(spec, node) then
					locked[#locked + 1] = nid
				else
					local ov = is_alloc and { removeNodes = { [node] = true } } or { addNodes = { [node] = true } }
					local single_out = calc_func(ov, use_full_dps) or {}
					local raw_single = build.calcsTab:CalculatePowerStat(power_stat, single_out, calc_base) or 0
					local path_dist, raw_path = 1, raw_single
					if is_alloc then
						path_dist = (type(node.depends) == "table" and #node.depends > 0) and #node.depends or 1
						if include_path_power and type(node.depends) == "table" and #node.depends > 1 and not node.ascendancyName then
							local dep_set = {}
							for _, dn in ipairs(node.depends) do dep_set[dn] = true end
							raw_path = build.calcsTab:CalculatePowerStat(power_stat, calc_func({ removeNodes = dep_set }, use_full_dps) or {}, calc_base) or raw_single
						end
					else
						path_dist = tonumber(node.pathDist) or (type(node.path) == "table" and #node.path > 0 and #node.path) or 1
						if include_path_power and type(node.path) == "table" and #node.path > 1 and not node.ascendancyName then
							local path_set = {}
							for _, pn in ipairs(node.path) do path_set[pn] = true end
							raw_path = build.calcsTab:CalculatePowerStat(power_stat, calc_func({ addNodes = path_set }, use_full_dps) or {}, calc_base) or raw_single
						end
					end
					local node_power = raw_single * scale
					local path_power = (raw_path / math.max(path_dist, 1)) * scale
					report[#report + 1] = {
						id = nid, name = node.dn, nameZh = tr_zh(node.dn), type = node.type,
						allocated = is_alloc, allocMode = node.allocMode or 0,
						isAttribute = node.isAttribute and true or false,
						power = node_power, powerStr = format_power_val(node_power, display_stat),
						pathPower = path_power, pathPowerStr = format_power_val(path_power, display_stat),
						pathDist = path_dist, sd = node.sd, x = node.x, y = node.y,
					}
				end
			end
		end
	end
	table.sort(report, function(a, b)
		if a.power ~= b.power then return a.power > b.power end
		return a.id < b.id
	end)
	return report, requested, missing, locked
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

local function handle_eval_isolated_node(params)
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
	local mod_req = (op == "remove") and { removeNodes = { [node] = true } } or { addNodes = { [node] = true } }
	local after_out = calc_func(mod_req, use_full_dps) or {}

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

local function handle_toggle_isolated_node(params)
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
		if not unlocked then
			error(U.format_lock_reason(spec, node, lock_info), 0)
		end
	end
	if was_alloc then
		node.alloc = false
		node.allocMode = 0
		spec.allocNodes[nid] = nil
	else
		node.alloc = true
		node.allocMode = 0
		spec.allocNodes[nid] = node
	end
	if type(wipeGlobalCache) == "function" then wipeGlobalCache() end
	build.buildFlag = true
	H.frame()
	return {
		ok = true, nodeId = nid, name = node.dn, nameZh = tr_zh(node.dn),
		type = node.type, op = op, allocated = node.alloc and true or false,
	}
end

local function power_cache_key(rj, nd)
	local k = (nd.modKey or "") .. "|" .. tostring(nd.type or "")
		.. (nd.isAttribute and "|attribute" or "")
		.. (nd.ascendancyName and ("|" .. nd.ascendancyName) or "")
		.. "|" .. tostring(nd.allocMode or 0)
	for j = 1, #rj do
		local r = rj[j]
		if type(r) == "table" and type(r.nodes) == "table" and r.nodes[nd.id] then k = k .. "|" .. j end
	end
	return k
end

local function is_hidden_by_locked_asc(nodes, nd)
	local uc = type(nd.unlockConstraint) == "table" and nd.unlockConstraint.nodes or nil
	if type(uc) ~= "table" then return false end
	for _, uid in ipairs(uc) do
		local un = nodes[uid]
		if un and un.ascendancyName and not un.alloc then return true end
	end
	return false
end

local function eval_sharded_power_report(build, ps, max_d, s_idx, s_cnt)
	if not (ps and ps.stat) then return {} end
	local spec, ct = build.spec, build.calcsTab
	local nodes = (spec and spec.nodes) or {}
	local menv = ct and ct.mainEnv
	local granted = (menv and menv.grantedPassives) or {}
	local use_full = (ps.stat == "FullDPS")
	local cfn, cbase = get_misc_calc(build)
	local calc
	if use_full and cbase.FullDPS then
		local fo = { fullDPSOnly = true }
		calc = function(ov) return cfn(ov, true, fo) end
	else
		local skip_ehp = not ps.requiresEHP
		calc = function(ov) return cfn(ov, use_full, nil, skip_ehp) end
	end
	local ds = find_display_stat_for(build, ps.stat)
	local sc = (ds and (ds.pc or ds.mod)) and 100 or 1
	local rj = (type(menv) == "table" and type(menv.radiusJewelList) == "table") and menv.radiusJewelList or {}
	local ids = {}
	for nid, nd in pairs(nodes) do
		if type(nid) == "number" and type(nd) == "table" and build.treeTab:IsPowerReportNode(nd)
			and (nd.alloc or granted[nid] or U.is_node_unlocked(spec, nd)) then
			ids[#ids + 1] = nid
		end
	end
	table.sort(ids)
	local report, cache = {}, {}
	H.with_batch_gc(function(tick)
		for i = 1, #ids do
			if ((i - 1) % s_cnt) == s_idx then
				local nid = ids[i]; local nd = nodes[nid]
				local alloc = (nd.alloc or granted[nid]) and true or false
				local has_mod = nd.modKey ~= "" and not granted[nid] and not is_hidden_by_locked_asc(nodes, nd)
				local d = nd.pathDist or 1000
				if has_mod and type(nd.intuitiveLeapLikesAffecting) == "table" then
					for _, lp in ipairs(nd.intuitiveLeapLikesAffecting) do
						if lp.alloc then d = math.max(math.min(lp.pathDist or 1000, d), 1) end
					end
				end
				local pd
				if alloc then
					pd = (type(nd.depends) == "table" and #nd.depends > 0) and #nd.depends or 1
				elseif has_mod then
					pd = d
				else
					pd = (type(nd.path) == "table" and #nd.path > 0) and #nd.path or 1
				end
				local ss, rp, pend = 0, 0, false
				if has_mod and (not max_d or d <= max_d) then
					if not nd.alloc and not (d == 1000 and nd.ascendancyName) then
						local ck = power_cache_key(rj, nd)
						local out = cache[ck]
						if out == nil then
							out = calc({ addNodes = { [nd] = true } }) or {}
							cache[ck] = out
							if tick then tick() end
						end
						if not ps.ignoreForNodes then
							ss = ct:CalculatePowerStat(ps, out, cbase) or 0
							if nd.path and not nd.ascendancyName then
								if d <= 1 then rp = ss elseif ss > 0 then pend = true end
							end
						end
					elseif nd.alloc then
						local ck = power_cache_key(rj, nd) .. "_remove"
						local out = cache[ck]
						if out == nil then
							out = calc({ removeNodes = { [nd] = true } }) or {}
							cache[ck] = out
							if tick then tick() end
						end
						if not ps.ignoreForNodes then
							ss = ct:CalculatePowerStat(ps, out, cbase) or 0
							if nd.depends then rp = ss; pend = (#nd.depends > 1) end
						end
					end
				end
				local np = ss * sc
				local pp = (not pend) and ((rp / pd) * sc) or 0
				local nm = strip_color_codes(nd.dn)
				report[#report + 1] = {
					id = nid, name = nm, nameZh = tr_zh(nm), type = nd.type, allocated = alloc,
					allocMode = nd.allocMode or 0, isAttribute = nd.isAttribute and true or false,
					power = np, powerStr = format_power_val(np, ds),
					pathPower = pp, pathPowerStr = pend and "..." or format_power_val(pp, ds),
					pathDist = pd, sd = nd.sd, x = nd.x, y = nd.y,
				}
			end
		end
	end)
	return report
end

local function handle_node_power(params)
	params = type(params) == "table" and params or {}
	local build = get_build()
	wrap_calcs_power_builder(build.calcsTab)

	local req_stat = params.stat
	local power_stat = pick_power_stat(build, req_stat, req_stat ~= nil and req_stat ~= "")
	if not power_stat then error("unknown power stat: " .. tostring(req_stat), 0) end

	local raw_depth = tonumber(params.maxDepth or params.max_depth)
	local max_depth = (raw_depth and raw_depth > 0) and math.floor(raw_depth) or nil
	local raw_node_ids = params.nodeIds or params.node_ids
	local has_subset = type(raw_node_ids) == "table" and #raw_node_ids > 0
	local s_cnt, s_idx = math.floor(tonumber(params.shardCount) or 1), math.floor(tonumber(params.shardIndex) or 0)
	local is_sharded = (not has_subset) and s_cnt > 1 and s_idx >= 0 and s_idx < s_cnt
	local ct = build.calcsTab
	local sv_view, sv_depth, sv_ps, sv_pq = build.viewMode, ct.nodePowerMaxDepth, ct.powerStat, ct.pathPowerQueue
	local function restore_calcs_state()
		build.viewMode, ct.nodePowerMaxDepth, ct.powerStat, ct.pathPowerQueue = sv_view, sv_depth, sv_ps, sv_pq
	end
	if power_stat.stat ~= "FullDPS" then build.viewMode = "CALCS" end
	ct.powerStat, ct.nodePowerMaxDepth = power_stat, max_depth

	local t0 = now_ms()
	local report, requested_ids, missing_ids, locked_ids
	if has_subset then
		local ok, r1, r2, r3, r4 = pcall(eval_subset_node_power, build, power_stat, raw_node_ids, params.includePathPower ~= false)
		restore_calcs_state()
		if not ok then error(r1, 0) end
		report, requested_ids, missing_ids, locked_ids = r1, r2, r3, r4
	elseif is_sharded then
		local ok, r1 = pcall(eval_sharded_power_report, build, power_stat, max_depth, s_idx, s_cnt)
		restore_calcs_state()
		if not ok then error(r1, 0) end
		report = r1
	else
		local ok, r_err = pcall(function()
			ct:PowerBuilder()
			return build.treeTab:BuildPowerReportList(power_stat)
		end)
		restore_calcs_state()
		if not ok then error(r_err, 0) end
		local spec = build.spec
		local spec_nodes = (spec and spec.nodes) or {}
		local granted = (ct and ct.mainEnv and ct.mainEnv.grantedPassives) or {}
		report = {}
		for _, row in ipairs(r_err or {}) do
			local nd = spec_nodes[row.id]
			if row.allocated or (nd and nd.alloc) or granted[row.id] or (not nd) or U.is_node_unlocked(spec, nd) then
				local cn = strip_color_codes(row.name)
				report[#report + 1] = {
					id = row.id, name = cn, nameZh = tr_zh(cn), type = row.type,
					allocated = row.allocated and true or false, allocMode = (nd and nd.allocMode) or 0,
					isAttribute = (nd and nd.isAttribute) and true or false,
					power = row.power or 0, powerStr = strip_color_codes(row.powerStr),
					pathPower = row.pathPower or 0, pathPowerStr = strip_color_codes(row.pathPowerStr),
					pathDist = row.pathDist, sd = row.sd, x = row.x, y = row.y,
				}
			end
		end
	end
	local ds = find_display_stat_for(build, power_stat.stat)
	local lower_is_better = (ds and ds.lowerIsBetter) and true or false
	if not is_sharded and not has_subset then
		table.sort(report, function(a, b)
			if a.power ~= b.power then return lower_is_better and (a.power < b.power) or (a.power > b.power) end
			return (a.id or 0) < (b.id or 0)
		end)
	end
	local elapsed_ms = now_ms() - t0

	local cid, cname = resolve_spec_class(build.spec)
	local sock_summary, nearby_sockets = collect_nearby_sockets(build, max_depth)
	local out = {
		game = "poe2", stat = power_stat.stat, lowerIsBetter = lower_is_better,
		stats = list_power_stat_names(), classId = cid, className = cname, classNameZh = tr_zh(cname),
		weaponSet = collect_weapon_set_meta(build), report = report,
		socketSummary = sock_summary, nearbySockets = nearby_sockets, elapsedMs = elapsed_ms,
	}
	if has_subset then
		out.filteredNodeIds = requested_ids
		if #missing_ids > 0 then out.missingNodeIds = missing_ids end
		if locked_ids and #locked_ids > 0 then out.lockedNodeIds = locked_ids end
	end
	return out
end

M.list_power_stat_names = list_power_stat_names
M.find_power_stat_exact = find_power_stat_exact
M.pick_power_stat = pick_power_stat
M.collect_nearby_sockets = collect_nearby_sockets
M.handle_node_power = handle_node_power
M.handle_eval_isolated_node = handle_eval_isolated_node
M.handle_toggle_isolated_node = handle_toggle_isolated_node
M.rpc_handlers = {
	node_power = handle_node_power,
	eval_isolated_node = handle_eval_isolated_node,
	toggle_isolated_node = handle_toggle_isolated_node,
}

return M
