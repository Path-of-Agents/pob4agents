-- SPDX-License-Identifier: GPL-3.0-only
-- Self-retiring PoE2 1.0.1 preview shield for Oracle's `Entwined Realities` (#32905):
--   Upgrades ONLY `Entwined Realities` (`AscendancyDruid1Notable1`) `AllocateFromNodeRadius`
--   from upstream 1.0.0 Medium (`radiusIndex = 2`, 966) to 1.0.1 Very Large (`radiusIndex = 4`,
--   1260 = 1500 * 0.84) without ever touching global `data.jewelRadius`, `data.jewelRadii`, or
--   `PassiveTreeJewelDistanceMultiplier`.
--   Auto-retires cleanly once upstream PoB2 natively parses `Entwined Realities` to
--   `radiusIndex >= 4` (zero duplicate `AllocateFromNodeRadius`, zero ModCache mutation).
--   Also closes an upstream `PassiveSpec:BuildAllDependsAndPaths` pruning gap where disconnected
--   nodes inside an UNALLOCATED keystone's radius could survive XML load when `#32905` is taken.
local M = {}

local NODE_ID = 32905
local STRING_ID = "AscendancyDruid1Notable1"
local NODE_NAME = "Entwined Realities"
local TARGET_RADIUS_INDEX = 4

local MEDIUM_LINE = "Non-Keystone Passive Skills in Medium Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree"
local VERY_LARGE_LINE = "Non-Keystone Passive Skills in Very Large Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree"
local MEDIUM_LINE_LOW = MEDIUM_LINE:lower()
local VERY_LARGE_LINE_LOW = VERY_LARGE_LINE:lower()

local function trim(s)
	return type(s) == "string" and (s:gsub("^%s+", ""):gsub("%s+$", "")) or ""
end

local function is_truthy_env(name)
	local raw = type(os) == "table" and type(os.getenv) == "function" and os.getenv(name) or nil
	local v = trim(raw):lower()
	return v == "1" or v == "true" or v == "yes" or v == "on"
end

local function make_very_large_mod()
	return {
		flags = 0,
		keywordFlags = 0,
		name = "AllocateFromNodeRadius",
		type = "LIST",
		value = {
			from = "Keystone",
			radiusIndex = TARGET_RADIUS_INDEX,
			to = { "Notable", "Normal" },
		},
	}
end

local function make_very_large_mod_list()
	return { make_very_large_mod() }
end

local function is_entwined_node(node)
	if type(node) ~= "table" then return false end
	if node.id == NODE_ID or node.skill == NODE_ID then return true end
	if node.stringId == STRING_ID then return true end
	local nm = node.dn or node.name
	return type(nm) == "string" and nm == NODE_NAME and type(node.ascendancyName) == "string" and node.ascendancyName ~= ""
end

local function find_entwined_node(nodes_tbl)
	if type(nodes_tbl) ~= "table" then return nil end
	local direct = nodes_tbl[NODE_ID]
	if is_entwined_node(direct) then return direct end
	for _, nd in pairs(nodes_tbl) do
		if is_entwined_node(nd) then return nd end
	end
	return nil
end

local function extract_keystone_radius_from_mod_array(list)
	if type(list) ~= "table" then return nil end
	local best = nil
	for i = 1, #list do
		local m = list[i]
		if type(m) == "table" and m.name == "AllocateFromNodeRadius" and type(m.value) == "table"
			and m.value.from == "Keystone" and type(m.value.radiusIndex) == "number" then
			if best == nil or m.value.radiusIndex > best then
				best = m.value.radiusIndex
			end
		end
	end
	return best
end

local function extract_keystone_radius_from_modlist(ml)
	if type(ml) ~= "table" then return nil end
	if type(ml.List) == "function" then
		local ok, entries = pcall(ml.List, ml, nil, "AllocateFromNodeRadius")
		if ok and type(entries) == "table" then
			local best = nil
			for i = 1, #entries do
				local v = entries[i]
				if type(v) == "table" and v.from == "Keystone" and type(v.radiusIndex) == "number" then
					if best == nil or v.radiusIndex > best then
						best = v.radiusIndex
					end
				end
			end
			if best ~= nil then return best end
		end
	end
	return extract_keystone_radius_from_mod_array(ml)
end

