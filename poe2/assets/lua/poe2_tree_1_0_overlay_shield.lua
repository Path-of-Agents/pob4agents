-- SPDX-License-Identifier: GPL-3.0-only
-- Self-retiring PoE2 1.0 passive tree overlay shield:
--   1. If upstream PoB2 already ships `TreeData/1_0/tree.lua`, retires silently (`retired = true`)
--      and hands full control to upstream.
--   2. Otherwise, when `POB2_TREE_1_0_LUA_PATH` points to a materialized local 1.0 `tree.lua`:
--      - Redirects read-only `io.open("TreeData/1_0/tree.lua", ...)` to the overlay file without
--        writing anything inside the read-only upstream `PoE2/` engine directory.
--      - Registers `"1_0"` in `treeVersionList` / `treeVersions` and promotes `latestTreeVersion`
--        to `"1_0"` immediately after `GameVersions` loads (leaving `"0_1"`..`"0_5"` intact).
--      - Registers 1.0 `-30%` `data.jewelRadii["1_0"]` and missing `data.unarmedWeaponData`
--        entries for playable 1.0 classes Duelist `[3]` and Shadow `[4]` (plus unplayable
--        placeholder Templar `[5]`) right after `Modules/Data` loads so all 10 playable classes
--        compute cleanly.
local M = {}

local TREE_1_0_REL = "TreeData/1_0/tree.lua"

local JEWEL_RADII_1_0 = {
	{ inner = 0, outer = 700, col = "^xBB6600", label = "Small" },
	{ inner = 0, outer = 805, col = "^x66FFCC", label = "Medium" },
	{ inner = 0, outer = 910, col = "^x2222CC", label = "Large" },
	{ inner = 0, outer = 1050, col = "^xC100FF", label = "Very Large" },
	{ inner = 455, outer = 665, col = "^xD35400", label = "Variable" },
	{ inner = 560, outer = 770, col = "^x66FFCC", label = "Variable" },
	{ inner = 665, outer = 875, col = "^x2222CC", label = "Variable" },
	{ inner = 770, outer = 980, col = "^xC100FF", label = "Variable" },
	{ inner = 875, outer = 1085, col = "^x0B9300", label = "Variable" },
	{ inner = 980, outer = 1190, col = "^xFFCC00", label = "Variable" },
	{ inner = 1155, outer = 1365, col = "^xFF6600", label = "Variable" },
	{ inner = 1260, outer = 1470, col = "^x0099FF", label = "Variable" },
}

local state = {
	installed = false,
	active = false,
	retired = false,
	reason = "not_initialized",
	overlayPath = nil,
	versionRegistered = false,
	jewelRadiiPatched = false,
	unarmedPatched = false,
	openRedirectCount = 0,
}

local function trim(s)
	return type(s) == "string" and (s:gsub("^%s+", ""):gsub("%s+$", "")) or ""
end

local function is_truthy_env(name)
	local raw = type(os) == "table" and type(os.getenv) == "function" and os.getenv(name) or nil
	local v = trim(raw):lower()
	return v == "1" or v == "true" or v == "yes" or v == "on"
end

local function norm_rel(p)
	if type(p) ~= "string" then return "" end
	local n = p:gsub("\\", "/"):gsub("^%./+", "")
	return n
end

local function is_read_only_mode(mode)
	if mode == nil then return true end
	return type(mode) == "string" and mode:find("[wa+]") == nil
end

