-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 UTF-8 Item Name Preservation Shield:
--   Upstream PoB2 Modules/Common.lua `sanitiseText` blindly applies single-byte Windows-1252
--   replacements (`\150` -> `-`, `\228` -> `a`, `[\128-\255]` -> `?`) across UTF-8 strings.
--   While `ItemsTab:Load` calls `Item:ParseRaw` directly (preserving CJK rare names like
--   `乱世 保身`), `Item:new(raw)` (used by `add_item` / rune cloning) calls `sanitiseText(raw)`,
--   corrupting valid UTF-8 multi-byte sequences into `a??a?- a?????`.
--   This self-retiring shield preserves all upstream markup stripping, Unicode dash/bullet
--   normalization, Latin-accented unique name folding (e.g. Mjölner -> Mjolner), and
--   Windows-1252 fallbacks for invalid UTF-8 bytes, while preserving valid UTF-8 sequences.
local M = {}

local PROBE_CJK = "\228\185\177\228\184\150 \228\191\157\232\186\171"

local function is_truthy_env(name)
	local raw = type(os) == "table" and type(os.getenv) == "function" and os.getenv(name) or nil
	if type(raw) ~= "string" then return false end
	local v = raw:gsub("^%s+", ""):gsub("%s+$", ""):lower()
	return v == "1" or v == "true" or v == "yes" or v == "on"
end

local function utf8_seq_len(s, i, n)
	local b1 = s:byte(i)
	if b1 < 0x80 then return 1 end
	if b1 >= 0xC2 and b1 <= 0xDF and i + 1 <= n then
		local b2 = s:byte(i + 1)
		if b2 >= 0x80 and b2 <= 0xBF then return 2 end
	elseif b1 >= 0xE0 and b1 <= 0xEF and i + 2 <= n then
		local b2, b3 = s:byte(i + 1), s:byte(i + 2)
		local b2_ok = (b1 == 0xE0 and b2 >= 0xA0 and b2 <= 0xBF)
			or (b1 == 0xED and b2 >= 0x80 and b2 <= 0x9F)
			or (b1 ~= 0xE0 and b1 ~= 0xED and b2 >= 0x80 and b2 <= 0xBF)
		if b2_ok and b3 >= 0x80 and b3 <= 0xBF then return 3 end
	elseif b1 >= 0xF0 and b1 <= 0xF4 and i + 3 <= n then
		local b2, b3, b4 = s:byte(i + 1), s:byte(i + 2), s:byte(i + 3)
		local b2_ok = (b1 == 0xF0 and b2 >= 0x90 and b2 <= 0xBF)
			or (b1 == 0xF4 and b2 >= 0x80 and b2 <= 0x8F)
			or (b1 >= 0xF1 and b1 <= 0xF3 and b2 >= 0x80 and b2 <= 0xBF)
		if b2_ok and b3 >= 0x80 and b3 <= 0xBF and b4 >= 0x80 and b4 <= 0xBF then return 4 end
	end
	return 0
end

local function utf8_safe_sanitise(text)
	if not text then return nil end
	if type(text) ~= "string" or not text:find("[\128-\255<]") then
		return text
	end
	local s = text
		:gsub("%b<>", "")
		:gsub("\226\128\144", "-")
		:gsub("\226\128\145", "-")
		:gsub("\226\128\146", "-")
		:gsub("\226\128\147", "-")
		:gsub("\226\128\148", "-")
		:gsub("\226\128\149", "-")
		:gsub("\226\136\146", "-")
		:gsub("\226\128\162 ?", "")
		:gsub("\195\164", "a")
		:gsub("\195\182", "o")
		:gsub("\195\173", "i")
		:gsub("\195\179", "o")
	if not s:find("[\128-\255]") then
		return s
	end
	local out, i, n = {}, 1, #s
	while i <= n do
		local b = s:byte(i)
		if b < 0x80 then
			local j = s:find("[\128-\255]", i)
			if not j then
				out[#out + 1] = s:sub(i)
				break
			end
			out[#out + 1] = s:sub(i, j - 1)
			i = j
		else
			local seq_len = utf8_seq_len(s, i, n)
			if seq_len > 0 then
				out[#out + 1] = s:sub(i, i + seq_len - 1)
				i = i + seq_len
			elseif b == 150 or b == 151 then
				out[#out + 1] = "-"
				i = i + 1
			elseif b == 228 then
				out[#out + 1] = "a"
				i = i + 1
			elseif b == 246 then
				out[#out + 1] = "o"
				i = i + 1
			else
				out[#out + 1] = "?"
				i = i + 1
			end
		end
	end
	return table.concat(out)
end

function M.create()
	local st = {
		installed = false,
		upstreamFixed = false,
		bypassReason = nil,
	}

	local function ensure_hooks()
		if is_truthy_env("POB2_DISABLE_UTF8_SANITISE_SHIELD") then
			st.installed = false
			st.upstreamFixed = false
			st.bypassReason = "env_disabled"
			return false
		end
		if st.installed or st.upstreamFixed then
			return st.installed
		end
		local orig = _G.sanitiseText
		if type(orig) ~= "function" then
			return false
		end
		if _G._pob2_utf8_sanitise_installed then
			st.installed = true
			return true
		end
		local ok, probe = pcall(orig, PROBE_CJK)
		if ok and probe == PROBE_CJK then
			st.installed = false
			st.upstreamFixed = true
			st.bypassReason = "upstream_fixed"
			return false
		end
		_G.sanitiseText = utf8_safe_sanitise
		_G._pob2_utf8_sanitise_installed = true
		st.installed = true
		st.upstreamFixed = false
		st.bypassReason = nil
		return true
	end

	local function get_diagnostics()
		return {
			installed = st.installed == true,
			upstreamFixed = st.upstreamFixed == true,
			bypassReason = st.bypassReason,
		}
	end

	return {
		ensure_hooks = ensure_hooks,
		get_diagnostics = get_diagnostics,
	}
end

M.utf8_safe_sanitise = utf8_safe_sanitise

return M
