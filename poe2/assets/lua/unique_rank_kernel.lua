-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Keyword-Free Full-Slot Unique Ranking Kernel (including Flask 1..2 and Charm 1..3)
-- + Sanctified / Vaal 0.78x..1.22x roll-range upside evaluation (ItemsTab.lua:2836).
local H = require("pob_host")
local now_ms, get_build = H.now_ms, H.get_build
local M = {}

local function tr_zh(s)
	if type(s) ~= "string" or s == "" or type(PobToolsTranslateDisplay) ~= "function" then return nil end
	local zh = PobToolsTranslateDisplay(s)
	return (type(zh) == "string" and zh ~= "" and zh ~= s) and zh or nil
end

local function primary_dps(out)
	if (out.FullDPS or 0) > 0 then return out.FullDPS, "FullDPS" end
	return out.CombinedDPS or out.TotalDPS or 0, "CombinedDPS"
end

local function is_item_valid_for_slot_poe2(items_tab, item, slot_name)
	if not item or not item.base then return false end
	if slot_name:match("^Flask") then
		return item.base.flask ~= nil and item.base.charm == nil
	end
	if slot_name:match("^Charm") then
		return item.base.charm ~= nil
	end
	if type(items_tab.IsItemValidForSlot) == "function" then
		local ok, valid = pcall(items_tab.IsItemValidForSlot, items_tab, item, slot_name)
		if ok then return valid and true or false end
	end
	return false
end

local function build_corrupted_roll_variant(item, scalar)
	if type(item) ~= "table" or type(item.raw) ~= "string" then return nil end
	local ok, clone = pcall(function()
		local c = new("Item", item.raw)
		if type(c.explicitModLines) == "table" then
			for _, ml in ipairs(c.explicitModLines) do
				ml.range = (scalar >= 1.0) and 1.0 or 0.0
				ml.corruptedRange = scalar
			end
		end
		if type(c.BuildAndParseRaw) == "function" then
			c:BuildAndParseRaw()
		elseif type(c.BuildModList) == "function" then
			c:BuildModList()
		end
		return c
	end)
	if ok and type(clone) == "table" and clone.base then return clone end
	return nil
end

local function make_unique_sort_key(udb_key, item)
	local title = tostring(item.title or item.name or "")
	local base = tostring(item.baseName or (item.base and item.base.name) or "")
	local raw = type(item.raw) == "string" and item.raw or ""
	local key = type(udb_key) .. ":" .. tostring(udb_key)
	return title .. "\0" .. base .. "\0" .. raw .. "\0" .. key
end

local function safe_delta(next_val, base_val)
	if next_val == base_val then return 0 end
	local d = next_val - base_val
	if d ~= d then return 0 end
	return d
end

local function get_carry_shield()
	local loaded = package.loaded.poe2_item_skill_carry_shield
	if type(loaded) == "table" and type(loaded.eval_with_item_skill_carry) == "function" then
		return loaded
	end
	local ok, mod = pcall(require, "poe2_item_skill_carry_shield")
	if ok and type(mod) == "table" and type(mod.eval_with_item_skill_carry) == "function" then
		return mod
	end
	return nil
end

local function is_charm_or_flask_slot(slot_name)
	return type(slot_name) == "string"
		and (slot_name:match("^Charm") ~= nil or slot_name:match("^Flask") ~= nil)
end

local function eval_unique(build, calc_func, item, slot_name, use_full_dps)
	local arg = { repSlotName = slot_name, repItem = item }
	local items_tab = build and build.itemsTab
	local is_cf = is_charm_or_flask_slot(slot_name)
	local sl = is_cf and items_tab and items_tab.slots and items_tab.slots[slot_name] or nil
	local aset = is_cf and items_tab and items_tab.activeItemSet or nil
	local aset_slot = (type(aset) == "table" and type(aset[slot_name]) == "table") and aset[slot_name] or nil
	local saved_sl_active, saved_ctrl_state, saved_aset_active, saved_mod_flag
	if sl then
		saved_sl_active = sl.active
		if type(sl.controls) == "table" and type(sl.controls.activate) == "table" then
			saved_ctrl_state = sl.controls.activate.state
		end
		if aset_slot then saved_aset_active = aset_slot.active end
		saved_mod_flag = items_tab.modFlag
	end

	local function run_calc()
		if sl then
			sl.active = true
			if type(sl.controls) == "table" and type(sl.controls.activate) == "table" then
				sl.controls.activate.state = true
			end
			if aset_slot then
				aset_slot.active = true
			end
			items_tab.modFlag = true
		end
		return calc_func(arg, use_full_dps)
	end

	local carry = (not is_cf) and get_carry_shield() or nil
	local ok, out = pcall(function()
		if carry then
			local c_ok, c_out = carry.eval_with_item_skill_carry(build, slot_name, item, run_calc)
			if not c_ok then error(c_out, 0) end
			return c_out
		end
		return run_calc()
	end)

	if sl then
		sl.active = saved_sl_active
		if type(sl.controls) == "table" and type(sl.controls.activate) == "table" then
			sl.controls.activate.state = saved_ctrl_state
		end
		if aset_slot then
			aset_slot.active = saved_aset_active
		end
		items_tab.modFlag = saved_mod_flag
	end

	if not ok or type(out) ~= "table" then return nil end
	return out
