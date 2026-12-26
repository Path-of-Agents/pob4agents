-- SPDX-License-Identifier: GPL-3.0-only
-- Zero-residue batch passive path CoW evaluator for PoE2 using PoB2's GetMiscCalculator().
-- Mounted in headless_runner.lua (`eval_node_paths` RPC, caps.evalNodePaths = true).
-- Preserves dual weapon-set allocMode (0 | 1 | 2), proxy jewel extraModLines, and active
-- PoE2 compatibility shields (including #2619 Time-Lost overlap and 1.0 tree overlay).

local calcs = require("Modules.Calcs")
local H = require("pob_host")
local U = require("tree_unlock_constraint")
local function load_sibling(mod_name)
	local ok, mod = pcall(require, mod_name)
	if ok and type(mod) == "table" then return mod end
	local src = (debug.getinfo(1, "S") or {}).source or ""
	local dir = (_G.__POB_LUA_DIR or src:gsub("\\", "/"):match("^@?(.*)/[^/]+$") or "."):gsub("\\", "/")
	return dofile(dir .. "/" .. mod_name .. ".lua")
end
local NBE = load_sibling("notable_batch_eval")
local json_obj, now_ms, get_build = H.json_obj, H.now_ms, H.get_build

local M = {}

local RESIST_ELEMS = { "Fire", "Cold", "Lightning", "Chaos" }

local STAT_KEYS = {
	"FullDPS",
	"CombinedDPS",
	"TotalDPS",
	"TotalDotDPS",
	"TotalEHP",
	"Life",
	"LifeUnreserved",
	"LifeUnreservedPercent",
	"EnergyShield",
	"Armour",
	"Evasion",
	"EvadeChance",
	"DeflectChance",
	"DeflectEffect",
	"EffectiveBlockChance",
	"BlockChance",
	"Spirit",
	"SpiritUnreserved",
	"SpiritUnreservedPercent",
	"Mana",
	"ManaUnreserved",
	"ManaUnreservedPercent",
	"ManaCost",
	"LifeCost",
	"NetLifeRegen",
	"NetManaRegen",
	"NetEnergyShieldRegen",
	"LifeRegenRecovery",
	"ManaRegenRecovery",
	"EnergyShieldRegenRecovery",
	"ManaRecoup",
	"sharedMindOverMatter",
	"PhysicalMindOverMatter",
	"FireMindOverMatter",
	"ColdMindOverMatter",
	"LightningMindOverMatter",
	"ChaosMindOverMatter",
	"Str",
	"Dex",
	"Int",
	"ReqStr",
	"ReqDex",
	"ReqInt",
	"FireResist",
	"ColdResist",
	"LightningResist",
	"ChaosResist",
	"FireResistTotal",
	"ColdResistTotal",
	"LightningResistTotal",
	"ChaosResistTotal",
	"FireResistMax",
	"ColdResistMax",
	"LightningResistMax",
	"ChaosResistMax",
	"FireResistOverCap",
	"ColdResistOverCap",
	"LightningResistOverCap",
	"ChaosResistOverCap",
	"PhysicalMaximumHitTaken",
	"FireMaximumHitTaken",
	"ColdMaximumHitTaken",
	"LightningMaximumHitTaken",
	"ChaosMaximumHitTaken",
	"HitChance",
	"Speed",
}

local function finite_num(v)
	if type(v) ~= "number" then
		return nil
	end
	if v ~= v or v == math.huge or v == -math.huge then
		return nil
	end
	return v
end

local function extract_stats(out)
	local res = json_obj({})
	if type(out) ~= "table" then
		return res
	end
	for _, k in ipairs(STAT_KEYS) do
		local v = finite_num(out[k])
		if v ~= nil then
			res[k] = v
		end
	end
	-- CalcDefence.lua sets output[elem.."Resist"] (final) and output["Missing"..elem.."Resist"] (max - final),
	-- while not always populating output[elem.."ResistMax"]. Derive exact cap when absent.
	for _, elem in ipairs(RESIST_ELEMS) do
		local max_k = elem .. "ResistMax"
		if res[max_k] == nil then
			local final_v = finite_num(out[elem .. "Resist"])
			local miss_v = finite_num(out["Missing" .. elem .. "Resist"])
			if final_v ~= nil and miss_v ~= nil then
				res[max_k] = final_v + miss_v
			end
		end
	end
	return res
end

local function compute_deltas(base_stats, cand_stats)
	local deltas = json_obj({})
	local seen = {}
	for k, bv in pairs(base_stats) do
		seen[k] = true
		local cv = cand_stats[k]
		if type(cv) == "number" and type(bv) == "number" then
			deltas[k] = cv - bv
		end
	end
	for k, cv in pairs(cand_stats) do
		if not seen[k] and type(cv) == "number" then
			deltas[k] = cv
		end
	end
	return deltas
end

local function clone_node_for_eval(nd, alloc_mode)
	local cp = {}
	for k, v in pairs(nd) do
		cp[k] = v
	end
	local mt = getmetatable(nd)
	if mt ~= nil then
		setmetatable(cp, mt)
	end
	cp.id = nd.id
	cp.allocMode = alloc_mode
	-- Clone modList (deep-copy individual mods via CopyList) so CalcSetup's WeaponSet
	-- conditional mutations and grantedSkills resets never touch spec.nodes[nid] or tree.nodes[nid].
	if type(nd.modList) == "table" and type(new) == "function" then
		local ml = new("ModList")
		if type(ml.CopyList) == "function" then
			ml:CopyList(nd.modList)
			cp.modList = ml
		end
	end
	if type(nd.keystoneMod) == "table" and type(copyTable) == "function" then
		cp.keystoneMod = copyTable(nd.keystoneMod)
	end
	return cp
end

local function build_proxy_mod_node(spec, idx, mod_lines, alloc_mode)
	-- Use type = "ProxyJewel" so CalcSetup.lua:193 loads node.modList directly while skipping
	-- Keystone (185), Time-Lost (204), Titan Hulking Form SmallPassiveSkillEffect (317),
	-- Notable scaling (324), and Mastery/Notable counters (783/796).
	local proxy_node = {
		id = 995000 + idx,
		type = "ProxyJewel",
		name = "ProxyBenchmark_" .. tostring(idx),
		allocMode = alloc_mode or 0,
		sd = {},
	}
	for _, line in ipairs(mod_lines) do
		if type(line) == "string" and line ~= "" then
			proxy_node.sd[#proxy_node.sd + 1] = line
		end
	end
	if #proxy_node.sd == 0 then
		return nil, {}
	end
	spec.tree:ProcessStats(proxy_node)
	local unparsed = {}
	if type(proxy_node.mods) == "table" then
		for i, line in ipairs(proxy_node.sd) do
			local m = proxy_node.mods[i]
			if type(m) ~= "table" or m.list == nil or (type(m.extra) == "string" and m.extra ~= "") then
				unparsed[#unparsed + 1] = line
			end
		end
	elseif proxy_node.unknown then
		for _, line in ipairs(proxy_node.sd) do
			unparsed[#unparsed + 1] = line
		end
	end
	return proxy_node, unparsed
end

local function normalize_alloc_mode(raw_mode)
	if raw_mode == nil then
		return nil, nil
	end
	local n = tonumber(raw_mode)
	if n == 0 or n == 1 or n == 2 or n == 3 then
		return n, nil
	end
	return nil, "invalid allocMode (expected 0, 1, 2, or 3): " .. tostring(raw_mode)
end

local function resolve_candidate_override(spec, mode, node_ids, extra_mod_lines, alloc_mode, idx)
	local add_nodes = nil
	local remove_nodes = nil
	local count = 0
	local unparsed_extra = {}
	local seen_ids = {}
	local batch_add_set = nil
	if mode == "add" then
		batch_add_set = {}
		for _, raw_id in ipairs(node_ids) do
			local nid = tonumber(raw_id)
			if nid and spec.nodes and spec.nodes[nid] then
				batch_add_set[nid] = true
			end
		end
	end

	for _, raw_id in ipairs(node_ids) do
		local nid = tonumber(raw_id)
		if nid and not seen_ids[nid] then
			seen_ids[nid] = true
			local nd = spec.nodes and spec.nodes[nid]
			if not nd then
				return nil, "unknown nodeId: " .. tostring(nid), 0, unparsed_extra
			end
			count = count + 1
			if mode == "remove" then
				local alloc_nd = spec.allocNodes and spec.allocNodes[nid]
				if alloc_nd then
					remove_nodes = remove_nodes or {}
					remove_nodes[alloc_nd] = true
				end
			else
				local cur_alloc = spec.allocNodes and spec.allocNodes[nid]
				if not cur_alloc then
					local unlocked, lock_info = U.is_node_unlocked(spec, nd, batch_add_set)
					if not unlocked then
						return nil, U.format_lock_reason(spec, nd, lock_info), count, unparsed_extra
					end
				end
				local target_mode = alloc_mode ~= nil and alloc_mode or (nd.allocMode or 0)
				if cur_alloc then
					if alloc_mode ~= nil and (cur_alloc.allocMode or 0) ~= target_mode then
						remove_nodes = remove_nodes or {}
						remove_nodes[cur_alloc] = true
						add_nodes = add_nodes or {}
						add_nodes[clone_node_for_eval(nd, target_mode)] = true
					end
				else
					add_nodes = add_nodes or {}
					add_nodes[clone_node_for_eval(nd, target_mode)] = true
				end
			end
		end
	end

	if mode == "add" and type(extra_mod_lines) == "table" and #extra_mod_lines > 0 then
		local p_node, unparsed = build_proxy_mod_node(spec, idx or 1, extra_mod_lines, alloc_mode or 0)
		unparsed_extra = unparsed
		if p_node then
			add_nodes = add_nodes or {}
			add_nodes[p_node] = true
		end
	end

	local ov = {}
	if add_nodes then
		ov.addNodes = add_nodes
	end
	if remove_nodes then
		ov.removeNodes = remove_nodes
	end
	return ov, nil, count, unparsed_extra
end

local function handle_eval_node_paths(params)
	params = type(params) == "table" and params or {}
	local build = get_build()
	local spec = build and build.spec
	local calcs_tab = build and build.calcsTab
	if not spec or not calcs_tab then
		error("eval_node_paths requires an active build with spec and calcsTab", 0)
	end

	local candidates = params.candidates
	if type(candidates) ~= "table" then
		error("eval_node_paths requires candidates array", 0)
	end

	-- Keep active PoE2 compatibility shields (including #2619 Time-Lost overlap) hooked.
	local shields = package.loaded.poe2_shields
	if type(shields) == "table" and type(shields.ensure_hooks) == "function" then
		shields.ensure_hooks()
	end

	local t0 = now_ms()
	local calc_func, calc_base
	if type(calcs_tab.GetMiscCalculator) == "function" then
		calc_func, calc_base = calcs_tab:GetMiscCalculator()
	end
	if type(calc_func) ~= "function" then
		calc_func, calc_base = calcs.getMiscCalculator(build)
	end
	calc_base = calc_base or {}

	local use_full_dps
	if params.useFullDPS ~= nil then
		use_full_dps = params.useFullDPS == true
	else
		use_full_dps = ((calc_base and calc_base.FullDPS) or 0) > 0
	end

	local base_stats = extract_stats(calc_base)
	local results = {}

	for idx, cand in ipairs(candidates) do
		local c_tbl = type(cand) == "table" and cand or {}
		local c_key = tostring(c_tbl.key or ("cand_" .. tostring(idx)))
		local mode = tostring(c_tbl.mode or "remove"):lower()
		local alloc_mode, mode_err = normalize_alloc_mode(c_tbl.allocMode)
		if mode ~= "add" and mode ~= "remove" then
			results[#results + 1] = {
				key = c_key,
				mode = mode,
				nodeCount = 0,
				error = "invalid mode (expected 'add' or 'remove')",
			}
		elseif mode_err then
			results[#results + 1] = {
				key = c_key,
				mode = mode,
				nodeCount = 0,
				error = mode_err,
			}
		else
			local node_ids = type(c_tbl.nodeIds) == "table" and c_tbl.nodeIds or {}
			local extra_mods = type(c_tbl.extraModLines) == "table" and c_tbl.extraModLines or nil
			local ov, ov_err, n_cnt, unparsed_extra =
				resolve_candidate_override(spec, mode, node_ids, extra_mods, alloc_mode, idx)
			if ov_err then
				results[#results + 1] = {
					key = c_key,
					mode = mode,
					nodeCount = n_cnt,
					error = ov_err,
				}
			else
				local ok, out_or_err = pcall(function()
					if not ov.addNodes and not ov.removeNodes then
						return calc_base
					end
					return calc_func(ov, use_full_dps)
				end)
				if not ok then
					results[#results + 1] = {
						key = c_key,
						mode = mode,
						nodeCount = n_cnt,
						error = tostring(out_or_err),
					}
				else
					local cand_stats = extract_stats(out_or_err)
					local row = {
						key = c_key,
						mode = mode,
						nodeCount = n_cnt,
						outputStats = cand_stats,
						deltas = compute_deltas(base_stats, cand_stats),
					}
					if #unparsed_extra > 0 then
						row.unparsedExtraModLines = unparsed_extra
					end
					results[#results + 1] = row
				end
			end
		end
	end

	return {
		useFullDPS = use_full_dps,
		baseStats = base_stats,
		results = results,
		evaluatedCount = #results,
		elapsedMs = math.max(0, now_ms() - t0),
	}
end

M.STAT_KEYS = STAT_KEYS
M.handle_eval_node_paths = handle_eval_node_paths
M.handle_eval_unallocated_notables = NBE.handle_eval_unallocated_notables
M.rpc_handlers = {
	eval_node_paths = handle_eval_node_paths,
	eval_unallocated_notables = NBE.handle_eval_unallocated_notables,
}

return M
