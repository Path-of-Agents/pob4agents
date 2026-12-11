-- SPDX-License-Identifier: GPL-3.0-only
-- Three-state PoE2 Runic Ward hit-model probe (#2146):
--   1. Fast path: call calcs.reducePoolsByDamage on an isolated actor (Life=3, Ward=2, Physical=1).
--      - Life==3, Ward==0 -> "legacy" (Ward consumed before Life and cleared)
--      - Life==2, Ward==2 -> "current" (#2146: Life reduced first; Ward untouched on non-lethal hit)
--   2. Fallback: inspect debug.getinfo(reduce, "S").source when it points to CalcDefence.lua
--      (strip leading '@', read-only inside pcall) to match #2146 vs legacy pool order.
--   3. Fail-closed: if both paths are inconclusive, report status="unknown" + observable warning.
local M = {}

local LEGACY_WARNING_MSG =
	"This engine consumes Runic Ward before Life and clears remaining Ward after a hit. " ..
	"Total EHP and maximum hits involving damage conversion can be inaccurate. " ..
	"Use a PoB2 engine containing upstream fix #2146."

local UNKNOWN_WARNING_MSG =
	"Unable to verify whether this PoB2 engine uses the PoE2 Runic Ward hit model (#2146) " ..
	"or the legacy Ward-before-Life model (live probe and CalcDefence.lua fingerprint were inconclusive). " ..
	"Total EHP and maximum hits involving Runic Ward may be inaccurate."

local function sanitize_err(err)
	local text = tostring(err or "unknown error"):gsub("[\r\n]+", " ")
	if #text > 160 then
		return text:sub(1, 160) .. "..."
	end
	return text
end

local function make_warning(status, detail)
	if status == "legacy" then
		return {
			issue = "#2146",
			code = "legacy_runic_ward",
			severity = "warning",
			status = "legacy",
			message = LEGACY_WARNING_MSG,
		}
	end
	if status == "unknown" then
		local msg = UNKNOWN_WARNING_MSG
		if type(detail) == "string" and detail ~= "" then
			msg = "Runic Ward engine model probe failed (" .. sanitize_err(detail) .. "). " ..
				"Total EHP and maximum hits involving Runic Ward may be inaccurate."
		end
		return {
			issue = "#2146",
			code = "runic_ward_model_unknown",
			severity = "warning",
			status = "unknown",
			message = msg,
		}
	end
	return nil
end

local function probe_fast_path(reduce)
	local actor = {
		output = {
			Life = 3, LifeRecoverable = 3, Ward = 2, EnergyShieldRecoveryCap = 0,
			PhysicalEnergyShieldBypass = 0, PhysicalMindOverMatter = 0, sharedMindOverMatter = 0,
			preventedLifeLoss = 0, preventedLifeLossTotal = 0,
		},
		modDB = { Flag = function() return false end, Sum = function() return 0 end },
	}
	local ok, after = pcall(reduce, nil, { Physical = 1 }, actor)
	if not ok or type(after) ~= "table" then
		return nil
	end
	if after.Life == 3 and after.Ward == 0 then
		return "legacy"
	end
	if after.Life == 2 and after.Ward == 2 then
		return "current"
	end
	return nil
end

local function open_relative_from(base_dir, rel_path)
	if type(base_dir) ~= "string" or base_dir == "" then
		return nil
	end
	return io.open(base_dir .. "/" .. rel_path, "rb")
end

local function read_calc_defence_source(reduce)
	if type(debug) ~= "table" or type(debug.getinfo) ~= "function" then
		return nil
	end
	local ok_info, info = pcall(debug.getinfo, reduce, "S")
	if not ok_info or type(info) ~= "table" or type(info.source) ~= "string" then
		return nil
	end
	local src = info.source
	if src:sub(1, 1) ~= "@" then
		return nil
	end
	local file_path = src:sub(2)
	if file_path == "" or not file_path:gsub("\\", "/"):lower():match("calcdefence%.lua$") then
		return nil
	end
	local ok_read, content = pcall(function()
		local f = io.open(file_path, "rb")
		local is_abs = file_path:match("^[/\\]") or file_path:match("^[A-Za-z]:")
		if not f and not is_abs then
			if type(arg) == "table" then
				f = open_relative_from(arg[1], file_path)
			end
			if not f and type(GetScriptPath) == "function" then
				local ok_sp, sp = pcall(GetScriptPath)
				if ok_sp then
					f = open_relative_from(sp, file_path)
				end
			end
		end
		if not f then return nil end
		local text = f:read("*a")
		f:close()
		return text
	end)
	if not ok_read or type(content) ~= "string" or content == "" then
		return nil
	end
	return content
end

local function probe_source_fingerprint(reduce)
	local content = read_calc_defence_source(reduce)
	if not content then
		return nil
	end
	local fn_start = content:find("function%s+calcs%.reducePoolsByDamage%s*%(")
		or content:find("reducePoolsByDamage%s*=%s*function%s*%(")
	if not fn_start then
		return nil
	end
	local slice = content:sub(fn_start, fn_start + 16000)
	local next_local_fn = slice:find("\nlocal%s+function%s+", 40)
	local next_global_fn = slice:find("\nfunction%s+", 40)
	local next_fn = (next_local_fn and next_global_fn) and math.min(next_local_fn, next_global_fn)
		or next_local_fn or next_global_fn
	if next_fn then
		slice = slice:sub(1, next_fn)
	end
	local pos_before_es = slice:find("damageRemaindersBeforeES%[", 1)
	local pos_life = slice:find("if%s+life%s*>%s*0%s+then", 1)
	local pos_ward_first = slice:find("if%s+ward%s*>%s*0", 1)
	local pos_ward_after_life = pos_life and slice:find("if%s+ward%s*>%s*0", pos_life) or nil
	local ward_before_es = pos_ward_first ~= nil and pos_before_es ~= nil and pos_ward_first < pos_before_es
	local ward_after_life = pos_ward_after_life ~= nil and pos_life ~= nil and pos_ward_after_life > pos_life
	local has_life_minus_one = pos_life ~= nil and slice:find("life%s*%-%s*1", pos_life) ~= nil
	local has_runic_ward_loss = pos_life ~= nil and slice:find("%.runicWard%s*=", pos_life) ~= nil
	local has_restore_ward = slice:find("Ward%s*=%s*restoreWard", 1) ~= nil
	if ward_after_life and (has_life_minus_one or has_runic_ward_loss) and not ward_before_es then
		return "current"
	end
	if ward_before_es and (has_restore_ward or not ward_after_life) then
		return "legacy"
	end
	return nil
end

function M.create(host)
	local probed_reducer, cached_status, cached_method

	local function inspect()
		local build = host.get_build({ rebuild = false, optional = true })
		local tab = type(build) == "table" and build.calcsTab or nil
		local ward_val = type(tab) == "table" and type(tab.mainOutput) == "table"
			and tonumber(tab.mainOutput.Ward) or 0
		if not (ward_val and ward_val > 0) then
			return { active = false, method = "inactive" }, nil
		end
		local reduce = type(tab.calcs) == "table" and tab.calcs.reducePoolsByDamage or nil
		if type(reduce) ~= "function" then
			return { active = true, status = "unknown", method = "inconclusive" }, make_warning("unknown")
		end
		if probed_reducer ~= reduce then
			local status = probe_fast_path(reduce)
			local method = "probe"
			if not status then
				status = probe_source_fingerprint(reduce)
				method = status and "source_fingerprint" or "inconclusive"
			end
			probed_reducer = reduce
			cached_status = status or "unknown"
			cached_method = method
		end
		return {
			active = true,
			status = cached_status,
			method = cached_method,
		}, make_warning(cached_status)
	end

	return {
		inspect = inspect,
		make_error_fallback = function(err)
			return { active = false, status = "unknown", method = "inconclusive" }, make_warning("unknown", err)
		end,
	}
end

return M