end

local function match_str_or_zh(s, search_low)
	if type(s) ~= "string" or s == "" then return false end
	if s:lower():find(search_low, 1, true) ~= nil then return true end
	local zh = tr_zh(s)
	if type(zh) == "string" and zh ~= "" and zh:lower():find(search_low, 1, true) ~= nil then
		return true
	end
	return false
end

local function match_mod_lines(lines, search_low)
	if type(lines) ~= "table" then return false end
	for i = 1, #lines do
		local ml = lines[i]
		local line = type(ml) == "table" and ml.line or ml
		if match_str_or_zh(line, search_low) then
			return true
		end
	end
	return false
end

local function matches_unique_search(item, search_low)
	if search_low == "" then return true end
	local fields = {
		item.title,
		item.name,
		item.baseName,
		item.base and item.base.name or nil,
	}
	for i = 1, 4 do
		if match_str_or_zh(fields[i], search_low) then
			return true
		end
	end
	if type(item.raw) == "string" and item.raw ~= "" then
		if item.raw:lower():find(search_low, 1, true) ~= nil then
			return true
		end
	end
	if match_mod_lines(item.implicitModLines, search_low) then return true end
	if match_mod_lines(item.explicitModLines, search_low) then return true end
	if match_mod_lines(item.enchantModLines, search_low) then return true end
	if match_mod_lines(item.runeModLines, search_low) then return true end
	if type(PobToolsTranslateDisplay) == "function" and type(item.raw) == "string" and item.raw ~= "" then
		for line in item.raw:gmatch("[^\r\n]+") do
			local zh = tr_zh(line)
			if type(zh) == "string" and zh ~= "" and zh:lower():find(search_low, 1, true) ~= nil then
				return true
			end
		end
	end
	return false
end

