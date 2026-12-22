---
slug: flask-recoup-during-effect-unsimulated
title: "'of Damage taken during effect Recouped as Life' is mis-parsed into flat damage taken"
title_zh: "「药剂效果期间所受伤害的 % 吸纳为生命」被误解析为平坦受伤"
category: interaction
severity: gate
status: active
triggers:
  items: ["blood of the warrior"]
misconception: "Reading the panel's 'Damage Taken' number, because PoB2 turns a 30% life recoup into a flat +30 damage taken on every hit."
misconception_zh: "照抄面板上的「所受伤害」数字，因为 PoB2 把 30% 生命吸纳变成了每次受击平坦 +30 伤害。"
summary: "PoB2 parses '#% of Damage taken during effect Recouped as Life' as a flat DamageTaken BASE, so it adds the percentage as extra damage taken on every hit and credits no life recoup. The same line without 'during effect' parses correctly."
summary_zh: "PoB2 把「药剂效果期间所受伤害的 % 吸纳为生命」解析成平坦的 DamageTaken BASE，等于每次受击多算一份伤害且完全没有生命吸纳；去掉「期间」两字同一句就能正确解析。"
gate_question: "Does a flask or charm effect of yours recoup a share of the damage you take? PoB2 shows none of that recoup and instead raises the damage you take."
gate_question_zh: "你的药剂或咒符效果是否有「所受伤害按比例吸纳为生命」？PoB2 完全不算这份吸纳，反而抬高你所受的伤害。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-22"
contributor: "sdwjh"
sources:
  - type: pob2_lua
    ref: "PoB2 Modules/ModParser.lua:443"
    note: "1.0 pin: the rule 'damage taken recouped as life' produces LifeRecoup, and the identical text without 'during effect' parses correctly to LifeRecoup BASE 20"
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:4346"
    note: "1.0 pin: with 'during effect' the cached parse is DamageTaken BASE 30 plus the leftover 'Recouped as Life', which a live parse reproduces"
  - type: pob2_lua
    ref: "PoB2 Modules/CalcDefence.lua:2551"
    note: "1.0 pin: a DamageTaken BASE is read as flat damage taken (takenFlat) and added to every incoming hit"
  - type: pob2_lua
    ref: "PoB2 Modules/ConfigOptions.lua:1017,1018"
    note: "1.0 pin: the UsingFlask condition is auto-enabled when a flask is equipped, so the inflated damage applies for the whole fight"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎侧（1.0 pin 复核）**：`Modules/ModParser.lua:443` 的
   `["damage taken recouped as life"] = "LifeRecoup"` 是对的——但**同一句加上
   `during effect` 之后整行匹配失败**，退化成 `DamageTaken BASE 30` + 剩余文本。
2. **危害比"没建模"更严重**：`Modules/CalcDefence.lua:2551` 把 `DamageTaken` 的
   **BASE** 当成**平坦受伤**（`takenFlat`），于是每次受击都被加上 30 点固定伤害；
   同时**一点生命吸纳都不给**。
3. **影响面**：`Modules/ConfigOptions.lua:1017` 的 `UsingFlask` 条件在**装备了药剂时自动开启**，
   所以这个错误的 +30 平坦伤害**整场战斗都在生效**。
4. **实战含义**：药剂/咒符效果期间，受到的伤害有 30% 以生命形式返还——这是一个很大的
   生存/偷取乘区。PoB2 给的是完全相反的方向。
5. **为何是 gate**：面板数字是**主动错误**，比"缺失"更糟。