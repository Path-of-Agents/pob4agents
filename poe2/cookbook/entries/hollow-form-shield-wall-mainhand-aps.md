---
slug: hollow-form-shield-wall-mainhand-aps
title: "Martial Artist Hollow Form + Shield Wall (NonWeaponAttack): Clone Cadence Scales with Main-Hand Weapon APS"
title_zh: "武圣虚空魅影内嵌盾墙：分身频率吃主手武器攻速而非盾墙自身攻速"
category: interaction
severity: gate
status: active
triggers:
  all_of:
    - skills: ["shield wall", "盾墙", "盾牆"]
      passives: ["hollow form technique", "martial artist", "形虚式", "空无型态之技", "空無型態之技", "武圣", "武聖"]
misconception: "Comparing main-hand weapon bases or local IAS with PoB2's Shield Wall Speed (a flat 1.0/s on the 1.0 pin), or ignoring Hollow Form's 80% cloned mana cost, Shield Wall's slam-detonation quality multiplier, and 1.0's no-Power-Charge and first-500ms rules."
misconception_zh: "用 PoB2 盾墙面板攻速（1.0 口径下恒为 1.0/s）直接对比单手武器底材或局地攻速词缀，或忽略盾墙猛击引爆品质乘区、虚空魅影 80% 复制蓝耗与 1.0 新增的禁获蓝球/前 500ms 惩罚。"
summary: "Shield Wall (NonWeaponAttack) keeps its own 1.0s attack time in PoB2 (0% delta from main-hand base APS, local IAS or Q20->Q0), while Hollow Form spawns clones off Weapon 1 local APS * 0.70. Compute clone DPS and 80% cloned mana from Weapon 1 APS, not from PoB2 Speed."
summary_zh: "PoB2 按盾墙自身 1.0s 攻时算面板（无视主手底材攻速、局地攻速与引爆品质乘区），且未计虚空魅影 80% 复制蓝耗；实际分身频率由主手局地攻速 * 0.70 决定，禁用盾墙面板 Speed 估伤害与蓝耗。"
gate_question: "Is Shield Wall socketed inside Hollow Form with a Slam detonator (alternating 1/2 cadence)? Confirm main-hand base APS & local IAS before comparing weapons."
gate_question_zh: "盾墙是否内嵌于虚空魅影并与震地/猛击交替引爆？对比主手武器底材、局地攻速或核算真实蓝耗前，须先按主手局地攻速重算分身频率。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-12"
contributor: "pob4agents"
sources:
  - type: pob2_lua
    ref: "PoB2 Data/Skills/other.lua:8895,8974,8975,8988"
    note: "1.0 pin MetaHollowFormPlayer (8895) keeps constantStats mantra_of_illusions_cloned_skill_mana_cost_% = 80 (8975) and mantra_of_illusions_bonus_illusions_when_consuming_power_charge = 2 (8974), stats cannot_gain_power_charges_during_skill (8988) plus base_deal_no_damage, and levels attackSpeedMultiplier = -30 (8990+); the cloned mana-cost key still has 0 references in Modules/*.lua and Data/SkillStatMap.lua"
  - type: pob2_lua
    ref: "PoB2 Data/Skills/act_str.lua:17319,17325,17328,17334,17393,17394"
    note: "1.0 pin ShieldWallPlayer keeps SkillType.NonWeaponAttack (17325) and attackTime = 1000 on every level (17334, i.e. 1.0s), quality shield_wall_damage_+%_final_when_slammed = 2/Q (17328) over a +100 base (17394), and adds shield_wall_damage_+%_final_for_first_500_ms_when_not_killed_by_self = -80 (17393); Modules/CalcOffence.lua:2731-2732 overwrites source.AttackRate with 1000/attackTime so weapon APS never applies, Modules/ModParser.lua:1729-1731 still excludes NonWeaponAttack from local weapon mods, and all four wall keys have 0 references in Modules/*.lua and Data/SkillStatMap.lua"
  - type: pob2_lua
    ref: "PoB2 Data/Bases/mace.lua:32,98"
    note: "1.0 one-hand mace bases: Slim Mace AttackRateBase 1.45 (32) against Morning Star 1.35 (98, paying for a 15-20% Sunder Fully Broken Armour implicit and 6.5% base crit)"
  - type: ingame_test
    ref: "https://poe2db.tw/pob/jZFSoyKNiP"
    note: "Measured on pob2 0.1.12 / PoB2 0.23.1 / 0.5.5: Morning Star (19% and 25% local IAS) and Slim Mace (20% local IAS) all yielded 1.080 Speed and 0.0% DPS delta, Q20->Q0 yielded 0.0%, and mainActiveSkill=1 (Hollow Form) produced no clone Shield Wall DPS; the 1.0 re-verification is source-level (CalcOffence.lua:2731-2732 yields a flat 1.0/s base rate)"
  - type: patch_notes
    ref: "PoE2 1.0.0 Patch Notes pn-1.0.0.en.md.gz:1099,908"
    note: "1.0: Shield Wall now has a base attack time of 1 second (previously 1.25), and the Hollow Form skill gains You cannot gain Power Charges while using this Skill"
