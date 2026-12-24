-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Deep Audit Probe: conversion dead-mods, Tabulate attribution, ArmourRatio=10 ladder,
-- Deflection vs raw MaxHit, 50% Block cap, Crossbow reload, Chaos 2x ES / CI, buildup, red cards, WS swap.
local calcs = require("Modules.Calcs")
local H = require("pob_host")
local WS = require("weapon_set_abi")
local json_obj, now_ms, get_build = H.json_obj, H.now_ms, H.get_build
local M = {}

local DMG_TYPES = { "Physical", "Lightning", "Cold", "Fire", "Chaos" }
local HIT_LADDER = { 1000, 5000, 10000, 20000 }
local RESISTS = { "Fire", "Cold", "Lightning", "Chaos" }
local ATTRS = { "Str", "Dex", "Int" }

local function num(v) return tonumber(v) or 0 end

local function primary_dps(out)
	if (out.FullDPS or 0) > 0 then return out.FullDPS, "FullDPS" end
	return out.CombinedDPS or out.TotalDPS or 0, "CombinedDPS"
end

local function armour_red_pct(armour, hit, cap, ratio)
	if not armour or armour <= 0 then return 0 end
	return math.min(cap or 90, math.max(0, (armour / (armour + hit * ratio)) * 100))
end

