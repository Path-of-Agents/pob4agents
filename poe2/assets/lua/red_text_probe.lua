-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Red-Text & Unsimulated Mechanic Probe: active equipment/flasks/dynamic charms & Prospero's Coins/
-- jewels (Time-Lost inner drop), allocated passives/ascendancies/keystones, customMods,
-- self-retiring unsimulated skills (unsimulated_skill_probe.lua), and Fox Idol local Bonded.
local H = require("pob_host")
local WS = require("weapon_set_abi")
local USP = require("unsimulated_skill_probe")
local now_ms, get_build = H.now_ms, H.get_build
local M = {}

local BASE_SLOTS = {
	"Weapon 1", "Weapon 2", "Weapon 1 Swap", "Weapon 2 Swap", "Weapon 1 Set 3", "Weapon 2 Set 3",
	"Helmet", "Body Armour", "Gloves", "Boots",
	"Amulet", "Ring 1", "Ring 2", "Ring 3", "Belt", "Arm 1", "Arm 2", "Leg 1", "Leg 2",
	"Flask 1", "Flask 2",
}

local function fold_line(s) return (tostring(s or ""):gsub("\r\n", " "):gsub("[\r\n]", " "):gsub("%s+", " "):gsub("^%s+", ""):gsub("%s+$", "")) end
local function ok_zh(zh, base) return (type(zh) == "string" and zh ~= "" and zh ~= base) and zh or nil end
local function tr_zh(s) return (type(s) == "string" and s ~= "" and type(PobToolsTranslateDisplay) == "function") and ok_zh(PobToolsTranslateDisplay(s), s) or nil end
local function item_tr_zh(item, fb) return (type(item) == "table" and type(PobToolsItemNameZh) == "function" and ok_zh(PobToolsItemNameZh(item), fb)) or tr_zh(fb) end
local function asc_tr_zh(nm) return (type(nm) == "string" and nm ~= "") and ((type(PobToolsAscendancyNameZh) == "function" and ok_zh(PobToolsAscendancyNameZh(nil, nm), nm)) or tr_zh(nm)) or nil end
local function is_zero_line(line) return itemLib and type(itemLib.isZeroValueLine) == "function" and itemLib.isZeroValueLine(line) and true or false end
local function format_item_line(ml)
	local raw = tostring(ml.line or "")
	if itemLib and type(itemLib.applyRange) == "function" and (ml.range or ml.displayValueScalar) then
		local vs = ml.displayValueScalar and ((ml.valueScalar or 1) * ml.displayValueScalar) or ml.valueScalar
		local ok, r = pcall(itemLib.applyRange, raw, ml.range or (type(main) == "table" and main.defaultItemAffixQuality) or 0.5, vs, ml.corruptedRange)
		if ok and type(r) == "string" then raw = r end
	end
	return fold_line(raw)
