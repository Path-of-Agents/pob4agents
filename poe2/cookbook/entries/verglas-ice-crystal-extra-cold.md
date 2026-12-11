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
patch_verified: "0.5.5"
verified_at: "2026-12-08"
contributor: "pob4agents"
sources:
  - type: ingame_test
    ref: "PoE2 0.5.5 self/warcry Ice Crystal shatter verification"
    note: "PoB2 panel reports 0% DPS delta while Verglas reliably grants extra Cold damage in combat"
---

## 详细实测说明 / Detailed Notes

1. **未模拟机制**：`Verglas`（雨淞）在击碎冰晶后提供每 2,000 冰晶生命 1% 额外冰霜伤害（Gain as Extra Cold），持续 6 秒；当前 PoB2 未模拟该动态增益。
2. **避坑指引**：通过自身技能或战吼引爆冰晶的构筑在实战中可稳定触发该增益。执行 `what-if` 或 `ablate` 时面板显示 0% 变化属引擎盲区，切勿据此建议玩家卸下雨淞辅助。
