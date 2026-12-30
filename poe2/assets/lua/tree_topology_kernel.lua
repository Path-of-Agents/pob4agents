-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Runtime Passive Tree Topology RPC (`get_tree_topology`).
-- Returns deterministic array of passive nodes aligned with `analyzer/src/jewel/topology.ts`,
-- avoiding on-disk `tree.lua` regex reparsing while remaining 100% dynamic across tree versions.
local H = require("pob_host")
local U = require("tree_unlock_constraint")
local M = {}

local topology_cache = {}

local function active_locale_key()
	if type(PobToolsGetTranslate) == "function" and not PobToolsGetTranslate() then return "en" end
	local zt = type(package.loaded.zh_translate) == "table" and package.loaded.zh_translate or nil
	if zt and type(zt.ensure_dict_loaded) == "function" then zt.ensure_dict_loaded() end
	local loc = nil
	if type(PobToolsGetLocale) == "function" then
		loc = PobToolsGetLocale()
	elseif zt and type(zt.get_locale) == "function" then
		loc = zt.get_locale()
	end
	if type(loc) == "table" then
		if loc.translate == false or loc.lang == "en" then return "en" end
		if type(loc.lang) == "string" and loc.lang ~= "" then
			return loc.lang .. ":" .. (loc.dictLoaded == true and "1" or "0") .. ":" .. tostring(loc.cnOverrideRev or 0)
		end
	end
	return (type(PobToolsTranslateDisplay) == "function") and "zh" or "en"
end

local function tr_zh(s)
	if type(s) ~= "string" or s == "" or type(PobToolsTranslateDisplay) ~= "function" then return nil end
	local zh = PobToolsTranslateDisplay(s)
	return (type(zh) == "string" and zh ~= "" and zh ~= s) and zh or nil
end

local function restore_jewel_radii(ver)
	if type(ver) == "string" and ver ~= "" and type(data) == "table" and type(data.setJewelRadiiGlobally) == "function" then
		return pcall(data.setJewelRadiiGlobally, ver)
	end
	return true, nil
end

local function select_radii_from_versions(tree_ver)
	if type(data) ~= "table" or type(data.jewelRadii) ~= "table" or type(tree_ver) ~= "string" then
		return nil
	end
	local t_maj, t_min = tree_ver:match("(%d+)_(%d+)")
	t_maj, t_min = tonumber(t_maj), tonumber(t_min)
	if t_maj == nil or t_min == nil then
		return nil
	end
	local s_maj, s_min = nil, nil
	for version, tbl in pairs(data.jewelRadii) do
		if type(version) == "string" and type(tbl) == "table" then
			local j_maj, j_min = version:match("(%d+)_(%d+)")
			j_maj, j_min = tonumber(j_maj), tonumber(j_min)
			if j_maj ~= nil and j_min ~= nil then
				if (j_maj < t_maj) or (j_maj == t_maj and j_min <= t_min) then
					if s_maj == nil or (j_maj > s_maj) or (j_maj == s_maj and j_min > s_min) then
						s_maj, s_min = j_maj, j_min
					end
				end
			end
		end
	end
	if s_maj ~= nil and s_min ~= nil then
		local matched = data.jewelRadii[s_maj .. "_" .. s_min]
		if type(matched) == "table" and #matched > 0 then
			return matched
		end
	end
	return nil
end

