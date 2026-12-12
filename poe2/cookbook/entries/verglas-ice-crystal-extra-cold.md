---
slug: verglas-ice-crystal-extra-cold
title: "Verglas Support: Unsimulated Extra Cold Buff on Crystal Shatter"
title_zh: "雨淞辅助：击碎冰晶获得额外冰霜伤害未被 PoB2 模拟"
category: support
severity: advisory
status: active
triggers:
  skills: ["verglas", "雨淞"]
misconception: "Dropping Verglas Support because PoB2 shows 0% DPS change when toggling it."
misconception_zh: "看到 PoB2 面板勾选/取消雨淞辅助 DPS 变化为 0%，误判其无收益并建议替换。"
summary: "PoB2 does not simulate Verglas extra Cold buff (1% Gain as Extra Cold per 2,000 Ice Crystal life destroyed for 6s); self/warcry crystal shatters trigger it reliably, so do not drop it over 0% panel delta."
summary_zh: "PoB2 未模拟雨淞击碎冰晶后的额外冰霜增益（每 2000 冰晶生命获得 1% 额外冰伤，持续 6 秒）；勿因面板 0% 变化删掉该辅助。"
evidence_tier: empirical_verified
patch_verified: "1.0.0"
verified_at: "2026-12-12"
contributor: "pob4agents"
sources:
  - type: pob2_lua
    ref: "PoB2 Data/Skills/sup_int.lua:8856,8877,8878"
    note: "1.0 pin: SupportVerglasPlayer (8856) keeps the buff stats support_crystalshatter_buff_damage_%_gained_as_extra_cold_per_2000_crystal_life = 1 (8877) and support_crystalshatter_buff_duration = 6000 (8878), and both have 0 references in Data/SkillStatMap.lua and Modules/*.lua, so the gained-as-extra-Cold buff is still never applied (Modules/CalcOffence.lua:1874-1883 does compute Ice Crystal life, but nothing consumes it here)"
  - type: pob2_lua
    ref: "PoB2 Data/Gems.lua:14955"
    note: "1.0 pin: the Verglas support gem still exists (SkillGemVerglasSupport, grantedEffectId SupportVerglasPlayer, gemFamily Verglas), so the 0% panel delta is an engine gap rather than a removed gem"
  - type: ingame_test
    ref: "PoE2 0.5.5 self/warcry Ice Crystal shatter verification"
    note: "Panel measurement on 0.5.5: PoB2 reports 0% DPS delta while Verglas reliably grants extra Cold damage in combat; the 1.0 re-verification is source-level (buff stats still unreferenced)"
---

## 详细实测说明 / Detailed Notes

1. **未模拟机制（1.0 pin 复核）**：`Verglas`（雨淞）在击碎冰晶后提供每 2,000 冰晶生命 1% 额外冰霜伤害（Gain as Extra Cold），持续 6 秒；1.0 pin 里 `Data/Skills/sup_int.lua:8856` 仍携带这两个 stat（`8877-8878`），但它们在 `Data/SkillStatMap.lua` 与 `Modules/*.lua` 均为 0 命中——引擎虽然会算冰晶生命（`Modules/CalcOffence.lua:1874-1883`），却没有任何代码把这个增益叠到伤害上。
2. **避坑指引**：通过自身技能或战吼引爆冰晶的构筑在实战中可稳定触发该增益。执行 `what-if` 或 `ablate` 时面板显示 0% 变化属引擎盲区，切勿据此建议玩家卸下雨淞辅助。
3. **1.0 复核结论（成立）**：1.0.0 Patch Notes 全文对 `Verglas` 为 0 命中（`pn-1.0.0.en.md.gz`），辅助宝石仍在上游数据里（`Data/Gems.lua:14955`），只是 buff stat 依旧未被引用，故本条结论在 1.0 成立。
