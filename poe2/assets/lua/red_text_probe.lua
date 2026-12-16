-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Red-Text & Unsimulated Mechanic Probe: active equipment/flasks/charms/jewels
-- (with Time-Lost radius inner silent-drop), allocated passives/ascendancies/keystones,
-- active config customMods, unsimulated skills (with isMainGroup), and Fox Idol local Bonded.
local H = require("pob_host")
local WS = require("weapon_set_abi")
local now_ms, get_build = H.now_ms, H.get_build
local M = {}

local BASE_SLOTS = {
	"Weapon 1", "Weapon 2", "Weapon 1 Swap", "Weapon 2 Swap", "Weapon 1 Set 3", "Weapon 2 Set 3",
	"Helmet", "Body Armour", "Gloves", "Boots",
	"Amulet", "Ring 1", "Ring 2", "Ring 3", "Belt", "Arm 1", "Arm 2", "Leg 1", "Leg 2",
	"Flask 1", "Flask 2", "Charm 1", "Charm 2", "Charm 3",
}
local META_REASON = "PoB2 does not simulate PoE2 Meta Energy generation / trigger rate."
local META_ISSUE = "#181/#2166"
local UNSIMULATED_PATTERNS = {
	{ match = "tempest bell", issue = "#2123", name = "Tempest Bell", reason = "PoB2 does not simulate Bell strike cadence, combo hit rate, or shockwave overlap." },
	{ match = "infernal cry", issue = "#714", name = "Infernal Cry", reason = "PoB2 does not simulate Infernal Cry exert cadence or combust explosion overlap." },
	{ match = "ember fusillade", issue = "#1850", name = "Ember Fusillade", reason = "PoB2 does not simulate multi-projectile volley delay / overlapping shotgunning." },
	{ match = "cast on critical", issue = META_ISSUE, name = "Cast on Critical (Meta Energy)", reason = META_REASON },
	{ match = "cast on freeze", issue = META_ISSUE, name = "Cast on Freeze (Meta Energy)", reason = META_REASON },
	{ match = "cast on shock", issue = META_ISSUE, name = "Cast on Shock (Meta Energy)", reason = META_REASON },
	{ match = "cast on ignite", issue = META_ISSUE, name = "Cast on Ignite (Meta Energy)", reason = META_REASON },
	{ match = "cast on minion death", issue = META_ISSUE, name = "Cast on Minion Death (Meta Energy)", reason = META_REASON },
	{ match = "cast on dodge", issue = META_ISSUE, name = "Cast on Dodge (Meta Energy)", reason = META_REASON },
	{ match = "invocation", issue = META_ISSUE, name = "Meta Invocation", reason = "PoB2 does not simulate Meta Invocation Energy accumulation or release cadence." },
}

local function fold_line(s) return (tostring(s or ""):gsub("\r\n", " "):gsub("[\r\n]", " "):gsub("%s+", " "):gsub("^%s+", ""):gsub("%s+$", "")) end
local function ok_zh(zh, base) return (type(zh) == "string" and zh ~= "" and zh ~= base) and zh or nil end
local function tr_zh(s) return (type(s) == "string" and s ~= "" and type(PobToolsTranslateDisplay) == "function") and ok_zh(PobToolsTranslateDisplay(s), s) or nil end
local function item_tr_zh(item, fb) return (type(item) == "table" and type(PobToolsItemNameZh) == "function" and ok_zh(PobToolsItemNameZh(item), fb)) or tr_zh(fb) end
local function gem_tr_zh(gem, nm)
	if type(nm) ~= "string" or nm == "" then return nil end
	local gid = type(gem) == "table" and (gem.grantedEffectId or (gem.gemData and gem.gemData.grantedEffectId)) or nil
	return (type(PobToolsGemNameZh) == "function" and ok_zh(PobToolsGemNameZh(gid, nm), nm)) or tr_zh(nm)
