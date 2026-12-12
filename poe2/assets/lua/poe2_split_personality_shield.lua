-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 1.0 Split Personality alternate-class-start jewel sync shield:
--   1. Extracts `Jewel <nodeId>` slot assignments from top-level `<Slot>` plus ONLY the active
--      `<ItemSet>` matching `activeItemSet` (fallback to the first `<ItemSet>` if absent/unmatched),
--      isolated per `ItemsTab` instance so multi-ItemSet / cross-build loads never bleed.
--   2. Before `PassiveSpec:Load` resolves tree connectivity, pre-fills `self.jewels[nodeId]` ONLY
--      when `owner == self.build.itemsTab` and the `<Spec>` XML does NOT explicitly declare a
--      `<Socket nodeId="..."/>` (including `itemId="0"` empty sockets).
--   3. Exposes active `AlternateClassStart` start node IDs for `get_tree_state` diagnostics.
local M = {}

local function collect_active_xml_jewel_slots(xml)
	local slots = {}
	if type(xml) ~= "table" then return slots end
	local function apply_slot(node)
		if type(node) ~= "table" or node.elem ~= "Slot" or type(node.attrib) ~= "table" then return end
		local sn = node.attrib.name
		local nid = type(sn) == "string" and tonumber(sn:match("^Jewel (%d+)$")) or nil
		local iid = tonumber(node.attrib.itemId)
		if nid and iid then slots[nid] = (iid > 0) and iid or nil end
	end
	local active_id = type(xml.attrib) == "table" and tonumber(xml.attrib.activeItemSet) or nil
	local first_set, chosen_set = nil, nil
	for _, node in ipairs(xml) do
		if type(node) == "table" and node.elem == "Slot" then
			apply_slot(node)
		elseif type(node) == "table" and node.elem == "ItemSet" then
			first_set = first_set or node
			if active_id and type(node.attrib) == "table" and tonumber(node.attrib.id) == active_id then
				chosen_set = node
			end
		end
	end
	for _, child in ipairs(chosen_set or first_set or {}) do
		apply_slot(child)
	end
	return slots
end

local function collect_explicit_spec_sockets(xml)
	local explicit = {}
	local function mark(node)
		local nid = type(node) == "table" and node.elem == "Socket" and type(node.attrib) == "table"
			and tonumber(node.attrib.nodeId) or nil
		if nid then explicit[nid] = true end
	end
	for _, node in ipairs(type(xml) == "table" and xml or {}) do
		if type(node) == "table" and node.elem == "Sockets" then
			for _, child in ipairs(node) do mark(child) end
		else
			mark(node)
		end
	end
	return explicit
end

function M.collect_alternate_class_start_nodes(spec)
	local start_map = type(spec) == "table" and type(spec.tree) == "table" and spec.tree.classStartNodeNameMap or nil
	if type(start_map) ~= "table" then return {} end
	local seen, out = {}, {}
	local function add_class(name)
		local sid = type(name) == "string" and name ~= "" and start_map[name] or nil
		if type(sid) == "number" and not seen[sid] then
			seen[sid] = true
			out[#out + 1] = sid
		end
	end
	if type(spec.jewels) == "table" and type(spec.allocNodes) == "table" and type(spec.GetJewel) == "function" then
		for sid, iid in pairs(spec.jewels) do
			if spec.allocNodes[sid] then
				local ok, item = pcall(spec.GetJewel, spec, iid)
				add_class(
					ok and type(item) == "table" and type(item.jewelData) == "table"
						and item.jewelData.alternateClassStart or nil
				)
			end
		end
	end
	if type(spec.allocNodes) == "table" then
		for _, node in pairs(spec.allocNodes) do
			local ml = type(node) == "table" and node.modList or nil
			if type(ml) == "table" and type(ml.List) == "function" then
				local ok, list = pcall(ml.List, ml, nil, "AlternateClassStart")
				if ok and type(list) == "table" then
					for _, name in ipairs(list) do add_class(name) end
				end
			end
		end
	end
	table.sort(out)
	return out
end

function M.create(resolve_tab_class, host)
	local xml_jewel_slots = nil

	local function record_items_xml(items_tab, xml)
		xml_jewel_slots = { owner = items_tab, slots = collect_active_xml_jewel_slots(xml) }
	end

	local function ensure_hooks()
		local cls = resolve_tab_class(PassiveSpecClass, "spec", "PassiveSpec")
		if type(cls) ~= "table" or type(cls.Load) ~= "function" then return false end
		if cls._pob2_jewel_slot_sync_shield then return true end
		local orig_load = cls.Load
		cls.Load = function(self, xml, dbFileName)
			local slot_ctx = xml_jewel_slots
			local items_tab = type(self) == "table" and type(self.build) == "table" and self.build.itemsTab or nil
			if type(slot_ctx) == "table" then
				if items_tab == nil or slot_ctx.owner ~= items_tab then
					xml_jewel_slots = nil
				elseif type(items_tab.items) == "table" and type(self.jewels) == "table" then
					local explicit = collect_explicit_spec_sockets(xml)
					for nid, iid in pairs(slot_ctx.slots) do
						if iid > 0 and items_tab.items[iid] and not explicit[nid] and self.jewels[nid] == nil then
							self.jewels[nid] = iid
						end
					end
				end
			end
			return orig_load(self, xml, dbFileName)
		end
		cls._pob2_jewel_slot_sync_shield = true
		return true
	end

	local function attach_diagnostics(method, result)
		if method ~= "get_tree_state" or type(result) ~= "table" then return end
		local b = type(host) == "table" and type(host.get_build) == "function"
			and host.get_build({ rebuild = false, optional = true }) or nil
		local alt_starts = M.collect_alternate_class_start_nodes(b and b.spec or nil)
		if #alt_starts > 0 then
			result.alternateClassStartNodes = alt_starts
		end
	end

	return {
		record_items_xml = record_items_xml,
		ensure_hooks = ensure_hooks,
		attach_diagnostics = attach_diagnostics,
		collect_alternate_class_start_nodes = M.collect_alternate_class_start_nodes,
	}
end

return M
