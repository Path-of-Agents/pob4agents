-- SPDX-License-Identifier: GPL-3.0-only
-- Diagnostics, tree-fingerprint signature, unmapped-socket tracking, and
-- get_tree_state override enrichment for the Zero-LUT Timeless Jewel shield.
local M = {}

local MAX_UNMAPPED_SOCKETS = 16

function M.clone_override_node(src)
	local stats = {}
	for k, v in pairs(src.stats or {}) do
		stats[k] = { min = v.min, max = v.max, fmt = v.fmt }
	end
	local sd, sorted = {}, {}
	for i = 1, #(src.sd or {}) do sd[i] = src.sd[i] end
	for i = 1, #(src.sortedStats or {}) do sorted[i] = src.sortedStats[i] end
	return {
		id = src.id,
		hash = src.hash,
		dn = src.dn,
		sd = sd,
		stats = stats,
		sortedStats = sorted,
		type = "Notable",
	}
end

-- Synchronize item.jewelData.limitDisabled before PassiveSpec:BuildAllDependsAndPaths runs,
-- using the exact same slot order, limitKey ("Historic" for Timeless), and ignoreJewelLimits
-- rules as upstream PoB2 Modules/CalcSetup.lua:1342-1363.
function M.sync_jewel_limit_disabled(spec)
	if type(spec) ~= "table" then return end
	local build = spec.build
	local itab = type(build) == "table" and build.itemsTab or nil
	local items = type(itab) == "table" and itab.items or nil
	if type(items) ~= "table" then return end

	for _, it in pairs(items) do
		if type(it) == "table" and type(it.jewelData) == "table" then
			it.jewelData.limitDisabled = nil
		end
	end

	local ct = build.configTab
	local cs = type(ct) == "table" and ct.configSets and ct.activeConfigSetId and ct.configSets[ct.activeConfigSetId] or nil
	local cfg_in = (type(cs) == "table" and type(cs.input) == "table" and cs.input)
		or (type(ct) == "table" and type(ct.input) == "table" and ct.input) or nil
	if type(cfg_in) == "table" and cfg_in.ignoreJewelLimits == true then return end

	local alloc = spec.allocNodes or {}
	local jewels = spec.jewels or {}
	local jewel_limits, seen_sockets = {}, {}

	local function apply_socket(node_id, slot_name)
		if not alloc[node_id] then return end
		local iid = jewels[node_id]
		local item = (iid and iid ~= 0) and items[iid] or nil
		if type(item) ~= "table" then return end
		if slot_name ~= nil and type(itab.IsItemValidForSlot) == "function"
			and not itab:IsItemValidForSlot(item, slot_name) then
			return
		end
		if item.limit then
			local is_timeless = type(item.base) == "table" and item.base.subType == "Timeless"
			local limit_key = is_timeless and "Historic" or item.title
			if limit_key ~= nil then
				if jewel_limits[limit_key] and jewel_limits[limit_key] >= item.limit then
					if type(item.jewelData) == "table" then
						item.jewelData.limitDisabled = true
					end
				else
					jewel_limits[limit_key] = (jewel_limits[limit_key] or 0) + 1
				end
			end
		end
	end

	if type(itab.orderedSlots) == "table" then
		for _, slot in ipairs(itab.orderedSlots) do
			if type(slot) == "table" and slot.nodeId ~= nil then
				seen_sockets[slot.nodeId] = true
				apply_socket(slot.nodeId, slot.slotName)
			end
		end
	end

	local extra = {}
	for nid in pairs(jewels) do
		if not seen_sockets[nid] and type(nid) == "number" then
			extra[#extra + 1] = nid
		end
	end
	if #extra > 0 then
		table.sort(extra)
		for i = 1, #extra do apply_socket(extra[i], nil) end
	end
end

-- Includes treeVersion and full jewelSlots checksum so mutating treeVersion or
-- jewelSlots in place on the same tree table immediately invalidates cache.
function M.compute_tree_sig(tree)
	local ver = tostring(tree.treeVersion)
	local js = type(tree.jewelSlots) == "table" and tree.jewelSlots or nil
	if not js then return ver .. "|nil" end
	local n, acc = #js, 0
	for i = 1, n do
		acc = (acc * 31 + (tonumber(js[i]) or 0) + i) % 2147483647
	end
	return ver .. "|" .. tostring(n) .. "|" .. tostring(acc)
end

-- Fail-closed guard validating tree version 1_0, 60-socket PassiveJewelSlots order, and candidates.
function M.validate_tree_fingerprint(tree, td, cache, record_warn, clear_warn)
	if type(tree) ~= "table" then return true end
	local sig = M.compute_tree_sig(tree)
	local cached = cache[tree]
	if cached ~= nil and cached.sig == sig then
		if cached.ok then clear_warn(); return true end
		record_warn(cached.ver, cached.reason, cached.detail)
		return false, cached.reason
	end

	local function fail(ver, reason, detail)
		cache[tree] = { ok = false, sig = sig, ver = ver, reason = reason, detail = detail }
		record_warn(ver, reason, detail)
		return false, reason
	end

	local ver = tree.treeVersion
	if ver ~= td.TREE_VERSION then
		return fail(ver, "tree_version_mismatch",
			string.format("treeVersion '%s' != '%s'", tostring(ver), td.TREE_VERSION))
	end

	local sockets = type(tree.sockets) == "table" and tree.sockets or nil
	local nodes = type(tree.nodes) == "table" and tree.nodes or nil
	local jewel_slots = type(tree.jewelSlots) == "table" and tree.jewelSlots or nil

	for sid, meta in pairs(td.SOCKETS) do
		local has_sock = (sockets and sockets[sid] ~= nil)
			or (nodes and type(nodes[sid]) == "table" and (nodes[sid].type == "Socket" or nodes[sid].isJewelSocket == true))
		if not has_sock then
			return fail(ver, "missing_socket", "missing socket " .. tostring(sid))
		end
		if jewel_slots and jewel_slots[meta.slot + 1] ~= sid then
			return fail(ver, "jewel_slot_order_mismatch",
				string.format("slot %d expected %d, got %s", meta.slot, sid, tostring(jewel_slots[meta.slot + 1])))
		end
		if nodes then
			local cands = meta.candidates
			for i = 1, #cands do
				local nd = nodes[cands[i]]
				if type(nd) ~= "table" or (nd.type ~= "Notable" and nd.isNotable ~= true) then
					return fail(ver, "candidate_notable_mismatch",
						string.format("notable %d in socket %d missing/changed", cands[i], sid))
				end
			end
		end
	end

	cache[tree] = { ok = true, sig = sig, ver = ver }
	clear_warn()
	return true
end

-- Record a lightweight diagnostic whenever a Timeless LUT lookup targets a
-- socket ID absent from TD.SOCKETS (distinguishing the 8/68 empty-region 1_0
-- jewelSlots from genuinely unknown sockets).
function M.record_unmapped_socket(state, td, socket_id, op, jewel_type)
	if type(state) ~= "table" or socket_id == nil then return end
	local list = state.unmappedSockets
	if type(list) ~= "table" then
		list = {}
		state.unmappedSockets = list
	end
	for i = 1, #list do
		if list[i].socketId == socket_id and list[i].op == op and list[i].jewelType == jewel_type then return end
	end
	if #list >= MAX_UNMAPPED_SOCKETS then return end
	local empty_map = type(td) == "table" and type(td.EMPTY_RADIUS_SOCKETS) == "table" and td.EMPTY_RADIUS_SOCKETS or nil
	local known_empty = empty_map ~= nil and empty_map[socket_id] == true
	local entry = {
		socketId = socket_id,
		op = op,
		jewelType = jewel_type,
		knownEmptyRegion = known_empty,
	}
	list[#list + 1] = entry
	if not known_empty then
		local warns = state.unmappedSocketWarnings
		if type(warns) ~= "table" then
			warns = {}
			state.unmappedSocketWarnings = warns
		end
		warns[#warns + 1] = {
			code = "timeless_unmapped_socket",
			severity = "warning",
			socketId = socket_id,
			op = op,
			jewelType = jewel_type,
			message = string.format(
				"Zero-LUT Timeless Jewel %s queried unmapped socket %s (not in 1_0 60-socket map or 8 empty-region sockets).",
				tostring(op), tostring(socket_id)
			),
		}
	end
end

local function resolve_conqueror_type(nd)
	if type(nd) ~= "table" then return nil end
	if type(nd.conquerorType) == "string" and nd.conquerorType ~= "" then
		return nd.conquerorType
	end
	local cb = type(nd.conqueredBy) == "table" and nd.conqueredBy or nil
	local conq = cb and type(cb.conqueror) == "table" and cb.conqueror or nil
	return (conq and type(conq.type) == "string" and conq.type ~= "") and conq.type or nil
end

local function original_node_name(tree_nodes, nid)
	local tn = type(tree_nodes) == "table" and tree_nodes[nid] or nil
	return (type(tn) == "table" and type(tn.dn) == "string" and tn.dn ~= "") and tn.dn or nil
end

local function resolve_socket_seed(build, spec, sock_id)
	local iid = type(spec.jewels) == "table" and spec.jewels[sock_id] or nil
	if not iid or iid == 0 then return nil end
	local items = type(build.itemsTab) == "table" and build.itemsTab.items or nil
	local it = type(items) == "table" and items[iid] or nil
	local cb = type(it) == "table" and type(it.jewelData) == "table" and it.jewelData.conqueredBy or nil
	local sid = type(cb) == "table" and tonumber(cb.id) or nil
	return (sid and sid > 0 and sid == math.floor(sid)) and sid or nil
end

-- Enrich get_tree_state result.overrides with live conquerorType, desecrated,
-- conqueredSocket, jewelSeed (sockets), originalName (non-sockets), and nodeType
-- without fabricating unallocated nodes.
function M.enrich_tree_state_overrides(build, result)
	if type(result) ~= "table" or type(result.overrides) ~= "table" then return end
	if type(build) ~= "table" or type(build.spec) ~= "table" then return end
	local spec = build.spec
	local nodes = type(spec.nodes) == "table" and spec.nodes or nil
	if not nodes then return end
	local tree_nodes = type(spec.tree) == "table" and type(spec.tree.nodes) == "table" and spec.tree.nodes or nil
	local desec = type(spec.desecratedNodes) == "table" and spec.desecratedNodes or nil
	local overrides = result.overrides

	-- 1. Enrich all existing entries (matching both tostring(nid) and numeric nid keys).
	for k, entry in pairs(overrides) do
		local nid = tonumber(k)
		local nd = nid and nodes[nid] or nil
		if type(entry) == "table" and type(nd) == "table" then
			local ctype = resolve_conqueror_type(nd)
			local is_desec = desec ~= nil and desec[nid] ~= nil
			local is_sock = nd.type == "Socket"
			if ctype ~= nil and entry.conquerorType == nil then
				entry.conquerorType = ctype
			end
			if is_desec then
				entry.desecrated = true
			end
			if entry.why == "conquered" or ctype ~= nil or is_desec then
				if is_sock then
					if entry.conqueredSocket == nil then entry.conqueredSocket = nid end
					local seed = resolve_socket_seed(build, spec, nid)
					if seed ~= nil and entry.jewelSeed == nil then entry.jewelSeed = seed end
				else
					if type(nd.conqueredSocket) == "number" and entry.conqueredSocket == nil then
						entry.conqueredSocket = nd.conqueredSocket
					end
					local orig = original_node_name(tree_nodes, nid)
					if orig ~= nil and entry.originalName == nil then
						entry.originalName = orig
					end
				end
				if type(nd.type) == "string" and nd.type ~= "" and entry.nodeType == nil then
					entry.nodeType = nd.type
				end
			end
		end
	end

	-- 2. Fill any allocated conquered/desecrated notable or allocated conquering socket
	--    omitted by upstream bridge.lua (never fabricating unallocated nodes).
	for nid, nd in pairs(nodes) do
		if type(nd) == "table" and nd.alloc then
			local ctype = resolve_conqueror_type(nd)
			local is_desec = desec ~= nil and desec[nid] ~= nil
			local is_conquered_notable = nd.type == "Notable" and (ctype ~= nil or is_desec)
			local is_conquering_socket = nd.type == "Socket" and ctype ~= nil
			if is_conquered_notable or is_conquering_socket then
				local key_str = tostring(nid)
				if overrides[key_str] == nil and overrides[nid] == nil then
					local stats = {}
					for i, s in ipairs(nd.sd or {}) do stats[i] = s end
					overrides[key_str] = {
						why = "conquered",
						name = nd.dn,
						stats = stats,
						conquerorType = ctype,
						conqueredSocket = is_conquering_socket and nid
							or (type(nd.conqueredSocket) == "number" and nd.conqueredSocket or nil),
						jewelSeed = is_conquering_socket and resolve_socket_seed(build, spec, nid) or nil,
						desecrated = is_desec and true or nil,
						originalName = (not is_conquering_socket) and original_node_name(tree_nodes, nid) or nil,
						nodeType = nd.type,
					}
				end
			end
		end
	end
end

return M
