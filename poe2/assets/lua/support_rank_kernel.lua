-- SPDX-License-Identifier: GPL-3.0-only
-- Zero-residue batch CoW support-gem evaluator for PoE2 (`rank_supports` RPC).
-- Mounted in headless_runner.lua (`caps.supportRankKernel = true`).
local H = require("pob_host")
local function load_sibling(mod_name)
	local ok, mod = pcall(require, mod_name)
	if ok and type(mod) == "table" then return mod end
	local src = (debug.getinfo(1, "S") or {}).source or ""
	local dir = (_G.__POB_LUA_DIR or src:gsub("\\", "/"):match("^@?(.*)/[^/]+$") or "."):gsub("\\", "/")
	return dofile(dir .. "/" .. mod_name .. ".lua")
end
local DC = load_sibling("cow_derived_cache")
local now_ms, get_build = H.now_ms, H.get_build
local M = {}

local function finite_num(v)
	if type(v) ~= "number" then return nil end
	if v ~= v or v == math.huge or v == -math.huge then return nil end
	return v
end

local function gem_tr_zh(gid, name)
	if type(name) ~= "string" or name == "" or type(PobToolsGemNameZh) ~= "function" then return nil end
	local zh = PobToolsGemNameZh(gid, name)
	return (type(zh) == "string" and zh ~= "" and zh ~= name) and zh or nil
end

local function active_locale_lang()
	if type(PobToolsGetLocale) ~= "function" then return nil end
	local loc = PobToolsGetLocale()
	if type(loc) ~= "table" then return nil end
	if loc.translate == false or loc.lang == "en" then return "en" end
	return type(loc.lang) == "string" and loc.lang ~= "" and loc.lang or nil
end

local function shallow_copy(t)
	if type(t) ~= "table" then return t end
	local out = {}
	for k, v in pairs(t) do out[k] = v end
	return out
end

local function deep_copy(v, depth, seen)
	if type(v) ~= "table" then return v end
	local d = depth or 0
	if d >= 8 then return shallow_copy(v) end
	seen = seen or {}
	if seen[v] ~= nil then return seen[v] end
	local out = {}
	seen[v] = out
	for k, val in pairs(v) do out[k] = deep_copy(val, d + 1, seen) end
	return out
end

local function clone_gem_list(list)
	local out = {}
	if type(list) == "table" then
		for i = 1, #list do out[i] = shallow_copy(list[i]) end
	end
	return out
end

local function primary_dps(out, allow_full_dps)
	if allow_full_dps ~= false then
		local full = finite_num(out and out.FullDPS) or 0
		if full > 0 then return full, "FullDPS" end
	end
	local comb = finite_num(out and out.CombinedDPS)
	if comb ~= nil then return comb, "CombinedDPS" end
	return finite_num(out and out.TotalDPS) or 0, "TotalDPS"
end

local function read_dps_by_key(out, dps_key)
	if dps_key == "FullDPS" then return finite_num(out and out.FullDPS) or 0 end
	if dps_key == "CombinedDPS" then
		return finite_num(out and out.CombinedDPS) or finite_num(out and out.TotalDPS) or 0
	end
	return finite_num(out and out.TotalDPS) or finite_num(out and out.CombinedDPS) or 0
end

local function snapshot_metrics(out, dps_key, allow_full_dps)
	local dps, key
	if dps_key ~= nil then
		dps, key = read_dps_by_key(out, dps_key), dps_key
	else
		dps, key = primary_dps(out, allow_full_dps)
	end
	return {
		dpsKey = key,
		dps = dps,
		ehp = finite_num(out and out.TotalEHP) or 0,
		spiritUnreserved = finite_num(out and out.SpiritUnreserved) or 0,
		manaCost = finite_num(out and out.ManaCost) or 0,
	}
end

local function pct_delta(delta, base)
	if math.abs(base) <= 1e-6 then
		return math.abs(delta) <= 1e-6 and 0 or 100
	end
	return math.floor((delta / math.abs(base)) * 1000 + 0.5) / 10
