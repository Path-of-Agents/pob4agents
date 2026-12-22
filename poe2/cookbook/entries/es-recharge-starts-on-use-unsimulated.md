---
slug: es-recharge-starts-on-use-unsimulated
title: "Energy Shield Recharge starts on use is not modeled"
title_zh: "「使用时能量护盾开始充能」没有被模拟"
category: interaction
severity: gate
status: active
triggers:
  items: ["nascent hope"]
misconception: "Comparing two Energy Shield setups as equal, because PoB2 shows no difference for a charm that starts the recharge on use."
misconception_zh: "比较两套能量护盾方案时认为它们等价，因为 PoB2 对「使用时开始充能」的咒符不显示任何差别。"
summary: "PoB2 has the EnergyShieldRechargeFaster stat but no rule for the 'starts on use' wording, so a charm that begins the recharge instantly parses to nil and its removal of the recharge delay is invisible."
summary_zh: "PoB2 有 EnergyShieldRechargeFaster 这个 stat，但没有匹配「使用时开始充能」这条说法的规则，于是「使用即开始充能」的咒符解析为 nil，它消除的充能延迟完全不可见。"
gate_question: "Does a charm of yours start your Energy Shield recharge the moment you use it? PoB2 shows no difference, so it cannot compare that charm against one without it."
gate_question_zh: "你的咒符是否在使用瞬间就开始能量护盾充能？PoB2 不显示差别，无法把它与没有该效果的咒符区分开。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-22"
contributor: "sdwjh"
sources:
  - type: pob2_lua
    ref: "PoB2 Modules/ModParser.lua:242"
    note: "1.0 pin: the stat 'start of energy shield recharge' maps to EnergyShieldRechargeFaster, so the stat exists in the engine"
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:7452"
    note: "1.0 pin: 'Energy Shield Recharge starts on use' caches as nil, and a live parse of both that wording and the bare 'start of energy shield recharge' returns nil"
  - type: pob2_lua
    ref: "PoB2 Data/ModItemExclusive.lua:2849"
    note: "1.0 pin: the charm unique carrying this line is the source"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎侧（1.0 pin 复核）**：`Modules/ModParser.lua:242` 有
   `["start of energy shield recharge"]` → `EnergyShieldRechargeFaster`。
   **stat 在，匹配规则不在**。
2. **实测**：对 `Energy Shield Recharge starts on use` 与裸的
   `start of energy shield recharge` 分别调用 `modLib.parseMod()`，**两者都返回 nil**。
   `Data/ModCache.lua:7452` 缓存的也是 nil。
3. **实战含义**：使用咒符瞬间就启动能量护盾充能，**直接抹掉充能延迟**——
   对护盾流是很大的即时回复，等于把 ES 缺口当场补上。
4. **为何是 gate**：护盾流对延迟极其敏感，而 PoB2 把这个差别算成 0，
   两个"要不要充能延迟"的咒符在比较里没有区别。