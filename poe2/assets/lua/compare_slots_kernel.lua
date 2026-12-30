-- SPDX-License-Identifier: GPL-3.0-only
-- Single-session Lua CoW slot-by-slot gear attribution kernel for `pob2 compare`.
-- Fast path: `GetMiscCalculator()` (`calc_func`) for regular single-slot swaps.
-- Full CoW path: `fast_calc_cow` + `poe2_item_skill_carry_shield` for atomic weapon pairs
-- (e.g. 2H <-> 1H+Offhand), unequip deltas, and item-granted skill (`Grants Skill:`) swaps.
local calcs = require("Modules.Calcs")
local H = require("pob_host")
local WS = require("weapon_set_abi")
local now_ms, get_build = H.now_ms, H.get_build
local M = {}

local MAX_ENTRIES = 24
local MAX_ITEM_TEXT = 16384

local PINNACLE_OVERLAY = {
	enemyIsBoss = "Pinnacle",
	conditionKilledRecently = false,
	conditionUsingCharm = false,
	usePowerCharges = false,
	useFrenzyCharges = false,
	useEnduranceCharges = false,
}

local function load_sibling(mod_name)
	local loaded = package.loaded[mod_name]
	if type(loaded) == "table" then return loaded end
	local ok, mod = pcall(require, mod_name)
	if ok and type(mod) == "table" then return mod end
	local src = (debug.getinfo(1, "S") or {}).source or ""
	local dir = (_G.__POB_LUA_DIR or src:gsub("\\", "/"):match("^@?(.*)/[^/]+$") or "."):gsub("\\", "/")
	return dofile(dir .. "/" .. mod_name .. ".lua")
end

local function finite(v)
	v = tonumber(v)
	return v ~= nil and v == v and v ~= math.huge and v ~= -math.huge
end

local function primary_dps(out)
	if type(out) ~= "table" then return 0, "CombinedDPS" end
	if finite(out.FullDPS) and (tonumber(out.FullDPS) or 0) > 0 then
		return tonumber(out.FullDPS) or 0, "FullDPS"
	end
	return tonumber(out.CombinedDPS) or tonumber(out.TotalDPS) or 0, "CombinedDPS"
end

local function read_dps_by_key(out, dps_key)
	if type(out) ~= "table" then return 0 end
	if dps_key == "FullDPS" then return tonumber(out.FullDPS) or 0 end
	return tonumber(out[dps_key]) or tonumber(out.CombinedDPS) or tonumber(out.TotalDPS) or 0
end

local function round_to(val, digits)
	if not finite(val) then return 0 end
	local mult = 10 ^ (digits or 2)
	return math.floor(val * mult + 0.5) / mult
end

local function pct_delta(delta, base)
	if not (finite(delta) and finite(base)) or math.abs(base) <= 1e-6 then return 0 end
	return round_to((delta / math.abs(base)) * 100, 2)
end

local function has_granted_skills(item)
	if type(item) ~= "table" then return false end
	if type(item.grantedSkills) == "table" and #item.grantedSkills > 0 then return true end
	if type(item.raw) == "string" and item.raw:find("Grants Skill:", 1, true) ~= nil then return true end
	return false
end

local TIMELESS_TEXT_FIELDS = { "title", "name", "baseName", "raw" }

local function is_timeless_jewel(item)
	if type(item) ~= "table" then return false end
	if type(item.base) == "table" and item.base.subType == "Timeless" then return true end
	if type(item.jewelData) == "table" and item.jewelData.conqueredBy ~= nil then return true end
	for _, key in ipairs(TIMELESS_TEXT_FIELDS) do
		local field = item[key]
		if type(field) == "string" then
			if field:find("Timeless Jewel", 1, true)
				or field:find("Undying Hate", 1, true)
				or field:find("Heroic Tragedy", 1, true) then
				return true
			end
		end
	end
	return false
end

local function classify_engine_hand_kind(item)
	if type(item) ~= "table" or type(item.base) ~= "table" then return "unknown" end
	local b = item.base
	local tp = tostring(b.type or "")
	if tp == "Bow" then return "bow" end
	if type(b.tags) == "table" and b.tags.twohand == true then return "2h" end
	local wt = data and type(data.weaponTypeInfo) == "table" and data.weaponTypeInfo[tp] or nil
	if type(wt) == "table" then return wt.oneHand and "1h" or "2h" end
	if tp == "Shield" or tp == "Buckler" or tp == "Tower Shield" or tp == "Crest Shield" or tp == "Targe" or tp == "Focus" or tp == "Quiver" then return "offhand" end
	if tp == "Sceptre" or tp == "Wand" then return "1h" end
	return "unknown"
