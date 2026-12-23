-- SPDX-License-Identifier: GPL-3.0-only
-- Self-retiring PoE2 Unsimulated Skill & Meta Trigger Probe:
-- Reads real PoB2 activeSkillList[].infoMessage / infoMessage2 / skillData.triggered / triggerRate
-- so upstream-modeled Meta triggers (CoC, CoEA, Elemental Invocation, etc.) retire automatically,
-- assumption-modeled triggers (Cast on Dodge, Cast on Charm Use) downgrade to yellow caveats,
-- and self-cast fallbacks (Barrier Invocation, Cast on Minion Death, Spellslinger, or missing
-- trigger source) stay red until PoB2 models them. Also flags Summon Squire & Holyflame Link.
local M = {}

local STATIC_UNSIMULATED = {
	{ match = "tempest bell", issue = "#2123", name = "Tempest Bell", reason = "PoB2 does not simulate Bell strike cadence, combo hit rate, or shockwave overlap." },
	{ match = "infernal cry", issue = "#714", name = "Infernal Cry", reason = "PoB2 does not simulate Infernal Cry exert cadence or combust explosion overlap." },
	{ match = "ember fusillade", issue = "#1850", name = "Ember Fusillade", reason = "PoB2 does not simulate multi-projectile volley delay / overlapping shotgunning." },
	{ match = "summon squire", issue = "PoE2-1.0", name = "Summon Squire", reason = "PoB2 does not simulate Summon Squire companion gear, attack rotation, or minion DPS." },
	{ match = "holyflame link", issue = "PoE2-1.0", name = "Holyflame Link", reason = "PoB2 does not simulate Holyflame Link tether buffs, shared effects, or link uptime." },
}

local ASSUMED_META_TRIGGERS = {
	SupportMetaCastOnDodgePlayer = "PoB2 assumes continuous non-stop dodge rolling; actual trigger rate depends on real fight dodge cadence.",
	SupportMetaCastOnCharmUsePlayer = "PoB2 estimates Cast on Charm Use from configured CharmChargesUsedPerSecond; verify real charm charge uptime.",
}

local function ok_zh(zh, base)
	return (type(zh) == "string" and zh ~= "" and zh ~= base) and zh or nil
end

local function gem_tr_zh(gem, nm)
	if type(nm) ~= "string" or nm == "" then return nil end
	local gid = type(gem) == "table" and (gem.grantedEffectId or (gem.gemData and gem.gemData.grantedEffectId)) or nil
	if type(PobToolsGemNameZh) == "function" then
		local zh = ok_zh(PobToolsGemNameZh(gid, nm), nm)
		if zh then return zh end
	end
	if type(PobToolsTranslateDisplay) == "function" then
		return ok_zh(PobToolsTranslateDisplay(nm), nm)
	end
	return nil
end

local function meta_gem_in_group(grp, info1, info_trig)
	if type(grp) == "table" then
		for _, g in ipairs(grp.gemList or {}) do
			local ge = type(g) == "table" and (g.grantedEffect or (g.gemData and g.gemData.grantedEffect)) or nil
			local st = ge and ge.skillTypes
			if g and g.enabled ~= false and type(st) == "table" and SkillType and st[SkillType.Meta] then
				return tostring(g.nameSpec or (ge and ge.name) or ""), g
			end
		end
	end
	local m = (type(info_trig) == "string" and info_trig ~= "" and info_trig)
		or info1:match("^(.+) is not supported yet$")
		or info1:match("^No (.+) Triggering Skill Found$")
		or info1:match("^(.+)'s Trigger:")
		or info1:match("^(.+) Trigger$")
		or info1:match("^(.+) gains no Energy")
		or info1:match("^(.+) has no socketed skills")
		or info1:match("^(.+) cannot store enough Energy")
	return m or "", nil
end

