---
slug: shaman-adaptation-mitigation-unsimulated
title: "Reactive Growth & Avatar of Evolution: Shaman Adaptation Stacks Unsimulated"
title_zh: "应激生长与进化具象：萨满元素适应层数与翻倍减伤未被 PoB2 模拟"
category: defence
severity: advisory
status: active
triggers:
  passives: ["reactive growth", "avatar of evolution", "应激生长", "进化具象", "應激生長", "進化具象"]
misconception: "Undervaluing Shaman's Reactive Growth + Avatar of Evolution defensive nodes because PoB2 omits Adaptation stacks and Double Adaptation Effect."
misconception_zh: "看到 PoB2 元素最大承伤与 EHP 涨幅有限，误判萨满应激生长与进化具象的防御升华收益偏低。"
summary: "PoB2 drops Shaman's Adaptation stacks and Double Adaptation Effect lines on Reactive Growth and Avatar of Evolution (mod.extra discarded), applying only flat 10% less ele damage and 15% phys-as-ele. Real multi-hit elemental mitigation is much higher."
summary_zh: "PoB2 完全未模拟萨满「应激生长 + 进化具象」的元素适应层数与翻倍效果（满层额外提供 30%–60% 更少对应元素承受），面板元素承伤与 EHP 显著偏低，切勿据此误判该防御升华收益低。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-12"
contributor: "pob4agents"
sources:
  - type: pob2_lua
    ref: "PoB2 TreeData/1_0/tree.lua:134707,134716,140826,140835"
    note: "1.0 pin: Reactive Growth (node 58646, ascendancy Druid2 notable 4) lists Adapt to the highest Elemental Damage Type of each Hit you take / 10% less Elemental Damage taken / 10% less Damage taken of each Elemental Damage Type per matching Adaptation (134716-134720); Avatar of Evolution (node 61983) lists 3x 5% Physical Damage taken as Element plus Adaptations have a duration of 5 seconds and Double Adaptation Effect (140835-140841)"
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:1971,1972,4959,5903,7147"
    note: "1.0 pin parse: the per-matching-Adaptation line keeps a non-empty extra (DamageTaken MORE -10 plus leftover text) and is dropped by Classes/PassiveTree.lua:535; Adaptations have a duration of 5 seconds parses to nil (5903); Double Adaptation Effect also keeps a non-empty extra (7147); only the flat ElementalDamageTaken MORE -10 (1972) and the three 5% PhysicalDamageTakenAsX lines (4959-4961) survive"
  - type: wiki
    ref: "https://poe2db.tw/us/Reactive_Growth"
    note: "Base max 3 Adaptation stacks grant 10% less matching Elemental damage taken per stack; Avatar of Evolution extends duration to 5s and doubles Adaptation effect (up to 60% less)"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎盲区（1.0 pin 复核）**：`TreeData/1_0/tree.lua:134707`（`Reactive Growth`）与 `140826`（`Avatar of Evolution`）的「适应（Adaptation）」词条在 `Data/ModCache.lua` 里仍是残废形态：每层适应的减免（`1971`）与非空 `extra` 绑定、被 `Classes/PassiveTree.lua:535` 整行丢弃；`Adaptations have a duration of 5 seconds` 解析为 `nil`（`5903`）；`Double Adaptation Effect` 同样带非空 `extra`（`7147`）。PoB2 只生效了基础常驻 `10% less Elemental Damage taken`（`1972`）与三条 `5% Physical Damage taken as Element`（`4959-4961`）。
2. **实战防御收益**：实战受击时会按最高元素伤害类型叠加适应层数（基础上限 3 层），每层匹配适应提供 10% 更少对应元素伤害承受；点出 `Avatar of Evolution` 后适应持续 5 秒且效果翻倍（每层 20%，满层额外 60% 更少对应元素承受，且 15% 物转元承受在纯物伤战斗中也能触发适应）。评估萨满元素承伤与 EHP 时切勿按面板低估。
3. **1.0 复核结论（成立）**：1.0.0 Patch Notes 全文对 `Shaman`、`Reactive Growth`、`Avatar of Evolution`、`Adaptation` 均为 0 命中（`pn-1.0.0.en.md.gz`），`TreeData/1_0` 的节点文案与 `ModCache` 的 `nil`/`extra` 形态与 0.5.5 一致，故本条结论在 1.0 成立。
