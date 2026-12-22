---
slug: flask-constant-effect-cannot-be-used-unsimulated
title: "A flask that cannot be used but applies its effect constantly is dropped"
title_zh: "「此药剂无法使用，但效果持续生效」的药剂被丢弃"
category: interaction
severity: advisory
status: active
triggers:
  items: ["lavianga's spirits"]
misconception: "Treating a constant-effect flask as an ordinary flask with charges and a duration, because PoB2 shows no difference."
misconception_zh: "把常驻效果的药剂当成普通的有充能、有时长的药剂，因为 PoB2 不显示任何差别。"
summary: "PoB2's flask model assumes charges and a duration, so 'This Flask cannot be Used but applies its Effect constantly' parses to nil and the always-on effect is invisible."
summary_zh: "PoB2 的药剂模型假定「充能数 + 持续时间」，于是「此药剂无法使用，但效果持续生效」解析为 nil，这个常驻效果完全不可见。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-22"
contributor: "sdwjh"
sources:
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:10188"
    note: "1.0 pin: 'This Flask cannot be Used but applies its Effect constantly' caches as nil; even 'Cannot be Used manually' parses to an empty mod list"
  - type: pob2_lua
    ref: "PoB2 Modules/ModParser.lua:925,944"
    note: "1.0 pin: the flask rules cover charges, charges gained and charges used, so the model is built around a consumable flask"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎侧（1.0 pin 复核）**：`Data/ModCache.lua:10188` 缓存为 nil。
   实测：`Cannot be Used manually` 这半句也只解析成**空列表**。
2. **模型前提不同**：PoB2 的药剂规则是围绕"可消耗药剂"建的
   （`Modules/ModParser.lua:925` 时长、`:944` 充能数），而这条药剂**根本不能被喝**，
   效果是永久的——两者不在同一个模型里。
3. **实战含义**：这是一瓶常驻药剂——没有充能、没有时长、不能主动使用。
4. **为何是 advisory**：面板不出现**错误**数字，只是少算一条；且这类药剂罕见。