local function probe_skill_trigger_state(build, sk, gi, active_list)
	local info1 = type(sk.infoMessage) == "string" and sk.infoMessage or ""
	local info2 = type(sk.infoMessage2) == "string" and sk.infoMessage2 or ""
	local sd = type(sk.skillData) == "table" and sk.skillData or {}
	if info1 ~= "" or info2 ~= "" or sd.triggered == true then
		return info1, info2, sd.triggered == true, sd.triggerRate, sk.infoTrigger, false
	end
	local ok_c, calcs = pcall(require, "Modules.Calcs")
	if not (ok_c and type(calcs) == "table") then
		return info1, info2, sd.triggered == true, sd.triggerRate, sk.infoTrigger, false
	end
	local grp = sk.socketGroup
	if type(grp) ~= "table" or not gi or gi <= 0 then
		return info1, info2, sd.triggered == true, sd.triggerRate, sk.infoTrigger, false
	end
	local target_as = nil
	local dlist = grp.displaySkillList
	if type(dlist) == "table" then
		for idx, dsk in ipairs(dlist) do
			if dsk == sk or (dsk and dsk.activeEffect and sk.activeEffect and dsk.activeEffect.srcInstance == sk.activeEffect.srcInstance) then
				target_as = idx
				break
			end
		end
	end
	if not target_as and type(active_list) == "table" then
		local pos = 0
		for _, cand in ipairs(active_list) do
			if type(cand) == "table" and cand.socketGroup == grp then
				pos = pos + 1
				if cand == sk then target_as = pos; break end
			end
		end
	end
	local ok_ev, ev, used_main = false, nil, false
	local saved_as = grp.mainActiveSkill
	if type(calcs.initEnv) == "function" and type(calcs.perform) == "function" then
		-- Side-effect-free CALCULATOR mode: avoids clearing gem displayEffect/supportEffect,
		-- overwriting displaySkillList, mutating socketLimitWarning, or polluting GlobalCache["MAIN"].
		local override = { mainSocketGroup = gi, skipWeaponSetContexts = true }
		if build.skillsTab and type(build.skillsTab.GetSocketGroupWeaponSet) == "function" then
			local ok_ws, grp_ws = pcall(build.skillsTab.GetSocketGroupWeaponSet, build.skillsTab, grp)
			if ok_ws and type(grp_ws) == "number" then override.weaponSet = grp_ws end
		end
		if target_as then grp.mainActiveSkill = target_as end
		ok_ev, ev = pcall(function()
			local e = calcs.initEnv(build, "CALCULATOR", override)
			if type(e) == "table" then
				e.buildBreakdown = false
				calcs.perform(e, true)
			end
			return e
		end)
		grp.mainActiveSkill = saved_as
	elseif type(calcs.buildOutput) == "function" then
		local saved_main = build.mainSocketGroup
		build.mainSocketGroup = gi
		if target_as then grp.mainActiveSkill = target_as end
		ok_ev, ev = pcall(calcs.buildOutput, build, "MAIN")
		grp.mainActiveSkill, build.mainSocketGroup = saved_as, saved_main
		used_main = true
	end
	local ms = ok_ev and type(ev) == "table" and ev.player and ev.player.mainSkill or nil
	if type(ms) == "table" then
		local msd = type(ms.skillData) == "table" and ms.skillData or {}
		return tostring(ms.infoMessage or ""), tostring(ms.infoMessage2 or ""), msd.triggered == true, msd.triggerRate, ms.infoTrigger, used_main
	end
	return info1, info2, sd.triggered == true, sd.triggerRate, sk.infoTrigger, used_main
end

