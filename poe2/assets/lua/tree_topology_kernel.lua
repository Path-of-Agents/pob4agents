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

local function resolve_tree_and_version(params)
	local b = H.get_build({ rebuild = false, optional = true })
	local spec = b and b.spec or nil
	local cur_ver = (type(spec) == "table" and type(spec.treeVersion) == "string" and spec.treeVersion ~= "")
		and spec.treeVersion or nil
	local req_ver = type(params) == "table" and type(params.version) == "string" and params.version ~= "" and params.version or nil
	if (not req_ver or req_ver == cur_ver) and type(spec) == "table" and type(spec.tree) == "table" and type(spec.tree.nodes) == "table" then
		return spec.tree, tostring(cur_ver or latestTreeVersion or "runtime"), true
	end
	local base_ver = cur_ver
		or (type(latestTreeVersion) == "string" and latestTreeVersion ~= "" and latestTreeVersion or nil)
	local ver = req_ver or base_ver or "runtime"
	local is_active = (base_ver == nil or base_ver == ver)
	local m = type(launch) == "table" and launch.main or nil
	if type(m) == "table" and type(m.tree) == "table" then
		local cached_tree = m.tree[ver]
		if type(cached_tree) == "table" and type(cached_tree.nodes) == "table" then
			return cached_tree, tostring(ver), is_active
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
			return loaded, tostring(ver), is_active
		end
	end
	if not req_ver and type(spec) == "table" and type(spec.tree) == "table" and type(spec.tree.nodes) == "table" then
		return spec.tree, tostring(cur_ver or ver), true
	end
	error("PoB2 passive tree unavailable for version " .. tostring(ver), 0)
end

local function build_topology_payload(tree, tree_ver, is_active_tree)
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
	local nodes = {}
	for idx = 1, #sorted_ids do
		local id = sorted_ids[idx]
		local node = tree.nodes[id]
		local name = tostring(node.dn or node.name or "")
		local low_name = name:lower()
		local ntype = tostring(node.type or "Normal")
		local is_asc = (type(node.ascendancyName) == "string" and node.ascendancyName ~= "") and true or false
		local is_jewel = (not is_asc) and (low_name ~= "charm socket") and (
			ntype == "Socket" or node.isJewelSocket == true or sockets[id] ~= nil or low_name == "jewel socket"
		) and true or false
		local is_keystone = (ntype == "Keystone" or node.isKeystone == true) and true or false
		local is_notable = (ntype == "Notable" or node.isNotable == true) and true or false
		local is_class_start = (ntype == "ClassStart" or node.classesStart ~= nil or node.classStartIndex ~= nil) and true or false
		local is_asc_start = (ntype == "AscendClassStart" or node.isAscendancyStart == true) and true or false
		local gid = (type(node.g) == "number" and math.floor(node.g))
			or (type(node.group) == "number" and math.floor(node.group))
			or (type(node.group) == "table" and group_index[node.group])
			or -1

		local stats = {}
		if type(node.sd) == "table" then
			for i = 1, #node.sd do
				if type(node.sd[i]) == "string" then stats[#stats + 1] = node.sd[i] end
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
			group = gid,
			stats = stats,
			neighbors = neighbors,
		}
		local name_zh = tr_zh(name)
		if name_zh ~= nil then
			entry.nameZh = name_zh
		end
		if is_asc then
			entry.ascendancyName = node.ascendancyName
		end
		local unlock_constraint = U.serialize_unlock_constraint(node)
		if unlock_constraint ~= nil then
			entry.unlockConstraint = unlock_constraint
		end
		if type(node.hash) == "string" and node.hash ~= "" then
			entry.hash = node.hash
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
	local tree, tree_ver, is_active_tree = resolve_tree_and_version(params)
	local cache_key = tree_ver .. "@" .. active_locale_key()
	local cached = topology_cache[cache_key]
	if cached ~= nil and cached._treeRef == tree then
		return cached.payload
	end
	local payload = build_topology_payload(tree, tree_ver, is_active_tree)
	topology_cache[tree_ver .. "@" .. active_locale_key()] = { _treeRef = tree, payload = payload }
	return payload
end

M.rpc_handlers = {
	get_tree_topology = rpc_get_tree_topology,
}

return M
