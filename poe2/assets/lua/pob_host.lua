-- SPDX-License-Identifier: GPL-3.0-only
-- Shared helpers for the PoB2 native LuaJIT host and extension modules (require("pob_host")).
local ffi = require("ffi")

local M = {}

function M.norm_path(p)
	if type(p) ~= "string" or p == "" then return "." end
	local s = p:gsub("\\", "/")
	if s == "/" or s:match("^%a:/$") then return s end
	return (s:gsub("/+$", ""))
end

function M.now_ms()
	return type(GetTime) == "function" and GetTime() or 0
end

function M.json_obj(t)
	return setmetatable(t or {}, { __object = true, __jsontype = "object" })
end

function M.frame()
	launch:OnFrame()
end

local BATCH_GC_EVERY = 24
local BATCH_GC_MEM_KB = 48 * 1024
local BATCH_GC_STEP = 400
local batch_gc_depth = 0

-- Pause automatic LuaJIT GC during hot evaluation loops and advance GC incrementally every
-- `every` iterations (default 24) or `memDeltaKb` allocation growth (default 48 MiB).
-- Uses xpcall so collectgarbage("restart") always runs on both normal exit and thrown errors.
function M.with_batch_gc(fn, opts)
	if type(fn) ~= "function" then
		error("with_batch_gc requires a function", 0)
	end
	local every = (type(opts) == "table" and tonumber(opts.every)) or BATCH_GC_EVERY
	if every < 1 then every = 1 end
	local mem_kb = (type(opts) == "table" and tonumber(opts.memDeltaKb)) or BATCH_GC_MEM_KB
	if mem_kb < 1 then mem_kb = 1 end
	local step = (type(opts) == "table" and tonumber(opts.step)) or BATCH_GC_STEP
	if step < 1 then step = 1 end

	local iters = 0
	local base_kb = collectgarbage("count")
	local function tick()
		iters = iters + 1
		local cur_kb = collectgarbage("count")
		if iters >= every or (cur_kb - base_kb) >= mem_kb then
			local finished = collectgarbage("step", step)
			-- Lua 5.1 / LuaJIT auto-restarts GC when a step finishes a full cycle; re-stop inside batch scope.
			if finished and batch_gc_depth > 0 then
				collectgarbage("stop")
			end
			iters = 0
			base_kb = collectgarbage("count")
		end
	end

	local entered_outer = (batch_gc_depth == 0)
	batch_gc_depth = batch_gc_depth + 1
	if entered_outer then
		collectgarbage("stop")
	end

	local packed = nil
	local ok, err = xpcall(function()
		local function pack(...)
			return { n = select("#", ...), ... }
		end
		packed = pack(fn(tick))
		if (entered_outer or batch_gc_depth == 1) and iters > 0 then
			collectgarbage("step", step)
		end
	end, function(e)
		return e
	end)

	batch_gc_depth = batch_gc_depth - 1
	if batch_gc_depth < 0 then batch_gc_depth = 0 end
	if entered_outer or batch_gc_depth == 0 then
		collectgarbage("restart")
	end

	if not ok then
		error(err, 0)
	end
	return unpack(packed, 1, packed.n)
end

function M.make_obj(className, ...)
	local info = debug.getinfo(new, "u")
	if info and info.isvararg then
		return new(className, ...)
	end
	local obj = new(className)
	return obj[className](obj, ...)
end

function M.get_build(opts)
	local m = type(launch) == "table" and launch.main or nil
	local b = m and m.modes and m.modes["BUILD"]
	if not (b and b.calcsTab) then
		if opts and opts.optional then return nil end
		error("No active PoB2 build loaded", 0)
	end
	if b.buildFlag and not (opts and opts.rebuild == false) then M.frame() end
	return b
end

