-- SPDX-License-Identifier: GPL-3.0-only
-- Zero-LUT GGG TinyMT32 PRNG for PoE2 Timeless Jewels (Heroic Tragedy v6 & Undying Hate v7).
-- Uses LuaJIT FFI uint32_t/uint64_t integer arithmetic for exact 32-bit wrapping multiplication
-- (avoiding Lua 53-bit double precision overflow on 32x32 multiplies like x * 1566083941).
local ffi = require("ffi")
local bit = require("bit")

local M = {}

local bxor, band, lshift, rshift, tobit = bit.bxor, bit.band, bit.lshift, bit.rshift, bit.tobit
local m_floor = math.floor
local ffi_cast = ffi.cast

local MAT1 = tobit(0x8F7011EE)
local MAT2 = tobit(0xFC78FF1F)
local TMAT = tobit(0x3793FDFF)
local MASK_31 = 0x7FFFFFFF
local UINT32_RANGE = 4294967296

local U64_T = ffi.typeof("uint64_t")
local MULT1 = 1664525ULL
local MULT2 = 1566083941ULL
local u32_box = ffi.new("uint32_t[1]")

local function mix1(x)
	return tobit(ffi_cast(U64_T, bxor(x, rshift(x, 27))) * MULT1)
end

local function mix2(x)
	return tobit(ffi_cast(U64_T, bxor(x, rshift(x, 27))) * MULT2)
end

local function add_u32(a, b)
	u32_box[0] = tobit(a + b)
	return u32_box[0]
end

local function advance(s0, s1, s2, s3)
	local a = bxor(s3, lshift(s3, 1))
	local b = bxor(band(s0, MASK_31), s1, s2)
	b = bxor(b, rshift(b, 1), a)
	local odd = -band(b, 1)
	return s1,
		bxor(s2, band(MAT1, odd)),
		bxor(a, lshift(b, 10), band(MAT2, odd)),
		b
end

local function temper_u32(s0, s2, s3)
	local b = tobit(s0 + rshift(s2, 8))
	u32_box[0] = bxor(s3, b, band(TMAT, -band(b, 1)))
	return u32_box[0]
end

-- GGG tinymt32_init_by_array (without period certification) for 3 or 5 keys.
local function seed_state(nkeys, k0, k1, k2, k3, k4)
	local s0, s1, s2, s3 = 0, MAT1, MAT2, TMAT
	local r = mix1(bxor(s0, s1, s3))
	s1 = tobit(s1 + r)
	r = tobit(r + nkeys)
	s2 = tobit(s2 + r)
	s0 = r

	-- Pass 1 (j = 0..6, i cycles 1, 2, 3, 0, 1, 2, 3)
	r = mix1(bxor(s1, s2, s0)); s2 = tobit(s2 + r); r = tobit(r + tobit(k0) + 1); s3 = tobit(s3 + r); s1 = r
	r = mix1(bxor(s2, s3, s1)); s3 = tobit(s3 + r); r = tobit(r + tobit(k1) + 2); s0 = tobit(s0 + r); s2 = r
	r = mix1(bxor(s3, s0, s2)); s0 = tobit(s0 + r); r = tobit(r + tobit(k2) + 3); s1 = tobit(s1 + r); s3 = r
	r = mix1(bxor(s0, s1, s3)); s1 = tobit(s1 + r); r = tobit(r + tobit(k3)); s2 = tobit(s2 + r); s0 = r
	r = mix1(bxor(s1, s2, s0)); s2 = tobit(s2 + r); r = tobit(r + tobit(k4) + 1); s3 = tobit(s3 + r); s1 = r
	r = mix1(bxor(s2, s3, s1)); s3 = tobit(s3 + r); r = tobit(r + 2); s0 = tobit(s0 + r); s2 = r
	r = mix1(bxor(s3, s0, s2)); s0 = tobit(s0 + r); r = tobit(r + 3); s1 = tobit(s1 + r); s3 = r

	-- Pass 2 (4 steps, i = 0, 1, 2, 3)
	r = mix2(tobit(s0 + s1 + s3)); s1 = bxor(s1, r); s2 = bxor(s2, r); s0 = r
	r = mix2(tobit(s1 + s2 + s0)); s2 = bxor(s2, r); r = tobit(r - 1); s3 = bxor(s3, r); s1 = r
	r = mix2(tobit(s2 + s3 + s1)); s3 = bxor(s3, r); r = tobit(r - 2); s0 = bxor(s0, r); s2 = r
	r = mix2(tobit(s3 + s0 + s2)); s0 = bxor(s0, r); r = tobit(r - 3); s1 = bxor(s1, r); s3 = r

	-- 8 warm-up advances (unrolled so outer loops compile as a single LuaJIT trace)
	s0, s1, s2, s3 = advance(s0, s1, s2, s3)
	s0, s1, s2, s3 = advance(s0, s1, s2, s3)
	s0, s1, s2, s3 = advance(s0, s1, s2, s3)
	s0, s1, s2, s3 = advance(s0, s1, s2, s3)
	s0, s1, s2, s3 = advance(s0, s1, s2, s3)
	s0, s1, s2, s3 = advance(s0, s1, s2, s3)
	s0, s1, s2, s3 = advance(s0, s1, s2, s3)
	return advance(s0, s1, s2, s3)
