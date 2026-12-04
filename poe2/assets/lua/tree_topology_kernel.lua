-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Runtime Passive Tree Topology RPC (`get_tree_topology`).
-- Returns deterministic array of passive nodes aligned with `analyzer/src/jewel/topology.ts`,
-- avoiding on-disk `tree.lua` regex reparsing while remaining 100% dynamic across tree versions.
local H = require("pob_host")
local M = {}

local topology_cache = {}

local function active_locale_key()
	if type(PobToolsGetTranslate) == "function" and not PobToolsGetTranslate() then return "en" end
	local loc = nil
	if type(PobToolsGetLocale) == "function" then
		loc = PobToolsGetLocale()
	elseif type(package.loaded.zh_translate) == "table" and type(package.loaded.zh_translate.get_locale) == "function" then
		loc = package.loaded.zh_translate.get_locale()
	end
	if type(loc) == "table" then
		if loc.translate == false or loc.lang == "en" then return "en" end
		if type(loc.lang) == "string" and loc.lang ~= "" then
			return loc.lang .. ":" .. (loc.dictLoaded == true and "1" or "0")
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

local function resolve_tree_and_version(params)
	local b = H.get_build({ rebuild = false, optional = true })
	local spec = b and b.spec or nil
	local cur_ver = (type(spec) == "table" and type(spec.treeVersion) == "string" and spec.treeVersion ~= "")
		and spec.treeVersion or nil
	local req_ver = type(params) == "table" and type(params.version) == "string" and params.version ~= "" and params.version or nil
	if (not req_ver or req_ver == cur_ver) and type(spec) == "table" and type(spec.tree) == "table" and type(spec.tree.nodes) == "table" then
		return spec.tree, tostring(cur_ver or latestTreeVersion or "runtime")
	end
	local ver = req_ver or cur_ver or latestTreeVersion or "runtime"
	local m = type(launch) == "table" and launch.main or nil
	if type(m) == "table" and type(m.tree) == "table" then
		local cached_tree = m.tree[ver]
		if type(cached_tree) == "table" and type(cached_tree.nodes) == "table" then
			return cached_tree, tostring(ver)
		end
	end
	if type(m) == "table" and type(m.LoadTree) == "function" then
		local ok, loaded = pcall(m.LoadTree, m, ver)
		local restore_ok, restore_err = true, nil
		if cur_ver ~= nil and cur_ver ~= ver then
			restore_ok, restore_err = restore_jewel_radii(cur_ver)
		end
		if not ok then
			if not restore_ok then
				error(
					tostring(loaded)
						.. "; failed to restore jewel radii for "
						.. tostring(cur_ver)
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
					.. tostring(cur_ver)
					.. " after loading tree "
					.. tostring(ver)
					.. ": "
					.. tostring(restore_err),
				0
			)
		end
		if type(loaded) == "table" and type(loaded.nodes) == "table" then
			return loaded, tostring(ver)
		end
	end
	if not req_ver and type(spec) == "table" and type(spec.tree) == "table" and type(spec.tree.nodes) == "table" then
		return spec.tree, tostring(cur_ver or ver)
	end
	error("PoB2 passive tree unavailable for version " .. tostring(ver), 0)
end

local function build_topology_payload(tree, tree_ver)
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
		if type(node.hash) == "string" and node.hash ~= "" then
			entry.hash = node.hash
		end
		nodes[idx] = entry
	end

	return {
		game = "poe2",
		treeVersion = tree_ver,
		nodeCount = #nodes,
		nodes = nodes,
	}
end

local function rpc_get_tree_topology(params)
	local tree, tree_ver = resolve_tree_and_version(params)
	local cache_key = tree_ver .. "@" .. active_locale_key()
	local cached = topology_cache[cache_key]
	if cached ~= nil and cached._treeRef == tree then
		return cached.payload
	end
	local payload = build_topology_payload(tree, tree_ver)
	topology_cache[tree_ver .. "@" .. active_locale_key()] = { _treeRef = tree, payload = payload }
	return payload
end

M.rpc_handlers = {
	get_tree_topology = rpc_get_tree_topology,
}

return M
