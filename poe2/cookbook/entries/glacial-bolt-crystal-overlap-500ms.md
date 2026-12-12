---
slug: glacial-bolt-crystal-overlap-500ms
title: "Glacial Bolt: Single-Crystal Baseline & 500ms Non-Self -80% Penalty"
title_zh: "冰川弩箭：单冰晶面板基线与 500ms 非自身击碎 -80% 惩罚"
category: skill
severity: gate
status: active
triggers:
  skills: ["glacial bolt", "冰川弩箭", "冰川矢"]
misconception: "Assuming PoB2 multiplies overlapping Ice Crystals or ignoring the 500ms -80% less-damage penalty on non-self shatters."
misconception_zh: "误以为 PoB2 已乘算多冰晶重叠伤害，或忽略召唤物/队友在 500ms 内击碎冰晶的 -80% 更少伤害惩罚。"
summary: "PoB2 calculates a single Ice Crystal explosion only: multi-crystal overlap is never multiplied, and the non-self shatter penalty is not applied either — crystals destroyed by minions or allies within 500ms of forming deal 80% less damage (act_str.lua)."
summary_zh: "PoB2 仅按单颗冰晶爆炸算 DPS（未乘算多晶重叠）；且 500ms 内由非自身（如召唤物）击碎冰晶会吃 80% 更少伤害惩罚，面板同样未计。"
gate_question: "Are your Ice Crystals shattered by yourself/warcry or by minions within 500ms, and how many crystals realistically overlap on bosses?"
gate_question_zh: "实战中你的冰晶主要靠自身/战吼引爆，还是会被召唤物在 500ms 内打碎？对 Boss 通常按几颗重叠估算？"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-12"
contributor: "pob4agents"
sources:
  - type: pob2_lua
    ref: "PoB2 Data/Skills/act_str.lua:9922,9941"
    note: "1.0 pin: the Glacial Bolt Ice Crystal explosion statSet still has ice_crystals_damage_+%_final_for_first_500_ms_when_not_killed_by_self = -80 (9922) with is_ice_crystal_explosion (9941); the key has 0 references in Modules/*.lua and Data/SkillStatMap.lua, and no config multiplies overlapping crystals"
  - type: patch_notes
    ref: "PoE2 1.0.0 Patch Notes pn-1.0.0.en.md.gz:756,1037"
    note: "1.0 Glacial Bolt changes are limited to 20% more Area of Effect (previously +1m to Radius) and its mana cost line; neither the 500ms non-self penalty nor the single-crystal panel baseline is touched"
---

## 详细实测说明 / Detailed Notes

1. **单冰晶面板基线**：Path of Building 2 对 `Glacial Bolt`（冰川弩箭）仅按单颗冰晶爆炸计算面板 DPS，不会自动乘算多颗冰晶重叠命中的数量，也没有任何按晶数缩放的开关。
2. **500ms 非自身击碎惩罚**：1.0 pin 的 `Data/Skills/act_str.lua:9922` 仍记录 `ice_crystals_damage_+%_final_for_first_500_ms_when_not_killed_by_self = -80`，且该键在 `Modules/*.lua` 与 `Data/SkillStatMap.lua` 里仍是 0 命中。若召唤物、图腾或队友在冰晶生成后的 500ms 内将其打碎，该次爆炸会受到 80% 更少（Less）伤害，面板里看不到这笔损失。
3. **1.0 复核结论（成立）**：1.0 Patch Notes 对冰川弩箭只动了 20% 更多范围（原为 +1m 半径）与蓝耗（`pn-1.0.0.en.md.gz:756,1037`），未触及 500ms 惩罚与单晶基线，故本条结论在 1.0 成立。
4. **诊断与优化注意**：在调整冰川弩箭构筑的投射物数量、范围、战吼引爆或召唤物联动前，必须先与玩家确认冰晶的实际引爆来源与 Boss 战预期重叠数。
