---
slug: possessed-by-azmerian-spirit-unsimulated
title: "Possessing an Azmerian Spirit has no representation in PoB2"
title_zh: "附身阿兹莫里之灵在 PoB2 里没有任何表示"
category: unique
severity: advisory
status: active
triggers:
  items: ["rite of passage"]
misconception: "Comparing two charm uniques that differ only in their spirit effect as equal, because PoB2 has no possession or transformation model at all."
misconception_zh: "比较两个只在附身效果上不同的咒符暗金时认为它们等价，因为 PoB2 根本没有附身/变身模型。"
summary: "PoB2 has no possession or transformation model, so all nine 'Possessed by Spirit Of The *' charm uniques parse to nil and their combat-stat swap is invisible."
summary_zh: "PoB2 没有附身/变身模型，于是九条「被阿兹莫里之灵附身」的咒符暗金全部解析为 nil，它们替换战斗属性的效果完全不可见。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-22"
contributor: "sdwjh"
sources:
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:9331"
    note: "1.0 pin: 'Possessed by Spirit Of The Bear for 20 seconds on use' caches as nil; the eight other spirits at 9333-9356 behave the same"
  - type: pob2_lua
    ref: "PoB2 Data/ModItemExclusive.lua:2857,2865"
    note: "1.0 pin: the nine charm uniques carrying the line are the source"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎侧（1.0 pin 复核）**：`Data/ModCache.lua:9331` 缓存为 nil，
   `:9333-9356` 的另外八种灵（熊/猪/猫/枭/牛/灵长/蛇/鹿/狼）同样。
   实测 `parseMod()` 复现。
2. **缺的是一整类模型**：不是某条规则，而是**附身/变身**这个概念本身——
   PoB2 无法表达"用这只灵替换你的战斗属性 20 秒"。
3. **实战含义**：使用咒符后短暂变成阿兹莫里之灵，
   战斗属性（攻速、伤害、防御等）在那段时间整体替换。
4. **为何是 advisory**：它属于**整套变身系统缺失**，
   单条声明只能提示"这一族没算"，无法给出可用于决策的数字。