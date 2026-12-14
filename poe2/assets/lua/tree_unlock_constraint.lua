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

local function parse_positive_int(raw)
	local n = tonumber(raw)
	if n and n > 0 and n == math.floor(n) then
		return n
	end
	return nil
end

function M.serialize_unlock_constraint(node)
	if type(node) ~= "table" then
		return nil
	end
	local uc = type(node.unlockConstraint) == "table" and node.unlockConstraint or nil
	local req_nodes = {}
	local seen = {}
	if uc and type(uc.nodes) == "table" then
		for _, raw_id in ipairs(uc.nodes) do
			local nid = parse_positive_int(raw_id)
			if nid and not seen[nid] then
				seen[nid] = true
				req_nodes[#req_nodes + 1] = nid
			end
		end
	end
	local asc = (uc and type(uc.ascendancy) == "string") and (uc.ascendancy:gsub("^%s+", ""):gsub("%s+$", "")) or ""
	local vr_out = nil
	if type(node.variantRequirement) == "table" then
		local vr_nid = parse_positive_int(node.variantRequirement.nodeId)
		if vr_nid then
			local vr_eid = parse_positive_int(node.variantRequirement.effectId)
			vr_out = { nodeId = vr_nid }
			if vr_eid then
				vr_out.effectId = vr_eid
			end
		end
	end
	if #req_nodes == 0 and not is_meaningful_asc(asc) and vr_out == nil then
		return nil
	end
	local out = { nodes = req_nodes }
	if is_meaningful_asc(asc) then
		out.ascendancy = asc
	end
	if vr_out ~= nil then
		out.variantRequirement = vr_out
	end
	return out
end

function M.collect_variant_overrides(spec)
	local out = {}
	if type(spec) ~= "table" or type(spec.hashOverrides) ~= "table" then
		return out
	end
	for nid, ov in pairs(spec.hashOverrides) do
		local id_num = parse_positive_int(nid)
		local eid = type(ov) == "table" and parse_positive_int(ov.variantEffectId) or nil
		if id_num and eid then
			out[tostring(id_num)] = eid
		end
	end
	return out
end

function M.attach_tree_state_variants(host, method, result)
	if method ~= "get_tree_state" or type(result) ~= "table" then
		return
	end
	local b = type(host) == "table" and type(host.get_build) == "function"
		and host.get_build({ rebuild = false, optional = true }) or nil
	local variants = M.collect_variant_overrides(b and b.spec or nil)
	if next(variants) ~= nil then
		result.variantOverrides = variants
	end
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
	if type(vr) == "table" then
		local vr_nid = parse_positive_int(vr.nodeId)
		local vr_eid = parse_positive_int(vr.effectId)
		local visible = false
		if vr_nid and vr_eid then
			if extra_alloc_ids == nil and type(spec) == "table" and type(spec.IsNodeVariantVisible) == "function" then
				visible = spec:IsNodeVariantVisible(node) and true or false
			elseif is_node_allocated(spec, vr_nid, extra_alloc_ids) then
				local ov = type(spec) == "table" and type(spec.hashOverrides) == "table" and spec.hashOverrides[vr_nid] or nil
				visible = type(ov) == "table" and parse_positive_int(ov.variantEffectId) == vr_eid
			end
		end
		if not visible then
			return false, {
				ascendancyMismatch = false,
				variantLocked = true,
				requiredVariantNodeId = vr_nid,
				requiredVariantEffectId = vr_eid,
				missingNodeIds = (vr_nid and not is_node_allocated(spec, vr_nid, extra_alloc_ids)) and { vr_nid } or {},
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
		if info.requiredVariantEffectId then
			parts[#parts + 1] = string.format(
				"requires variantRequirement node %s with effectId %s",
				tostring(info.requiredVariantNodeId or "?"),
				tostring(info.requiredVariantEffectId)
			)
		else
			parts[#parts + 1] = string.format(
				"requires selecting a variant on node %s (placeholder node)",
				tostring(info.requiredVariantNodeId or "?")
			)
		end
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
