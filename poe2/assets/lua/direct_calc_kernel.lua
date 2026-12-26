-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Direct Main-Pass Calculation RPC (`direct_calc`).
-- Runs `Modules.Calcs.buildOutput(build, "MAIN")` directly without UI sidebar / CALCS rebuild
-- overhead while preserving exact `get_stats` scalar flattening, `statSet.skillFlags`,
-- `finalModList` rollback safety, and `Build.lua` points parity.
local H = require("pob_host")
local M = {}

local function get_shields()
	local loaded = package.loaded.poe2_shields
	if type(loaded) == "table" then return loaded end
	local ok, mod = pcall(require, "poe2_shields")
	if ok and type(mod) == "table" then return mod end
	return nil
end

local function is_scalar(v)
	local t = type(v)
	return t == "number" or t == "string" or t == "boolean"
end

local function scalar_out(v)
	if type(v) == "number" and (v ~= v or v == math.huge or v == -math.huge) then
		return tostring(v)
	end
	return v
end

local function extract_raw_skill_flags(env)
	local ms = type(env) == "table" and type(env.player) == "table" and type(env.player.mainSkill) == "table"
		and env.player.mainSkill or nil
	if type(ms) ~= "table" then return nil end
	local ae = type(ms.activeEffect) == "table" and ms.activeEffect or nil
	if type(ae) == "table" and type(ae.statSet) == "table" and type(ae.statSet.skillFlags) == "table" then
		return ae.statSet.skillFlags
	end
	if type(ms.skillFlags) == "table" then
		return ms.skillFlags
	end
	return nil
end

local function attach_cooldown_stats(stats, env)
	if type(stats) ~= "table" or type(env) ~= "table" or type(env.player) ~= "table" then return 0 end
	local ms = env.player.mainSkill
	local sml = (type(ms) == "table" and ms.skillModList) or env.player.modDB
	if type(sml) ~= "table" then return 0 end
	local scfg = type(ms) == "table" and ms.skillCfg or nil
	local added = 0
	local has_cd = stats.Cooldown ~= nil
	if stats.CooldownRecoveryMod == nil and type(calcLib) == "table" and type(calcLib.mod) == "function" then
		local ok_m, cdr_mod = pcall(calcLib.mod, sml, scfg, "CooldownRecovery")
		if ok_m and type(cdr_mod) == "number" and cdr_mod == cdr_mod and cdr_mod >= 0 and cdr_mod ~= math.huge then
			if has_cd or math.abs(cdr_mod - 1) > 1e-6 then
				stats.CooldownRecoveryMod = cdr_mod
				added = added + 1
			end
		end
	end
	if stats.CooldownOverride == nil and type(sml.Override) == "function" then
		local ok_ov, cd_ov = pcall(sml.Override, sml, scfg, "CooldownRecovery")
		if ok_ov and type(cd_ov) == "number" and cd_ov == cd_ov and cd_ov > 0 and cd_ov ~= math.huge then
			stats.CooldownOverride = cd_ov
			added = added + 1
		end
	end
	if type(sml.Sum) == "function" then
		if stats.CooldownRecoveryFromTemporalis == nil then
			local ok_tmp, cd_tmp = pcall(sml.Sum, sml, "BASE", scfg, "CooldownRecoveryFromTemporalis")
			if ok_tmp and type(cd_tmp) == "number" and cd_tmp == cd_tmp and cd_tmp ~= 0 and cd_tmp ~= math.huge and cd_tmp ~= -math.huge then
				stats.CooldownRecoveryFromTemporalis = cd_tmp
				added = added + 1
			end
		end
		if stats.CooldownAddedBase == nil then
			local ok_add, cd_add = pcall(sml.Sum, sml, "BASE", scfg, "CooldownRecovery")
			if ok_add and type(cd_add) == "number" and cd_add == cd_add and cd_add ~= 0 and cd_add ~= math.huge and cd_add ~= -math.huge then
				stats.CooldownAddedBase = cd_add
				added = added + 1
			end
		end
	end
	return added
end

local function rpc_get_stats(params, bridge_dispatcher)
	local res = bridge_dispatcher("get_stats", params)
	if type(res) == "table" and type(res.stats) == "table" then
		local b = H.get_build({ rebuild = false, optional = true })
		local env = b and b.calcsTab and b.calcsTab.mainEnv
		local added = attach_cooldown_stats(res.stats, env)
		if added > 0 and type(res.count) == "number" then
			res.count = res.count + added
		end
	end
	return res