local function scan_conversion_and_tabulate(env)
	local sk = env and env.player and env.player.mainSkill
	local conv_out, dead_mods, attr_rows = json_obj({}), {}, {}
	if not sk then return conv_out, dead_mods, attr_rows end

	local ctbl, fully_conv = sk.conversionTable or {}, {}
	for _, dt in ipairs(DMG_TYPES) do
		local c = ctbl[dt]
		if type(c) == "table" then
			local mult, dests = tonumber(c.mult) or 1, json_obj({})
			for _, to_dt in ipairs(DMG_TYPES) do
				local frac = num(c[to_dt])
				if frac > 0 then dests[to_dt] = math.floor(frac * 1000 + 0.5) / 10 end
			end
			conv_out[dt] = { unconvertedPct = math.floor(mult * 1000 + 0.5) / 10, convertedTo = dests }
			if mult <= 1e-4 and next(dests) ~= nil then fully_conv[dt] = dests end
		end
	end

	local sml, cfg = sk.skillModList, sk.skillCfg
	if sml and type(sml.Tabulate) == "function" then
		for src_dt, dests in pairs(fully_conv) do
			local mod_name = src_dt .. "Damage"
			local tot_i, tot_m, srcs = 0, 0, {}
			for _, mt in ipairs({ "INC", "MORE" }) do
				local ok, rows = pcall(sml.Tabulate, sml, mt, cfg, mod_name)
				if ok and type(rows) == "table" then
					for _, e in ipairs(rows) do
						local v = num(e.value)
						if v > 0 then
							if mt == "INC" then tot_i = tot_i + v else tot_m = tot_m + v end
							srcs[#srcs + 1] = { type = mt, value = v, source = tostring((e.mod and e.mod.source) or "Unknown") }
						end
					end
				end
			end
			if tot_i > 0 or tot_m > 0 then
				dead_mods[#dead_mods + 1] = {
					sourceDamageType = src_dt, convertedTo = dests,
					wastedIncPct = tot_i, wastedMorePct = tot_m, sources = srcs,
					rule = "PoE2 two-step terminal conversion forgets source damage type tags (CalcOffence.lua:110, 2319).",
				}
			end
		end

		local by_src = {}
		local names = { "Damage", "PhysicalDamage", "ElementalDamage", "FireDamage", "ColdDamage", "LightningDamage", "ChaosDamage" }
		for _, mt in ipairs({ "INC", "MORE" }) do
			local ok, rows = pcall(sml.Tabulate, sml, mt, cfg, unpack(names))
			if ok and type(rows) == "table" then
				for _, e in ipairs(rows) do
					local v = num(e.value)
					if v ~= 0 then
						local src = tostring((e.mod and e.mod.source) or "Unknown")
						local nm = tostring((e.mod and e.mod.name) or "Damage")
						local k = mt .. "|" .. nm .. "|" .. src
						local r = by_src[k]
						if not r then r = { modType = mt, stat = nm, source = src, value = 0 }; by_src[k] = r end
						r.value = r.value + v
					end
				end
			end
		end
		for _, r in pairs(by_src) do attr_rows[#attr_rows + 1] = r end
		table.sort(attr_rows, function(a, b) return math.abs(a.value) > math.abs(b.value) end)
		while #attr_rows > 15 do table.remove(attr_rows) end
	end
	return conv_out, dead_mods, attr_rows
end

local function scan_armour_ladder(env, output)
	local mod_db = env and env.player and env.player.modDB
	local ratio = (data and data.misc and data.misc.ArmourRatio) or 10
	local armour, phys_cap = num(output.Armour), tonumber(output.PhysicalDamageReductionMax) or 90
	local phys_ladder = {}
	for _, hit in ipairs(HIT_LADDER) do
		phys_ladder[#phys_ladder + 1] = { hitDamage = hit, mitigationPct = math.floor(armour_red_pct(armour, hit, phys_cap, ratio) * 10 + 0.5) / 10 }
	end
	local ele_ladders, has_ele = json_obj({}), false
	if mod_db and armour > 0 then
		for _, elem in ipairs({ "Fire", "Cold", "Lightning" }) do
			local pct = mod_db:Sum("BASE", nil, "ArmourAppliesTo" .. elem .. "DamageTaken", "ArmourAppliesTo" .. elem .. "Damage", "ArmourAppliesToElementalDamage") or 0
			local eff = armour * pct / 100
			if eff > 0 then
				has_ele = true
				local ecap, rows = tonumber(output[elem .. "DamageReductionMax"]) or 90, {}
				for _, hit in ipairs(HIT_LADDER) do
					rows[#rows + 1] = { hitDamage = hit, preResistMitigationPct = math.floor(armour_red_pct(eff, hit, ecap, ratio) * 10 + 0.5) / 10 }
				end
				ele_ladders[elem] = { appliedPct = pct, effectiveArmour = math.floor(eff + 0.5), ladder = rows }
			end
		end
	end
	return {
		armour = armour, armourRatio = ratio, physReductionCap = phys_cap,
		physicalLadder = phys_ladder, hasElementalArmour = has_ele, elementalLadders = ele_ladders,
		tooltipErrata = "CalcDefence.lua:2400 computes elemental armour vs PRE-resistance hit (ArmourRatio=10), mislabelled 'After Resistance' at :2433.",
	}
end

local function norm_b(s)
	s = tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", "")
	while s:match("^%b{}") do s = s:gsub("^%b{}%s*", "") end
	return s:gsub("%s+", " "):lower()
end

local function is_idol(re, rn)
	if type(re) == "table" then
		for _, c in pairs(re) do if type(c) == "table" and tostring(c.type or ""):lower() == "idol" then return true end end
	end
	local l = tostring(rn or ""):lower()
	return l:find("idol", 1, true) ~= nil or l:find("魔偶", 1, true) ~= nil
end

local function has_fox_ba(sn, it)
	if tostring(sn or ""):lower() ~= "body armour" then return false end
	for _, rn in ipairs(it.runes or {}) do
		local l = tostring(rn or ""):lower()
		if l == "fox idol" or l == "狐狸魔偶" or l == "狐狸雕像" then return true end
	end
	local raw = type(it.raw) == "string" and it.raw or ""
	return raw:lower():find("idols socketed in this item gain the benefits of their bonded modifiers", 1, true) ~= nil
		or raw:find("镶嵌在该物品上的", 1, true) ~= nil or raw:find("鑲嵌在此物品中的", 1, true) ~= nil
end

local function add_ba_bonded(dst, ba)
	for _, ml in ipairs(ba) do if type(ml) == "string" and ml:find("Bonded:", 1, true) then dst[norm_b(ml)] = true end end
	if type(ba.bonded) == "table" then
		for _, ml in ipairs(ba.bonded) do
			if type(ml) == "string" then
				dst[norm_b(ml)] = true
				dst[norm_b("Bonded: " .. ml)] = true
			end
		end
	end
end

local function cat_has_bonded(cat)
	if type(cat) ~= "table" then return false end
	if type(cat.bonded) == "table" and #cat.bonded > 0 then return true end
	for _, ml in ipairs(cat) do
		if type(ml) == "string" and ml:find("Bonded:", 1, true) then return true end
	end
	return false
end

local function resolve_can_use_bonded(build, mod_db, active_ws)
	local checked = false
	if type(mod_db) == "table" and type(mod_db.Flag) == "function" then
		checked = true
		if mod_db:Flag(nil, "Condition:CanUseBondedModifiers") or mod_db:Flag(nil, "CanUseBonded") then
			return true
		end
	end
	local alloc = build and build.spec and build.spec.allocNodes
	if type(alloc) == "table" then
		for _, nd in pairs(alloc) do
			if type(nd) == "table" then
				local am = tonumber(nd.allocMode) or 0
				if active_ws == nil or am == 0 or am == active_ws then
					local ml = nd.modList
					if type(ml) == "table" and type(ml.Flag) == "function" then
						checked = true
						if ml:Flag(nil, "CanUseBonded") or ml:Flag(nil, "Condition:CanUseBondedModifiers") then
							return true
						end
					end
				end
			end
		end
	end
	if checked then return false end
	return nil
end

local function scan_bonded_runes(build, mod_db)
	local spec = build and build.spec
	local asc_name = tostring((spec and spec.curAscendClassName) or "")
	local active_ws = WS.read_active_weapon_set(build and build.itemsTab and build.itemsTab.activeItemSet)
	local can_use = resolve_can_use_bonded(build, mod_db, active_ws)
	local affected, seen_ids, all_ba_idol, has_fox_idol = {}, {}, {}, false
	local itab = build and build.itemsTab
	local rune_db = data and data.itemMods and data.itemMods.Runes or {}
	for _, re in pairs(rune_db) do
		local ba = type(re) == "table" and re["body armour"] or nil
		if type(ba) == "table" and tostring(ba.type or ""):lower() == "idol" then
			add_ba_bonded(all_ba_idol, ba)
		end
	end
	for slot_name, sl in pairs((itab and itab.slots) or {}) do
		local iid = sl and tonumber(sl.selItemId) or 0
		if iid > 0 and not seen_ids[iid] then
			seen_ids[iid] = true
			local it = itab.items and itab.items[iid]
			if type(it) == "table" then
				local blines, r_bonded, idols, non_idol_b, sock_idol_b = {}, {}, {}, {}, {}
				for _, ml in ipairs(it.runeModLines or {}) do
					local ln = type(ml) == "table" and tostring(ml.line or "") or ""
					if (type(ml) == "table" and ml.bonded) or ln:find("Bonded:", 1, true) then blines[#blines + 1] = ln end
				end
				if #blines == 0 and type(it.raw) == "string" and it.raw:find("Bonded:", 1, true) then
					for line in (it.raw:gsub("\r", "") .. "\n"):gmatch("([^\n]*)\n") do if line:find("Bonded:", 1, true) then blines[#blines + 1] = line end end
				end
				local fox_ba = has_fox_ba(slot_name, it)
				if fox_ba then has_fox_idol = true end
				for _, rname in ipairs(it.runes or {}) do
					local re = rune_db[rname]
					local idol = is_idol(re, rname)
					if idol then
						idols[#idols + 1] = rname
						local ba = type(re) == "table" and re["body armour"] or nil
						if type(ba) == "table" then add_ba_bonded(sock_idol_b, ba) end
					end
					if type(re) == "table" then
						local has_b = false
						for _, cat in pairs((fox_ba and type(re["body armour"]) == "table") and { re["body armour"] } or re) do
							if cat_has_bonded(cat) then has_b = true break end
						end
						if has_b then r_bonded[#r_bonded + 1] = rname; if not idol then non_idol_b[#non_idol_b + 1] = rname end end
					end
				end
				if fox_ba and not can_use then
					local inact, nr = {}, #(it.runes or {})
					for _, bl in ipairs(blines) do
						local nb = norm_b(bl)
						if not ((#non_idol_b == 0 and nr > 0) or sock_idol_b[nb] or all_ba_idol[nb] or nr == 0) then inact[#inact + 1] = bl end
					end
					if #inact > 0 or #non_idol_b > 0 then affected[#affected + 1] = { slot = slot_name, itemId = iid, itemName = it.name or it.title or "Item", runes = non_idol_b, bondedLines = inact } end
				elseif #blines > 0 or #r_bonded > 0 then
					affected[#affected + 1] = { slot = slot_name, itemId = iid, itemName = it.name or it.title or "Item", runes = r_bonded, bondedLines = blines }
				end
			end
		end
	end
	table.sort(affected, function(a, b) return tostring(a.slot) < tostring(b.slot) end)
	return { ascendClassName = asc_name, isShaman = asc_name:lower() == "shaman", canUseBonded = can_use, hasFoxIdol = has_fox_idol, affectedItemCount = #affected, affectedItems = affected }
end

local function check_weapon_set_swap_gaps(build)
	local itab = build.itemsTab
	local aset = itab and itab.activeItemSet
	if type(aset) ~= "table" then return { checked = false } end
	local saved_ws = WS.capture_active_weapon_set(aset, itab)
	local orig_ws = saved_ws.weaponSet
	local ws1_has = WS.weapon_set_has_item(itab, aset, 1)
	local ws2_has = WS.weapon_set_has_item(itab, aset, 2)
	local ws3_has = WS.weapon_set_has_item(itab, aset, 3)
	local ws1_nodes, ws2_nodes, ws3_nodes = WS.count_weapon_set_nodes(build.spec)
	local ws2_excl_skill, ws3_excl_skill = false, false
	for _, grp in ipairs((build.skillsTab and build.skillsTab.socketGroupList) or {}) do
		if grp and grp.enabled ~= false then
			local sn = tostring(grp.slot or "")
			if sn:find("Swap", 1, true) or (grp.set2 == true and grp.set1 == false) then ws2_excl_skill = true end
			if sn:find("Set 3", 1, true) or (grp.set3 == true and grp.set1 == false and grp.set2 == false) then ws3_excl_skill = true end
		end
	end
	local ws1_pop = ws1_has or (ws1_nodes > 0)
	local ws2_pop = ws2_has or ws2_excl_skill
	local ws3_pop = ws3_has or ws3_excl_skill
	local ws2_tree_configured, ws3_tree_configured = ws2_nodes > 0, ws3_nodes > 0
	local env = build.calcsTab and build.calcsTab.mainEnv
	local mod_db = env and env.player and env.player.modDB or nil
	local has_ws3 = ws3_pop or ws3_tree_configured or orig_ws == 3 or WS.get_weapon_set_count(aset, itab, mod_db) >= 3
	local pop_by_ws = { ws1_pop, ws2_pop, ws3_pop }

	local function measure(ws_num)
		WS.write_active_weapon_set(aset, ws_num, itab)
		local res_env = calcs.buildOutput(build, "MAIN")
		local out = (res_env and res_env.player and res_env.player.output) or {}
		local deficits = {}
		for _, a in ipairs(ATTRS) do
			local cur, req = num(out[a]), num(out["Req" .. a])
			if cur < req then deficits[a] = { current = cur, required = req, deficit = cur - req } end
		end
		local sp_tot, sp_unres = num(out.Spirit), num(out.SpiritUnreserved)
		local active_auras = 0
		for _, sk in ipairs((res_env and res_env.player and res_env.player.activeSkillList) or {}) do
			local ge = sk and sk.activeEffect and sk.activeEffect.grantedEffect
			if sk and sk.skillFlags and (sk.skillFlags.aura or sk.skillFlags.buffs or (ge and ge.statSet and ge.statSet.constantStats)) then
				if (sk.skillData and num(sk.skillData.spiritReservationFlat) > 0) or (ge and ge.spiritReservationFlat) then
					active_auras = active_auras + 1
				end
			end
		end
		return {
			weaponSet = ws_num, populated = pop_by_ws[ws_num] == true,
			spirit = sp_tot, spiritUnreserved = sp_unres, spiritReserved = sp_tot - sp_unres,
			spiritNegative = sp_unres < 0, activeAuraCount = active_auras,
			attrDeficits = json_obj(deficits), hasAttrDeficit = next(deficits) ~= nil, dps = primary_dps(out),
		}
	end
	local ok, ws1, ws2, ws3 = pcall(function() return measure(1), measure(2), has_ws3 and measure(3) or nil end)
	WS.restore_active_weapon_set(aset, saved_ws)
	if type(wipeGlobalCache) == "function" then wipeGlobalCache() end
	build.calcsTab:BuildOutput()
	if not ok then return { checked = false, error = tostring(ws1) } end
	local measured = { ws1, ws2, ws3 }
	local cur_ws = measured[orig_ws] or ws1
	local new_attr, spirit_drop_deficit, disables_aura = false, false, false
	for idx = 1, (has_ws3 and 3 or 2) do
		local oth_ws = measured[idx]
		if idx ~= orig_ws and oth_ws ~= nil and pop_by_ws[idx] then
			for _, a in ipairs(ATTRS) do
				local od, cd = oth_ws.attrDeficits[a], cur_ws.attrDeficits[a]
				if od and (not cd or math.abs(od.deficit) > math.abs(cd.deficit)) then new_attr = true end
			end
			if (not cur_ws.spiritNegative and oth_ws.spiritNegative)
				or (cur_ws.spiritNegative and oth_ws.spiritUnreserved < cur_ws.spiritUnreserved) then
				spirit_drop_deficit = true
			end
			if (cur_ws.activeAuraCount > oth_ws.activeAuraCount)
				or (cur_ws.spiritReserved > 0 and oth_ws.spiritReserved < cur_ws.spiritReserved and oth_ws.spirit < cur_ws.spirit) then
				disables_aura = true
			end
		end
	end
	local out = {
		checked = true, activeWeaponSet = orig_ws,
		ws1Populated = ws1_pop, ws2Populated = ws2_pop, ws2Empty = not ws2_pop,
		ws2TreeConfigured = ws2_tree_configured,
		ws1 = ws1, ws2 = ws2,
		hasSwapSpiritDrop = ws1.spiritNegative or ws2.spiritNegative or (ws3 ~= nil and ws3_pop and ws3.spiritNegative),
		hasSwapAttrRedText = ws1.hasAttrDeficit or ws2.hasAttrDeficit or (ws3 ~= nil and ws3_pop and ws3.hasAttrDeficit),
		introducesNewAttrDeficit = new_attr,
		introducesSpiritDeficit = spirit_drop_deficit,
		disablesAuraOnSwap = disables_aura,
	}
	if ws3 ~= nil then
		out.ws3Populated = ws3_pop
		out.ws3TreeConfigured = ws3_tree_configured
		out.ws3 = ws3
	end
	return out
end

local function handle_deep_audit_probe(_params)
	local build, t0 = get_build(), now_ms()
	local env = build.calcsTab and build.calcsTab.mainEnv
	local output = (env and env.player and env.player.output) or {}
	local mod_db = env and env.player and env.player.modDB
	local conv_tbl, dead_mods, tab_attr = scan_conversion_and_tabulate(env)

	local defl_ch = tonumber(output.DeflectChance) or num(output.DeflectionChance)
	local defl_eff = tonumber(output.DeflectEffect) or ((data and data.misc and data.misc.DeflectEffect) or 40)
	local defl_cap = (data and data.misc and data.misc.DeflectionChanceCap) or 95
	local defl_mult = (defl_ch < 100) and (1 - defl_ch * defl_eff / 10000) or 1

	local life, es = num(output.Life), num(output.EnergyShield)
	local life_unres = tonumber(output.LifeUnreserved) or life
	local mana, mana_unres = num(output.Mana), num(output.ManaUnreserved)
	local mana_regen, mana_recoup = num(output.ManaRegenRecovery), num(output.ManaRecoup)
	local mom_pct = num(output.sharedMindOverMatter)
	local ch_raw = tonumber(output.ChaosMaximumHitTaken)
	local is_ci = (life <= 1 and es > 0) or (mod_db and mod_db:Flag(nil, "ChaosInoculation") or false) or (ch_raw == math.huge)
	local raw_chaos_hit = (not is_ci and ch_raw ~= nil and ch_raw == ch_raw and ch_raw ~= math.huge and ch_raw ~= -math.huge) and ch_raw or nil
	local chaos_no_2x = mod_db and mod_db:Flag(nil, "ChaosNotDoubleESDamage") or false
	local stun_es = mod_db and ((mod_db:Sum("BASE", nil, "StunThresholdFromES") or 0) > 0 or mod_db:Flag(nil, "StunThresholdUsesES") or mod_db:Flag(nil, "CannotBeStunned")) or false
	local freeze_es = mod_db and ((mod_db:Sum("BASE", nil, "FreezeThresholdFromES") or 0) > 0 or mod_db:Flag(nil, "FreezeThresholdUsesES") or mod_db:Flag(nil, "CannotBeFrozen")) or false

	local avg_hit = num(output.AverageDamage)
	local cold_hit = tonumber(output.ColdAverage) or (num(output.ColdMin) + num(output.ColdMax)) / 2
	local light_hit = tonumber(output.LightningAverage) or (num(output.LightningMin) + num(output.LightningMax)) / 2
	local phys_hit = tonumber(output.PhysicalAverage) or (num(output.PhysicalMin) + num(output.PhysicalMax)) / 2
	local pin_thr = 3000000

	local has_utopia = false
	for _, nd in pairs((build.spec and build.spec.allocNodes) or {}) do
		if type(nd) == "table" and tostring(nd.dn or ""):lower():find("utopia", 1, true) then has_utopia = true end
	end
	local active_charms = {}
	for _, c in ipairs(WS.collect_numbered_slots(build.itemsTab, "^Charm (%d+)$")) do
		local sl = build.itemsTab and build.itemsTab.slots and build.itemsTab.slots[c.name]
		if sl and sl.selItemId and sl.selItemId > 0 then
			local it = build.itemsTab.items and build.itemsTab.items[sl.selItemId]
			active_charms[#active_charms + 1] = { slot = c.name, name = it and (it.title or it.name) or "Charm", active = sl.active and true or false }
		end
	end

	local rt, fr, spd = tonumber(output.ReloadTime), tonumber(output.FiringRate), tonumber(output.Speed) or 0
	local crossbow = (rt and rt > 0) and {
		reloadTime = rt, effectiveReloadTime = tonumber(output.EffectiveReloadTime) or rt,
		firingRate = fr or spd, effectiveCycleRate = spd,
		boltCount = tonumber(output.BoltCount) or 1,
		effectiveBoltCount = tonumber(output.EffectiveBoltCount) or tonumber(output.BoltCount) or 1,
		reloadDpsLossPct = (fr and fr > 0) and (math.floor((1 - spd / fr) * 1000 + 0.5) / 10) or 0,
	} or nil

	local resists, max_cap = json_obj({}), (data and data.misc and data.misc.MaxResistCap) or 90
	for _, elem in ipairs(RESISTS) do
		local is_ele = elem ~= "Chaos"
		local cap = mod_db and (mod_db:Override(nil, elem .. "ResistMax") or math.min(max_cap, mod_db:Sum("BASE", nil, elem .. "ResistMax", is_ele and "ElementalResistMax" or nil))) or 75
		local fin = num(output[elem .. "Resist"])
		local tot = tonumber(output[elem .. "ResistTotal"]) or fin
		resists[elem] = { final = fin, total = tot, cap = math.floor(cap), overcapBuffer = tot - math.floor(cap), capped = fin >= math.floor(cap) }
	end

	return {
		game = "poe2",
		pob2Version = (type(launch) == "table" and launch.versionNumber) or "unknown",
		treeVersion = build.spec and build.spec.treeVersion or "unknown",
		conversion = { table = conv_tbl, deadMods = dead_mods },
		tabulateAttribution = tab_attr,
		armour = scan_armour_ladder(env, output),
		deflection = {
			rating = num(output.DeflectionRating), chance = defl_ch, chanceCap = defl_cap,
			effectPct = defl_eff, expectedMultiplier = math.floor(defl_mult * 10000 + 0.5) / 10000,
			totalEhp = num(output.TotalEHP),
			rawPhysMaxHit = num(output.PhysicalMaximumHitTaken),
			rawEleMinMaxHit = math.min(num(output.FireMaximumHitTaken), num(output.ColdMaximumHitTaken), num(output.LightningMaximumHitTaken)),
			rawChaosMaxHit = raw_chaos_hit,
			chaosImmune = is_ci,
			isIllusionRisk = defl_ch > 0 and defl_ch < 100,
		},
		block = {
			chance = tonumber(output.BlockChance) or num(output.EffectiveBlockChance),
			maxCap = tonumber(output.BlockChanceMax) or ((data and data.misc and data.misc.BlockChanceCap) or 50),
			overcap = num(output.BlockChanceOverCap),
		},
		esChaosCi = {
			life = life, lifeUnreserved = life_unres, energyShield = es,
			mana = mana, manaUnreserved = mana_unres,
			manaRegenRecovery = mana_regen, manaRecoup = mana_recoup,
			sharedMindOverMatter = mom_pct, isCI = is_ci, chaosImmune = is_ci,
			chaosDoubleEsDamage = (es > 0 and not is_ci and not chaos_no_2x),
			poisonBypassesEs = (es > 0 and not is_ci),
			ciStunFreezeLockRisk = (is_ci and (not stun_es or not freeze_es)),
			stunThresholdFromEs = stun_es, freezeThresholdFromEs = freeze_es,
		},
		pinnacleBuildup = {
			referenceThreshold = pin_thr,
			estHitsHeavyStun = (phys_hit + avg_hit * 0.5) > 0 and math.ceil(pin_thr / math.max(phys_hit + avg_hit * 0.5, 1)) or nil,
			estHitsFreeze = cold_hit > 0 and math.ceil(pin_thr / math.max(cold_hit, 1)) or nil,
			estHitsElectrocute = light_hit > 0 and math.ceil(pin_thr / math.max(light_hit, 1)) or nil,
		},
		crossbow = crossbow,
		resists = resists,
		enemyEleResists = (function()
			local ok_er, er = pcall(require, "enemy_resist_probe")
			if ok_er and type(er) == "table" and type(er.scan_enemy_ele_resists) == "function" then
				local ok_scan, scan_res = pcall(er.scan_enemy_ele_resists, build, env, output)
				if ok_scan and type(scan_res) == "table" then
					return scan_res
				end
			end
			return nil
		end)(),
		spirit = (function()
			local ok_sp, df = pcall(require, "dehydration_and_fixup")
			local bd = (ok_sp and type(df) == "table" and type(df.collect_spirit_breakdown) == "function")
				and df.collect_spirit_breakdown(build) or nil
			local sp_tot, sp_unres = num(output.Spirit), num(output.SpiritUnreserved)
			return {
				total = sp_tot, unreserved = sp_unres,
				demanded = sp_tot - sp_unres,
				overloaded = sp_unres < 0,
				reservations = bd and bd.entries or {},
			}
		end)(),
		charmBloat = {
			conditionUsingCharm = build.configTab and build.configTab.input and (build.configTab.input.conditionUsingCharm and true or false) or false,
			hasForUtopia = has_utopia, charms = active_charms,
		},
		bondedRunes = scan_bonded_runes(build, mod_db),
		weaponSetSwapAudit = check_weapon_set_swap_gaps(build),
		elapsedMs = now_ms() - t0,
	}
end

M.rpc_handlers = { deep_audit_probe = handle_deep_audit_probe }

for _, mod_name in ipairs({ "dehydration_and_fixup", "red_text_probe" }) do
	local ok_m, sub = pcall(require, mod_name)
	if ok_m and type(sub) == "table" and type(sub.rpc_handlers) == "table" then
		for k, v in pairs(sub.rpc_handlers) do M.rpc_handlers[k] = v end
	end
end

return M
