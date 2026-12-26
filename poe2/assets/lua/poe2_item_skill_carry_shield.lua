-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Item-Granted Skill Carry Shield:
-- Preserves socketed supports, includeInFullDPS, groupCount/count, mainActiveSkill,
-- statSet, set1..3, and socketGroupList index when add_item / equip_item replaces an
-- item whose new `Item:<id>:<name>` source would otherwise cause PoB2 to destroy and
-- recreate the item-granted socket group. Reports structured `droppedGrantedSkills`
-- and recalibrates `mainSocketGroup` by object reference when a skill is no longer granted.
local H = require("pob_host")
local M = {}

local GROUP_META_FIELDS = {
	"label", "enabled", "includeInFullDPS", "groupCount",
	"mainActiveSkill", "mainActiveSkillCalcs",
}
local ACTIVE_GEM_META_FIELDS = {
	"count", "statSet", "statSetCalcs",
	"skillPart", "skillPartCalcs",
	"skillStageCount", "skillStageCountCalcs",
	"skillMineCount", "skillMineCountCalcs",
	"skillMinion", "skillMinionCalcs",
	"skillMinionItemSet", "skillMinionItemSetCalcs",
	"skillMinionSkill", "skillMinionSkillCalcs",
	"skillMinionSkillStatSetIndexLookup",
}
local SKIP_CLONE_KEYS = {
	grantedEffect = true, gemData = true, displayEffect = true,
	supportEffect = true, sourceItem = true, sourceNode = true,
	displaySkillList = true, displaySkillListCalcs = true,
}

local function clone_plain(val, depth)
	if type(val) ~= "table" then return val end
	local d = (depth or 0) + 1
	if d > 8 then return nil end
	local out = {}
	for k, v in pairs(val) do
		if not SKIP_CLONE_KEYS[k] and type(v) ~= "function" and type(v) ~= "userdata" then
			out[k] = clone_plain(v, d)
		end
	end
	return out
end

local function gem_display_name(gem)
	if type(gem) ~= "table" then return "" end
	if type(gem.nameSpec) == "string" and gem.nameSpec ~= "" then return gem.nameSpec end
	if type(gem.gemData) == "table" and type(gem.gemData.name) == "string" and gem.gemData.name ~= "" then
		return gem.gemData.name
	end
	if type(gem.grantedEffect) == "table" and type(gem.grantedEffect.name) == "string" and gem.grantedEffect.name ~= "" then
		return gem.grantedEffect.name
	end
	return tostring(gem.skillId or gem.gemId or "")
end

local function is_item_granted_group(sg)
	if type(sg) ~= "table" then return false end
	if type(sg.source) ~= "string" or not sg.source:match("^Item:%d+:") then return false end
	if type(sg.gemList) ~= "table" or type(sg.gemList[1]) ~= "table" then return false end
	return type(sg.gemList[1].skillId) == "string" and sg.gemList[1].skillId ~= ""
end

local function group_has_support(grp, sup)
	local s_gid = sup.gemId
	local s_sid = sup.skillId
	local s_nm = type(sup.nameSpec) == "string" and sup.nameSpec:lower() or ""
	for i = 2, #(grp.gemList or {}) do
		local g = grp.gemList[i]
		if type(g) == "table" then
			if s_gid and g.gemId == s_gid then return true end
			if s_sid and g.skillId == s_sid then return true end
			if s_nm ~= "" and type(g.nameSpec) == "string" and g.nameSpec:lower() == s_nm then return true end
		end
	end
	return false
end

local function find_group_index(list, target)
	for i, sg in ipairs(list) do
		if sg == target then return i end
	end
	return nil
end

local function clear_removed_cache(skills_tab, source, slot, skill_id)
	local sets = skills_tab and skills_tab.skillSets
	local active_id = skills_tab and skills_tab.activeSkillSetId
	local removed = sets and active_id and sets[active_id] and sets[active_id].removedSocketGroupList
	if type(removed) ~= "table" then return end
	local key = tostring(source or "") .. "\0" .. tostring(slot or "") .. "\0" .. tostring(skill_id or "")
	removed[key] = nil
end

