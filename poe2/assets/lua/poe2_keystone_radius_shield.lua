-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 From Nothing keystone-radius shield:
--   PassiveSpec:NodeInKeystoneRadius and :NodesInIntuitiveLeapLikeRadius index
--   nodesInRadius[radiusIndex] without checking that the jewel has a radius. A From Nothing jewel
--   whose item text has no `Radius:` line therefore crashes every load and tree edit with
--   `attempt to index a nil value` or `bad argument #1 to 'pairs'` (upstream PoB2, still unguarded
--   on master and dev). The shield treats a missing radius as "nothing in radius", the same way
--   the Intuitive Leap branches beside them do, and reports the jewel so the user can fix it.
local M = {}

function M.create()
	local st = { installed = false, warnings = {} }

	local function record_missing_radius(keystone_names)
		local names = {}
		for name in pairs(type(keystone_names) == "table" and keystone_names or {}) do
			names[#names + 1] = tostring(name)
		end
		table.sort(names)
		local key = table.concat(names, ",")
		for i = 1, #st.warnings do
			if st.warnings[i].keystones == key then return end
		end
		st.warnings[#st.warnings + 1] = {
			issue = "#from-nothing-radius",
			code = "keystone_jewel_radius_missing",
			severity = "warning",
			keystones = key,
			message = string.format(
				"A From Nothing jewel (keystone: %s) has no `Radius:` line, so passives it would let you allocate without a connection were ignored and may have been dropped. Add the jewel's `Radius:` line to its item text.",
				key ~= "" and key or "unknown"
			),
		}
	end

	local function passive_spec_class()
		local classes = type(common) == "table" and type(common.classes) == "table" and common.classes or nil
		if not classes then return nil end
		if classes.PassiveSpec == nil and type(LoadModule) == "function" then
			pcall(LoadModule, "Classes/PassiveSpec")
		end
		return classes.PassiveSpec
	end

	-- Every new, loaded or imported build goes through the build mode's Init, so warnings from the
	-- previous build never ride along on later calls.
	local function wrap_build_init_reset()
		local modes = type(launch) == "table" and type(launch.main) == "table" and launch.main.modes or nil
		local build = type(modes) == "table" and modes.BUILD or nil
		if type(build) ~= "table" or type(build.Init) ~= "function" or build._pob2_keystone_radius_reset then return end
		local orig_init = build.Init
		-- Same arity as buildMode:Init: bridge.lua's startup check counts its parameters.
		build.Init = function(self, dbFileName, buildName, buildXML, convertBuild, importLink)
			st.warnings = {}
			return orig_init(self, dbFileName, buildName, buildXML, convertBuild, importLink)
		end
		build._pob2_keystone_radius_reset = true
	end

	local function wrap_passive_spec()
		local cls = passive_spec_class()
		if type(cls) ~= "table" or type(cls.NodeInKeystoneRadius) ~= "function" then return false end
		if cls._pob2_keystone_radius_shield then
			st.installed = true
			return true
		end
		local orig = cls.NodeInKeystoneRadius
		cls.NodeInKeystoneRadius = function(self, keystoneNames, nodeId, radiusIndex)
			if radiusIndex == nil then
				-- Item.lua gives every jewel an empty fromNothingKeystones table; only a real one warns.
				if type(keystoneNames) == "table" and next(keystoneNames) ~= nil then
					record_missing_radius(keystoneNames)
				end
				return false
			end
			return orig(self, keystoneNames, nodeId, radiusIndex)
		end
		if type(cls.NodesInIntuitiveLeapLikeRadius) == "function" then
			local orig_leap = cls.NodesInIntuitiveLeapLikeRadius
			cls.NodesInIntuitiveLeapLikeRadius = function(self, node)
				local jewel_id = type(node) == "table" and type(self.jewels) == "table" and self.jewels[node.id] or nil
				local item = type(jewel_id) == "number" and jewel_id > 0 and type(self.GetJewel) == "function"
					and self:GetJewel(jewel_id) or nil
				local jd = type(item) == "table" and item.jewelData or nil
				if type(jd) == "table" and jd.fromNothingKeystone and item.jewelRadiusIndex == nil then
					-- With no radius the original finds nothing for Intuitive Leap either.
					record_missing_radius(jd.fromNothingKeystones)
					return {}
				end
				return orig_leap(self, node)
			end
		end
		cls._pob2_keystone_radius_shield = true
		st.installed = true
		return true
	end

	return {
		ensure_hooks = function()
			wrap_build_init_reset()
			wrap_passive_spec()
		end,
		get_warnings = function()
			return st.warnings
		end,
		snapshot_warnings = function()
			local copy = {}
			for i = 1, #st.warnings do copy[i] = st.warnings[i] end
			return copy
		end,
		restore_warnings = function(saved)
			local next_w = {}
			if type(saved) == "table" then
				for i = 1, #saved do next_w[i] = saved[i] end
			end
			st.warnings = next_w
		end,
		get_diagnostics = function()
			return { installed = st.installed, warningCount = #st.warnings, warnings = st.warnings }
		end,
	}
end

return M