end

local function apply_pinnacle_overlay(build)
	local cfg_in = build.configTab and build.configTab.input
	local items_tab = build.itemsTab
	local saved_cfg, saved_charms = {}, {}
	local charm_slots = WS.collect_numbered_slots(items_tab, "^Charm (%d+)$")
	if type(cfg_in) == "table" then
		for k, v in pairs(cfg_in) do saved_cfg[k] = v end
		for k, v in pairs(PINNACLE_OVERLAY) do
			if not tostring(k):match("^quest") and k ~= "resistancePenalty" then
				cfg_in[k] = v
			end
		end
	end
	for _, c in ipairs(charm_slots) do
		local sl = items_tab and items_tab.slots and items_tab.slots[c.name]
		if sl then
			saved_charms[c.name] = sl.active
			sl.active = false
		end
	end
	local function restore()
		if type(cfg_in) == "table" then
			for k in pairs(cfg_in) do cfg_in[k] = nil end
			for k, v in pairs(saved_cfg) do cfg_in[k] = v end
		end
		for _, c in ipairs(charm_slots) do
			local sl = items_tab and items_tab.slots and items_tab.slots[c.name]
			if sl then sl.active = saved_charms[c.name] end
		end
		if build.configTab and type(build.configTab.BuildModList) == "function" then
			pcall(build.configTab.BuildModList, build.configTab)
		end
		if build.calcsTab and type(build.calcsTab.BuildOutput) == "function" then
			pcall(build.calcsTab.BuildOutput, build.calcsTab)
		end
	end
	local ok_apply, err_apply = pcall(function()
		if build.configTab and type(build.configTab.BuildModList) == "function" then
			build.configTab:BuildModList()
		end
		if build.calcsTab and type(build.calcsTab.BuildOutput) == "function" then
			build.calcsTab:BuildOutput()
		end
	end)
	if not ok_apply then
		restore()
		error(err_apply, 0)
	end
	return restore
end

local function has_attr_requirements(items)
	for _, it in ipairs(items or {}) do
		local r = type(it) == "table" and type(it.requirements) == "table" and it.requirements or nil
		if r then
			if (tonumber(r.strMod) or tonumber(r.str) or 0) > 0
				or (tonumber(r.dexMod) or tonumber(r.dex) or 0) > 0
				or (tonumber(r.intMod) or tonumber(r.int) or 0) > 0 then
				return true
			end
		end
	end
	return false
end

local function effective_attr_for_req(stat_name, stripped_out, post_out, base_out)
	local s = type(stripped_out) == "table" and tonumber(stripped_out[stat_name]) or nil
	local p = type(post_out) == "table" and tonumber(post_out[stat_name]) or nil
	if s ~= nil and p ~= nil then return math.min(s, p) end
	if s ~= nil then return s end
	if p ~= nil then return p end
	return (type(base_out) == "table" and tonumber(base_out[stat_name])) or 0
end

