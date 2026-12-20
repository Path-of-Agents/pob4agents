-- SPDX-License-Identifier: GPL-3.0-only
-- Pure-Lua real-time display translator for PoB2 + PobTools bridge.lua.
-- Reads <data_root>/poe2/zh-rCN and <data_root>/poe2/zh-rTW (plus en pass-through).
-- In zh-CN mode, overlays the single-source official PoE2 1.0 CN override table on top of
-- legacy PobTools-zh zh-rCN and NEVER silently folds zh-rTW into zh-CN.
local H = require("pob_host")
local zj = require("zh_json")
local M = {}

local LANG_ALIASES = {
	["zh"] = "zh-CN", ["zh-cn"] = "zh-CN", ["zh_cn"] = "zh-CN",
	["zh-rcn"] = "zh-CN", ["zh_rcn"] = "zh-CN", ["cn"] = "zh-CN",
	["chs"] = "zh-CN", ["simplified"] = "zh-CN",
	["zh-tw"] = "zh-TW", ["zh_tw"] = "zh-TW", ["zh-rtw"] = "zh-TW",
	["zh_rtw"] = "zh-TW", ["zh-hk"] = "zh-TW", ["zh_hk"] = "zh-TW",
	["tw"] = "zh-TW", ["cht"] = "zh-TW", ["traditional"] = "zh-TW",
	["en"] = "en", ["en-us"] = "en", ["en_us"] = "en",
	["en-gb"] = "en", ["en_gb"] = "en", ["english"] = "en",
}
local LANG_SUBDIR = { ["zh-CN"] = "zh-rCN", ["zh-TW"] = "zh-rTW" }
local UNTRANSLATED_CN_SUFFIX = " [无国服译名，保留英文]"
local OVERRIDE_DOMAINS = { "gems", "gemIds", "passives", "items", "uniques", "merged" }

local data_poe2_root = "."
local active_lang = "zh-CN"
local translate_enabled = true
local draw_override = nil
local cn_override = nil
local cn_override_rev = 0
local cn_override_count = 0
local dict_cache = {}
local missing_subdirs = {}

local function trim(s) return (s:gsub("^%s+", ""):gsub("%s+$", "")) end

function M.normalize_lang(val)
	if type(val) ~= "string" then return nil end
	return LANG_ALIASES[trim(val):lower()]
end

