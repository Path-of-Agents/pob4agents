---
slug: scarred-faith-es-recoup-unsimulated
title: "Scarred Faith: PoB2 Applies ES Penalties Only and Drops Prevented-Phys Recoup"
title_zh: "创痛信仰：PoB2 仅套用禁充能与护甲上限惩罚，丢弃核心物伤回溯护盾收益"
category: keystone
severity: advisory
status: active
triggers:
  passives: ["scarred faith", "创痛信仰", "伤痕信念", "創痛信仰"]
misconception: "Unallocating Scarred Faith because PoB2 shows severe ES recovery loss without modeling its prevented Physical Damage recouped as ES."
misconception_zh: "看到点出创痛信仰后 PoB2 护盾回复与可用上限暴跌，误以为该基石纯负收益而建议取消。"
summary: "PoB2 applies Scarred Faith's downsides (no ES recharge, Armour cap on ES recovery) while dropping its core upside (5% prevented Phys recouped as ES per enemy Power) and missing its no-ES-regen line. Do not recommend unallocating it over PoB2 recovery drops."
summary_zh: "PoB2 对创痛信仰只算了禁充能与护甲截断上限两个负面惩罚，完全丢弃了「被减免物伤按敌方力量回溯为护盾」的核心收益且漏禁护盾再生；勿仅因面板回复暴跌就建议取消该基石。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-12"
contributor: "pob4agents"
sources:
  - type: pob2_lua
    ref: "PoB2 TreeData/1_0/tree.lua:117700,117704"
    note: "1.0 pin: keystone node 49547 (Scarred Faith, stringId passive_keystone_alternate_es_recovery) carries all 4 stat lines inside one stats[1] string: 5% of Physical Damage prevented Recouped as Energy Shield per monster Power, Energy Shield does not Recharge, You cannot Recover Energy Shield from Regeneration, You cannot Recover Energy Shield to above Armour"
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:4957,7313,10347,10349"
    note: "1.0 pin parse: line 1 keeps a non-empty extra (PhysicalDamage BASE 5 plus leftover text) and is dropped by Classes/PassiveTree.lua:535; line 2 maps to NoEnergyShieldRecharge (Modules/CalcDefence.lua:1760); line 3 parses to nil; line 4 maps to ArmourESRecoveryCap (Modules/CalcDefence.lua:1480-1483, ModParser.lua:5718)"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 单向解析失衡（1.0 pin 复核）**：`TreeData/1_0/tree.lua:117700` 的 `Scarred Faith`（节点 `49547`）把 4 条词缀写在同一条 `stats[1]` 里，但引擎里仍是严重偏科：
   - 第 1 行核心正面词条（每点敌人力量将 5% 被减免物理伤害回溯为护盾）在 `Data/ModCache.lua:4957` 只解出 `PhysicalDamage BASE 5`，余下文字成了非空 `extra`，按 `Classes/PassiveTree.lua:535`（`if mod.list and not mod.extra`）整行被丢弃；
   - 第 3 行禁用护盾再生在 `Data/ModCache.lua:10347` 解析为 `nil`（未生效，搭配护盾秒回时面板反而会错算未禁止）；
   - 第 2 行（`ModCache.lua:7313`，`NoEnergyShieldRecharge`，经 `Modules/CalcDefence.lua:1760` 生效）与第 4 行（`ModCache.lua:10349`，`ArmourESRecoveryCap`，`Modules/ModParser.lua:5718` + `Modules/CalcDefence.lua:1480-1483` 将可回复护盾上限截断为护甲值）均正常生效。
2. **实战价值与诊断提醒**：面对 Power 20 的传奇 Boss，高护甲构筑可将减免掉的物理伤害按 100% 回溯为能量护盾。评估护甲+护盾混合构筑时，切勿因面板护盾回复暴跌就建议取消 `Scarred Faith`，同时也需人工核查构筑是否误依赖了已被禁用的护盾再生。
3. **1.0 复核结论（成立）**：1.0.0 Patch Notes 全文 0 次提及 `Scarred Faith`（`pn-1.0.0.en.md.gz` 检索 0 命中），`TreeData/1_0` 节点的 4 条词缀与 `Data/ModCache.lua` 的解析结果同上，故本条结论在 1.0 成立。
