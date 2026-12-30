-- SPDX-License-Identifier: GPL-3.0-only
-- Dual-layer auto-retiring Zero-LUT Timeless Jewel shield for PoE2:
--   Layer A: LuaJIT FFI TinyMT32 data.readLUT / readLUTPool / readOverrideLUT.
--   Layer B: PoB2 PR #3194 runtime polyfill on v0.28.1 (auto-retires once upstream ships it).
--   Guard:   Fail-closed 1_0 tree-version & 60-socket fingerprint check.
local function load_sibling(mod_name)
	local ok, mod = pcall(require, mod_name)
	if ok and type(mod) == "table" then return mod end
	local src = (debug.getinfo(1, "S") or {}).source or ""
	local dir = (_G.__POB_LUA_DIR or src:gsub("\\", "/"):match("^@?(.*)/[^/]+$") or "."):gsub("\\", "/")
	return dofile(dir .. "/" .. mod_name .. ".lua")
end

local PRNG = load_sibling("poe2_timeless_prng")
local TD = load_sibling("poe2_timeless_data")
local OVERRIDES = load_sibling("poe2_timeless_overrides")

local M = {}

local OVERRIDE_LINE_PAT = "^%s*one conquered notable passive skill becomes (.+)%s*$"
local BREAK_CACHE_LIMIT = 512

local function trim(s)
	return type(s) == "string" and (s:gsub("^%s+", ""):gsub("%s+$", "")) or ""
end

local function is_truthy_env(name)
	local raw = type(os) == "table" and type(os.getenv) == "function" and os.getenv(name) or nil
	local v = trim(raw):lower()
	return v == "1" or v == "true" or v == "yes" or v == "on"
end

local function file_exists(path)
	local f = type(io) == "table" and type(io.open) == "function" and io.open(path, "rb") or nil
	if f then f:close(); return true end
	return false
end

local function has_native_lut_zips()
	return file_exists("Data/TimelessJewelData/HeroicTragedy.zip")
		and file_exists("Data/TimelessJewelData/UndyingHate.zip")
		and file_exists("Data/TimelessJewelData/UndyingHateOverrides.zip")
end

local function clone_override_node(src)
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

local function resolve_class(global_cls, common_name, build_getter, field_name)
	local cls = (common_name and type(common) == "table" and type(common.classes) == "table" and common.classes[common_name])
		or (type(global_cls) == "table" and global_cls)
		or nil
	if cls then return cls end
	if type(build_getter) == "function" and field_name then
		local b = build_getter()
		local inst = b and b[field_name]
		local mt = inst and getmetatable(inst)
		return (type(mt) == "table" and type(mt.__index) == "table") and mt.__index or inst
	end
	return nil
end

