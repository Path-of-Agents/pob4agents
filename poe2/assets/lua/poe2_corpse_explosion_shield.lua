-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 #2737 self-retiring shield for Frozen Spite and Bone Shrapnel Full DPS crashes:
--   In upstream PoB2 dev commits prior to c5f803d8959c (including dcfa74d121b8):
--   1. TriggeredSupportFrozenSpiteIceFragmentPlayer mapped the old stat key
--      `support_frozen_spite_%_enemy_maximum_life_dealt_as_cold_damage` instead of
--      `ice_fragments_%_enemy_maximum_life_dealt_as_secondary_cold_damage`, leaving
--      `skillData.corpseExplosionLifeMultiplier == nil` while `explodeCorpse == true`.
--   2. TriggeredBoneShrapnelPlayer kept `explodeCorpse = true` in baseMods after its corpse-life
--      stat was removed, crashing Full DPS calculation in CalcOffence.lua.
--   Once upstream ships the fixed skill tables (c5f803d8959c / 63297b17c6e2+), this shield
--   detects the clean tables and retires automatically with zero mutations.
local M = {}

local FROZEN_SPITE_ID = "TriggeredSupportFrozenSpiteIceFragmentPlayer"
local FROZEN_OLD_STAT = "support_frozen_spite_%_enemy_maximum_life_dealt_as_cold_damage"
local FROZEN_NEW_STAT = "ice_fragments_%_enemy_maximum_life_dealt_as_secondary_cold_damage"

local BONE_SHRAPNEL_ID = "TriggeredBoneShrapnelPlayer"
local BONE_OLD_STAT = "support_bone_shrapnel_physical_damage_equal_to_%_monster_life"

local function is_truthy_env(name)
	local raw = type(os) == "table" and type(os.getenv) == "function" and os.getenv(name) or nil
	if type(raw) ~= "string" then return false end
	local v = raw:gsub("^%s+", ""):gsub("%s+$", ""):lower()
	return v == "1" or v == "true" or v == "yes" or v == "on"
end

local function is_corpse_explosion_mod(mod)
	if type(mod) ~= "table" then return false end
	if mod.name ~= "SkillData" then return false end
	local val = mod.value
	if type(val) ~= "table" then return false end
	return val.key == "explodeCorpse" or val.key == "corpseExplosionDamageType"
end

local function resolve_skills_table(host)
	if type(data) == "table" and type(data.skills) == "table" then
		return data.skills
	end
	if type(host) == "table" and type(host.get_build) == "function" then
		local b = host.get_build({ rebuild = false, optional = true })
		if type(b) == "table" and type(b.data) == "table" and type(b.data.skills) == "table" then
			return b.data.skills
		end
	end
	return nil
end

function M.create(host)
	local st = {
		installed = false,
		upstreamFixed = false,
		bypassReason = nil,
		frozenSpitePatched = false,
		boneShrapnelPatched = false,
	}

	local function patch_frozen_spite(skills)
		local sk = skills[FROZEN_SPITE_ID]
		local ss = type(sk) == "table" and type(sk.statSets) == "table" and sk.statSets[1] or nil
		local sm = type(ss) == "table" and type(ss.statMap) == "table" and ss.statMap or nil
		if not sm then return false, false end
		if sm[FROZEN_NEW_STAT] ~= nil then
			return false, true
		end
		if sm[FROZEN_OLD_STAT] ~= nil then
			sm[FROZEN_NEW_STAT] = sm[FROZEN_OLD_STAT]
			sm[FROZEN_OLD_STAT] = nil
			return true, false
		end
		return false, true
	end

	local function patch_bone_shrapnel(skills)
		local sk = skills[BONE_SHRAPNEL_ID]
		local ss = type(sk) == "table" and type(sk.statSets) == "table" and sk.statSets[1] or nil
		if type(ss) ~= "table" then return false, false end
		local sm = type(ss.statMap) == "table" and ss.statMap or nil
		local bm = type(ss.baseMods) == "table" and ss.baseMods or nil
		local has_old_stat = sm ~= nil and sm[BONE_OLD_STAT] ~= nil
		local has_explode = false
		if bm then
			for i = 1, #bm do
				if is_corpse_explosion_mod(bm[i]) then
					has_explode = true
					break
				end
			end
		end
		if not has_old_stat and not has_explode then
			return false, true
		end
		if has_old_stat then
			sm[BONE_OLD_STAT] = nil
		end
		if has_explode and bm then
			local kept = {}
			for i = 1, #bm do
				if not is_corpse_explosion_mod(bm[i]) then
					kept[#kept + 1] = bm[i]
				end
			end
			ss.baseMods = kept
		end
		return true, false
	end

	local function ensure_hooks()
		if is_truthy_env("POB2_DISABLE_CORPSE_EXPLOSION_SHIELD") then
			st.installed = false
			st.upstreamFixed = false
			st.bypassReason = "env_disabled"
			return false
		end
		local skills = resolve_skills_table(host)
		if type(skills) ~= "table" then
			return false
		end
		if st.installed or st.upstreamFixed then
			return st.installed
		end
		local fs_patched, fs_clean = patch_frozen_spite(skills)
		local bs_patched, bs_clean = patch_bone_shrapnel(skills)
		if fs_patched then st.frozenSpitePatched = true end
		if bs_patched then st.boneShrapnelPatched = true end
		if fs_patched or bs_patched then
			st.installed = true
			st.upstreamFixed = false
			st.bypassReason = nil
			return true
		end
		if fs_clean and bs_clean then
			st.installed = false
			st.upstreamFixed = true
			st.bypassReason = "upstream_fixed"
			return false
		end
		return false
	end

	local function get_diagnostics()
		return {
			installed = st.installed == true,
			upstreamFixed = st.upstreamFixed == true,
			bypassReason = st.bypassReason,
			frozenSpitePatched = st.frozenSpitePatched == true,
			boneShrapnelPatched = st.boneShrapnelPatched == true,
		}
	end

	return {
		ensure_hooks = ensure_hooks,
		get_diagnostics = get_diagnostics,
	}
end

return M