end

local function values_close(a, b)
	return math.abs((a or 0) - (b or 0)) <= 1e-6 * math.max(1.0, math.abs(b or 0))
end

local function resolve_default_support_level_quality(gem_list)
	local max_lvl, max_qual, found = nil, nil, false
	for _, gem in ipairs(gem_list or {}) do
		local ge = gem.grantedEffect or (gem.gemData and gem.gemData.grantedEffect)
		if gem.enabled ~= false and ge and ge.support then
			found = true
			local lvl = finite_num(gem.level)
			local qual = finite_num(gem.quality)
			if lvl ~= nil and (max_lvl == nil or lvl > max_lvl) then max_lvl = lvl end
			if qual ~= nil and (max_qual == nil or qual > max_qual) then max_qual = qual end
		end
	end
	if not found then return 20, 0 end
	return math.floor(max_lvl or 20), math.floor(max_qual or 0)
end

local function resolve_support_gem_data(build, skills_tab, cand)
	local data = build.data
	if type(data) ~= "table" then return nil end
	if type(cand.gemId) == "string" and cand.gemId ~= "" and type(data.gems) == "table" then
		local gd = data.gems[cand.gemId]
		if gd then return gd end
	end
	if type(cand.grantedEffectId) == "string" and cand.grantedEffectId ~= ""
		and type(data.skills) == "table" and type(data.gemForSkill) == "table" then
		local sk = data.skills[cand.grantedEffectId]
		local gid = sk and data.gemForSkill[sk]
		if gid and type(data.gems) == "table" and data.gems[gid] then
			return data.gems[gid]
		end
	end
	if type(cand.name) == "string" and cand.name ~= "" and type(skills_tab.FindSkillGem) == "function" then
		local _, gd = skills_tab:FindSkillGem(cand.name)
		if gd then return gd end
	end
	return nil
end

local function restore_socket_group(sg, saved_gems, saved_flags)
	sg.gemList = clone_gem_list(saved_gems)
	sg.set1 = saved_flags.set1
	sg.set2 = saved_flags.set2
	sg.set3 = saved_flags.set3
	sg.forcedBoth = saved_flags.forcedBoth
end

local function sync_and_recalc(build, skills_tab, sg)
	if type(skills_tab.weaponSetValidityCache) == "table" then
		skills_tab.weaponSetValidityCache = {}
	end
	if build.calcsTab and type(build.calcsTab.mainEnv) == "table" then
		build.calcsTab.mainEnv.weaponSetEnvs = nil
	end
	if type(skills_tab.ProcessSocketGroup) == "function" then
		skills_tab:ProcessSocketGroup(sg)
	end
	if type(skills_tab.UpdateSocketGroups) == "function" then
		skills_tab:UpdateSocketGroups()
	end
	build.buildFlag = true
	H.frame()
end

local function is_support_effective(build, sg, gem_inst)
	local function check_skill_list(list)
		if type(list) ~= "table" then return false end
		for _, as in ipairs(list) do
			if type(as) == "table" and type(as.effectList) == "table" then
				local same_group = (as.socketGroup == nil) or (as.socketGroup == sg)
				if same_group then
					for _, eff in ipairs(as.effectList) do
						if type(eff) == "table" then
							if eff.srcInstance == gem_inst then return true end
							if gem_inst.skillId and eff.grantedEffect and eff.grantedEffect.id == gem_inst.skillId then
								return true
							end
						end
					end
				end
			end
		end
		return false
	end
	if check_skill_list(sg.displaySkillList) then return true end
	local env = build.calcsTab and build.calcsTab.mainEnv
	if type(env) == "table" and type(env.player) == "table" then
		if env.player.mainSkill and check_skill_list({ env.player.mainSkill }) then return true end
		if check_skill_list(env.player.activeSkillList) then return true end
	end
	return false
end