local function extract_jewel_radii(tree_ver, is_active_tree)
	if type(data) ~= "table" then
		return nil, nil
	end
	local src = nil
	if is_active_tree and type(data.jewelRadius) == "table" and #data.jewelRadius > 0 then
		src = data.jewelRadius
	else
		src = select_radii_from_versions(tree_ver)
		if src == nil and type(data.jewelRadius) == "table" and #data.jewelRadius > 0 then
			src = data.jewelRadius
		end
	end
	local mult = (
		type(data.gameConstants) == "table"
		and type(data.gameConstants["PassiveTreeJewelDistanceMultiplier"]) == "number"
		and data.gameConstants["PassiveTreeJewelDistanceMultiplier"] > 0
	) and data.gameConstants["PassiveTreeJewelDistanceMultiplier"] or 1
	if type(src) ~= "table" then
		local fallback_max = (
			is_active_tree
			and type(data.maxJewelRadius) == "number"
			and data.maxJewelRadius > 0
		) and data.maxJewelRadius or nil
		return nil, fallback_max
	end
	local radii = {}
	local max_effective = 0
	for index, info in ipairs(src) do
		if type(info) == "table" and type(info.outer) == "number" and info.outer > 0 then
			local inner = (type(info.inner) == "number" and info.inner >= 0) and info.inner or 0
			local outer = info.outer
			local eff_inner = inner * mult
			local eff_outer = outer * mult
			if eff_outer > max_effective then
				max_effective = eff_outer
			end
			radii[#radii + 1] = {
				index = index,
				label = type(info.label) == "string" and info.label or "",
				inner = inner,
				outer = outer,
				effectiveInner = eff_inner,
				effectiveOuter = eff_outer,
			}
		end
	end
	if #radii == 0 then
		return nil, nil
	end
	if is_active_tree and type(data.maxJewelRadius) == "number" and data.maxJewelRadius > max_effective then
		max_effective = data.maxJewelRadius
	end
	return radii, max_effective
end

