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
summary: "PoB2 calculates single Ice Crystal explosion only (multi-crystal overlap is unmultiplied, while Ahn's Citadel/Kaom's Madness penalties apply); non-self shatters within 500ms deal 80% less damage (act_str.lua)."
summary_zh: "PoB2 仅按单颗冰晶爆炸算 DPS（未乘算多晶重叠）；且 500ms 内由非自身（如召唤物）击碎冰晶会吃 80% 更少伤害惩罚。"
gate_question: "Are your Ice Crystals shattered by yourself/warcry or by minions within 500ms, and how many crystals realistically overlap on bosses?"
gate_question_zh: "实战中你的冰晶主要靠自身/战吼引爆，还是会被召唤物在 500ms 内打碎？对 Boss 通常按几颗重叠估算？"
evidence_tier: engine_verified
patch_verified: "0.5.5"
verified_at: "2026-12-08"
contributor: "pob4agents"
sources:
  - type: pob2_lua
    ref: "PoB2 Data/Skills/act_str.lua:9892"
    note: "ice_crystals_damage_+%_final_for_first_500_ms_when_not_killed_by_self = -80"
---

## 详细实测说明 / Detailed Notes

1. **单冰晶面板基线**：Path of Building 2 对 `Glacial Bolt`（冰川弩箭）仅按单颗冰晶爆炸计算面板 DPS，不会自动乘算多颗冰晶重叠命中的数量；而 `Ahn's Citadel` / `Kaom's Madness` 等负面修正已计入单颗面板。
2. **500ms 非自身击碎惩罚**：PoB2 `Data/Skills/act_str.lua` 明确记录了 `ice_crystals_damage_+%_final_for_first_500_ms_when_not_killed_by_self = -80`。若召唤物、图腾或队友在冰晶生成后的 500ms 内将其打碎，该次爆炸会受到 80% 更少（Less）伤害惩罚。
3. **诊断与优化注意**：在调整冰川弩箭构筑的投射物数量、范围、战吼引爆或召唤物联动前，必须先与玩家确认冰晶的实际引爆来源与 Boss 战预期重叠数。
