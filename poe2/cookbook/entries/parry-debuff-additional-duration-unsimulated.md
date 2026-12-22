---
slug: parry-debuff-additional-duration-unsimulated
title: "Parried Debuff lasting an additional flat second is dropped"
title_zh: "被招架减益额外持续固定秒数被丢弃"
category: defence
severity: gate
status: active
triggers:
  items: ["sanctuary sword", "mortuary sword"]
misconception: "Comparing two parry weapons as equal, because PoB2 only models the percentage form of the parry debuff duration."
misconception_zh: "比较两把招架武器时认为它们等价，因为 PoB2 只建模了被招架减益时长的百分比写法。"
summary: "PoB2 maps only the percentage form ('#% increased Parried Debuff Duration') to ParryDebuffDuration; the flat 'lasts for an additional # second' wording parses to nil, so a sword that adds a flat second of the damage-amplifying debuff looks identical to one that does not."
summary_zh: "PoB2 只把百分比写法映射到 ParryDebuffDuration；固定秒数的「额外持续 # 秒」解析为 nil，于是「多挨一秒伤害放大减益」的武器与普通武器在面板上完全一样。"
gate_question: "Does a weapon of yours add a flat second to the Parried debuff? PoB2 models only the percentage form, so the extra second of damage amplification is invisible."
gate_question_zh: "你的武器是否给被招架减益多追加一秒？PoB2 只建模了百分比写法，多出的那一秒伤害放大完全不可见。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-22"
contributor: "sdwjh"
sources:
  - type: pob2_lua
    ref: "PoB2 Modules/ModParser.lua:519"
    note: "1.0 pin: the rule 'parried debuff duration' produces ParryDebuffDuration and covers only the percentage form"
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:9251"
    note: "1.0 pin: 'Parried Debuff lasts for an additional +1 second' caches as nil with the text left over; the 'Parried lasts...' variant at 9255 behaves the same"
  - type: pob2_lua
    ref: "PoB2 Modules/CalcOffence.lua:6718,6721"
    note: "1.0 pin: the stat that would carry the flat duration is consumed here, so only the duration stat itself is missing"
  - type: pob2_lua
    ref: "PoB2 Data/ModItemExclusive.lua:185,186"
    note: "1.0 pin: the sword base implicits carry 'Parried Debuff lasts for an additional +1 second'"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎侧（1.0 pin 复核）**：`Modules/ModParser.lua:519` 的
   `["parried debuff duration"] = "ParryDebuffDuration"` 覆盖的是
   `20% increased Parried Debuff Duration` 这种**百分比**写法。
2. **固定秒数被丢弃**：`Data/ModCache.lua:9251` 缓存为 nil（剩余文本原样留下），
   `:9255` 的 `Parried lasts...` 变体同样。实测 `parseMod()` 复现。
3. **实战含义**：被招架是给敌人挂上的减益，它**放大该目标受到的伤害**。
   这条词缀给这个放大窗口**加固定一秒**，直接延长输出窗口。
4. **为何是 gate**：它是**武器基底隐词**（`Data/ModItemExclusive.lua:185,186`），
   而 PoB2 面板**确实会显示"招架时长"**——于是两把招架武器看起来一样，
   但实战的放大窗口不同。这类"面板看起来可比、实际不可比"的情况最容易误导决策。