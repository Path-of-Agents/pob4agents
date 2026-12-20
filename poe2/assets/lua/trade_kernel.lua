-- SPDX-License-Identifier: GPL-3.0-only
-- Trade kernel RPC for headless PoB2:
--   trade_generate_query: drive PoB2's TradeQueryGenerator coroutine synchronously and return
--   the weighted-sum trade2 query it builds for one equipped slot (no network, no build mutation).

local dkjson = require("dkjson")
local H = require("pob_host")
local json_obj, now_ms, get_build = H.json_obj, H.now_ms, H.get_build

local M = { _cached_tqg = nil, _labels = nil }

local FRAME_GUARD = 50000
-- Bounds for trade_eval_items: the CLI sends batches of 10; direct RPC callers get the same ceiling.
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
	-- Never inherit price/level caps, a half-run calculation or a callback from a previous call.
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

-- PoB2 0.26.0 TradeQueryGenerator passes a bare Lua table `{ filters, status, stats }` (no outer `.query`)
-- to `requesterCallback`; older versions or harnesses may pass a JSON string or an already-wrapped `{ query, sort }`.
-- Normalize all shapes into `{ query = { ... }, sort = { ["statgroup.0"] = "desc" } }` without double-wrapping.
local function normalize_query_table(raw_payload, slot_name)
	local decoded = nil
	local payload_type = type(raw_payload)
	if payload_type == "table" then
		decoded = raw_payload
	elseif payload_type == "string" then
		if raw_payload == "" then
			error("PoB2 trade query generator returned empty payload for slot '" .. slot_name .. "'", 0)
		end
		local parsed, _pos, decode_err = dkjson.decode(raw_payload)
		if type(parsed) ~= "table" then
			error(
				"PoB2 trade query generator returned invalid JSON for slot '"
					.. slot_name
					.. "': "
					.. tostring(decode_err or "expected JSON object"),
				0
			)
		end
		decoded = parsed
	else
		error(
			"PoB2 trade query generator returned unexpected payload type '"
				.. payload_type
				.. "' for slot '"
				.. slot_name
				.. "'",
			0
		)
	end

	local normalized = nil
	if type(decoded.query) == "table" then
		local copy = {}
		for k, v in pairs(decoded) do copy[k] = v end
		if type(copy.sort) ~= "table" then copy.sort = { ["statgroup.0"] = "desc" } end
		normalized = copy
	else
		local inner = {}
		local outer_sort = nil
		for k, v in pairs(decoded) do
			if k == "sort" then
				outer_sort = v
			else
				inner[k] = v
			end
		end
		normalized = {
			query = inner,
			sort = type(outer_sort) == "table" and outer_sort or { ["statgroup.0"] = "desc" },
		}
	end

	if type(normalized.query) ~= "table" or type(normalized.query.stats) ~= "table" then
		error("PoB2 trade query generator returned query without 'stats' for slot '" .. slot_name .. "'", 0)
	end
	sanitize_query_inner_tables(normalized.query)
	return normalized
end

-- PoB2's trade tab weights by FullDPS, but FullDPS only sums groups ticked "Include in Full DPS".
-- When a build ticks none, temporarily include every enabled group so weights follow total damage,
-- not whichever group happens to be the main skill (often a curse or aura).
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

-- PoB2's own ratio (TradeQueryGenerator.WeightedRatioOutputs) through the cached generator instance, so the
-- evaluation uses the exact weighting of the trade tab without reaching into the engine's class table.
local function weighted_ratio(build, base_out, new_out, stat_weights)
	local tqg = M._cached_tqg or get_generator(build, nil)
	local fn = tqg and tqg.WeightedRatioOutputs
	if type(fn) ~= "function" then
		error("PoB2 TradeQueryGenerator.WeightedRatioOutputs is unavailable in this PoB2 version", 0)
	end
	return fn(base_out, new_out, stat_weights)
end

-- Percent change, or nil when either side is missing/NaN/infinite (e.g. an "unkillable" EHP):
-- reporting 0% there would read as "no change" while the build actually loses its infinite EHP.
local function pct_delta(base, new)
	if not (finite(base) and finite(new)) then return nil end
	base, new = tonumber(base), tonumber(new)
	if base == 0 then return nil end
	return (new - base) / math.abs(base) * 100
end

-- The DPS column always reports damage (FullDPS when the build has it, else CombinedDPS), whatever --stat
-- the score uses; with --stat TotalEHP it would otherwise silently show an EHP change as "DPS".
local function dps_key(base_out)
	-- Pick the metric once from the base so both sides of the percentage use the same stat.
	if finite(base_out.FullDPS) and (base_out.FullDPS or 0) > 0 then return "FullDPS" end
	return "CombinedDPS"
end

-- PoB2 TradeQuery:GetResultEvaluation: swap each listing into the slot and compare outputs.
local function eval_items(build, slot_name, params)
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
			local ok_c, out = pcall(calc_func, { repSlotName = slot_name, repItem = item })
			if not ok_c or type(out) ~= "table" then
				row.reason = "calc_failed"
			else
				row.valid = true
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
			end
		end
		results[i] = row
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
		local ok, res = pcall(eval_items, build, slot_name, params)
		collectgarbage("collect")
		if not ok then error(res, 0) end
		return res
	end
	local ok, res = pcall(function()
		set_full_dps(build, auto_groups, true)
		return eval_items(build, slot_name, params)
	end)
	set_full_dps(build, auto_groups, false)
	collectgarbage("collect")
	if not ok then error(res, 0) end
	res.autoFullDps = true
	return res
end

M.rpc_handlers = { trade_generate_query = handle_trade_generate_query, trade_eval_items = handle_trade_eval_items }

return M
