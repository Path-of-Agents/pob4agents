-- SPDX-License-Identifier: GPL-3.0-only
-- Pure-Lua PoE2 Weighted Trade Search Algorithm Kernel:
--   * Dual-branch weight derivation:
--       1. `good_rare_tangent` (local marginal slope around a mid-tier / neutral rare)
--       2. `endgame_secant` (full secant chord from a stripped anchor for cap-saturated endgame gear)
--   * `keeps()`: mandatory resistance / attribute / Spirit / explicit floor constraints so
--     replacement items never brick build requirements.
--   * `rank_other_bases()`: evaluates alternative slot base types relative to the current base.
-- Pure algorithmic module (no network, no GUI, no mutation of `trade_generate_query` routing).
local M = {}

local DEFAULT_MAX_FILTERS = 35
local DEFAULT_MIN_WEIGHT_RATIO = 0.05
local DEFAULT_TOP_BASES = 5
local DEFAULT_SECANT_THRESHOLD = 0.12
local SINGLE_SLOT_ELE_RES_RECOVERY_CAP = 45
local EPS = 1e-9

local function is_finite(v)
	return type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge
end

local function round_n(v, decimals)
	if not is_finite(v) then return 0 end
	local p = 10 ^ (decimals or 4)
	if v >= 0 then return math.floor(v * p + 0.5) / p end
	return math.ceil(v * p - 0.5) / p
end

local function clamp_pos(v, fallback)
	local n = tonumber(v)
	if not is_finite(n) or n <= 0 then return fallback end
	return n
end

local function extract_score(eval_out)
	if type(eval_out) == "number" then
		return is_finite(eval_out) and eval_out or nil
	end
	if type(eval_out) == "table" then
		if eval_out.valid == false then return nil end
		local s = tonumber(eval_out.score)
		if is_finite(s) then return s end
	end
	return nil
end

--- Decide between `good_rare_tangent` and `endgame_secant` branches.
--- Endgame items with large relative contribution or explicit cap-saturation signals
--- switch to `endgame_secant` so stats supplied by the current item are not zeroed out
--- by local cap saturation (e.g. capped resistances, crit chance, or accuracy).
function M.select_branch(ctx)
	ctx = type(ctx) == "table" and ctx or {}
	local mode = type(ctx.mode) == "string" and ctx.mode:lower() or "auto"
	if mode == "good_rare" or mode == "good_rare_tangent" or mode == "tangent" then
		return "good_rare_tangent", "explicit_mode"
	end
	if mode == "endgame" or mode == "endgame_secant" or mode == "secant" then
		return "endgame_secant", "explicit_mode"
	end
	if ctx.isEndgameItem == true or ctx.hasSaturatedCaps == true then
		return "endgame_secant", ctx.hasSaturatedCaps == true and "cap_saturation" or "endgame_flag"
	end
	local base_score = tonumber(ctx.baselineScore)
	local stripped_score = tonumber(ctx.strippedScore)
	local threshold = clamp_pos(ctx.secantThreshold, DEFAULT_SECANT_THRESHOLD)
	if is_finite(base_score) and is_finite(stripped_score) then
		local denom = math.max(math.abs(stripped_score), 1e-6)
		local rel_gain = (base_score - stripped_score) / denom
		if rel_gain >= threshold then
			return "endgame_secant", "high_item_contribution"
		end
	end
	local mod_count = tonumber(ctx.equippedHighValueModCount) or 0
	if mod_count >= 4 then
		return "endgame_secant", "high_mod_density"
	end
	return "good_rare_tangent", "mid_tier_default"
end

