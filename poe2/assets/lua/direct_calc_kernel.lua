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
}

return M
