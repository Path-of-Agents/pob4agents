---
slug: rage-on-hit-during-flask-effect-unsimulated
title: "Gain Rage when Hit by an Enemy during effect breaks the whole-line match"
title_zh: "「药剂效果期间被敌人击中时获得 # 点怒火」整行匹配失败"
category: interaction
severity: gate
status: active
triggers:
  items: ["blood of the warrior"]
misconception: "Reading the Rage panel, because PoB2 shows no rage generation from this line even though the bare wording is modeled."
misconception_zh: "照抄面板上的怒火数字，因为 PoB2 不显示这条带来的怒火生成，尽管去掉「期间」的同一句是被建模的。"
summary: "PoB2 models 'Gain # Rage when Hit by an Enemy' but not the same line with a 'during effect' suffix, which parses to an empty mod list. The mechanic — rage generation while a flask or charm effect is up — is therefore invisible."
summary_zh: "PoB2 建模了「被敌人击中时获得 # 点怒火」，但同句加上「期间」后缀整行匹配失败、解析为空列表；药剂/咒符效果期间的怒火生成因此完全不可见。"
gate_question: "Does a flask or charm effect of yours grant Rage when you are hit? PoB2 models the bare wording only, so the variant shows nothing."
gate_question_zh: "你的药剂或咒符效果是否在受击时提供怒火？PoB2 只建模了不带「期间」的说法，带「期间」的变体完全不显示怒火生成。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-22"
contributor: "sdwjh"
sources:
  - type: pob2_lua
    ref: "PoB2 Modules/ModParser.lua:2896"
    note: "1.0 pin: the rule 'gain %d+ rage when hit by an enemy' produces Condition:CanGainRage and does match the bare wording, which a live parse confirms"
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:7856"
    note: "1.0 pin: with 'during effect' the cached parse is an empty mod list plus the leftover 'Rage when Hit by an Enemy', which a live parse reproduces"
  - type: pob2_lua
    ref: "PoB2 Data/ModItemExclusive.lua:5324"
    note: "1.0 pin: the unique carrying this line is the same one that mis-parses the recoup line, so the two symptoms come from one mod family"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎侧（1.0 pin 复核）**：`Modules/ModParser.lua:2896` 的
   `["gain %d+ rage when hit by an enemy"]` 匹配的是**整行**。实测
   `Gain 5 Rage when Hit by an Enemy` → `Condition:CanGainRage FLAG true`，
   而 `Gain 5 Rage when Hit by an Enemy during effect` → **空 mod 列表**。
2. **这是一个词的差距**：引擎其实已经认识"受击获得怒火"这个机制，
   缺的只是 `during effect` 这个限定（表示"仅在药剂/咒符效果期间"）。
3. **实战含义**：效果期间受击就获得怒火，等于白送怒水源——直接决定
   Vaal / 怒火系技能能不能持续转起来。
4. **为何是 gate**：它是一条**引擎本已认识**的 stat 被一个后缀打断，
   修起来是一行规则的事，但现状是玩家完全看不到这条收益。