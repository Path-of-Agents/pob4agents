---
slug: charm-onslaught-during-effect-unsimulated
title: "Charm effect granting Onslaught is not modeled"
title_zh: "咒符效果提供的猛攻没有被模拟"
category: interaction
severity: gate
status: active
triggers:
  items: ["the fall of the axe"]
misconception: "Evaluating a charm that grants Onslaught as if it gave nothing, because PoB2 never turns that line into the Onslaught condition."
misconception_zh: "把提供猛攻的咒符当成没有收益，因为 PoB2 从不把这条词缀转成猛攻条件。"
summary: "PoB2 already models the Onslaught condition, but no rule turns a charm's 'Grants Onslaught during effect' into it, so the whole buff is invisible. Onslaught is one of the largest always-on DPS buffs in PoE2."
summary_zh: "PoB2 已经有猛攻条件，但没有任何规则把咒符的「效果期间获得猛攻」转成它，于是整个增益不可见；猛攻是 PoE2 最大的常驻 DPS 增益之一。"
gate_question: "Does a charm of yours grant Onslaught while its effect is up? PoB2 never applies that line, so the buff is worth nothing."
gate_question_zh: "你的咒符效果期间是否提供猛攻？PoB2 认识猛攻条件，却不会从这条词缀施加它，于是这个增益在面板上毫无价值。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-22"
contributor: "sdwjh"
sources:
  - type: pob2_lua
    ref: "PoB2 Modules/ModParser.lua:964"
    note: "1.0 pin: the rule 'onslaught' produces Condition:Onslaught, so the condition itself exists and is evaluated"
  - type: pob2_lua
    ref: "PoB2 Classes/ConfigTab.lua:1317"
    note: "1.0 pin: the config toggle that applies the Onslaught condition is present and works when the condition is granted by another source"
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:8171"
    note: "1.0 pin: 'Grants Onslaught during effect' caches as nil, and a live parse reproduces it — nothing maps the line to the condition"
  - type: pob2_lua
    ref: "PoB2 Data/ModItemExclusive.lua:2848"
    note: "1.0 pin: the charm unique carrying this line is the source"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎侧（1.0 pin 复核）**：`Modules/ModParser.lua:964` 有
   `["onslaught"] = "Condition:Onslaught"`，`Classes/ConfigTab.lua:1317` 的
   `CondBuff_Onslaught` 开关也在——**条件本身是完整可用的**。
2. **缺的只是入口**：`Data/ModCache.lua:8171` 显示
   `Grants Onslaught during effect` 缓存为 nil；实测 `parseMod()` 同样返回 nil。
   没有任何规则把这条词缀转成 `Condition:Onslaught`。
3. **实战含义**：咒符效果期间获得猛攻——PoE2 里最大的常驻 DPS 增益之一，
   通常给整个战斗全程，而 PoB2 把它算成 0。
4. **为何是 gate**：这不是"缺一个小数值"，而是**一整条 DPS 增益线消失**，
   会直接把带该词缀的咒符排到榜外。