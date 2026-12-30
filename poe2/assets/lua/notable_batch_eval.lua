-- SPDX-License-Identifier: GPL-3.0-only
-- Lossless single-pass unallocated Notable/Keystone batch evaluator for PoE2 (`eval_unallocated_notables`).
-- Loaded by `tree_eval_kernel.lua`. Guards `PassiveSpec:BuildAllDependsAndPaths` (isolated granted notables
-- never alter passive tree connectivity), mutes per-skill `ConPrintf` spam during hot loops, wraps evaluation
-- in `H.with_batch_gc`, deduplicates identical-effect nodes via exact `powerCacheKey`, and uses an isolated
-- `CALCULATOR` `fastEnv` / `skipEHP` / `fullDPSOnly` channel with 100% mathematical equivalence.

local calcs = require("Modules.Calcs")
local H = require("pob_host")
local U = require("tree_unlock_constraint")
local now_ms, get_build = H.now_ms, H.get_build

local M = {}

local FAST_ENV_MIN_BATCH = 40
local NECROMANTIC_TALISMAN_NODE_ID = 39935

local function noop() end

local function tr_zh(s)
	if type(s) ~= "string" or s == "" or type(PobToolsTranslateDisplay) ~= "function" then
		return nil
	end
	local zh = PobToolsTranslateDisplay(s)
	return (type(zh) == "string" and zh ~= "" and zh ~= s) and zh or nil
end

local function finite_num(v)
	if type(v) ~= "number" then
		return nil
	end
	if v ~= v or v == math.huge or v == -math.huge then
		return nil
	end
	return v
end

local function safe_delta(next_val, base_val)
	if next_val == base_val then
		return 0
	end
	local d = next_val - base_val
	if d ~= d or d == math.huge or d == -math.huge then
		return 0
	end
	return d
end

local function safe_pct(delta, base_val)
	if type(base_val) ~= "number" or base_val <= 1e-9 then
		return 0
	end
	local p = (delta / base_val) * 100
	if p ~= p or p == math.huge or p == -math.huge then
		return 0
	end
	return p
end

local function read_primary_dps(out, use_full_dps)
	if type(out) ~= "table" then
		return 0
	end
	if use_full_dps then
		local full = finite_num(out.FullDPS)
		if full ~= nil then
			return full
		end
	end
	return finite_num(out.CombinedDPS) or finite_num(out.TotalDPS) or 0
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
	-- Protect node.grantedSkills from CalcSetup.lua:311 in-place wipeTable(node.grantedSkills).
	if type(nd.grantedSkills) == "table" then
		if type(copyTable) == "function" then
			cp.grantedSkills = copyTable(nd.grantedSkills)
		else
			local gs = {}
			for i = 1, #nd.grantedSkills do
				gs[i] = nd.grantedSkills[i]
			end
			cp.grantedSkills = gs
		end
	end
	return cp
end

