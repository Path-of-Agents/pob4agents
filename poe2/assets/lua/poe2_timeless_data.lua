-- SPDX-License-Identifier: GPL-3.0-only
-- Static PoE2 1.0 Timeless Jewel metadata for Zero-LUT TinyMT32 resolution.
-- Contains v6 (Heroic Tragedy) and v7 (Undying Hate) notable pools, exact integer
-- SpawnWeight vectors, 25 desecrated override targets, and 60 conquering socket descriptors.
local M = {}

M.TREE_VERSION = "1_0"
M.SOCKET_COUNT = 60
M.JEWEL_TYPES = { [6] = "Heroic Tragedy", [7] = "Undying Hate" }
M.SEED_MIN = { [6] = 100, [7] = 79 }
M.SEED_MAX = { [6] = 8000, [7] = 30977 }

-- Remaining 8/68 tree.jewelSlots in PoE2 1_0 (0-based PassiveJewelSlots 24..30, 67)
-- whose Very Large radius contains 0 conquerable notables, hence absent from M.SOCKETS.
M.EMPTY_RADIUS_SOCKETS = {
	[17788] = true, [62152] = true, [26178] = true, [23960] = true,
	[39087] = true, [3367] = true, [11184] = true, [43398] = true,
}

M.POOLS = {
	[6] = {
		"kalguur_notable1", "kalguur_notable2", "kalguur_notable3", "kalguur_notable4", "kalguur_notable5", "kalguur_notable6",
		"kalguur_notable7", "kalguur_notable8", "kalguur_notable9", "kalguur_notable10", "kalguur_notable11", "kalguur_notable12",
		"kalguur_notable13", "kalguur_notable14", "kalguur_notable15", "kalguur_notable16", "kalguur_notable17", "kalguur_notable18",
		"kalguur_notable19", "kalguur_notable20", "kalguur_notable21", "kalguur_notable22", "kalguur_notable23", "kalguur_notable24",
		"kalguur_notable25", "kalguur_notable26", "kalguur_notable27", "kalguur_notable28", "kalguur_notable29", "kalguur_notable30",
		"kalguur_notable31", "kalguur_notable32", "kalguur_notable33", "kalguur_notable34", "kalguur_notable35", "kalguur_notable36",
		"kalguur_notable37",
	},
	[7] = {
		"abyss_notable_1", "abyss_notable_2", "abyss_notable_3", "abyss_notable_4", "abyss_notable_5", "abyss_notable_6",
		"abyss_notable_7", "abyss_notable_8", "abyss_notable_9", "abyss_notable_10", "abyss_notable_11", "abyss_notable_12",
		"abyss_notable_13", "abyss_notable_14", "abyss_notable_15", "abyss_notable_16", "abyss_notable_17", "abyss_notable_18",
		"abyss_notable_19", "abyss_notable_20", "abyss_notable_21", "abyss_notable_23", "abyss_notable_24", "abyss_notable_25",
		"abyss_notable_26", "abyss_notable_27", "abyss_notable_28", "abyss_notable_29", "abyss_notable_30",
	},
}

M.WEIGHTS = {
	[6] = { 1000, 1000, 250, 1000, 500, 500, 500, 500, 500, 500, 500, 500, 250, 1000, 1000, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 1000, 500, 500, 500, 500, 500, 250, 500, 1000, 500, 500 },
	[7] = { 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100 },
}

M.OVERRIDE_HASH_BY_ID = {
	["AbyssJewelHistoricOverrideNotable_T_T_1"] = 32578,
	["AbyssJewelHistoricOverrideNotable_T_T_2"] = 50654,
	["AbyssJewelHistoricOverrideNotable_T_T_3"] = 45061,
	["AbyssJewelHistoricOverrideNotable_T_T_4"] = 15375,
	["AbyssJewelHistoricOverrideNotable_T_T_5"] = 24389,
	["AbyssJewelHistoricOverrideNotable_T_T_6"] = 14833,
	["AbyssJewelHistoricOverrideNotable_T_T_7"] = 11615,
	["AbyssJewelHistoricOverrideNotable_T_T_8"] = 9390,
	["AbyssJewelHistoricOverrideNotable_T_T_9"] = 26534,
	["AbyssJewelHistoricOverrideNotable_T_T_10"] = 63475,
	["AbyssJewelHistoricOverrideNotable_T_T_11"] = 57206,
	["AbyssJewelHistoricOverrideNotable_T_T_12"] = 55477,
	["AbyssJewelHistoricOverrideNotable_T_T_13"] = 4617,
	["AbyssJewelHistoricOverrideNotable_T_T_14"] = 11642,
	["AbyssJewelHistoricOverrideNotable_T_T_15"] = 38544,
	["AbyssJewelHistoricOverrideNotable_T_T_16"] = 58943,
	["AbyssJewelHistoricOverrideNotable_T_T_17"] = 55791,
	["AbyssJewelHistoricOverrideNotable_T_T_18"] = 58078,
	["AbyssJewelHistoricOverrideNotable_T_T_19"] = 20452,
	["AbyssJewelHistoricOverrideNotable_T_T_20"] = 25341,
	["AbyssJewelHistoricOverrideNotable_T_T_21"] = 46501,
	["AbyssJewelHistoricOverrideNotable_T_T_22"] = 63656,
	["AbyssJewelHistoricOverrideNotable_T_T_23"] = 34953,
	["AbyssJewelHistoricOverrideNotable_T_T_24"] = 64435,
	["AbyssJewelHistoricOverrideNotable_T_T_25"] = 12628,
}

