-- SPDX-License-Identifier: GPL-3.0-only
-- PoE2 Quoted-`>` XML Attribute Shield:
--   Upstream PoB2 `PoE2/lua/xml.lua:52` parses tags via
--   `str:match("^%s*([^<]-)%s*<([%?/]?)([%w:]+)(.-)([%?/]?)>()", i)`, which truncates any
--   open/self-closing tag containing a bare `>` inside single- or double-quoted attribute values
--   (e.g. `<Spec title="Act 1 -> Endgame" .../>`), silently degrading `LoadDBFromXML` to a
--   blank Ranger / `treeVersion=0_1` build with `rc=0`.
--   This self-retiring shield wraps `common.xml.ParseXML` (and `package.loaded.xml.ParseXML`)
--   to normalize bare `>` inside quoted attribute values to `&gt;` in linear O(n) time while
--   preserving comments (`<!--...-->`), `<![CDATA[...]]>`, `<Notes>...</Notes>`, and `&gt;`.
local M = {}

local PROBE_XML = '<PathOfBuilding2><Tree activeSpec="1"><Spec title="Act 1 -> Endgame" nodes="123"/></Tree></PathOfBuilding2>'

local function is_truthy_env(name)
	local raw = type(os) == "table" and type(os.getenv) == "function" and os.getenv(name) or nil
	if type(raw) ~= "string" then return false end
	local v = raw:gsub("^%s+", ""):gsub("%s+$", ""):lower()
	return v == "1" or v == "true" or v == "yes" or v == "on"
end

local function is_ws(b)
	return b == 32 or b == 9 or b == 10 or b == 13
end

local function is_name_start(b)
	return (b >= 65 and b <= 90) or (b >= 97 and b <= 122) or b == 95
end

local function is_name_cont(b)
	return is_name_start(b) or (b >= 48 and b <= 57) or b == 58 or b == 45
end

local function is_tag_boundary(s, idx, len)
	if idx > len then return true end
	local b = s:byte(idx)
	return is_ws(b) or b == 47 or b == 62
end

local function find_open_tag_end(s, lt, len)
	local quote = 0
	for j = lt + 1, len do
		local c = s:byte(j)
		if quote ~= 0 then
			if c == quote then quote = 0 end
		elseif c == 34 or c == 39 then
			quote = c
		elseif c == 62 then
			return j + 1
		end
	end
	return nil
end

local function find_notes_close_end(s, from, len)
	local pos = from
	while pos <= len do
		local lt = s:find("<", pos, true)
		if not lt then return len + 1 end
		local cur = lt + 1
		while cur <= len and is_ws(s:byte(cur)) do cur = cur + 1 end
		if cur <= len and s:byte(cur) == 47 then
			cur = cur + 1
			while cur <= len and is_ws(s:byte(cur)) do cur = cur + 1 end
			if cur + 4 <= len and s:sub(cur, cur + 4):lower() == "notes" then
				local fin = cur + 5
				while fin <= len and is_ws(s:byte(fin)) do fin = fin + 1 end
				if fin <= len and s:byte(fin) == 62 then
					return fin + 1
				end
			end
		end
		pos = lt + 1
	end
	return len + 1
end