-- Wrap the hot batch loop with:
--  1. `H.with_batch_gc` incremental GC control (zero full stop-the-world GC)
--  2. Temporary `spec.BuildAllDependsAndPaths` no-op shadow (isolated granted-notable eval
--     does not mutate passive tree topology; restored unconditionally via xpcall)
--  3. Temporary `_G.ConPrintf` mute (prevents CalcPerform's per-skill stderr flush spam)
--  4. Per-reuse `fastEnv` hygiene on `calcs_mod.initEnv` (resets `talismanModList`/`theIronMass`/
--     `weaponModList1` to nil and `explodeSources`/`itemWarnings` to `{}` whenever `initEnv`
--     rebuilds items/mods, i.e., `spec_env.accelerate` does not skip `everything` or
--     `requirementsItems`, because upstream `wipeEnv` leaves truthy `{}` for
--     `talismanModList` and never clears `explodeSources`, while `calcFullDPS` same-weapon-set
--     skill transitions pass `accelerate.everything = true` to intentionally preserve them).
local function with_isolated_batch_guards(spec, calcs_mod, fn)
	if type(calcs_mod) == "function" and fn == nil then
		fn = calcs_mod
		calcs_mod = nil
	end
	local orig_badap_raw = type(spec) == "table" and rawget(spec, "BuildAllDependsAndPaths") or nil
	local has_badap = type(spec) == "table" and type(spec.BuildAllDependsAndPaths) == "function"
	local orig_con = _G.ConPrintf
	local muted_con = type(orig_con) == "function"
	local orig_init_env_raw = type(calcs_mod) == "table" and rawget(calcs_mod, "initEnv") or nil
	local init_env_fn = type(calcs_mod) == "table" and type(calcs_mod.initEnv) == "function"
		and calcs_mod.initEnv or nil

	if has_badap then
		rawset(spec, "BuildAllDependsAndPaths", noop)
	end
	if muted_con then
		_G.ConPrintf = noop
	end
	if init_env_fn ~= nil then
		rawset(calcs_mod, "initEnv", function(b, mode, ov, spec_env)
			if type(spec_env) == "table" and type(spec_env.env) == "table" then
				local accel = type(spec_env.accelerate) == "table" and spec_env.accelerate or nil
				if not (accel and (accel.everything or accel.requirementsItems)) then
					local fe = spec_env.env
					fe.talismanModList = nil
					fe.theIronMass = nil
					fe.weaponModList1 = nil
					fe.explodeSources = {}
					fe.itemWarnings = {}
				end
			end
			return init_env_fn(b, mode, ov, spec_env)
		end)
	end

	local result = nil
	local ok, err = xpcall(function()
		result = H.with_batch_gc(fn)
	end, function(e)
		return e
	end)

	if init_env_fn ~= nil then
		rawset(calcs_mod, "initEnv", orig_init_env_raw)
	end
	if muted_con then
		_G.ConPrintf = orig_con
	end
	if has_badap then
		rawset(spec, "BuildAllDependsAndPaths", orig_badap_raw)
	end

	if not ok then
		error(err, 0)
	end
	return result
end

-- Exact effect cache key matching PoB2 CalcsTab:PowerBuilder's `powerCacheKey`, plus
-- conservative exclusions for node-identity/special-hook passives.
local function make_node_cache_key(node, radius_jewels)
	if type(node) ~= "table" or node.id == NECROMANTIC_TALISMAN_NODE_ID then
		return nil
	end
	if type(node.grantedSkills) == "table" and #node.grantedSkills > 0 then
		return nil
	end
	if type(node.keystoneMod) == "table" then
		return nil
	end
	local mk = node.modKey
	if type(mk) ~= "string" or mk == "" then
		return nil
	end
	local key = mk
		.. "|" .. tostring(node.type or "")
		.. (node.isAttribute and "|attr" or "")
		.. (node.applyToArmour and "|arm" or "")
		.. (type(node.ascendancyName) == "string" and ("|" .. node.ascendancyName) or "")
	for idx = 1, #radius_jewels do
		local rad = radius_jewels[idx]
		if type(rad) == "table" and type(rad.nodes) == "table" and rad.nodes[node.id] then
			key = key .. "|" .. tostring(idx)
		end
	end
	return key
end

local function can_use_node_cache(build, replace_slot)
	if replace_slot == nil then
		return true
	end
	local slots = build and build.itemsTab and build.itemsTab.slots
	local slot = type(slots) == "table" and slots[replace_slot] or nil
	return not (type(slot) == "table" and slot.nodeId ~= nil)
end

local function collect_unallocated_notable_ids(spec, granted, opts)
	local ids = {}
	local skipped_locked = 0
	local seen = {}
	local alloc_nodes = spec.allocNodes or {}

	local tree_nodes = spec.tree and type(spec.tree.nodes) == "table" and spec.tree.nodes or nil

	local function resolve_node_recipe(nid, node)
		if type(node.recipe) == "table" and #node.recipe > 0 then
			return node.recipe
		end
		local orig = tree_nodes and tree_nodes[nid]
		if type(orig) == "table" and type(orig.recipe) == "table" and #orig.recipe > 0 then
			return orig.recipe
		end
		return nil
	end

	local function consider_node(nid, node)
		if type(nid) ~= "number" or seen[nid] or type(node) ~= "table" then
			return
		end
		seen[nid] = true
		if type(node.ascendancyName) == "string" and node.ascendancyName ~= "" then
			return
		end
		local ntype = node.type
		if ntype ~= "Notable" and not (opts.include_keystones and ntype == "Keystone") then
			return
		end
		if opts.anointable_only and resolve_node_recipe(nid, node) == nil then
			return
		end
		if node.alloc or alloc_nodes[nid] ~= nil or (not opts.has_replace_item and granted[nid]) then
			return
		end
		local unlocked = U.is_node_unlocked(spec, node)
		if not unlocked then
			skipped_locked = skipped_locked + 1
			return
		end
		ids[#ids + 1] = nid
	end

	if type(opts.node_ids) == "table" and #opts.node_ids > 0 then
		for _, raw_id in ipairs(opts.node_ids) do
			local nid = tonumber(raw_id)
			if nid then
				consider_node(math.floor(nid), spec.nodes[math.floor(nid)])
			end
		end
	else
		for nid, node in pairs(spec.nodes or {}) do
			consider_node(nid, node)
		end
	end

	table.sort(ids)
	return ids, skipped_locked
end

local function resolve_batch_calculator(build, calcs_tab, calc_func, want_isolated_fast)
	if not want_isolated_fast then
		return calc_func, false
	end
	local calcs_mod = (type(calcs_tab.calcs) == "table" and calcs_tab.calcs) or calcs
	if type(calcs_mod) == "table" and type(calcs_mod.getMiscCalculator) == "function" then
		local ok_iso, iso_fn = pcall(calcs_mod.getMiscCalculator, build)
		if ok_iso and type(iso_fn) == "function" then
			return iso_fn, true
		end
	end
	return calc_func, false
end

local function eval_single_notable(batch_fn, fallback_fn, ov, use_full_dps, fast_opts)
	if fast_opts ~= nil then
		local ok, out = pcall(batch_fn, ov, use_full_dps, fast_opts)
		if ok and type(out) == "table" then
			return true, out
		end
	end
	return pcall(fallback_fn, ov, use_full_dps)
end

local function handle_eval_unallocated_notables(params)
	params = type(params) == "table" and params or {}
	local build = get_build()
	local spec = build and build.spec
	local calcs_tab = build and build.calcsTab
	if not spec or not calcs_tab then
		error("eval_unallocated_notables requires an active build with spec and calcsTab", 0)
	end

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

	local base_full = finite_num(calc_base.FullDPS) or 0
	local use_full_dps = params.useFullDPS == true and base_full > 0
	local dps_key = use_full_dps and "FullDPS" or "CombinedDPS"
	local base_dps = read_primary_dps(calc_base, use_full_dps)
	local base_ehp = finite_num(calc_base.TotalEHP) or 0

	local metric_key = type(params.metric) == "string" and params.metric ~= "" and params.metric or nil
	local base_metric = metric_key and (finite_num(calc_base[metric_key]) or 0) or nil
	local skip_ehp = params.skipEHP == true
	local skip_translate = params.skipTranslate == true

	local replace_slot = type(params.replaceSlotName) == "string" and params.replaceSlotName ~= ""
		and params.replaceSlotName or nil
	local replace_raw = type(params.replaceItemRaw) == "string" and params.replaceItemRaw ~= ""
		and params.replaceItemRaw or nil
	local rep_item = nil
	local replaced_base_dps, replaced_base_ehp, replaced_base_metric = nil, nil, nil
	if replace_slot and replace_raw then
		local ok_item, built = pcall(function()
			return H.make_obj("Item", replace_raw)
		end)
		if not ok_item or type(built) ~= "table" or not built.base then
			error("eval_unallocated_notables failed to parse replaceItemRaw for slot " .. replace_slot, 0)
		end
		rep_item = built
		local ok_rb, rb_out = pcall(calc_func, { repSlotName = replace_slot, repItem = rep_item }, use_full_dps)
		if not ok_rb or type(rb_out) ~= "table" then
			error("eval_unallocated_notables failed to evaluate replacement baseline: " .. tostring(rb_out), 0)
		end
		replaced_base_dps = read_primary_dps(rb_out, use_full_dps)
		replaced_base_ehp = finite_num(rb_out.TotalEHP) or 0
		if metric_key then
			replaced_base_metric = finite_num(rb_out[metric_key]) or 0
		end
	end

	local main_env = calcs_tab.mainEnv
	local granted = (type(main_env) == "table" and type(main_env.grantedPassives) == "table")
		and main_env.grantedPassives or {}
	local include_keystones = params.includeKeystones ~= false
	local anointable_only = params.anointableOnly == true
	if anointable_only then
		include_keystones = false
	end

	local candidate_ids, skipped_locked = collect_unallocated_notable_ids(spec, granted, {
		include_keystones = include_keystones,
		anointable_only = anointable_only,
		node_ids = params.nodeIds,
		has_replace_item = rep_item ~= nil,
	})

	local shard_count = math.floor(tonumber(params.shardCount) or 1)
	local shard_index = math.floor(tonumber(params.shardIndex) or 0)
	if shard_count > 1 and shard_index >= 0 and shard_index < shard_count then
		local sliced = {}
		for i = 1, #candidate_ids do
			if ((i - 1) % shard_count) == shard_index then
				sliced[#sliced + 1] = candidate_ids[i]
			end
		end
		candidate_ids = sliced
	end

	local use_fast_channel = skip_ehp or (#candidate_ids > FAST_ENV_MIN_BATCH)
	local batch_fn, has_isolated_fast = resolve_batch_calculator(build, calcs_tab, calc_func, use_fast_channel)
	local fast_opts = nil
	if has_isolated_fast then
		if skip_ehp and use_full_dps and metric_key == nil then
			fast_opts = { fullDPSOnly = true }
		else
			fast_opts = { skipEHP = skip_ehp }
		end
	end

	local calcs_mod = (type(calcs_tab.calcs) == "table" and calcs_tab.calcs) or calcs
	local allow_cache = can_use_node_cache(build, replace_slot) and rep_item == nil
	local radius_jewels = (type(main_env) == "table" and type(main_env.radiusJewelList) == "table")
		and main_env.radiusJewelList or {}

	local tree_nodes = spec.tree and type(spec.tree.nodes) == "table" and spec.tree.nodes or nil
	local desecrated_nodes = type(spec.desecratedNodes) == "table" and spec.desecratedNodes or nil
	local rows = {}
	local error_count = 0

	with_isolated_batch_guards(spec, calcs_mod, function(gc_tick)
		local out_cache = allow_cache and {} or nil
		for _, nid in ipairs(candidate_ids) do
			local node = spec.nodes[nid]
			local cache_key = out_cache and make_node_cache_key(node, radius_jewels) or nil
			local cached = cache_key and out_cache[cache_key] or nil
			local ok, out
			if cached ~= nil then
				ok, out = true, cached
			else
				local cloned = clone_node_for_eval(node, 0)
				local ov = rep_item
					and { repSlotName = replace_slot, repItem = rep_item, addNodes = { [cloned] = true } }
					or { addNodes = { [cloned] = true } }
				ok, out = eval_single_notable(batch_fn, calc_func, ov, use_full_dps, fast_opts)
				if ok and type(out) == "table" and cache_key ~= nil then
					out_cache[cache_key] = out
				end
			end
			if ok and type(out) == "table" then
				local cand_dps = read_primary_dps(out, use_full_dps)
				local cand_ehp = skip_ehp and base_ehp or (finite_num(out.TotalEHP) or 0)
				local dps_delta = safe_delta(cand_dps, base_dps)
				local ehp_delta = skip_ehp and 0 or safe_delta(cand_ehp, base_ehp)
				local node_name = tostring(node.dn or node.name or ("Node_" .. tostring(nid)))
				local orig_nd = tree_nodes and tree_nodes[nid] or nil
				local orig_name = type(orig_nd) == "table" and tostring(orig_nd.dn or orig_nd.name or "") or nil
				local has_recipe = (type(node.recipe) == "table" and #node.recipe > 0)
					or (type(orig_nd) == "table" and type(orig_nd.recipe) == "table" and #orig_nd.recipe > 0)
				local is_conquered = node.conqueredBy ~= nil
				local is_desecrated = desecrated_nodes ~= nil and desecrated_nodes[nid] ~= nil
				local row = {
					id = nid,
					name = node_name,
					nameZh = skip_translate and nil or tr_zh(node_name),
					kind = node.type == "Keystone" and "keystone" or "notable",
					anointable = has_recipe and true or false,
					dps = cand_dps,
					dpsDelta = dps_delta,
					dpsPct = safe_pct(dps_delta, base_dps),
					ehp = cand_ehp,
					ehpDelta = ehp_delta,
					ehpPct = skip_ehp and 0 or safe_pct(ehp_delta, base_ehp),
				}
				if is_conquered then
					row.conquered = true
					if orig_name ~= nil and orig_name ~= "" then
						row.originalName = orig_name
					end
					if is_desecrated then
						row.desecrated = true
					end
				end
				if metric_key then
					local cand_m = finite_num(out[metric_key]) or 0
					local m_delta = safe_delta(cand_m, base_metric)
					row.metric = cand_m
					row.metricDelta = m_delta
					row.metricPct = safe_pct(m_delta, base_metric)
				end
				rows[#rows + 1] = row
			else
				error_count = error_count + 1
			end
			if gc_tick then gc_tick() end
		end
	end)

	local res = {
		useFullDPS = use_full_dps,
		dpsKey = dps_key,
		baseDps = base_dps,
		baseEhp = base_ehp,
		nodes = rows,
		evaluatedCount = #rows,
		skippedLockedCount = skipped_locked,
		errorCount = error_count,
		elapsedMs = math.max(0, now_ms() - t0),
	}
	if metric_key then
		res.metricKey = metric_key
		res.baseMetric = base_metric
	end
	if rep_item ~= nil then
		res.replacedBaseDps = replaced_base_dps
		res.replacedBaseEhp = replaced_base_ehp
		if metric_key then
			res.replacedBaseMetric = replaced_base_metric
		end
	end
	return res
end

M.clone_node_for_eval = clone_node_for_eval
M.with_isolated_batch_guards = with_isolated_batch_guards
M.make_node_cache_key = make_node_cache_key
M.handle_eval_unallocated_notables = handle_eval_unallocated_notables

return M