local function find_entwined_stat_line(node)
	if type(node) ~= "table" or type(node.sd) ~= "table" then return nil end
	for i = 1, #node.sd do
		local line = node.sd[i]
		if type(line) == "string" then
			local low = trim(line):lower()
			if low:find("non-keystone passive skills in ", 1, true)
				and low:find("allocated keystone passive skills can be allocated without being connected to your tree", 1, true) then
				return line
			end
		end
	end
	return nil
end

function M.create(resolve_tab_class, host)
	local st = {
		installed = false,
		overrideActive = false,
		retired = false,
		upstreamRadiusIndex = nil,
		effectiveRadiusIndex = nil,
		reason = "not_initialized",
		unallocKeystoneOrphansPruned = 0,
	}

	local orig_parse_mod = nil
	local orig_medium_cache = nil
	local orig_very_large_cache = nil
	local had_medium_cache = false
	local had_very_large_cache = false
	local cache_patched = false
	local parse_wrapped = false
	local orig_medium_radius = nil
	local orig_very_large_radius = nil
	local baseline_probed = false

	local function probe_raw_line_radius(line)
		if type(modLib) ~= "table" then return nil end
		local cache = modLib.parseModCache
		if type(cache) == "table" and type(cache[line]) == "table" then
			local r = extract_keystone_radius_from_mod_array(cache[line][1])
			if r ~= nil then return r end
		end
		local fn = orig_parse_mod or modLib.parseMod
		if type(fn) == "function" then
			local ok, list = pcall(fn, line)
			if ok then
				return extract_keystone_radius_from_mod_array(list)
			end
		end
		return nil
	end

	local function ensure_baseline_probed()
		if baseline_probed or type(modLib) ~= "table" then return end
		baseline_probed = true
		orig_parse_mod = modLib.parseMod
		local cache = modLib.parseModCache
		if type(cache) == "table" then
			had_medium_cache = cache[MEDIUM_LINE] ~= nil
			orig_medium_cache = cache[MEDIUM_LINE]
			had_very_large_cache = cache[VERY_LARGE_LINE] ~= nil
			orig_very_large_cache = cache[VERY_LARGE_LINE]
		end
		orig_medium_radius = probe_raw_line_radius(MEDIUM_LINE)
		orig_very_large_radius = probe_raw_line_radius(VERY_LARGE_LINE)
	end

	local function restore_mod_cache()
		if not cache_patched or type(modLib) ~= "table" or type(modLib.parseModCache) ~= "table" then
			cache_patched = false
			return
		end
		local cache = modLib.parseModCache
		cache[MEDIUM_LINE] = had_medium_cache and orig_medium_cache or nil
		cache[VERY_LARGE_LINE] = had_very_large_cache and orig_very_large_cache or nil
		cache_patched = false
	end

	local function patch_mod_cache_and_parser()
		if type(modLib) ~= "table" then return end
		if type(modLib.parseModCache) == "table" then
			modLib.parseModCache[MEDIUM_LINE] = { make_very_large_mod_list(), nil }
			modLib.parseModCache[VERY_LARGE_LINE] = { make_very_large_mod_list(), nil }
			cache_patched = true
		end
		if not parse_wrapped and type(orig_parse_mod) == "function" then
			parse_wrapped = true
			modLib.parseMod = function(line, isComb, ...)
				if st.overrideActive and type(line) == "string" then
					local low = trim(line):lower()
					if low == MEDIUM_LINE_LOW or low == VERY_LARGE_LINE_LOW then
						return make_very_large_mod_list(), nil
					end
				end
				return orig_parse_mod(line, isComb, ...)
			end
		end
	end

	local function upgrade_node_modlist(tree, node)
		if type(node) ~= "table" then return false end
		local cur_r = extract_keystone_radius_from_modlist(node.modList)
		if cur_r ~= nil and cur_r >= TARGET_RADIUS_INDEX then
			node._pob2_entwined_realities_patched = true
			return false
		end
		if type(tree) == "table" and type(tree.ProcessStats) == "function" and type(node.sd) == "table" then
			pcall(tree.ProcessStats, tree, node)
			local after_r = extract_keystone_radius_from_modlist(node.modList)
			if after_r ~= nil and after_r >= TARGET_RADIUS_INDEX then
				node._pob2_entwined_realities_patched = true
				return true
			end
		end
		-- Fallback for mock/unit trees without ProcessStats: replace AllocateFromNodeRadius in-place.
		if type(node.modList) == "table" then
			local replaced = false
			for i = 1, #node.modList do
				local m = node.modList[i]
				if type(m) == "table" and m.name == "AllocateFromNodeRadius" and type(m.value) == "table"
					and m.value.from == "Keystone" then
					m.value = {
						from = "Keystone",
						radiusIndex = TARGET_RADIUS_INDEX,
						to = { "Notable", "Normal" },
					}
					replaced = true
				end
			end
			if replaced then
				node._pob2_entwined_realities_patched = true
				return true
			end
		end
		return false
	end

	local function safe_get_build()
		if type(host) ~= "table" or type(host.get_build) ~= "function" then return nil end
		local ok, b = pcall(host.get_build, { rebuild = false, optional = true })
		return ok and type(b) == "table" and b or nil
	end

	local function collect_loaded_trees()
		local trees, seen = {}, {}
		local function add_tree(t)
			if type(t) == "table" and type(t.nodes) == "table" and not seen[t] then
				seen[t] = true
				trees[#trees + 1] = t
			end
		end
		local b = safe_get_build()
		if type(b) == "table" and type(b.spec) == "table" then
			add_tree(b.spec.tree)
		end
		local m = type(launch) == "table" and launch.main or nil
		if type(m) == "table" and type(m.tree) == "table" then
			for _, t in pairs(m.tree) do add_tree(t) end
		end
		return trees, b
	end

	local function inspect_node_upstream_radius(node)
		if type(node) ~= "table" then return nil end
		local line = find_entwined_stat_line(node)
		local mod_r = (not node._pob2_entwined_realities_patched)
			and extract_keystone_radius_from_modlist(node.modList) or nil
		if type(line) == "string" then
			local low = trim(line):lower()
			if low == VERY_LARGE_LINE_LOW then
				if orig_very_large_radius ~= nil then return orig_very_large_radius end
				if mod_r ~= nil then return mod_r end
				return 0
			elseif low == MEDIUM_LINE_LOW then
				if orig_medium_radius ~= nil then return orig_medium_radius end
				if mod_r ~= nil then return mod_r end
				return 2
			end
			if type(orig_parse_mod) == "function" and not cache_patched then
				local ok, list = pcall(orig_parse_mod, line)
				if ok then
					local r = extract_keystone_radius_from_mod_array(list)
					if r ~= nil then return r end
				end
			end
		end
		if mod_r ~= nil then return mod_r end
		return st.upstreamRadiusIndex
	end

	local function evaluate_and_sync(explicit_tree)
		if is_truthy_env("POB2_DISABLE_ENTWINED_REALITIES_SHIELD") then
			restore_mod_cache()
			st.overrideActive = false
			st.retired = false
			st.reason = "env_disabled"
			return false
		end

		ensure_baseline_probed()
		local trees, b = collect_loaded_trees()
		if type(explicit_tree) == "table" and type(explicit_tree.nodes) == "table" then
			local dup = false
			for i = 1, #trees do if trees[i] == explicit_tree then dup = true; break end end
			if not dup then trees[#trees + 1] = explicit_tree end
		end

		local detected_upstream = nil
		local saw_entwined_node = false
		for i = 1, #trees do
			local nd = find_entwined_node(trees[i].nodes)
			if nd ~= nil then
				saw_entwined_node = true
				local r = inspect_node_upstream_radius(nd)
				if r ~= nil then
					detected_upstream = r
					break
				end
			end
		end
		if not saw_entwined_node and orig_medium_radius ~= nil then
			detected_upstream = orig_medium_radius
		end

		if detected_upstream ~= nil and detected_upstream >= TARGET_RADIUS_INDEX then
			restore_mod_cache()
			st.overrideActive = false
			st.retired = true
			st.upstreamRadiusIndex = detected_upstream
			st.effectiveRadiusIndex = detected_upstream
			st.reason = "upstream_very_large"
			return false
		end

		if detected_upstream ~= nil and detected_upstream < TARGET_RADIUS_INDEX then
			st.overrideActive = true
			st.retired = false
			st.upstreamRadiusIndex = detected_upstream
			st.effectiveRadiusIndex = TARGET_RADIUS_INDEX
			st.reason = "active_1_0_1_very_large"
			patch_mod_cache_and_parser()
			for i = 1, #trees do
				local t = trees[i]
				local nd = find_entwined_node(t.nodes)
				if nd ~= nil then upgrade_node_modlist(t, nd) end
			end
			local spec = type(b) == "table" and b.spec or nil
			if type(spec) == "table" and type(spec.nodes) == "table" then
				local snd = find_entwined_node(spec.nodes)
				if snd ~= nil then
					local changed = upgrade_node_modlist(spec.tree, snd)
					if changed and type(spec.allocNodes) == "table" and spec.allocNodes[snd.id] ~= nil
						and type(spec.BuildAllDependsAndPaths) == "function" then
						pcall(spec.BuildAllDependsAndPaths, spec)
					end
				end
			end
			return true
		end

		-- No tree loaded yet and ModCache has no Medium entry; wait for tree load.
		st.overrideActive = false
		st.retired = false
		st.reason = "awaiting_tree"
		return false
	end

	local function spec_has_entwined_allocated(spec)
		if type(spec) ~= "table" or type(spec.allocNodes) ~= "table" then return false end
		if spec.allocNodes[NODE_ID] ~= nil then return true end
		for _, nd in pairs(spec.allocNodes) do
			if is_entwined_node(nd) then return true end
		end
		return false
	end

	local function prune_unallocated_keystone_orphans(spec)
		if not spec_has_entwined_allocated(spec) or type(spec.DeallocSingleNode) ~= "function" then
			return 0
		end
		local orphans = {}
		for _, nd in pairs(spec.allocNodes) do
			if type(nd) == "table"
				and nd.type ~= "ClassStart"
				and nd.type ~= "AscendClassStart"
				and not nd.isFreeAllocate
				and not nd.connectedToStart
				and (type(nd.intuitiveLeapLikesAffecting) ~= "table" or #nd.intuitiveLeapLikesAffecting == 0) then
				orphans[#orphans + 1] = nd
			end
		end
		for i = 1, #orphans do
			spec:DeallocSingleNode(orphans[i])
		end
		st.unallocKeystoneOrphansPruned = st.unallocKeystoneOrphansPruned + #orphans
		return #orphans
	end

	local function wrap_passive_spec()
		local cls = resolve_tab_class(PassiveSpecClass, "spec", "PassiveSpec")
		if type(cls) ~= "table" or type(cls.BuildAllDependsAndPaths) ~= "function" then
			return false
		end
		if cls._pob2_entwined_realities_shield then
			st.installed = true
			return true
		end
		local orig_build = cls.BuildAllDependsAndPaths
		local in_reprune = false
		cls.BuildAllDependsAndPaths = function(self, ...)
			evaluate_and_sync(type(self) == "table" and self.tree or nil)
			local res = orig_build(self, ...)
			if not in_reprune and type(self) == "table" then
				local pruned = prune_unallocated_keystone_orphans(self)
				if pruned > 0 then
					in_reprune = true
					local ok_re, err_re = pcall(orig_build, self, ...)
					in_reprune = false
					if not ok_re then error(err_re, 0) end
				end
			end
			return res
		end
		cls._pob2_entwined_realities_shield = true
		st.installed = true
		return true
	end

	local function is_allocated_in_active_build()
		local b = safe_get_build()
		return spec_has_entwined_allocated(type(b) == "table" and b.spec or nil)
	end

	local function is_active_for_build()
		return st.overrideActive == true and is_allocated_in_active_build()
	end

	return {
		ensure_hooks = function()
			evaluate_and_sync(nil)
			return wrap_passive_spec()
		end,
		attach_diagnostics = function(method, result)
			if method == "get_tree_state" and type(result) == "table" and is_active_for_build() then
				result.entwinedRealitiesOverrideActive = true
			end
		end,
		is_active_for_build = is_active_for_build,
		get_diagnostics = function()
			return {
				installed = st.installed,
				overrideActive = st.overrideActive,
				entwined_realities_override_active = st.overrideActive,
				retired = st.retired,
				upstreamRadiusIndex = st.upstreamRadiusIndex,
				effectiveRadiusIndex = st.effectiveRadiusIndex,
				allocatedInBuild = is_allocated_in_active_build(),
				unallocKeystoneOrphansPruned = st.unallocKeystoneOrphansPruned,
				reason = st.reason,
			}
		end,
	}
end

return M