-- [socketId] = { slot (0-based PassiveJewelSlots), hashBase (u32), candidates (placement order) }
M.SOCKETS = {
	[26725] = { slot = 0, hashBase = 270, candidates = { 13980,2645,4331,5410,44952,59589 } },
	[36634] = { slot = 1, hashBase = 41, candidates = { 7651,11526,60764 } },
	[33989] = { slot = 2, hashBase = 284, candidates = { 63759,47560,42302,61741,32655,4534,42065,17854,23221,35356,31172,30132,29274,19337 } },
	[41263] = { slot = 3, hashBase = 621, candidates = { 42103,39568,50673,24240,31356,28329,46692,22817,42714,51509,39050,34543,48617 } },
	[60735] = { slot = 4, hashBase = 514, candidates = { 61104,63585,15644,46182,50884,9472,19442,63086,36630,51213,7449,11578,19183,55,27761,22532 } },
	[61834] = { slot = 5, hashBase = 144, candidates = { 63659,37688,27417,52245 } },
	[31683] = { slot = 6, hashBase = 314, candidates = { 12611,42065,19391,30341,47560,15030,19337,40270,43677,4544,35356,64851,63759,9421 } },
	[28475] = { slot = 7, hashBase = 142, candidates = { 16150,31129,10315 } },
	[6230] = { slot = 8, hashBase = 560, candidates = { 36364,52257,2745,7604,47853,17372,17664,34478,32543,28272,59720,65265 } },
	[48768] = { slot = 9, hashBase = 241, candidates = { 23685,51606,35809,17854,46182,19183,63086,19337,61741 } },
	[34483] = { slot = 10, hashBase = 312, candidates = { 62803,59303,33099,44756,24344,11774,29530,48549,36976,5191 } },
	[7960] = { slot = 11, hashBase = 313, candidates = { 10681,5728,23940,46384,6133,27096,57079,9328,18972,45400,56237,64139 } },
	[46882] = { slot = 12, hashBase = 36, candidates = { 261,13895,61112,32858,20414,9227,712 } },
	[55190] = { slot = 13, hashBase = 61, candidates = { 5410,4331,13980,5580 } },
	[61419] = { slot = 14, hashBase = 225, candidates = { 28975,63074,55708,15083,4579,41972 } },
	[2491] = { slot = 15, hashBase = 23, candidates = { 46565,27290,59263,665 } },
	[54127] = { slot = 16, hashBase = 88, candidates = { 7062,53683,9020,6178,33887,36341,12245,65468 } },
	[32763] = { slot = 17, hashBase = 150, candidates = { 47270,19955,23427,41972,11366,42045,27434,35324,15083 } },
	[26196] = { slot = 18, hashBase = 241, candidates = { 32148,8535,49370,42914,3348,14432,20289,49214,6133 } },
	[33631] = { slot = 19, hashBase = 37, candidates = { 19715,11366,35324 } },
	[21984] = { slot = 20, hashBase = 223, candidates = { 7782,33229,26563,4810,35564,55568 } },
	[59740] = { slot = 21, hashBase = 357, candidates = { 50687,9290,33216,18308,7275,10169,35739,26356,6655,20397,49770,21816,52308,14383 } },
	[63132] = { slot = 22, hashBase = 1, candidates = { 16618,57047 } },
	[36044] = { slot = 23, hashBase = 442, candidates = { 2843,44566,10998,9736,53607,55060,55449,37302,61309,58817,64326,12337,51850,55817,9535 } },
	[36578] = { slot = 31, hashBase = 234, candidates = { 57785,17882,38479,46296,64119,31189,37872,31745,20008,10201,4447 } },
	[20785] = { slot = 32, hashBase = 470, candidates = { 53367,4661,15435,55483,9863,19546,23537,1861,17825,24736,43370,59208,32979,53600,3608,55131 } },
	[42961] = { slot = 33, hashBase = 188, candidates = { 45013,20008,35743,31189,62237,37872,31745,38479,2394,12906,44330,46296 } },
	[11753] = { slot = 34, hashBase = 204, candidates = { 42981,52684,4716,32354,2511,64321,56616,65023,25513,51867,25711,58714,24766 } },
	[23788] = { slot = 35, hashBase = 308, candidates = { 45244,42177,56714,30392,45777,49467,8791,2814,61197 } },
	[54258] = { slot = 36, hashBase = 186, candidates = { 11178,62439,5580,63031,50392,51129 } },
	[39047] = { slot = 37, hashBase = 202, candidates = { 40926,1169,18157,47490,60955 } },
	[45196] = { slot = 38, hashBase = 264, candidates = { 18496,45751,10500,26479,18505,22626,40292,14777,9187,13482,32448,48418,50392 } },
	[40415] = { slot = 39, hashBase = 473, candidates = { 37846,48014,5660,39347,25823,5686,57471,46499,28613,18397,53823,46683,1466,27687,26278 } },
	[58953] = { slot = 40, hashBase = 493, candidates = { 51394,40117,52348,54998,35876,27303,26070,64443,24438,50562,5642,4985 } },
	[19598] = { slot = 41, hashBase = 450, candidates = { 32932,56997,29372,25753,49550,28542,46060,15617,17029,15374 } },
	[15484] = { slot = 42, hashBase = 458, candidates = { 9908,6544,50562,3896,52348,27303,6304,39083,64443,42813 } },
	[24912] = { slot = 43, hashBase = 79, candidates = { 45599,10048,62609,13524,26339,18419,53237,35792,7341 } },
	[22613] = { slot = 44, hashBase = 285, candidates = { 52971,51891,21748,59214,40166,9652,30562,13844,13457,34473,19722,34324,29306,33755,52191 } },
	[42747] = { slot = 45, hashBase = 206, candidates = { 62001,4423,56366,5207,34316 } },
	[51396] = { slot = 46, hashBase = 393, candidates = { 9444,2113,38398,22726,3921,42347,37514,55835,49356,41753,2134 } },
	[47055] = { slot = 47, hashBase = 232, candidates = { 5335,55149,36776,7338,44373,51934,20495,4959,2226,40399,8831 } },
	[17820] = { slot = 48, hashBase = 254, candidates = { 52764,26104,41935,36408,36100,30546,16820,60619,18972 } },
	[38296] = { slot = 49, hashBase = 503, candidates = { 64543,27875,52803,29726,26363,48974,55114,61921,336,47418,53287,55193,40480,44573 } },
	[53779] = { slot = 50, hashBase = 345, candidates = { 28963,25362,1403,37742,38342,27513,36085,47514,47994,38628,53150 } },
	[32671] = { slot = 51, hashBase = 212, candidates = { 34300,17548,32664,1420,38969,49819,36931,48658,10451,17254 } },
	[25809] = { slot = 52, hashBase = 102, candidates = { 13724,20677,54805,5703,14559,60692,10451,5257,49819,61601,15443 } },
	[15438] = { slot = 53, hashBase = 357, candidates = { 26107,42760,47569,7809,45713,56988,41811,51871,39881,8273,24062,25361,40990,41601 } },
	[28544] = { slot = 54, hashBase = 292, candidates = { 8483,55180,41905,49088,60269,59541,40985,55847,38614,47441,33922,13542,49740,23738,44917 } },
	[36130] = { slot = 55, hashBase = 365, candidates = { 15287,54425,1506,11838,41033,43633,41394,37806,1603,7302,33093,16466,35046 } },
	[50864] = { slot = 56, hashBase = 105, candidates = { 2967,24491,16499,40345,14258,338,62887,40073,27009,26447,4627,13738,59387 } },
	[29123] = { slot = 57, hashBase = 541, candidates = { 13515,32507,62963,46365,3894,48699,31175,30720,61354,28195,23939,50715,29800,43139 } },
	[13511] = { slot = 58, hashBase = 389, candidates = { 24087,8782,3492,34531,36507,27491,60878,51169,61338,14324,23907 } },
	[25970] = { slot = 59, hashBase = 297, candidates = { 54911,31326,65016,21206,35560,7706,1823,52977,52229,3492,34531,12683 } },
	[344] = { slot = 60, hashBase = 302, candidates = { 34617,64770,9009,58016,51820,20032,55375,37967,7777,54814,18959,53910,51105,7128 } },
	[60028] = { slot = 61, hashBase = 355, candidates = { 54640,15114,6088,21251,13468,8660,16940,28482,10029,24483,14945,45422,52115,35918,49153 } },
	[38615] = { slot = 62, hashBase = 576, candidates = { 23078,28267,55450,16820,11428,21784,45632,17229,27388,4091,45874,43939,48565,53910,53030,59433,35966 } },
	[60234] = { slot = 63, hashBase = 588, candidates = { 11645,21164,58894,43250,32094,15825,61404,37778,21213,20558,27049 } },
	[57242] = { slot = 64, hashBase = 524, candidates = { 3663,17725,57921,35417,18081,30395,10873,479,7542,39857,41620,37888,52618,31955,50062,26518 } },
	[27860] = { slot = 65, hashBase = 399, candidates = { 28892,28408,38053,20963,34940,19236,42660,64240,56959,8554,4673,21453,29762 } },
	[16878] = { slot = 66, hashBase = 121, candidates = { 23630,51868,11392,27049,35618,32071 } },
}

-- Derived per-socket lookup maps (notable membership + key3 for override PRNG)
for sid, s in pairs(M.SOCKETS) do
	local c = s.candidates
	local set = {}
	for i = 1, #c do set[c[i]] = true end
	s.notableSet = set
	s.key3 = (#c > 0 and (c[1] % 2 == 1)) and c[#c] or sid
end

return M