end
local slot_item_id = WS.slot_item_id
local function push_item(out, sn, iid, nm, nm_zh, rar, jw, fc, ws, in_ws, ln, frag, kind)
	out[#out + 1] = { slot = sn, itemId = iid, itemName = nm, itemNameZh = nm_zh, rarity = rar, isJewel = jw, isFlaskOrCharm = fc, weaponSet = ws, inWeaponSetActive = in_ws, line = ln, extraFragment = frag, parseFailure = kind }
end

local function scan_item_mods(out, item, sn, iid, ws, in_ws, is_jw, is_fc)
	local nm, rar = tostring(item.name or item.title or item.baseName or ("Item #" .. tostring(iid))), tostring(item.rarity or "NORMAL")
	local nm_zh = item_tr_zh(item, nm)
	local has_vf = type(item.GetModLineVariantCount) == "function"
	for _, lk in ipairs({ "enchantModLines", "runeModLines", "implicitModLines", "explicitModLines" }) do
		local list = item[lk]
		for _, ml in ipairs(type(list) == "table" and list or {}) do
			if type(ml) == "table" and (not has_vf or (tonumber(item:GetModLineVariantCount(ml)) or 0) > 0) then
				local ln = format_item_line(ml)
				if ln ~= "" and not is_zero_line(ln) then
					if type(ml.extra) == "string" and ml.extra ~= "" then
						push_item(out, sn, iid, nm, nm_zh, rar, is_jw, is_fc, ws, in_ws, ln, fold_line(ml.extra), "extra")
					elseif is_jw and modLib and type(modLib.parseMod) == "function" then
						local low = ln:lower()
						local _, inner = low:match("^(%w+) passive skills in radius also grant (.*)$")
						if not inner then _, inner = low:match("conquered (%w+) passive skills also grant (.*)$") end
						if inner and inner ~= "" then
							local mlist, extra = modLib.parseMod(inner)
							if not mlist or (extra ~= nil and extra ~= "") or not mlist[1] then
								push_item(out, sn, iid, nm, nm_zh, rar, true, false, ws, in_ws, ln, (type(extra) == "string" and extra ~= "") and fold_line(extra) or fold_line(inner), "radius_inner_dropped")
							end
						end
					end
				end
			end
		end
	end
	if is_fc and type(item.buffModLines) == "table" then
		for _, ml in ipairs(item.buffModLines) do
			if type(ml) == "table" and type(ml.extra) == "string" and ml.extra ~= "" then
				local ln = fold_line(ml.line)
				if ln ~= "" and not is_zero_line(ln) then push_item(out, sn, iid, nm, nm_zh, rar, false, true, ws, in_ws, ln, fold_line(ml.extra), "extra") end
			end
		end
	end
end

local function scan_items_and_jewels(build, mod_db, output, active_ws)
	local itab = build.itemsTab
	if type(itab) ~= "table" or type(itab.items) ~= "table" then return {}, {} end
	local aset, cl = itab.activeItemSet, tonumber(output.CharmLimit)
	if cl == nil and mod_db then cl = mod_db:Override(nil, "CharmLimit") or mod_db:Sum("BASE", nil, "CharmLimit") or 0 end
	cl = math.max(0, math.floor(cl or 0))
	local has_r3 = (not mod_db) or (mod_db:Flag(nil, "AdditionalRingSlot") and true or false)
	local has_coins = (not mod_db) or (mod_db:Flag(nil, "EnableProsperosCoins") and true or false)
	local hits, active_items, slots_to_scan = {}, {}, {}
	for _, sn in ipairs(BASE_SLOTS) do
		if sn ~= "Ring 3" or has_r3 then slots_to_scan[#slots_to_scan + 1] = { name = sn, is_fc = (sn == "Flask 1" or sn == "Flask 2") } end
	end
	for _, c in ipairs(WS.collect_numbered_slots(itab, "^Charm (%d+)$")) do
		if c.index <= cl then slots_to_scan[#slots_to_scan + 1] = { name = c.name, is_fc = true } end
	end
	if has_coins then
		for _, coin in ipairs(WS.collect_numbered_slots(itab, "^Prospero's Coin (%d+)$")) do
			slots_to_scan[#slots_to_scan + 1] = { name = coin.name, is_fc = false }
		end
	end
	local function push_active(sn, item)
		local nm, bnm = tostring(item.name or item.title or item.baseName or ""), tostring(item.baseName or "")
		if nm ~= "" or bnm ~= "" then
			active_items[#active_items + 1] = { slot = sn, itemName = nm ~= "" and nm or nil, baseName = bnm ~= "" and bnm or nil, itemNameZh = item_tr_zh(item, nm ~= "" and nm or bnm) }
		end
	end
	for _, se in ipairs(slots_to_scan) do
		local sn = se.name
		local ws = WS.slot_weapon_set(sn)
		local in_ws = (ws == nil) or (ws == active_ws)
		local iid = slot_item_id(itab, aset, sn)
		if iid > 0 and type(itab.items[iid]) == "table" then
			if in_ws then push_active(sn, itab.items[iid]) end
			scan_item_mods(hits, itab.items[iid], sn, iid, ws, in_ws, false, se.is_fc)
		end
		local sl = itab.slots and itab.slots[sn]
		for _, js in ipairs(type(sl) == "table" and type(sl.jewelSocketList) == "table" and sl.jewelSocketList or {}) do
			if type(js) == "table" and js.inactive ~= true then
				local j_slot = tostring(js.slotName or "")
				local j_iid = slot_item_id(itab, aset, j_slot)
				if j_iid > 0 and type(itab.items[j_iid]) == "table" then
					if in_ws then push_active(j_slot, itab.items[j_iid]) end
					scan_item_mods(hits, itab.items[j_iid], j_slot, j_iid, ws, in_ws, true, false)
				end
			end
		end
	end
	local spec, sock_ids = build.spec, {}
	for nid in pairs(itab.sockets or {}) do if type(nid) == "number" then sock_ids[#sock_ids + 1] = nid end end
	table.sort(sock_ids)
	for _, nid in ipairs(sock_ids) do
		local sl, alloc_nd = itab.sockets[nid], spec and spec.allocNodes and spec.allocNodes[nid]
		if alloc_nd ~= nil and type(sl) == "table" and sl.inactive ~= true then
			local j_iid = (spec.jewels and tonumber(spec.jewels[nid])) or tonumber(sl.selItemId) or 0
			if j_iid > 0 and type(itab.items[j_iid]) == "table" then
				local am = (type(alloc_nd) == "table" and tonumber(alloc_nd.allocMode)) or 0
				local ws = (am == 1 or am == 2 or am == 3) and am or nil
				local in_ws, j_sn = (ws == nil) or (ws == active_ws), tostring(sl.slotName or ("Jewel " .. tostring(nid)))
				if in_ws then push_active(j_sn, itab.items[j_iid]) end
				scan_item_mods(hits, itab.items[j_iid], j_sn, j_iid, ws, in_ws, true, false)
			end
		end
	end
	return hits, active_items
end

local function choice_parent_info(spec, nid, nd, has_var, sk)
	if has_var then return false, false end
	local tt = type
	local tnd = (tt(spec.tree) == "table" and tt(spec.tree.nodes) == "table" and spec.tree.nodes[nid]) or nd
	if tt(tnd) ~= "table" then return false, false end
	if tnd.isMultipleChoiceVariant == true and tt(tnd.options) == "table" and #tnd.options > 0 then
		for _, o in pairs(spec.allocNodes) do
			if tt(o) == "table" and tt(o.variantRequirement) == "table" and o.variantRequirement.nodeId == nid then return true, true end
		end
		for _, opt in ipairs(tnd.options) do
			for _, st in ipairs(tt(opt) == "table" and tt(opt.stats) == "table" and opt.stats or {}) do
				local g = tt(st) == "string" and (st:match("^Grants Skill:%s*Level%s+%d+%s+(.+)$") or st:match("^Grants Skill:%s*(.+)$")) or nil
				if g and sk[g:lower()] then return true, true end
			end
		end
		return true, false
	end
	local snd = (tt(spec.nodes) == "table" and spec.nodes[nid]) or nd
	local lnk = tt(snd) == "table" and tt(snd.linked) == "table" and snd.linked or nil
	if tnd.isMultipleChoice == true then
		for _, c in ipairs(lnk or {}) do
			if tt(c) == "table" and c.isMultipleChoiceOption == true and c.id ~= nil and spec.allocNodes[c.id] ~= nil then return true, true end
		end
		return true, false
	end
	local asc = tt(tnd.ascendancyName) == "string" and tnd.ascendancyName or ""
	if asc ~= "" and (tnd.isNotable == true or nd.type == "Notable") and lnk then
		local n, sel = 0, false
		for _, c in ipairs(lnk) do
			if tt(c) == "table" and c.ascendancyName == asc and c.type == "Notable" and tt(c.linked) == "table" and #c.linked == 1 then
				n = n + 1; if c.id ~= nil and spec.allocNodes[c.id] ~= nil then sel = true end
			end
		end
		if n >= 2 then return true, sel end
	end
	return false, false
end

local function scan_allocated_passives(build, active_ws)
	local spec = build.spec
	if type(spec) ~= "table" or type(spec.allocNodes) ~= "table" then return {} end
	local ids, hits, sk = {}, {}, {}
	for _, g in ipairs((build.skillsTab and build.skillsTab.socketGroupList) or {}) do
		if type(g) == "table" and g.enabled ~= false then
			for _, m in ipairs(g.gemList or {}) do
				local k = type(m) == "table" and m.enabled ~= false and tostring(m.nameSpec or (m.gemData and m.gemData.name) or (m.grantedEffect and m.grantedEffect.name) or ""):lower() or ""
				if k ~= "" then sk[k] = true end
			end
		end
	end
	for nid in pairs(spec.allocNodes) do if type(nid) == "number" then ids[#ids + 1] = nid end end
	table.sort(ids)
	for _, nid in ipairs(ids) do
		local nd = spec.allocNodes[nid]
		if type(nd) == "table" and nd.allMasteryOptions ~= true and type(nd.sd) == "table" and type(nd.mods) == "table" then
			local ov = type(spec.hashOverrides) == "table" and spec.hashOverrides[nid] or nil
			local has_v = (nd.variantEffectId ~= nil) or (type(ov) == "table" and ov.variantEffectId ~= nil)
			local is_cp, has_sel = choice_parent_info(spec, nid, nd, has_v, sk)
			local max_i = (nd.isMultipleChoiceVariant == true and not has_v and type(nd.stats) == "table") and #nd.stats or #nd.sd
			for i = 1, max_i do
				local line, m = nd.sd[i], nd.mods[i]
				if type(m) == "table" and m.isVariantName == true then break end
				if type(line) == "string" and line ~= " " and line:match("%S") and type(m) == "table" then
					local has_ex = (type(m.extra) == "string" and m.extra ~= "") or (m.extra ~= nil and m.extra ~= false and type(m.extra) ~= "string")
					if has_ex or not m.list then
						local dn = tostring(nd.dn or ("Node " .. tostring(nid)))
						local asc = (type(nd.ascendancyName) == "string" and nd.ascendancyName ~= "") and nd.ascendancyName or nil
						hits[#hits + 1] = {
							nodeId = nid, dn = dn, dnZh = tr_zh(dn), nodeType = tostring(nd.type or "Normal"),
							ascendancyName = asc, ascendancyNameZh = asc and asc_tr_zh(asc) or nil,
							allocMode = tonumber(nd.allocMode) or 0, activeWeaponSet = active_ws, line = fold_line(line),
							extraFragment = (type(m.extra) == "string" and m.extra ~= "") and fold_line(m.extra) or nil,
							isMultipleChoiceParent = is_cp and true or nil, hasSelectedOption = has_sel and true or nil,
						}
					end
				end
			end
		end
	end
	return hits
end

local function scan_custom_mods(build)
	local ctab = build.configTab
	if type(ctab) ~= "table" then return {} end
	local cset, parts = ctab.configSets and ctab.activeConfigSetId and ctab.configSets[ctab.activeConfigSetId], {}
	if type(cset) == "table" and type(cset.customModsList) == "table" then
		for _, b in ipairs(cset.customModsList) do
			if type(b) == "table" and b.enabled ~= false and type(b.text) == "string" and b.text ~= "" then parts[#parts + 1] = b.text end
		end
	end
	local raw = #parts > 0 and table.concat(parts, "\n")
		or (type(cset) == "table" and type(cset.input) == "table" and type(cset.input.customMods) == "string" and cset.input.customMods)
		or (type(ctab.input) == "table" and type(ctab.input.customMods) == "string" and ctab.input.customMods) or ""
	local hits = {}
	for line in (raw ~= "" and (raw:gsub("\r\n", "\n"):gsub("\r", "\n") .. "\n") or ""):gmatch("([^\n]*)\n") do
		local t = line:gsub("^%s+", ""):gsub("%s+$", "")
		if t ~= "" then
			if t:sub(1, 1) == "#" or t:sub(1, 2) == "//" then
				hits[#hits + 1] = { line = t, isComment = true }
			else
				local st = (type(StripEscapes) == "function" and StripEscapes(line) or line):gsub("^[%s?]+", ""):gsub("[%s?]+$", "")
				if st ~= "" and modLib and type(modLib.parseMod) == "function" then
					local mods, extra = modLib.parseMod(st)
					if not mods or (extra ~= nil and extra ~= "") then
						hits[#hits + 1] = { line = st, isComment = false, parseFailure = "invalid_custom_mod", extraFragment = (type(extra) == "string" and extra ~= "") and fold_line(extra) or st }
					end
				end
			end
		end
	end
	return hits
end

local function norm_b(s)
	s = tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", "")
	while s:match("^%b{}") do s = s:gsub("^%b{}%s*", "") end
	return s:gsub("%s+", " "):lower()
end

local function resolve_can_use_bonded(build, mod_db, active_ws)
	local checked = false
	if type(mod_db) == "table" and type(mod_db.Flag) == "function" then
		checked = true
		if mod_db:Flag(nil, "Condition:CanUseBondedModifiers") or mod_db:Flag(nil, "CanUseBonded") then return true end
	end
	for _, nd in pairs((build and build.spec and build.spec.allocNodes) or {}) do
		if type(nd) == "table" and (active_ws == nil or (tonumber(nd.allocMode) or 0) == 0 or tonumber(nd.allocMode) == active_ws) then
			local ml = nd.modList
			if type(ml) == "table" and type(ml.Flag) == "function" then
				checked = true
				if ml:Flag(nil, "CanUseBonded") or ml:Flag(nil, "Condition:CanUseBondedModifiers") then return true end
			end
		end
	end
	if checked then return false end
	return nil
end

local function scan_fox_idol_unsimulated(build, can_use_bonded)
	if can_use_bonded == true then return {} end
	local itab = build.itemsTab
	local iid = type(itab) == "table" and slot_item_id(itab, itab.activeItemSet, "Body Armour") or 0
	local it = (iid > 0 and type(itab.items) == "table") and itab.items[iid] or nil
	if type(it) ~= "table" then return {} end
	local raw, has_fox = type(it.raw) == "string" and it.raw or "", false
	for _, rn in ipairs(it.runes or {}) do local l = tostring(rn or ""):lower(); if l == "fox idol" or l == "狐狸魔偶" or l == "狐狸雕像" then has_fox = true; break end end
	if not has_fox then has_fox = raw:lower():find("idols socketed in this item gain the benefits of their bonded modifiers", 1, true) ~= nil or raw:find("镶嵌在该物品上的", 1, true) ~= nil or raw:find("鑲嵌在此物品中的", 1, true) ~= nil end
	if not has_fox then return {} end
	local function add_ba_bonded(dst, ba)
		for _, ml in ipairs(ba) do if type(ml) == "string" and ml:find("Bonded:", 1, true) then dst[norm_b(ml)] = true end end
		for _, ml in ipairs(type(ba.bonded) == "table" and ba.bonded or {}) do
			if type(ml) == "string" then dst[norm_b(ml)] = true; dst[norm_b("Bonded: " .. ml)] = true end
		end
	end
	local rune_db, all_ba, blines, idols, non_ib, sock_ib = (data and data.itemMods and data.itemMods.Runes) or {}, {}, {}, {}, {}, {}
	for _, re in pairs(rune_db) do local ba = type(re) == "table" and re["body armour"] or nil; if type(ba) == "table" and tostring(ba.type or ""):lower() == "idol" then add_ba_bonded(all_ba, ba) end end
	for _, ml in ipairs(it.runeModLines or {}) do local ln = type(ml) == "table" and tostring(ml.line or "") or ""; if (type(ml) == "table" and ml.bonded) or ln:find("Bonded:", 1, true) then blines[#blines + 1] = ln end end
	if #blines == 0 and raw:find("Bonded:", 1, true) then for line in (raw:gsub("\r", "") .. "\n"):gmatch("([^\n]*)\n") do if line:find("Bonded:", 1, true) then blines[#blines + 1] = line end end end
	for _, rn in ipairs(it.runes or {}) do
		local ba = type(rune_db[rn]) == "table" and rune_db[rn]["body armour"] or nil
		local idol = (type(ba) == "table" and tostring(ba.type or ""):lower() == "idol") or tostring(rn or ""):lower():find("idol", 1, true) ~= nil or tostring(rn or ""):find("魔偶", 1, true) ~= nil
		if idol then idols[#idols + 1] = rn; if type(ba) == "table" then add_ba_bonded(sock_ib, ba) end
		elseif type(ba) == "table" then local has_b = type(ba.bonded) == "table" and #ba.bonded > 0; if not has_b then for _, ml in ipairs(ba) do if type(ml) == "string" and ml:find("Bonded:", 1, true) then has_b = true; break end end end; if has_b then non_ib[#non_ib + 1] = rn end end
	end
	local loc, nr = {}, #(it.runes or {})
	for _, bl in ipairs(blines) do if (#non_ib == 0 and nr > 0) or sock_ib[norm_b(bl)] or all_ba[norm_b(bl)] or nr == 0 then loc[#loc + 1] = fold_line(bl) end end
	local item_nm = it.name or it.title or "Item"
	return { { slot = "Body Armour", itemId = iid, itemName = item_nm, itemNameZh = item_tr_zh(it, item_nm), rarity = tostring(it.rarity or "RARE"), idolRunes = idols, bondedLines = loc, enablerDetected = true } }
end

local CHARM_CORE_PASSIVES = {
	["for utopia"] = true, ["intricate sigils"] = true, ["mind phylacteries"] = true, ["vale shelter"] = true,
	["primal protection"] = true, ["hunter's talisman"] = true, ["magnum opus"] = true, ["efficient alchemy"] = true,
	["thicket warding"] = true, ["lucky rabbit foot"] = true, ["woodland aspect"] = true,
}

local function collect_passives_summary(build, active_ws)
	local charms, ch_seen, hl, hl_seen = {}, {}, {}, {}
	for _, nd in pairs((build.spec and build.spec.allocNodes) or {}) do
		if type(nd) == "table" and type(nd.dn) == "string" and nd.dn ~= "" then
			local low = nd.dn:lower()
			if CHARM_CORE_PASSIVES[low] and not ch_seen[low] then ch_seen[low] = true; charms[#charms + 1] = nd.dn end
			local nt, am = tostring(nd.type or ""), tonumber(nd.allocMode) or 0
			if nd.allMasteryOptions ~= true and (nt == "Keystone" or nt == "Notable") and (am == 0 or am == active_ws) and not hl_seen[nd.dn] then
				hl_seen[nd.dn] = true; hl[#hl + 1] = { name = nd.dn, nameZh = tr_zh(nd.dn) }
			end
		end
	end
	table.sort(charms); table.sort(hl, function(a, b) return a.name < b.name end)
	return charms, hl
end

local function scan_missing_base_flags(build, env)
	local list = (type(env) == "table" and type(env.player) == "table" and env.player.activeSkillList) or {}
	local sgs, idx, main_g, hits, seen = (build and build.skillsTab and build.skillsTab.socketGroupList) or {}, {}, (build and build.mainSocketGroup) or 1, {}, {}
	for gi, g in ipairs(sgs) do idx[g] = gi end
	if type(SkillType) ~= "table" then return hits end
	for _, sk in ipairs(list) do
		local ae = type(sk) == "table" and sk.activeEffect or nil
		local ge, grp = type(ae) == "table" and ae.grantedEffect or nil, type(sk) == "table" and sk.socketGroup or nil
		if type(ge) == "table" and not ge.support and not (sk.skillFlags and sk.skillFlags.disable) and (not grp or grp.enabled ~= false) then
			local st = (type(sk.skillTypes) == "table" and sk.skillTypes) or ge.skillTypes or {}
			local ss = (type(ae.statSet) == "table" and (ae.statSet.statSet or ae.statSet)) or (type(ge.statSets) == "table" and ge.statSets[1]) or nil
			if type(ss) == "table" then
				local bf, sp_dmg, ar_dmg = type(ss.baseFlags) == "table" and ss.baseFlags or {}, false, false
				for _, sn in ipairs(type(ss.stats) == "table" and ss.stats or {}) do
					if type(sn) == "string" then
						if sn:match("^spell_minimum_base_.*_damage$") or sn:match("^spell_base_.*_damage") then sp_dmg = true end
						if sn == "is_area_damage" then ar_dmg = true end
					end
				end
				local lr = type(ge.levels) == "table" and (ge.levels[ae.level or 1] or ge.levels[1]) or nil
				local ml_dmg = (type(lr) == "table" and lr.baseMultiplier ~= nil) or (type(ge.weaponTypes) == "table" and next(ge.weaponTypes) ~= nil and st[SkillType.Hit] == true)
				local miss = {}
				if st[SkillType.Spell] and not st[SkillType.Minion] and sp_dmg and bf.spell ~= true then miss[#miss + 1] = "spell" end
				if st[SkillType.Melee] and st[SkillType.Attack] and ml_dmg and bf.melee ~= true then miss[#miss + 1] = "melee" end
				if st[SkillType.Area] and ar_dmg and bf.area ~= true and not (sk.skillFlags and sk.skillFlags.area) then miss[#miss + 1] = "area" end
				if #miss > 0 then
					local nm, mstr = tostring(ge.name or (ae.srcInstance and ae.srcInstance.nameSpec) or ge.id or "Skill"), table.concat(miss, ", ")
					local k = nm .. "|" .. tostring(ss.label or "") .. "|" .. mstr
					if not seen[k] then
						seen[k] = true
						local gi, lbl = grp and idx[grp] or nil, (type(ss.label) == "string" and ss.label ~= "" and ss.label ~= nm) and (nm .. " [" .. ss.label .. "]") or nm
						hits[#hits + 1] = {
							tag = "[PoB2未模拟]", severity = "core", issue = "missing_base_flags", skillName = nm, skillNameZh = tr_zh(nm),
							groupIndex = gi, isMainGroup = (gi ~= nil and gi == main_g), label = lbl, missingBaseFlags = miss,
							reason = lbl .. " statSet.baseFlags missing: " .. mstr .. " (PoB2 drops matching modifiers; self-retiring probe).",
						}
					end
				end
			end
		end
	end
	return hits
end

local function handle_red_text_probe(_params)
	local build, t0 = get_build(), now_ms()
	local env = build.calcsTab and build.calcsTab.mainEnv
	local output, mod_db = (env and env.player and env.player.output) or {}, env and env.player and env.player.modDB
	local active_ws = WS.read_active_weapon_set(build.itemsTab and build.itemsTab.activeItemSet)
	local can_use_bonded = resolve_can_use_bonded(build, mod_db, active_ws)
	local asc_name, tree_ver = tostring((build.spec and build.spec.curAscendClassName) or ""), tostring((build.spec and build.spec.treeVersion) or "")
	local item_hits, active_items = scan_items_and_jewels(build, mod_db, output, active_ws)
	local charm_core, passive_hl = collect_passives_summary(build, active_ws)
	local unsim = USP.scan_unsimulated_skills(build, env, active_ws)
	for _, bf_hit in ipairs(scan_missing_base_flags(build, env)) do unsim[#unsim + 1] = bf_hit end
	return {
		game = "poe2", treeVersion = tree_ver ~= "" and tree_ver or nil, activeWeaponSet = active_ws,
		ascendClassName = asc_name, ascendClassNameZh = asc_tr_zh(asc_name), charmCorePassives = charm_core,
		canUseBonded = can_use_bonded, equippedActiveItems = active_items, allocatedPassiveHighlights = passive_hl,
		items = item_hits, passives = scan_allocated_passives(build, active_ws), customMods = scan_custom_mods(build),
		unsimulatedSkills = unsim,
		foxIdolUnsimulated = scan_fox_idol_unsimulated(build, can_use_bonded), elapsedMs = now_ms() - t0,
	}
end
M.rpc_handlers = { red_text_probe = handle_red_text_probe }
return M