end

local function roll(s0, s1, s2, s3, n)
	if n <= 1 then return s0, s1, s2, s3, 0 end
	s0, s1, s2, s3 = advance(s0, s1, s2, s3)
	local val = temper_u32(s0, s2, s3)
	local limit = m_floor(UINT32_RANGE / n) * n
	if limit < UINT32_RANGE then
		while val >= limit do
			s0, s1, s2, s3 = advance(s0, s1, s2, s3)
			val = temper_u32(s0, s2, s3)
		end
	end
	return s0, s1, s2, s3, val % n
end

-- Step 1: hidden break value in [-32768, 32767] per (seed, version, 0-based slot).
function M.break_value(seed, version, slot)
	local s0, s1, s2, s3 = seed_state(5, seed, version, 1, slot, 0)
	local _, _, _, _, raw = roll(s0, s1, s2, s3, 65536)
	return raw - 32768
end

-- Unsigned break_value % 65536 in [0, 65535] used as key[1] in steps 2 & 3.
function M.break_u16(seed, version, slot)
	local brk = M.break_value(seed, version, slot)
	return brk < 0 and (brk + 65536) or brk
end

-- Step 2: weighted reservoir sample returning 1-based index into pool (1..#weights).
function M.conquer_index(node_id, break_u16, weights)
	local s0, s1, s2, s3 = seed_state(3, node_id, break_u16, 12345, 0, 0)
	s0, s1, s2, s3 = roll(s0, s1, s2, s3, 101)
	local pick, total = 1, 0
	for i = 1, #weights do
		local w = weights[i]
		total = total + w
		local v
		s0, s1, s2, s3, v = roll(s0, s1, s2, s3, total)
		if v < w then pick = i end
	end
	return pick
end

-- Step 3a: 0-based candidate index where the first desecrated override lands.
function M.first_override_index(first_hash, hash_base, break_u16, key3, count)
	if count <= 0 then return nil end
	local placement_hash = add_u32(first_hash, hash_base)
	local s0, s1, s2, s3 = seed_state(3, placement_hash, break_u16, key3, 0, 0)
	local _, _, _, _, idx = roll(s0, s1, s2, s3, count)
	return idx
end

-- Step 3b: 0-based candidate index where the second desecrated override lands (arithmetic offset).
function M.second_override_index(first_index, first_hash, second_hash, hash_base, count)
	if first_index == nil or count < 2 then return nil end
	local offset
	if count == 2 then
		offset = 1
	else
		local acc = add_u32(first_hash, hash_base)
		local sum = add_u32(second_hash, acc)
		offset = (sum % (count - 2)) + 1
	end
	return (first_index + offset) % count
end

return M