end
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
	for _, list in ipairs({ item.enchantModLines, item.runeModLines, item.implicitModLines, item.explicitModLines }) do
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
	if cl == nil and mod_db then cl = math.min(mod_db:Override(nil, "CharmLimit") or mod_db:Sum("BASE", nil, "CharmLimit") or 0, 3) end
	cl = math.max(0, math.min(3, math.floor(cl or 0)))
	local has_r3, hits, active_items = (not mod_db) or (mod_db:Flag(nil, "AdditionalRingSlot") and true or false), {}, {}
	local function push_active_item(sn, item)
		local nm = tostring(item.name or item.title or item.baseName or "")
		local bnm = tostring(item.baseName or "")
		if nm ~= "" or bnm ~= "" then
			active_items[#active_items + 1] = { slot = sn, itemName = nm ~= "" and nm or nil, baseName = bnm ~= "" and bnm or nil, itemNameZh = item_tr_zh(item, nm ~= "" and nm or bnm) }
		end
	end
	for _, sn in ipairs(BASE_SLOTS) do
		local c_idx = tonumber(sn:match("^Charm (%d+)$"))
		if not ((c_idx and c_idx > cl) or (sn == "Ring 3" and not has_r3)) then
			local ws = WS.slot_weapon_set(sn)
			local in_ws, is_fc = (ws == nil) or (ws == active_ws), (c_idx ~= nil) or sn == "Flask 1" or sn == "Flask 2"
			local iid = slot_item_id(itab, aset, sn)
			if iid > 0 and type(itab.items[iid]) == "table" then
				if in_ws then push_active_item(sn, itab.items[iid]) end
				scan_item_mods(hits, itab.items[iid], sn, iid, ws, in_ws, false, is_fc)
			end
			local sl = itab.slots and itab.slots[sn]
			for _, js in ipairs(type(sl) == "table" and type(sl.jewelSocketList) == "table" and sl.jewelSocketList or {}) do
				if type(js) == "table" and js.inactive ~= true then
					local j_slot = tostring(js.slotName or "")
					local j_iid = slot_item_id(itab, aset, j_slot)
					if j_iid > 0 and type(itab.items[j_iid]) == "table" then
						if in_ws then push_active_item(j_slot, itab.items[j_iid]) end
						scan_item_mods(hits, itab.items[j_iid], j_slot, j_iid, ws, in_ws, true, false)
					end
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
				local in_ws = (ws == nil) or (ws == active_ws)
				local j_sn = tostring(sl.slotName or ("Jewel " .. tostring(nid)))
				if in_ws then push_active_item(j_sn, itab.items[j_iid]) end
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
			local has_variant = (nd.variantEffectId ~= nil) or (type(ov) == "table" and ov.variantEffectId ~= nil)
			local is_cp, has_sel = choice_parent_info(spec, nid, nd, has_variant, sk)
			local max_i = (nd.isMultipleChoiceVariant == true and not has_variant and type(nd.stats) == "table") and #nd.stats or #nd.sd
			for i = 1, max_i do
				local line, m = nd.sd[i], nd.mods[i]
				if type(m) == "table" and m.isVariantName == true then break end
				if type(line) == "string" and line ~= " " and line:match("%S") and type(m) == "table" then
					local has_ex = (type(m.extra) == "string" and m.extra ~= "") or (m.extra ~= nil and m.extra ~= false and type(m.extra) ~= "string")
					if has_ex or not m.list then
						local dn_str = tostring(nd.dn or ("Node " .. tostring(nid)))
						local asc_str = (type(nd.ascendancyName) == "string" and nd.ascendancyName ~= "") and nd.ascendancyName or nil
						hits[#hits + 1] = {
							nodeId = nid, dn = dn_str, dnZh = tr_zh(dn_str), nodeType = tostring(nd.type or "Normal"),
							ascendancyName = asc_str, ascendancyNameZh = asc_str and asc_tr_zh(asc_str) or nil,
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

local function collect_custom_mods_text(ctab)
	local cset = ctab.configSets and ctab.activeConfigSetId and ctab.configSets[ctab.activeConfigSetId]
	local parts = {}
	if type(cset) == "table" and type(cset.customModsList) == "table" then
		for _, block in ipairs(cset.customModsList) do
			if type(block) == "table" and block.enabled ~= false and type(block.text) == "string" and block.text ~= "" then
				parts[#parts + 1] = block.text
			end
		end
	end
	if #parts > 0 then return table.concat(parts, "\n") end
	return (type(cset) == "table" and type(cset.input) == "table" and type(cset.input.customMods) == "string" and cset.input.customMods)
		or (type(ctab.input) == "table" and type(ctab.input.customMods) == "string" and ctab.input.customMods) or ""
end

local function scan_custom_mods(build)
	local ctab = build.configTab
	if type(ctab) ~= "table" then return {} end
	local raw = collect_custom_mods_text(ctab)
	local hits = {}
	for line in (raw ~= "" and (raw:gsub("\r\n", "\n"):gsub("\r", "\n") .. "\n") or ""):gmatch("([^\n]*)\n") do
		local trimmed = line:gsub("^%s+", ""):gsub("%s+$", "")
		if trimmed ~= "" then
			if trimmed:sub(1, 1) == "#" or trimmed:sub(1, 2) == "//" then
				hits[#hits + 1] = { line = trimmed, isComment = true }
			else
				local stripped = (type(StripEscapes) == "function" and StripEscapes(line) or line):gsub("^[%s?]+", ""):gsub("[%s?]+$", "")
				if stripped ~= "" and modLib and type(modLib.parseMod) == "function" then
					local mods, extra = modLib.parseMod(stripped)
					if not mods or (extra ~= nil and extra ~= "") then
						hits[#hits + 1] = { line = stripped, isComment = false, parseFailure = "invalid_custom_mod", extraFragment = (type(extra) == "string" and extra ~= "") and fold_line(extra) or stripped }
					end
				end
			end
		end
	end
	return hits
end

local function scan_unsimulated_skills(build)
	local hits, seen_idx, main_grp = {}, {}, build.mainSocketGroup or 1
	for gi, grp in ipairs((build.skillsTab and build.skillsTab.socketGroupList) or {}) do
		if grp and grp.enabled ~= false then
			local is_main = (gi == main_grp)
			for _, gem in ipairs(grp.gemList or {}) do
				local nm = (gem and gem.enabled ~= false) and tostring(gem.nameSpec or (gem.gemData and gem.gemData.name) or "") or ""
				local low = nm:lower()
				for _, pat in ipairs(nm ~= "" and UNSIMULATED_PATTERNS or {}) do
					if low:find(pat.match, 1, true) then
						local k, prev = pat.issue .. "|" .. nm, seen_idx[pat.issue .. "|" .. nm]
						if not prev then
							seen_idx[k] = #hits + 1
							hits[#hits + 1] = { tag = "[PoB2未模拟]", issue = pat.issue, skillName = nm, skillNameZh = gem_tr_zh(gem, nm), groupIndex = gi, isMainGroup = is_main, label = pat.name, reason = pat.reason }
						elseif is_main and not hits[prev].isMainGroup then hits[prev].isMainGroup, hits[prev].groupIndex = true, gi end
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
		if type(ba.bonded) == "table" then
			for _, ml in ipairs(ba.bonded) do
				if type(ml) == "string" then
					dst[norm_b(ml)] = true
					dst[norm_b("Bonded: " .. ml)] = true
				end
			end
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

local function collect_charm_core_passives(build)
	local out, seen = {}, {}
	for _, nd in pairs((build.spec and build.spec.allocNodes) or {}) do
		if type(nd) == "table" and type(nd.dn) == "string" and nd.dn ~= "" then
			local low = nd.dn:lower()
			if CHARM_CORE_PASSIVES[low] and not seen[low] then
				seen[low] = true
				out[#out + 1] = nd.dn
			end
		end
	end
	table.sort(out)
	return out
end

local function collect_allocated_passive_highlights(build, active_ws)
	local out, seen = {}, {}
	for _, nd in pairs((build.spec and build.spec.allocNodes) or {}) do
		if type(nd) == "table" and nd.allMasteryOptions ~= true and type(nd.dn) == "string" and nd.dn ~= "" then
			local nt = tostring(nd.type or "")
			local am = tonumber(nd.allocMode) or 0
			if (nt == "Keystone" or nt == "Notable") and (am == 0 or am == active_ws) and not seen[nd.dn] then
				seen[nd.dn] = true
				out[#out + 1] = { name = nd.dn, nameZh = tr_zh(nd.dn) }
			end
		end
	end
	table.sort(out, function(a, b) return a.name < b.name end)
	return out
end

local function handle_red_text_probe(_params)
	local build, t0 = get_build(), now_ms()
	local env = build.calcsTab and build.calcsTab.mainEnv
	local output, mod_db = (env and env.player and env.player.output) or {}, env and env.player and env.player.modDB
	local active_ws = WS.read_active_weapon_set(build.itemsTab and build.itemsTab.activeItemSet)
	local can_use_bonded = resolve_can_use_bonded(build, mod_db, active_ws)
	local asc_name = tostring((build.spec and build.spec.curAscendClassName) or "")
	local tree_ver = tostring((build.spec and build.spec.treeVersion) or "")
	local item_hits, active_items = scan_items_and_jewels(build, mod_db, output, active_ws)
	return { game = "poe2", treeVersion = tree_ver ~= "" and tree_ver or nil, activeWeaponSet = active_ws, ascendClassName = asc_name, ascendClassNameZh = asc_tr_zh(asc_name), charmCorePassives = collect_charm_core_passives(build), canUseBonded = can_use_bonded, equippedActiveItems = active_items, allocatedPassiveHighlights = collect_allocated_passive_highlights(build, active_ws), items = item_hits, passives = scan_allocated_passives(build, active_ws), customMods = scan_custom_mods(build), unsimulatedSkills = scan_unsimulated_skills(build), foxIdolUnsimulated = scan_fox_idol_unsimulated(build, can_use_bonded), elapsedMs = now_ms() - t0 }
end
M.rpc_handlers = { red_text_probe = handle_red_text_probe }
return M