local function normalize_weights(raw_entries, options)
	options = type(options) == "table" and options or {}
	local raw_max_filters = tonumber(options.maxFilters)
	local max_filters = is_finite(raw_max_filters) and math.max(1, math.floor(raw_max_filters)) or DEFAULT_MAX_FILTERS
	local min_ratio = tonumber(options.minWeightRatio)
	if not is_finite(min_ratio) or min_ratio < 0 then min_ratio = DEFAULT_MIN_WEIGHT_RATIO end
	local scale = clamp_pos(options.weightScale, 100)

	local max_slope = 0
	for _, e in ipairs(raw_entries) do
		if is_finite(e.slope) and e.slope > max_slope then
			max_slope = e.slope
		end
	end
	if max_slope <= EPS then return {}, 0 end

	local kept = {}
	for _, e in ipairs(raw_entries) do
		if is_finite(e.slope) and e.slope > EPS then
			local ratio = e.slope / max_slope
			if ratio >= min_ratio then
				local weight = round_n(ratio * scale, 2)
				if weight > 0 then
					kept[#kept + 1] = {
						id = e.statId,
						label = e.label or e.statId,
						weight = weight,
						rawSlope = round_n(e.slope, 6),
						probeDelta = e.probeDelta,
						branch = e.branch,
					}
				end
			end
		end
	end
	table.sort(kept, function(a, b)
		if a.weight ~= b.weight then return a.weight > b.weight end
		return tostring(a.id) < tostring(b.id)
	end)
	while #kept > max_filters do table.remove(kept) end
	return kept, max_slope
end

--- Branch A: `goodRare` local tangent derivative around the reference item.
--- Probes `eval_fn({ branch = "good_rare_tangent", anchor = "current", statId, delta, candidate })`.
function M.compute_tangent_weights(candidates, baseline_score, eval_fn, options)
	options = type(options) == "table" and options or {}
	if type(candidates) ~= "table" or type(eval_fn) ~= "function" or not is_finite(baseline_score) then
		return {}, 0
	end
	local default_delta = clamp_pos(options.tangentDelta, 1)
	local raw = {}
	for _, cand in ipairs(candidates) do
		if type(cand) == "table" and type(cand.statId) == "string" and cand.statId ~= "" then
			local step = clamp_pos(cand.unitStep, default_delta)
			local s1 = extract_score(eval_fn({
				branch = "good_rare_tangent",
				anchor = "current",
				statId = cand.statId,
				delta = step,
				candidate = cand,
			}))
			local slope = (s1 ~= nil) and ((s1 - baseline_score) / step) or 0
			-- Retry once with a wider probe step if small delta hit rounding/quantization plateau.
			if slope <= EPS then
				local wide = clamp_pos(cand.wideStep, step * 5)
				if wide > step then
					local s2 = extract_score(eval_fn({
						branch = "good_rare_tangent",
						anchor = "current",
						statId = cand.statId,
						delta = wide,
						candidate = cand,
					}))
					if s2 ~= nil then
						local slope2 = (s2 - baseline_score) / wide
						if slope2 > slope then
							slope = slope2
							step = wide
						end
					end
				end
			end
			if slope > EPS then
				raw[#raw + 1] = {
					statId = cand.statId,
					label = cand.label,
					slope = slope,
					probeDelta = step,
					branch = "good_rare_tangent",
				}
			end
		end
	end
	return normalize_weights(raw, options)
end

--- Branch B: Endgame secant chord from a stripped anchor state.
--- Probes `eval_fn({ branch = "endgame_secant", anchor = "stripped", statId, delta, candidate })`
--- using a representative endgame roll magnitude so cap-saturated stats on the equipped item
--- still receive accurate marginal weights.
function M.compute_secant_weights(candidates, stripped_score, eval_fn, options)
	options = type(options) == "table" and options or {}
	if type(candidates) ~= "table" or type(eval_fn) ~= "function" or not is_finite(stripped_score) then
		return {}, 0
	end
	local raw = {}
	for _, cand in ipairs(candidates) do
		if type(cand) == "table" and type(cand.statId) == "string" and cand.statId ~= "" then
			local midpoint = (is_finite(cand.minVal) and is_finite(cand.maxVal))
				and clamp_pos((cand.minVal + cand.maxVal) / 2, nil)
				or nil
			local chord = clamp_pos(cand.secantValue, nil)
				or clamp_pos(cand.currentVal, nil)
				or midpoint
				or clamp_pos(cand.maxVal, nil)
				or clamp_pos(cand.unitStep, 1)
			local s_chord = extract_score(eval_fn({
				branch = "endgame_secant",
				anchor = "stripped",
				statId = cand.statId,
				delta = chord,
				candidate = cand,
			}))
			if s_chord ~= nil then
				local slope = (s_chord - stripped_score) / chord
				if slope > EPS then
					raw[#raw + 1] = {
						statId = cand.statId,
						label = cand.label,
						slope = slope,
						probeDelta = chord,
						branch = "endgame_secant",
					}
				end
			end
		end
	end
	return normalize_weights(raw, options)
