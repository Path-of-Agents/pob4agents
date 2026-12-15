-- SPDX-License-Identifier: GPL-3.0-only
-- Self-retiring PoE2 1.0 passive point & 3-weapon-set pointDisplay shield:
--   1. Wraps PassiveSpec:CountAllocNodes when upstream PoB2 counts `isFreeAllocate` nodes
--      (e.g. Master at Arms free Weapon Mastery nodes) toward weaponSet1Used/2/3, which
--      overflows WS1/WS2 30-pt caps and under-counts normalPassives by 1.
--   2. Re-parses PoE2 `pointDisplay.str` on get_build_info when 3 weapon sets produce 5
--      `used / max` pairs (`passives`, `WS1`, `WS2`, `WS3`, `ascendancy`), preventing
--      bridge.lua's 4-pair parser from assigning WS3 (e.g. 24/30 or 0/30) to ascUsed/ascMax.
local M = {}

local function strip_escapes(s)
	if type(s) ~= "string" then return "" end
	return (s:gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", ""))
end

local function parse_display_pairs(display)
	local pairs_ = {}
	if type(display) ~= "string" or display == "" or #display > 2048 then return pairs_ end
	for u, m in strip_escapes(display):gmatch("(%d+)%s*/%s*(%d+)") do
		pairs_[#pairs_ + 1] = { tonumber(u), tonumber(m) }
	end
	return pairs_
end

local function normalize_points_table(pts)
	if type(pts) ~= "table" then return end
	local pairs_ = parse_display_pairs(pts.display)
	if #pairs_ < 5 then return end
	pts.used = pairs_[1][1]
	pts.usedMax = pairs_[1][2]
	local ws = {}
	for i = 2, #pairs_ - 1 do
		ws[#ws + 1] = { used = pairs_[i][1], max = pairs_[i][2] }
	end
	pts.weaponSets = ws
	pts.ascUsed = pairs_[#pairs_][1]
	pts.ascMax = pairs_[#pairs_][2]
end

local function probe_upstream_excludes_free_ws(cls)
	local probe_spec = setmetatable({
		tree = {},
		allocNodes = {
			[1] = {
				id = 1,
				type = "Notable",
				ascendancyName = "Master at Arms",
				isFreeAllocate = true,
				allocMode = 1,
			},
			[2] = {
				id = 2,
				type = "Notable",
				ascendancyName = "Master at Arms",
				isFreeAllocate = true,
				allocMode = 2,
			},
			[3] = {
				id = 3,
				type = "Notable",
				ascendancyName = "Master at Arms",
				isFreeAllocate = true,
				allocMode = 3,
			},
		},
	}, { __index = cls })
	local ok, used, asc, _sec, _sockets, ws1, ws2, ws3 = pcall(cls.CountAllocNodes, probe_spec)
	return ok and used == 0 and asc == 0 and ws1 == 0 and ws2 == 0 and ws3 == 0
end

function M.create(resolve_tab_class)
	local state = {
		installed = false,
		upstreamFixed = false,
	}

	local function ensure_hooks()
		local cls = resolve_tab_class(PassiveSpecClass, "spec", "PassiveSpec")
		if type(cls) ~= "table" or type(cls.CountAllocNodes) ~= "function" then
			return false
		end
		if cls._pob2_free_ws_count_shield then
			state.installed = true
			return true
		end
		if cls._pob2_free_ws_count_upstream_fixed or probe_upstream_excludes_free_ws(cls) then
			cls._pob2_free_ws_count_upstream_fixed = true
			state.installed = false
			state.upstreamFixed = true
			return false
		end
		cls.CountAllocNodes = function(self)
			local used, ascUsed, secondaryAscUsed, sockets = 0, 0, 0, 0
			local weaponSet1Used, weaponSet2Used, weaponSet3Used = 0, 0, 0
			local secMap = type(self.tree) == "table" and self.tree.secondaryAscendNameMap or nil
			for _, node in pairs(self.allocNodes or {}) do
				if type(node) == "table"
					and node.type ~= "ClassStart"
					and node.type ~= "AscendClassStart"
					and not node.isFreeAllocate
				then
					if node.ascendancyName then
						if not node.isMultipleChoiceOption then
							if secMap and secMap[node.ascendancyName] then
								secondaryAscUsed = secondaryAscUsed + 1
							else
								ascUsed = ascUsed + 1
							end
						end
					else
						used = used + 1
					end
					if node.allocMode == 1 then
						weaponSet1Used = weaponSet1Used + 1
					elseif node.allocMode == 2 then
						weaponSet2Used = weaponSet2Used + 1
					elseif node.allocMode == 3 then
						weaponSet3Used = weaponSet3Used + 1
					end
					if node.type == "Socket" then
						sockets = sockets + 1
					end
				end
			end
			return used, ascUsed, secondaryAscUsed, sockets, weaponSet1Used, weaponSet2Used, weaponSet3Used
		end
		cls._pob2_free_ws_count_shield = true
		state.installed = true
		state.upstreamFixed = false
		return true
	end

	local function attach_diagnostics(_method, result)
		if type(result) ~= "table" then return end
		if type(result.points) == "table" then
			normalize_points_table(result.points)
		end
		if type(result.buildInfo) == "table" and type(result.buildInfo.points) == "table" then
			normalize_points_table(result.buildInfo.points)
		end
	end

	local function get_diagnostics()
		return {
			installed = state.installed,
			upstreamFixed = state.upstreamFixed,
		}
	end

	return {
		ensure_hooks = ensure_hooks,
		attach_diagnostics = attach_diagnostics,
		get_diagnostics = get_diagnostics,
	}
end

return M
