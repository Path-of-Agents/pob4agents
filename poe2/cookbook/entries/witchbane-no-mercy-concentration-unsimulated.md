---
slug: witchbane-no-mercy-concentration-unsimulated
title: "Witchbane & No Mercy: Concentration Mechanic Unsimulated (0% Panel Delta)"
title_zh: "女巫克星与绝无慈悲：猎巫人专注值体系未被 PoB2 模拟（面板 0% 收益）"
category: ascendancy
severity: advisory
status: active
triggers:
  passives: ["witchbane", "no mercy", "女巫克星", "绝无慈悲", "絕無慈悲"]
misconception: "Treating Witchhunter's Witchbane + No Mercy ascendancy nodes as zero-DPS nodes because PoB2 shows 0% damage change."
misconception_zh: "看到 PoB2 点出女巫克星与绝无慈悲面板 DPS 变化为 0%，误判该升华路线无输出收益。"
summary: "PoB2 completely omits Witchhunter's Concentration mechanic (Witchbane + No Mercy parse to nil), showing 0% DPS gain. In real boss fights, depleting Concentration (30% boss max life, broken by hit damage) grants up to 40% More Damage, so never call these nodes dead."
summary_zh: "PoB2 完全未模拟猎巫人女巫克星与绝无慈悲的专注值体系，面板显示 0% 收益；实战对单体 Boss 打空专注条（上限为 30% 最大生命）后可稳定提供最高 40% 更多伤害，切勿误判为空点升华。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-12"
contributor: "pob4agents"
sources:
  - type: pob2_lua
    ref: "PoB2 TreeData/1_0/tree.lua:32885,32894,112143,112153"
    note: "1.0 pin: Witchbane (node 3704, ascendancy Mercenary2) carries 3 lines — Maximum Concentration equal to 30% of maximum Life, Break enemy Concentration on Hit equal to 100% of Damage Dealt, regain 10% per second after 5s without loss (32894-32898); No Mercy (node 46535) carries Deal up to 40% more Damage to Enemies based on their missing Concentration (112153)"
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:6639,7072,7222,7257"
    note: "1.0 pin: all four lines still parse to nil and are skipped by Classes/PassiveTree.lua:535, and Modules/*.lua has 0 references to Concentration, Witchbane or No Mercy"
  - type: wiki
    ref: "https://poe2db.tw/us/Concentration"
    note: "Base Concentration rule (an enemy's bar equals 30% of maximum life and is broken by hit damage) matches the 1.0 tree text of Witchbane"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎盲区（1.0 pin 复核）**：`TreeData/1_0/tree.lua:32885`（`Witchbane`，节点 `3704`）与 `112143`（`No Mercy`，节点 `46535`）的四条核心词缀在 `Data/ModCache.lua:6639, 7072, 7222, 7257` 仍全部解析为 `nil`，经 `Classes/PassiveTree.lua:535` 直接跳过；`Modules/*.lua` 中对 `Concentration`、`Witchbane`、`No Mercy` 仍为 0 命中。
2. **实战输出收益**：敌人拥有相当于 30% 最大生命的专注条，击中按 100% 伤害削减；压空 Boss 专注后，`No Mercy` 稳定提供最高 40% 独立更多伤害。这两条数值直接来自 1.0 天赋树原文，故可直接引用；专注相关的旧笔记提到「打空专注会降低敌方冷却回复」，但 1.0 节点的原文里已不再包含该行，未被独立证实前不要写进结论。
3. **1.0 复核结论（成立）**：1.0.0 Patch Notes 全文对 `Witchbane`、`No Mercy`、`Concentration` 均为 0 命中（`pn-1.0.0.en.md.gz`），`TreeData/1_0` 的 4 行文案与 0.5.5 一致、`ModCache` 仍是 `nil`，故本条结论在 1.0 成立。