end

--- Collect load-bearing resistance / attribute / Spirit deficits from stripping a slot.
--- Elemental resists target `cap` (not broken uncapped current resist) whenever this slot
--- contributes to that element; recovery on deficit builds is capped at a single-slot-achievable
--- ceiling unless preserving the slot's own contribution already requires more. Chaos resist is
--- excluded from forced 75% cap recovery (non-CI builds rarely cap Chaos on one slot; CI = 100%).
function M.collect_stripped_deficits(base_out, stripped_out)
	local deficits = {}
	if type(base_out) ~= "table" or type(stripped_out) ~= "table" then return deficits end
	local function push(id, deficit, label, reason)
		deficits[#deficits + 1] = { statId = id, deficit = deficit, label = label, reason = reason, clampToEquipped = false }
	end
	for _, s in ipairs({
		{ "FireResist", "FireResistMax", "pseudo.pseudo_total_fire_resistance", "Fire Resistance" },
		{ "ColdResist", "ColdResistMax", "pseudo.pseudo_total_cold_resistance", "Cold Resistance" },
		{ "LightningResist", "LightningResistMax", "pseudo.pseudo_total_lightning_resistance", "Lightning Resistance" },
	}) do
		local cur = tonumber(base_out[s[1]])
		local cap = tonumber(base_out[s[2]]) or 75
		local stripped = tonumber(stripped_out[s[1]])
		if is_finite(cur) and is_finite(stripped) and stripped < cur and stripped < cap then
			local preserve = math.max(0, math.min(cur, cap) - stripped)
			local gap_to_cap = cap - stripped
			local need = cur < cap
				and math.max(preserve, math.min(gap_to_cap, SINGLE_SLOT_ELE_RES_RECOVERY_CAP))
				or gap_to_cap
			if need > 0 then
				push(s[3], need, s[4], "resist_cap")
			end
		end
	end
	for _, s in ipairs({
		{ "Str", "ReqStr", "pseudo.pseudo_total_strength", "Strength" },
		{ "Dex", "ReqDex", "pseudo.pseudo_total_dexterity", "Dexterity" },
		{ "Int", "ReqInt", "pseudo.pseudo_total_intelligence", "Intelligence" },
	}) do
		local sv = tonumber(stripped_out[s[1]])
		local rv = tonumber(stripped_out[s[2]]) or tonumber(base_out[s[2]]) or 0
		if is_finite(sv) and is_finite(rv) and sv < rv then
			push(s[3], rv - sv, s[4], "attr_req")
		end
	end
	local ss, bs = tonumber(stripped_out.SpiritUnreserved), tonumber(base_out.SpiritUnreserved)
	if is_finite(ss) and ss < 0 and (not is_finite(bs) or bs >= 0 or ss < bs) then
		push("explicit.stat_3981240776", -ss, "Spirit", "spirit_reservation")
	end
	return deficits
end

--- Compute mandatory `keeps()` floor filters from stripped-slot deficits and explicit keep rules.
--- Each entry guarantees a replacement item will not drop resistances, attributes, Spirit,
--- or explicit user-pinned stats below their legal threshold.
function M.keeps(equipped_stats, constraints)
	equipped_stats = type(equipped_stats) == "table" and equipped_stats or {}
	constraints = type(constraints) == "table" and constraints or {}
	local by_id = {}

	local function add_keep(stat_id, min_val, reason, label)
		if type(stat_id) ~= "string" or stat_id == "" then return end
		local need = tonumber(min_val)
		if not is_finite(need) or need <= 0 then return end
		local floored = math.ceil(need - EPS)
		if floored <= 0 then return end
		local prev = by_id[stat_id]
		if not prev or floored > prev.min then
			by_id[stat_id] = {
				id = stat_id,
				label = label or stat_id,
				min = floored,
				reason = reason or "constraint",
			}
		end
	end

	-- Structured deficits: { { statId, deficit, label?, reason?, clampToEquipped? }, ... }
	for _, entry in ipairs(type(constraints.deficits) == "table" and constraints.deficits or {}) do
		if type(entry) == "table" and type(entry.statId) == "string" then
			local need = tonumber(entry.deficit) or 0
			if need > 0 then
				local eq_val = tonumber(equipped_stats[entry.statId])
				if entry.clampToEquipped ~= false and is_finite(eq_val) and eq_val > 0 then
					need = math.min(need, eq_val)
				end
				add_keep(entry.statId, need, entry.reason or "stripped_deficit", entry.label)
			end
		end
	end

	-- Explicit user-pinned minimum stats: { [statId] = minVal }
	if type(constraints.keepStats) == "table" then
		for stat_id, min_val in pairs(constraints.keepStats) do
			add_keep(stat_id, min_val, "explicit_keep", nil)
		end
	end

	local out = {}
	for _, rec in pairs(by_id) do out[#out + 1] = rec end
	table.sort(out, function(a, b) return a.id < b.id end)
	return out
end

--- Rank alternative valid bases (`otherBases`) relative to `current_base`.
--- Supports pre-scored base tables or dynamic `eval_base_fn(base)` evaluation.
function M.rank_other_bases(current_base, other_bases, eval_base_fn, options)
	options = type(options) == "table" and options or {}
	if type(other_bases) ~= "table" or #other_bases == 0 then return {} end
	local raw_top = tonumber(options.topBases)
	local top_n = is_finite(raw_top) and math.max(1, math.floor(raw_top)) or DEFAULT_TOP_BASES
	local raw_min_delta = tonumber(options.minBaseScoreDelta)
	local min_delta = is_finite(raw_min_delta) and raw_min_delta or nil
	local cur_name = type(current_base) == "table" and tostring(current_base.name or current_base.baseType or "") or ""
	local cur_score = type(current_base) == "table" and tonumber(current_base.score) or nil
	if not is_finite(cur_score) and type(eval_base_fn) == "function" and type(current_base) == "table" then
		cur_score = extract_score(eval_base_fn(current_base))
	end
	if not is_finite(cur_score) then cur_score = 0 end

	local ranked, seen = {}, {}
	for _, base in ipairs(other_bases) do
		if type(base) == "table" then
			local bname = tostring(base.name or base.baseType or "")
			if bname ~= "" and bname ~= cur_name and not seen[bname] then
				seen[bname] = true
				local score = tonumber(base.score)
				if not is_finite(score) and type(eval_base_fn) == "function" then
					score = extract_score(eval_base_fn(base))
				end
				if is_finite(score) then
					local delta = score - cur_score
					local delta_pct = math.abs(cur_score) > EPS and (delta / math.abs(cur_score) * 100) or nil
					if min_delta == nil or delta >= min_delta then
						ranked[#ranked + 1] = {
							name = bname,
							baseType = tostring(base.baseType or bname),
							score = round_n(score, 4),
							scoreDelta = round_n(delta, 4),
							scoreDeltaPct = delta_pct ~= nil and round_n(delta_pct, 2) or nil,
							implicit = type(base.implicit) == "string" and base.implicit or nil,
						}
					end
				end
			end
		end
	end
	table.sort(ranked, function(a, b)
		if a.scoreDelta ~= b.scoreDelta then return a.scoreDelta > b.scoreDelta end
		return a.name < b.name
	end)
	while #ranked > top_n do table.remove(ranked) end
	return ranked
end

--- Merge mandatory `keeps()` into enabled `and` stat groups of a Trade2 query.
--- Never appends to `disabled` groups or collides with `disabled` / option-scoped filters;
--- takes `max(existing.min, keep.min)` while preserving `max`; reports contradictory ranges
--- (`max < mergedMin`) via warnings instead of silently dropping or creating empty ranges.
function M.merge_keeps_into_stats(stats, keeps)
	local effective_keeps, keep_warnings = {}, {}
	if type(keeps) ~= "table" or #keeps == 0 or type(stats) ~= "table" then
		return effective_keeps, keep_warnings
	end
	local enabled_and_groups = {}
	for _, g in ipairs(stats) do
		if type(g) == "table" and g.type == "and" and g.disabled ~= true and type(g.filters) == "table" then
			enabled_and_groups[#enabled_and_groups + 1] = g
		end
	end
	local target_group = enabled_and_groups[1]
	for _, k in ipairs(keeps) do
		local matching, tightest_max = {}, nil
		for _, g in ipairs(enabled_and_groups) do
			for _, f in ipairs(g.filters) do
				if type(f) == "table" and f.disabled ~= true and f.id == k.id then
					local v = type(f.value) == "table" and f.value or nil
					if not (v and v.option ~= nil) then
						matching[#matching + 1] = f
						local mx = v and tonumber(v.max)
						if is_finite(mx) then tightest_max = tightest_max and math.min(tightest_max, mx) or mx end
					end
				end
			end
		end
		if #matching > 0 then
			local existing = matching[1]
			for _, f in ipairs(matching) do
				if type(f.value) == "table" and is_finite(tonumber(f.value.min)) then existing = f break end
			end
			local cur_min = type(existing.value) == "table" and tonumber(existing.value.min) or nil
			local merged_min = (is_finite(cur_min) and cur_min > k.min) and cur_min or k.min
			if tightest_max ~= nil and tightest_max < merged_min then
				keep_warnings[#keep_warnings + 1] = string.format(
					"[keeps-conflict] Keep '%s' (min>=%s) conflicts with existing max<=%s; omitted keep.",
					tostring(k.id), tostring(merged_min), tostring(tightest_max)
				)
			else
				if type(existing.value) ~= "table" then existing.value = {} end
				existing.value.min = merged_min
				effective_keeps[#effective_keeps + 1] = { id = k.id, label = k.label, min = merged_min, reason = k.reason }
			end
		else
			if not target_group then
				target_group = { type = "and", filters = {} }
				stats[#stats + 1] = target_group
				enabled_and_groups[1] = target_group
			end
			target_group.filters[#target_group.filters + 1] = { id = k.id, value = { min = k.min } }
			effective_keeps[#effective_keeps + 1] = { id = k.id, label = k.label, min = k.min, reason = k.reason }
		end
	end
	return effective_keeps, keep_warnings
end

--- Compute minimum weighted-sum threshold matching the currently equipped item's weighted score.
function M.compute_min_weight(filters, equipped_stats, options)
	options = type(options) == "table" and options or {}
	if type(filters) ~= "table" or type(equipped_stats) ~= "table" then return 0 end
	local factor = tonumber(options.minWeightFactor)
	if not is_finite(factor) or factor <= 0 then factor = 1.0 end
	local total = 0
	for _, f in ipairs(filters) do
		local val = tonumber(equipped_stats[f.id])
		if is_finite(val) and val > 0 and is_finite(f.weight) and f.weight > 0 then
			total = total + val * f.weight
		end
	end
	return round_n(total * factor, 2)
end

--- Full pure-algorithmic weighted search planner combining dual-branch weighting,
--- mandatory `keeps()`, and `otherBases` ranking.
function M.plan_weighted_search(ctx)
	ctx = type(ctx) == "table" and ctx or {}
	local options = type(ctx.options) == "table" and ctx.options or {}
	local branch, branch_reason = M.select_branch(ctx)
	local filters, max_slope
	if branch == "endgame_secant" and is_finite(ctx.strippedScore) then
		filters, max_slope = M.compute_secant_weights(ctx.candidates, ctx.strippedScore, ctx.evalFn, options)
	else
		branch = "good_rare_tangent"
		filters, max_slope = M.compute_tangent_weights(ctx.candidates, ctx.baselineScore, ctx.evalFn, options)
	end
	local keep_list = M.keeps(ctx.equippedStats, ctx.constraints)
	local other_bases = M.rank_other_bases(ctx.currentBase, ctx.otherBases, ctx.evalBaseFn, options)
	local min_weight = M.compute_min_weight(filters, ctx.equippedStats, options)
	return {
		slotName = tostring(ctx.slotName or ""),
		branch = branch,
		branchReason = branch_reason,
		filters = filters,
		minWeight = min_weight,
		keeps = keep_list,
		otherBases = other_bases,
		diagnostics = {
			candidateCount = type(ctx.candidates) == "table" and #ctx.candidates or 0,
			filterCount = #filters,
			keepCount = #keep_list,
			otherBaseCount = #other_bases,
			maxRawSlope = round_n(max_slope, 6),
		},
	}
end

return M