local function run_rank_uniques_slot(params, gc_tick)
	params = type(params) == "table" and params or {}
	local build, t0 = get_build(), now_ms()
	local items_tab = build.itemsTab
	local slot_name = tostring(params.slot or "")
	if slot_name == "" then error("rank_uniques_slot requires params.slot", 0) end
	if not (items_tab and items_tab.slots and items_tab.slots[slot_name]) then
		error("unknown PoE2 item slot: " .. slot_name, 0)
	end

	local m = launch and launch.main
	local udb_obj = m and m.uniqueDB
	if type(udb_obj) ~= "table" then error("PoB2 uniqueDB is not loaded", 0) end
	local pumps = 0
	while udb_obj.loading and pumps < 2000 do
		H.frame()
		pumps = pumps + 1
	end
	local udb = udb_obj.list
	if type(udb) ~= "table" then error("PoB2 uniqueDB.list missing after load", 0) end

	local req_stat = tostring(params.stat or "")
	local raw_search = type(params.search) == "string" and params.search:gsub("^%s+", ""):gsub("%s+$", "") or ""
	local search_low = raw_search:lower()
	local top_n = math.max(1, math.min(tonumber(params.top) or 15, 50))
	local eval_sanctified = params.evalSanctified ~= false
	local include_raw = params.includeRaw == true
	local raw_max_scan = tonumber(params.maxScan)
	local max_scan = (raw_max_scan ~= nil and raw_max_scan > 0) and math.max(top_n, math.floor(raw_max_scan)) or nil

	local calc_func, calc_base = build.calcsTab:GetMiscCalculator(build)
	calc_base = calc_base or {}
	local base_dps, dps_key = primary_dps(calc_base)
	local target_stat = (req_stat ~= "") and req_stat or dps_key
	local use_full_dps = (target_stat == "FullDPS") or (dps_key == "FullDPS")
	local base_ehp = tonumber(calc_base.TotalEHP) or 0
	local base_val = (target_stat == dps_key) and base_dps or (tonumber(calc_base[target_stat]) or 0)

	local eligible = {}
	for udb_key, item in pairs(udb) do
		if is_item_valid_for_slot_poe2(items_tab, item, slot_name) and matches_unique_search(item, search_low) then
			eligible[#eligible + 1] = {
				item = item,
				sortKey = make_unique_sort_key(udb_key, item),
			}
		end
	end
	table.sort(eligible, function(a, b)
		return a.sortKey < b.sortKey
	end)

	local candidates = {}
	local scanned = 0
	local scan_limit = (max_scan ~= nil) and math.min(#eligible, max_scan) or #eligible
	for i = 1, scan_limit do
		local entry = eligible[i]
		local item = entry.item
		scanned = scanned + 1
		local out = eval_unique(build, calc_func, item, slot_name, use_full_dps)
		if out then
			local new_dps = (dps_key == "FullDPS") and (tonumber(out.FullDPS) or 0) or (tonumber(out[dps_key]) or tonumber(out.CombinedDPS) or tonumber(out.TotalDPS) or 0)
			local new_ehp = tonumber(out.TotalEHP) or 0
			local new_val = (target_stat == dps_key) and new_dps or (tonumber(out[target_stat]) or 0)
			local d_val = safe_delta(new_val, base_val)
			local d_dps = safe_delta(new_dps, base_dps)
			local d_ehp = safe_delta(new_ehp, base_ehp)
			candidates[#candidates + 1] = {
				_item = item,
				_sortKey = entry.sortKey,
				name = tostring(item.title or item.name or "Unique"),
				baseName = tostring(item.baseName or (item.base and item.base.name) or ""),
				slot = slot_name,
				statValue = new_val,
				deltaStat = d_val,
				deltaStatPct = (base_val > 1e-6) and (math.floor((d_val / base_val) * 1000 + 0.5) / 10) or 0,
				dps = new_dps,
				deltaDps = d_dps,
				deltaDpsPct = (base_dps > 1e-6) and (math.floor((d_dps / base_dps) * 1000 + 0.5) / 10) or 0,
				totalEhp = new_ehp,
				deltaEhp = d_ehp,
				deltaEhpPct = (base_ehp > 1e-6) and (math.floor((d_ehp / base_ehp) * 1000 + 0.5) / 10) or 0,
			}
		end
		if gc_tick then gc_tick() end
	end

	table.sort(candidates, function(a, b)
		if a.deltaStat ~= b.deltaStat then return a.deltaStat > b.deltaStat end
		if a.deltaEhp ~= b.deltaEhp then return a.deltaEhp > b.deltaEhp end
		if a.name ~= b.name then return a.name < b.name end
		if a.baseName ~= b.baseName then return a.baseName < b.baseName end
		return a._sortKey < b._sortKey
	end)

	local top_list = {}
	for i = 1, math.min(top_n, #candidates) do
		local row = candidates[i]
		local item = row._item
		row._item = nil
		row._sortKey = nil
		local name_zh = tr_zh(row.name)
		if name_zh ~= nil then row.nameZh = name_zh end
		local base_clean = type(row.baseName) == "string" and row.baseName:gsub(" %(.+%)$", "") or ""
		local base_zh = tr_zh(row.baseName) or tr_zh(base_clean)
		if base_zh ~= nil then row.baseNameZh = base_zh end
		if include_raw and item and type(item.raw) == "string" and item.raw ~= "" then
			row.raw = item.raw
		end
		if eval_sanctified and item then
			local hi_item = build_corrupted_roll_variant(item, 1.22)
			local lo_item = build_corrupted_roll_variant(item, 0.78)
			local hi_out = hi_item and eval_unique(build, calc_func, hi_item, slot_name, use_full_dps)
			local lo_out = lo_item and eval_unique(build, calc_func, lo_item, slot_name, use_full_dps)
			if hi_out and lo_out then
				local hi_dps = (dps_key == "FullDPS") and (tonumber(hi_out.FullDPS) or 0) or (tonumber(hi_out[dps_key]) or tonumber(hi_out.CombinedDPS) or 0)
				local lo_dps = (dps_key == "FullDPS") and (tonumber(lo_out.FullDPS) or 0) or (tonumber(lo_out[dps_key]) or tonumber(lo_out.CombinedDPS) or 0)
				local hi_ehp = tonumber(hi_out.TotalEHP) or 0
				local lo_ehp = tonumber(lo_out.TotalEHP) or 0
				row.sanctifiedRollRange = {
					minScalar = 0.78,
					maxScalar = 1.22,
					minDps = lo_dps,
					maxDps = hi_dps,
					minEhp = lo_ehp,
					maxEhp = hi_ehp,
					maxDpsUpsidePct = (row.dps > 1e-6) and (math.floor(((hi_dps - row.dps) / row.dps) * 1000 + 0.5) / 10) or 0,
					maxEhpUpsidePct = (row.totalEhp > 1e-6) and (math.floor(((hi_ehp - row.totalEhp) / row.totalEhp) * 1000 + 0.5) / 10) or 0,
				}
			end
			if gc_tick then gc_tick() end
		end
		top_list[i] = row
	end

	local res = {
		game = "poe2",
		slot = slot_name,
		stat = target_stat,
		baseStat = base_val,
		baseDps = base_dps,
		baseEhp = base_ehp,
		scannedCount = scanned,
		results = top_list,
		elapsedMs = now_ms() - t0,
	}
	if raw_search ~= "" then
		res.search = raw_search
	end
	return res
end

local function handle_rank_uniques_slot(params)
	return H.with_batch_gc(function(gc_tick)
		return run_rank_uniques_slot(params, gc_tick)
	end)
end

M.rpc_handlers = {
	rank_uniques_slot = handle_rank_uniques_slot,
}

return M