local function prepare_support_gem_instance(gd, cand_name, cand_lvl, cand_qual)
	local gem_inst = {
		gemId = gd.id, skillId = gd.grantedEffectId, nameSpec = gd.name or cand_name,
		gemData = gd, grantedEffect = gd.grantedEffect, level = cand_lvl, quality = cand_qual,
		enabled = true, count = 1, enableGlobal1 = true, enableGlobal2 = true, enableGlobal3 = true,
	}
	if type(calcLib) == "table" and type(calcLib.validateGemLevel) == "function" then
		pcall(calcLib.validateGemLevel, gem_inst)
	end
	return gem_inst
end

local function collect_socket_group_active_skills(build, sg)
	if type(sg.displaySkillList) == "table" and #sg.displaySkillList > 0 then return sg.displaySkillList end
	local out = {}
	local pl = build.calcsTab and build.calcsTab.mainEnv and build.calcsTab.mainEnv.player
	if type(pl) == "table" then
		if type(pl.activeSkillList) == "table" then
			for _, as in ipairs(pl.activeSkillList) do
				if type(as) == "table" and (as.socketGroup == nil or as.socketGroup == sg) then out[#out + 1] = as end
			end
		end
		if #out == 0 and type(pl.mainSkill) == "table" and (pl.mainSkill.socketGroup == nil or pl.mainSkill.socketGroup == sg) then
			out[1] = pl.mainSkill
		end
	end
	return out
end

local function can_support_socket_group(build, sg, gd, deltas_nonzero)
	if deltas_nonzero then return true end
	if type(calcLib) ~= "table" or type(calcLib.canGrantedEffectSupportActiveSkill) ~= "function" then return false end
	local active_skills = collect_socket_group_active_skills(build, sg)
	if #active_skills == 0 then return false end
	local effects = {}
	if type(gd.grantedEffect) == "table" then effects[1] = gd.grantedEffect end
	if type(gd.additionalGrantedEffects) == "table" then
		for _, extra in ipairs(gd.additionalGrantedEffects) do
			if type(extra) == "table" then effects[#effects + 1] = extra end
		end
	end
	for _, eff in ipairs(effects) do
		if eff.support then
			for _, as in ipairs(active_skills) do
				local ok_can, sup = pcall(calcLib.canGrantedEffectSupportActiveSkill, eff, as)
				if ok_can and sup == true then return true end
			end
		end
	end
	return false
end

local function build_eval_row(gd, cand_name, gem_inst, cand_lvl, cand_qual, eff, cand_m, ref_m)
	local dps_d, ehp_d = cand_m.dps - ref_m.dps, cand_m.ehp - ref_m.ehp
	local display_name = gd.name or cand_name
	local row = {
		name = display_name, gemId = gd.id, grantedEffectId = gd.grantedEffectId,
		level = gem_inst.level or cand_lvl, quality = gem_inst.quality or cand_qual, effective = eff,
		dps = cand_m.dps, dpsDelta = dps_d, dpsPct = pct_delta(dps_d, ref_m.dps),
		ehp = cand_m.ehp, ehpDelta = ehp_d, ehpPct = pct_delta(ehp_d, ref_m.ehp),
		spiritDelta = cand_m.spiritUnreserved - ref_m.spiritUnreserved,
		spiritUnreservedAfter = cand_m.spiritUnreserved,
		manaCostAfter = cand_m.manaCost, manaCostDelta = cand_m.manaCost - ref_m.manaCost,
	}
	local name_zh = gem_tr_zh(gd.grantedEffectId or gd.id, display_name)
	if name_zh ~= nil then row.nameZh = name_zh end
	return row
end

local function eval_candidate_full(build, st, ct, sg, saved_gems, saved_flags, replace_idx, gem_inst, base_metrics, gd, cand_name, cand_lvl, cand_qual)
	local ok_eval, row_or_err = pcall(function()
		restore_socket_group(sg, saved_gems, saved_flags)
		if replace_idx ~= nil then
			sg.gemList[replace_idx] = gem_inst
		else
			sg.gemList[#sg.gemList + 1] = gem_inst
		end
		sync_and_recalc(build, st, sg)
		local cand_m = snapshot_metrics(ct.mainOutput or {}, base_metrics.dpsKey)
		local eff = is_support_effective(build, sg, gem_inst)
		return build_eval_row(gd, cand_name, gem_inst, cand_lvl, cand_qual, eff, cand_m, base_metrics)
	end)
	restore_socket_group(sg, saved_gems, saved_flags)
	return ok_eval, row_or_err
end

local function is_multipart_or_minion_group(build, sg)
	local active_skills = collect_socket_group_active_skills(build, sg)
	if #active_skills > 1 then return true end
	for _, as in ipairs(active_skills) do
		local ae = as.activeEffect
		local ge = ae and ae.grantedEffect
		local sf = as.skillFlags
		if (sf and sf.minion) or as.minion ~= nil or (ge and ge.minionList ~= nil)
			or (ae and ae.srcInstance and ae.srcInstance.skillMinion ~= nil) then
			return true
		end
		if (type(as.parts) == "table" and #as.parts > 1)
			or (ge and type(ge.parts) == "table" and #ge.parts > 1)
			or (ge and type(ge.statSets) == "table" and #ge.statSets > 1) then
			return true
		end
	end
	return false
end

local function eval_candidate_fast(build, sg, slot_idx, orig_slot_gem, calc_func, use_full_dps, fast_opts, ref_metrics, gem_inst, gd, cand_name, cand_lvl, cand_qual)
	sg.gemList[slot_idx] = gem_inst
	local ok_call, cand_out = pcall(calc_func, nil, use_full_dps, fast_opts)
	sg.gemList[slot_idx] = orig_slot_gem
	if not ok_call or type(cand_out) ~= "table" then
		return false, ok_call and "calc_func returned non-table output" or cand_out
	end
	local cand_m = snapshot_metrics(cand_out, ref_metrics.dpsKey)
	local deltas_nonzero =
		math.abs(cand_m.dps - ref_metrics.dps) > 1e-6
		or math.abs(cand_m.ehp - ref_metrics.ehp) > 1e-6
		or math.abs(cand_m.spiritUnreserved - ref_metrics.spiritUnreserved) > 1e-6
		or math.abs(cand_m.manaCost - ref_metrics.manaCost) > 1e-6
	local eff = can_support_socket_group(build, sg, gd, deltas_nonzero)
	if not deltas_nonzero and eff and is_multipart_or_minion_group(build, sg) then
		return false, "fast_path_zero_delta_multipart_or_minion"
	end
	return true, build_eval_row(gd, cand_name, gem_inst, cand_lvl, cand_qual, eff, cand_m, ref_metrics)
end

local function gem_lists_equal(a, b)
	if type(a) ~= "table" or type(b) ~= "table" or #a ~= #b then return false end
	for i = 1, #a do
		local ga, gb = a[i], b[i]
		if ga.gemId ~= gb.gemId or ga.nameSpec ~= gb.nameSpec or ga.skillId ~= gb.skillId
			or ga.level ~= gb.level or ga.quality ~= gb.quality or ga.enabled ~= gb.enabled then
			return false
		end
	end
	return true
end

local function validate_replace_gem_index(build, sg, raw_replace_idx)
	if raw_replace_idx == nil then return nil end
	local replace_idx = math.floor(tonumber(raw_replace_idx) or 0)
	local gem_list = sg.gemList or {}
	if replace_idx < 1 or replace_idx > #gem_list then
		error("rank_supports: invalid replaceGemIndex " .. tostring(raw_replace_idx), 0)
	end
	local target_gem = gem_list[replace_idx]
	local ge = target_gem and (target_gem.grantedEffect or (target_gem.gemData and target_gem.gemData.grantedEffect))
	if not ge and target_gem and type(build.data) == "table" then
		if type(target_gem.gemId) == "string" and type(build.data.gems) == "table" and build.data.gems[target_gem.gemId] then
			ge = build.data.gems[target_gem.gemId].grantedEffect
		elseif type(target_gem.skillId) == "string" and type(build.data.skills) == "table" then
			ge = build.data.skills[target_gem.skillId]
		end
	end
	if not (ge and ge.support) then
		local nm = (target_gem and (target_gem.nameSpec or target_gem.name or target_gem.skillId)) or "unknown"
		error(
			"rank_supports: replaceGemIndex "
				.. tostring(replace_idx)
				.. " targets non-support skill '"
				.. tostring(nm)
				.. "'; only support gems can be replaced",
			0
		)
	end
	return replace_idx
end

local function init_fast_calculator(build, ct, base_m, allow_full)
	local cm = ct.calcs
	if type(cm) ~= "table" or type(cm.getMiscCalculator) ~= "function" then return nil, nil, false, nil end
	local ok, fn, cbase = pcall(cm.getMiscCalculator, build)
	if not ok or type(fn) ~= "function" or type(cbase) ~= "table" then return nil, nil, false, nil end
	local ref_m = snapshot_metrics(cbase, base_m.dpsKey, allow_full)
	local use_full = (allow_full and base_m.dpsKey == "FullDPS") and true or false
	return fn, ref_m, use_full, { nodeAlloc = true, requirementsItems = true, requirementsGems = true, skipEHP = false, fullDPSOnly = false }
end

local function evaluate_candidates_loop(ctx)
	local b, st, ct, sg = ctx.build, ctx.st, ctx.ct, ctx.sg
	local sgems, sflags, ridx = ctx.saved_gems, ctx.saved_flags, ctx.replace_idx
	local dlvl, dqual, bm = ctx.default_lvl, ctx.default_qual, ctx.base_metrics
	local cfn, cref, ufull, fopts = ctx.calc_func, ctx.calc_ref_metrics, ctx.use_full_dps, ctx.fast_opts
	local results = {}
	local sidx = ridx ~= nil and ridx or (#sg.gemList + 1)
	local orig_gem = ridx ~= nil and sg.gemList[ridx] or nil

	for _, raw_c in ipairs(ctx.candidates) do
		local c = type(raw_c) == "table" and raw_c or {}
		local cname = tostring(c.name or "")
		local clvl = c.level ~= nil and math.floor(tonumber(c.level) or dlvl) or dlvl
		local cqual = c.quality ~= nil and math.floor(tonumber(c.quality) or dqual) or dqual
		local gd = resolve_support_gem_data(b, st, c)
		if not gd then
			results[#results + 1] = { name = cname, gemId = c.gemId, grantedEffectId = c.grantedEffectId, skippedReason = "gem_not_found_in_engine", effective = false }
		else
			local gi = prepare_support_gem_instance(gd, cname, clvl, cqual)
			local ok_e, row_e
			if cfn ~= nil then
				ok_e, row_e = eval_candidate_fast(b, sg, sidx, orig_gem, cfn, ufull, fopts, cref, gi, gd, cname, clvl, cqual)
				if not ok_e then
					ok_e, row_e = eval_candidate_full(b, st, ct, sg, sgems, sflags, ridx, gi, bm, gd, cname, clvl, cqual)
					sidx = ridx ~= nil and ridx or (#sg.gemList + 1)
					orig_gem = ridx ~= nil and sg.gemList[ridx] or nil
				end
			else
				ok_e, row_e = eval_candidate_full(b, st, ct, sg, sgems, sflags, ridx, gi, bm, gd, cname, clvl, cqual)
			end
			if ok_e and type(row_e) == "table" then
				results[#results + 1] = row_e
			else
				results[#results + 1] = { name = gd.name or cname, gemId = gd.id, grantedEffectId = gd.grantedEffectId, skippedReason = "eval_error: " .. tostring(row_e), effective = false }
			end
		end
		if ctx.gc_tick then ctx.gc_tick() end
	end
	return results
end

local function collect_baseline_drift(om, pm, sg_gems, saved_gems)
	local drift = {}
	for _, k in ipairs({ "dps", "ehp", "spiritUnreserved", "manaCost" }) do
		if not values_close(pm[k], om[k]) then
			drift[#drift + 1] = string.format("%s: %.6f -> %.6f", k, om[k] or 0, pm[k] or 0)
		end
	end
	if not gem_lists_equal(sg_gems, saved_gems) then drift[#drift + 1] = "gemList_mismatch" end
	return drift
end

local function run_rank_supports(params, gc_tick)
	params = type(params) == "table" and params or {}
	local build, t0 = get_build(), now_ms()
	local st = build and build.skillsTab
	local ct = build and build.calcsTab
	if type(st) ~= "table" or type(ct) ~= "table" then
		error("rank_supports requires an active build with skillsTab and calcsTab", 0)
	end
	local sg_list = st.socketGroupList or {}
	local orig_main_sg = build.mainSocketGroup or 1
	local orig_skill_num = ct.input and ct.input.skill_number
	local group_idx = math.floor(tonumber(params.groupIndex) or orig_main_sg)
	local sg = sg_list[group_idx]
	if type(sg) ~= "table" then
		error("rank_supports: unknown socket group index " .. tostring(group_idx), 0)
	end
	if sg.enabled == false then
		error("rank_supports: socket group " .. tostring(group_idx) .. " is disabled", 0)
	end
	local candidates = params.candidates
	if type(candidates) ~= "table" then
		error("rank_supports requires candidates array", 0)
	end

	local replace_idx = validate_replace_gem_index(build, sg, params.replaceGemIndex)
	local metric = tostring(params.metric or "dps"):lower()
	if metric ~= "dps" and metric ~= "ehp" then metric = "dps" end

	local auto_lvl, auto_qual = resolve_default_support_level_quality(sg.gemList)
	local default_lvl = params.gemLevel ~= nil and math.floor(tonumber(params.gemLevel) or auto_lvl) or auto_lvl
	local default_qual = params.gemQuality ~= nil and math.floor(tonumber(params.gemQuality) or auto_qual) or auto_qual

	-- Capture pre-mutation original state and baseline for strict zero-residue verification.
	local saved_gems = clone_gem_list(sg.gemList)
	local saved_flags = { set1 = sg.set1, set2 = sg.set2, set3 = sg.set3, forcedBoth = sg.forcedBoth }
	local orig_metrics = snapshot_metrics(ct.mainOutput or {}, nil, true)
	local keep_main = (params.keepMainSocketGroup == true)
	local measured_sg = keep_main and sg_list[orig_main_sg] or sg
	local allow_full_dps = (measured_sg ~= nil and measured_sg.includeInFullDPS == true)
	local full_dps_group_count = 0
	for _, g in ipairs(sg_list) do
		if type(g) == "table" and g.enabled ~= false and g.includeInFullDPS == true then
			full_dps_group_count = full_dps_group_count + 1
		end
	end

	local base_metrics, results, shadow_results = nil, {}, nil
	local raw_shadows = type(params.shadowConfigs) == "table" and #params.shadowConfigs > 0 and params.shadowConfigs or nil
	local cfg_in = build.configTab and build.configTab.input
	local saved_cfg = nil
	if raw_shadows and type(cfg_in) == "table" then
		saved_cfg = deep_copy(cfg_in)
	end
	local function reset_cfg_from_saved()
		if saved_cfg == nil or type(cfg_in) ~= "table" then return end
		for k in pairs(cfg_in) do cfg_in[k] = nil end
		for k, v in pairs(saved_cfg) do cfg_in[k] = deep_copy(v) end
	end
	local function restore_cfg()
		reset_cfg_from_saved()
		if saved_cfg ~= nil and build.configTab and type(build.configTab.BuildModList) == "function" then
			pcall(build.configTab.BuildModList, build.configTab)
		end
	end
	local function eval_current_pass()
		local bm = snapshot_metrics(ct.mainOutput or {}, nil, allow_full_dps)
		local fn, ref_m, full_d, fast_o = init_fast_calculator(build, ct, bm, allow_full_dps)
		local rows = evaluate_candidates_loop({
			build = build, st = st, ct = ct, sg = sg,
			saved_gems = saved_gems, saved_flags = saved_flags, replace_idx = replace_idx,
			default_lvl = default_lvl, default_qual = default_qual, base_metrics = bm,
			calc_func = fn, calc_ref_metrics = ref_m, use_full_dps = full_d, fast_opts = fast_o,
			candidates = candidates, gc_tick = gc_tick,
		})
		return bm, rows
	end

	local ok_loop, loop_err = pcall(function()
		if not keep_main and group_idx ~= orig_main_sg then
			build.mainSocketGroup = group_idx
			if ct.input then ct.input.skill_number = group_idx end
			sync_and_recalc(build, st, sg)
		end
		base_metrics, results = eval_current_pass()
		if raw_shadows and saved_cfg ~= nil then
			shadow_results = {}
			for _, sh in ipairs(raw_shadows) do
				local nm = type(sh) == "table" and type(sh.name) == "string" and sh.name or nil
				local ov = type(sh) == "table" and type(sh.configOverrides) == "table" and sh.configOverrides or nil
				if nm and nm ~= "" and ov then
					restore_socket_group(sg, saved_gems, saved_flags)
					reset_cfg_from_saved()
					for k, v in pairs(ov) do
						if type(k) == "string" and k ~= "" and not k:lower():match("^custom_?mods$") then cfg_in[k] = deep_copy(v) end
					end
					if build.configTab and type(build.configTab.BuildModList) == "function" then build.configTab:BuildModList() end
					sync_and_recalc(build, st, sg)
					local sh_b, sh_r = eval_current_pass()
					shadow_results[nm] = { baseline = sh_b, results = sh_r }
				end
			end
		end
	end)

	-- Strict final zero-residue restoration + config restore + derived cache wipe + post-baseline verification.
	restore_socket_group(sg, saved_gems, saved_flags)
	restore_cfg()
	build.mainSocketGroup = orig_main_sg
	if ct.input then ct.input.skill_number = orig_skill_num end
	DC.wipe_derived_stat_caches(build, DC.DEFAULT_DERIVED_STATS)
	sync_and_recalc(build, st, sg)

	if not ok_loop then error(loop_err, 0) end

	local post_metrics = snapshot_metrics(ct.mainOutput or {}, orig_metrics.dpsKey, true)
	local drift = collect_baseline_drift(orig_metrics, post_metrics, sg.gemList, saved_gems)
	local full_dps_scope = (base_metrics.dpsKey == "FullDPS" and full_dps_group_count >= 2)
		and "global_multi_group"
		or (base_metrics.dpsKey == "FullDPS" and "single_group" or "combined_single_group")
	local out = {
		game = "poe2", lang = active_locale_lang(), groupIndex = group_idx, replaceGemIndex = replace_idx,
		metric = metric, defaultGemLevel = default_lvl, defaultGemQuality = default_qual,
		fullDpsGroupCount = full_dps_group_count, fullDpsScope = full_dps_scope,
		baseline = base_metrics, postBaseline = post_metrics,
		verified = (#drift == 0), drift = drift,
		evaluatedCount = #results, results = results, elapsedMs = math.max(0, now_ms() - t0),
	}
	if shadow_results ~= nil then out.shadowResults = shadow_results end
	return out
end

local function handle_rank_supports(params)
	return H.with_batch_gc(function(gc_tick)
		return run_rank_supports(params, gc_tick)
	end)
end

M.supports_shadow_configs = true
M.rpc_handlers = {
	rank_supports = handle_rank_supports,
}

return M
