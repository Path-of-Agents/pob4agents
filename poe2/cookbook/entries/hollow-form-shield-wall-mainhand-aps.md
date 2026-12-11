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
misconception: "Comparing main-hand weapon bases or local IAS using PoB2's Shield Wall Speed (1.08/s), or ignoring Hollow Form's 80% cloned mana cost and Shield Wall's slam-detonation quality multiplier."
misconception_zh: "用 PoB2 盾墙面板攻速（如 1.08/s）直接对比单手武器底材或局地攻速词缀，或忽略盾墙猛击引爆品质乘区与虚空魅影 80% 复制蓝耗。"
summary: "Shield Wall (NonWeaponAttack) uses its own 1.25s attack time in PoB2 (0% delta from main-hand base APS/local IAS or Q20->Q0), while Hollow Form spawns clones off Weapon 1 local APS * 0.70. Compute true clone DPS & 80% cloned mana from Weapon 1 APS instead of PoB2 Speed."
summary_zh: "PoB2 按盾墙自身 1.25s 攻时算面板（完全无视主手底材攻速、局地攻速与引爆品质乘区），且未计虚空魅影 80% 复制蓝耗。实际分身频率由主手局地攻速 * 0.70 决定，严禁用盾墙面板 Speed 对比武器或估蓝耗。"
gate_question: "Is Shield Wall socketed inside Hollow Form with a Slam detonator (alternating 1/2 cadence)? Confirm main-hand base APS & local IAS before comparing weapons."
gate_question_zh: "盾墙是否内嵌于虚空魅影并与震地/猛击交替引爆？对比主手武器底材、局地攻速或核算真实蓝耗前，须先按主手局地攻速重算分身频率。"
evidence_tier: engine_verified
patch_verified: "0.5.5"
verified_at: "2026-12-09"
contributor: "pob4agents"
sources:
  - type: pob2_lua
    ref: "PoB2 Data/Skills/other.lua:8816-9032"
    note: "MetaHollowFormPlayer defines attackSpeedMultiplier = -30, mantra_of_illusions_cloned_skill_mana_cost_% = 80 (0 refs in Modules/*.lua & SkillStatMap.lua), and base_deal_no_damage; TreeData/0_5/tree.lua:26177-26196 grants Hollow Form via Martial Artist notable Hollow Form Technique"
  - type: pob2_lua
    ref: "PoB2 Data/Skills/act_str.lua:17263-17358"
    note: "ShieldWallPlayer carries SkillType.NonWeaponAttack, attackTime = 1250 (1.25s), and shield_wall_damage_+%_final_when_slammed (100 base + 2/Q, 0 refs in Modules/*.lua & SkillStatMap.lua); Modules/ModParser.lua:1714-1716 excludes NonWeaponAttack from local weapon-hit mods"
  - type: ingame_test
    ref: "https://poe2db.tw/pob/jZFSoyKNiP"
    note: "Verified in pob2 0.1.12 / PoB2 0.23.1 / 0.5.5: Morning Star (19% / 25% local IAS) and Slim Mace (20% local IAS) all yield 1.080 Speed and 0.0% DPS delta; Q20->Q0 yields 0.0% delta; mainActiveSkill=1 (Hollow Form) produces no clone Shield Wall DPS"
  - type: patch_notes
    ref: "https://pathofexile2.com/community/post/683"
    note: "PoE2 1.0 adjusts Shield Wall base attack time to 1.0s, removes Power Charge generation for Hollow Form clone loops, and updates 1H mace speeds and implicits (Slim Mace 1.45 APS vs Morning Star 1.35 APS)"
---

## 详细实测说明 / Detailed Notes

1. **引擎盲区（PoB2 0.5.5 实测，核验基线 `pob2 0.1.12 / PoB2 0.23.1 / 0.5.5`，实测档案 `poe2db.tw/pob/jZFSoyKNiP`）**：
   - `Shield Wall`（盾墙）带有 `NonWeaponAttack` 标签并自带 `1.25s` 基础攻时（`attackTime = 1250`，PoE2 1.0 调整为 `1.0s`）。
   - PoB2 选中 `Shield Wall` 时按 `CombinedDPS = AverageDamage * ShieldWall_Own_Speed`（例如 `0.80 * 1.35 = 1.08/s`）计算，完全忽略主手武器（`Weapon 1`）的底材攻速与局地攻速词缀——实测 `Morning Star`（晨星/流星锤）19% 局地攻速、`Morning Star` 25% 局地攻速与 `Slim Mace`（细柄钉锤/纖細之錘）20% 局地攻速三者面板 Speed 均为 `1.080`、DPS 差 `0.0%`；切换到 `mainActiveSkill=1`（`Hollow Form` / 虚空魅影，带有 `base_deal_no_damage`）也无法产出分身盾墙 DPS。
   - 同时 PoB2 0.5.5 未将盾墙被猛击引爆的 `+100% more + 2%/Q` 品质乘区（`shield_wall_damage_+%_final_when_slammed`，实测 Q20→Q0 面板差 `0.0%`）以及 `Hollow Form` 的 `80%` 复制技能蓝耗倍率（`mantra_of_illusions_cloned_skill_mana_cost_% = 80`）计入面板。

2. **实机精确公式（武圣 `Martial Artist` 虚空魅影 `Hollow Form` 内嵌盾墙 `Shield Wall`）**：
   - 主手局地攻速：`Weapon_Local_APS = Base_MainHand_APS * (1 + Local_Weapon_IAS%)`
   - 分身生成频率：`Clone_Spawn_APS = Weapon_Local_APS * 0.70 * (1 + Global_AS% + Skill_Speed%) * More_AS_Mult`（`Hollow Form` 固有 `attackSpeedMultiplier = -30%`）
   - 单分身交替引爆（`Hollow Form` 内嵌 `Shield Wall` + `Earthquake`（震地）/`Slam`，PoE2 1.0 禁获蓝球后为主流形态）：
     - `Walls_Per_Sec = Clone_Spawn_APS / 2`
     - `True_Clone_DPS`（PoB2 基础击中口径）`= PoB2_ShieldWall_AverageDamage * (Clone_Spawn_APS / 2)`（实战引爆再乘 `2.0 + 0.02 * Q`，20Q 为 `2.40x`）
     - `Real_Mana_Per_Sec = (Clone_Spawn_APS / 2) * (0.80 * SW_ManaCost + 0.80 * Detonator_ManaCost)`

3. **实战防错提示**：
   - 严禁用 PoB2 盾墙面板 Speed（如 `1.08/s`）直接对比单手武器底材或局地攻速词缀：按 PoE2 1.0 数据，`Slim Mace`（细柄钉锤，`1.45 APS`）实际分身 DPS 比 `Morning Star`（晨星/流星锤，`1.35 APS`）高 `+7.4%`，主手 `25%` 局地攻速实增 `+25%` 分身频率。
   - 单手武器局地击中词缀（例如 1.0 `Morning Star` 基底 `15-20%` 撕裂破甲）可能限定该武器自身击中（PoB2 `Modules/ModParser.lua` 对局地武器击中词缀同样附加 `NonWeaponAttack` 排除标签），带 `NonWeaponAttack` 标签的 `Shield Wall` 未必能触发，配装评估需实测确认而非默认吃满。
