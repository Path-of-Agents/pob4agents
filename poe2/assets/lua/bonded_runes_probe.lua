-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Bonded Rune & Fox Idol Activation Probe (sibling helper for deep_audit_probe.lua).
local WS = require("weapon_set_abi")
local M = {}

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

function M.scan_bonded_runes(build, mod_db)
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

return M