function M.create(resolve_tab_class, host)
	local state = {
		layerA = { installed = false, active = false, reason = "not_initialized" },
		layerB = { installed = false, active = false, retired = false, reason = "not_initialized" },
		guardWarning = nil,
		modParserHooked = false,
		itemHooked = false,
		specHooked = false,
		treeHooked = false,
	}

	local break_cache, break_cache_n = {}, 0
	local tree_guard_cache = setmetatable({}, { __mode = "k" })

	local function get_build_opt()
		if type(host) == "table" and type(host.get_build) == "function" then
			return host.get_build({ rebuild = false, optional = true })
		end
		local m = type(launch) == "table" and launch.main or nil
		return m and m.modes and m.modes["BUILD"] or nil
	end

	local function get_active_tree()
		local b = get_build_opt()
		if type(b) == "table" and type(b.spec) == "table" and type(b.spec.tree) == "table" then
			return b.spec.tree
		end
		return nil
	end

	local function record_guard_warning(tree_ver, reason, detail)
		local warn = {
			code = "timeless_tree_fingerprint_mismatch",
			severity = "warning",
			expectedTreeVersion = TD.TREE_VERSION,
			actualTreeVersion = tree_ver,
			reason = reason,
			message = "Zero-LUT Timeless Jewel shield failed closed: " .. tostring(detail),
		}
		state.guardWarning = warn
		_G.__pob2_timeless_guard_warning = warn
		return warn
	end

	local function clear_guard_warning()
		state.guardWarning = nil
		_G.__pob2_timeless_guard_warning = nil
	end

	local function fail_tree(tree, ver, reason, detail)
		tree_guard_cache[tree] = { ok = false, ver = ver, reason = reason, detail = detail }
		record_guard_warning(ver, reason, detail)
		return false, reason
	end

	-- Fail-closed guard validating tree version 1_0, 60-socket PassiveJewelSlots order, and candidates.
	local function validate_tree_fingerprint(tree)
		if type(tree) ~= "table" then return true end
		local cached = tree_guard_cache[tree]
		if cached ~= nil then
			if cached.ok then clear_guard_warning(); return true end
			record_guard_warning(cached.ver, cached.reason, cached.detail)
			return false, cached.reason
		end

		local ver = tree.treeVersion
		if ver ~= TD.TREE_VERSION then
			return fail_tree(tree, ver, "tree_version_mismatch",
				string.format("treeVersion '%s' != '%s'", tostring(ver), TD.TREE_VERSION))
		end

		local sockets = type(tree.sockets) == "table" and tree.sockets or nil
		local nodes = type(tree.nodes) == "table" and tree.nodes or nil
		local jewel_slots = type(tree.jewelSlots) == "table" and tree.jewelSlots or nil

		for sid, meta in pairs(TD.SOCKETS) do
			local has_sock = (sockets and sockets[sid] ~= nil)
				or (nodes and type(nodes[sid]) == "table" and (nodes[sid].type == "Socket" or nodes[sid].isJewelSocket == true))
			if not has_sock then
				return fail_tree(tree, ver, "missing_socket", "missing socket " .. tostring(sid))
			end
			if jewel_slots and jewel_slots[meta.slot + 1] ~= sid then
				return fail_tree(tree, ver, "jewel_slot_order_mismatch",
					string.format("slot %d expected %d, got %s", meta.slot, sid, tostring(jewel_slots[meta.slot + 1])))
			end
			if nodes then
				local cands = meta.candidates
				for i = 1, #cands do
					local nd = nodes[cands[i]]
					if type(nd) ~= "table" or (nd.type ~= "Notable" and nd.isNotable ~= true) then
						return fail_tree(tree, ver, "candidate_notable_mismatch",
							string.format("notable %d in socket %d missing/changed", cands[i], sid))
					end
				end
			end
		end

		tree_guard_cache[tree] = { ok = true, ver = ver }
		clear_guard_warning()
		return true
	end

	local function get_break_u16(seed, version, slot)
		local key = version * 4294967296 + slot * 65536 + seed
		local v = break_cache[key]
		if v ~= nil then return v end
		if break_cache_n >= BREAK_CACHE_LIMIT then
			break_cache, break_cache_n = {}, 0
		end
		v = PRNG.break_u16(seed, version, slot)
		break_cache[key] = v
		break_cache_n = break_cache_n + 1
		return v
	end

	local function read_lut(seed, socket_id, node_id, jewel_type)
		local s = tonumber(seed)
		local jt = tonumber(jewel_type)
		local smin, smax = TD.SEED_MIN[jt], TD.SEED_MAX[jt]
		if not s or not smin or s < smin or s > smax or s ~= math.floor(s) then return nil end
		local sock = TD.SOCKETS[socket_id]
		if not sock or not sock.notableSet[node_id] then return nil end
		local active_tree = get_active_tree()
		if active_tree and not validate_tree_fingerprint(active_tree) then return nil end
		local brk = get_break_u16(s, jt, sock.slot)
		local idx = PRNG.conquer_index(node_id, brk, TD.WEIGHTS[jt])
		return TD.POOLS[jt][idx]
	end

	local function read_lut_pool(jewel_type)
		return TD.POOLS[tonumber(jewel_type)] or {}
	end

	local function read_override_lut(seed, socket_id, first_id, second_id, jewel_type)
		local s = tonumber(seed)
		local jt = tonumber(jewel_type)
		if jt ~= 7 then return nil end
		local smin, smax = TD.SEED_MIN[jt], TD.SEED_MAX[jt]
		if not s or not smin or s < smin or s > smax or s ~= math.floor(s) then return nil end
		local sock = TD.SOCKETS[socket_id]
		local first_hash = first_id and TD.OVERRIDE_HASH_BY_ID[first_id] or nil
		if not sock or not first_hash then return nil end
		local active_tree = get_active_tree()
		if active_tree and not validate_tree_fingerprint(active_tree) then return nil end
		local cands = sock.candidates
		local count = #cands
		if count == 0 then return nil end
		local brk = get_break_u16(s, jt, sock.slot)
		local first_idx = PRNG.first_override_index(first_hash, sock.hashBase, brk, sock.key3, count)
		if first_idx == nil then return nil end
		local second_hash = second_id and TD.OVERRIDE_HASH_BY_ID[second_id] or nil
		if second_hash and count > 1 then
			local second_idx = PRNG.second_override_index(first_idx, first_hash, second_hash, sock.hashBase, count)
			return cands[first_idx + 1], second_idx ~= nil and cands[second_idx + 1] or nil
		end
		return cands[first_idx + 1]
	end

	local function ensure_layer_a()
		if type(data) ~= "table" then return false end
		if data.timelessJewelTypes == nil then data.timelessJewelTypes = TD.JEWEL_TYPES end
		if data.timelessJewelSeedMin == nil then data.timelessJewelSeedMin = TD.SEED_MIN end
		if data.timelessJewelSeedMax == nil then data.timelessJewelSeedMax = TD.SEED_MAX end

		if is_truthy_env("POB2_DISABLE_TIMELESS_SHIELD") then
			state.layerA.installed, state.layerA.active, state.layerA.reason = false, false, "env_disabled"
			return false
		end

		local has_native_fn = type(data.readLUT) == "function"
			and type(data.readLUTPool) == "function"
			and type(data.readOverrideLUT) == "function"
		if has_native_fn and data._pob2_zero_lut_provider ~= true and has_native_lut_zips() then
			state.layerA.installed, state.layerA.active, state.layerA.reason = false, false, "upstream_lut_zips_present"
			return false
		end

		data.readLUT = read_lut
		data.readLUTPool = read_lut_pool
		data.readOverrideLUT = read_override_lut
		data._pob2_zero_lut_provider = true
		state.layerA.installed, state.layerA.active, state.layerA.reason = true, true, "active_zero_lut"
		return true
	end

	local function probe_native_mod_parser()
		if type(modLib) ~= "table" or type(modLib.parseMod) ~= "function" then return false end
		if modLib._pob2_timeless_override_hook then return false end
		local probe_line = "One Conquered Notable Passive Skill becomes Grand Tribute"
		local had_cached = type(modLib.parseModCache) == "table" and modLib.parseModCache[probe_line] ~= nil
		local ok, mlist, extra = pcall(modLib.parseMod, probe_line)
		if not had_cached and type(modLib.parseModCache) == "table" then
			modLib.parseModCache[probe_line] = nil
		end
		if not ok or type(mlist) ~= "table" or extra ~= nil then return false end
		for i = 1, #mlist do
			local m = mlist[i]
			if type(m) == "table" and m.name == "ConqueredNotableOverride" then return true end
		end
		return false
	end

	local function tree_has_native_overrides(tree)
		if type(tree) ~= "table" or type(tree.legion) ~= "table" then return false end
		if tree.legion._pob2_timeless_overrides_injected then return false end
		return type(tree.legion.overrides) == "table" and #tree.legion.overrides > 0
			and type(tree.legion.overrideIdsByName) == "table" and next(tree.legion.overrideIdsByName) ~= nil
			and type(tree.legion.nodesById) == "table" and next(tree.legion.nodesById) ~= nil
	end

	local function ensure_tree_legion(tree)
		if type(tree) ~= "table" or type(tree.legion) ~= "table" then return false end
		local leg = tree.legion
		if type(leg.nodesById) ~= "table" then
			leg.nodesById = {}
			for _, nd in pairs(leg.nodes or {}) do
				if type(nd) == "table" and nd.id ~= nil then leg.nodesById[nd.id] = nd end
			end
		end
		if type(leg.overrides) ~= "table" or #leg.overrides == 0 then
			leg.overrides = {}
			for i = 1, #OVERRIDES do
				leg.overrides[i] = clone_override_node(OVERRIDES[i])
			end
			leg._pob2_timeless_overrides_injected = true
		end
		if type(leg.overrideIdsByName) ~= "table" or next(leg.overrideIdsByName) == nil then
			leg.overrideIdsByName = {}
			for i = 1, #leg.overrides do
				local nd = leg.overrides[i]
				nd.type = "Notable"
				if type(tree.ProcessStats) == "function" then
					tree:ProcessStats(nd)
				end
				leg.nodesById[nd.id] = nd
				if type(nd.dn) == "string" then
					leg.overrideIdsByName[nd.dn:lower()] = nd.id
				end
			end
		end
		return true
	end

	local function wrap_mod_parser()
		if type(modLib) ~= "table" or type(modLib.parseMod) ~= "function" then return false end
		if modLib._pob2_timeless_override_hook then
			state.modParserHooked = true
			return true
		end
		if type(modLib.parseModCache) == "table" then
			for k in pairs(modLib.parseModCache) do
				if type(k) == "string" and k:lower():match(OVERRIDE_LINE_PAT) then
					modLib.parseModCache[k] = nil
				end
			end
		end
		local orig_parse = modLib.parseMod
		modLib.parseMod = function(line, isComb)
			if type(line) == "string" then
				local name = line:lower():match(OVERRIDE_LINE_PAT)
				if name and name ~= "" then
					local m = modLib.createMod("ConqueredNotableOverride", "LIST", name)
					if type(modLib.parseModCache) == "table" then
						modLib.parseModCache[line] = { { m }, nil }
					end
					return { type(copyTable) == "function" and copyTable(m) or m }, nil
				end
			end
			return orig_parse(line, isComb)
		end
		modLib._pob2_timeless_override_hook = true
		state.modParserHooked = true
		return true
	end

	local function wrap_item_class()
		local cls = resolve_class(ItemClass, "Item", nil, nil)
		if not cls then
			local b = get_build_opt()
			local items = b and b.itemsTab and b.itemsTab.items
			if type(items) == "table" then
				local _, first = next(items)
				local mt = first and getmetatable(first)
				cls = (type(mt) == "table" and type(mt.__index) == "table") and mt.__index or nil
			end
		end
		if type(cls) ~= "table" or type(cls.BuildModListForSlotNum) ~= "function" then return false end
		if cls._pob2_timeless_override_item_hook then
			state.itemHooked = true
			return true
		end
		local orig_build = cls.BuildModListForSlotNum
		cls.BuildModListForSlotNum = function(self, baseList, slotNum, ...)
			local modList = orig_build(self, baseList, slotNum, ...)
			if self.type == "Jewel" and type(self.jewelData) == "table" and type(modList) == "table" then
				local out = {}
				if type(modList.List) == "function" then
					local list = modList:List(nil, "ConqueredNotableOverride")
					for i = 1, #(list or {}) do out[#out + 1] = list[i] end
				else
					for i = 1, #modList do
						local m = modList[i]
						if type(m) == "table" and m.name == "ConqueredNotableOverride" and type(m.value) == "string" then
							out[#out + 1] = m.value
						end
					end
				end
				self.jewelData.conqueredNotableOverrides = #out > 0 and out or nil
			end
			return modList
		end
		cls._pob2_timeless_override_item_hook = true
		state.itemHooked = true
		return true
	end

	local function apply_conquered_notables(spec)
		if type(spec) ~= "table" or type(spec.nodes) ~= "table" then return end
		local tree = spec.tree
		if not ensure_tree_legion(tree) then return end
		if not validate_tree_fingerprint(tree) then return end

		local items = spec.build and spec.build.itemsTab and spec.build.itemsTab.items
		local alloc = spec.allocNodes or {}
		if type(items) == "table" then
			for sock_id, item_id in pairs(spec.jewels or {}) do
				local item = items[item_id]
				local sock_node = spec.nodes[sock_id]
				if item and item_id ~= 0 and item.jewelRadiusIndex and alloc[sock_id]
					and type(item.jewelData) == "table" and not item.jewelData.limitDisabled
					and type(item.jewelData.conqueredBy) == "table" and type(sock_node) == "table" then
					local cb = item.jewelData.conqueredBy
					local ctype = type(cb.conqueror) == "table" and cb.conqueror.type or nil
					sock_node.conquerorType = ctype
					local in_rad = sock_node.nodesInRadius and sock_node.nodesInRadius[item.jewelRadiusIndex]
					if type(in_rad) == "table" then
						for nid in pairs(in_rad) do
							local nd = spec.nodes[nid]
							if type(nd) == "table" and nd.type ~= "ClassStart" and nd.type ~= "Socket"
								and not nd.ascendancyName and nd.conqueredBy == cb then
								nd.conqueredSocket = sock_id
								nd.conqueredOverrides = item.jewelData.conqueredNotableOverrides
							end
						end
					end
				end
			end
		end

		local legion_by_id = tree.legion.nodesById
		local override_ids = tree.legion.overrideIdsByName or {}
		for _, node in pairs(spec.nodes) do
			if type(node) == "table" and type(node.conqueredBy) == "table" and node.type ~= "Socket" then
				local cb = node.conqueredBy
				local ctype = type(cb.conqueror) == "table" and cb.conqueror.type or nil
				node.conquerorType = ctype
				if node.type == "Notable" and node.conqueredSocket then
					local jewel_type = (ctype == "kalguur") and 6 or 7
					local legion_id = data.readLUT(cb.id, node.conqueredSocket, node.id, jewel_type)
					local overrides = node.conqueredOverrides
					if type(overrides) == "table" and #overrides > 0 then
						local f_id = type(overrides[1]) == "string" and override_ids[overrides[1]:lower()] or nil
						local s_id = type(overrides[2]) == "string" and override_ids[overrides[2]:lower()] or nil
						if f_id then
							local f_node, s_node = data.readOverrideLUT(cb.id, node.conqueredSocket, f_id, s_id, jewel_type)
							if node.id == f_node then
								legion_id = f_id
								spec.desecratedNodes[node.id] = node
							elseif s_id and node.id == s_node then
								legion_id = s_id
								spec.desecratedNodes[node.id] = node
							end
						end
					end
					local target = legion_id and legion_by_id[legion_id] or nil
					if target and type(spec.ReplaceNode) == "function" then
						spec:ReplaceNode(node, target)
						if type(spec.ReconnectNodeToClassStart) == "function" then
							spec:ReconnectNodeToClassStart(node)
						end
					end
				end
			end
		end
	end

	local function wrap_passive_spec()
		local cls = (type(resolve_tab_class) == "function" and resolve_tab_class(PassiveSpecClass, "spec", "PassiveSpec"))
			or resolve_class(PassiveSpecClass, "PassiveSpec", get_build_opt, "spec")
		if type(cls) ~= "table" or type(cls.BuildAllDependsAndPaths) ~= "function" then return false end
		if cls._pob2_timeless_spec_hook then
			state.specHooked = true
			return true
		end
		local orig_build = cls.BuildAllDependsAndPaths
		local unpack_fn = unpack or table.unpack
		cls.BuildAllDependsAndPaths = function(self, ...)
			self.desecratedNodes = {}
			for _, nd in pairs(self.nodes or {}) do
				if type(nd) == "table" then
					nd.conquerorType = nil
					nd.conqueredSocket = nil
					nd.conqueredOverrides = nil
				end
			end
			local res = { orig_build(self, ...) }
			apply_conquered_notables(self)
			return unpack_fn(res)
		end
		cls._pob2_timeless_spec_hook = true
		state.specHooked = true
		return true
	end

	local function wrap_passive_tree()
		local cls = resolve_class(PassiveTreeClass, "PassiveTree", nil, nil)
		if type(cls) ~= "table" or type(cls.PassiveTree) ~= "function" then return false end
		if cls._pob2_timeless_tree_hook then
			state.treeHooked = true
			return true
		end
		local orig_init = cls.PassiveTree
		cls.PassiveTree = function(self, ...)
			local ret = orig_init(self, ...)
			ensure_tree_legion(self)
			return ret
		end
		cls._pob2_timeless_tree_hook = true
		state.treeHooked = true
		return true
	end

	local function patch_loaded_trees_and_items()
		local m = type(launch) == "table" and launch.main or nil
		if type(m) == "table" and type(m.tree) == "table" then
			for _, t in pairs(m.tree) do
				if type(t) == "table" then ensure_tree_legion(t) end
			end
		end
		local b = get_build_opt()
		if type(b) == "table" then
			if type(b.spec) == "table" and type(b.spec.tree) == "table" then
				ensure_tree_legion(b.spec.tree)
			end
			local items = b.itemsTab and b.itemsTab.items
			if type(items) == "table" then
				for _, it in pairs(items) do
					if type(it) == "table" and it.type == "Jewel" and type(it.raw) == "string"
						and it.raw:lower():find("one conquered notable passive skill becomes ", 1, true)
						and (type(it.jewelData) ~= "table" or it.jewelData.conqueredNotableOverrides == nil)
						and type(it.BuildModList) == "function" then
						pcall(it.BuildModList, it)
					end
				end
			end
		end
	end

	local function ensure_hooks()
		ensure_layer_a()
		if is_truthy_env("POB2_DISABLE_TIMELESS_SHIELD") then
			state.layerB.installed, state.layerB.active, state.layerB.retired = false, false, false
			state.layerB.reason = "env_disabled"
			return false
		end
		if state.layerB.retired then return false end

		local active_tree = get_active_tree()
		local native_mp = probe_native_mod_parser()
		local native_tree = tree_has_native_overrides(active_tree)
		if native_mp and (active_tree == nil or native_tree) then
			state.layerB.installed = false
			state.layerB.active = false
			state.layerB.retired = true
			state.layerB.reason = "upstream_pr3194_native"
			return false
		end

		wrap_mod_parser()
		wrap_item_class()
		wrap_passive_tree()
		wrap_passive_spec()
		patch_loaded_trees_and_items()

		state.layerB.installed = state.modParserHooked or state.specHooked
		state.layerB.active = state.layerB.installed
		state.layerB.retired = false
		state.layerB.reason = state.layerB.active and "active_v028_polyfill" or "hooks_deferred"
		return state.layerB.active
	end

	local function get_warnings()
		return state.guardWarning and { state.guardWarning } or {}
	end

	local function get_diagnostics()
		return {
			layerA = {
				installed = state.layerA.installed,
				active = state.layerA.active,
				reason = state.layerA.reason,
			},
			layerB = {
				installed = state.layerB.installed,
				active = state.layerB.active,
				retired = state.layerB.retired,
				reason = state.layerB.reason,
				modParserHooked = state.modParserHooked,
				itemHooked = state.itemHooked,
				specHooked = state.specHooked,
				treeHooked = state.treeHooked,
			},
			treeVersion = TD.TREE_VERSION,
			socketCount = TD.SOCKET_COUNT,
			guardWarning = state.guardWarning,
		}
	end

	return {
		ensure_hooks = ensure_hooks,
		get_warnings = get_warnings,
		get_diagnostics = get_diagnostics,
		validate_tree = validate_tree_fingerprint,
		read_lut = read_lut,
		read_lut_pool = read_lut_pool,
		read_override_lut = read_override_lut,
	}
end

M.PRNG = PRNG
M.DATA = TD
M.OVERRIDES = OVERRIDES

return M