local function normalize_classes_start(raw)
	if type(raw) ~= "table" then return nil end
	local out, seen = {}, {}
	for _, v in pairs(raw) do
		if type(v) == "string" then
			local trimmed = v:match("^%s*(.-)%s*$")
			if trimmed ~= "" and not seen[trimmed] then
				seen[trimmed] = true
				out[#out + 1] = trimmed
			end
		end
	end
	if #out == 0 then return nil end
	table.sort(out)
	return out
end

local function resolve_switchable_option(node, cur_class, cur_asc)
	if node.isSwitchable ~= true or type(node.options) ~= "table" then
		return nil
	end
	if cur_class ~= "" and type(node.options[cur_class]) == "table" then
		return node.options[cur_class]
	end
	if cur_asc ~= "" and type(node.options[cur_asc]) == "table" then
		return node.options[cur_asc]
	end
	return nil
end

local function resolve_tree_and_version(params)
	local b = H.get_build({ rebuild = false, optional = true })
	local spec = b and b.spec or nil
	local cur_ver = (type(spec) == "table" and type(spec.treeVersion) == "string" and spec.treeVersion ~= "")
		and spec.treeVersion or nil
	local req_ver = type(params) == "table" and type(params.version) == "string" and params.version ~= "" and params.version or nil
	if (not req_ver or req_ver == cur_ver) and type(spec) == "table" and type(spec.tree) == "table" and type(spec.tree.nodes) == "table" then
		return spec.tree, tostring(cur_ver or latestTreeVersion or "runtime"), true, spec
	end
	local base_ver = cur_ver
		or (type(latestTreeVersion) == "string" and latestTreeVersion ~= "" and latestTreeVersion or nil)
	local ver = req_ver or base_ver or "runtime"
	local is_active = (base_ver == nil or base_ver == ver)
	local m = type(launch) == "table" and launch.main or nil
	if type(m) == "table" and type(m.tree) == "table" then
		local cached_tree = m.tree[ver]
		if type(cached_tree) == "table" and type(cached_tree.nodes) == "table" then
			local matched_spec = (type(spec) == "table" and spec.tree == cached_tree) and spec or nil
			return cached_tree, tostring(ver), is_active, matched_spec
		end
	end
	if type(m) == "table" and type(m.LoadTree) == "function" then
		local ok, loaded = pcall(m.LoadTree, m, ver)
		local restore_ok, restore_err = true, nil
		if base_ver ~= nil and base_ver ~= ver then
			restore_ok, restore_err = restore_jewel_radii(base_ver)
		end
		if not ok then
			if not restore_ok then
				error(
					tostring(loaded)
						.. "; failed to restore jewel radii for "
						.. tostring(base_ver)
						.. ": "
						.. tostring(restore_err),
					0
				)
			end
			error(loaded, 0)
		end
		if not restore_ok then
			error(
				"failed to restore jewel radii for "
					.. tostring(base_ver)
					.. " after loading tree "
					.. tostring(ver)
					.. ": "
					.. tostring(restore_err),
				0
			)
		end
		if type(loaded) == "table" and type(loaded.nodes) == "table" then
			local matched_spec = (type(spec) == "table" and spec.tree == loaded) and spec or nil
			return loaded, tostring(ver), is_active, matched_spec
		end
	end
	if not req_ver and type(spec) == "table" and type(spec.tree) == "table" and type(spec.tree.nodes) == "table" then
		return spec.tree, tostring(cur_ver or ver), true, spec
	end
	error("PoB2 passive tree unavailable for version " .. tostring(ver), 0)
end

local function build_topology_payload(tree, tree_ver, is_active_tree, active_spec)
	local group_index = {}
	for gid, grp in pairs(tree.groups or {}) do
		if type(gid) == "number" and type(grp) == "table" then
			group_index[grp] = gid
		end
	end

	local valid_ids, sorted_ids = {}, {}
	for id, node in pairs(tree.nodes or {}) do
		if type(id) == "number" and id > 0 and type(node) == "table"
			and node.type ~= "OnlyImage" and node.isOnlyImage ~= true
			and type(node.x) == "number" and type(node.y) == "number" then
			valid_ids[id] = true
			sorted_ids[#sorted_ids + 1] = id
		end
	end
	table.sort(sorted_ids)

	local sockets = type(tree.sockets) == "table" and tree.sockets or {}
	local spec_nodes = (type(active_spec) == "table" and type(active_spec.nodes) == "table") and active_spec.nodes or nil
	local desecrated_nodes = (type(active_spec) == "table" and type(active_spec.desecratedNodes) == "table")
		and active_spec.desecratedNodes or nil
	local cur_class = (type(active_spec) == "table" and type(active_spec.curClassName) == "string") and active_spec.curClassName or ""
	local cur_asc = (type(active_spec) == "table" and type(active_spec.curAscendClassName) == "string") and active_spec.curAscendClassName or ""
	local nodes = {}
	for idx = 1, #sorted_ids do
		local id = sorted_ids[idx]
		local node = tree.nodes[id]
		local spec_node = spec_nodes and spec_nodes[id] or nil
		local eff_node = (type(spec_node) == "table") and spec_node or node
		local name = tostring(eff_node.dn or eff_node.name or node.dn or node.name or "")
		local low_name = name:lower()
		local ntype = tostring(eff_node.type or node.type or "Normal")
		local sw_opt = (active_spec ~= nil) and resolve_switchable_option(node, cur_class, cur_asc) or nil
		local asc_name = (type(sw_opt) == "table" and type(sw_opt.ascendancyName) == "string" and sw_opt.ascendancyName ~= "" and sw_opt.ascendancyName)
			or (type(eff_node.ascendancyName) == "string" and eff_node.ascendancyName ~= "" and eff_node.ascendancyName)
			or (type(node.ascendancyName) == "string" and node.ascendancyName ~= "" and node.ascendancyName)
			or nil
		local is_asc = asc_name ~= nil and true or false
		local is_jewel = (not is_asc) and (low_name ~= "charm socket") and (
			ntype == "Socket" or node.isJewelSocket == true or sockets[id] ~= nil or low_name == "jewel socket"
		) and true or false
		local is_keystone = (ntype == "Keystone" or node.isKeystone == true) and true or false
		local is_notable = (ntype == "Notable" or node.isNotable == true) and true or false
		local class_start_for = normalize_classes_start(node.classesStart or eff_node.classesStart)
		local is_class_start = (ntype == "ClassStart" or class_start_for ~= nil or node.classesStart ~= nil or node.classStartIndex ~= nil) and true or false
		local is_asc_start = (ntype == "AscendClassStart" or node.isAscendancyStart == true) and true or false
		local is_switchable = (node.isSwitchable == true or eff_node.isSwitchable == true) and true or false
		local gid = (type(node.g) == "number" and math.floor(node.g))
			or (type(node.group) == "number" and math.floor(node.group))
			or (type(node.group) == "table" and group_index[node.group])
			or -1

		local stats = {}
		local sd_src = (type(eff_node.sd) == "table" and eff_node.sd)
			or (type(node.sd) == "table" and node.sd)
			or nil
		if sd_src ~= nil then
			for i = 1, #sd_src do
				if type(sd_src[i]) == "string" then stats[#stats + 1] = sd_src[i] end
			end
		end

		local neighbors, seen_nb = {}, {}
		if type(node.linkedId) == "table" then
			for i = 1, #node.linkedId do
				local nb = node.linkedId[i]
				if type(nb) == "number" and nb ~= id and valid_ids[nb] and not seen_nb[nb] then
					seen_nb[nb] = true
					neighbors[#neighbors + 1] = nb
				end
			end
			table.sort(neighbors)
		end

		local entry = {
			id = id,
			name = name,
			type = ntype,
			x = node.x,
			y = node.y,
			isJewelSocket = is_jewel,
			isKeystone = is_keystone,
			isNotable = is_notable,
			isClassStart = is_class_start,
			isAscendancyStart = is_asc_start,
			isAscendancy = is_asc,
			switchable = is_switchable,
			group = gid,
			stats = stats,
			neighbors = neighbors,
		}
		if class_start_for ~= nil then
			entry.classStartFor = class_start_for
		end
		local name_zh = tr_zh(name)
		if name_zh ~= nil then
			entry.nameZh = name_zh
		end
		if is_asc then
			entry.ascendancyName = asc_name
		end
		local unlock_constraint = U.serialize_unlock_constraint(node)
		if unlock_constraint ~= nil then
			entry.unlockConstraint = unlock_constraint
		end
		if node.noRadius == true then
			entry.noRadius = true
		end
		if type(node.hash) == "string" and node.hash ~= "" then
			entry.hash = node.hash
		end
		if type(spec_node) == "table" then
			local conq_type = (type(spec_node.conquerorType) == "string" and spec_node.conquerorType ~= "" and spec_node.conquerorType)
				or (type(spec_node.conqueredBy) == "table" and type(spec_node.conqueredBy.conqueror) == "table"
					and type(spec_node.conqueredBy.conqueror.type) == "string" and spec_node.conqueredBy.conqueror.type ~= ""
					and spec_node.conqueredBy.conqueror.type)
				or nil
			if conq_type ~= nil then
				entry.conquerorType = conq_type
			end
			if desecrated_nodes ~= nil and desecrated_nodes[id] ~= nil then
				entry.desecrated = true
			end
			if spec_node.conqueredBy ~= nil then
				local orig_name = tostring(node.dn or node.name or "")
				if orig_name ~= "" and (is_notable or is_keystone or orig_name ~= name) then
					entry.originalName = orig_name
				end
			end
		end
		nodes[idx] = entry
	end

	local payload = {
		game = "poe2",
		treeVersion = tree_ver,
		nodeCount = #nodes,
		nodes = nodes,
	}
	local jewel_radii, max_jewel_radius = extract_jewel_radii(tree_ver, is_active_tree)
	if jewel_radii ~= nil then
		payload.jewelRadii = jewel_radii
	end
	if max_jewel_radius ~= nil then
		payload.maxJewelRadius = max_jewel_radius
	end
	return payload
end

local function rpc_get_tree_topology(params)
	local tree, tree_ver, is_active_tree, active_spec = resolve_tree_and_version(params)
	local spec_nodes = (type(active_spec) == "table" and type(active_spec.nodes) == "table") and active_spec.nodes or nil
	-- Active specs can mutate spec.nodes[id] in place (SwitchAttributeNode, SwitchVariantNode,
	-- hashOverrides, ResetNodes, Timeless ReplaceNode), so only cache base-tree payloads.
	if spec_nodes ~= nil then
		return build_topology_payload(tree, tree_ver, is_active_tree, active_spec)
	end
	local cache_key = tree_ver .. "@" .. active_locale_key() .. "@base"
	local cached = topology_cache[cache_key]
	if cached ~= nil and cached._treeRef == tree then
		return cached.payload
	end
	local payload = build_topology_payload(tree, tree_ver, is_active_tree, nil)
	topology_cache[tree_ver .. "@" .. active_locale_key() .. "@base"] = {
		_treeRef = tree,
		payload = payload,
	}
	return payload
end

M.rpc_handlers = {
	get_tree_topology = rpc_get_tree_topology,
}

return M
