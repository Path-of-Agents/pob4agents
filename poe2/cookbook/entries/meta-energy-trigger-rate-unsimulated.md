---
slug: meta-energy-trigger-rate-unsimulated
title: "Meta-Gem Energy Triggers: PoB2 1.0 Simulates Energy Rate (Archived)"
title_zh: "Meta 能量触发技能：PoB2 1.0 已按能量触发率模拟（归档）"
category: interaction
severity: gate
status: upstream_fixed
triggers:
  skills: ["cast on critical", "cast on elemental ailment", "cast on dodge", "暴击时施放", "元素异常状态时施放", "躲闪时施放"]
misconception: "Carrying a 0.5.x habit into 1.0: assuming PoB2 still calculates socketed Meta spells as self-cast with Cast Speed and that Energy Gain always shows a 0% delta."
misconception_zh: "沿用 0.5.x 的旧习惯：以为 PoB2 仍把嵌入的 Meta 触发法术按手动施法速度结算，且能量获取词缀恒为 0% 变化。"
summary: "Archived: PoB2 1.0 accumulates Meta Energy per activator event and fires socketed spells at an Energy-derived trigger rate (Modules/CalcTriggers.lua), so Cast Speed no longer inflates them and Energy Gain shows a real delta."
summary_zh: "归档：PoB2 1.0 已按前置事件累积能量、按能量推导触发率结算嵌入法术（CalcTriggers.lua），不再吃施法速度虚增，能量获取词缀有真实面板差。"
gate_question: "Which activator skill generates Energy for your Meta gem, roughly how many boss triggers/sec do you get, and can mana sustain it?"
gate_question_zh: "你的触发构筑实际靠哪个前置技能攒能量？对单体 Boss 每秒大约触发几次嵌入法术，是否已有足够回蓝支撑？"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-12"
contributor: "pob4agents"
sources:
  - type: pob2_lua
    ref: "PoB2 Modules/CalcTriggers.lua:49,57,84,391,561,1014"
    note: "1.0 pin: the file carries a full PoE2 Meta gem simulation — Energy cost per socketed skill from energyPerCastTimeMs (49-66), maxEnergy summed over socketed skills (84-110), metaGemConfigs for Cast on Crit / Elemental Ailment / Dodge / on-hit / on-block / charm (391-427), triggerRate written into skillData (561) and calcs.triggers dispatching it (1014-1036)"
  - type: pob2_lua
    ref: "PoB2 Data/SkillStatMap.lua:198-272"
    note: "The centienergy and maximum-energy keys are mapped to skill(...) data (energyPerPowerOnCrit, energyPerMetreDodgeRolling, energyPerPowerOnShock/Ignite/Freeze, maxEnergyFromSocketedSkills), and Modules/CalcOffence.lua:3017-3023 uses skillData.triggerRate instead of Cast Speed for triggered skills"
  - type: reddit
    ref: "https://www.reddit.com/r/pathofexile2builds/comments/1ulyayu/are_dps_numbers_bugged_in_pob_for_triggered_skills/"
    note: "Historical: PoB author LocalIdentity1 confirmed in the 0.5.x era that PoE2 Meta trigger mechanics were not yet implemented, which is what this entry originally recorded"
  - type: wiki
    ref: "https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/issues/181"
    note: "Historical upstream tracking issue for Meta Energy trigger simulation (see also issues/2166); the 1.0 pin now implements it in Modules/CalcTriggers.lua"
---

## 详细实测说明 / Detailed Notes

1. **本条已归档（`upstream_fixed`）**：0.5.x 时代 PoB2 把嵌入 Meta 宝石的法术当手动施法按 `Cast Rate` 结算，`% increased Cast Speed` 会虚假拉高面板、`% increased Energy Gain` 恒为 0% 变化。该盲区在 1.0 pin 上已消失，条目转为归档，不再进入运行时触发索引，只保留历史结论供 `knowledge status/audit` 统计。
2. **1.0 已实现的证据（`dcfa74d1` pin 源码）**：
   - `Modules/CalcTriggers.lua:49-66` 定义「Meta 宝石按自身条件累积能量，达到上限即触发同组嵌入法术，超出部分丢弃」，单技能能量成本由 `energyPerCastTimeMs` 推导（`1000 / energyPerCastTimeMs` 得到每秒能量，再乘基础施法时间，附加施法时间双倍计价，`57-62`）；`84-110` 负责把同组嵌入技能的能量成本累加成 `maxEnergy`。
   - `Modules/CalcTriggers.lua:391-427` 的 `metaGemConfigs` 覆盖 Cast on Critical（暴击）、Cast on Elemental Ailment / Elemental Invocation（异常，含点燃按异常阈值缩放的 `calcAilmentEnergy`）、Cast on Dodge（翻滚整米数）、近战命中、格挡与咒符消耗；触发率随后写入 `skillData.triggerRate`（`561`），并在 `Modules/CalcOffence.lua:3017-3023` 作为 `Speed` 使用，而不是施法速度。
   - `Data/SkillStatMap.lua:198-272` 确认 `cast_on_crit_gain_X_centienergy_per_monster_power_on_crit`、`cast_on_dodge_roll_gain_X_centienergy_per_unit_travelled_while_dodge_rolling`、`..._on_shock/_on_ignite/_on_freeze`、`generic_ongoing_trigger_maximum_energy_is_total_of_socketed_skills` 等键均已映射为技能数据键（不再像 0.5.5 那样 0 命中）。
3. **1.0 仍未改动的部分（数值口径参考）**：Patch Notes 只调整了能量来源参数——`Cast on Critical` 移除一个隐藏能量倍率（`pn-1.0.0.en.md.gz:1197`），`Cast on Elemental Ailment` 的点燃能量改按异常阈值百分比缩放（`1198`）。诊断时仍应看单发均伤与真实触发频率（`Energy per second ÷ maxEnergy`），但它现在是引擎算出来的数，而不是面板假象。
