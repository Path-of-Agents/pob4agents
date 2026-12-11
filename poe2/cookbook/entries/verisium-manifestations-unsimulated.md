---
slug: verisium-manifestations-unsimulated
title: "Verisium Manifestations: Unsimulated Minion Cadence & Runic Ward Spend"
title_zh: "维金化形：临时召唤物攻击频率与符文结界消耗未被 PoB2 模拟"
category: skill
severity: advisory
status: active
triggers:
  skills: ["verisium manifestations", "维金化形", "維金化形"]
misconception: "Treating Verisium Manifestations as zero-impact or removing it because PoB2 omits its minion DPS and Runic Ward spending."
misconception_zh: "因 PoB2 未显示维金化形的召唤物伤害或符文结界消耗，误判其无效而直接移除。"
summary: "PoB2 does not simulate Verisium Manifestations temporary minion attack cadence or Runic Ward spending; confirm its real combat role before dropping the skill."
summary_zh: "PoB2 未模拟维金化形的临时召唤物攻击频率与符文结界消耗；勿仅凭面板无变化直接删技能。"
evidence_tier: empirical_verified
patch_verified: "0.5.5"
verified_at: "2026-12-08"
contributor: "pob4agents"
sources:
  - type: ingame_test
    ref: "PoE2 0.5.5 Verisium Manifestations skill audit"
    note: "Temporary minion attack cadence and Runic Ward spending are not modeled in PoB2"
---

## 详细实测说明 / Detailed Notes

1. **未模拟机制**：`Verisium Manifestations`（维金化形）生成的临时召唤物攻击节奏以及对符文结界（Runic Ward）的消耗均未被当前 PoB2 引擎模拟。
2. **避坑指引**：在诊断或精简技能组时，不可仅因 PoB2 主技能 DPS 面板无变动就建议移除该技能；需结合玩家实战用法确认其功能定位。
