-- SPDX-License-Identifier: GPL-3.0-only
-- Decoupled PoE2 1.0 unallocated-keystone orphan-prune guard for Oracle's
-- `Entwined Realities` (`#32905` / `AscendancyDruid1Notable1`):
--   Half 1 (Medium -> Very Large 1260 radius override) was retired once pinned
--   upstream PoB2 v0.28.1 (`60e8e7c4`) natively shipped Very Large (`radiusIndex = 4`)
--   in `Data/ModCache.lua` and `TreeData/1_0/tree.lua`.
--   When loaded on an older engine (`< 0.28.0`) whose `1_0` tree reports
--   `radiusIndex < 4` (or an unreadable radius), this module emits an explicit
--   `engineWarnings` warning directing the user to run `pob2 update` (>= 0.28.0)
--   and reports `retired = false` (never falsely claiming `upstream_very_large`).
--   Half 2 remains active on `treeVersion == "1_0"`: upstream `Classes/PassiveSpec.lua:2193`
--   inside `PassiveSpec:BuildAllDependsAndPaths` still omits `self.allocNodes[keyNode.id]`
--   when checking `keystoneMap` radii during orphan pruning, which keeps disconnected
--   nodes alive inside an UNALLOCATED keystone's radius (including gear-only keystones).
--   Set `POB2_DISABLE_ENTWINED_REALITIES_SHIELD=1` to bypass this guard.
local M = {}

local NODE_ID = 32905
local STRING_ID = "AscendancyDruid1Notable1"
local NODE_NAME = "Entwined Realities"
local TARGET_TREE_VERSION = "1_0"
local TARGET_RADIUS_INDEX = 4
local MAX_PRUNE_CONVERGENCE_PASSES = 8
local unpack_fn = unpack or table.unpack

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

local function is_entwined_node(node)
	if type(node) ~= "table" then return false end
	if node.id == NODE_ID or node.skill == NODE_ID then return true end
	if node.stringId == STRING_ID then return true end
	local nm = node.dn or node.name
	return type(nm) == "string" and nm == NODE_NAME
		and type(node.ascendancyName) == "string" and node.ascendancyName ~= ""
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

local function extract_keystone_radius_from_modlist(ml)
	if type(ml) ~= "table" then return nil end
	local best = nil
	if type(ml.List) == "function" then
		local ok, entries = pcall(ml.List, ml, nil, "AllocateFromNodeRadius")
		if ok and type(entries) == "table" then
			for i = 1, #entries do
				local v = entries[i]
				if type(v) == "table" and v.from == "Keystone" and type(v.radiusIndex) == "number" then
					if best == nil or v.radiusIndex > best then best = v.radiusIndex end
				end
			end
			if best ~= nil then return best end
		end
	end
	for i = 1, #ml do
		local m = ml[i]
		if type(m) == "table" and m.name == "AllocateFromNodeRadius" and type(m.value) == "table"
			and m.value.from == "Keystone" and type(m.value.radiusIndex) == "number" then
			if best == nil or m.value.radiusIndex > best then best = m.value.radiusIndex end
		end
	end
	return best
end

local function read_native_radius_index(spec)
	if type(spec) ~= "table" then return nil end
	local nd = find_entwined_node(spec.nodes)
	if nd == nil and type(spec.tree) == "table" then
		nd = find_entwined_node(spec.tree.nodes)
	end
	return nd ~= nil and extract_keystone_radius_from_modlist(nd.modList) or nil
end

local function spec_has_entwined_allocated(spec)
	if type(spec) ~= "table" or type(spec.allocNodes) ~= "table" then return false end
	if spec.allocNodes[NODE_ID] ~= nil then return true end
	for _, nd in pairs(spec.allocNodes) do
		if is_entwined_node(nd) then return true end
	end
	return false
end