local function escape_quoted_gt_in_xml_tags(xml)
	if type(xml) ~= "string" or not xml:find(">", 1, true) or not xml:find("[\"']") then
		return xml
	end
	local len = #xml
	local chunks = nil
	local last_emit = 1
	local pos = 1

	while pos <= len do
		local lt = xml:find("<", pos, true)
		if not lt then break end
		if xml:sub(lt, lt + 3) == "<!--" then
			local e = xml:find("-->", lt + 4, true)
			if not e then break end
			pos = e + 3
		elseif xml:sub(lt, lt + 8) == "<![CDATA[" then
			local e = xml:find("]]>", lt + 9, true)
			if not e then break end
			pos = e + 3
		else
			local next_b = xml:byte(lt + 1)
			if not next_b then break end
			if next_b == 63 then
				local e = xml:find("?>", lt + 2, true)
				if not e then break end
				pos = e + 2
			elseif next_b == 47 then
				local e = xml:find(">", lt + 2, true)
				if not e then break end
				pos = e + 1
			elseif next_b == 33 then
				local e = find_open_tag_end(xml, lt, len)
				if not e then break end
				pos = e
			elseif not is_name_start(next_b) then
				pos = lt + 1
			else
				local name_end = lt + 2
				while name_end <= len and is_name_cont(xml:byte(name_end)) do
					name_end = name_end + 1
				end
				if not is_tag_boundary(xml, name_end, len) then
					pos = lt + 1
				else
					local tag_lower = xml:sub(lt + 1, name_end - 1):lower()
					local quote = 0
					local tag_end = nil
					local gt_positions = nil
					for j = name_end, len do
						local c = xml:byte(j)
						if quote ~= 0 then
							if c == quote then
								quote = 0
							elseif c == 62 then
								if not gt_positions then gt_positions = {} end
								gt_positions[#gt_positions + 1] = j
							end
						elseif c == 34 or c == 39 then
							quote = c
						elseif c == 62 then
							tag_end = j + 1
							break
						end
					end
					if not tag_end then break end
					if gt_positions then
						if not chunks then chunks = {} end
						for k = 1, #gt_positions do
							local gt_idx = gt_positions[k]
							chunks[#chunks + 1] = xml:sub(last_emit, gt_idx - 1)
							chunks[#chunks + 1] = "&gt;"
							last_emit = gt_idx + 1
						end
					end
					local self_closing = (tag_end >= lt + 2) and (xml:byte(tag_end - 2) == 47)
					if tag_lower == "notes" and not self_closing then
						pos = find_notes_close_end(xml, tag_end, len)
					else
						pos = tag_end
					end
				end
			end
		end
	end

	if not chunks then return xml end
	chunks[#chunks + 1] = xml:sub(last_emit)
	return table.concat(chunks)
end

local function probe_upstream_handles_quoted_gt(parse_fn)
	local ok, root = pcall(parse_fn, PROBE_XML)
	if not ok or type(root) ~= "table" then return false end
	local pob = root[1]
	if type(pob) ~= "table" or pob.elem ~= "PathOfBuilding2" then return false end
	for i = 1, #pob do
		local node = pob[i]
		if type(node) == "table" and node.elem == "Tree" then
			for j = 1, #node do
				local spec = node[j]
				if type(spec) == "table" and spec.elem == "Spec" and type(spec.attrib) == "table" then
					return spec.attrib.title == "Act 1 -> Endgame" and spec.attrib.nodes == "123"
				end
			end
		end
	end
	return false
end

function M.create()
	local st = {
		installed = false,
		upstreamFixed = false,
		bypassReason = nil,
		escapedCount = 0,
	}

	local function ensure_hooks()
		if is_truthy_env("POB2_DISABLE_XML_QUOTE_GT_SHIELD") then
			st.installed = false
			st.upstreamFixed = false
			st.bypassReason = "env_disabled"
			return false
		end
		if st.installed or st.upstreamFixed then
			return st.installed
		end
		local xml_tbl = (type(common) == "table" and type(common.xml) == "table" and common.xml)
			or (type(package) == "table" and type(package.loaded) == "table" and type(package.loaded.xml) == "table" and package.loaded.xml)
			or nil
		if type(xml_tbl) ~= "table" or type(xml_tbl.ParseXML) ~= "function" then
			return false
		end
		if xml_tbl._pob2_xml_quote_gt_installed then
			st.installed = true
			return true
		end
		local orig_parse = xml_tbl.ParseXML
		if probe_upstream_handles_quoted_gt(orig_parse) then
			st.installed = false
			st.upstreamFixed = true
			st.bypassReason = "upstream_fixed"
			return false
		end
		local wrapped = function(str, ...)
			if type(str) == "string" then
				local normalized = escape_quoted_gt_in_xml_tags(str)
				if normalized ~= str then
					st.escapedCount = st.escapedCount + 1
					str = normalized
				end
			end
			return orig_parse(str, ...)
		end
		xml_tbl.ParseXML = wrapped
		xml_tbl._pob2_xml_quote_gt_installed = true
		if type(package) == "table" and type(package.loaded) == "table" and type(package.loaded.xml) == "table" and package.loaded.xml ~= xml_tbl then
			package.loaded.xml.ParseXML = wrapped
			package.loaded.xml._pob2_xml_quote_gt_installed = true
		end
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
			escapedCount = st.escapedCount,
		}
	end

	return {
		ensure_hooks = ensure_hooks,
		get_diagnostics = get_diagnostics,
	}
end

M.escape_quoted_gt_in_xml_tags = escape_quoted_gt_in_xml_tags

return M
