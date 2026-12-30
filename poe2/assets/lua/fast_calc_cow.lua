-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Lua CoW snapshot/restore kernel:
--   * Node-level dual weapon-set allocMode (0 | 1 | 2) and spec.allocMode / spec.attributeIndex
--   * Travel attribute node (+5 Str/Dex/Int) hashOverrides + spec.nodes[nid] restoration
--   * Per-skill-group set1 / set2 / forcedBoth (#2498 weaponSetEnvs & weaponSetValidityCache)
--     plus gem-level enableGlobal1 / enableGlobal2
--   * PoE2 items, Flask 1..2, Charm 1..3, Weapon 1/2 & Swap, activeItemSet.useSecondWeaponSet
local H = require("pob_host")
local function load_sibling(mod_name)
	local ok, mod = pcall(require, mod_name)
	if ok and type(mod) == "table" then return mod end
	local src = (debug.getinfo(1, "S") or {}).source or ""
	local dir = (_G.__POB_LUA_DIR or src:gsub("\\", "/"):match("^@?(.*)/[^/]+$") or "."):gsub("\\", "/")
	return dofile(dir .. "/" .. mod_name .. ".lua")
end
local SP = load_sibling("cow_spec_snapshot")
local DC = load_sibling("cow_derived_cache")
local WS = load_sibling("weapon_set_abi")
local M = {}
local t_insert, t_remove = table.insert, table.remove
local shallow_copy, copy_array = SP.shallow_copy, SP.copy_array
local replace_arr, replace_tbl, tables_eq = SP.replace_arr, SP.replace_tbl, SP.tables_eq
local normalize_stat_keys, merge_stat_keys = DC.normalize_stat_keys, DC.merge_stat_keys
local capture_derived_values, derived_values_differ = DC.capture_derived_values, DC.derived_values_differ
local wipe_derived_stat_caches = DC.wipe_derived_stat_caches

local MAX_SNAPS = 16
local snapshots, snap_order, next_seq = {}, {}, 0
local noop = function() end
local undo_holds = {}

local function get_build()
	return H.get_build({ rebuild = false })
end

local COW_UNDO_TAB_COUNT = 5

local function cow_undo_tabs(b)
	return { b.itemsTab, b.skillsTab, b.configTab, b.spec, b.treeTab }
end

local function acquire_undo_suppression(sid, b)
	local held = {}
	local tabs = cow_undo_tabs(b)
	for i = 1, COW_UNDO_TAB_COUNT do
		local t = tabs[i]
		if type(t) == "table" then
			local rec = undo_holds[t]
			if not rec then
				rec = { orig = rawget(t, "AddUndoState"), sids = {} }
				undo_holds[t] = rec
				t.AddUndoState = noop
			end
			rec.sids[sid] = true
			held[#held + 1] = t
		end
	end
	return held
end

local function release_undo_suppression(sid, held)
	if type(held) ~= "table" then return end
	for i = 1, #held do
		local t = held[i]
		local rec = undo_holds[t]
		if rec then
			rec.sids[sid] = nil
			if next(rec.sids) == nil then
				t.AddUndoState = rec.orig
				undo_holds[t] = nil
			end
		end
	end
end

local function capture_mod_flags(b)
	local flags = { build = b.modFlag }
	local tabs = cow_undo_tabs(b)
	for i = 1, COW_UNDO_TAB_COUNT do
		local t = tabs[i]
		if type(t) == "table" then flags[i] = t.modFlag end
	end
	return flags
end

local function restore_mod_flags(b, flags)
	if type(flags) ~= "table" then return end
	b.modFlag = flags.build
	local tabs = cow_undo_tabs(b)
	for i = 1, COW_UNDO_TAB_COUNT do
		local t = tabs[i]
		if type(t) == "table" then t.modFlag = flags[i] end
	end
end

local function get_shields()
	local loaded = package.loaded.poe2_shields
	if type(loaded) == "table" then return loaded end
	local ok, mod = pcall(require, "poe2_shields")
	if ok and type(mod) == "table" then return mod end
	return nil
end

local function prims_eq(a, b)
	for k, v in pairs(a) do if type(v) ~= "table" and b[k] ~= v then return false end end
	for k, v in pairs(b) do if type(v) ~= "table" and a[k] ~= v then return false end end
	return true
end

local function copy_nested_map(t)
	if type(t) ~= "table" then return nil end
	local out = {}
	for k, v in pairs(t) do out[k] = (type(v) == "table") and shallow_copy(v) or v end
	return out
end

local function opt_tables_eq(a, b)
	if a == nil and b == nil then return true end
	if type(a) ~= "table" or type(b) ~= "table" then return false end
	return tables_eq(a, b)
end

local function opt_nested_maps_eq(a, b)
	if a == nil and b == nil then return true end
	if type(a) ~= "table" or type(b) ~= "table" then return false end
	for k, v in pairs(a) do
		local bv = b[k]
		if type(v) == "table" then
			if type(bv) ~= "table" or not tables_eq(v, bv) then return false end
		elseif bv ~= v then
			return false
		end
	end
	for k in pairs(b) do if a[k] == nil then return false end end
	return true
end

local function copy_sg(sg)
	local out, gl = shallow_copy(sg), {}
	if type(sg.gemList) == "table" then
		for i = 1, #sg.gemList do
			local g = sg.gemList[i]
			local c = shallow_copy(g)
			if type(g) == "table" then
				if type(g.statSet) == "table" then c.statSet = shallow_copy(g.statSet) end
				if type(g.statSetCalcs) == "table" then c.statSetCalcs = shallow_copy(g.statSetCalcs) end
				if type(g.skillMinionSkillStatSetIndexLookup) == "table" then
					c.skillMinionSkillStatSetIndexLookup = copy_nested_map(g.skillMinionSkillStatSetIndexLookup)
				end
				if type(g.skillMinionSkillStatSetIndexLookupCalcs) == "table" then
					c.skillMinionSkillStatSetIndexLookupCalcs = copy_nested_map(g.skillMinionSkillStatSetIndexLookupCalcs)
				end
			end
			gl[i] = c
		end
	end
	out.gemList = gl
	return out
end

local function clone_cmods(list)
	if type(list) ~= "table" then return nil end
	local out = {}
	for i = 1, #list do
		out[i] = { title = list[i].title, enabled = list[i].enabled, text = list[i].text }
	end
	return out
end

local function sync_slots(itab, snap)
	local aset, j_chg = itab.activeItemSet, false
	for sn, sl in pairs(itab.slots or {}) do
		local w = snap.slotSel[sn]
		if w ~= nil and sl.selItemId ~= w then
			sl.selItemId = w
			if sl.nodeId ~= nil then j_chg = true end
		elseif w == nil then
			sl.selItemId = 0
		end
		sl.active = snap.slotAct[sn]
	end
	if type(aset) == "table" then
		for sn, ss in pairs(aset) do
			if type(ss) == "table" and snap.setEntries[sn] == nil then aset[sn] = nil end
		end
		for sn, saved_ss in pairs(snap.setEntries) do
			local ss = aset[sn]
			if type(ss) ~= "table" then
				aset[sn] = shallow_copy(saved_ss)
			else
				replace_tbl(ss, saved_ss)
			end
		end
	end
	return j_chg
end

local function restore_items(b, snap)
	local itab = b.itemsTab
	if type(itab) ~= "table" then return false, false, false end
	local aset = itab.activeItemSet or {}
	local dirty, tbl_dirty, j_dirty = false, false, false

	for id in pairs(itab.items) do
		if snap.itemsRef[id] == nil then dirty, tbl_dirty = true, true; break end
	end
	if not tbl_dirty then
		for id, orig in pairs(snap.itemsRef) do
			local cur_sock = type(orig) == "table" and (orig.itemSocketCount or 0) or 0
			local cur_runes = (type(orig) == "table" and type(orig.runes) == "table") and #orig.runes or 0
			if itab.items[id] ~= orig
				or (type(orig) == "table" and orig.raw ~= snap.itemRaw[id])
				or cur_sock ~= (snap.itemSockCnt and snap.itemSockCnt[id] or cur_sock)
				or cur_runes ~= (snap.itemRunesCnt and snap.itemRunesCnt[id] or cur_runes) then
				dirty, tbl_dirty = true, true
				if snap.jewelIds[id] then j_dirty = true end
				break
			end
		end
	end
	if not dirty and not tables_eq(itab.itemOrderList, snap.itemOrderList) then
		dirty, tbl_dirty = true, true
	end
	for sn, sl in pairs(itab.slots or {}) do
		local ss = aset[sn]
		local saved_ss = snap.setEntries[sn]
		if sl.selItemId ~= snap.slotSel[sn] or sl.active ~= snap.slotAct[sn]
			or (type(ss) == "table" and (saved_ss == nil or not tables_eq(ss, saved_ss))) then
			dirty = true
			if sl.nodeId ~= nil then j_dirty = true end
		end
	end
	for sn in pairs(snap.slotSel) do
		if itab.slots[sn] == nil then dirty, j_dirty = true, true; break end
	end
	if not dirty then
		for sn, saved_ss in pairs(snap.setEntries) do
			local ss = aset[sn]
			if type(ss) ~= "table" or not tables_eq(ss, saved_ss) then dirty = true; break end
		end
	end
	if not dirty then
		for sn, ss in pairs(aset) do
			if type(ss) == "table" and snap.setEntries[sn] == nil then dirty = true; break end
		end
	end
	if SP.restore_jewel_limits(snap) then dirty, j_dirty = true, true end
	if not dirty then return false, false, false end

	for id in pairs(itab.items) do
		if snap.itemsRef[id] == nil then itab.items[id] = nil end
	end
	for id, orig in pairs(snap.itemsRef) do
		local cur_sock = type(orig) == "table" and (orig.itemSocketCount or 0) or 0
		local cur_runes = (type(orig) == "table" and type(orig.runes) == "table") and #orig.runes or 0
		local mutated_in_place = type(orig) == "table" and (
			orig.raw ~= snap.itemRaw[id]
			or cur_sock ~= (snap.itemSockCnt and snap.itemSockCnt[id] or cur_sock)
			or cur_runes ~= (snap.itemRunesCnt and snap.itemRunesCnt[id] or cur_runes)
		)
		if mutated_in_place and type(snap.itemRaw[id]) == "string" then
			local rb = H.make_obj("Item", snap.itemRaw[id])
			rb.id = id; rb:BuildModList()
			itab.items[id], snap.itemsRef[id] = rb, rb
			if snap.jewelIds[id] then j_dirty = true end
		elseif itab.items[id] ~= orig then
			itab.items[id] = orig
		end
	end
	SP.restore_jewel_limits(snap)
	replace_arr(itab.itemOrderList, snap.itemOrderList)
	sync_slots(itab, snap)
	return true, j_dirty, tbl_dirty
end

local function skills_differ(b, snap)
	local st = b.skillsTab
	if b.mainSocketGroup ~= snap.mainSG then return true end
	if (b.calcsTab and b.calcsTab.input and b.calcsTab.input.skill_number) ~= snap.calcsSkillNum then return true end
	local cur = st.socketGroupList or {}
	if #cur ~= #snap.groups then return true end
	for gi = 1, #snap.groups do
		local sg, ssg = cur[gi], snap.groups[gi]
		if sg.set1 ~= ssg.set1 or sg.set2 ~= ssg.set2 or sg.set3 ~= ssg.set3 or sg.forcedBoth ~= ssg.forcedBoth then return true end
		if not prims_eq(sg, ssg) then return true end
		local cgl, sgl = sg.gemList or {}, ssg.gemList or {}
		if #cgl ~= #sgl then return true end
		for ji = 1, #sgl do
			local cg, sg_saved = cgl[ji], sgl[ji]
			if not prims_eq(cg, sg_saved)
				or not opt_tables_eq(cg.statSet, sg_saved.statSet)
				or not opt_tables_eq(cg.statSetCalcs, sg_saved.statSetCalcs)
				or not opt_nested_maps_eq(cg.skillMinionSkillStatSetIndexLookup, sg_saved.skillMinionSkillStatSetIndexLookup)
				or not opt_nested_maps_eq(cg.skillMinionSkillStatSetIndexLookupCalcs, sg_saved.skillMinionSkillStatSetIndexLookupCalcs) then
				return true
			end
		end
	end
	return false
end

local function restore_skills(b, snap)
	local st = b.skillsTab
	if type(st) ~= "table" or not skills_differ(b, snap) then return false end
	local list = st.socketGroupList
	for i = 1, #snap.groups do list[i] = copy_sg(snap.groups[i]) end
	while #list > #snap.groups do t_remove(list) end
	if st.skillSets and st.activeSkillSetId and st.skillSets[st.activeSkillSetId] then
		st.skillSets[st.activeSkillSetId].socketGroupList = list
	end
	-- Invalidate PoE2 0.5.5+ #2498 per-skill weapon-set validity cache & weaponSetEnvs
	if type(st.weaponSetValidityCache) == "table" then st.weaponSetValidityCache = {} end
	b.mainSocketGroup = snap.mainSG
	if b.calcsTab and b.calcsTab.input then b.calcsTab.input.skill_number = snap.calcsSkillNum end
	if b.calcsTab and type(b.calcsTab.mainEnv) == "table" then
		b.calcsTab.mainEnv.weaponSetEnvs = nil
	end
	if type(st.ReconcileSocketGroupWeaponSets) == "function" then
		pcall(st.ReconcileSocketGroupWeaponSets, st)
	end
	if type(st.UpdateSocketGroups) == "function" then
		st:UpdateSocketGroups()
	elseif type(st.ProcessSocketGroup) == "function" then
		for i = 1, #list do st:ProcessSocketGroup(list[i]) end
	end
	return true
end

local function cmods_differ(cur, saved)
	if cur == saved then return false end
	if type(cur) ~= "table" or type(saved) ~= "table" or #cur ~= #saved then return true end
	for i = 1, #saved do
		if cur[i].title ~= saved[i].title or cur[i].enabled ~= saved[i].enabled or cur[i].text ~= saved[i].text then
			return true
		end
	end
	return false
end

local function restore_config(b, snap)
	local ct = b.configTab
	if type(ct) ~= "table" then return false end
	local cs = ct.configSets and ct.activeConfigSetId and ct.configSets[ct.activeConfigSetId]
	local ci = (cs and cs.input) or ct.input
	if tables_eq(ci, snap.cfgIn) and not cmods_differ(cs and cs.customModsList, snap.cmods) then return false end
	replace_tbl(ci, snap.cfgIn)
	if ct.input and ct.input ~= ci then replace_tbl(ct.input, snap.cfgIn) end
	if cs then cs.customModsList = clone_cmods(snap.cmods) end
	if type(ct.UpdateControls) == "function" then ct:UpdateControls() end
	if type(ct.BuildModList) == "function" then ct:BuildModList() end
	return true
end

local function set_sig(b)
	local tt, it, st, ct = b.treeTab or {}, b.itemsTab or {}, b.skillsTab or {}, b.configTab or {}
	return table.concat({
		tostring(tt.activeSpec), #(tt.specList or {}),
		tostring(it.activeItemSetId), #(it.itemSetOrderList or {}),
		tostring(st.activeSkillSetId), #(st.skillSetOrderList or {}),
		tostring(ct.activeConfigSetId), #(ct.configSetOrderList or {}),
	}, ",")
end

local function forget(sid)
	local snap = snapshots[sid]
	if snap then
		release_undo_suppression(sid, snap.undoHeldTabs)
		snapshots[sid] = nil
	end
	for i = #snap_order, 1, -1 do if snap_order[i] == sid then t_remove(snap_order, i) end end
end

local function prune_stale_builds(cur_build)
	for i = #snap_order, 1, -1 do
		local sid = snap_order[i]
		local snap = snapshots[sid]
		if snap and snap.build ~= cur_build then forget(sid) end
	end
end

local function remember(sid, snap)
	local existing = snapshots[sid]
	if existing and existing ~= snap then forget(sid) end
	snapshots[sid] = snap
	for i = #snap_order, 1, -1 do if snap_order[i] == sid then t_remove(snap_order, i) end end
	t_insert(snap_order, sid)
	while #snap_order > MAX_SNAPS do forget(snap_order[1]) end
end

local function rpc_cow_snapshot(params)
	local b = get_build()
	prune_stale_builds(b)
	local sp, it, st, ct = b.spec, b.itemsTab, b.skillsTab, b.configTab
	local cs = ct.configSets and ct.activeConfigSetId and ct.configSets[ct.activeConfigSetId]
	local sl_s, sl_a, st_entries, j_ids, i_ref, i_raw, i_sc, i_rc, grps = {}, {}, {}, {}, {}, {}, {}, {}, {}
	for sn, sl in pairs(it.slots or {}) do
		sl_s[sn], sl_a[sn] = sl.selItemId, sl.active
		if sl.nodeId ~= nil and sl.selItemId and sl.selItemId ~= 0 then j_ids[sl.selItemId] = true end
	end
	for sn, ss in pairs(it.activeItemSet or {}) do
		if type(ss) == "table" then st_entries[sn] = shallow_copy(ss) end
	end
	for id, o in pairs(it.items or {}) do
		i_ref[id], i_raw[id] = o, type(o) == "table" and o.raw or nil
		i_sc[id] = type(o) == "table" and (o.itemSocketCount or 0) or 0
		i_rc[id] = (type(o) == "table" and type(o.runes) == "table") and #o.runes or 0
	end
	for gi, sg in ipairs(st.socketGroupList or {}) do grps[gi] = copy_sg(sg) end
	local raw_iso = type(params) == "table" and params.isolateDerivedStats or nil
	local iso_keys = normalize_stat_keys(raw_iso, raw_iso == nil and DC.DEFAULT_DERIVED_STATS or nil)
	local iso_vals, iso_pres = capture_derived_values(b, iso_keys)
	local shields = get_shields()
	local shield_state = (shields and type(shields.snapshot_cow_state) == "function")
		and shields.snapshot_cow_state() or nil
	next_seq = next_seq + 1
	local sid = "cow_" .. next_seq
	local held_tabs = acquire_undo_suppression(sid, b)
	local ok_cap, snap_or_err = pcall(function()
		local snap = {
			build = b, treeTabRef = b.treeTab, specRef = sp, itemsTabRef = it, skillsTabRef = st, configTabRef = ct,
			sets = set_sig(b), charLvl = b.characterLevel, charLvlAuto = b.characterLevelAutoMode,
			mainSG = b.mainSocketGroup, calcsSkillNum = b.calcsTab and b.calcsTab.input and b.calcsTab.input.skill_number,
			slotSel = sl_s, slotAct = sl_a, setEntries = st_entries,
			weaponSetSnap = WS.capture_active_weapon_set(it.activeItemSet, it),
			jewelIds = j_ids, jewelLim = SP.capture_jewel_limits(it.items), itemsRef = i_ref, itemRaw = i_raw, itemSockCnt = i_sc, itemRunesCnt = i_rc,
			itemOrderList = copy_array(it.itemOrderList),
			groups = grps, cfgIn = shallow_copy((cs and cs.input) or ct.input),
			cmods = clone_cmods(cs and cs.customModsList),
			isolatedDerivedKeys = iso_keys,
			isolatedDerivedBaseline = iso_vals,
			isolatedDerivedPresent = iso_pres,
			modFlags = capture_mod_flags(b),
			shieldState = shield_state,
			undoHeldTabs = held_tabs,
		}
		SP.capture_spec_into(snap, sp, j_ids)
		return snap
	end)
	if not ok_cap then
		release_undo_suppression(sid, held_tabs)
		error(snap_or_err, 0)
	end
	remember(sid, snap_or_err)
	return { snapId = sid, isolatedDerivedStats = iso_keys }
end

local function req_sid(p, fn)
	local sid = type(p) == "table" and p.snapId or nil
	if type(sid) ~= "string" or sid == "" then error(fn .. " requires non-empty snapId", 0) end
	return sid
end

local function rpc_cow_restore(params)
	params = type(params) == "table" and params or {}
	local sid = req_sid(params, "cow_restore")
	local snap = snapshots[sid] or error("Unknown cow snapshot: " .. sid, 0)
	local b = get_build()
	local stale = (b ~= snap.build or b.treeTab ~= snap.treeTabRef or b.itemsTab ~= snap.itemsTabRef
		or b.skillsTab ~= snap.skillsTabRef or b.configTab ~= snap.configTabRef) and "the build was replaced"
		or (set_sig(b) ~= snap.sets and "the active tree, item, skill or config set changed")
	if stale then forget(sid); error("Stale cow snapshot " .. sid .. ": " .. stale .. " since it was taken", 0) end

	local ok_res, res_or_err = pcall(function()
		local sc_d = b.characterLevel ~= snap.charLvl or b.characterLevelAutoMode ~= snap.charLvlAuto
		if sc_d then
			b.characterLevel, b.characterLevelAutoMode = snap.charLvl, snap.charLvlAuto
			local cl = b.controls and b.controls.characterLevel
			if cl and type(cl.SetText) == "function" then cl:SetText(tostring(snap.charLvl)) end
		end
		local it_d, j_d, tb_d = restore_items(b, snap)
		local aset = b.itemsTab and b.itemsTab.activeItemSet
		local sw_d = WS.restore_active_weapon_set(aset, snap.weaponSetSnap)
		local sp_d = SP.restore_spec(b, snap, j_d)
		local it = b.itemsTab
		if (it_d or tb_d or j_d or sp_d or sw_d) and type(it) == "table" then
			if type(it.PopulateSlots) == "function" then it:PopulateSlots() end
			sync_slots(it, snap)
			if type(it.UpdateSockets) == "function" then it:UpdateSockets() end
		end
		local sk_d, cf_d = restore_skills(b, snap), restore_config(b, snap)
		if sw_d and not sk_d and type(b.skillsTab) == "table" then
			if type(b.skillsTab.weaponSetValidityCache) == "table" then b.skillsTab.weaponSetValidityCache = {} end
			if type(b.skillsTab.ReconcileSocketGroupWeaponSets) == "function" then
				pcall(b.skillsTab.ReconcileSocketGroupWeaponSets, b.skillsTab)
			end
		end
		if sc_d and not cf_d and b.configTab and type(b.configTab.BuildModList) == "function" then
			b.configTab:BuildModList()
		end
		local iso_keys = snap.isolatedDerivedKeys or {}
		local req_clear = normalize_stat_keys(params.clearDerivedStats)
		local clear_keys = merge_stat_keys(iso_keys, req_clear)
		local drv_d = (#iso_keys > 0) and derived_values_differ(b, iso_keys, snap.isolatedDerivedBaseline or {}, snap.isolatedDerivedPresent or {})
		local extra_clear = #clear_keys > #iso_keys
		if (drv_d or extra_clear) and not sp_d and b.spec and type(b.spec.BuildAllDependsAndPaths) == "function" then
			b.spec:BuildAllDependsAndPaths()
		end
		if sc_d or sw_d or it_d or sp_d or sk_d or cf_d or drv_d or extra_clear then
			wipe_derived_stat_caches(b, clear_keys)
			b.buildFlag = true
			if params.rebuild ~= false then H.frame() end
		end
		local shields = get_shields()
		if snap.shieldState ~= nil and shields and type(shields.restore_cow_state) == "function" then
			shields.restore_cow_state(snap.shieldState)
		end
		restore_mod_flags(b, snap.modFlags)
		return { ok = true, clearedDerivedStats = clear_keys }
	end)
	if params.drop == true or not ok_res then
		forget(sid)
	else
		remember(sid, snap)
	end
	if not ok_res then error(res_or_err, 0) end
	return res_or_err
end

local function rpc_cow_drop(params)
	forget(req_sid(params, "cow_drop"))
	return { ok = true }
end

local function rpc_clear_derived_cache(params)
	return DC.clear_derived_cache(get_build(), params)
end

local function norm_lf(s)
	return (tostring(s or ""):gsub("\r\n", "\n"):gsub("\r", "\n"))
end

local function trim_str(s)
	return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

local function extract_target_cmods(params)
	if type(params) ~= "table" then return "" end
	if type(params.text) == "string" then
		return norm_lf(params.text)
	end
	if type(params.list) == "table" then
		local parts = {}
		for i = 1, #params.list do
			local it = params.list[i]
			if type(it) == "table" and it.enabled ~= false and type(it.text) == "string" and it.text ~= "" then
				parts[#parts + 1] = norm_lf(it.text)
			end
		end
		return table.concat(parts, "\n")
	end
	return ""
end

local function read_current_cmods(ct, cs)
	if type(cs) == "table" and type(cs.customModsList) == "table" then
		local parts = {}
		for i = 1, #cs.customModsList do
			local it = cs.customModsList[i]
			if type(it) == "table" and it.enabled ~= false and type(it.text) == "string" and it.text ~= "" then
				parts[#parts + 1] = norm_lf(it.text)
			end
		end
		if #parts > 0 then return table.concat(parts, "\n") end
	end
	return (type(cs) == "table" and type(cs.input) == "table" and type(cs.input.customMods) == "string" and cs.input.customMods)
		or (type(ct.input) == "table" and type(ct.input.customMods) == "string" and ct.input.customMods)
		or ""
end

local function rpc_set_custom_mods(params)
	local b = get_build()
	local ct = b and b.configTab
	if type(ct) ~= "table" then error("configTab unavailable", 0) end
	local cs = ct.configSets and ct.activeConfigSetId and ct.configSets[ct.activeConfigSetId]
	local target = extract_target_cmods(params)
	local uses_block_list = type(ct.customModsBlockControls) == "table" or (type(cs) == "table" and type(cs.customModsList) == "table")
	local cur_raw = read_current_cmods(ct, cs)
	if trim_str(norm_lf(cur_raw)) == trim_str(target) then
		return { ok = true, changed = false, noOp = true, customMods = target }
	end
	if uses_block_list and type(cs) == "table" then
		cs.customModsList = { { title = "Default", enabled = true, text = target } }
		if type(cs.input) == "table" then cs.input.customMods = nil end
		if type(ct.input) == "table" then ct.input.customMods = nil end
	else
		if type(cs) == "table" and type(cs.input) == "table" then
			cs.input.customMods = target
		end
		if type(ct.input) == "table" then
			ct.input.customMods = target
		end
		if type(cs) == "table" then
			cs.customModsList = nil
		end
	end
	if type(ct.UpdateControls) == "function" then ct:UpdateControls() end
	if type(ct.BuildModList) == "function" then ct:BuildModList() end
	if b.calcsTab and type(b.calcsTab.mainEnv) == "table" then b.calcsTab.mainEnv.weaponSetEnvs = nil end
	if type(wipeGlobalCache) == "function" then wipeGlobalCache() end
	b.buildFlag = true
	H.frame()
	return { ok = true, changed = true, noOp = false, customMods = target }
end

M.rpc_handlers = {
	cow_snapshot = rpc_cow_snapshot,
	cow_restore = rpc_cow_restore,
	cow_drop = rpc_cow_drop,
	clear_derived_cache = rpc_clear_derived_cache,
	set_custom_mods = rpc_set_custom_mods,
	set_gem = SP.rpc_set_gem,
	set_skill_weapon_set = SP.rpc_set_skill_weapon_set,
	set_weapon_swap = SP.rpc_set_weapon_swap,
	set_weapon_set = SP.rpc_set_weapon_swap,
	set_alloc_mode = SP.rpc_set_alloc_mode,
	get_weapon_set_state = SP.rpc_get_weapon_set_state,
}

return M
