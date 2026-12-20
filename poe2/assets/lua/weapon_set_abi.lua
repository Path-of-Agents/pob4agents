-- SPDX-License-Identifier: GPL-3.0-only
-- Dual-ABI weapon-set helpers bridging PoB2 0.23.1/0.24.0 (`activeItemSet.useSecondWeaponSet`,
-- Weapon Sets 1..2) and PoB2 0.25.0+ (`activeItemSet.weaponSet`, Weapon Sets 1..3 + "Set 3" slots).
local M = {}

M.SLOT_SUFFIXES = { "", " Swap", " Set 3" }

M.WEAPON_SLOT_TO_SET = {
	["Weapon 1"] = 1,
	["Weapon 2"] = 1,
	["Weapon 1 Swap"] = 2,
	["Weapon 2 Swap"] = 2,
	["Weapon 1 Set 3"] = 3,
	["Weapon 2 Set 3"] = 3,
}

function M.slot_weapon_set(slot_name)
	if type(slot_name) ~= "string" then return nil end
	return M.WEAPON_SLOT_TO_SET[slot_name]
end

function M.is_v025_weapon_set(aset, items_tab)
	if type(aset) == "table" and type(aset.weaponSet) == "number" then
		return true
	end
	if type(items_tab) == "table" and type(items_tab.GetWeaponSetCount) == "function" then
		return true
	end
	return false
end

function M.get_weapon_set_count(aset, items_tab, mod_db)
	if type(items_tab) == "table" and type(items_tab.GetWeaponSetCount) == "function" then
		local ok, cnt = pcall(items_tab.GetWeaponSetCount, items_tab, mod_db)
		local n = ok and tonumber(cnt) or nil
		if n and n >= 2 then
			return math.min(3, math.floor(n))
		end
	end
	if type(aset) == "table" and type(aset.weaponSet) == "number" and aset.weaponSet >= 3 then
		return 3
	end
	if M.weapon_set_has_item(items_tab, aset, 3) then
		return 3
	end
	return 2
end

function M.read_active_weapon_set(aset)
	if type(aset) ~= "table" then return 1 end
	if type(aset.weaponSet) == "number" then
		local n = math.floor(aset.weaponSet)
		if n >= 1 and n <= 3 then return n end
		return 1
	end
	return aset.useSecondWeaponSet and 2 or 1
end

function M.capture_active_weapon_set(aset, items_tab)
	local is_v25 = M.is_v025_weapon_set(aset, items_tab)
	if type(aset) ~= "table" then
		return { isV25 = is_v25, weaponSet = 1, rawWeaponSet = nil, rawUseSecond = nil, hasUseSecond = false }
	end
	return {
		isV25 = is_v25,
		weaponSet = M.read_active_weapon_set(aset),
		rawWeaponSet = aset.weaponSet,
		rawUseSecond = aset.useSecondWeaponSet,
		hasUseSecond = aset.useSecondWeaponSet ~= nil,
	}
end

function M.write_active_weapon_set(aset, ws_num, items_tab)
	if type(aset) ~= "table" then return end
	local n = math.floor(tonumber(ws_num) or 1)
	if n < 1 then n = 1 elseif n > 3 then n = 3 end
	if M.is_v025_weapon_set(aset, items_tab) then
		aset.weaponSet = n
		if aset.useSecondWeaponSet ~= nil then
			aset.useSecondWeaponSet = (n == 2)
		end
	else
		aset.useSecondWeaponSet = (n == 2)
	end
end

function M.restore_active_weapon_set(aset, saved)
	if type(aset) ~= "table" or type(saved) ~= "table" then return false end
	local changed = false
	if saved.isV25 or aset.weaponSet ~= nil or saved.rawWeaponSet ~= nil then
		if aset.weaponSet ~= saved.rawWeaponSet then
			aset.weaponSet = saved.rawWeaponSet
			changed = true
		end
	end
	if saved.hasUseSecond or aset.useSecondWeaponSet ~= nil then
		local target
		if saved.hasUseSecond then
			target = saved.rawUseSecond
		else
			target = nil
		end
		if aset.useSecondWeaponSet ~= target then
			aset.useSecondWeaponSet = target
			changed = true
		end
	end
	return changed
end

local function counts_toward_weapon_set(nd)
	return type(nd) == "table"
		and nd.type ~= "ClassStart"
		and nd.type ~= "AscendClassStart"
		and not nd.isFreeAllocate
		and not nd.ascendancyName
end

function M.count_weapon_set_nodes(spec)
	local ws1, ws2, ws3 = 0, 0, 0
	if type(spec) ~= "table" then return ws1, ws2, ws3 end
	if type(spec.CountAllocNodes) == "function" then
		local _, _, _, _, u1, u2, u3 = spec:CountAllocNodes()
		ws1 = tonumber(u1) or 0
		ws2 = tonumber(u2) or 0
		if u3 ~= nil then
			ws3 = tonumber(u3) or 0
			return ws1, ws2, ws3
		end
		for _, nd in pairs(spec.allocNodes or {}) do
			if counts_toward_weapon_set(nd) and nd.allocMode == 3 then
				ws3 = ws3 + 1
			end
		end
		return ws1, ws2, ws3
	end
	for _, nd in pairs(spec.allocNodes or {}) do
		if counts_toward_weapon_set(nd) then
			if nd.allocMode == 1 then ws1 = ws1 + 1
			elseif nd.allocMode == 2 then ws2 = ws2 + 1
			elseif nd.allocMode == 3 then ws3 = ws3 + 1 end
		end
	end
	return ws1, ws2, ws3
end

function M.slot_item_id(items_tab, aset, slot_name)
	local ss = type(aset) == "table" and aset[slot_name] or nil
	if type(ss) == "table" and ss.selItemId ~= nil then
		local id = tonumber(ss.selItemId) or 0
		if id > 0 then return id end
	end
	local sl = type(items_tab) == "table" and type(items_tab.slots) == "table" and items_tab.slots[slot_name] or nil
	return (type(sl) == "table" and tonumber(sl.selItemId)) or 0
end

function M.weapon_set_has_item(items_tab, aset, ws_num)
	local suffix = M.SLOT_SUFFIXES[ws_num]
	if suffix == nil then return false end
	return (M.slot_item_id(items_tab, aset, "Weapon 1" .. suffix) > 0)
		or (M.slot_item_id(items_tab, aset, "Weapon 2" .. suffix) > 0)
end

function M.collect_numbered_slots(items_tab, pattern)
	local out, seen = {}, {}
	local function scan(tbl)
		if type(tbl) ~= "table" then return end
		for k in pairs(tbl) do
			if type(k) == "string" and not seen[k] then
				local idx = tonumber(k:match(pattern))
				if idx then
					seen[k] = true
					out[#out + 1] = { name = k, index = idx }
				end
			end
		end
	end
	if type(items_tab) == "table" then
		scan(items_tab.slots)
		scan(items_tab.activeItemSet)
	end
	table.sort(out, function(a, b) return a.index < b.index end)
	return out
end

return M
