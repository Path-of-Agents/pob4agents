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
patch_verified: "1.0.0"
verified_at: "2026-12-12"
contributor: "pob4agents"
sources:
  - type: pob2_lua
    ref: "PoB2 Data/Skills/other.lua:19999,20004,20054,20062"
    note: "1.0 pin: VerisiumManifestationPlayer (19999) keeps the built-in spend-Runic-Ward text (20004) and reserves 30 Spirit per level, but its statSets only carry skill_specific_stat_description_mode = 1 and base_deal_no_damage (20054-20066), with no minionList, no attack-cadence stat and no Runic Ward spend amount, so the temporary minions produce no DPS"
  - type: pob2_lua
    ref: "PoB2 Data/Skills/other.lua:20112"
    note: "1.0 pin: the hidden TriggeredManifestRunePlayer minion skill still exists (20112), but the parent skill never links it through a minionList, so no minion actor is built for the panel"
  - type: ingame_test
    ref: "PoE2 0.5.5 Verisium Manifestations skill audit"
    note: "In-game audit on 0.5.5: temporary minion attack cadence and Runic Ward spending are not modelled in PoB2; the 1.0 re-verification is source-level"
---

## 详细实测说明 / Detailed Notes

1. **未模拟机制（1.0 pin 复核）**：`Verisium Manifestations`（维金化形，`Data/Skills/other.lua:19999`）生成的临时召唤物攻击节奏、以及对符文结界（Runic Ward）的消耗量均未被当前 PoB2 引擎模拟：该技能的 `statSets` 只有 `skill_specific_stat_description_mode` 与 `base_deal_no_damage`（`20054-20066`），没有 `minionList` 挂上隐藏的 `TriggeredManifestRunePlayer`（`20112`），因此面板不会建构召唤物、也不算符文结界花销。
2. **避坑指引**：在诊断或精简技能组时，不可仅因 PoB2 主技能 DPS 面板无变动就建议移除该技能；需结合玩家实战用法确认其功能定位。
3. **1.0 复核结论（成立）**：1.0.0 Patch Notes 全文对 `Verisium Manifestations` 为 0 命中（`pn-1.0.0.en.md.gz` 仅有的 `Verisium` 命中是符文大师升级与武器特效，与本技能无关），数据形态与 0.5.5 一致，故本条结论在 1.0 成立。