end

local function rpc_direct_calc(_params)
	-- When `buildFlag` is dirty, run a frame first so `EstimatePlayerProgress()` and `outputRevision` stay synced.
	local b = H.get_build({ rebuild = true })
	local ct = b.calcsTab
	local calcs_mod = (type(ct) == "table" and ct.calcs) or require("Modules.Calcs")
	if type(calcs_mod) ~= "table" or type(calcs_mod.buildOutput) ~= "function" then
		error("Modules.Calcs.buildOutput unavailable", 0)
	end
	if type(wipeGlobalCache) == "function" then wipeGlobalCache() end
	local spec = b.spec
	local saved_nodes, saved_prev, n_saved = {}, {}, 0
	if type(spec) == "table" and type(spec.nodes) == "table" then
		for _, node in pairs(spec.nodes) do
			if type(node) == "table" then
				n_saved = n_saved + 1
				saved_nodes[n_saved] = node
				saved_prev[n_saved] = node.finalModList
				node.finalModList = node.modList
			end
		end
	end
	local shields = get_shields()
	if shields and type(shields.ensure_hooks) == "function" then shields.ensure_hooks() end
	if shields and type(shields.reset_main_output_shield) == "function" then
		shields.reset_main_output_shield()
	end
	local ok, env_or_err = xpcall(function()
		return calcs_mod.buildOutput(b, "MAIN")
	end, debug.traceback)
	if not ok then
		for i = 1, n_saved do
			saved_nodes[i].finalModList = saved_prev[i]
		end
		if type(wipeGlobalCache) == "function" then wipeGlobalCache() end
		if shields and type(shields.record_main_output_fault) == "function" then
			shields.record_main_output_fault(ct, "direct_calc buildOutput failed: " .. tostring(env_or_err))
		end
		error("direct_calc buildOutput failed: " .. tostring(env_or_err), 0)
	end
	local env = env_or_err
	local has_output = type(env) == "table" and type(env.player) == "table" and type(env.player.output) == "table"
	if not has_output and shields and type(shields.record_main_output_fault) == "function" then
		shields.record_main_output_fault(ct, "direct_calc completed with mainOutput == nil (#2529)")
	end
	local main_out = has_output and env.player.output or {}
	local stats, n = H.json_obj({}), 0
	for k, v in pairs(main_out) do
		if type(k) == "string" then
			if is_scalar(v) then
				stats[k] = scalar_out(v)
				n = n + 1
			elseif type(v) == "table" then
				for ck, cv in pairs(v) do
					if type(ck) == "string" and is_scalar(cv) then
						stats[k .. ck] = scalar_out(cv)
						n = n + 1
					end
				end
			end
		end
	end
	n = n + attach_cooldown_stats(stats, env)
	local skill_flags = H.json_obj({})
	local raw_flags = extract_raw_skill_flags(env)
	if type(raw_flags) == "table" then
		for k, v in pairs(raw_flags) do
			if type(k) == "string" and is_scalar(v) then skill_flags[k] = scalar_out(v) end
		end
	end
	local used, asc_used, sec_asc_used, sockets, ws1, ws2, ws3 = 0, 0, 0, 0, 0, 0, 0
	if type(spec) == "table" and type(spec.CountAllocNodes) == "function" then
		local raw_used, au, sau, sk, u1, u2, u3 = spec:CountAllocNodes()
		ws1, ws2, ws3 = tonumber(u1) or 0, tonumber(u2) or 0, tonumber(u3) or 0
		local ws_shared = (ws1 + ws2 + ws3) - math.max(ws1, ws2, ws3)
		used = (tonumber(raw_used) or 0) - ws_shared
		asc_used, sec_asc_used, sockets = tonumber(au) or 0, tonumber(sau) or 0, tonumber(sk) or 0
	end
	local pts = {
		used = used, ascUsed = asc_used, secondaryAscUsed = sec_asc_used, sockets = sockets,
		weaponSet1Used = ws1, weaponSet2Used = ws2,
	}
	if ws3 > 0 then pts.weaponSet3Used = ws3 end
	return {
		stats = stats,
		count = n,
		skillFlags = skill_flags,
		points = pts,
		outputRevision = b.outputRevision,
	}
end

M.rpc_handlers = {
	direct_calc = rpc_direct_calc,
	get_stats = rpc_get_stats,
}

return M