function M.scan_unsimulated_skills(build, env, active_ws)
	local hits, seen_idx, main_grp = {}, {}, (build and build.mainSocketGroup) or 1
	local sg_list = (build and build.skillsTab and build.skillsTab.socketGroupList) or {}
	local sg_idx = {}
	local function add_hit(key, row)
		local prev = seen_idx[key]
		if not prev then
			seen_idx[key] = #hits + 1
			hits[#hits + 1] = row
		elseif row.isMainGroup and not hits[prev].isMainGroup then
			hits[prev].isMainGroup, hits[prev].groupIndex = true, row.groupIndex
		end
	end

	for gi, grp in ipairs(sg_list) do
		sg_idx[grp] = gi
		if grp and grp.enabled ~= false then
			local is_main = (gi == main_grp)
			for _, gem in ipairs(grp.gemList or {}) do
				local nm = (gem and gem.enabled ~= false) and tostring(gem.nameSpec or (gem.gemData and gem.gemData.name) or "") or ""
				local low = nm:lower()
				for _, pat in ipairs(nm ~= "" and STATIC_UNSIMULATED or {}) do
					if low:find(pat.match, 1, true) then
						add_hit(pat.issue .. "|" .. nm, {
							tag = "[PoB2未模拟]", severity = "red", issue = pat.issue, skillName = nm,
							skillNameZh = gem_tr_zh(gem, nm), groupIndex = gi, isMainGroup = is_main,
							label = pat.name, reason = pat.reason,
						})
					end
				end
			end
		end
	end

	local active_list = (type(env) == "table" and type(env.player) == "table" and type(env.player.activeSkillList) == "table")
		and env.player.activeSkillList or {}
	local probed_main_fallback = false
	for _, sk in ipairs(active_list) do
		local sd = type(sk) == "table" and type(sk.skillData) == "table" and sk.skillData or nil
		local trig = type(sk) == "table" and sk.triggeredBy or nil
		local is_meta = (trig ~= nil and sd ~= nil and sd.energyPerCastTimeMs ~= nil)
			or (type(sk) == "table" and (
				(type(sk.infoMessage2) == "string" and sk.infoMessage2 ~= "")
				or (type(sk.infoMessage) == "string" and sk.infoMessage:find("is not supported yet", 1, true) ~= nil)
			))
		if is_meta and not (sk.skillFlags and sk.skillFlags.disable) then
			local grp = sk.socketGroup
			local gi = grp and sg_idx[grp] or nil
			local is_main = (gi ~= nil) and (gi == main_grp)
			local info1, info2, is_trig, trig_rate, info_trig, used_main = probe_skill_trigger_state(build, sk, gi, active_list)
			if used_main then probed_main_fallback = true end
			local low1, low2 = info1:lower(), info2:lower()
			local trig_id = type(trig) == "table" and type(trig.grantedEffect) == "table" and tostring(trig.grantedEffect.id or "") or ""
			local meta_nm, meta_gem = meta_gem_in_group(grp, info1, info_trig)
			local sk_nm = meta_nm ~= "" and meta_nm
				or tostring((sk.activeEffect and sk.activeEffect.grantedEffect and sk.activeEffect.grantedEffect.name) or "Meta Trigger")
			local self_cast_fb = low2:find("assuming self-cast", 1, true) ~= nil
				or low1:find("is not supported yet", 1, true) ~= nil
				or (trig ~= nil and sd ~= nil and sd.energyPerCastTimeMs ~= nil and not is_trig)
			if self_cast_fb then
				local reason = info1 ~= ""
					and (info2 ~= "" and (info1 .. " (" .. info2 .. ")") or info1)
					or "Meta trigger is not modeled; DPS reported assuming Self-Cast."
				add_hit("meta_red|" .. sk_nm, {
					tag = "[PoB2未模拟]", severity = "red", issue = "meta_trigger_unmodeled", skillName = sk_nm,
					skillNameZh = gem_tr_zh(meta_gem, sk_nm), groupIndex = gi, isMainGroup = is_main,
					label = sk_nm .. " (Meta Trigger)", reason = reason,
					infoMessage = info1 ~= "" and info1 or nil,
					infoMessage2 = info2 ~= "" and info2 or nil,
				})
			elseif is_trig then
				local assumed = ASSUMED_META_TRIGGERS[trig_id]
					or (low1:find("cast on dodge", 1, true) and ASSUMED_META_TRIGGERS.SupportMetaCastOnDodgePlayer)
					or (low1:find("cast on charm use", 1, true) and ASSUMED_META_TRIGGERS.SupportMetaCastOnCharmUsePlayer)
					or (low1:find("assuming", 1, true) and ("Modeled with trigger assumption: " .. info1))
				if assumed then
					add_hit("meta_yellow|" .. sk_nm, {
						tag = "[PoB2假设建模]", severity = "yellow", issue = "meta_trigger_assumed", skillName = sk_nm,
						skillNameZh = gem_tr_zh(meta_gem, sk_nm), groupIndex = gi, isMainGroup = is_main,
						label = sk_nm .. " (Assumed Cadence)", reason = assumed,
						infoMessage = info1 ~= "" and info1 or nil,
						triggerRate = tonumber(trig_rate) or nil,
					})
				end
			end
		end
	end

	if probed_main_fallback then
		if type(wipeGlobalCache) == "function" then pcall(wipeGlobalCache) end
		if type(build) == "table" and type(build.calcsTab) == "table" and type(build.calcsTab.BuildOutput) == "function" then
			pcall(build.calcsTab.BuildOutput, build.calcsTab)
		end
	end

	return hits
end

function M.scan_missing_base_flags(build, env)
	local list = (type(env) == "table" and type(env.player) == "table" and env.player.activeSkillList) or {}
	local sgs = (build and build.skillsTab and build.skillsTab.socketGroupList) or {}
	local idx, main_g, hits, seen = {}, (build and build.mainSocketGroup) or 1, {}, {}
	for gi, g in ipairs(sgs) do idx[g] = gi end
	if type(SkillType) ~= "table" then return hits end
	for _, sk in ipairs(list) do
		local ae = type(sk) == "table" and sk.activeEffect or nil
		local ge = type(ae) == "table" and ae.grantedEffect or nil
		local grp = type(sk) == "table" and sk.socketGroup or nil
		local sf = type(sk) == "table" and type(sk.skillFlags) == "table" and sk.skillFlags or nil
		if type(ge) == "table" and not ge.support and not (sf and sf.disable) and (not grp or grp.enabled ~= false) then
			local st = (type(sk.skillTypes) == "table" and sk.skillTypes) or ge.skillTypes or {}
			local ss = (type(ae.statSet) == "table" and (ae.statSet.statSet or ae.statSet))
				or (type(ge.statSets) == "table" and ge.statSets[1]) or nil
			if type(ss) == "table" and not st[SkillType.Minion] then
				local bf = type(ss.baseFlags) == "table" and ss.baseFlags or {}
				local sp_dmg, ar_dmg, no_dmg = false, false, false
				for _, sn in ipairs(type(ss.stats) == "table" and ss.stats or {}) do
					if type(sn) == "string" then
						if sn == "base_deal_no_damage" then no_dmg = true end
						if sn:match("^spell_minimum_base_.*_damage$") or sn:match("^spell_base_.*_damage") then
							sp_dmg = true
						end
						if sn == "is_area_damage" then ar_dmg = true end
					end
				end
				for _, cs in ipairs(type(ss.constantStats) == "table" and ss.constantStats or {}) do
					if type(cs) == "table" and cs[1] == "base_deal_no_damage" then no_dmg = true end
				end
				if not no_dmg then
					local lr = type(ge.levels) == "table" and (ge.levels[ae.level or 1] or ge.levels[1]) or nil
					local ml_dmg = (type(lr) == "table" and lr.baseMultiplier ~= nil)
						or (type(ge.weaponTypes) == "table" and next(ge.weaponTypes) ~= nil and st[SkillType.Hit] == true)
					local miss = {}
					if st[SkillType.Spell] and sp_dmg and bf.spell ~= true and not (sf and sf.spell) then
						miss[#miss + 1] = "spell"
					end
					if st[SkillType.Melee] and st[SkillType.Attack] and ml_dmg and bf.melee ~= true and not (sf and sf.melee) then
						miss[#miss + 1] = "melee"
					end
					if st[SkillType.Area] and ar_dmg and bf.area ~= true and not (sf and sf.area) then
						miss[#miss + 1] = "area"
					end
					if #miss > 0 then
						local nm = tostring(ge.name or (ae.srcInstance and ae.srcInstance.nameSpec) or ge.id or "Skill")
						local mstr = table.concat(miss, ", ")
						local k = nm .. "|" .. tostring(ss.label or "") .. "|" .. mstr
						if not seen[k] then
							seen[k] = true
							local gi = grp and idx[grp] or nil
							local lbl = (type(ss.label) == "string" and ss.label ~= "" and ss.label ~= nm)
								and (nm .. " [" .. ss.label .. "]") or nm
							hits[#hits + 1] = {
								tag = "[PoB2未模拟]", severity = "core", issue = "missing_base_flags",
								skillName = nm, skillNameZh = gem_tr_zh(ae.srcInstance, nm),
								groupIndex = gi, isMainGroup = (gi ~= nil and gi == main_g),
								label = lbl, missingBaseFlags = miss,
								reason = lbl .. " statSet.baseFlags missing: " .. mstr .. " (PoB2 drops matching modifiers; self-retiring probe).",
							}
						end
					end
				end
			end
		end
	end
	return hits
end

local function is_stat_mapped(ss, sn)
	if type(ss) == "table" and type(ss.statMap) == "table" and rawget(ss.statMap, sn) ~= nil then
		return true
	end
	if type(data) == "table" and type(data.skillStatMap) == "table" and data.skillStatMap[sn] ~= nil then
		return true
	end
	return false
end

local function has_token(low, tok)
	return low == tok or low:find("^" .. tok .. "_") ~= nil
		or low:find("_" .. tok .. "$") ~= nil or low:find("_" .. tok .. "_") ~= nil
end

local function is_remnant_overflow_stat(sn, desc_low)
	if type(sn) ~= "string" or sn == "" then return false end
	if not (desc_low:find("overflow", 1, true) ~= nil and (desc_low:find("life", 1, true) or desc_low:find("mana", 1, true) or desc_low:find("energy shield", 1, true))) then
		return false
	end
	local low = sn:lower()
	return low:find("spawn_remnant", 1, true) ~= nil
		or low:find("spawn_orb", 1, true) ~= nil
		or low:find("remnant", 1, true) ~= nil and low:find("overflow", 1, true) ~= nil
end

local function is_defensive_stat_key(sn, desc_low)
	if type(sn) ~= "string" or sn == "" then return false end
	local low = sn:lower()
	if low:find("^display_") or low:find("cost") or low == "base_deal_no_damage" then return false end
	if low:find("overflowing_channel", 1, true) then return false end
	if has_token(low, "guard") then return true end
	if has_token(low, "absorb") or low:find("absorb", 1, true) then return true end
	if has_token(low, "recoup") or low:find("recoup", 1, true) then return true end
	if has_token(low, "ward") and not low:find("trigger", 1, true) and not low:find("thorns", 1, true) then
		return true
	end
	if (has_token(low, "overflow") or low:find("overflow", 1, true))
		and (low:find("life", 1, true) or low:find("mana", 1, true) or low:find("shield", 1, true)
			or low:find("guard", 1, true) or low:find("ward", 1, true)
			or (desc_low:find("overflow", 1, true) ~= nil and (desc_low:find("life", 1, true) or desc_low:find("mana", 1, true) or desc_low:find("energy shield", 1, true)))) then
		return true
	end
	if is_remnant_overflow_stat(sn, desc_low) then
		return true
	end
	if low:find("gain_per_globe", 1, true)
		and (low:find("mana", 1, true) or low:find("life", 1, true) or low:find("ward", 1, true) or low:find("shield", 1, true)) then
		return true
	end
	if (has_token(low, "shield") or low:find("energy_shield", 1, true))
		and not low:find("requires_shield", 1, true) and not low:find("shield_charge", 1, true)
		and not low:find("energy_gain", 1, true) and not low:find("gain_energy", 1, true)
		and not low:find("energy_per", 1, true) and not low:find("per_energy_shield", 1, true)
		and (low:find("gain_.*shield", 1) or low:find("recover.*shield", 1)
			or low:find("shield.*recover", 1) or low:find("shield.*overflow", 1)
			or low:find("mitigat", 1, true)) then
		return true
	end
	return false
end

local function resolve_stat_value_at_level(ss, idx, eff_lvl)
	if type(ss) ~= "table" or type(ss.levels) ~= "table" then return nil end
	local lvl = tonumber(eff_lvl) or 1
	local row = ss.levels[lvl]
	if type(row) ~= "table" then
		local best = nil
		for k, v in pairs(ss.levels) do
			if type(k) == "number" and type(v) == "table" and k <= lvl and (best == nil or k > best) then
				best = k
			end
		end
		row = (best and ss.levels[best]) or ss.levels[1]
	end
	local val = type(row) == "table" and tonumber(row[idx]) or nil
	return val
end

local function collect_unmapped_defensive_from_ge(ge, ss, eff_lvl, grp, gi, main_g, src_gem, via_name, hits, seen)
	if type(ge) ~= "table" or type(ss) ~= "table" then return end
	local desc_low = tostring(ge.description or ""):lower()
	local unmapped, stat_parts, stat_names = {}, {}, {}
	for i, sn in ipairs(type(ss.stats) == "table" and ss.stats or {}) do
		if is_defensive_stat_key(sn, desc_low) and not is_stat_mapped(ss, sn) then
			local val = resolve_stat_value_at_level(ss, i, eff_lvl)
			unmapped[#unmapped + 1] = { stat = sn, value = val }
			stat_names[#stat_names + 1] = sn
			stat_parts[#stat_parts + 1] = val ~= nil and (sn .. "=" .. tostring(val)) or sn
		end
	end
	for _, cs in ipairs(type(ss.constantStats) == "table" and ss.constantStats or {}) do
		local sn = type(cs) == "table" and cs[1] or nil
		if is_defensive_stat_key(sn, desc_low) and not is_stat_mapped(ss, sn) then
			local val = tonumber(cs[2])
			unmapped[#unmapped + 1] = { stat = sn, value = val }
			stat_names[#stat_names + 1] = sn
			stat_parts[#stat_parts + 1] = val ~= nil and (sn .. "=" .. tostring(val)) or sn
		end
	end
	if #unmapped == 0 then return end
	local nm = tostring(ge.name or (src_gem and src_gem.nameSpec) or ge.id or "Skill")
	local key = tostring(ge.id or nm) .. "|" .. table.concat(stat_names, ",")
	if seen[key] then return end
	seen[key] = true
	local lvl_tag = eff_lvl and ("Lv" .. tostring(math.floor(eff_lvl))) or nil
	local via_tag = (via_name and via_name ~= "" and via_name ~= nm) and ("via " .. via_name) or nil
	local meta_parts = {}
	if via_tag then meta_parts[#meta_parts + 1] = via_tag end
	if lvl_tag then meta_parts[#meta_parts + 1] = lvl_tag end
	local meta_str = #meta_parts > 0 and (" (" .. table.concat(meta_parts, ", ") .. ")") or ""
	local overflow_note = desc_low:find("overflow", 1, true) ~= nil and " [can Overflow maximum resource]" or ""
	hits[#hits + 1] = {
		tag = "[PoB2未模拟]",
		severity = "core",
		issue = "unmapped_defensive_stat",
		skillName = nm,
		skillNameZh = gem_tr_zh(src_gem, nm),
		groupIndex = gi,
		isMainGroup = (gi ~= nil and gi == main_g),
		label = via_tag and (nm .. " (" .. via_tag .. ")") or nm,
		effectiveLevel = eff_lvl and math.floor(eff_lvl) or nil,
		unmappedDefensiveStats = unmapped,
		reason = nm .. meta_str .. " declares unmapped defensive stat(s): " .. table.concat(stat_parts, ", ") .. overflow_note .. " (absent from PoB2 statMap; excluded from panel TotalEHP; self-retiring probe).",
	}
end

function M.scan_unmapped_defensive_skill_stats(build, env)
	local list = (type(env) == "table" and type(env.player) == "table" and env.player.activeSkillList) or {}
	local sgs = (build and build.skillsTab and build.skillsTab.socketGroupList) or {}
	local idx, main_g, hits, seen = {}, (build and build.mainSocketGroup) or 1, {}, {}
	for gi, g in ipairs(sgs) do idx[g] = gi end
	for _, sk in ipairs(list) do
		local ae = type(sk) == "table" and sk.activeEffect or nil
		local ge = type(ae) == "table" and ae.grantedEffect or nil
		local grp = type(sk) == "table" and sk.socketGroup or nil
		local sf = type(sk) == "table" and type(sk.skillFlags) == "table" and sk.skillFlags or nil
		if type(ge) == "table" and not (sf and sf.disable) and (not grp or grp.enabled ~= false) then
			local ss = (type(ae.statSet) == "table" and (ae.statSet.statSet or ae.statSet))
				or (type(ge.statSets) == "table" and ge.statSets[1]) or nil
			local src = ae.srcInstance
			local via = (type(src) == "table" and type(src.gemData) == "table" and src.gemData.name)
				or (type(src) == "table" and src.nameSpec) or nil
			local gi = grp and idx[grp] or nil
			collect_unmapped_defensive_from_ge(ge, ss, ae.level or 1, grp, gi, main_g, src, via, hits, seen)
		end
	end
	for gi, grp in ipairs(sgs) do
		if type(grp) == "table" and grp.enabled ~= false then
			for _, gem in ipairs(grp.gemList or {}) do
				if type(gem) == "table" and gem.enabled ~= false then
					local gd = gem.gemData
					local ge = gem.grantedEffect or (gd and gd.grantedEffect)
					if type(ge) == "table" then
						local via = tostring(gem.nameSpec or (gd and gd.name) or ge.name or "")
						for _, ss in ipairs(type(ge.statSets) == "table" and ge.statSets or {}) do
							collect_unmapped_defensive_from_ge(ge, ss, gem.level or 1, grp, gi, main_g, gem, via, hits, seen)
						end
						if type(gd) == "table" and type(data) == "table" and type(data.skills) == "table" then
							for _, add_k in ipairs({ "additionalGrantedEffectId1", "additionalGrantedEffectId2" }) do
								local add_id = gd[add_k]
								local add_ge = type(add_id) == "string" and data.skills[add_id] or nil
								if type(add_ge) == "table" then
									for _, ss in ipairs(type(add_ge.statSets) == "table" and add_ge.statSets or {}) do
										collect_unmapped_defensive_from_ge(add_ge, ss, gem.level or 1, grp, gi, main_g, gem, via, hits, seen)
									end
								end
							end
						end
					end
				end
			end
		end
	end
	return hits
end

return M