function M.format_untranslated_cn(text)
	if type(text) ~= "string" or text == "" then return "" end
	if text:sub(-#UNTRANSLATED_CN_SUFFIX) == UNTRANSLATED_CN_SUFFIX then return text end
	return text .. UNTRANSLATED_CN_SUFFIX
end

local function copy_string_map(src)
	local out, n = {}, 0
	if type(src) ~= "table" then return out, 0 end
	for k, v in pairs(src) do
		if type(k) == "string" and k ~= "" and type(v) == "string" and v ~= "" then
			out[k] = v
			n = n + 1
		end
	end
	return out, n
end

local function overlay_into(dst, merged, override_keys, src)
	local applied = 0
	for k, v in pairs(src) do
		if dst then dst[k] = v end
		if merged then merged[k] = v end
		if override_keys then override_keys[k] = true end
		applied = applied + 1
	end
	return applied
end

local function apply_cn_override(d)
	if d.subdir ~= "zh-rCN" or type(cn_override) ~= "table" then return 0 end
	local applied = 0
	applied = applied + overlay_into(nil, d.merged, d.cnOverrideKeys, cn_override.merged)
	applied = applied + overlay_into(d.items, d.merged, d.cnOverrideKeys, cn_override.items)
	applied = applied + overlay_into(d.uniques, d.merged, d.cnOverrideKeys, cn_override.uniques)
	applied = applied + overlay_into(d.passives, d.merged, d.cnOverrideKeys, cn_override.passives)
	applied = applied + overlay_into(d.gems, d.merged, d.cnOverrideKeys, cn_override.gems)
	applied = applied + overlay_into(d.gemIds, nil, nil, cn_override.gemIds)
	return applied
end

local function get_active_dict()
	local subdir = LANG_SUBDIR[active_lang]
	if not subdir then return nil end
	if dict_cache[subdir] then return dict_cache[subdir] end
	if missing_subdirs[subdir] then return nil end

	local dir = data_poe2_root .. "/" .. subdir
	local d = {
		loaded = false, subdir = subdir, merged = {}, items = {}, uniques = {},
		gems = {}, gemIds = {}, passives = {}, tags = {}, affixes = {}, title_words = {},
		cnOverrideKeys = {}, uiFallbackKeys = {},
	}
	local any = false
	for _, spec in ipairs({
		{ "ggpk_display.json", nil }, { "tags.json", d.tags }, { "items.json", d.items },
		{ "gems.json", d.gems }, { "ui.json", nil }, { "pob_manual.json", nil },
		{ "passives.json", d.passives }, { "uniques.json", d.uniques }, { "monsters.json", nil },
	}) do
		any = zj.load_entries_into(dir, spec[1], spec[2], d.merged) or any
	end
	zj.load_entries_into(dir, "title_words.json", d.title_words, nil)

	if subdir == "zh-rCN" and type(cn_override) == "table" then
		if apply_cn_override(d) > 0 then any = true end
	end
	if not any then missing_subdirs[subdir] = true; return nil end

	local ui_fb = subdir == "zh-rTW" and {
		["Spirit"] = "精魂", ["Deflection"] = "偏轉", ["Charm"] = "護符", ["Waystone"] = "引路石",
		["Recovery"] = "恢復", ["Reserved"] = "保留", ["Unreserved"] = "未保留", ["Total"] = "總計",
		["Effective Hit Pool"] = "有效生命池", ["Average Hit"] = "平均擊中", ["Hit Chance"] = "命中率",
	} or {
		["Spirit"] = "精魂", ["Deflection"] = "偏转", ["Charm"] = "护符", ["Waystone"] = "引路石",
		["Recovery"] = "回复", ["Reserved"] = "保留", ["Unreserved"] = "未保留", ["Total"] = "总计",
		["Effective Hit Pool"] = "有效生命池", ["Average Hit"] = "平均击中", ["Hit Chance"] = "命中率",
	}
	for uk, uv in pairs(ui_fb) do
		if d.merged[uk] == nil then
			d.merged[uk] = uv
			d.uiFallbackKeys[uk] = true
		end
	end
	d.twFallback = false
	d.loaded = true
	dict_cache[subdir] = d
	return d
end

local function key_source(d, k)
	if d.cnOverrideKeys[k] then return "cn_override" end
	if d.uiFallbackKeys[k] then return "ui_fallback" end
	return "dict"
end

local function split_lead_color(text)
	local i = 1
	while true do
		local e = text:match("^%^x%x%x%x%x%x%x()", i) or text:match("^%^%d()", i)
		if not e then break end
		i = e
	end
	return text:sub(1, i - 1), text:sub(i)
end

local function translate_piece(d, piece, is_base_hint)
	if draw_override and draw_override[piece] then return draw_override[piece], "draw_override" end
	if is_base_hint then
		local clean_b = piece:gsub(" %(.+%)$", "")
		local bh = d.items[clean_b] or d.items[piece] or d.merged[clean_b]
		if bh then return bh, key_source(d, clean_b) end
	end
	local exact = d.uniques[piece] or d.items[piece] or d.gems[piece] or d.passives[piece] or d.merged[piece]
	if exact then return exact, key_source(d, piece) end
	if piece:find(" Support$", 1) then
		local short = piece:gsub(" Support$", "")
		if d.gems[short] then return d.gems[short], key_source(d, short) end
	end
	return nil, nil
end

local function translate_display_once(d, s)
	if draw_override and draw_override[s] then return draw_override[s], "draw_override" end
	if d.merged[s] then return d.merged[s], key_source(d, s) end
	local lead, rest = split_lead_color(s)
	if rest == "" then return nil, nil end
	if draw_override and draw_override[rest] then return lead .. draw_override[rest], "draw_override" end
	if d.merged[rest] then return lead .. d.merged[rest], key_source(d, rest) end
	local lws, core, rws = rest:match("^(%s*)(.-)(%s*)$")
	if not core or core == "" then return nil, nil end
	if d.merged[core] then return lead .. lws .. d.merged[core] .. rws, key_source(d, core) end
	if core:sub(-1) == ":" then
		local stem = core:sub(1, -2)
		if d.merged[stem] then return lead .. lws .. d.merged[stem] .. ":" .. rws, key_source(d, stem) end
	end
	if core:find(", ", 1, true) then
		local parts, count, start = {}, 0, 1
		while true do
			local si, ei = core:find(", ", start, true)
			if not si then count = count + 1; parts[count] = core:sub(start); break end
			count = count + 1; parts[count] = core:sub(start, si - 1); start = ei + 1
		end
		local changed, src = false, nil
		for i = 1, count do
			local tr_p, p_src = translate_piece(d, parts[i], count == 2 and i == 2)
			if tr_p and tr_p ~= parts[i] then
				parts[i] = tr_p
				changed = true
				src = src or p_src
			end
		end
		if changed then return lead .. lws .. table.concat(parts, ", ") .. rws, src or "dict" end
	end
	return nil, nil
end

local function translate_display_resolved(s)
	if type(s) ~= "string" or s == "" or not translate_enabled or active_lang == "en" then
		return s, false, "en_passthrough"
	end
	local d = get_active_dict()
	if not d or not d.loaded then return s, false, "untranslated" end
	local hit, src = translate_display_once(d, s)
	if hit ~= nil then return hit, true, src or "dict" end
	return s, false, "untranslated"
end

local function translate_display(s)
	local out = translate_display_resolved(s)
	return out
end

function M.translate_with_status(s)
	local text = type(s) == "string" and s or ""
	local out, matched, src = translate_display_resolved(text)
	local untranslated = (active_lang == "zh-CN" and translate_enabled and not matched and text ~= "")
	local display_text = untranslated and M.format_untranslated_cn(text) or out
	return {
		text = text,
		translated = out,
		lang = active_lang,
		matched = matched,
		untranslated = untranslated,
		source = src,
		displayText = display_text,
	}
end

local function gem_name_zh(id, name)
	if not translate_enabled or active_lang == "en" or type(name) ~= "string" or name == "" then return nil end
	local d = get_active_dict()
	if not d or not d.loaded then return nil end
	local short = (name:gsub(" Support$", ""))
	local hit = d.gems[name] or d.gems[name .. " Support"] or d.gems[short]
	if not hit and type(id) == "string" and id ~= "" then
		hit = d.gemIds[id]
	end
	return (hit and hit ~= name) and hit or nil
end

function M.gem_name_zh_with_status(id, name)
	local text = type(name) == "string" and name or ""
	local zh = gem_name_zh(id, text)
	local matched = (zh ~= nil)
	local untranslated = (active_lang == "zh-CN" and translate_enabled and not matched and text ~= "")
	return {
		name = text,
		nameZh = zh,
		translated = zh or text,
		lang = active_lang,
		matched = matched,
		untranslated = untranslated,
		displayText = untranslated and M.format_untranslated_cn(text) or (zh or text),
	}
end

local function ascendancy_name_zh(_id, name)
	if not translate_enabled or active_lang == "en" or type(name) ~= "string" or name == "" then return nil end
	local d = get_active_dict()
	if not d or not d.loaded then return nil end
	local hit = d.passives[name] or d.merged[name]
	return (hit and hit ~= name) and hit or nil
end

local function item_name_zh(it)
	if not translate_enabled or active_lang == "en" or type(it) ~= "table" then return nil end
	local d = get_active_dict()
	if not d or not d.loaded then return nil end
	local base_raw = type(it.baseName) == "string" and it.baseName or nil
	local base = base_raw and base_raw:gsub(" %(.+%)$", "") or nil
	if type(it.title) == "string" and it.title ~= "" and base then
		local t_zh = d.uniques[it.title] or d.merged[it.title]
		local b_zh = d.items[base] or d.items[base_raw] or d.merged[base]
		t_zh = t_zh or it.title
		b_zh = b_zh or base
		if t_zh ~= it.title or b_zh ~= base then return t_zh .. ", " .. b_zh end
	elseif base then
		local b_zh = d.items[base] or d.items[base_raw] or d.merged[base]
		if b_zh then return b_zh end
	end
	return nil
end

local function tree_data(params, dispatch)
	params = type(params) == "table" and params or {}
	if not translate_enabled or active_lang == "en" then return dispatch("tree_data", params) end
	local v = params.version
	if type(v) ~= "string" or v == "" then
		local b = H.get_build({ rebuild = false, optional = true })
		v = b and b.spec and b.spec.treeVersion or latestTreeVersion
	end
	local m = type(launch) == "table" and launch.main or nil
	local tree = type(v) == "string" and m and type(m.tree) == "table" and m:LoadTree(v)
	if not tree then return dispatch("tree_data", params) end
	local alias, aliased = v .. "@" .. active_lang .. ":" .. tostring(cn_override_rev), {}
	for k, val in pairs(params) do aliased[k] = val end
	aliased.version = alias
	m.tree[alias] = tree
	local ok, out = pcall(dispatch, "tree_data", aliased)
	m.tree[alias] = nil
	if not ok or type(out) ~= "table" then return dispatch("tree_data", params) end
	out.treeVersion = v
	return out
end

function M.set_cn_override(tbl)
	cn_override_rev = cn_override_rev + 1
	dict_cache["zh-rCN"] = nil
	missing_subdirs["zh-rCN"] = nil
	if type(tbl) ~= "table" then
		cn_override = nil
		cn_override_count = 0
		return { ok = true, applied = 0, rev = cn_override_rev, counts = {} }
	end
	local clean, counts, total = {}, {}, 0
	for _, dom in ipairs(OVERRIDE_DOMAINS) do
		local copied, n = copy_string_map(tbl[dom])
		clean[dom] = copied
		counts[dom] = n
		total = total + n
	end
	cn_override = total > 0 and clean or nil
	cn_override_count = total
	return { ok = true, applied = total, rev = cn_override_rev, counts = counts }
end

function M.set_locale(lang_or_params)
	local raw = type(lang_or_params) == "table" and lang_or_params.lang or lang_or_params
	local norm = M.normalize_lang(raw)
	if not norm then error("unsupported locale: " .. tostring(raw) .. " (expected zh-CN, zh-TW, or en)", 0) end
	active_lang = norm
	if norm == "en" then
		translate_enabled = false
		return { ok = true, lang = active_lang, translate = false, dictLoaded = false, twFallback = false }
	end
	translate_enabled = true
	local subdir = LANG_SUBDIR[norm]
	if subdir then missing_subdirs[subdir] = nil end
	local d = get_active_dict()
	return {
		ok = true, lang = active_lang, translate = true,
		dictLoaded = (d ~= nil and d.loaded == true) or false,
		twFallback = false,
		cnOverrideRev = cn_override_rev,
		cnOverrideCount = cn_override_count,
	}
end

function M.get_locale()
	local subdir = LANG_SUBDIR[active_lang]
	local d = subdir and dict_cache[subdir] or nil
	return {
		ok = true, lang = active_lang, translate = translate_enabled and true or false,
		dictLoaded = (active_lang ~= "en" and d ~= nil and d.loaded == true) or false,
		twFallback = false,
		cnOverrideRev = cn_override_rev,
		cnOverrideCount = cn_override_count,
	}
end

function M.install_pre_bridge(data_root_path, opts)
	local norm = H.norm_path(data_root_path or os.getenv("POB2_DATA_ROOT") or ".")
	if norm:lower():match("/poe2$") then data_poe2_root = norm else data_poe2_root = norm .. "/poe2" end
	dict_cache, missing_subdirs, draw_override = {}, {}, nil
	cn_override, cn_override_rev, cn_override_count = nil, 0, 0
	local init_raw = (type(opts) == "table" and opts.lang) or os.getenv("POB2_LANG") or "zh-CN"
	active_lang = M.normalize_lang(init_raw) or "zh-CN"
	translate_enabled = (active_lang ~= "en")

	function _G.PobToolsSetTranslate(on) translate_enabled = (on ~= false and on ~= nil) end
	function _G.PobToolsGetTranslate() return translate_enabled and true or false end
	_G.PobToolsGetLocale = M.get_locale
	function _G.PobToolsSetDrawOverride(map) draw_override = type(map) == "table" and map or nil end
	_G.PobToolsSetCnOverride = M.set_cn_override
	_G.PobToolsTranslateDisplay = translate_display
	_G.PobToolsTranslate = translate_display
	_G.PobToolsTranslateWithStatus = M.translate_with_status
	_G.PobToolsGemNameZh = gem_name_zh
	_G.PobToolsAscendancyNameZh = ascendancy_name_zh
	_G.PobToolsItemNameZh = item_name_zh
	return true
end

M.UNTRANSLATED_CN_SUFFIX = UNTRANSLATED_CN_SUFFIX
M.ensure_dict_loaded = get_active_dict
M.translate_display = translate_display
M.gem_name_zh = gem_name_zh
M.ascendancy_name_zh = ascendancy_name_zh
M.item_name_zh = item_name_zh
M.rpc_handlers = {
	set_locale = function(p) return M.set_locale(type(p) == "table" and p.lang or p) end,
	get_locale = function(_p) return M.get_locale() end,
	set_cn_override = function(p) return M.set_cn_override(p) end,
	tree_data = tree_data,
	translate_text = function(p)
		return M.translate_with_status(type(p) == "table" and p.text or "")
	end,
}

return M