local function eval_single_item_unmet(item, avail_out, post_out, base_out, build, mod_db)
	local r = type(item) == "table" and type(item.requirements) == "table" and item.requirements or nil
	if not r then return {} end
	local char_lvl = math.floor(tonumber(build and build.characterLevel) or 1)
	local ignore_req = (
		type(mod_db) == "table"
		and type(mod_db.Flag) == "function"
		and mod_db:Flag(nil, "IgnoreAttributeRequirements")
	) or false
	local is_weapon = type(item.base) == "table" and item.base.weapon ~= nil
	local req_mult = 1
	if type(mod_db) == "table" and type(calcLib) == "table" and type(calcLib.mod) == "function" then
		local ok_m, mv
		if is_weapon then
			ok_m, mv = pcall(calcLib.mod, mod_db, nil, "GlobalAttributeRequirements", "GlobalItemAttributeRequirements", "GlobalWeaponAttributeRequirements")
		else
			ok_m, mv = pcall(calcLib.mod, mod_db, nil, "GlobalAttributeRequirements", "GlobalItemAttributeRequirements")
		end
		if ok_m and finite(mv) and mv >= 0 then req_mult = mv end
	end
	local str_sat_flag = (
		type(mod_db) == "table"
		and type(mod_db.Flag) == "function"
		and mod_db:Flag(nil, "StrengthSatisfiesMeleeWeaponsAndSkills")
	) or false
	local wt = is_weapon and data and type(data.weaponTypeInfo) == "table" and data.weaponTypeInfo[item.base.type] or nil
	local str_satisfies_melee = str_sat_flag and type(wt) == "table" and wt.melee == true

	local cur = {
		Level = char_lvl,
		Str = effective_attr_for_req("Str", avail_out, post_out, base_out),
		Dex = effective_attr_for_req("Dex", avail_out, post_out, base_out),
		Int = effective_attr_for_req("Int", avail_out, post_out, base_out),
	}
	local unmet = {}
	local lv = math.floor(tonumber(r.level) or 0)
	if lv > 0 and cur.Level < lv then
		unmet[#unmet + 1] = { stat = "Level", required = lv, current = math.floor(cur.Level) }
	end
	if not ignore_req then
		for _, spec in ipairs({
			{ stat = "Str", mod = "strMod", raw = "str" },
			{ stat = "Dex", mod = "dexMod", raw = "dex" },
			{ stat = "Int", mod = "intMod", raw = "int" },
		}) do
			local req = math.floor((tonumber(r[spec.mod]) or tonumber(r[spec.raw]) or 0) * req_mult)
			if req > 0 then
				local eff = cur[spec.stat]
				if str_satisfies_melee and spec.stat ~= "Str" and cur.Str > eff then
					eff = cur.Str
				end
				if eff < req then
					unmet[#unmet + 1] = { stat = spec.stat, required = req, current = math.floor(eff) }
				end
			end
		end
	end
	return unmet
end

local function merge_unmet_lists(a, b)
	local by_stat = {}
	for _, list in ipairs({ a or {}, b or {} }) do
		for _, u in ipairs(list) do
			local prev = by_stat[u.stat]
			if prev == nil or u.required > prev.required then
				by_stat[u.stat] = { stat = u.stat, required = u.required, current = u.current }
			end
		end
	end
	local out = {}
	for _, stat in ipairs({ "Level", "Str", "Dex", "Int" }) do
		if by_stat[stat] ~= nil then out[#out + 1] = by_stat[stat] end
	end
	return out
end

local function check_unmet_requirements(items, out, stripped_out, base_out, build, mod_db)
	local merged = {}
	for _, it in ipairs(items) do
		local u = eval_single_item_unmet(it, stripped_out, out, base_out, build, mod_db)
		if #u > 0 then merged = merge_unmet_lists(merged, u) end
	end
	return merged
end

local function probe_single_slot_state(build, items_tab, rep, other_slot_name)
	local aset = items_tab.activeItemSet
	for _, sn in ipairs({ rep.slotName, other_slot_name }) do
		local sl = sn and items_tab.slots and items_tab.slots[sn]
		if sl then
			sl:SetSelItemId(0)
			if type(aset) == "table" and type(aset[sn]) == "table" then aset[sn].selItemId = 0 end
		end
	end
	if type(items_tab.PopulateSlots) == "function" then items_tab:PopulateSlots() end
	local sl = items_tab.slots and items_tab.slots[rep.slotName]
	if sl and rep.item ~= nil and items_tab:IsItemValidForSlot(rep.item, sl.slotName) then
		sl:SetSelItemId(rep.item.id)
		if type(items_tab.PopulateSlots) == "function" then items_tab:PopulateSlots() end
		local ok_e, env = pcall(calcs.buildOutput, build, "MAIN")
		if ok_e and type(env) == "table" and type(env.player) == "table" then
			return env.player.output, env.player.modDB
		end
	end
	return nil, nil
end

local function check_pair_ordered_unmet(build, items_tab, parsed_reps, stripped_out, stripped_mod_db, post_out, post_mod_db, base_out)
	local non_nil = {}
	for _, rep in ipairs(parsed_reps) do
		if rep.item ~= nil then non_nil[#non_nil + 1] = rep end
	end
	if #non_nil <= 1 then
		local single_items = (#non_nil == 1) and { non_nil[1].item } or {}
		return check_unmet_requirements(single_items, post_out, stripped_out, base_out, build, stripped_mod_db or post_mod_db)
	end
	local a, b = non_nil[1], non_nil[2]
	local mod_s = stripped_mod_db or post_mod_db
	local best_unmet = nil

	local function try_order(first, second)
		local u1 = eval_single_item_unmet(first.item, stripped_out, post_out, base_out, build, mod_s)
		if #u1 > 0 then return u1 end
		local mid_out, mid_mod = probe_single_slot_state(build, items_tab, first, second.slotName)
		if mid_out == nil then return eval_single_item_unmet(second.item, stripped_out, post_out, base_out, build, mod_s) end
		local u1_mid = eval_single_item_unmet(first.item, stripped_out, mid_out, base_out, build, mod_s)
		if #u1_mid > 0 then return u1_mid end
		return eval_single_item_unmet(second.item, mid_out, post_out, base_out, build, mid_mod or post_mod_db)
	end

	local u_ab = try_order(a, b)
	if #u_ab == 0 then return {} end
	best_unmet = u_ab
	local u_ba = try_order(b, a)
	if #u_ba == 0 then return {} end
	if #u_ba < #best_unmet then best_unmet = u_ba end
	return best_unmet
end

local function slot_equipped_item(items_tab, slot_name)
	if type(items_tab) ~= "table" then return nil end
	local id = WS.slot_item_id(items_tab, items_tab.activeItemSet, slot_name)
	if id > 0 and type(items_tab.items) == "table" then
		return items_tab.items[id]
	end
	return nil
end

local function parse_replacements(raw_reps)
	local parsed = {}
	local items_only = {}
	for _, rep in ipairs(raw_reps or {}) do
		local slot_name = type(rep) == "table" and tostring(rep.slotName or "") or ""
		if slot_name == "" then
			return nil, nil, "missing_slot_name"
		end
		local txt = type(rep) == "table" and type(rep.itemText) == "string" and rep.itemText or nil
		if txt ~= nil then
			if #txt > MAX_ITEM_TEXT then
				return nil, nil, "item_text_too_large"
			end
			local ok_i, item = pcall(H.make_obj, "Item", txt)
			if not ok_i or type(item) ~= "table" or not item.base then
				return nil, nil, "unparsed"
			end
			parsed[#parsed + 1] = { slotName = slot_name, item = item }
			items_only[#items_only + 1] = item
		else
			parsed[#parsed + 1] = { slotName = slot_name, item = nil }
		end
	end
	if #parsed == 0 then
		return nil, nil, "empty_replacements"
	end
	return parsed, items_only, nil
end

local function format_eval_row(entry, out, unmet, base_dps, base_ehp, base_life, base_spirit, dps_key, eval_mode, carried, dropped)
	local new_dps = read_dps_by_key(out, dps_key)
	local new_ehp = finite(out.TotalEHP) and tonumber(out.TotalEHP) or 0
	local new_life = finite(out.Life) and tonumber(out.Life) or base_life
	local new_spirit = finite(out.Spirit) and tonumber(out.Spirit) or base_spirit
	local d_dps = round_to(new_dps - base_dps, 2)
	local d_ehp = round_to(new_ehp - base_ehp, 2)
	unmet = type(unmet) == "table" and unmet or {}
	local row = {
		slot = tostring(entry.slot or ""),
		valid = true,
		evalMode = eval_mode,
		atomicWeaponPair = entry.atomicWeaponPair == true,
		dps = round_to(new_dps, 2),
		deltaDps = d_dps,
		deltaDpsPct = pct_delta(d_dps, base_dps),
		totalEhp = round_to(new_ehp, 2),
		deltaEhp = d_ehp,
		deltaEhpPct = pct_delta(d_ehp, base_ehp),
		lifeDelta = round_to(new_life - base_life, 2),
		spiritDelta = round_to(new_spirit - base_spirit, 2),
		equipable = (#unmet == 0),
		unmetRequirements = unmet,
	}
	if type(carried) == "table" and #carried > 0 then row.carriedGrantedSkills = carried end
	if type(dropped) == "table" and #dropped > 0 then row.droppedGrantedSkills = dropped end
	return row
end

local function eval_single_via_cow(build, items_tab, COW, ISC, cow_sid, entry, parsed_reps, items_only, base_out, base_dps, base_ehp, base_life, base_spirit, dps_key)
	local skill_snap = (type(ISC) == "table" and type(ISC.snapshot_item_groups) == "function")
		and ISC.snapshot_item_groups(build) or nil
	local row = nil
	local ok_run, err_run = pcall(function()
		local aset = items_tab.activeItemSet
		for _, rep in ipairs(parsed_reps) do
			local sl = items_tab.slots and items_tab.slots[rep.slotName]
			if not sl then
				row = { slot = tostring(entry.slot or ""), valid = false, reason = "unknown_slot" }
				return
			end
			sl:SetSelItemId(0)
			if type(aset) == "table" and type(aset[rep.slotName]) == "table" then
				aset[rep.slotName].selItemId = 0
			end
		end
		if type(items_tab.PopulateSlots) == "function" then items_tab:PopulateSlots() end

		local stripped_out, stripped_mod_db = nil, nil
		if has_attr_requirements(items_only) then
			local ok_u, env_u = pcall(calcs.buildOutput, build, "MAIN")
			if ok_u and type(env_u) == "table" and type(env_u.player) == "table" then
				stripped_out = env_u.player.output
				stripped_mod_db = env_u.player.modDB
			end
		end

		for _, rep in ipairs(parsed_reps) do
			if rep.item ~= nil then
				items_tab:AddItem(rep.item, true)
				local sl = items_tab.slots[rep.slotName]
				if not items_tab:IsItemValidForSlot(rep.item, sl.slotName) then
					row = { slot = tostring(entry.slot or ""), valid = false, reason = "invalid_for_slot" }
					return
				end
				sl:SetSelItemId(rep.item.id)
				if type(items_tab.PopulateSlots) == "function" then items_tab:PopulateSlots() end
			end
		end

		build.buildFlag = true
		H.frame()

		local carried, dropped, mutated = nil, nil, false
		if skill_snap and type(ISC) == "table" and type(ISC.reconcile_after_commit) == "function" then
			carried, dropped, mutated = ISC.reconcile_after_commit(build, skill_snap)
			if mutated then
				build.buildFlag = true
				H.frame()
			end
		end

		local env = calcs.buildOutput(build, "MAIN")
		local out = (type(env) == "table" and type(env.player) == "table" and env.player.output) or {}
		local mod_db = type(env) == "table" and type(env.player) == "table" and env.player.modDB or nil
		local unmet = check_pair_ordered_unmet(
			build, items_tab, parsed_reps, stripped_out, stripped_mod_db, out, mod_db, base_out
		)
		row = format_eval_row(
			entry, out, unmet, base_dps, base_ehp, base_life, base_spirit,
			dps_key, "lua_cow", carried, dropped
		)
	end)

	COW.rpc_handlers.cow_restore({ snapId = cow_sid, drop = false, rebuild = false })

	if not ok_run then
		return { slot = tostring(entry.slot or ""), valid = false, reason = "cow_failed", error = tostring(err_run) }
	end
	return row or { slot = tostring(entry.slot or ""), valid = false, reason = "cow_empty" }
end

local function run_eval_compare_slots(params, gc_tick)
	params = type(params) == "table" and params or {}
	local entries = type(params.entries) == "table" and params.entries or {}
	if #entries > MAX_ENTRIES then
		error(string.format("eval_compare_slots accepts at most %d entries (got %d)", MAX_ENTRIES, #entries), 0)
	end

	local build, t0 = get_build(), now_ms()
	local items_tab = build.itemsTab
	if type(items_tab) ~= "table" then error("itemsTab unavailable", 0) end

	local normalize_cfg = params.normalizeConfig == true
	local restore_cfg = normalize_cfg and apply_pinnacle_overlay(build) or nil

	local COW = load_sibling("fast_calc_cow")
	local ISC = load_sibling("poe2_item_skill_carry_shield")
	local cow_sid = nil
	local results = {}
	local base_dps, dps_key, base_ehp, base_life, base_spirit = 0, "CombinedDPS", 0, 0, 0
	local active_ws = WS.read_active_weapon_set(items_tab.activeItemSet)

	local ok_all, err_all = pcall(function()
		local calc_func, base_out = build.calcsTab:GetMiscCalculator()
		base_out = type(base_out) == "table" and base_out or {}
		base_dps, dps_key = primary_dps(base_out)
		local use_full_dps = (dps_key == "FullDPS")
		base_ehp = finite(base_out.TotalEHP) and tonumber(base_out.TotalEHP) or 0
		base_life = finite(base_out.Life) and tonumber(base_out.Life) or 0
		base_spirit = finite(base_out.Spirit) and tonumber(base_out.Spirit) or 0
		local base_mod_db = build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.player and build.calcsTab.mainEnv.player.modDB or nil
		local stripped_cache = {}

		for idx, entry in ipairs(entries) do
			local parsed_reps, items_only, parse_err = parse_replacements(type(entry) == "table" and entry.replacements or nil)
			if parse_err ~= nil then
				results[idx] = { slot = tostring(type(entry) == "table" and entry.slot or ""), valid = false, reason = parse_err }
			else
				local needs_cow = (entry.atomicWeaponPair == true) or (#parsed_reps ~= 1) or (parsed_reps[1].item == nil)
				if not needs_cow then
					local cur_item = slot_equipped_item(items_tab, parsed_reps[1].slotName)
					if has_granted_skills(cur_item) or has_granted_skills(parsed_reps[1].item)
						or is_timeless_jewel(cur_item) or is_timeless_jewel(parsed_reps[1].item) then
						needs_cow = true
					elseif parsed_reps[1].slotName:match("^Weapon 1") then
						local cur_k = classify_engine_hand_kind(cur_item)
						local cand_k = classify_engine_hand_kind(parsed_reps[1].item)
						if cur_k ~= cand_k and (cur_k == "2h" or cand_k == "2h" or cur_k == "bow" or cand_k == "bow") then
							needs_cow = true
						end
					end
				end

				if not needs_cow then
					local rep = parsed_reps[1]
					local sl = items_tab.slots and items_tab.slots[rep.slotName]
					if not sl then
						results[idx] = { slot = tostring(entry.slot or ""), valid = false, reason = "unknown_slot" }
					elseif not items_tab:IsItemValidForSlot(rep.item, sl.slotName) then
						results[idx] = { slot = tostring(entry.slot or ""), valid = false, reason = "invalid_for_slot" }
					else
						local ok_c, out = pcall(calc_func, { repSlotName = sl.slotName, repItem = rep.item }, use_full_dps)
						if not ok_c or type(out) ~= "table" then
							results[idx] = { slot = tostring(entry.slot or ""), valid = false, reason = "calc_failed" }
						else
							local stripped_out = nil
							if has_attr_requirements(items_only) then
								stripped_out = stripped_cache[sl.slotName]
								if stripped_out == nil then
									local ok_u, u_out = pcall(calc_func, { repSlotName = sl.slotName, repItem = nil }, use_full_dps)
									if ok_u and type(u_out) == "table" then
										stripped_out = u_out
										stripped_cache[sl.slotName] = u_out
									end
								end
							end
							local unmet = check_unmet_requirements(items_only, out, stripped_out, base_out, build, base_mod_db)
							results[idx] = format_eval_row(
								entry, out, unmet, base_dps, base_ehp, base_life, base_spirit,
								dps_key, "calc_func", nil, nil
							)
						end
					end
				else
					if cow_sid == nil then
						local snap_res = COW.rpc_handlers.cow_snapshot({})
						cow_sid = snap_res and snap_res.snapId
					end
					results[idx] = eval_single_via_cow(
						build, items_tab, COW, ISC, cow_sid, entry, parsed_reps, items_only,
						base_out, base_dps, base_ehp, base_life, base_spirit, dps_key
					)
				end
			end
			if gc_tick then gc_tick() end
		end
	end)

	if cow_sid ~= nil then
		pcall(COW.rpc_handlers.cow_restore, { snapId = cow_sid, drop = true, rebuild = true })
	end
	if restore_cfg ~= nil then
		pcall(restore_cfg)
	end
	if not ok_all then error(err_all, 0) end

	return {
		game = "poe2",
		normalizedConfig = normalize_cfg,
		activeWeaponSet = active_ws,
		primaryDpsKey = dps_key,
		baseDps = round_to(base_dps, 2),
		baseEhp = round_to(base_ehp, 2),
		results = results,
		elapsedMs = now_ms() - t0,
	}
end

local function handle_eval_compare_slots(params)
	return H.with_batch_gc(function(gc_tick)
		return run_eval_compare_slots(params, gc_tick)
	end)
end

M.rpc_handlers = {
	eval_compare_slots = handle_eval_compare_slots,
}

return M
