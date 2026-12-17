-- SPDX-License-Identifier: GPL-3.0-only
-- Read-only Knight Summon Squire [Squire] ItemSet inspector for list_items.
-- Attaches `squireItemSets` ONLY when at least one `[Squire]` ItemSet exists (0-drift on non-Squire).
local H = require("pob_host")
local get_build = H.get_build
local M = {}

local SQUIRE_SLOT_NAMES = { "Weapon 1", "Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots" }

local function is_squire_item_set_title(title)
	if type(title) ~= "string" then return false end
	local trimmed = title:match("^%s*(.-)%s*$")
	if #trimmed < 8 or trimmed:sub(1, 8):lower() ~= "[squire]" then return false end
	if #trimmed == 8 then return true end
	local b = trimmed:byte(9)
	return b == 32 or b == 9 or b == 58 or b == 45
end

local function handle_list_items(params, bridge_dispatcher)
	local out = bridge_dispatcher("list_items", params or {})
	if type(out) ~= "table" then return out end
	local ok_b, build = pcall(get_build, { rebuild = false, optional = true })
	if not ok_b or type(build) ~= "table" or not build.itemsTab then return out end
	local tab = build.itemsTab
	if type(tab.itemSetOrderList) ~= "table" or type(tab.itemSets) ~= "table" then return out end
	local squire_sets = {}
	for _, set_id in ipairs(tab.itemSetOrderList) do
		local iset = tab.itemSets[set_id]
		if type(iset) == "table" and is_squire_item_set_title(iset.title) then
			local slots = {}
			for _, sname in ipairs(SQUIRE_SLOT_NAMES) do
				local slot_obj = iset[sname]
				local iid = type(slot_obj) == "table" and tonumber(slot_obj.selItemId) or 0
				if iid and iid > 0 then
					slots[#slots + 1] = { name = sname, selItemId = iid }
				end
			end
			squire_sets[#squire_sets + 1] = { id = set_id, title = iset.title, slots = slots }
		end
	end
	if #squire_sets > 0 then
		out.squireItemSets = squire_sets
	end
	return out
end

M.rpc_handlers = {
	list_items = handle_list_items,
}

return M
