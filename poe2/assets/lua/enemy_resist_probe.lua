-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Main-Skill Enemy Elemental Resistance, Exposure, Curse, Inversion & Penetration Probe.
-- Reads directly from PoB2 mainEnv.enemyDB, env.curseSlots, and mainSkill.skillModList
-- using exact CalcPerform.lua:3395-3428 & CalcOffence.lua:535-548, 4171-4206 semantics.
local M = {}

local ELEMS = { "Fire", "Cold", "Lightning" }

local function round_n(val, places)
	local mult = 10 ^ (places or 2)
	return math.floor((tonumber(val) or 0) * mult + 0.5) / mult
end

local function add_unique(list, seen, value)
	if type(value) ~= "string" or value == "" or seen[value] then
		return
	end
	seen[value] = true
	list[#list + 1] = value
end

local function resolve_source_label(raw_src)
	local s = tostring(raw_src or "")
	if s == "" then
		return "Unknown"
	end
	local skill_id = s:match("^Skill:(.+)$")
	if skill_id then
		local sk_def = data and data.skills and data.skills[skill_id]
		if type(sk_def) == "table" and type(sk_def.name) == "string" and sk_def.name ~= "" then
			return sk_def.name
		end
		return skill_id
	end
	return s
end

local function read_hit_avg(out_tbl, dt)
	if type(out_tbl) ~= "table" then
		return 0
	end
	for _, suffix in ipairs({ "HitAverage", "StoredCombinedAvg", "Average" }) do
		local avg = tonumber(out_tbl[dt .. suffix])
		if avg and avg > 0 then
			return avg
		end
	end
	local mn = tonumber(out_tbl[dt .. "Min"]) or 0
	local mx = tonumber(out_tbl[dt .. "Max"]) or 0
	if mn > 0 or mx > 0 then
		return (mn + mx) / 2
	end
	return 0
end

local function calc_pre_inversion_resist(env, enemy_db, output, hit_cfg, elem)
	if not enemy_db then
		return 0
	end
	local resist = enemy_db:Override(hit_cfg, elem .. "Resist")
	local misc = (data and data.misc) or {}
	local default_enemy_max = tonumber(misc.EnemyMaxResist) or 75
	local max_cap = tonumber(misc.MaxResistCap) or 90
	local res_floor = tonumber(misc.ResistFloor) or -200
	local cfg_res = env and env.configInput and tonumber(env.configInput["enemy" .. elem .. "Resist"])
	local max_resist = enemy_db:Flag(nil, "DoNotChangeMaxResFromConfig")
		and default_enemy_max
		or math.min(math.max(cfg_res or default_enemy_max, default_enemy_max), max_cap)
	if not resist then
		if env and env.modDB and env.modDB:Flag(nil, "Enemy" .. elem .. "ResistEqualToYours") then
			resist = tonumber(output and output[elem .. "Resist"]) or 0
		elseif env and env.partyMembers and env.partyMembers.modDB
			and env.partyMembers.modDB:Flag(nil, "Enemy" .. elem .. "ResistEqualToYours") then
			resist = tonumber(env.partyMembers.output and env.partyMembers.output[elem .. "Resist"]) or 0
		else
			local base_sum = tonumber(enemy_db:Sum("BASE", hit_cfg, elem .. "Resist", "ElementalResist")) or 0
			local mult = (calcLib and type(calcLib.mod) == "function")
				and math.max(tonumber(calcLib.mod(enemy_db, hit_cfg, elem .. "Resist", "ElementalResist")) or 1, 0)
				or 1
			resist = base_sum * mult
		end
	end
	return math.max(math.min(tonumber(resist) or 0, max_resist), res_floor)
end

local function calc_effective_resist(enemy_db, sml, hit_cfg, elem, resist, pen, min_pen, invert_chance)
	local use_res = not (sml and sml:Flag(hit_cfg, "Ignore" .. elem .. "Resistance", "IgnoreElementalResistances"))
		and not (enemy_db and enemy_db:Flag(nil, "SelfIgnore" .. elem .. "Resistance"))
	local cannot_pen = sml and sml:Flag(hit_cfg, "CannotElePenIgnore") or false
	if cannot_pen then
		return (invert_chance > 0) and (resist - 2 * invert_chance * resist) or resist, false
	end
	if not use_res then
		-- CalcOffence.lua:4196-4206 skips (1 - effectiveResist / 100), equivalent to 0% effective resist.
		return 0, true
	end
	local function calc_pen(r)
		return (r > min_pen) and math.max(r - pen, min_pen) or r
	end
	if invert_chance > 0 then
		return calc_pen(resist) * (1 - invert_chance) + calc_pen(-resist) * invert_chance, false
	end
	return calc_pen(resist), false
end

function M.scan_enemy_ele_resists(build, env, output)
	local cfg_in = (build and build.configTab and build.configTab.input)
		or (env and env.configInput)
		or {}
	local enemy_is_boss = (type(cfg_in.enemyIsBoss) == "string" and cfg_in.enemyIsBoss ~= "")
		and cfg_in.enemyIsBoss
		or "None"
	local enemy_db = env and env.enemyDB
	local sk = env and env.player and env.player.mainSkill
	local sml = sk and sk.skillModList
	local hit_cfg = (sk and sk.skillFlags and sk.skillFlags.weapon1Attack and sk.weapon1Cfg)
		or (sk and sk.skillFlags and sk.skillFlags.weapon2Attack and sk.weapon2Cfg)
		or (sk and sk.skillCfg)

	local exp_eff_on_self = 1
	if enemy_db and type(enemy_db.More) == "function" then
		local ok_e, val = pcall(enemy_db.More, enemy_db, nil, "ExposureEffectOnSelf")
		if ok_e and type(val) == "number" and val == val then
			exp_eff_on_self = round_n(val, 4)
		end
	end

	local inv_chance = 0
	local shared_ele_pen = 0
	if sml and type(sml.Sum) == "function" then
		local ok_i, raw_inv = pcall(sml.Sum, sml, "CHANCE", hit_cfg, "HitsInvertEleResChance")
		if ok_i and type(raw_inv) == "number" and raw_inv == raw_inv then
			inv_chance = round_n(math.max(math.min(raw_inv, 1), 0), 4)
		end
		local ok_p, raw_pen = pcall(sml.Sum, sml, "BASE", hit_cfg, "ElementalPenetration")
		if ok_p and type(raw_pen) == "number" and raw_pen == raw_pen then
			shared_ele_pen = round_n(raw_pen, 2)
		end
	end

	local dmg_out = output or {}
	local fire_d = read_hit_avg(dmg_out, "Fire")
	local cold_d = read_hit_avg(dmg_out, "Cold")
	local light_d = read_hit_avg(dmg_out, "Lightning")
	local phys_d = read_hit_avg(dmg_out, "Physical")
	local chaos_d = read_hit_avg(dmg_out, "Chaos")
	if (fire_d + cold_d + light_d + phys_d + chaos_d) <= 0 and type(dmg_out.MainHand) == "table" then
		fire_d = read_hit_avg(dmg_out.MainHand, "Fire")
		cold_d = read_hit_avg(dmg_out.MainHand, "Cold")
		light_d = read_hit_avg(dmg_out.MainHand, "Lightning")
		phys_d = read_hit_avg(dmg_out.MainHand, "Physical")
		chaos_d = read_hit_avg(dmg_out.MainHand, "Chaos")
	end
	local ele_d = fire_d + cold_d + light_d
	local tot_d = ele_d + phys_d + chaos_d
	local has_hit_dmg = tot_d > 0
	local has_ele_dmg = ele_d > 0
	local ele_share_pct = has_hit_dmg and round_n((ele_d / tot_d) * 100, 1) or nil

	local all_exp_srcs, seen_all_exp = {}, {}
	local all_curse_srcs, seen_all_curse = {}, {}
	local elements = {}
	local pen_summary = { elemental = shared_ele_pen, Fire = 0, Cold = 0, Lightning = 0 }

	for _, elem in ipairs(ELEMS) do
		local base_res = 0
		local exp_mag = 0
		local raw_exp_max = nil
		local exp_srcs, seen_exp = {}, {}
		local curse_red = 0
		local curse_srcs, seen_curse = {}, {}

		-- 1. Active curses from env.curseSlots (already scaled by CurseEffectOnSelf).
		for _, slot in ipairs((env and env.curseSlots) or {}) do
			if type(slot) == "table" and slot.modList and type(slot.modList.Sum) == "function" then
				local ok_c, cval = pcall(slot.modList.Sum, slot.modList, "BASE", nil, elem .. "Resist", "ElementalResist")
				if ok_c and type(cval) == "number" and cval < 0 then
					curse_red = curse_red + (-cval)
					local cname = tostring(slot.name or "Curse")
					add_unique(curse_srcs, seen_curse, cname)
					add_unique(all_curse_srcs, seen_all_curse, cname)
				end
			end
		end

		-- 2. Raw exposure sources & base resist from enemyDB.
		local raw_exp_src_set = {}
		if enemy_db and type(enemy_db.Tabulate) == "function" then
			local ok_ex, exp_rows = pcall(enemy_db.Tabulate, enemy_db, "BASE", nil, elem .. "Exposure")
			if ok_ex and type(exp_rows) == "table" then
				for _, row in ipairs(exp_rows) do
					local v = tonumber(row.value) or 0
					if v > 0 then
						if raw_exp_max == nil or v > raw_exp_max then
							raw_exp_max = v
						end
						local src_raw = tostring((row.mod and row.mod.source) or "")
						if src_raw ~= "" then
							raw_exp_src_set[src_raw] = true
						end
					end
				end
			end

			local has_exp_cond = enemy_db:Flag(nil, "Condition:Has" .. elem .. "Exposure") and true or false
			local ok_res, res_rows = pcall(enemy_db.Tabulate, enemy_db, "BASE", hit_cfg, elem .. "Resist", "ElementalResist")
			if ok_res and type(res_rows) == "table" then
				for _, row in ipairs(res_rows) do
					local v = tonumber(row.value) or 0
					local src_raw = tostring((row.mod and row.mod.source) or "")
					local mod_name = tostring((row.mod and row.mod.name) or "")
					if src_raw == "EnemyConfig" or src_raw == "Base" then
						base_res = base_res + v
					elseif has_exp_cond and mod_name == (elem .. "Resist") and v < 0 and raw_exp_src_set[src_raw] then
						-- CalcPerform.lua:3424 writes exactly one -magnitude BASE mod from the winning exposure source.
						if (-v) > exp_mag then
							exp_mag = -v
						end
						local label = resolve_source_label(src_raw)
						add_unique(exp_srcs, seen_exp, label)
						add_unique(all_exp_srcs, seen_all_exp, label)
					end
				end
			end
		end

		local pen = 0
		local min_pen = 0
		if sml and type(sml.Sum) == "function" then
			local ok_p, pv = pcall(sml.Sum, sml, "BASE", hit_cfg, elem .. "Penetration", "ElementalPenetration")
			if ok_p and type(pv) == "number" and pv == pv then
				pen = round_n(pv, 2)
			end
			local ok_mp, mpv = pcall(sml.Sum, sml, "BASE", hit_cfg, elem .. "PenetrationMinimum", "ElementalPenetrationMinimum")
			if ok_mp and type(mpv) == "number" and mpv == mpv then
				min_pen = round_n(mpv, 2)
			end
		end
		pen_summary[elem] = pen

		local pre_res = round_n(calc_pre_inversion_resist(env, enemy_db, output, hit_cfg, elem), 2)
		local eff_raw, ignores_res = calc_effective_resist(
			enemy_db,
			sml,
			hit_cfg,
			elem,
			pre_res,
			pen,
			min_pen,
			inv_chance
		)
		local eff_res = round_n(eff_raw, 2)

		local detail = {
			baseResist = round_n(base_res, 2),
			exposureMagnitude = round_n(exp_mag, 2),
			exposureSources = exp_srcs,
			curseReduction = round_n(curse_red, 2),
			curseSources = curse_srcs,
			preInversionResist = pre_res,
			penetration = pen,
			penetrationMin = min_pen,
			effectiveResist = eff_res,
		}
		if ignores_res then
			detail.ignoresResistance = true
		end
		if raw_exp_max ~= nil then
			detail.rawExposureMagnitude = round_n(raw_exp_max, 2)
		end
		elements[elem] = detail
	end

	local result = {
		enemyIsBoss = enemy_is_boss,
		exposureEffectOnSelf = exp_eff_on_self,
		hitsInvertEleResChance = inv_chance,
		hasInversion = inv_chance > 0,
		elementalPenetration = shared_ele_pen,
		penetration = pen_summary,
		hasHitDamage = has_hit_dmg,
		hasElementalDamage = has_ele_dmg,
		activeExposureSources = all_exp_srcs,
		activeCurseSources = all_curse_srcs,
		elements = elements,
	}
	if ele_share_pct ~= nil then
		result.elementalDamageSharePct = ele_share_pct
	end
	return result
end

return M
