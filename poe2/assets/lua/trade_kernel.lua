-- SPDX-License-Identifier: GPL-3.0-only
-- Trade kernel RPC for headless PoB2 (`trade_generate_query`, `trade_eval_items`).

local dkjson = require("dkjson")
local H = require("pob_host")
local ok_wsk, WSK = pcall(require, "weighted_search_kernel")
local ok_carry, CARRY = pcall(require, "poe2_item_skill_carry_shield")
local json_obj, now_ms, get_build = H.json_obj, H.now_ms, H.get_build

local M = { _cached_tqg = nil, _labels = nil }

local FRAME_GUARD = 50000
local MAX_EVAL_ITEMS = 50
local MAX_ITEM_TEXT = 16384


local function find_power_stat(stat_name)
	for _, entry in ipairs((data and data.powerStatList) or {}) do
		if entry.stat == stat_name then return entry end
	end
	return nil
end

local function pick_power_stat(build, preferred)
	if type(preferred) == "string" and preferred ~= "" then
		local exact = find_power_stat(preferred)
		if exact then return exact end
		error("Unknown power stat: " .. preferred, 0)
	end
	local out = (build.calcsTab and build.calcsTab.mainOutput) or {}
	if (out.FullDPS or 0) > 0 then
		local full = find_power_stat("FullDPS")
		if full then return full end
	end
	local fallback = find_power_stat("CombinedDPS") or find_power_stat("TotalEHP")
	if not fallback then
		error("PoB2 data.powerStatList has no FullDPS, CombinedDPS or TotalEHP entry to weight by", 0)
	end
	return fallback
end

