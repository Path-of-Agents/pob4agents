-- SPDX-License-Identifier: GPL-3.0-only
-- Self-retiring PoE2 1.0.1 preview shield for Oracle's `Entwined Realities` (#32905):
--   Strictly gated to `treeVersion == "1_0"` (never touches 0_4, 0_5, or unknown trees).
--   Upgrades ONLY `Entwined Realities` (`AscendancyDruid1Notable1`) `AllocateFromNodeRadius`
--   from upstream 1.0.0 Medium (`radiusIndex = 2`, 966) to 1.0.1 Very Large (`radiusIndex = 4`,
--   1260 = 1500 * 0.84) via targeted per-node patching (zero mutation of global
--   `data.jewelRadius`, `data.jewelRadii`, `PassiveTreeJewelDistanceMultiplier`,
--   `modLib.parseMod`, or `modLib.parseModCache`).
--   Auto-retires its radius override cleanly once upstream PoB2 natively parses `Entwined Realities`
--   to `radiusIndex >= 4` (zero duplicate `AllocateFromNodeRadius`, zero `[1.0.1 preview]` notice).
--   Independently guards `1_0` builds with `#32905` allocated against upstream
--   `PassiveSpec:BuildAllDependsAndPaths` (missing `self.allocNodes[keyNode.id]` check), pruning
--   disconnected nodes kept alive only by an UNALLOCATED keystone's radius; auto-no-ops once
--   upstream patches `PassiveSpec.lua` (never runs when env-disabled or on non-`1_0` trees).
local M = {}

local NODE_ID = 32905
local STRING_ID = "AscendancyDruid1Notable1"
local NODE_NAME = "Entwined Realities"
local TARGET_TREE_VERSION = "1_0"
local TARGET_RADIUS_INDEX = 4
local MAX_PRUNE_CONVERGENCE_PASSES = 8

local function trim(s)
	return type(s) == "string" and (s:gsub("^%s+", ""):gsub("%s+$", "")) or ""
end

local function is_truthy_env(name)
	local raw = type(os) == "table" and type(os.getenv) == "function" and os.getenv(name) or nil
	local v = trim(raw):lower()
	return v == "1" or v == "true" or v == "yes" or v == "on"
end

local function get_tree_version(obj)
	if type(obj) ~= "table" then return nil end
	if type(obj.treeVersion) == "string" and obj.treeVersion ~= "" then
		return obj.treeVersion
	end
	if type(obj.tree) == "table" and type(obj.tree.treeVersion) == "string" and obj.tree.treeVersion ~= "" then
		return obj.tree.treeVersion
	end
	return nil
end

local function make_very_large_mod(source)
	return {
		flags = 0,
		keywordFlags = 0,
		name = "AllocateFromNodeRadius",
		type = "LIST",
		source = source,
		value = {
			from = "Keystone",
			radiusIndex = TARGET_RADIUS_INDEX,
			to = { "Notable", "Normal" },
		},
	}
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

local function probe_line_radius_readonly(line)
	if type(line) ~= "string" or type(modLib) ~= "table" then return nil end
	local cache = modLib.parseModCache
	if type(cache) == "table" and type(cache[line]) == "table" then
		local r = extract_keystone_radius_from_mod_array(cache[line][1])
		if r ~= nil then return r end
	end
	if type(modLib.parseMod) == "function" then
		local ok, list = pcall(modLib.parseMod, line)
		if ok then
			return extract_keystone_radius_from_mod_array(list)
		end
	end
	return nil
end

local function inspect_pristine_node_radius(node)
	if type(node) ~= "table" then return nil end
	if type(node._pob2_entwined_realities_upstream_radius) == "number" then
		return node._pob2_entwined_realities_upstream_radius
	end
	if not node._pob2_entwined_realities_patched then
		local r = extract_keystone_radius_from_modlist(node.modList)
		if r ~= nil then
			node._pob2_entwined_realities_upstream_radius = r
			return r
		end
	end
	local line = find_entwined_stat_line(node)
	if type(line) == "string" then
		local r = probe_line_radius_readonly(line)
		if r ~= nil then
			node._pob2_entwined_realities_upstream_radius = r
			return r
		end
		return 0
	end
	return nil
end