local function evaluate_spec_status(spec)
	local ver = get_tree_version(spec)
	local disabled = is_truthy_env("POB2_DISABLE_ENTWINED_REALITIES_SHIELD")
	local is_1_0 = ver == TARGET_TREE_VERSION
	local native_r = read_native_radius_index(spec)
	local allocated = spec_has_entwined_allocated(spec)
	local retired = (not disabled) and is_1_0 and native_r ~= nil and native_r >= TARGET_RADIUS_INDEX
	local reason
	local warning = nil
	if disabled then
		reason = "env_disabled"
	elseif ver == nil then
		reason = "awaiting_1_0_tree"
	elseif not is_1_0 then
		reason = "non_1_0_tree_version"
	elseif native_r == nil then
		reason = "upstream_radius_unreadable"
		warning = {
			issue = "#32905",
			code = "entwined_realities_radius_unreadable",
			severity = "warning",
			requiredRadiusIndex = TARGET_RADIUS_INDEX,
			allocatedInBuild = allocated,
			message = "Unable to verify Entwined Realities (#32905) radiusIndex on treeVersion=1_0; PoB2 <0.28.0 may drop jump-allocated nodes outside Medium radius. Run `pob2 update` to upgrade to PoB2 >= 0.28.0.",
		}
	elseif native_r < TARGET_RADIUS_INDEX then
		reason = "upstream_below_very_large"
		warning = {
			issue = "#32905",
			code = "entwined_realities_radius_below_very_large",
			severity = "warning",
			upstreamRadiusIndex = native_r,
			requiredRadiusIndex = TARGET_RADIUS_INDEX,
			allocatedInBuild = allocated,
			message = string.format(
				"Loaded PoB2 engine reports Entwined Realities (#32905) radiusIndex=%d (<4, Very Large 1260) on treeVersion=1_0; PoB2 <0.28.0 drops jump-allocated nodes outside Medium radius. Run `pob2 update` to upgrade to PoB2 >= 0.28.0.",
				native_r
			),
		}
	else
		reason = "upstream_very_large"
	end
	return {
		disabled = disabled,
		is_1_0 = is_1_0,
		native_r = native_r,
		allocated = allocated,
		retired = retired,
		reason = reason,
		warning = warning,
	}
end

function M.create(resolve_tab_class, host)
	local st = {
		installed = false,
		unallocKeystoneOrphansPruned = 0,
	}

	local function safe_get_build()
		if type(host) ~= "table" or type(host.get_build) ~= "function" then return nil end
		local ok, b = pcall(host.get_build, { rebuild = false, optional = true })
		return ok and type(b) == "table" and b or nil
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
			local res = orig_build(self, ...)
			if not in_reprune and type(self) == "table"
				and get_tree_version(self) == TARGET_TREE_VERSION
				and not is_truthy_env("POB2_DISABLE_ENTWINED_REALITIES_SHIELD")
				and spec_has_entwined_allocated(self) then
				local args, nargs = { ... }, select("#", ...)
				in_reprune = true
				pcall(function()
					for _ = 1, MAX_PRUNE_CONVERGENCE_PASSES do
						local pruned = prune_unallocated_keystone_orphans(self)
						if pruned <= 0 then break end
						orig_build(self, unpack_fn(args, 1, nargs))
					end
				end)
				in_reprune = false
			end
			return res
		end
		cls._pob2_entwined_realities_shield = true
		st.installed = true
		return true
	end

	local function active_spec()
		local b = safe_get_build()
		return type(b) == "table" and b.spec or nil
	end

	return {
		ensure_hooks = function()
			return wrap_passive_spec()
		end,
		get_warnings = function()
			local status = evaluate_spec_status(active_spec())
			return status.warning ~= nil and { status.warning } or {}
		end,
		get_diagnostics = function()
			local status = evaluate_spec_status(active_spec())
			return {
				installed = st.installed,
				overrideActive = false,
				entwined_realities_override_active = false,
				retired = status.retired,
				upstreamRadiusIndex = status.native_r,
				effectiveRadiusIndex = status.native_r,
				allocatedInBuild = status.allocated,
				unallocKeystoneOrphansPruned = st.unallocKeystoneOrphansPruned,
				orphanPruneGuardActive = status.is_1_0 and not status.disabled,
				reason = status.reason,
				warning = status.warning ~= nil and status.warning.message or nil,
			}
		end,
	}
end

return M