local function register_tree_version_1_0()
	if type(treeVersions) ~= "table" or type(treeVersionList) ~= "table" then
		return false
	end
	if treeVersions["1_0"] == nil then
		treeVersions["1_0"] = { display = "1_0", num = 1.0 }
	end
	local found = false
	for i = 1, #treeVersionList do
		if treeVersionList[i] == "1_0" then
			found = true
			break
		end
	end
	if not found then
		treeVersionList[#treeVersionList + 1] = "1_0"
	end
	latestTreeVersion = "1_0"
	state.versionRegistered = true
	return true
end

local function patch_data_for_1_0()
	if type(data) ~= "table" then return false end
	if type(data.jewelRadii) == "table" and data.jewelRadii["1_0"] == nil then
		local copy = {}
		local base = type(data.jewelRadii["0_1"]) == "table" and #data.jewelRadii["0_1"] > 0 and data.jewelRadii["0_1"] or nil
		if base then
			for i = 1, #base do
				local r = base[i]
				copy[i] = {
					inner = math.floor((tonumber(r.inner) or 0) * 0.7 + 0.5),
					outer = math.floor((tonumber(r.outer) or 0) * 0.7 + 0.5),
					col = r.col,
					label = r.label,
					increased = r.increased,
				}
			end
		else
			for i = 1, #JEWEL_RADII_1_0 do
				local r = JEWEL_RADII_1_0[i]
				copy[i] = { inner = r.inner, outer = r.outer, col = r.col, label = r.label }
			end
		end
		data.jewelRadii["1_0"] = copy
		state.jewelRadiiPatched = true
		if type(data.setJewelRadiiGlobally) == "function" and type(latestTreeVersion) == "string" then
			data.setJewelRadiiGlobally(latestTreeVersion)
		end
	end
	if type(data.unarmedWeaponData) == "table" then
		local base_crit = 0.05
		if type(data.characterConstants) == "table" and type(data.characterConstants["unarmed_base_critical_strike_chance"]) == "number" then
			base_crit = data.characterConstants["unarmed_base_critical_strike_chance"] / 100
		end
		local defaults = {
			[3] = { min = 2, max = 6 }, -- Duelist (1.0 playable)
			[4] = { min = 2, max = 5 }, -- Shadow (1.0 playable)
			[5] = { min = 2, max = 6 }, -- Templar (unplayable 1.0 placeholder)
		}
		for cid, dmg in pairs(defaults) do
			if data.unarmedWeaponData[cid] == nil then
				data.unarmedWeaponData[cid] = {
					type = "None",
					AttackRate = 1.65,
					CritChance = base_crit,
					PhysicalMin = dmg.min,
					PhysicalMax = dmg.max,
				}
				state.unarmedPatched = true
			end
		end
	end
	return true
end

function M.install_pre_launch()
	if state.installed then return state.active end
	state.installed = true

	-- Auto-retire immediately when upstream PoB2 already provides native TreeData/1_0/tree.lua.
	local native_f = io.open(TREE_1_0_REL, "r")
	if native_f then
		native_f:close()
		state.retired = true
		state.active = false
		state.reason = "upstream_native_present"
		return false
	end

	if is_truthy_env("POB2_DISABLE_TREE_1_0_OVERLAY") then
		state.retired = false
		state.active = false
		state.reason = "env_disabled"
		return false
	end

	local raw_path = type(os) == "table" and type(os.getenv) == "function" and os.getenv("POB2_TREE_1_0_LUA_PATH") or nil
	local overlay_path = trim(raw_path)
	if overlay_path == "" then
		state.retired = false
		state.active = false
		state.reason = "env_path_unset"
		return false
	end

	local check_f = io.open(overlay_path, "r")
	if not check_f then
		state.retired = false
		state.active = false
		state.reason = "overlay_file_missing"
		return false
	end
	check_f:close()

	state.active = true
	state.retired = false
	state.reason = "active"
	state.overlayPath = overlay_path

	local orig_io_open = io.open
	io.open = function(path, mode, ...)
		if norm_rel(path) == TREE_1_0_REL and is_read_only_mode(mode) then
			state.openRedirectCount = state.openRedirectCount + 1
			return orig_io_open(overlay_path, mode, ...)
		end
		return orig_io_open(path, mode, ...)
	end

	if type(loadfile) == "function" then
		local orig_loadfile = loadfile
		loadfile = function(path, ...)
			if norm_rel(path) == TREE_1_0_REL then
				state.openRedirectCount = state.openRedirectCount + 1
				return orig_loadfile(overlay_path, ...)
			end
			return orig_loadfile(path, ...)
		end
	end

	if type(LoadModule) == "function" then
		local orig_load_module = LoadModule
		local unpack_fn = unpack or table.unpack
		local function pack_vals(...)
			return { n = select("#", ...), ... }
		end
		LoadModule = function(nm, ...)
			local res = pack_vals(orig_load_module(nm, ...))
			local norm = norm_rel(nm):gsub("%.lua$", "")
			if norm == "GameVersions" then
				register_tree_version_1_0()
			elseif norm == "Modules/Data" then
				patch_data_for_1_0()
			end
			return unpack_fn(res, 1, res.n)
		end
	end

	return true
end

function M.get_diagnostics()
	return {
		installed = state.installed,
		active = state.active,
		retired = state.retired,
		reason = state.reason,
		versionRegistered = state.versionRegistered,
		jewelRadiiPatched = state.jewelRadiiPatched,
		unarmedPatched = state.unarmedPatched,
		openRedirectCount = state.openRedirectCount,
	}
end

return M