local function apply_very_large_mod_to_node(node)
	if type(node) ~= "table" or type(node.modList) ~= "table" then return false end
	local cur_r = extract_keystone_radius_from_modlist(node.modList)
	if cur_r ~= nil and cur_r >= TARGET_RADIUS_INDEX then
		node._pob2_entwined_realities_patched = true
		return false
	end
	local saved_mods = {}
	local replaced = false
	for i = 1, #node.modList do
		local m = node.modList[i]
		if type(m) == "table" and m.name == "AllocateFromNodeRadius" and type(m.value) == "table"
			and m.value.from == "Keystone" then
			saved_mods[i] = m
			-- Assign a fresh table so shared/cached mod objects are never mutated.
			node.modList[i] = make_very_large_mod(m.source)
			replaced = true
		end
	end
	if not replaced then
		local fresh = make_very_large_mod(node.id and ("Tree:" .. tostring(node.id)) or nil)
		if type(node.modList.AddMod) == "function" then
			node.modList:AddMod(fresh)
		else
			node.modList[#node.modList + 1] = fresh
		end
		node._pob2_entwined_realities_appended_index = #node.modList
		node._pob2_entwined_realities_saved_mods = nil
	else
		node._pob2_entwined_realities_saved_mods = saved_mods
		node._pob2_entwined_realities_appended_index = nil
	end
	node._pob2_entwined_realities_patched = true
	return true
end

local function restore_patched_node(node)
	if type(node) ~= "table" or not node._pob2_entwined_realities_patched then
		return false
	end
	if type(node.modList) == "table" then
		if type(node._pob2_entwined_realities_saved_mods) == "table" then
			for idx, orig_mod in pairs(node._pob2_entwined_realities_saved_mods) do
				node.modList[idx] = orig_mod
			end
		elseif type(node._pob2_entwined_realities_appended_index) == "number" then
			local idx = node._pob2_entwined_realities_appended_index
			local cur = node.modList[idx]
			if type(cur) == "table" and cur.name == "AllocateFromNodeRadius" then
				table.remove(node.modList, idx)
			end
		end
	end
	node._pob2_entwined_realities_patched = false
	node._pob2_entwined_realities_saved_mods = nil
	node._pob2_entwined_realities_appended_index = nil
	return true
end

function M.create(resolve_tab_class, host)
	local st = {
		installed = false,
		overrideActive = false,
		retired = false,
		upstreamRadiusIndex = nil,
		effectiveRadiusIndex = nil,
		activeTreeVersion = nil,
		reason = "not_initialized",
		unallocKeystoneOrphansPruned = 0,
	}

	local function safe_get_build()
		if type(host) ~= "table" or type(host.get_build) ~= "function" then return nil end
		local ok, b = pcall(host.get_build, { rebuild = false, optional = true })
		return ok and type(b) == "table" and b or nil
	end

	local function collect_1_0_trees(explicit_tree)
		local trees, seen = {}, {}
		local function add_if_1_0(t)
			if type(t) == "table" and type(t.nodes) == "table"
				and get_tree_version(t) == TARGET_TREE_VERSION and not seen[t] then
				seen[t] = true
				trees[#trees + 1] = t
			end
		end
		add_if_1_0(explicit_tree)
		local b = safe_get_build()
		if type(b) == "table" and type(b.spec) == "table" then
			add_if_1_0(b.spec.tree)
		end
		local m = type(launch) == "table" and launch.main or nil
		if type(m) == "table" and type(m.tree) == "table" then
			for ver_key, t in pairs(m.tree) do
				if type(t) == "table" and (get_tree_version(t) == TARGET_TREE_VERSION
					or (get_tree_version(t) == nil and ver_key == TARGET_TREE_VERSION)) then
					if type(t.nodes) == "table" and not seen[t] then
						seen[t] = true
						trees[#trees + 1] = t
					end
				end
			end
		end
		return trees, b
	end

	local function post_process_stats(tree, node)
		if get_tree_version(tree) ~= TARGET_TREE_VERSION or not is_entwined_node(node) then
			return
		end
		node._pob2_entwined_realities_patched = false
		node._pob2_entwined_realities_saved_mods = nil
		node._pob2_entwined_realities_appended_index = nil
		local upstream_r = extract_keystone_radius_from_modlist(node.modList)
		if upstream_r == nil and find_entwined_stat_line(node) ~= nil then
			upstream_r = 0
		end
		if upstream_r ~= nil then
			node._pob2_entwined_realities_upstream_radius = upstream_r
		end

		if is_truthy_env("POB2_DISABLE_ENTWINED_REALITIES_SHIELD") then
			st.overrideActive = false
			st.retired = false
			st.upstreamRadiusIndex = upstream_r
			st.effectiveRadiusIndex = upstream_r
			st.activeTreeVersion = TARGET_TREE_VERSION
			st.reason = "env_disabled"
			return
		end
		if upstream_r ~= nil and upstream_r >= TARGET_RADIUS_INDEX then
			st.overrideActive = false
			st.retired = true
			st.upstreamRadiusIndex = upstream_r
			st.effectiveRadiusIndex = upstream_r
			st.activeTreeVersion = TARGET_TREE_VERSION
			st.reason = "upstream_very_large"
			return
		end
		if upstream_r ~= nil and upstream_r < TARGET_RADIUS_INDEX then
			apply_very_large_mod_to_node(node)
			st.overrideActive = true
			st.retired = false
			st.upstreamRadiusIndex = upstream_r
			st.effectiveRadiusIndex = TARGET_RADIUS_INDEX
			st.activeTreeVersion = TARGET_TREE_VERSION
			st.reason = "active_1_0_1_very_large"
		end
	end

	local function wrap_process_stats_target(target)
		if type(target) ~= "table" or type(target.ProcessStats) ~= "function" then
			return false
		end
		if target._pob2_entwined_realities_proc_wrapped then
			return true
		end
		local orig_process = target.ProcessStats
		target.ProcessStats = function(self, node, startIndex, ...)
			local res = orig_process(self, node, startIndex, ...)
			pcall(post_process_stats, self, node)
			return res
		end
		target._pob2_entwined_realities_proc_wrapped = true
		return true
	end

	local function ensure_tree_process_stats_wrapped(tree_sample)
		local cls = nil
		if type(PassiveTreeClass) == "table" then
			cls = PassiveTreeClass
		elseif type(resolve_tab_class) == "function" then
			cls = resolve_tab_class(nil, "tree", "PassiveTree")
		end
		if type(cls) == "table" and wrap_process_stats_target(cls) then
			return true
		end
		if type(tree_sample) == "table" then
			local mt = getmetatable(tree_sample)
			local idx = type(mt) == "table" and mt.__index or nil
			if type(idx) == "table" and wrap_process_stats_target(idx) then
				return true
			end
			if rawget(tree_sample, "ProcessStats") ~= nil and wrap_process_stats_target(tree_sample) then
				return true
			end
		end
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

	local function evaluate_and_sync(explicit_spec, from_build_wrapper)
		local b = safe_get_build()
		local active_spec = (type(explicit_spec) == "table" and explicit_spec)
			or (type(b) == "table" and type(b.spec) == "table" and b.spec)
			or nil
		local active_tree = type(active_spec) == "table" and active_spec.tree or nil
		local active_ver = get_tree_version(active_spec) or get_tree_version(active_tree)

		ensure_tree_process_stats_wrapped(active_tree)

		if is_truthy_env("POB2_DISABLE_ENTWINED_REALITIES_SHIELD") then
			local trees_1_0 = collect_1_0_trees(active_tree)
			local restored_upstream = nil
			for i = 1, #trees_1_0 do
				local nd = find_entwined_node(trees_1_0[i].nodes)
				if nd ~= nil then
					restore_patched_node(nd)
					local r = inspect_pristine_node_radius(nd)
					if r ~= nil and restored_upstream == nil then restored_upstream = r end
				end
			end
			if type(active_spec) == "table" and type(active_spec.nodes) == "table" then
				local snd = find_entwined_node(active_spec.nodes)
				if snd ~= nil then
					restore_patched_node(snd)
					local r = inspect_pristine_node_radius(snd)
					if r ~= nil and restored_upstream == nil then restored_upstream = r end
				end
			end
			st.overrideActive = false
			st.retired = false
			st.activeTreeVersion = active_ver
			if restored_upstream ~= nil then
				st.upstreamRadiusIndex = restored_upstream
				st.effectiveRadiusIndex = restored_upstream
			end
			st.reason = "env_disabled"
			return false
		end

		if active_ver ~= nil and active_ver ~= TARGET_TREE_VERSION then
			local spec_r = nil
			if type(active_spec) == "table" and type(active_spec.nodes) == "table" then
				spec_r = inspect_pristine_node_radius(find_entwined_node(active_spec.nodes))
			end
			if spec_r == nil and type(active_tree) == "table" and type(active_tree.nodes) == "table" then
				spec_r = inspect_pristine_node_radius(find_entwined_node(active_tree.nodes))
			end
			st.overrideActive = false
			st.retired = false
			st.activeTreeVersion = active_ver
			st.upstreamRadiusIndex = spec_r
			st.effectiveRadiusIndex = spec_r
			st.reason = "non_1_0_tree_version"
			return false
		end

		local trees_1_0 = collect_1_0_trees(active_tree)
		for i = 1, #trees_1_0 do
			ensure_tree_process_stats_wrapped(trees_1_0[i])
		end

		local detected_upstream = nil
		for i = 1, #trees_1_0 do
			local nd = find_entwined_node(trees_1_0[i].nodes)
			if nd ~= nil then
				local r = inspect_pristine_node_radius(nd)
				if r ~= nil then
					detected_upstream = r
					break
				end
			end
		end
		if detected_upstream == nil and active_ver == TARGET_TREE_VERSION
			and type(active_spec) == "table" and type(active_spec.nodes) == "table" then
			local snd = find_entwined_node(active_spec.nodes)
			if snd ~= nil then
				detected_upstream = inspect_pristine_node_radius(snd)
			end
		end

		if detected_upstream == nil then
			st.overrideActive = false
			st.retired = false
			st.activeTreeVersion = active_ver
			st.reason = "awaiting_1_0_tree"
			return false
		end

		if detected_upstream >= TARGET_RADIUS_INDEX then
			st.overrideActive = false
			st.retired = true
			st.upstreamRadiusIndex = detected_upstream
			st.effectiveRadiusIndex = detected_upstream
			st.activeTreeVersion = TARGET_TREE_VERSION
			st.reason = "upstream_very_large"
			return false
		end

		st.overrideActive = true
		st.retired = false
		st.upstreamRadiusIndex = detected_upstream
		st.effectiveRadiusIndex = TARGET_RADIUS_INDEX
		st.activeTreeVersion = TARGET_TREE_VERSION
		st.reason = "active_1_0_1_very_large"

		for i = 1, #trees_1_0 do
			local nd = find_entwined_node(trees_1_0[i].nodes)
			if nd ~= nil then apply_very_large_mod_to_node(nd) end
		end
		if type(active_spec) == "table" and get_tree_version(active_spec) == TARGET_TREE_VERSION
			and type(active_spec.nodes) == "table" then
			local snd = find_entwined_node(active_spec.nodes)
			if snd ~= nil then
				local changed = apply_very_large_mod_to_node(snd)
				if changed and not from_build_wrapper and spec_has_entwined_allocated(active_spec)
					and type(active_spec.BuildAllDependsAndPaths) == "function" then
					pcall(active_spec.BuildAllDependsAndPaths, active_spec)
				end
			end
		end
		return true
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
			local ok_sync = pcall(evaluate_and_sync, self, true)
			local res = orig_build(self, ...)
			if ok_sync and not in_reprune and type(self) == "table" then
				local spec_ver = get_tree_version(self)
				if spec_ver == TARGET_TREE_VERSION
					and (st.overrideActive == true or st.retired == true)
					and not is_truthy_env("POB2_DISABLE_ENTWINED_REALITIES_SHIELD")
					and spec_has_entwined_allocated(self) then
					local args, nargs = { ... }, select("#", ...)
					in_reprune = true
					pcall(function()
						for _ = 1, MAX_PRUNE_CONVERGENCE_PASSES do
							local pruned = prune_unallocated_keystone_orphans(self)
							if pruned <= 0 then break end
							orig_build(self, unpack(args, 1, nargs))
						end
					end)
					in_reprune = false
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
		local b = safe_get_build()
		local spec = type(b) == "table" and b.spec or nil
		if type(spec) ~= "table" then return false end
		pcall(evaluate_and_sync, spec, true)
		return st.overrideActive == true
			and not st.retired
			and get_tree_version(spec) == TARGET_TREE_VERSION
			and not is_truthy_env("POB2_DISABLE_ENTWINED_REALITIES_SHIELD")
			and spec_has_entwined_allocated(spec)
	end

	return {
		ensure_hooks = function()
			pcall(evaluate_and_sync, nil, false)
			return wrap_passive_spec()
		end,
		attach_diagnostics = function(method, result)
			if method == "get_tree_state" and type(result) == "table" and is_active_for_build() then
				result.entwinedRealitiesOverrideActive = true
			end
		end,
		is_active_for_build = is_active_for_build,
		get_diagnostics = function()
			local b = safe_get_build()
			local spec = type(b) == "table" and b.spec or nil
			if type(spec) == "table" then
				pcall(evaluate_and_sync, spec, true)
			end
			return {
				installed = st.installed,
				overrideActive = st.overrideActive,
				entwined_realities_override_active = st.overrideActive,
				retired = st.retired,
				upstreamRadiusIndex = st.upstreamRadiusIndex,
				effectiveRadiusIndex = st.effectiveRadiusIndex,
				allocatedInBuild = is_allocated_in_active_build(),
				unallocKeystoneOrphansPruned = st.unallocKeystoneOrphansPruned,
				orphanPruneGuardActive = (st.activeTreeVersion == TARGET_TREE_VERSION)
					and (st.overrideActive == true or st.retired == true)
					and not is_truthy_env("POB2_DISABLE_ENTWINED_REALITIES_SHIELD"),
				reason = st.reason,
			}
		end,
	}
end

return M
