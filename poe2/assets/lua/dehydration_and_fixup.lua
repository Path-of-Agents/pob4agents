-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 4-Dim Honest Dehydration (preserving quest* & resistancePenalty, stripping Charm/Utopia bloat)
-- and #2536 Smart Main-Skill Group + StatSetIndex Selector.
local calcs = require("Modules.Calcs")
local H = require("pob_host")
local WS = require("weapon_set_abi")
local now_ms, get_build = H.now_ms, H.get_build
local M = {}

local function get_shields()
	local loaded = package.loaded.poe2_shields
	if type(loaded) == "table" then return loaded end
	local ok, mod = pcall(require, "poe2_shields")
	if ok and type(mod) == "table" then return mod end
	return nil
end

local function tr_zh(s)
	if type(s) ~= "string" or s == "" or type(PobToolsTranslateDisplay) ~= "function" then return nil end
	local zh = PobToolsTranslateDisplay(s)
	return (type(zh) == "string" and zh ~= "" and zh ~= s) and zh or nil
end

local function gem_tr_zh(gid, name)
	if type(name) ~= "string" or name == "" then return nil end
	if type(PobToolsGemNameZh) == "function" then
		local zh = PobToolsGemNameZh(gid, name)
		if type(zh) == "string" and zh ~= "" and zh ~= name then return zh end
	end
	return tr_zh(name)
end

local function item_tr_zh(item, fallback_name)
	if type(item) == "table" and type(PobToolsItemNameZh) == "function" then
		local zh = PobToolsItemNameZh(item)
		if type(zh) == "string" and zh ~= "" and zh ~= fallback_name then return zh end
	end
	return tr_zh(fallback_name)
end

local function primary_dps(out)
	if (out.FullDPS or 0) > 0 then return out.FullDPS, "FullDPS" end
	return out.CombinedDPS or out.TotalDPS or 0, "CombinedDPS"
end

local function without_undo(build, fn)
	local noop = function() end
	local tabs = { build.itemsTab, build.skillsTab, build.configTab, build.spec, build.treeTab }
	local saved = {}
	for i = 1, 5 do
		local t = tabs[i]
		if type(t) == "table" then
			saved[i] = rawget(t, "AddUndoState")
			t.AddUndoState = noop
		end
	end
	local ok, r1, r2 = xpcall(fn, debug.traceback)
	for i = 1, 5 do
		local t = tabs[i]
		if type(t) == "table" then t.AddUndoState = saved[i] end
	end
	if not ok then error(r1, 0) end
	return r1, r2
end

local function copy_statset_map(src, ge_id, ssi)
	local out = {}
	if type(src) == "table" then
		for k, v in pairs(src) do
			if k ~= "index" then out[k] = v end
		end
	end
	if ge_id ~= nil and ssi ~= nil then
		out[ge_id] = ssi
	end
	return out
end

local function copy_scenario(sc)
	if type(sc) ~= "table" then return nil end
	local out = {}
	for k, v in pairs(sc) do out[k] = v end
	return out
end

