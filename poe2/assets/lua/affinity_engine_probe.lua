-- SPDX-License-Identifier: GPL-3.0-only
-- Self-retiring PoE2 Pale Sovereign's Demand Affinity native-settlement probe.
-- Inspects live `data.affinities`, `modLib.parseMod`, and `AffinityItem<tag>` multipliers
-- so settled v0.27.0+ thresholds retire automatically while unparsed or untagged tiers stay flagged.
local WS = require("weapon_set_abi")
local M = {}

local BASE_SLOTS = {
	"Weapon 1", "Weapon 2", "Weapon 1 Swap", "Weapon 2 Swap", "Weapon 1 Set 3", "Weapon 2 Set 3",
	"Helmet", "Body Armour", "Gloves", "Boots",
	"Amulet", "Ring 1", "Ring 2", "Ring 3", "Belt", "Arm 1", "Arm 2", "Leg 1", "Leg 2",
}

local function fold_line(s)
	return (tostring(s or ""):gsub("\r\n", " "):gsub("[\r\n]", " "):gsub("%s+", " "):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function ok_zh(zh, base)
	return (type(zh) == "string" and zh ~= "" and zh ~= base) and zh or nil
end

local function item_tr_zh(item, fb)
	if type(item) == "table" and type(PobToolsItemNameZh) == "function" then
		local zh = ok_zh(PobToolsItemNameZh(item), fb)
		if zh then return zh end
	end
	if type(PobToolsTranslateDisplay) == "function" then
		return ok_zh(PobToolsTranslateDisplay(fb), fb)
	end
	return nil
end

local function format_item_line(ml)
	local raw = tostring(ml.line or "")
	if itemLib and type(itemLib.applyRange) == "function" and (ml.range or ml.displayValueScalar) then
		local vs = ml.displayValueScalar and ((ml.valueScalar or 1) * ml.displayValueScalar) or ml.valueScalar
		local ok, r = pcall(itemLib.applyRange, raw, ml.range or (type(main) == "table" and main.defaultItemAffixQuality) or 0.5, vs, ml.corruptedRange)
		if ok and type(r) == "string" then raw = r end
	end
	return fold_line(raw)
end

local function lookup_affinity(tbl, norm_name)
	if type(tbl) ~= "table" or type(norm_name) ~= "string" then return nil end
	local direct = tbl[norm_name]
	if type(direct) == "table" then return direct end
	for k, v in pairs(tbl) do
		if type(k) == "string" and type(v) == "table" and k:lower() == norm_name then
			return v
		end
	end
	return nil
end

function M.scan_affinity_engine_status(build, env, active_ws)
	local itab = build and build.itemsTab
	if type(itab) ~= "table" or type(itab.items) ~= "table" then return {} end
	local aset, spec = itab.activeItemSet, build.spec
	local mod_db = env and env.player and env.player.modDB
	local has_aff = (type(data) == "table" and type(data.affinities) == "table")
	local out, seen = {}, {}

	local function inspect_jewel(j_sn, item)
		if type(item) ~= "table" then return end
		local nm = tostring(item.name or item.title or item.baseName or j_sn)
		local nm_zh = item_tr_zh(item, nm)
		local has_vf = type(item.GetModLineVariantCount) == "function"
		for _, ml in ipairs(type(item.explicitModLines) == "table" and item.explicitModLines or {}) do
			if type(ml) == "table" and (not has_vf or (tonumber(item:GetModLineVariantCount(ml)) or 0) > 0) then
				local ln = format_item_line(ml)
				local aff_name = ln:lower():match("^grants (.+ affinity)$")
				if aff_name then
					local dedup = j_sn .. "\0" .. aff_name
					if not seen[dedup] then
						seen[dedup] = true
						local aff = has_aff and lookup_affinity(data.affinities, aff_name) or nil
						local tag = (type(aff) == "table" and type(aff.tag) == "string") and aff.tag or ""
						local eng_cnt = 0
						if tag ~= "" and type(mod_db) == "table" and type(mod_db.GetMultiplier) == "function" then
							eng_cnt = tonumber(mod_db:GetMultiplier("AffinityItem" .. tag)) or 0
						end
						local thrs = {}
						if type(aff) == "table" then
							for i, al in ipairs(aff) do
								local al_s = type(al) == "string" and fold_line(al) or ""
								local parsed = false
								if al_s ~= "" and modLib and type(modLib.parseMod) == "function" then
									local mlist, ex = modLib.parseMod(al_s)
									parsed = (type(mlist) == "table" and mlist[1] ~= nil and (ex == nil or ex == ""))
								end
								thrs[#thrs + 1] = { minItems = i, parsed = parsed, engineActive = (parsed and eng_cnt >= i), line = al_s }
							end
						end
						out[#out + 1] = {
							slot = j_sn, itemName = nm, itemNameZh = nm_zh, affinityKey = aff_name, line = ln,
							engineHasAffinities = has_aff, engineTag = tag ~= "" and tag or nil,
							engineTagCount = eng_cnt, thresholds = thrs,
						}
					end
				end
			end
		end
	end

	for _, sn in ipairs(BASE_SLOTS) do
		local ws = WS.slot_weapon_set(sn)
		if ws == nil or ws == active_ws then
			local sl = itab.slots and itab.slots[sn]
			for _, js in ipairs(type(sl) == "table" and type(sl.jewelSocketList) == "table" and sl.jewelSocketList or {}) do
				if type(js) == "table" and js.inactive ~= true then
					local j_sn = tostring(js.slotName or "")
					local j_iid = WS.slot_item_id(itab, aset, j_sn)
					if j_iid > 0 then inspect_jewel(j_sn, itab.items[j_iid]) end
				end
			end
		end
	end

	local sock_ids = {}
	for nid in pairs(itab.sockets or {}) do if type(nid) == "number" then sock_ids[#sock_ids + 1] = nid end end
	table.sort(sock_ids)
	for _, nid in ipairs(sock_ids) do
		local sl, alloc_nd = itab.sockets[nid], spec and spec.allocNodes and spec.allocNodes[nid]
		if alloc_nd ~= nil and type(sl) == "table" and sl.inactive ~= true then
			local am = (type(alloc_nd) == "table" and tonumber(alloc_nd.allocMode)) or 0
			local ws = (am == 1 or am == 2 or am == 3) and am or nil
			if ws == nil or ws == active_ws then
				local j_iid = (spec.jewels and tonumber(spec.jewels[nid])) or tonumber(sl.selItemId) or 0
				if j_iid > 0 then inspect_jewel(tostring(sl.slotName or ("Jewel " .. tostring(nid))), itab.items[j_iid]) end
			end
		end
	end
	return out
end

return M
