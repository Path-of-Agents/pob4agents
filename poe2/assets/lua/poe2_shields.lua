-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 0.5.5+ Engine Crash & Silent-Drop Shields:
--   1. #2529 `mainOutput is nil` shield: intercepts weapon-set edge-case calculation errors or
--      nil mainOutput in CalcsTab:BuildOutput so headless PoB2 returns structured diagnostics
--      instead of crashing with `attempt to index field 'mainOutput' (a nil value)`.
--   2. #2582 `0.5.5` missing base silent item-drop detector: intercepts ItemsTab:Load / AddItem
--      when an item base is missing from data.itemBases and PoB2 silently drops the item (causing
--      weapons to disappear and DPS to fall to 0), emitting structured warnings.
local H = require("pob_host")
local M = {}

local state = {
	mainOutputShield = {
		installed = false,
		triggered = false,
		triggerCount = 0,
		lastError = nil,
		lastTimestampMs = nil,
		recovered = false,
	},
	droppedItems = {},
	missingBaseInstalled = false,
	skillsTabShield = { installed = false },
	missingTreeInstalled = false,
	missingTreeFallbacks = {},
	fallbackTreeVersions = {},
}

local function trim(s)
	return type(s) == "string" and (s:gsub("^%s+", ""):gsub("%s+$", "")) or ""
end