local function handle_eval_honest_dehydration(_params)
	local build, t0 = get_build(), now_ms()
	return without_undo(build, function()
		local ct = build.configTab
		local cs = ct and ct.configSets and ct.activeConfigSetId and ct.configSets[ct.activeConfigSetId]
		local cfg_targets = {}
		if type(cs) == "table" and type(cs.input) == "table" then cfg_targets[#cfg_targets + 1] = cs.input end
		if type(ct) == "table" and type(ct.input) == "table" and ct.input ~= (cs and cs.input) then
			cfg_targets[#cfg_targets + 1] = ct.input
		end
		local items_tab = build.itemsTab
		local aset = items_tab and items_tab.activeItemSet
		local saved_cfgs, saved_charms, saved_mod_flag = {}, {}, nil
		if items_tab then saved_mod_flag = items_tab.modFlag end
		local charm_slots = WS.collect_numbered_slots(items_tab, "^Charm (%d+)$")
		for i = 1, #cfg_targets do saved_cfgs[i] = copy_scenario(cfg_targets[i]) end
		for _, c in ipairs(charm_slots) do
			local sl = items_tab and items_tab.slots and items_tab.slots[c.name]
			if sl then
				local aset_sl = type(aset) == "table" and aset[c.name] or nil
				local act_c = type(sl.controls) == "table" and sl.controls.activate or nil
				local sv = { sl = sl.active }
				if type(act_c) == "table" then sv.ctrl = act_c.state end
				if type(aset_sl) == "table" then sv.as = aset_sl.active end
				saved_charms[c.name] = sv
			end
		end

		local function apply_overlay(overlay, disable_charms, restore_mod_flag)
			for i = 1, #cfg_targets do
				local cfg_in = cfg_targets[i]
				for k in pairs(cfg_in) do cfg_in[k] = nil end
				for k, v in pairs(saved_cfgs[i]) do cfg_in[k] = v end
				for k, v in pairs(overlay or {}) do
					if not tostring(k):match("^quest") and k ~= "resistancePenalty" then
						cfg_in[k] = v
					end
				end
			end
			for _, c in ipairs(charm_slots) do
				local sl = items_tab and items_tab.slots and items_tab.slots[c.name]
				local sv = saved_charms[c.name]
				if sl and sv then
					sl.active = (not disable_charms) and sv.sl
					local act_c = type(sl.controls) == "table" and sl.controls.activate or nil
					if type(act_c) == "table" then act_c.state = (not disable_charms) and sv.ctrl end
					local aset_sl = type(aset) == "table" and aset[c.name] or nil
					if type(aset_sl) == "table" then aset_sl.active = (not disable_charms) and sv.as end
				end
			end
			if items_tab then
				if restore_mod_flag then
					items_tab.modFlag = saved_mod_flag
				elseif disable_charms or overlay ~= nil then
					items_tab.modFlag = true
				end
			end
		end

		local off = {
			conditionKilledRecently = false, conditionUsingCharm = false,
			usePowerCharges = false, useFrenzyCharges = false, useEnduranceCharges = false,
		}
		local function with_ov(base, extra)
			local t = copy_scenario(base)
			for k, v in pairs(extra) do t[k] = v end
			return t
		end
		local on = { conditionHitRecently = true, usePowerCharges = true, useFrenzyCharges = true, useEnduranceCharges = true }
		local scenarios = {
			{ name = "asLoaded", disableCharms = false, overlay = nil },
			{ name = "SameEnemySustained", disableCharms = true, overlay = off },
			{ name = "PinnacleSustained", disableCharms = true, overlay = with_ov(off, { enemyIsBoss = "Pinnacle" }) },
			{ name = "Burst", disableCharms = true, overlay = with_ov(on, { enemyIsBoss = "Pinnacle", conditionKilledRecently = false, conditionUsingCharm = false }) },
			{ name = "WorstHit", disableCharms = true, overlay = { enemyIsBoss = "Pinnacle", enemyDamageRollRange = 100, conditionKilledRecently = false, conditionUsingCharm = false } },
			{ name = "fullBuffedCeiling", disableCharms = false, overlay = with_ov(on, { enemyIsBoss = "None", conditionKilledRecently = true }) },
		}

		local out_sc = {}
		local ok, err = pcall(function()
			for _, sc in ipairs(scenarios) do
				apply_overlay(sc.overlay, sc.disableCharms, false)
				build.configTab:BuildModList()
				local res_env = calcs.buildOutput(build, "MAIN")
				local out = (res_env and res_env.player and res_env.player.output) or {}
				local mod_db = res_env and res_env.player and res_env.player.modDB
				local dps, dps_key = primary_dps(out)
				local ch_raw = tonumber(out.ChaosMaximumHitTaken)
				local is_ci = ((tonumber(out.Life) or 0) <= 1 and (tonumber(out.EnergyShield) or 0) > 0)
					or (mod_db and mod_db:Flag(nil, "ChaosInoculation") or false)
					or (ch_raw == math.huge)
				local ch_finite = ch_raw ~= nil and ch_raw == ch_raw and ch_raw ~= math.huge and ch_raw ~= -math.huge
				out_sc[sc.name] = {
					dps = dps, dpsKey = dps_key,
					totalEhp = tonumber(out.TotalEHP) or 0,
					spirit = tonumber(out.Spirit) or 0,
					spiritUnreserved = tonumber(out.SpiritUnreserved) or 0,
					physMaxHit = tonumber(out.PhysicalMaximumHitTaken) or 0,
					eleMinMaxHit = math.min(tonumber(out.FireMaximumHitTaken) or 0, tonumber(out.ColdMaximumHitTaken) or 0, tonumber(out.LightningMaximumHitTaken) or 0),
					chaosMaxHit = (not is_ci and ch_finite) and ch_raw or nil,
					chaosImmune = is_ci,
				}
			end
		end)
		apply_overlay(nil, false, true)
		pcall(function()
			build.configTab:BuildModList()
			build.calcsTab:BuildOutput()
		end)
		if not ok then error(err, 0) end

		out_sc.Raw = copy_scenario(out_sc.fullBuffedCeiling)

		local function ratio(a, b) return (b > 0) and (math.floor((a / b) * 100 + 0.5) / 100) or 0 end
		local d1, d2, d3 = (out_sc.asLoaded and out_sc.asLoaded.dps) or 0, (out_sc.SameEnemySustained and out_sc.SameEnemySustained.dps) or 0, (out_sc.PinnacleSustained and out_sc.PinnacleSustained.dps) or 0
		local e1, e2, e3 = (out_sc.asLoaded and out_sc.asLoaded.totalEhp) or 0, (out_sc.SameEnemySustained and out_sc.SameEnemySustained.totalEhp) or 0, (out_sc.PinnacleSustained and out_sc.PinnacleSustained.totalEhp) or 0
		return {
			game = "poe2",
			preservedQuestRewards = true,
			preservedResistancePenalty = true,
			strippedCharmAndUtopiaBloat = true,
			baselineMode = "asLoaded",
			scenarios = out_sc,
			dpsInflationRatio = ratio(d1, d3),
			ehpInflationRatio = ratio(e1, e3),
			conditionDependencyDpsRatio = ratio(d1, d2),
			conditionDependencyEhpRatio = ratio(e1, e2),
			scenarioDeltaDpsRatio = ratio(d2, d3),
			scenarioDeltaEhpRatio = ratio(e2, e3),
			elapsedMs = now_ms() - t0,
		}
	end)
end

local function handle_select_best_main_skill(params)
	params = type(params) == "table" and params or {}
	local do_apply = params.apply ~= false
	local build = get_build()
	local st = build.skillsTab
	local list = (st and st.socketGroupList) or {}
	if #list == 0 then return { ok = true, changed = false } end

	local cur_grp = build.mainSocketGroup or 1
	local cur_out = (build.calcsTab and build.calcsTab.mainOutput) or {}
	local cur_dps = primary_dps(cur_out)

	local function get_cur_statset(grp)
		local dl = grp and grp.displaySkillList
		local as = dl and dl[grp.mainActiveSkill or 1]
		local ae = as and as.activeEffect
		if not ae or not ae.srcInstance or not ae.grantedEffect then return 1, nil, nil end
		local ge_id = ae.grantedEffect.id
		local ss_tbl = ae.srcInstance.statSet
		local idx = (type(ss_tbl) == "table" and (ss_tbl[ge_id] or ss_tbl.index)) or 1
		return idx, ae, ge_id
	end

	local cur_ss = get_cur_statset(list[cur_grp])
	if cur_dps > 0 then
		return { ok = true, changed = false, beforeGroup = cur_grp, afterGroup = cur_grp, beforeStatSet = cur_ss, afterStatSet = cur_ss, beforeDps = cur_dps, afterDps = cur_dps }
	end

	local best_grp, best_ss, best_dps, best_name, best_ss_label = cur_grp, cur_ss, cur_dps, "", nil
	local saved_grp = build.mainSocketGroup
	for gi, grp in ipairs(list) do
		if grp and grp.enabled ~= false and type(grp.gemList) == "table" and #grp.gemList > 0 then
			build.mainSocketGroup = gi
			local res_env = calcs.buildOutput(build, "MAIN")
			local out = (res_env and res_env.player and res_env.player.output) or {}
			local d = primary_dps(out)
			local sk = res_env and res_env.player and res_env.player.mainSkill
			local ae = sk and sk.activeEffect
			local ge = ae and ae.grantedEffect
			local nm = (ge and ge.name) or (grp.gemList[1] and grp.gemList[1].nameSpec) or ""
			if d > best_dps then
				best_grp, best_ss, best_dps, best_name, best_ss_label = gi, 1, d, nm, nil
			end
			if ge and type(ge.statSets) == "table" and #ge.statSets > 1 and ae.srcInstance then
				local src_inst = ae.srcInstance
				local prev_ss = src_inst.statSet
				local prev_ss_calcs = src_inst.statSetCalcs
				for ssi = 1, #ge.statSets do
					src_inst.statSet = copy_statset_map(prev_ss, ge.id, ssi)
					src_inst.statSetCalcs = copy_statset_map(prev_ss_calcs, ge.id, ssi)
					local env2 = calcs.buildOutput(build, "MAIN")
					local out2 = (env2 and env2.player and env2.player.output) or {}
					local d2 = primary_dps(out2)
					if d2 > best_dps then
						best_grp, best_ss, best_dps, best_name = gi, ssi, d2, nm
						best_ss_label = ge.statSets[ssi] and ge.statSets[ssi].label or tostring(ssi)
					end
				end
				src_inst.statSet = prev_ss
				src_inst.statSetCalcs = prev_ss_calcs
			end
		end
	end

	local changed = (best_dps > cur_dps) and (best_grp ~= cur_grp or best_ss ~= cur_ss)
	if changed and do_apply then
		build.mainSocketGroup = best_grp
		local grp = list[best_grp]
		if grp and best_ss >= 1 then
			local _, ae, ge_id = get_cur_statset(grp)
			if ae and ae.srcInstance and ge_id then
				ae.srcInstance.statSet = copy_statset_map(ae.srcInstance.statSet, ge_id, best_ss)
				ae.srcInstance.statSetCalcs = copy_statset_map(ae.srcInstance.statSetCalcs, ge_id, best_ss)
			end
		end
		build.buildFlag = true
		H.frame()
	else
		build.mainSocketGroup = saved_grp
		build.calcsTab:BuildOutput()
	end
	return {
		ok = true, changed = changed, recommended = changed, applied = changed and do_apply,
		beforeGroup = cur_grp, afterGroup = best_grp, beforeStatSet = cur_ss, afterStatSet = best_ss,
		skillName = best_name, statSetLabel = best_ss_label, beforeDps = cur_dps, afterDps = best_dps,
	}
end

local function detect_ws2_state(build)
	local items_tab = build and build.itemsTab
	local aset = items_tab and items_tab.activeItemSet
	local ws2_has_item = WS.weapon_set_has_item(items_tab, aset, 2)
	local ws3_has_item = WS.weapon_set_has_item(items_tab, aset, 3)
	local _, u2, u3 = WS.count_weapon_set_nodes(build and build.spec)
	local ws2_tree_configured = u2 > 0
	local ws3_tree_configured = u3 > 0
	local ws2_excl_skill, ws3_excl_skill = false, false
	for _, grp in ipairs((build and build.skillsTab and build.skillsTab.socketGroupList) or {}) do
		if grp and grp.enabled ~= false then
			local sn = tostring(grp.slot or "")
			if sn:find("Swap", 1, true) or (grp.set2 == true and grp.set1 == false) then
				ws2_excl_skill = true
			end
			if sn:find("Set 3", 1, true) or (grp.set3 == true and grp.set1 == false and grp.set2 == false) then
				ws3_excl_skill = true
			end
		end
	end
	return (ws2_has_item or ws2_excl_skill), ws2_tree_configured, (ws3_has_item or ws3_excl_skill), ws3_tree_configured
end

local function has_reserves_in_all_weapon_sets(active_skill, sd, ge)
	if type(sd) == "table" and sd.reservesInAllWeaponSets == true then return true end
	local ae = type(active_skill) == "table" and active_skill.activeEffect or nil
	local ss = (type(ae) == "table" and ae.statSet) or (type(ge) == "table" and type(ge.statSets) == "table" and ge.statSets[1]) or nil
	local stats = type(ss) == "table" and (ss.stats or (type(ss.statSet) == "table" and ss.statSet.stats)) or nil
	if type(stats) == "table" then
		for _, stat_name in ipairs(stats) do
			if stat_name == "display_skill_reserves_in_all_weapon_sets" then return true end
		end
	end
	return false
end

local function collect_spirit_breakdown(build)
	local ct = build and build.calcsTab
	local env = (ct and ct.calcsEnv) or (ct and ct.mainEnv)
	if not env or not env.player or not env.player.breakdown or not env.player.breakdown.SpiritReserved then
		local ok_c, built = pcall(calcs.buildOutput, build, "CALCS")
		local has_output = ok_c and type(built) == "table" and type(built.player) == "table" and type(built.player.output) == "table"
		if has_output then
			env = built
		else
			local shields = get_shields()
			if shields and type(shields.record_main_output_fault) == "function" then
				local reason
				if not ok_c then
					reason = "collect_spirit_breakdown CALCS buildOutput failed: " .. tostring(built)
				else
					reason = "collect_spirit_breakdown CALCS buildOutput returned nil player.output (#2529)"
				end
				shields.record_main_output_fault(ct, reason)
			end
			if ok_c and type(built) == "table" and type(built.player) == "table" then
				env = built
			elseif ct then
				env = ct.calcsEnv or ct.mainEnv
			end
		end
	end
	local player = env and env.player or {}
	local out = player.output or {}
	local sp_tot = tonumber(out.Spirit) or 0
	local sp_unres = tonumber(out.SpiritUnreserved) or sp_tot
	local sp_res_clamped = tonumber(out.SpiritReserved) or math.max(0, math.min(sp_tot, sp_tot - sp_unres))
	local sp_demanded = math.max(0, sp_tot - sp_unres)

	local sg_index_map = {}
	local sg_list = (build and build.skillsTab and build.skillsTab.socketGroupList) or {}
	for gi, sg in ipairs(sg_list) do
		sg_index_map[sg] = gi
	end

	local raw_bd = (player.breakdown and player.breakdown.SpiritReserved and player.breakdown.SpiritReserved.reservations) or {}
	local breakdown_rows = {}
	for _, row in ipairs(raw_bd) do
		if type(row) == "table" then
			breakdown_rows[#breakdown_rows + 1] = {
				skillName = tostring(row.skillName or ""),
				base = row.base,
				mult = row.mult or nil,
				more = row.more or nil,
				inc = row.inc or nil,
				efficiency = row.efficiency or nil,
				efficiencyMore = row.efficiencyMore or nil,
				count = row.count or nil,
				total = row.total,
			}
		end
	end

	local entries = {}
	for _, active_skill in ipairs(player.activeSkillList or {}) do
		local ae = active_skill and active_skill.activeEffect
		local ge = ae and ae.grantedEffect
		local src = ae and ae.srcInstance
		local sd = active_skill and active_skill.skillData or {}
		local sg = active_skill and active_skill.socketGroup
		local total_flat = tonumber(sd.SpiritReservedBase) or 0
		local total_pct = tonumber(sd.SpiritReservedPercent) or 0
		local no_res = (src and src.noReservation) and true or false
		local from_item = ((src and src.fromItem) or (sg and sg.sourceItem ~= nil)) and true or false
		local disabled = (active_skill and active_skill.skillFlags and active_skill.skillFlags.disable) and true or false
		local has_res_type = (active_skill and active_skill.skillTypes and SkillType and active_skill.skillTypes[SkillType.HasReservation]) and true or false
		local orig_lvl = (ge and ge.levels and ae and ae.level) and ge.levels[ae.level] or nil
		local orig_flat = orig_lvl and tonumber(orig_lvl.spiritReservationFlat) or 0
		local orig_pct = orig_lvl and tonumber(orig_lvl.spiritReservationPercent) or 0

		local include = (total_flat > 0) or (total_pct > 0) or (no_res and not disabled and (has_res_type or orig_flat > 0 or orig_pct > 0))
		if include then
			local group_idx = (sg and sg_index_map[sg]) or 0
			local skill_name = (ge and type(ge.name) == "string" and ge.name ~= "" and ge.name)
				or (src and type(src.nameSpec) == "string" and src.nameSpec ~= "" and src.nameSpec)
				or ""
			local grp_label = (sg and type(sg.label) == "string" and sg.label ~= "" and sg.label)
				or skill_name
				or ("Group #" .. tostring(group_idx))
			local skill_id = (ge and tostring(ge.id or "")) or (src and tostring(src.skillId or "")) or ""
			local src_slot = (sg and type(sg.slot) == "string" and sg.slot ~= "" and sg.slot) or nil
			local src_item = (sg and sg.sourceItem and (sg.sourceItem.title or sg.sourceItem.name)) or nil

			local raw_supports = {}
			local sup_base_sum = 0
			-- PoB2 CalcActiveSkill.lua returns before merging support ExtraSpirit mods when
			-- a skill is disabled (e.g. Wind Dancer without a valid weapon), so verify
			-- ExtraSpirit > 0 on skillModList whenever present.
			local has_mod_list = type(active_skill.skillModList) == "table"
				and type(active_skill.skillModList.Sum) == "function"
			local extra_spirit = has_mod_list
				and (tonumber(active_skill.skillModList:Sum("BASE", active_skill.skillCfg, "ExtraSpirit")) or 0)
				or nil
			if (not disabled) and (extra_spirit == nil or extra_spirit > 0) then
				for _, eff in ipairs(active_skill.effectList or {}) do
					local sge = eff and eff.grantedEffect
					if sge and sge.support then
						local slvl = eff.grantedEffectLevel
							or (sge.levels and eff.level and sge.levels[eff.level])
							or (sge.levels and sge.levels[1])
							or nil
						local sflat = slvl and tonumber(slvl.spiritReservationFlat) or 0
						if sflat > 0 then
							sup_base_sum = sup_base_sum + sflat
							raw_supports[#raw_supports + 1] = {
								name = (type(sge.name) == "string" and sge.name ~= "" and sge.name)
									or (eff.srcInstance and tostring(eff.srcInstance.nameSpec or ""))
									or "",
								skillId = tostring(sge.id or ""),
								baseFlat = sflat,
							}
						end
					end
				end
			end

			local pct_flat = 0
			if total_pct > 0 and sp_tot > 0 then
				pct_flat = math.min(total_flat, math.ceil(sp_tot * total_pct / 100))
			end
			local flat_pool = math.max(0, total_flat - pct_flat)
			local active_base_flat = no_res and 0
				or (tonumber(sd.spiritReservationFlat)
					or (ae and ae.grantedEffectLevel and tonumber(ae.grantedEffectLevel.spiritReservationFlat))
					or 0)
			local supports_out = {}
			local active_reserved_flat = total_flat

			local function sup_row(s, alloc)
				return { name = s.name, nameZh = gem_tr_zh(s.skillId, s.name), skillId = s.skillId, baseFlat = s.baseFlat, reservedFlat = alloc }
			end
			if #raw_supports > 0 then
				if active_base_flat + sup_base_sum == flat_pool then
					active_reserved_flat = active_base_flat + pct_flat
					for _, s in ipairs(raw_supports) do
						supports_out[#supports_out + 1] = sup_row(s, s.baseFlat)
					end
				elseif active_base_flat == 0 then
					active_reserved_flat = pct_flat
					local remaining = flat_pool
					for si, s in ipairs(raw_supports) do
						local alloc = (si == #raw_supports) and math.max(0, remaining)
							or math.min(remaining, math.floor(s.baseFlat * flat_pool / math.max(1, sup_base_sum) + 0.5))
						remaining = math.max(0, remaining - alloc)
						supports_out[#supports_out + 1] = sup_row(s, alloc)
					end
				else
					local denom = math.max(1, active_base_flat + sup_base_sum)
					local sup_alloc_sum = 0
					for _, s in ipairs(raw_supports) do
						local alloc = math.min(math.max(0, flat_pool - sup_alloc_sum), math.floor(s.baseFlat * flat_pool / denom + 0.5))
						sup_alloc_sum = sup_alloc_sum + alloc
						supports_out[#supports_out + 1] = sup_row(s, alloc)
					end
					active_reserved_flat = pct_flat + math.max(0, flat_pool - sup_alloc_sum)
				end
			elseif no_res and total_flat == 0 then
				active_reserved_flat = 0
			end

			local skill_name_zh = gem_tr_zh(skill_id, skill_name)
			local has_user_label = sg and type(sg.label) == "string" and sg.label ~= ""
			local src_item_zh = (sg and sg.sourceItem and item_tr_zh(sg.sourceItem, src_item)) or tr_zh(src_item)
			local reserves_all_ws = has_reserves_in_all_weapon_sets(active_skill, sd, ge)
			local set1 = reserves_all_ws or (sg == nil) or (sg.set1 ~= false)
			local set2 = reserves_all_ws or (sg == nil) or (sg.set2 ~= false)
			local set3 = reserves_all_ws or (sg == nil) or (sg.set3 ~= false)
			entries[#entries + 1] = {
				groupIndex = group_idx,
				label = grp_label,
				labelZh = (not has_user_label) and skill_name_zh or nil,
				name = skill_name,
				nameZh = skill_name_zh,
				skillId = skill_id,
				reservedFlat = active_reserved_flat,
				totalGroupReservedFlat = total_flat,
				reservedPercent = total_pct,
				noReservation = no_res,
				fromItem = from_item,
				sourceSlot = src_slot,
				sourceItemName = src_item,
				sourceItemNameZh = src_item_zh,
				set1 = set1,
				set2 = set2,
				set3 = set3,
				reservesInAllWeaponSets = reserves_all_ws,
				supports = supports_out,
			}
		end
	end

	local ws2_pop, ws2_tree_configured, ws3_pop, ws3_tree_configured = detect_ws2_state(build)
	local out = {
		game = "poe2",
		spiritTotal = sp_tot,
		spiritReserved = sp_res_clamped,
		spiritDemanded = sp_demanded,
		spiritUnreserved = sp_unres,
		ws2Populated = ws2_pop,
		ws2TreeConfigured = ws2_tree_configured,
		entries = entries,
		breakdownReservations = breakdown_rows,
	}
	if ws3_pop or ws3_tree_configured then
		out.ws3Populated = ws3_pop
		out.ws3TreeConfigured = ws3_tree_configured
	end
	return out
end

local function handle_get_spirit_breakdown(_params)
	return collect_spirit_breakdown(get_build())
end

M.collect_spirit_breakdown = collect_spirit_breakdown

M.rpc_handlers = {
	eval_honest_dehydration = handle_eval_honest_dehydration,
	select_best_main_skill = handle_select_best_main_skill,
	get_spirit_breakdown = handle_get_spirit_breakdown,
}

return M
