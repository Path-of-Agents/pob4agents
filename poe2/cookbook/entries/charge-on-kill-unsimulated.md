---
slug: charge-on-kill-unsimulated
title: "Chance to gain a Charge on kill is not modeled at all"
title_zh: "击败敌人获得充能球的几率完全没有被模拟"
category: combat
severity: gate
status: active
triggers:
  items: ["nascent hope", "beira's anguish"]
misconception: "Comparing two flasks or charms with a charge-on-kill suffix as equal, because PoB2 shows no effect for it."
misconception_zh: "比较两个带「击败敌人获得充能球」后缀的药剂或咒符时认为它们等价，因为 PoB2 对它不显示任何效果。"
summary: "PoB2 has no charge-on-kill rule at all: the flask and charm suffixes and the generic item affix all parse to nil, so every charge source from a kill is invisible and two items with different charge uptime look identical."
summary_zh: "PoB2 完全没有「击败敌人获得充能球」的规则：药剂/咒符后缀与通用装备词缀全部解析为 nil，所有来自击杀的充能都不可见，带不同充能续航的两件装备在面板上完全一样。"
gate_question: "Does any flask, charm or item give your build charges on kill? PoB2 models none of it, so it cannot compare two charge sources."
gate_question_zh: "你的药剂、咒符或装备里有给击杀充能的吗？PoB2 完全没建模，无法比较两个充能来源。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-22"
contributor: "sdwjh"
sources:
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:3648"
    note: "1.0 pin: '25% Chance to gain a charge when you kill an enemy' caches as nil with the leftover 'a charge'; the same holds for the 23%, 28% and 33% variants at 3587, 4003 and 4418"
  - type: pob2_lua
    ref: "PoB2 Data/ModFlask.lua:23,25"
    note: "1.0 pin: the Medic / of the Doctor / of the Surgeon flask suffixes carry this line, and the charm side does too"
  - type: pob2_lua
    ref: "PoB2 Data/ModCharm.lua:23,25"
    note: "1.0 pin: the charm suffixes carry the same charge-on-kill line"
  - type: pob2_lua
    ref: "PoB2 Data/ModItem.lua:1797"
    note: "1.0 pin: the sibling generic affix 'chance to gain a Power, Frenzy, or Endurance Charge on kill' is equally unmodeled — there is no charge-on-kill rule in the parser"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎侧（1.0 pin 复核）**：`Data/ModCache.lua:3648` 缓存的是
   `c["25% Chance to gain a charge when you kill an enemy"]={nil,"a charge  "}`。
   实际调用 `modLib.parseMod()` 同样返回 nil。
2. **一整族都是空的**：药剂后缀（`Data/ModFlask.lua:23,25`）、咒符后缀
   （`Data/ModCharm.lua:23,25`）、通用装备词缀（`Data/ModItem.lua:1797`
   `16% chance to gain a Power, Frenzy, or Endurance Charge on kill`）
   **全部未建模**——解析器里根本没有 charge-on-kill 规则。
3. **实战含义**：每次击杀有几率给一个随机力量/狂怒/耐力球，等于白送充能续航：
   多一次狂怒攻击、多一次力量暴击、多一次耐力格挡。
4. **为何是 gate**：充能续航是构筑核心价值，PoB2 显示零效果，
   **两个充能来源不同的装备在比较时完全无法区分**。