function M.snapshot_item_groups(build)
	local st = build and build.skillsTab
	local list = st and st.socketGroupList
	if type(list) ~= "table" then return nil end
	local orig_main_idx = tonumber(build.mainSocketGroup) or 1
	local orig_calcs_idx = build.calcsTab and build.calcsTab.input and tonumber(build.calcsTab.input.skill_number) or nil
	local snap = {
		origMainIdx = orig_main_idx,
		origMainRef = list[orig_main_idx],
		origCalcsIdx = orig_calcs_idx,
		origCalcsRef = orig_calcs_idx and list[orig_calcs_idx] or nil,
		origDisplayRef = st.displayGroup,
		origPresent = {},
		itemGroups = {},
	}
	for gi, sg in ipairs(list) do
		snap.origPresent[sg] = true
		if is_item_granted_group(sg) then
			local active = sg.gemList[1]
			local gmeta, ameta, supports, sup_names = {}, {}, {}, {}
			for _, f in ipairs(GROUP_META_FIELDS) do gmeta[f] = sg[f] end
			gmeta.set1, gmeta.set2, gmeta.set3 = sg.set1, sg.set2, sg.set3
			for _, f in ipairs(ACTIVE_GEM_META_FIELDS) do
				if active[f] ~= nil then ameta[f] = clone_plain(active[f], 0) end
			end
			for i = 2, #sg.gemList do
				local g = sg.gemList[i]
				if type(g) == "table" then
					supports[#supports + 1] = clone_plain(g, 0)
					sup_names[#sup_names + 1] = gem_display_name(g)
				end
			end
			snap.itemGroups[#snap.itemGroups + 1] = {
				ref = sg,
				origIndex = gi,
				source = sg.source,
				slot = sg.slot,
				skillId = active.skillId,
				skillName = gem_display_name(active),
				groupMeta = gmeta,
				activeMeta = ameta,
				supports = supports,
				supportNames = sup_names,
			}
		end
	end
	return snap
end

function M.reconcile_after_commit(build, snap)
	local st = build and build.skillsTab
	local list = st and st.socketGroupList
	if type(list) ~= "table" or type(snap) ~= "table" or #snap.itemGroups == 0 then
		return nil, nil, false
	end
	local after_present = {}
	for _, sg in ipairs(list) do after_present[sg] = true end
	local removed_snaps = {}
	for _, entry in ipairs(snap.itemGroups) do
		if not after_present[entry.ref] then
			removed_snaps[#removed_snaps + 1] = entry
		end
	end
	if #removed_snaps == 0 then return nil, nil, false end

	local matched_cands, remapped_ref = {}, {}
	local carried, dropped, carried_refs = {}, {}, {}
	local mutated = false
	local has_ws_lock_fn = type(st.IsSocketGroupWeaponSetLocked) == "function"

	for _, entry in ipairs(removed_snaps) do
		local cand = nil
		for _, sg in ipairs(list) do
			if not matched_cands[sg] and is_item_granted_group(sg)
				and (not snap.origPresent[sg] or sg.source ~= entry.source)
				and sg.slot == entry.slot
				and sg.gemList[1].skillId == entry.skillId then
				cand = sg
				break
			end
		end
		if cand then
			matched_cands[cand] = true
			remapped_ref[entry.ref] = cand
			for _, f in ipairs(GROUP_META_FIELDS) do
				if entry.groupMeta[f] ~= nil then cand[f] = entry.groupMeta[f] end
			end
			if not (has_ws_lock_fn and st:IsSocketGroupWeaponSetLocked(cand)) then
				if entry.groupMeta.set1 ~= nil then cand.set1 = entry.groupMeta.set1 end
				if entry.groupMeta.set2 ~= nil then cand.set2 = entry.groupMeta.set2 end
				if entry.groupMeta.set3 ~= nil then cand.set3 = entry.groupMeta.set3 end
			end
			local active = cand.gemList[1]
			for _, f in ipairs(ACTIVE_GEM_META_FIELDS) do
				if entry.activeMeta[f] ~= nil then active[f] = clone_plain(entry.activeMeta[f], 0) end
			end
			local attached_names = {}
			if not cand.noSupports then
				for idx, sup in ipairs(entry.supports) do
					if not group_has_support(cand, sup) then
						cand.gemList[#cand.gemList + 1] = clone_plain(sup, 0)
						attached_names[#attached_names + 1] = entry.supportNames[idx] or gem_display_name(sup)
					end
				end
			end
			local cur_idx = find_group_index(list, cand)
			local target_idx = math.max(1, math.min(entry.origIndex, #list))
			if cur_idx and cur_idx ~= target_idx then
				table.remove(list, cur_idx)
				table.insert(list, target_idx, cand)
			end
			if type(st.ProcessSocketGroup) == "function" then
				st:ProcessSocketGroup(cand)
			end
			clear_removed_cache(st, entry.source, entry.slot, entry.skillId)
			mutated = true
			local rec = {
				slot = cand.slot,
				skillId = entry.skillId,
				skillName = entry.skillName,
				oldSource = entry.source,
				newSource = cand.source,
				groupIndex = find_group_index(list, cand) or target_idx,
				supportCount = #attached_names,
				supports = attached_names,
				preservedIncludeInFullDPS = cand.includeInFullDPS == true,
			}
			carried[#carried + 1] = rec
			carried_refs[#carried_refs + 1] = { rec = rec, ref = cand }
		else
			dropped[#dropped + 1] = {
				slot = entry.slot,
				skillId = entry.skillId,
				skillName = entry.skillName,
				oldSource = entry.source,
				oldGroupIndex = entry.origIndex,
				lostSupports = entry.supportNames,
				wasMainSocketGroup = (entry.ref == snap.origMainRef),
				wasIncludeInFullDPS = (entry.groupMeta.includeInFullDPS == true),
			}
		end
	end

	local ref_to_idx = {}
	for gi, sg in ipairs(list) do ref_to_idx[sg] = gi end
	for _, pair in ipairs(carried_refs) do
		if ref_to_idx[pair.ref] then pair.rec.groupIndex = ref_to_idx[pair.ref] end
	end

	local main_target = snap.origMainRef and (remapped_ref[snap.origMainRef] or snap.origMainRef) or nil
	local next_main_idx = main_target and ref_to_idx[main_target] or nil
	if not next_main_idx then
		next_main_idx = math.max(1, math.min(snap.origMainIdx or 1, math.max(1, #list)))
	end
	if build.mainSocketGroup ~= next_main_idx then
		build.mainSocketGroup = next_main_idx
		mutated = true
	end

	if build.calcsTab and type(build.calcsTab.input) == "table" and snap.origCalcsIdx ~= nil then
		local calcs_target = snap.origCalcsRef and (remapped_ref[snap.origCalcsRef] or snap.origCalcsRef) or nil
		local next_calcs_idx = calcs_target and ref_to_idx[calcs_target]
			or math.max(1, math.min(snap.origCalcsIdx, math.max(1, #list)))
		if build.calcsTab.input.skill_number ~= next_calcs_idx then
			build.calcsTab.input.skill_number = next_calcs_idx
			mutated = true
		end
	end

	if snap.origDisplayRef and remapped_ref[snap.origDisplayRef] then
		st.displayGroup = remapped_ref[snap.origDisplayRef]
	end

	return carried, dropped, mutated
end

local function wrap_item_rpc(method)
	return function(params, bridge_dispatcher)
		local build = H.get_build({ rebuild = false, optional = true })
		local snap = (type(build) == "table") and M.snapshot_item_groups(build) or nil
		local res = bridge_dispatcher(method, params)
		if snap and type(build) == "table" then
			local carried, dropped, mutated = M.reconcile_after_commit(build, snap)
			if mutated then
				if build.skillsTab and type(build.skillsTab.AddUndoState) == "function" then
					pcall(build.skillsTab.AddUndoState, build.skillsTab)
				end
				build.modFlag = true
				build.buildFlag = true
				H.frame()
				if type(res) == "table" and build.outputRevision ~= nil then
					res.rev = build.outputRevision
				end
			end
			if type(res) == "table" then
				if carried and #carried > 0 then res.carriedGrantedSkills = carried end
				if dropped and #dropped > 0 then res.droppedGrantedSkills = dropped end
			end
		end
		return res
	end
end

local WEAPON_SLOT_PAIRS = {
	["Weapon 1"] = { main = "Weapon 1", off = "Weapon 2", hand = 1 },
	["Weapon 2"] = { main = "Weapon 1", off = "Weapon 2", hand = 2 },
	["Weapon 1 Swap"] = { main = "Weapon 1 Swap", off = "Weapon 2 Swap", hand = 1 },
	["Weapon 2 Swap"] = { main = "Weapon 1 Swap", off = "Weapon 2 Swap", hand = 2 },
	["Weapon 1 Set 3"] = { main = "Weapon 1 Set 3", off = "Weapon 2 Set 3", hand = 1 },
	["Weapon 2 Set 3"] = { main = "Weapon 1 Set 3", off = "Weapon 2 Set 3", hand = 2 },
}

local function is_slot_granted_group(sg)
	if type(sg) ~= "table" then return false end
	if type(sg.source) ~= "string" then return false end
	if sg.source ~= "Default Attack" and not sg.source:match("^Item:%d+:") then return false end
	if type(sg.gemList) ~= "table" or type(sg.gemList[1]) ~= "table" then return false end
	return type(sg.gemList[1].skillId) == "string" and sg.gemList[1].skillId ~= ""
end

local function collect_candidate_grants(build, slot_name, rep_item)
	local cand_grants = {}
	if type(rep_item) ~= "table" then return cand_grants end
	if type(rep_item.grantedSkills) == "table" then
		for _, gs in ipairs(rep_item.grantedSkills) do
			if type(gs) == "table" and type(gs.skillId) == "string" and gs.skillId ~= "" then
				cand_grants[gs.skillId] = gs
			end
		end
	end
	local pair = WEAPON_SLOT_PAIRS[slot_name]
	if pair and type(itemLib) == "table" and type(itemLib.getDefaultSkills) == "function" then
		local itab = build and build.itemsTab
		local slots = itab and itab.slots
		local items = itab and itab.items
		local function get_equipped(sn)
			local sl = slots and slots[sn]
			return (sl and sl.selItemId and items) and items[sl.selItemId] or nil
		end
		local cand_main = (pair.hand == 1) and rep_item or get_equipped(pair.main)
		local cand_off = (pair.hand == 2) and rep_item or get_equipped(pair.off)
		if pair.hand == 1 and cand_off ~= nil and type(rep_item.base) == "table" then
			local w = rep_item.base.weapon
			if type(w) == "table" and w.TwoHanded then
				cand_off = nil
			end
		end
		local ok_ds, main_skills, off_skills = pcall(itemLib.getDefaultSkills, cand_main, cand_off)
		if ok_ds then
			local list = (pair.hand == 1) and main_skills or off_skills
			for _, gd in ipairs(type(list) == "table" and list or {}) do
				if type(gd) == "table" and type(gd.grantedEffectId) == "string" and gd.grantedEffectId ~= "" then
					if cand_grants[gd.grantedEffectId] == nil then
						cand_grants[gd.grantedEffectId] = {
							skillId = gd.grantedEffectId,
							isDefaultAttack = true,
						}
					end
				end
			end
		end
	end
	return cand_grants
end

-- Temporarily carry item-granted skill levels/supports or disable dropped skills during
-- CALCULATOR-mode `trade_eval_items` / `rank_uniques_slot` passes, with strict unconditional restoration.
function M.eval_with_item_skill_carry(build, slot_name, rep_item, eval_fn)
	local st = build and build.skillsTab
	local list = st and st.socketGroupList
	if type(list) ~= "table" or type(slot_name) ~= "string" or slot_name == "" then
		local ok_c, out = pcall(eval_fn)
		return ok_c, out, nil, nil
	end
	local slot_groups = {}
	for _, sg in ipairs(list) do
		if is_slot_granted_group(sg) and sg.slot == slot_name then
			slot_groups[#slot_groups + 1] = sg
		end
	end
	if #slot_groups == 0 then
		local ok_c, out = pcall(eval_fn)
		return ok_c, out, nil, nil
	end

	local cand_grants = collect_candidate_grants(build, slot_name, rep_item)

	local main_sg = list[tonumber(build.mainSocketGroup) or 1]
	local main_sg_dropped = false
	local saved, carried, dropped = {}, {}, {}
	for _, sg in ipairs(slot_groups) do
		local g1 = sg.gemList[1]
		local sid = g1.skillId
		local sup_names = {}
		for i = 2, #sg.gemList do
			if type(sg.gemList[i]) == "table" then
				sup_names[#sup_names + 1] = gem_display_name(sg.gemList[i])
			end
		end
		saved[#saved + 1] = {
			sg = sg,
			enabled = sg.enabled,
			sourceItem = sg.sourceItem,
			g1 = g1,
			g1Enabled = g1.enabled,
			level = g1.level,
			sourceLevel = g1.sourceLevel,
			reqLevel = g1.reqLevel,
			reqStr = g1.reqStr,
			reqDex = g1.reqDex,
			reqInt = g1.reqInt,
		}
		local match_gs = cand_grants[sid]
		if match_gs ~= nil then
			local new_lvl = tonumber(match_gs.level) or g1.sourceLevel or g1.level
			if sg.source ~= "Default Attack" then
				sg.sourceItem = rep_item
			end
			if new_lvl ~= nil and match_gs.level ~= nil then
				g1.sourceLevel = new_lvl
				g1.level = new_lvl
			end
			carried[#carried + 1] = {
				slot = slot_name,
				skillId = sid,
				skillName = gem_display_name(g1),
				oldLevel = saved[#saved].sourceLevel or saved[#saved].level,
				newLevel = new_lvl,
				supportCount = #sup_names,
				supports = sup_names,
				preservedIncludeInFullDPS = sg.includeInFullDPS == true,
			}
		else
			-- Disable BOTH socketGroup and active gem: CalcSetup.lua enters mainSocketGroup even when
			-- sg.enabled == false, checking gemInstance.enabled inside the loop.
			sg.enabled = false
			g1.enabled = false
			if sg == main_sg then main_sg_dropped = true end
			dropped[#dropped + 1] = {
				slot = slot_name,
				skillId = sid,
				skillName = gem_display_name(g1),
				lostSupports = sup_names,
				wasIncludeInFullDPS = sg.includeInFullDPS == true,
			}
		end
	end

	local has_other_full_dps_group = false
	if main_sg_dropped then
		for _, sg in ipairs(list) do
			if sg.enabled ~= false and sg.includeInFullDPS == true and type(sg.gemList) == "table" then
				for _, g in ipairs(sg.gemList) do
					if type(g) == "table" and g.enabled ~= false then
						has_other_full_dps_group = true
						break
					end
				end
				if has_other_full_dps_group then break end
			end
		end
	end

	local ok_c, out = pcall(eval_fn)
	for _, s in ipairs(saved) do
		s.sg.enabled = s.enabled
		s.sg.sourceItem = s.sourceItem
		s.g1.enabled = s.g1Enabled
		s.g1.level = s.level
		s.g1.sourceLevel = s.sourceLevel
		s.g1.reqLevel = s.reqLevel
		s.g1.reqStr = s.reqStr
		s.g1.reqDex = s.reqDex
		s.g1.reqInt = s.reqInt
	end
	if ok_c and main_sg_dropped and type(out) == "table" then
		-- Prevent CalcSetup.lua's synthetic Default Attack fallback from fabricating main-skill DPS
		-- after the player's item-granted main skill was lost. Synthetic MeleeUnarmedPlayer has
		-- socketGroup == nil and never enters calcFullDPS, so preserve FullDPS when other enabled
		-- includeInFullDPS skill groups remain.
		if not has_other_full_dps_group then
			out.FullDPS = 0
			out.FullDotDPS = 0
		end
		out.CombinedDPS = 0
		out.TotalDPS = 0
		out.AverageDamage = 0
		out.TotalDotDPS = 0
		out.WithBleedDPS = 0
		out.WithIgniteDPS = 0
		out.WithPoisonDPS = 0
	end
	return ok_c, out, (#carried > 0 and carried or nil), (#dropped > 0 and dropped or nil)
end

M.rpc_handlers = {
	add_item = wrap_item_rpc("add_item"),
	equip_item = wrap_item_rpc("equip_item"),
}

return M