local zlib_declared = false
function M.zlib_codec(lib)
	if not zlib_declared then
		ffi.cdef[[
			typedef struct pob_z_stream_s {
				const unsigned char *next_in; unsigned int avail_in; unsigned long total_in;
				unsigned char *next_out; unsigned int avail_out; unsigned long total_out;
				const char *msg; void *state; void *zalloc; void *zfree; void *opaque;
				int data_type; unsigned long adler; unsigned long reserved;
			} pob_z_stream;
			const char *zlibVersion(void);
			int inflateInit2_(pob_z_stream *strm, int windowBits, const char *version, int stream_size);
			int inflate(pob_z_stream *strm, int flush);
			int inflateEnd(pob_z_stream *strm);
			int deflateInit2_(pob_z_stream *strm, int level, int method, int windowBits,
				int memLevel, int strategy, const char *version, int stream_size);
			int deflate(pob_z_stream *strm, int flush);
			int deflateEnd(pob_z_stream *strm);
		]]
		zlib_declared = true
	end
	local ver, size, chunk = lib.zlibVersion(), ffi.sizeof("pob_z_stream"), 65536
	local max_inflate = 64 * 1024 * 1024
	local Z_OK, Z_STREAM_END, Z_FINISH, Z_NO_FLUSH, Z_BUF_ERROR = 0, 1, 4, 0, -5

	local function inflate_wbits(data, wbits)
		local strm = ffi.new("pob_z_stream")
		if lib.inflateInit2_(strm, wbits, ver, size) ~= Z_OK then return nil, "inflateInit2 failed" end
		strm.next_in, strm.avail_in = ffi.cast("const unsigned char *", data), #data
		local buf, parts, total = ffi.new("unsigned char[?]", chunk), {}, 0
		while true do
			strm.next_out, strm.avail_out = buf, chunk
			local rc = lib.inflate(strm, Z_NO_FLUSH)
			local produced = chunk - tonumber(strm.avail_out)
			if produced > 0 then
				total = total + produced
				if total > max_inflate then
					lib.inflateEnd(strm)
					return nil, "Inflate output exceeds 64 MiB limit"
				end
				parts[#parts + 1] = ffi.string(buf, produced)
			end
			if rc == Z_STREAM_END then break end
			if rc ~= Z_OK then lib.inflateEnd(strm); return nil, "inflate failed: " .. tostring(rc) end
			if tonumber(strm.avail_in) == 0 and produced == 0 then
				lib.inflateEnd(strm); return nil, "inflate truncated input"
			end
		end
		lib.inflateEnd(strm)
		return table.concat(parts)
	end

	local function inflate(data)
		if type(data) ~= "string" then return nil, "Inflate: expected string" end
		if #data == 0 then return "" end
		local out, err = inflate_wbits(data, 47)
		if out ~= nil then return out end
		out = inflate_wbits(data, -15)
		if out ~= nil then return out end
		return nil, err
	end

	local function deflate(data, is_gzip)
		if type(data) ~= "string" then return nil, "Deflate: expected string" end
		local strm = ffi.new("pob_z_stream")
		if lib.deflateInit2_(strm, -1, 8, is_gzip and 31 or 15, 8, 0, ver, size) ~= Z_OK then
			return nil, "deflateInit2 failed"
		end
		strm.next_in, strm.avail_in = ffi.cast("const unsigned char *", data), #data
		local buf, parts = ffi.new("unsigned char[?]", chunk), {}
		while true do
			strm.next_out, strm.avail_out = buf, chunk
			local rc = lib.deflate(strm, Z_FINISH)
			local produced = chunk - tonumber(strm.avail_out)
			if produced > 0 then parts[#parts + 1] = ffi.string(buf, produced) end
			if rc == Z_STREAM_END then break end
			if rc ~= Z_OK and rc ~= Z_BUF_ERROR then lib.deflateEnd(strm); return nil, "deflate failed: " .. tostring(rc) end
		end
		lib.deflateEnd(strm)
		return table.concat(parts)
	end

	return inflate, deflate
end

local wide_declared = false
local function declare_wide()
	if wide_declared then return end
	ffi.cdef[[
		int MultiByteToWideChar(unsigned int CodePage, unsigned long dwFlags, const char *lpMultiByteStr,
			int cbMultiByte, uint16_t *lpWideCharStr, int cchWideChar);
		int WideCharToMultiByte(unsigned int CodePage, unsigned long dwFlags, const uint16_t *lpWideCharStr,
			int cchWideChar, char *lpMultiByteStr, int cbMultiByte, const char *lpDefaultChar, int *lpUsedDefaultChar);
	]]
	wide_declared = true
end
local CP_UTF8 = 65001

function M.utf8_to_wide(s)
	declare_wide()
	if type(s) ~= "string" then s = tostring(s or "") end
	local n = ffi.C.MultiByteToWideChar(CP_UTF8, 0, s, #s, nil, 0)
	local buf = ffi.new("uint16_t[?]", n + 1)
	if n > 0 then ffi.C.MultiByteToWideChar(CP_UTF8, 0, s, #s, buf, n) end
	buf[n] = 0
	return buf
end

function M.wide_to_utf8(wbuf, wlen)
	declare_wide()
	wlen = wlen or -1
	local n = ffi.C.WideCharToMultiByte(CP_UTF8, 0, wbuf, wlen, nil, 0, nil, nil)
	if n <= 0 then return "" end
	local buf = ffi.new("char[?]", n + 1)
	ffi.C.WideCharToMultiByte(CP_UTF8, 0, wbuf, wlen, buf, n, nil, nil)
	return ffi.string(buf, wlen == -1 and n - 1 or n)
end

local OPTIONAL_GATE_PROBES = {
	["LaunchServer.lua present (OAuth loopback)"] = true,
}

-- Downgrade GUI-only OAuth loopback probe (`LaunchServer.lua`, removed in PoB2 1.0-preview)
-- from a fatal gate failure to an optional capability note while keeping all headless probes mandatory.
function M.normalize_gate_result(d)
	if type(d) ~= "table" or type(d.failed) ~= "table" then return d end
	local remaining, downgraded = {}, {}
	for i = 1, #d.failed do
		local entry = d.failed[i]
		if type(entry) == "string" and (OPTIONAL_GATE_PROBES[entry] or entry:match("^LaunchServer%.lua present %(OAuth loopback%)")) then
			downgraded[#downgraded + 1] = entry
		else
			remaining[#remaining + 1] = entry
		end
	end
	if #downgraded == 0 then return d end
	local out = {}
	for k, v in pairs(d) do out[k] = v end
	local opt, seen = {}, {}
	if type(d.optional) == "table" then
		for i = 1, #d.optional do
			local v = d.optional[i]
			opt[#opt + 1] = v
			seen[v] = true
		end
	end
	for i = 1, #downgraded do
		if not seen[downgraded[i]] then opt[#opt + 1] = downgraded[i] end
	end
	out.optional = opt
	out.failed = remaining
	if d.ok == false and #remaining == 0 then out.ok = true end
	return out
end

local ESC = { ['"'] = '\\"', ['\\'] = '\\\\', ['\b'] = '\\b', ['\f'] = '\\f', ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t' }
function M.jstr(s)
	return '"' .. s:gsub('[%z\1-\31\\"]', function(c) return ESC[c] or string.format("\\u%04x", c:byte()) end) .. '"'
end

local function is_arr(t)
	local mt = getmetatable(t); if type(mt) == "table" and mt.__object then return false, 0 end
	local n, c = #t, 0
	for k in pairs(t) do c = c + 1; if type(k) ~= "number" or k ~= math.floor(k) or k < 1 or k > n then return false, 0 end end
	return c == n, n
end

function M.to_json(v, d)
	d = d or 0; local ty = type(v)
	if ty == "nil" then return "null"
	elseif ty == "boolean" then return v and "true" or "false"
	elseif ty == "number" then
		if v ~= v or v == math.huge or v == -math.huge then return "null" end
		return (v == math.floor(v) and math.abs(v) < 9007199254740992.0) and string.format("%.0f", v) or string.format("%.14g", v)
	elseif ty == "string" then return M.jstr(v)
	elseif ty == "table" then
		if d > 32 then return '"<too deep>"' end
		local arr, n = is_arr(v)
		if arr then
			local p = {}; for i = 1, n do p[i] = M.to_json(v[i], d + 1) end
			return "[" .. table.concat(p, ",") .. "]"
		end
		local p = {}
		for k, x in pairs(v) do
			local xt = type(x)
			if xt ~= "function" and xt ~= "userdata" and xt ~= "thread" then
				local kt, ks = type(k), nil
				if kt == "string" then ks = k
				elseif kt == "number" then ks = (k == math.floor(k) and math.abs(k) < 9007199254740992.0) and string.format("%.0f", k) or string.format("%.14g", k) end
				if ks ~= nil then p[#p + 1] = M.jstr(ks) .. ":" .. M.to_json(x, d + 1) end
			end
		end
		return "{" .. table.concat(p, ",") .. "}"
	end
	return "null"
end

return M
