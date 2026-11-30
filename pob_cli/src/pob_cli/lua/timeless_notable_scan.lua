-- Fast LuaJIT PRNG notable weighted scanner for slim installs (no .bin/.zip LUTs required).

local M = {}

function M.scan_notables(prng, params, jt)
	local mult = (jt == 5) and 20 or 1
	local smin = tonumber(params.seedMin) or (data.timelessJewelSeedMin[jt] * mult)
	local smax = tonumber(params.seedMax) or (data.timelessJewelSeedMax[jt] * mult)
	local step = tonumber(params.seedStep) or mult
	local ab = (data and data.timelessJewelAdditions) or (prng.META and prng.META.additions_count) or 337
	local top_k = tonumber(params.topK) or 50
	local nodes, alloc_set = {}, {}
	for _, nid in ipairs(params.nodes or {}) do
		local n = tonumber(nid)
		if n then nodes[#nodes + 1] = n end
	end
	for _, nid in ipairs(params.allocatedNodes or {}) do
		local n = tonumber(nid)
		if n then alloc_set[n] = true end
	end
	local desired = {}
	local req_list = {}
	for _, spec in ipairs(params.desired or {}) do
		local gid = tonumber(spec.globalId)
		local item = {
			id = spec.id,
			w1 = tonumber(spec.w1) or 0,
			w2 = tonumber(spec.w2) or 0,
			idx1 = tonumber(spec.idx1) or 1,
			idx2 = tonumber(spec.idx2) or 0,
			minW = tonumber(spec.minWeight) or 0,
			minC = tonumber(spec.minCount) or 0,
		}
		if gid and gid >= 0 then desired[gid] = item end
		if item.minW > 0 or item.minC > 0 then req_list[#req_list + 1] = item end
	end
	local total_spec = params.totalSpec
	local total_members = {}
	if total_spec then
		for _, g in ipairs(total_spec.memberGids or {}) do total_members[tonumber(g)] = true end
		if (tonumber(total_spec.minWeight) or 0) > 0 or (tonumber(total_spec.minCount) or 0) > 0 then
			req_list[#req_list + 1] = {
				id = total_spec.id,
				minW = tonumber(total_spec.minWeight) or 0,
				minC = tonumber(total_spec.minCount) or 0,
			}
		end
	end

	local matches = {}
	local add_ids, add_r1 = prng.s_add_ids, prng.s_add_r1
	local scnt = 0
	for seed = smin, smax, step do
		scnt = scnt + 1
		local score, hit_cnt = 0, 0
		local by_id_w, by_id_c = {}, {}
		local hits = nil
		if total_spec and (tonumber(total_spec.baseScore) or 0) > 0 then
			local bs = tonumber(total_spec.baseScore)
			score = score + bs
			by_id_w[total_spec.id] = bs
		end
		for i = 1, #nodes do
			local nid = nodes[i]
			local rep, ns, r1, r2, r3, r4, na = prng.eval_node(nid, seed, jt)
			if jt == 1 then
				if na > 0 then
					for k = 1, na do
						local gid = add_ids[k]
						local d = desired[gid]
						if d then
							local w = d.w1 * (add_r1[k] or 1)
							score = score + w; hit_cnt = hit_cnt + 1
							by_id_w[d.id] = (by_id_w[d.id] or 0) + w
							by_id_c[d.id] = (by_id_c[d.id] or 0) + 1
							hits = hits or {}
							hits[#hits + 1] = { nodeId = nid, id = d.id, weight = w, rolls = { add_r1[k] or 1 } }
						end
					end
				elseif rep then
					local gid = rep + ab
					local d = desired[gid]
					if d then
						local rolls = { r1, r2, r3, r4 }
						local v1 = rolls[d.idx1] or r1 or 1
						local w = d.w1 * v1
						local rlist = { v1 }
						if d.idx2 > 0 and ns >= 2 then
							local v2 = rolls[d.idx2] or r2 or 0
							w = w + d.w2 * v2
							rlist[2] = v2
						end
						score = score + w; hit_cnt = hit_cnt + 1
						by_id_w[d.id] = (by_id_w[d.id] or 0) + w
						by_id_c[d.id] = (by_id_c[d.id] or 0) + 1
						hits = hits or {}
						hits[#hits + 1] = { nodeId = nid, id = d.id, weight = w, rolls = rlist }
					end
				end
			else
				local gid = rep and (rep + ab) or (na > 0 and add_ids[1] or -1)
				if total_spec and total_members[gid] then
					local w = tonumber(total_spec.notableWeight) or 0
					score = score + w; hit_cnt = hit_cnt + 1
					by_id_w[total_spec.id] = (by_id_w[total_spec.id] or 0) + w
					by_id_c[total_spec.id] = (by_id_c[total_spec.id] or 0) + 1
					hits = hits or {}
					hits[#hits + 1] = { nodeId = nid, id = total_spec.id, weight = w }
				end
				local d = desired[gid]
				if d then
					local w = d.w1
					score = score + w; hit_cnt = hit_cnt + 1
					by_id_w[d.id] = (by_id_w[d.id] or 0) + w
					by_id_c[d.id] = (by_id_c[d.id] or 0) + 1
					hits = hits or {}
					hits[#hits + 1] = { nodeId = nid, id = d.id, weight = w }
				end
			end
		end
		if score > 0 or (hit_cnt > 0 and #req_list > 0) then
			local ok = true
			for r = 1, #req_list do
				local rq = req_list[r]
				if (by_id_w[rq.id] or 0) < rq.minW or (by_id_c[rq.id] or 0) < rq.minC then
					ok = false; break
				end
			end
			if ok then
				local ah = 0
				if hits then
					for h = 1, #hits do if alloc_set[hits[h].nodeId] then ah = ah + 1 end end
				end
				matches[#matches + 1] = { seed = seed, score = score, hitCount = hit_cnt, allocHits = ah, hits = hits or {} }
			end
		end
	end
	table.sort(matches, function(a, b)
		if a.score ~= b.score then return a.score > b.score end
		if a.hitCount ~= b.hitCount then return a.hitCount > b.hitCount end
		if a.allocHits ~= b.allocHits then return a.allocHits > b.allocHits end
		return a.seed < b.seed
	end)
	local top = {}
	for i = 1, math.min(top_k, #matches) do top[i] = matches[i] end
	return { supported = true, seedCount = scnt, matchedSeeds = #matches, candidates = top }
end

return M