local function parse_raw_header(raw_text)
	if type(raw_text) ~= "string" then return "Normal", "", "" end
	local rarity, lines = "Normal", {}
	for line in (raw_text:gsub("\r", "") .. "\n"):gmatch("([^\n]*)\n") do
		local t = trim(line)
		if t ~= "" then
			if t:sub(1, 8) == "--------" then break end
			local rv = t:match("^Rarity:%s*(.+)$")
			if rv then
				rarity = trim(rv)
			elseif not t:match("^(Item Class|Unique ID|Item Level|Quality|Sockets|LevelReq|Implicits):") then
				lines[#lines + 1] = t
				if #lines >= 2 then break end
			end
		end
	end
	local rl = rarity:lower()
	if (rl == "rare" or rl == "unique") and #lines >= 2 then
		return rarity, lines[1], lines[2]
	end
	return rarity, "", lines[1] or ""
end

local function collect_xml_slot_refs(xml)
	local refs = {}
	local function add_ref(iid, slot_name)
		if not iid or iid <= 0 or not slot_name or slot_name == "" then return end
		local list = refs[iid]
		if not list then list = {}; refs[iid] = list end
		for _, existing in ipairs(list) do if existing == slot_name then return end end
		list[#list + 1] = slot_name
	end
	for _, node in ipairs(type(xml) == "table" and xml or {}) do
		if type(node) == "table" then
			if node.elem == "Slot" and type(node.attrib) == "table" then
				add_ref(tonumber(node.attrib.itemId), node.attrib.name)
			elseif node.elem == "ItemSet" then
				for _, child in ipairs(node) do
					if type(child) == "table" and child.elem == "Slot" and type(child.attrib) == "table" then
						add_ref(tonumber(child.attrib.itemId), child.attrib.name)
					end
				end
			end
		end
	end
	return refs
end

local function is_weapon_slot(slots)
	for _, sn in ipairs(slots or {}) do
		if type(sn) == "string" and sn:match("^Weapon") then return true end
	end
	return false
end

local function record_dropped_item(item_id, raw_text, slots)
	local rarity, title, base_line = parse_raw_header(raw_text)
	local wpn = is_weapon_slot(slots)
	local slot_str = (#slots > 0) and table.concat(slots, ", ") or "unequipped"
	state.droppedItems[#state.droppedItems + 1] = {
		issue = "#2582",
		code = "missing_item_base_dropped",
		severity = wpn and "critical" or "warning",
		itemId = item_id,
		rarity = rarity,
		title = title,
		missingBase = base_line,
		affectedSlots = slots,
		isWeaponSlot = wpn,
		message = string.format(
			"Item #%s (base='%s', slots=%s) was silently dropped by PoB2 because its base type is missing from the 0.5.5 item table.",
			tostring(item_id or "?"), base_line, slot_str
		),
	}
end

local function ensure_safe_env_output(calcs_tab, reason)
	state.mainOutputShield.triggered = true
	state.mainOutputShield.triggerCount = state.mainOutputShield.triggerCount + 1
	state.mainOutputShield.lastError = tostring(reason or "mainOutput was nil after BuildOutput")
	state.mainOutputShield.lastTimestampMs = type(H.now_ms) == "function" and H.now_ms() or 0
	state.mainOutputShield.recovered = true
	if type(calcs_tab) ~= "table" then return end
	if type(calcs_tab.mainEnv) ~= "table" then
		calcs_tab.mainEnv = { player = { output = {} } }
	elseif type(calcs_tab.mainEnv.player) ~= "table" then
		calcs_tab.mainEnv.player = { output = {} }
	elseif type(calcs_tab.mainEnv.player.output) ~= "table" then
		calcs_tab.mainEnv.player.output = {}
	end
	if type(calcs_tab.mainOutput) ~= "table" then
		calcs_tab.mainOutput = calcs_tab.mainEnv.player.output
	end
	if type(calcs_tab.calcsOutput) ~= "table" then
		calcs_tab.calcsOutput = calcs_tab.mainOutput
	end
end

function M.reset_main_output_shield()
	state.mainOutputShield.triggered = false
	state.mainOutputShield.recovered = false
	state.mainOutputShield.lastError = nil
end

function M.record_main_output_fault(calcs_tab, reason)
	ensure_safe_env_output(calcs_tab, reason)
end

local function wrap_calcs_tab_class()
	local cls = type(CalcsTabClass) == "table" and CalcsTabClass or nil
	if not cls then
		local b = H.get_build({ rebuild = false, optional = true })
		local ct = b and b.calcsTab
		local mt = ct and getmetatable(ct)
		cls = (type(mt) == "table" and type(mt.__index) == "table") and mt.__index or ct
	end
	if type(cls) ~= "table" or type(cls.BuildOutput) ~= "function" then return false end
	if cls._pob2_2529_shield then
		state.mainOutputShield.installed = true
		return true
	end
	local orig_build_output = cls.BuildOutput
	cls.BuildOutput = function(self, ...)
		M.reset_main_output_shield()
		local ok, err = xpcall(function() return orig_build_output(self) end, debug.traceback)
		if not ok then
			ensure_safe_env_output(self, err)
			return
		end
		if type(self.mainOutput) ~= "table" then
			ensure_safe_env_output(self, "CalcsTab:BuildOutput completed with mainOutput == nil (#2529)")
		end
	end
	cls._pob2_2529_shield = true
	state.mainOutputShield.installed = true
	return true
end

local function sanitize_item_raw_headers(raw)
	if type(raw) ~= "string" then return raw end
	if not (raw:find("Str:", 1, true) or raw:find("Dex:", 1, true) or raw:find("Int:", 1, true)) then
		return raw
	end
	local out, changed, seen_implicits = {}, false, false
	for line in (raw:gsub("\r", "") .. "\n"):gmatch("([^\n]*)\n") do
		local t = trim(line)
		if not seen_implicits and t:match("^Implicits:%s*%d+") then
			seen_implicits = true
			out[#out + 1] = line
		elseif not seen_implicits and (t:match("^Str:%s*%d+$") or t:match("^Dex:%s*%d+$") or t:match("^Int:%s*%d+$")) then
			changed = true
		else
			out[#out + 1] = line
		end
	end
	if not changed then return raw end
	if out[#out] == "" and raw:sub(-1) ~= "\n" then out[#out] = nil end
	return table.concat(out, "\n")
end

local function wrap_item_class()
	local cls = (type(common) == "table" and type(common.classes) == "table" and common.classes["Item"])
		or (type(ItemClass) == "table" and ItemClass)
		or nil
	if not cls then
		local b = H.get_build({ rebuild = false, optional = true })
		local items = b and b.itemsTab and b.itemsTab.items
		if type(items) == "table" then
			local _, first = next(items)
			local mt = first and getmetatable(first)
			cls = (type(mt) == "table" and type(mt.__index) == "table") and mt.__index or nil
		end
	end
	if type(cls) ~= "table" or type(cls.ParseRaw) ~= "function" then return false end
	if cls._pob2_header_sanitize_shield then return true end
	local orig_parse = cls.ParseRaw
	cls.ParseRaw = function(self, raw, ...)
		return orig_parse(self, sanitize_item_raw_headers(raw), ...)
	end
	cls._pob2_header_sanitize_shield = true
	return true
end

local function wrap_items_tab_class()
	local cls = type(ItemsTabClass) == "table" and ItemsTabClass or nil
	if not cls then
		local b = H.get_build({ rebuild = false, optional = true })
		local it = b and b.itemsTab
		local mt = it and getmetatable(it)
		cls = (type(mt) == "table" and type(mt.__index) == "table") and mt.__index or it
	end
	if type(cls) ~= "table" or type(cls.Load) ~= "function" then return false end
	if cls._pob2_2582_shield then
		state.missingBaseInstalled = true
		return true
	end
	local orig_load = cls.Load
	cls.Load = function(self, xml, dbFileName)
		state.droppedItems = {}
		local expected = {}
		local slot_refs = collect_xml_slot_refs(xml)
		for _, node in ipairs(type(xml) == "table" and xml or {}) do
			if type(node) == "table" and node.elem == "Item" and type(node.attrib) == "table" then
				local iid = tonumber(node.attrib.id)
				local raw_chunks = {}
				for idx, ch in ipairs(node) do
					if type(ch) == "string" then
						local clean = sanitize_item_raw_headers(ch)
						node[idx] = clean
						raw_chunks[#raw_chunks + 1] = clean
					end
				end
				if iid then expected[#expected + 1] = { id = iid, raw = table.concat(raw_chunks, "\n") } end
			end
		end
		local res = orig_load(self, xml, dbFileName)
		wrap_item_class()
		local loaded = type(self.items) == "table" and self.items or {}
		for _, rec in ipairs(expected) do
			if loaded[rec.id] == nil then
				record_dropped_item(rec.id, rec.raw, slot_refs[rec.id] or {})
			end
		end
		return res
	end
	if type(cls.AddItem) == "function" then
		local orig_add = cls.AddItem
		cls.AddItem = function(self, item, ...)
			if type(item) == "table" and item.base == nil then
				record_dropped_item(item.id or 0, item.raw or "", {})
			end
			return orig_add(self, item, ...)
		end
	end
	cls._pob2_2582_shield = true
	state.missingBaseInstalled = true
	return true
end

local function wrap_skills_tab_class()
	local cls = (type(common) == "table" and type(common.classes) == "table" and common.classes["SkillsTab"])
		or (type(SkillsTabClass) == "table" and SkillsTabClass)
		or nil
	if not cls then
		local b = H.get_build({ rebuild = false, optional = true })
		local st = b and b.skillsTab
		local mt = st and getmetatable(st)
		cls = (type(mt) == "table" and type(mt.__index) == "table") and mt.__index or st
	end
	if type(cls) ~= "table" or type(cls.UpdateGlobalGemCountAssignments) ~= "function" then return false end
	if cls._pob2_gem_group_count_shield then
		state.skillsTabShield.installed = true
		return true
	end
	-- Aligns with upstream PoB2 0.23.1 Classes/SkillsTab.lua:1570-1608 (UpdateGlobalGemCountAssignments),
	-- which counts support-only groups (such as slot-linked supports for item-granted skills) and
	-- support gems inside granted-skill groups toward GemGroupCount (9-slot SkillSlots cap).
	-- Keeps Lineage tracking intact while counting only enabled non-source groups containing a
	-- non-support, non-granted active gem.
	cls.UpdateGlobalGemCountAssignments = function(self)
		if type(GlobalGemAssignments) ~= "table" then return end
		if type(wipeTable) == "function" then
			wipeTable(GlobalGemAssignments)
		else
			for k in pairs(GlobalGemAssignments) do GlobalGemAssignments[k] = nil end
		end
		local countSocketGroups = 0
		for _, socketGroup in ipairs(self.socketGroupList or {}) do
			local countGroup = false
			if socketGroup.enabled then
				local hasSource = socketGroup.source ~= nil and socketGroup.source ~= ""
				for _, gemInstance in ipairs(socketGroup.gemList or {}) do
					if gemInstance.enabled then
						local grantedEffect = gemInstance.grantedEffect or (gemInstance.gemData and gemInstance.gemData.grantedEffect)
						if not hasSource and not countGroup then
							local isSupport = grantedEffect and grantedEffect.support
							local provided = gemInstance.fromItem or gemInstance.fromTree or gemInstance.fromNode or
								(grantedEffect and (grantedEffect.fromItem or grantedEffect.fromTree))
							if not isSupport and not provided then
								countGroup = true
							end
						end
						if gemInstance.gemData then
							local entry = GlobalGemAssignments[gemInstance.gemData.name]
							if entry then
								entry.count = entry.count + 1
								if socketGroup.displayLabel then
									table.insert(entry.groups, socketGroup.displayLabel)
								end
							else
								local groups = {}
								if socketGroup.displayLabel then
									table.insert(groups, socketGroup.displayLabel)
								end
								GlobalGemAssignments[gemInstance.gemData.name] = {
									count = 1,
									support = (gemInstance.gemData.grantedEffect and gemInstance.gemData.grantedEffect.support) or false,
									lineage = (gemInstance.gemData.grantedEffect and gemInstance.gemData.grantedEffect.isLineage) or false,
									groups = groups,
								}
							end
						end
					end
				end
			end
			if countGroup then
				countSocketGroups = countSocketGroups + 1
			end
		end
		GlobalGemAssignments["GemGroupCount"] = countSocketGroups
	end
	cls._pob2_gem_group_count_shield = true
	state.skillsTabShield.installed = true
	return true
end

local function has_tree_data_file(ver)
	if type(ver) ~= "string" or ver == "" then return false end
	local f = io.open("TreeData/" .. ver .. "/tree.lua", "r")
	if f then f:close(); return true end
	local j = io.open("TreeData/" .. ver .. "/data.json", "r")
	if j then j:close(); return true end
	return false
end

local function is_known_tree_version(ver)
	if type(ver) ~= "string" or ver == "" or type(treeVersionList) ~= "table" then return false end
	for i = 1, #treeVersionList do
		if treeVersionList[i] == ver then return true end
	end
	return false
end

local function pick_fallback_tree_version(main_obj, requested)
	local cached = type(main_obj) == "table" and type(main_obj.tree) == "table" and main_obj.tree or nil
	local function usable(ver)
		if type(ver) ~= "string" or ver == "" or ver == requested then return false end
		if cached and type(cached[ver]) == "table" and state.fallbackTreeVersions[ver] == nil then return true end
		return has_tree_data_file(ver)
	end
	if usable(latestTreeVersion) then return latestTreeVersion end
	if type(treeVersionList) == "table" then
		for i = #treeVersionList, 1, -1 do
			local ver = treeVersionList[i]
			if usable(ver) then return ver end
		end
	end
	return nil
end

local function record_missing_tree_fallback(requested, fallback)
	local req = tostring(requested or "")
	local fb = tostring(fallback or "")
	for i = 1, #state.missingTreeFallbacks do
		if state.missingTreeFallbacks[i].requestedTreeVersion == req then return end
	end
	state.missingTreeFallbacks[#state.missingTreeFallbacks + 1] = {
		issue = "#tree-data-missing",
		code = "missing_tree_version_fallback",
		severity = "warning",
		requestedTreeVersion = req,
		fallbackTreeVersion = fb,
		message = string.format(
			"TreeData/%s/tree.lua is missing in this slim PoB2 engine; fell back to tree version '%s'. Run `pob2 update` to install all passive tree versions.",
			req, fb
		),
	}
end

local function wrap_tree_tab_class()
	local cls = type(TreeTabClass) == "table" and TreeTabClass or nil
	if not cls then
		local b = H.get_build({ rebuild = false, optional = true })
		local tt = b and b.treeTab
		local mt = tt and getmetatable(tt)
		cls = (type(mt) == "table" and type(mt.__index) == "table") and mt.__index or tt
	end
	if type(cls) ~= "table" or type(cls.Load) ~= "function" then return false end
	if cls._pob2_tree_fallback_reset then return true end
	local orig_load = cls.Load
	cls.Load = function(self, xml, dbFileName)
		state.missingTreeFallbacks = {}
		return orig_load(self, xml, dbFileName)
	end
	cls._pob2_tree_fallback_reset = true
	return true
end

local function wrap_load_tree()
	local m = type(launch) == "table" and launch.main or nil
	if type(m) ~= "table" or type(m.LoadTree) ~= "function" then return false end
	if m._pob2_tree_fallback_shield then
		state.missingTreeInstalled = true
		return true
	end
	local orig_load_tree = m.LoadTree
	local resolving_tree_versions = {}
	m.LoadTree = function(self, treeVersion)
		if type(treeVersion) ~= "string" or treeVersion == "" then
			return orig_load_tree(self, treeVersion)
		end
		local mapped = state.fallbackTreeVersions[treeVersion]
		if mapped then
			if has_tree_data_file(treeVersion) then
				state.fallbackTreeVersions[treeVersion] = nil
				if type(self.tree) == "table" then
					self.tree[treeVersion] = nil
				end
			elseif type(self.tree) == "table" and self.tree[treeVersion] ~= nil then
				record_missing_tree_fallback(treeVersion, mapped)
				if type(data) == "table" and type(data.setJewelRadiiGlobally) == "function" then
					data.setJewelRadiiGlobally(mapped)
				end
				return self.tree[treeVersion]
			end
		end
		if type(self.tree) == "table" and self.tree[treeVersion] ~= nil then
			return orig_load_tree(self, treeVersion)
		end
		if is_known_tree_version(treeVersion) and not has_tree_data_file(treeVersion) then
			local fallback_ver = pick_fallback_tree_version(self, treeVersion)
			if not fallback_ver or fallback_ver == treeVersion or resolving_tree_versions[fallback_ver] then
				error(
					"TreeData/" .. treeVersion .. "/tree.lua is missing and no fallback passive tree is available; run 'pob2 update' or 'pob2 bootstrap'",
					0
				)
			end
			resolving_tree_versions[treeVersion] = true
			local ok_fb, fallback_tree = pcall(self.LoadTree, self, fallback_ver)
			resolving_tree_versions[treeVersion] = nil
			if not ok_fb then
				error(fallback_tree, 0)
			end
			if type(self.tree) == "table" then
				self.tree[treeVersion] = fallback_tree
			end
			state.fallbackTreeVersions[treeVersion] = fallback_ver
			if type(data) == "table" and type(data.setJewelRadiiGlobally) == "function" then
				data.setJewelRadiiGlobally(fallback_ver)
			end
			record_missing_tree_fallback(treeVersion, fallback_ver)
			return fallback_tree
		end
		return orig_load_tree(self, treeVersion)
	end
	m._pob2_tree_fallback_shield = true
	state.missingTreeInstalled = true
	return true
end

function M.ensure_hooks()
	local ok1 = wrap_calcs_tab_class()
	local ok2 = wrap_items_tab_class()
	wrap_item_class()
	wrap_skills_tab_class()
	wrap_tree_tab_class()
	wrap_load_tree()
	return ok1, ok2
end

function M.get_diagnostics()
	local warnings = {}
	if state.mainOutputShield.triggered then
		warnings[#warnings + 1] = {
			issue = "#2529",
			code = "main_output_nil_recovered",
			severity = "warning",
			recovered = true,
			reason = state.mainOutputShield.lastError,
		}
	end
	for _, d in ipairs(state.droppedItems) do
		warnings[#warnings + 1] = d
	end
	for _, fb in ipairs(state.missingTreeFallbacks) do
		warnings[#warnings + 1] = fb
	end
	return {
		ok = true,
		game = "poe2",
		mainOutputShield = {
			installed = state.mainOutputShield.installed,
			triggered = state.mainOutputShield.triggered,
			triggerCount = state.mainOutputShield.triggerCount,
			recovered = state.mainOutputShield.recovered,
			lastError = state.mainOutputShield.lastError,
			status = state.mainOutputShield.triggered and "degraded_nil_main_output" or "healthy",
		},
		missingBaseDetector = {
			installed = state.missingBaseInstalled,
			droppedCount = #state.droppedItems,
			droppedItems = state.droppedItems,
		},
		skillsTabShield = {
			installed = state.skillsTabShield.installed,
		},
		missingTreeFallbackShield = {
			installed = state.missingTreeInstalled,
			fallbackCount = #state.missingTreeFallbacks,
			fallbacks = state.missingTreeFallbacks,
		},
		engineWarnings = warnings,
	}
end

function M.attach_diagnostics(method, result)
	if type(result) ~= "table" then return result end
	if method == "import_code" or method == "load_xml" or method == "load_build_file" or method == "tree_data" or method == "set_active_spec" or method == "list_items" or method == "get_build_info" or method == "get_stats" or method == "get_calcs" or method == "direct_calc" then
		if #state.droppedItems > 0 then
			result.droppedItems = state.droppedItems
		end
		if state.mainOutputShield.triggered then
			result.mainOutputShield = M.get_diagnostics().mainOutputShield
		end
		local diag = M.get_diagnostics()
		if #diag.engineWarnings > 0 then
			result.engineWarnings = diag.engineWarnings
		end
	end
	return result
end

-- Controlled self-test RPC verifying the #2529 shield catches a nil mainOutput without crashing.
local function rpc_probe_main_output_shield(params)
	M.ensure_hooks()
	local b = H.get_build({ rebuild = false })
	local ct = b.calcsTab
	local orig_calcs_build = ct.calcs.buildOutput
	local simulate_error = type(params) == "table" and params.mode == "error"
	ct.calcs.buildOutput = function()
		if simulate_error then error("simulated #2529 weapon-set nil mainEnv failure", 0) end
		return { player = { output = nil } }
	end
	local ok, err = pcall(function() ct:BuildOutput() end)
	ct.calcs.buildOutput = orig_calcs_build
	local after_shield = M.get_diagnostics().mainOutputShield
	local main_output_is_table = type(ct.mainOutput) == "table"
	-- Restore clean real calculation pass immediately
	ct:BuildOutput()
	return {
		ok = ok and main_output_is_table and after_shield.triggered == true,
		callOk = ok,
		callErr = not ok and tostring(err) or nil,
		mainOutputIsTable = main_output_is_table,
		shieldDuringFault = after_shield,
		recoveredAfterRestore = type(ct.mainOutput) == "table",
	}
end

M.rpc_handlers = {
	get_engine_diagnostics = function(_p) return M.get_diagnostics() end,
	probe_main_output_shield = rpc_probe_main_output_shield,
}

return M