local function build_stat_weights(build, params)
	local power_stat = pick_power_stat(build, params.stat)
	local stat_weights = {
		{ stat = power_stat.stat, label = power_stat.label, weightMult = 1.0, transform = power_stat.transform },
	}
	local ehp_weight = tonumber(params.ehpWeight)
	if ehp_weight == nil then ehp_weight = 0.5 end
	if ehp_weight > 0 and power_stat.stat ~= "TotalEHP" then
		local ehp_stat = find_power_stat("TotalEHP")
		if ehp_stat then
			stat_weights[#stat_weights + 1] = { stat = ehp_stat.stat, label = ehp_stat.label, weightMult = ehp_weight }
		end
	end
	return power_stat, stat_weights, ehp_weight
end

local function trade_labels(tqg)
	if M._labels then return M._labels end
	local labels = {}
	local ok_ts, trade_stats = pcall(require, "Data.TradeSiteStats")
	if ok_ts and type(trade_stats) == "table" then
		for _, cat in ipairs(trade_stats) do
			for _, entry in ipairs((type(cat) == "table" and cat.entries) or {}) do
				if entry.id and entry.text then labels[entry.id] = entry.text end
			end
		end
	end
	for _, group in pairs((tqg and tqg.modData) or {}) do
		if type(group) == "table" then
			for _, e in pairs(group) do
				local tm = type(e) == "table" and e.tradeMod or nil
				if tm and tm.id and tm.text and not labels[tm.id] then labels[tm.id] = tm.text end
			end
		end
	end
	M._labels = labels
	return labels
end

local function resolve_slot(build, slot_name)
	local slots = build.itemsTab and build.itemsTab.slots or {}
	local slot = slots[slot_name]
	if not slot then error("Slot not found: " .. tostring(slot_name), 0) end
	if not (slot.selItemId and slot.selItemId ~= 0 and build.itemsTab.items[slot.selItemId]) then
		error("Slot '" .. slot_name .. "' has no equipped item to base a trade query on", 0)
	end
	return slot
end

local function get_generator(build, league)
	local stub = { itemsTab = build.itemsTab, pbLeague = league or "Standard" }
	local tqg = M._cached_tqg
	if tqg then
		tqg.queryTab, tqg.itemsTab = stub, build.itemsTab
	else
		tqg = H.make_obj("TradeQueryGenerator", stub)
		M._cached_tqg = tqg
	end
	tqg.lastMaxPrice, tqg.lastMaxPriceTypeIndex, tqg.lastMaxLevel = nil, nil, nil
	tqg.calcContext, tqg.requesterCallback, tqg.requesterContext = {}, nil, nil
	return tqg
end

local function run_generator(tqg, slot, options)
	tqg:StartQuery(slot, options)
	local frames = 0
	while tqg.calcContext and tqg.calcContext.co do
		frames = frames + 1
		tqg:OnFrame()
		if frames >= FRAME_GUARD then
			tqg.calcContext = {}
			error("TradeQueryGenerator exceeded frame guard", 0)
		end
	end
end

local function finite(v)
	v = tonumber(v)
	return v ~= nil and v == v and v ~= math.huge and v ~= -math.huge
end

local function find_weight_group(query_tbl)
	local stats = query_tbl and query_tbl.query and query_tbl.query.stats
	if type(stats) ~= "table" then return nil end
	for _, g in ipairs(stats) do
		if type(g) == "table" and g.type == "weight" then return g end
	end
	return type(stats[1]) == "table" and stats[1] or nil
end

local function summarize_filters(query_tbl, labels)
	local out = {}
	local group = find_weight_group(query_tbl)
	for i, f in ipairs((group and group.filters) or {}) do
		out[i] = { id = f.id, label = labels[f.id] or f.id, weight = f.value and f.value.weight or 0 }
	end
	local min_weight = (group and group.value and group.value.min) or 0
	if not finite(min_weight) then min_weight = 0 end
	return out, min_weight
end

local function sanitize_query_inner_tables(inner)
	if type(inner.filters) == "table" and next(inner.filters) == nil then
		inner.filters = json_obj({})
	end
	if type(inner.stats) == "table" then
		for _, g in ipairs(inner.stats) do
			if type(g) == "table" and type(g.value) == "table" then
				if g.value.min ~= nil and not finite(g.value.min) then g.value.min = nil end
				if g.value.max ~= nil and not finite(g.value.max) then g.value.max = nil end
				if next(g.value) == nil then g.value = json_obj({}) end
			end
		end
	end
end

-- Normalize PoB2 TradeQueryGenerator payloads into `{ query = { ... }, sort = { ... } }`.
local function normalize_query_table(raw_payload, slot_name)
	local decoded = nil
	local ptype = type(raw_payload)
	if ptype == "table" then
		decoded = raw_payload
	elseif ptype == "string" then
		if raw_payload == "" then error("Empty trade query payload for slot '" .. slot_name .. "'", 0) end
		local parsed, _pos, err = dkjson.decode(raw_payload)
		if type(parsed) ~= "table" then
			error("Invalid trade query JSON for slot '" .. slot_name .. "': " .. tostring(err or "expected object"), 0)
		end
		decoded = parsed
	else
		error("Unexpected trade query payload type '" .. ptype .. "' for slot '" .. slot_name .. "'", 0)
	end

	local normalized
	if type(decoded.query) == "table" then
		normalized = {}
		for k, v in pairs(decoded) do normalized[k] = v end
		if type(normalized.sort) ~= "table" then normalized.sort = { ["statgroup.0"] = "desc" } end
	else
		local inner, outer_sort = {}, nil
		for k, v in pairs(decoded) do
			if k == "sort" then outer_sort = v else inner[k] = v end
		end
		normalized = { query = inner, sort = type(outer_sort) == "table" and outer_sort or { ["statgroup.0"] = "desc" } }
	end

	if type(normalized.query) ~= "table" or type(normalized.query.stats) ~= "table" then
		error("Trade query missing 'stats' for slot '" .. slot_name .. "'", 0)
	end
	sanitize_query_inner_tables(normalized.query)
	return normalized
end

local function full_dps_groups(build)
	local groups = (build.skillsTab and build.skillsTab.socketGroupList) or {}
	for _, g in ipairs(groups) do
		if g.includeInFullDPS then return nil end
	end
	local picked = {}
	for _, g in ipairs(groups) do
		if g.enabled ~= false then picked[#picked + 1] = g end
	end
	return picked
end

local function set_full_dps(build, groups, state)
	for _, g in ipairs(groups) do g.includeInFullDPS = state end
	build.buildFlag = true
	get_build()
end

local function group_labels(groups)
	local out = {}
	for _, g in ipairs(groups or {}) do
		local label = g.displayLabel or g.label
		if type(label) == "string" and label ~= "" then out[#out + 1] = label end
	end
	return out
end

local function collect_stripped_deficits(base_out, stripped_out)
	if ok_wsk and type(WSK) == "table" and type(WSK.collect_stripped_deficits) == "function" then
		return WSK.collect_stripped_deficits(base_out, stripped_out)
	end
	local deficits = {}
	if type(base_out) ~= "table" or type(stripped_out) ~= "table" then return deficits end
	local function push(id, need, label, reason)
		deficits[#deficits + 1] = { statId = id, deficit = need, label = label, reason = reason, clampToEquipped = false }
	end
	for _, s in ipairs({
		{ "FireResist", "FireResistMax", "pseudo.pseudo_total_fire_resistance", "Fire Resistance" },
		{ "ColdResist", "ColdResistMax", "pseudo.pseudo_total_cold_resistance", "Cold Resistance" },
		{ "LightningResist", "LightningResistMax", "pseudo.pseudo_total_lightning_resistance", "Lightning Resistance" },
	}) do
		local cur, cap, st = tonumber(base_out[s[1]]), tonumber(base_out[s[2]]) or 75, tonumber(stripped_out[s[1]])
		if finite(cur) and finite(st) and st < cur and st < cap then
			local gap = cap - st
			local need = cur < cap and math.max(math.max(0, cur - st), math.min(gap, 45)) or gap
			if need > 0 then push(s[3], need, s[4], "resist_cap") end
		end
	end
	for _, s in ipairs({
		{ "Str", "ReqStr", "pseudo.pseudo_total_strength", "Strength" },
		{ "Dex", "ReqDex", "pseudo.pseudo_total_dexterity", "Dexterity" },
		{ "Int", "ReqInt", "pseudo.pseudo_total_intelligence", "Intelligence" },
	}) do
		local sv, rv = tonumber(stripped_out[s[1]]), tonumber(stripped_out[s[2]]) or tonumber(base_out[s[2]]) or 0
		if finite(sv) and finite(rv) and sv < rv then push(s[3], rv - sv, s[4], "attr_req") end
	end
	local ss, bs = tonumber(stripped_out.SpiritUnreserved), tonumber(base_out.SpiritUnreserved)
	if finite(ss) and ss < 0 and (not finite(bs) or bs >= 0 or ss < bs) then
		push("explicit.stat_3981240776", -ss, "Spirit", "spirit_reservation")
	end
	return deficits
end

local function extract_equipped_stats(item, filters)
	local stats = {}
	if type(item) ~= "table" or type(filters) ~= "table" then return stats end
	local lines = {}
	for _, list in ipairs({ item.explicitModLines, item.implicitModLines, item.enchantModLines, item.runeModLines }) do
		if type(list) == "table" then
			for _, ml in ipairs(list) do
				if type(ml) == "table" and type(ml.line) == "string" then
					lines[#lines + 1] = ml.line:gsub("^%b{}", ""):lower()
				end
			end
		end
	end
	if #lines == 0 then return stats end
	for _, f in ipairs(filters) do
		local lbl = type(f.label) == "string" and f.label:lower() or ""
		if lbl ~= "" and lbl:find("#", 1, true) then
			local pat = "^" .. lbl:gsub("([%^%$%(%)%%%.%[%]%*%+%-%?])", "%%%1")
				:gsub("^%%%+#", "[%%+%%-]?(%%-?%%d+%%.?%%d*)")
				:gsub("^#", "[%%+%%-]?(%%-?%%d+%%.?%%d*)")
				:gsub("#", "(%%-?%%d+%%.?%%d*)") .. "$"
			for _, ln in ipairs(lines) do
				local a, b = ln:match(pat)
				local n1 = tonumber(a)
				if finite(n1) then
					local n2 = tonumber(b)
					stats[f.id] = (stats[f.id] or 0) + (finite(n2) and ((n1 + n2) / 2) or n1)
				end
			end
		end
	end
	return stats
end

local function collect_candidate_other_bases(build, item, calc_func, base_out, stat_weights, slot_name, weighted_ratio_fn)
	if not (item and item.base and item.base.type and build.data and type(build.data.itemBases) == "table") then
		return nil, {}
	end
	local cur_base_name = tostring(item.baseName or "")
	local want_type, want_sub = item.base.type, item.base.subType
	local pool = {}
	for bname, bdef in pairs(build.data.itemBases) do
		if type(bdef) == "table" and bdef.type == want_type and (want_sub == nil or bdef.subType == want_sub) then
			if bname ~= cur_base_name and not bdef.hidden and bdef.implicit ~= nil and bdef.implicit ~= "" then
				local req_lvl = (type(bdef.req) == "table" and tonumber(bdef.req.level)) or 0
				pool[#pool + 1] = { name = bname, baseType = bname, implicit = tostring(bdef.implicit), reqLvl = req_lvl }
			end
		end
	end
	table.sort(pool, function(a, b)
		if a.reqLvl ~= b.reqLvl then return a.reqLvl > b.reqLvl end
		return a.name < b.name
	end)
	local top_pool = {}
	for i = 1, math.min(#pool, 10) do top_pool[i] = pool[i] end
	local function eval_base(b)
		local raw = "Rarity: NORMAL\n" .. b.name .. "\n" .. (b.implicit or "")
		local ok_i, probe_item = pcall(H.make_obj, "Item", raw)
		if not ok_i or not (probe_item and probe_item.base) then return nil end
		local ok_c, out = pcall(calc_func, { repSlotName = slot_name, repItem = probe_item })
		if not ok_c or type(out) ~= "table" then return nil end
		return { score = weighted_ratio_fn(build, base_out, out, stat_weights) }
	end
	-- Compare blank white bases apples-to-apples (never compare a blank base against the full-affix equipped item).
	local cur_bdef = build.data.itemBases[cur_base_name]
	local cur_imp = (type(cur_bdef) == "table" and type(cur_bdef.implicit) == "string") and cur_bdef.implicit or ""
	local cur_eval = eval_base({ name = cur_base_name, implicit = cur_imp })
	if not (cur_eval and finite(cur_eval.score)) then return nil, {} end
	return { name = cur_base_name, baseType = cur_base_name, score = cur_eval.score }, top_pool, eval_base
end

local function apply_weighted_kernel_plan(build, slot, slot_name, query_tbl, filters, min_weight, stat_weights, params, weighted_ratio_fn)
	if not (ok_wsk and type(WSK) == "table" and params.weightedKernel ~= false) then
		return query_tbl, filters, min_weight, nil
	end
	local item = build.itemsTab and build.itemsTab.items and build.itemsTab.items[slot.selItemId]
	local calc_func, base_out = build.calcsTab:GetMiscCalculator()
	local base_score = weighted_ratio_fn(build, base_out, base_out, stat_weights)
	local ok_s, stripped_out = pcall(calc_func, { repSlotName = slot_name, repItem = nil })
	local stripped_score = (ok_s and type(stripped_out) == "table")
		and weighted_ratio_fn(build, base_out, stripped_out, stat_weights)
		or nil
	local deficits = (ok_s and type(stripped_out) == "table") and collect_stripped_deficits(base_out, stripped_out) or {}
	local branch, branch_reason = WSK.select_branch({
		mode = params.weightedMode,
		baselineScore = base_score,
		strippedScore = stripped_score,
		hasSaturatedCaps = #deficits > 0,
		equippedHighValueModCount = #filters,
	})
	local raw_keeps = WSK.keeps({}, { deficits = deficits })
	local cur_base, base_pool, eval_base_fn = collect_candidate_other_bases(
		build, item, calc_func, base_out, stat_weights, slot_name, weighted_ratio_fn
	)
	local other_bases = (cur_base ~= nil and #base_pool > 0)
		and WSK.rank_other_bases(cur_base, base_pool, eval_base_fn, { topBases = 5 })
		or {}
	local keeps, keep_warnings = WSK.merge_keeps_into_stats(query_tbl.query.stats, raw_keeps)
	local eq_stats = extract_equipped_stats(item, filters)
	local wsk_min = WSK.compute_min_weight(filters, eq_stats, { minWeightFactor = 0.85 })
	if (not finite(wsk_min) or wsk_min <= 0) and #filters > 0 and filters[1].id then
		wsk_min = WSK.compute_min_weight(filters, { [filters[1].id] = 1 }, { minWeightFactor = 0.85 })
	end
	local effective_min_weight = finite(min_weight) and min_weight or 0
	if finite(wsk_min) and wsk_min > effective_min_weight then effective_min_weight = wsk_min end
	local weight_group = find_weight_group(query_tbl)
	if type(weight_group) == "table" and finite(effective_min_weight) and effective_min_weight > 0 then
		if type(weight_group.value) ~= "table" then weight_group.value = {} end
		if effective_min_weight > (tonumber(weight_group.value.min) or 0) then
			weight_group.value.min = effective_min_weight
		end
	end
	return query_tbl, filters, effective_min_weight, {
		branch = branch,
		branchReason = branch_reason,
		minWeight = effective_min_weight,
		keeps = keeps,
		keepWarnings = #keep_warnings > 0 and keep_warnings or nil,
		otherBases = other_bases,
		diagnostics = { filterCount = #filters, keepCount = #keeps, otherBaseCount = #other_bases },
	}
end

local function weighted_ratio(build, base_out, new_out, stat_weights)
	local tqg = M._cached_tqg or get_generator(build, nil)
	local fn = tqg and tqg.WeightedRatioOutputs
	if type(fn) ~= "function" then
		error("PoB2 TradeQueryGenerator.WeightedRatioOutputs is unavailable in this PoB2 version", 0)
	end
	return fn(base_out, new_out, stat_weights)
end

local function generate_query(build, slot, slot_name, params)
	local t0 = now_ms()
	local tqg = get_generator(build, params.league)
	tqg.tradeTypeIndex = 1

	local power_stat, stat_weights, ehp_weight = build_stat_weights(build, params)

	local captured_payload, captured_err = nil, nil
	tqg.requesterContext = { slotName = slot_name }
	tqg.requesterCallback = function(_ctx, query_payload, err_msg)
		captured_payload, captured_err = query_payload, err_msg
	end
	local options = {
		includeCorrupted = params.includeCorrupted == true,
		includeRunes = params.includeRunes == true,
		includeMirrored = false,
		jewelType = params.jewelType or "Base",
		statWeights = stat_weights,
	}
	local ok_q, q_err = pcall(run_generator, tqg, slot, options)
	if not ok_q then error(q_err, 0) end
	if captured_err ~= nil and tostring(captured_err) ~= "" then
		error("PoB2 trade query generator failed for slot '" .. slot_name .. "': " .. tostring(captured_err), 0)
	end
	if captured_payload == nil then
		error("PoB2 cannot build a weighted trade query for slot '" .. slot_name .. "'", 0)
	end

	local query_tbl = normalize_query_table(captured_payload, slot_name)
	local filters, min_weight = summarize_filters(query_tbl, trade_labels(tqg))
	if #filters == 0 then
		error("PoB2 trade query generator produced 0 weighted stat filters for slot '" .. slot_name .. "'", 0)
	end
	local weighted_plan = nil
	local ok_plan, next_q, next_f, next_mw, plan_meta = pcall(
		apply_weighted_kernel_plan, build, slot, slot_name, query_tbl, filters, min_weight, stat_weights, params, weighted_ratio
	)
	if ok_plan and type(next_q) == "table" then
		query_tbl, filters, min_weight, weighted_plan = next_q, next_f or filters, next_mw or min_weight, plan_meta
	end
	local ok_enc, encoded_json = pcall(dkjson.encode, query_tbl)
	if not ok_enc or type(encoded_json) ~= "string" or encoded_json == "" then
		error("Failed to encode PoB2 trade query JSON for slot '" .. slot_name .. "': " .. tostring(encoded_json), 0)
	end
	local item = build.itemsTab.items[slot.selItemId]
	local equipped_name = item and (item.name or item.title) or nil
	return {
		slotName = slot_name,
		equippedItem = type(equipped_name) == "string" and equipped_name or "",
		equippedBase = item and item.baseName or nil,
		stat = power_stat.stat,
		ehpWeight = ehp_weight,
		queryJson = encoded_json,
		filters = filters,
		minWeight = min_weight,
		weightedPlan = weighted_plan,
		error = nil,
		elapsedMs = now_ms() - t0,
	}
end

local function handle_trade_generate_query(params)
	params = type(params) == "table" and params or {}
	local build = get_build()
	local slot_name = params.slotName
	if type(slot_name) ~= "string" or slot_name == "" then
		error("trade_generate_query requires slotName", 0)
	end
	local slot = resolve_slot(build, slot_name)
	local auto_groups = (params.stat == nil or params.stat == "") and full_dps_groups(build) or nil
	if not auto_groups then
		return generate_query(build, slot, slot_name, params)
	end
	local ok, res = pcall(function()
		set_full_dps(build, auto_groups, true)
		return generate_query(build, slot, slot_name, params)
	end)
	set_full_dps(build, auto_groups, false)
	if not ok then error(res, 0) end
	res.autoFullDps = true
	res.fullDpsSkills = group_labels(auto_groups)
	return res
end

local function pct_delta(base, new)
	if not (finite(base) and finite(new)) then return nil end
	base, new = tonumber(base), tonumber(new)
	if base == 0 then return nil end
	return (new - base) / math.abs(base) * 100
end

local function dps_key(base_out)
	if finite(base_out.FullDPS) and (base_out.FullDPS or 0) > 0 then return "FullDPS" end
	return "CombinedDPS"
end

local function eval_items(build, slot_name, params, gc_tick)
	local power_stat, stat_weights = build_stat_weights(build, params)
	local calc_func, base_out = build.calcsTab:GetMiscCalculator()
	local base_score = weighted_ratio(build, base_out, base_out, stat_weights)
	local results = {}
	local items = type(params.items) == "table" and params.items or {}
	if #items > MAX_EVAL_ITEMS then
		error(string.format("trade_eval_items accepts at most %d items per call (got %d)", MAX_EVAL_ITEMS, #items), 0)
	end
	for _, entry in ipairs(items) do
		if #tostring(entry.itemText or "") > MAX_ITEM_TEXT then
			error(string.format("trade_eval_items item text exceeds %d characters", MAX_ITEM_TEXT), 0)
		end
	end
	for i, entry in ipairs(items) do
		local row = { id = entry.id, valid = false }
		local ok_i, item = pcall(H.make_obj, "Item", tostring(entry.itemText or ""))
		if not ok_i or not (item and item.base) then
			row.reason = "unparsed"
		elseif not build.itemsTab:IsItemValidForSlot(item, slot_name) then
			row.reason = "invalid_for_slot"
		else
			local ok_c, out, carried, dropped
			if ok_carry and type(CARRY) == "table" and type(CARRY.eval_with_item_skill_carry) == "function" then
				ok_c, out, carried, dropped = CARRY.eval_with_item_skill_carry(build, slot_name, item, function()
					return calc_func({ repSlotName = slot_name, repItem = item })
				end)
			else
				ok_c, out = pcall(calc_func, { repSlotName = slot_name, repItem = item })
			end
			if not ok_c or type(out) ~= "table" then
				row.reason = "calc_failed"
			else
				row.valid = true
				if carried then row.carriedGrantedSkills = carried end
				if dropped then row.droppedGrantedSkills = dropped end
				row.scoreDelta = weighted_ratio(build, base_out, out, stat_weights) - base_score
				local key = dps_key(base_out)
				row.dpsPct = pct_delta(base_out[key], out[key])
				row.ehpPct = pct_delta(base_out.TotalEHP, out.TotalEHP)
				if row.ehpPct == nil then row.ehpUnknown = finite(base_out.TotalEHP) and "new_infinite" or "base_infinite" end
				if finite(base_out.Life) and finite(out.Life) then
					row.lifeDelta = tonumber(out.Life) - tonumber(base_out.Life)
				end
				if finite(base_out.Spirit) and finite(out.Spirit) then
					row.spiritDelta = tonumber(out.Spirit) - tonumber(base_out.Spirit)
				end
				if finite(base_out.Mana) and finite(out.Mana) then
					row.manaDelta = tonumber(out.Mana) - tonumber(base_out.Mana)
				end
				if finite(base_out.ManaRegenRecovery) and finite(out.ManaRegenRecovery) then
					row.manaRegenDelta = tonumber(out.ManaRegenRecovery) - tonumber(base_out.ManaRegenRecovery)
				end
			end
		end
		results[i] = row
		if gc_tick then gc_tick() end
	end
	return {
		slotName = slot_name,
		stat = power_stat.stat,
		-- PoB2 scores an infinite base EHP as 0, so the EHP weight silently stops counting.
		baseEhpInfinite = not finite(base_out.TotalEHP),
		results = results,
	}
end

local function handle_trade_eval_items(params)
	params = type(params) == "table" and params or {}
	local build = get_build()
	local slot_name = params.slotName
	if type(slot_name) ~= "string" or slot_name == "" then
		error("trade_eval_items requires slotName", 0)
	end
	local auto_groups = (params.stat == nil or params.stat == "") and full_dps_groups(build) or nil
	if not auto_groups then
		return H.with_batch_gc(function(gc_tick)
			return eval_items(build, slot_name, params, gc_tick)
		end)
	end
	local ok, res = pcall(function()
		set_full_dps(build, auto_groups, true)
		return H.with_batch_gc(function(gc_tick)
			return eval_items(build, slot_name, params, gc_tick)
		end)
	end)
	set_full_dps(build, auto_groups, false)
	if not ok then error(res, 0) end
	res.autoFullDps = true
	return res
end

M.rpc_handlers = { trade_generate_query = handle_trade_generate_query, trade_eval_items = handle_trade_eval_items }

return M
