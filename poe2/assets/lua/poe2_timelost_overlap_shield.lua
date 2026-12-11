-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Time-Lost overlapping radius jewel shield (upstream PoB2 PR #2619).
-- Upstream Modules/CalcSetup.lua (`calcs.buildModListForNode`) breaks out of the first-pass
-- `env.radiusJewelList` loop after applying the first Time-Lost / Timeless socket's cached
-- mod list, dropping all remaining overlapping sockets on shared Normal/Notable nodes.
-- On install, this shield probes whether upstream already stacks distinct Time-Lost sockets:
-- if native stacking is detected it sets `nativeFixed = true` and bypasses itself; otherwise
-- it idempotently wraps `calcs.buildModListForNode` to pre-merge the skipped sockets' cached
-- mods (deduplicated by `rad.nodeId`) before `PassiveSkillEffect` and Hulking Form scaling.
local H = require("pob_host")
local M = {}

local function is_cached_timelost_rad(rad, node_id)
	if type(rad) ~= "table" or rad.type ~= "Other" or rad.nodeId == nil then
		return false
	end
	if type(rad.nodes) ~= "table" then
		return false
	end
	local covered = rad.nodes[node_id]
	if type(covered) ~= "table" or covered.type == "Mastery" then
		return false
	end
	local base_name = type(rad.item) == "table" and type(rad.item.baseName) == "string" and rad.item.baseName or ""
	return base_name:find("Time%-Lost") ~= nil or base_name:find("Timeless Jewel") ~= nil
end

local function select_cached_mod_list(cache, node)
	if type(cache) ~= "table" then return nil end
	if node.type == "Normal" and node.isAttribute then
		return cache.attributeModList
	elseif node.type == "Normal" then
		return cache.smallModList
	elseif node.type == "Notable" then
		return cache.notableModList
	end
	return nil
end

local function make_mod_list()
	if type(new) == "function" then
		return new("ModList")
	end
	local list = {}
	function list:NewMod(name, mod_type, value, source)
		self[#self + 1] = { name = name, type = mod_type, value = value, source = source }
	end
	function list:AddList(other)
		if type(other) ~= "table" then return end
		for i = 1, #other do
			self[#self + 1] = other[i]
		end
	end
	function list:CopyList(other)
		if type(other) ~= "table" then return end
		for i = 1, #other do
			local src = other[i]
			if type(src) == "table" then
				local cp = {}
				for k, v in pairs(src) do cp[k] = v end
				self[#self + 1] = cp
			end
		end
	end
	function list:Sum(mod_type, _cfg, name)
		local total = 0
		for i = 1, #self do
			local m = self[i]
			if type(m) == "table" and m.type == mod_type and m.name == name and type(m.value) == "number" then
				total = total + m.value
			end
		end
		return total
	end
	return list
end

local function detect_reuse_abi(build_fn, probe_env, probe_node)
	if type(debug) == "table" and type(debug.getinfo) == "function" then
		local ok_info, info = pcall(debug.getinfo, build_fn, "u")
		if ok_info and type(info) == "table" and type(info.nparams) == "number" and not info.isvararg then
			return info.nparams >= 5
		end
	end
	if type(probe_env) == "table" and type(probe_node) == "table" then
		local ok4 = pcall(build_fn, probe_env, probe_node, 0, false)
		if ok4 then
			return false
		end
		local ok5 = pcall(build_fn, probe_env, probe_node, nil, 0, false)
		if ok5 then
			return true
		end
	end
	return false
end

local function call_build_internal(build_fn, env, node, has_reuse)
	if has_reuse then
		return build_fn(env, node, nil, 0, false)
	end
	return build_fn(env, node, 0, false)
end

local function upstream_fixes_timelost_overlap(calcs_tbl)
	if type(calcs_tbl) ~= "table" or type(calcs_tbl.buildModListForNode) ~= "function" then
		return false, false
	end
	local orig_build = calcs_tbl.buildModListForNode
	local prev_gc = _G.GlobalCache
	local created_gc = false
	if type(_G.GlobalCache) ~= "table" then
		_G.GlobalCache = { cachedData = {} }
		created_gc = true
	elseif type(_G.GlobalCache.cachedData) ~= "table" then
		_G.GlobalCache.cachedData = {}
	end
	local probe_mode = "__pob2_2619_probe"
	local prev_mode_cache = _G.GlobalCache.cachedData[probe_mode]
	local detected_reuse = false
	local ok, fixed = pcall(function()
		_G.GlobalCache.cachedData[probe_mode] = {}
		local target_id = 9999991
		local sock_a = 9999992
		local sock_b = 9999993
		local probe_node = {
			id = target_id,
			type = "Normal",
			isAttribute = false,
			allocMode = 0,
			modList = make_mod_list(),
		}
		local function mk_rad(sock_id, val, hash)
			return {
				type = "Other",
				nodeId = sock_id,
				jewelHash = hash,
				item = { baseName = "Time-Lost Emerald" },
				nodes = { [target_id] = probe_node },
				data = {},
				func = function(node, out, _data)
					if node and node.type == "Normal" and not node.isAttribute then
						out:NewMod("ProbeTimeLostOverlapStat", "BASE", val, "Tree:" .. sock_id)
					end
				end,
			}
		end
		local probe_env = {
			mode = probe_mode,
			allocNodes = { [target_id] = probe_node },
			explodeSources = {},
			radiusJewelList = {
				-- Two entries for sock_a verify same-socket deduplication; sock_b verifies multi-socket stacking.
				mk_rad(sock_a, 7, "probe_a"),
				mk_rad(sock_a, 3, "probe_a"),
				mk_rad(sock_b, 11, "probe_b"),
			},
			build = {
				spec = {
					nodes = {
						[sock_a] = { allocMode = 0 },
						[sock_b] = { allocMode = 0 },
					},
				},
				itemsTab = {
					activeItemSet = { useSecondWeaponSet = false, weaponSet = 1 },
				},
			},
		}
		detected_reuse = detect_reuse_abi(orig_build, probe_env, probe_node)
		_G.GlobalCache.cachedData[probe_mode] = {}
		local res_list = call_build_internal(orig_build, probe_env, probe_node, detected_reuse)
		if type(res_list) ~= "table" or type(res_list.Sum) ~= "function" then
			return false
		end
		return res_list:Sum("BASE", nil, "ProbeTimeLostOverlapStat") == 21
	end)
	if created_gc then
		_G.GlobalCache = prev_gc
	else
		_G.GlobalCache.cachedData[probe_mode] = prev_mode_cache
	end
	return ok and fixed == true, detected_reuse
end

local function ensure_cache_fresh(orig_build, env, covering_rads, has_reuse)
	if type(_G.GlobalCache) ~= "table" or type(_G.GlobalCache.cachedData) ~= "table" then
		return nil
	end
	local mode_cache = _G.GlobalCache.cachedData[env.mode]
	if type(mode_cache) ~= "table" then
		return nil
	end
	local rjd = mode_cache.radiusJewelData
	local stale = type(rjd) ~= "table"
	if not stale then
		for i = 1, #covering_rads do
			local rad = covering_rads[i]
			local entry = rjd[rad.nodeId]
			if type(entry) ~= "table" or entry.hash ~= rad.jewelHash then
				stale = true
				break
			end
		end
	end
	if stale then
		mode_cache.radiusJewelData = nil
		local dummy = {
			id = -1,
			type = "Normal",
			isAttribute = false,
			allocMode = 0,
			modList = make_mod_list(),
		}
		call_build_internal(orig_build, env, dummy, has_reuse)
		rjd = mode_cache.radiusJewelData
	end
	return type(rjd) == "table" and rjd or nil
end

function M.create(resolve_tab_class)
	local st = {
		installed = false,
		nativeFixed = false,
		triggeredCount = 0,
	}

	local function wrap_calcs_table(calcs_tbl)
		if type(calcs_tbl) ~= "table" or type(calcs_tbl.buildModListForNode) ~= "function" then
			return false
		end
		if calcs_tbl._pob2_2619_shield then
			st.installed = true
			return true
		end
		if calcs_tbl._pob2_2619_native_fixed then
			st.installed = false
			st.nativeFixed = true
			return false
		end
		local native_fixed, has_reuse = upstream_fixes_timelost_overlap(calcs_tbl)
		if native_fixed then
			calcs_tbl._pob2_2619_native_fixed = true
			st.installed = false
			st.nativeFixed = true
			return false
		end

		local orig_build = calcs_tbl.buildModListForNode
		calcs_tbl.buildModListForNode = function(env, node, ...)
			if type(env) ~= "table"
				or type(node) ~= "table"
				or (node.type ~= "Normal" and node.type ~= "Notable")
				or type(env.radiusJewelList) ~= "table"
				or #env.radiusJewelList < 2 then
				return orig_build(env, node, ...)
			end
			local applied_sockets = {}
			local covering_rads = {}
			local extra_rads = {}
			for _, rad in pairs(env.radiusJewelList) do
				if is_cached_timelost_rad(rad, node.id) and not applied_sockets[rad.nodeId] then
					applied_sockets[rad.nodeId] = true
					covering_rads[#covering_rads + 1] = rad
					if #covering_rads > 1 then
						extra_rads[#extra_rads + 1] = rad
					end
				end
			end
			if #extra_rads == 0 then
				return orig_build(env, node, ...)
			end
			local rjd = ensure_cache_fresh(orig_build, env, covering_rads, has_reuse)
			if rjd == nil then
				return orig_build(env, node, ...)
			end
			local extra_lists = {}
			for i = 1, #extra_rads do
				local list = select_cached_mod_list(rjd[extra_rads[i].nodeId], node)
				if type(list) == "table" and #list > 0 then
					extra_lists[#extra_lists + 1] = list
				end
			end
			if #extra_lists == 0 then
				return orig_build(env, node, ...)
			end
			local augmented = make_mod_list()
			if node.modList ~= nil then
				augmented:AddList(node.modList)
			end
			for i = 1, #extra_lists do
				augmented:CopyList(extra_lists[i])
			end
			st.triggeredCount = st.triggeredCount + 1
			local orig_mod_list = node.modList
			node.modList = augmented
			local ok, result = pcall(orig_build, env, node, ...)
			node.modList = orig_mod_list
			if not ok then
				error(result, 0)
			end
			return result
		end
		calcs_tbl._pob2_2619_shield = true
		st.installed = true
		st.nativeFixed = false
		return true
	end

	local function wrap_loaded_calcs()
		if type(package) ~= "table" or type(package.loaded) ~= "table" then return end
		for _, mod_key in ipairs({ "Modules.Calcs", "Modules/Calcs" }) do
			local loaded = package.loaded[mod_key]
			if type(loaded) == "table" then
				wrap_calcs_table(loaded)
			end
		end
	end

	local function wrap_require()
		if type(_G.require) ~= "function" or _G._pob2_2619_require_hooked then return end
		local orig_require = _G.require
		_G.require = function(modname, ...)
			local res = orig_require(modname, ...)
			if (modname == "Modules.Calcs" or modname == "Modules/Calcs") and type(res) == "table" then
				wrap_calcs_table(res)
			end
			return res
		end
		_G._pob2_2619_require_hooked = true
	end

	local function wrap_calcs_tab_entries()
		if type(resolve_tab_class) ~= "function" then return end
		local cls = resolve_tab_class(CalcsTabClass, "calcsTab", "CalcsTab")
		if type(cls) ~= "table" or cls._pob2_2619_calcs_tab_hooked then return end
		for _, method_name in ipairs({ "BuildOutput", "GetMiscCalculator", "GetNodeCalculator" }) do
			local orig = cls[method_name]
			if type(orig) == "function" then
				cls[method_name] = function(self, ...)
					if type(self) == "table" and type(self.calcs) == "table" then
						wrap_calcs_table(self.calcs)
					end
					wrap_loaded_calcs()
					return orig(self, ...)
				end
			end
		end
		cls._pob2_2619_calcs_tab_hooked = true
	end

	local function wrap_build_init()
		local modes = type(launch) == "table" and type(launch.main) == "table" and launch.main.modes or nil
		local build = type(modes) == "table" and modes.BUILD or nil
		if type(build) ~= "table" or type(build.Init) ~= "function" or build._pob2_2619_build_init_hooked then
			return
		end
		local orig_init = build.Init
		-- Keep exact 5-parameter arity expected by bridge.lua's startup check.
		build.Init = function(self, dbFileName, buildName, buildXML, convertBuild, importLink)
			st.triggeredCount = 0
			wrap_loaded_calcs()
			local res = orig_init(self, dbFileName, buildName, buildXML, convertBuild, importLink)
			if type(self) == "table" and type(self.calcsTab) == "table" and type(self.calcsTab.calcs) == "table" then
				wrap_calcs_table(self.calcsTab.calcs)
			end
			wrap_loaded_calcs()
			return res
		end
		build._pob2_2619_build_init_hooked = true
	end

	return {
		wrap_calcs = wrap_calcs_table,
		ensure_hooks = function()
			wrap_require()
			wrap_build_init()
			wrap_calcs_tab_entries()
			local b = H.get_build({ rebuild = false, optional = true })
			if type(b) == "table" and type(b.calcsTab) == "table" and type(b.calcsTab.calcs) == "table" then
				wrap_calcs_table(b.calcsTab.calcs)
			end
			if type(_G.calcs) == "table" then
				wrap_calcs_table(_G.calcs)
			end
			wrap_loaded_calcs()
		end,
		get_diagnostics = function()
			return {
				installed = st.installed,
				nativeFixed = st.nativeFixed,
				triggeredCount = st.triggeredCount,
			}
		end,
	}
end

return M
