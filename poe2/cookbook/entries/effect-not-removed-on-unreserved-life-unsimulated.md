---
slug: effect-not-removed-on-unreserved-life-unsimulated
title: "Effect not removed when Unreserved Life is filled is only handled for life flasks"
title_zh: "「保留生命填满时效果不移除」只对生命药剂生效"
category: interaction
severity: advisory
status: active
triggers:
  items: ["blood of the warrior", "opportunity"]
misconception: "Assuming a charm or non-life flask keeps its effect when you fill your unreserved life pool, because PoB2 only handles the life-flask wording."
misconception_zh: "以为咒符或非生命药剂在保留生命填满时效果仍保留，因为 PoB2 只处理了生命药剂的说法。"
summary: "PoB2 maps only the life-flask wording of 'Effect is not removed when Unreserved Life is Filled' to LifeFlaskEffectNotRemoved; the generic wording parses to nil, so a charm or non-life flask that keeps its effect is invisible."
summary_zh: "PoB2 只把「保留生命填满时效果不移除」的**生命药剂**说法映射到 LifeFlaskEffectNotRemoved，通用说法解析为 nil，于是咒符或非生命药剂的效果保留完全不可见。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-22"
contributor: "sdwjh"
sources:
  - type: pob2_lua
    ref: "PoB2 Modules/ModParser.lua:5616"
    note: "1.0 pin: the rule 'life flask effects are not removed when unreserved life is filled' produces LifeFlaskEffectNotRemoved, and a live parse confirms it matches"
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:7296"
    note: "1.0 pin: the generic 'Effect is not removed when Unreserved Life is Filled' caches as nil, so only the life-flask variant is handled"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎侧（1.0 pin 复核）**：`Modules/ModParser.lua:5616` 的规则**强制要求
   `life flask` 前缀**：
   `["life flask effects are not removed when unreserved life is filled"]`。
   实测该前缀形式解析正确。
2. **通用形式被丢弃**：`Data/ModCache.lua:7296` 缓存为 nil——
   少了 `life flask` 三个词，整行就不匹配了。
3. **实战含义**：正常情况下把保留生命池灌满（过量喝药）会**移除**这个增益；
   这条词缀让增益继续挂着。咒符与非生命药剂同样适用。
4. **为何是 advisory**：它不产生错误数字，只是少算一条效果维持时间。