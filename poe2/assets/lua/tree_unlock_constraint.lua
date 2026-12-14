-- SPDX-License-Identifier: GPL-3.0-only
-- Shared PoE2 passive-tree `unlockConstraint` (and upstream `variantRequirement`) predicate.
-- Single source of truth for `tree_topology_kernel.lua`, `node_power_kernel.lua`, and `tree_eval_kernel.lua`.
local M = {}

local function trim_lower(s)
	if type(s) ~= "string" then
		return ""
	end
	return (s:gsub("^%s+", ""):gsub("%s+$", "")):lower()
end

local function is_meaningful_asc(s)
	local low = trim_lower(s)
	return low ~= "" and low ~= "none"
end

function M.serialize_unlock_constraint(node)
	if type(node) ~= "table" or type(node.unlockConstraint) ~= "table" then
		return nil
	end
	local uc = node.unlockConstraint
	local req_nodes = {}
	local seen = {}
	if type(uc.nodes) == "table" then
		for _, raw_id in ipairs(uc.nodes) do
			local nid = tonumber(raw_id)
			if nid and nid > 0 and nid == math.floor(nid) and not seen[nid] then
				seen[nid] = true
				req_nodes[#req_nodes + 1] = nid
			end
		end
	end
	local asc = type(uc.ascendancy) == "string" and (uc.ascendancy:gsub("^%s+", ""):gsub("%s+$", "")) or ""
	if #req_nodes == 0 and not is_meaningful_asc(asc) then
		return nil
	end
	local out = { nodes = req_nodes }
	if is_meaningful_asc(asc) then
		out.ascendancy = asc
	end
	return out
end

local function resolve_asc_aliases(tree, raw_name)
	local out = {}
	local low = trim_lower(raw_name)
	if not is_meaningful_asc(low) then
		return out
	end
	out[low] = true
	if type(tree) ~= "table" then
		return out
	end
	local function add_entry(entry)
		if type(entry) ~= "table" then
			return
		end
		local ac = type(entry.ascendClass) == "table" and entry.ascendClass or entry
		if type(ac.name) == "string" and is_meaningful_asc(ac.name) then
			out[trim_lower(ac.name)] = true
		end
		if type(ac.id) == "string" and is_meaningful_asc(ac.id) then
			out[trim_lower(ac.id)] = true
		end
		if type(ac.internalId) == "string" and is_meaningful_asc(ac.internalId) then
			out[trim_lower(ac.internalId)] = true
		end
		if type(ac.replace) == "string" and is_meaningful_asc(ac.replace) then
			out[trim_lower(ac.replace)] = true
		end
	end
	if type(tree.internalAscendNameMap) == "table" then
		for k, v in pairs(tree.internalAscendNameMap) do
			if trim_lower(k) == low then
				add_entry(v)
			end
		end
	end
	if type(tree.ascendNameMap) == "table" then
		for k, v in pairs(tree.ascendNameMap) do
			if trim_lower(k) == low then
				add_entry(v)
			end
		end
	end
	return out
end

function M.collect_active_ascendancy_keys(spec)
	local keys = {}
	if type(spec) ~= "table" then
		return keys
	end
	local function add_key(val)
		local low = trim_lower(val)
		if is_meaningful_asc(low) then
			keys[low] = true
		end
	end
	add_key(spec.curAscendClassName)
	add_key(spec.curAscendClassBaseName)
	local ac = spec.curAscendClass
	if type(ac) == "table" then
		add_key(ac.name)
		add_key(ac.id)
		add_key(ac.internalId)
		add_key(ac.replace)
	end
	if spec.curAscendClassId and spec.curAscendClassId ~= 0
		and type(spec.curClass) == "table" and type(spec.curClass.classes) == "table" then
		local entry = spec.curClass.classes[spec.curAscendClassId]
		if type(entry) == "table" then
			add_key(entry.name)
			add_key(entry.id)
			add_key(entry.internalId)
			add_key(entry.replace)
		end
	end
	return keys
end

function M.ascendancy_matches(spec, required_asc)
	if not is_meaningful_asc(required_asc) then
		return true
	end
	local active = M.collect_active_ascendancy_keys(spec)
	if next(active) == nil then
		return false
	end
	local target_aliases = resolve_asc_aliases(spec and spec.tree or nil, required_asc)
	for k in pairs(target_aliases) do
		if active[k] then
			return true
		end
	end
	return false
end

local function is_node_allocated(spec, nid, extra_alloc_ids)
	if type(spec) == "table" then
		if type(spec.allocNodes) == "table" and spec.allocNodes[nid] ~= nil then
			return true
		end
		if type(spec.nodes) == "table" and type(spec.nodes[nid]) == "table" and spec.nodes[nid].alloc then
			return true
		end
	end
	if type(extra_alloc_ids) == "table" and extra_alloc_ids[nid] == true then
		local req_nd = type(spec) == "table" and type(spec.nodes) == "table" and spec.nodes[nid] or nil
		if type(req_nd) == "table" and is_meaningful_asc(req_nd.ascendancyName) then
			return M.ascendancy_matches(spec, req_nd.ascendancyName)
		end
		return true
	end
	return false
end

function M.is_node_unlocked(spec, node, extra_alloc_ids)
	if type(node) ~= "table" then
		return true, nil
	end
	local uc = node.unlockConstraint
	if type(uc) == "table" then
		local req_asc = type(uc.ascendancy) == "string" and (uc.ascendancy:gsub("^%s+", ""):gsub("%s+$", "")) or nil
		local asc_mismatch = is_meaningful_asc(req_asc) and (not M.ascendancy_matches(spec, req_asc)) or false
		local missing = {}
		if type(uc.nodes) == "table" then
			for _, raw_id in ipairs(uc.nodes) do
				local rid = tonumber(raw_id)
				if rid and not is_node_allocated(spec, rid, extra_alloc_ids) then
					missing[#missing + 1] = rid
				end
			end
		end
		if asc_mismatch or #missing > 0 then
			return false, {
				ascendancyMismatch = asc_mismatch,
				requiredAscendancy = is_meaningful_asc(req_asc) and req_asc or nil,
				missingNodeIds = missing,
			}
		end
	end
	local vr = node.variantRequirement
	if type(vr) == "table" and type(spec) == "table" and type(spec.IsNodeVariantVisible) == "function" then
		if not vr.effectId or not spec:IsNodeVariantVisible(node) then
			return false, {
				ascendancyMismatch = false,
				variantLocked = true,
				requiredVariantEffectId = vr.effectId,
				missingNodeIds = type(vr.nodeId) == "number" and { vr.nodeId } or {},
			}
		end
	end
	return true, nil
end

function M.format_lock_reason(spec, node, info)
	local nid = type(node) == "table" and (node.id or node.skill) or "?"
	local nname = type(node) == "table" and tostring(node.dn or node.name or nid) or tostring(nid)
	local parts = {}
	if type(info) == "table" and info.ascendancyMismatch and info.requiredAscendancy then
		local cur_asc = (type(spec) == "table" and type(spec.curAscendClassName) == "string" and spec.curAscendClassName ~= "")
			and spec.curAscendClassName or "None"
		parts[#parts + 1] = string.format("requires ascendancy '%s' (current: '%s')", tostring(info.requiredAscendancy), cur_asc)
	end
	if type(info) == "table" and info.variantLocked then
		parts[#parts + 1] = string.format("requires variant effect %s", tostring(info.requiredVariantEffectId or "?"))
	end
	if type(info) == "table" and type(info.missingNodeIds) == "table" and #info.missingNodeIds > 0 then
		local labels = {}
		local nodes_tbl = type(spec) == "table" and type(spec.nodes) == "table" and spec.nodes or {}
		for _, mid in ipairs(info.missingNodeIds) do
			local mnd = nodes_tbl[mid]
			local mname = type(mnd) == "table" and (mnd.dn or mnd.name) or nil
			if type(mname) == "string" and mname ~= "" then
				labels[#labels + 1] = string.format("%d (%s)", mid, mname)
			else
				labels[#labels + 1] = tostring(mid)
			end
		end
		parts[#parts + 1] = "missing prerequisite node(s) [" .. table.concat(labels, ", ") .. "]"
	end
	local detail = #parts > 0 and table.concat(parts, "; ") or "unlockConstraint not satisfied"
	return string.format("node %s (%s) is locked by unlockConstraint: %s", tostring(nid), nname, detail)
end

return M