---

## 详细实测说明 / Detailed Notes

1. **引擎盲区（1.0 pin 复核）**：
   - `Shield Wall`（盾墙）仍带 `NonWeaponAttack` 标签并自带 `attackTime = 1000`（1.0 口径 `1.0s`，0.5.5 为 `1250`；`Data/Skills/act_str.lua:17325,17334`）。`Modules/CalcOffence.lua:2731-2732` 直接把 `source.AttackRate` 覆盖成 `1000 / skillData.attackTime`，所以 PoB2 的盾墙基础攻速**恒为 `1.0/s`**（未计全局攻速与行动速度），完全不吃主手底材攻速与局地攻速词缀；局地武器命中词缀也因 `Modules/ModParser.lua:1729-1731` 的 `NonWeaponAttack` 排除标签不作用于盾墙。0.5.5 实测口径可作行为佐证：`Morning Star` 19%/25% 局地攻速与 `Slim Mace` 20% 局地攻速三者面板 Speed 相同、DPS 差 `0.0%`；`Q20→Q0` 面板差 `0.0%`；把主技能切到 `Hollow Form`（`mainActiveSkill=1`，带 `base_deal_no_damage`）也不会产出分身盾墙 DPS。
   - 盾墙被猛击引爆的 `+100% more`（`act_str.lua:17394`）加 `2%/Q` 品质乘区（`17328`，20 品质共 `+140%` ⇒ `2.40x`）在 `Modules/*.lua` 与 `Data/SkillStatMap.lua` 仍是 0 命中；`Hollow Form` 的 `80%` 复制技能蓝耗倍率（`Data/Skills/other.lua:8975`）同样 0 命中，面板既不算引爆乘区也不算蓝耗。
   - 1.0 还新增了两条 PoB2 未建模的规则：墙段成型后前 `500ms` 被非自身（例如敌方攻击）打碎时 `-80%` 更少伤害（`shield_wall_damage_+%_final_for_first_500_ms_when_not_killed_by_self = -80`，`act_str.lua:17393`），以及引导 `Hollow Form` 期间不能获得蓝球（`cannot_gain_power_charges_during_skill`，`other.lua:8988`；Patch Notes 原文见 `pn-1.0.0.en.md.gz:908`）。

2. **实机精确公式（武圣 `Martial Artist` 虚空魅影 `Hollow Form` 内嵌盾墙 `Shield Wall`）**：
   - 主手局地攻速：`Weapon_Local_APS = Base_MainHand_APS * (1 + Local_Weapon_IAS%)`
   - 分身生成频率：`Clone_Spawn_APS = Weapon_Local_APS * 0.70 * (1 + Global_AS% + Skill_Speed%) * More_AS_Mult`（`Hollow Form` 固有 `attackSpeedMultiplier = -30%`，`other.lua:8990` 起每级同值）
   - 单分身交替引爆（`Hollow Form` 内嵌 `Shield Wall` + `Earthquake`（震地）/`Slam`，1.0 禁获蓝球后仍是主流形态）：
     - `Walls_Per_Sec = Clone_Spawn_APS / 2`
     - `True_Clone_DPS`（PoB2 基础击中口径）`= PoB2_ShieldWall_AverageDamage * (Clone_Spawn_APS / 2)`（实战引爆再乘 `2.0 + 0.02 * Q`，20Q 为 `2.40x`）
     - `Real_Mana_Per_Sec = (Clone_Spawn_APS / 2) * (0.80 * SW_ManaCost + 0.80 * Detonator_ManaCost)`

3. **实战防错提示**：
   - 严禁用 PoB2 盾墙面板 Speed（1.0 起为 `1.0/s`，0.5.5 实测文案里的 `1.08/s` 已作废）直接对比单手武器底材或局地攻速词缀：按 1.0 数据，`Slim Mace`（细柄钉锤，`1.45 APS`）实际分身 DPS 比 `Morning Star`（晨星/流星锤，`1.35 APS`）高 `+7.4%`，主手 `25%` 局地攻速实增 `+25%` 分身频率。
   - 1.0 起引导 `Hollow Form` 期间无法获得蓝球，额外分身只能烧开打前攒下的蓝球（每颗 `+2` 个分身，`other.lua:8974`），别再按「引导期间自回蓝球」的旧循环估输出。
   - 墙段的前 `500ms` `-80%` 惩罚未被 PoB2 建模：若实战中盾墙常被怪打掉而不是被自己的猛击/战吼引爆，真实输出会明显低于面板折算值。
   - 单手武器局地击中词缀（例如 1.0 `Morning Star` 基底 `15-20%` 击碎满破甲）可能只作用于该武器自身击中，带 `NonWeaponAttack` 标签的 `Shield Wall` 未必能触发，配装评估需实测确认而非默认吃满。
