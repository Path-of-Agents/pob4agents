# PoE2 1.0 Unverified / Unmeasured Mechanics Quarantine

本文件严格隔离**尚未取得 PoB2 `1_0`（`v0.26.0`）`.lua` 源码、官方 1.0 补丁说明或 `poe2db.tw` 确定性出处**的社区假设、未实装表项与估算值。
**铁律**：本文件所列条目**严禁**冒充精确官方公式写入 `poe2/packages/game-data/src/` 或 `poe2/assets/data/mechanics_facts.json` 知识卡。

> **1.0 隔离解除说明**：PoE2 `1.0.0` *Conquerors of Wraeclast*（《瓦尔克拉斯征服者》）完整英文官方 Patch Notes（`pathofexile2.com/community/post/683`，含 12/08–12/11 终稿）与 PoB2 正式版 `v0.26.0`（`3d6df1a6`，原生 `TreeData/1_0/tree.lua`）均已落地；原「PoE2 1.0 上线日期与未实装职业数值 / 8 职业 23 升华」隔离项已正式解除，现网基线为 **10 职业 / 27 升华**（新增 `The Duelist`：骑士 `The Knight` / 武器大师 `The Master at Arms`；`The Shadow`：刺客 `The Assassin` / 潜行者 `The Infiltrator`），`mechanics_facts.json` 全部 65 张知识卡亦已核销至 `1.0.0`。下表仅保留 1.0 下仍缺实测权重或 PoB2 尚未模拟的隔离项。

| 条目 | 当前状态 | 隔离原因与缺失证据 | 工程处置 |
|---|---|---|---|
| 无 Boss 预兆裸点深渊亵渎词缀权重（社区常用 `2500`）与 563 样本锁骨首格保底假设 | `empirical_estimate` | `poe2db.tw` 仅标 `1` 占位，缺乏官方或大样本可复现权重表 | 仅用于 `craft` 离线估算并强制标注 `weight_confidence="empirical_estimate"`，绝不冒充精确概率 |
| `Omen of Catalysing Exaltation` 催化剂品质权重公式 | `empirical_estimate` | GGG 从未公布公式，当前采用 Craft of Exile 实机拟合曲线（`Q<=20` `1+0.20*Q`，`>20` `5+0.12*(Q-20)`） | 强制标注 `empirical_estimate`，绝不宣称为解包定值 |
| 深渊印记等级公式 `floor(ilvl * 0.4)` | `unverified` | 仅见社区覆盖层推测，无 PoB2 源码或 GGG 补丁实证 | 隔离不采用，不写入机制卡片 |
| 护符 / 引路石 / 药剂 / 珠宝 / 1.0 新增未实测底材（单双手剑、匕首、陷阱等）常规词缀权重 | `unmeasured` | `modsview_weights.json.gz` 中 `has_measured_normal_weights=false` | `craft` 强制披露 `weight_confidence="unmeasured"`，禁止伪造精确赔率 |
| 1.0 *Conquerors of Wraeclast* 城堡新工艺材料（重铸随机分裂词缀）权重与掉落率 | `unmeasured` | 官方 PN 确认了机制，但未公布具体词缀权重池与掉落概率 | 禁止写进精确赔率求解器，待实测或解包后评估 |
| `Undying Hate` / `Heroic Tragedy` 永恒珠宝大点与深渊亵渎覆写 | `runtime_shield_simulated` | 本仓自研 Zero-LUT `TinyMT32` 运行期护盾已对单构筑实时模拟 `Heroic Tragedy` / `Undying Hate` 被征服大点与 25 条 `AbyssJewelHistoricOverrideNotable` 深渊亵渎大点覆写（`1_0` 天赋树全量 0 误差对拍通过，上游 PR #3194 合入后 Layer B 自动退位）；但仍不伪造 60 孔离线寻种 LUT，且 `"if you have at least 100 Tribute"` 条件词条在 PoB2 `v0.28.1` 中尚未解析 | 单构筑实算由运行期护盾直接计入面板；`timelessSeedLutFabricated` 保持 `false`（不提供离线寻种）；未解析的 `"if you have at least 100 Tribute"` 词条继续由 `red_text_probe` 透明暴露，不假装模拟 |
| 咒符（护符，`Charm`，1.0 上限 6 栏）Boss 战常驻覆盖率百分比 | `unverified` | 依赖战斗节奏、充能获取与被击频率，无统一确定性公式 | 禁止硬编码覆盖率或将咒符计入常驻抗性面板 |
| `Tame Beast` 野外随机金怪光环自动打分 | `unverified` | 无权威全量词缀组合权重数据库 | 拒绝自动打分 |
| `Tempest Bell` 敲钟频率、`Infernal Cry` 增伤循环、`Verglas` 冰晶生命额外冰伤、`Verisium Manifestations` 召唤/符文结界循环、`Glacial Bolt` 多冰晶重叠、`Sorcery Ward` `CalcDefence.lua` 5,000 硬封顶，以及部分 1.0 新基石/升华未模拟机制（如 `Embrace the Night` / `Nightguard`、部分决斗者/暗影红字） | `PoB2未模拟` | PoB2 `v0.26.0` 引擎尚未完整模拟上述机制（`SorceryWardPlayer` 已在 `Data/Skills/other.lua:17084-17097` 写入 `5000` 上限但 `CalcDefence.lua` 尚未对 `ElementalAegisValue` 截断；`SupportVerglasPlayer` 与 `VerisiumManifestationPlayer` 在 `Modules/` 无挂钩） | 一律标注 `[PoB2未模拟]` 或按实证红线手动封顶，严禁外部编造假 DPS 或假 EHP |
| `Meta` 能量触发率 | `upstream_fixed` | PoB2 `v0.26.0`（`3d6df1a6`）已由 `Modules/CalcTriggers.lua` 完整模拟（含 1.0 100% 异常阈值上限、能量成本、上限与触发率），菜谱条目 `meta-energy-trigger-rate-unsimulated` 已转 `upstream_fixed` | 按引擎 `TriggerRate` 报告触发频率，不再标注 `[PoB2未模拟]` |
| 角色物品稀有度（Player IIR）精确边际递减曲线与社区收益区间（`~100–125%` / `>150%`） | `empirical_estimate` | GGG 仅确认角色 IIR 与区域 IIR 分桶相乘且角色 IIR 存在边际递减，从未公开具体衰减函数或精确拐点常数 | 仅作经验区间提示并标注 `empirical_estimate`，绝不将社区拐点写入精确公式或硬性阈值 |
| 丝克玛试炼扎罗克（Zarokh）暗金圣物精确掉率表与社区 `120%` / `155%+` 祭坛配装经验阈值 | `empirical_estimate` | 官方仅确认扎罗克保底掉落暗金圣物且受怪物掉落圣物数量缩放，未公布精确暗金圣物掉率表；`120%` 与配合 `+30%` 恩赐的 `155%+` 属社区刷图配装经验口径 | 仅作经验配装参考并标注 `empirical_estimate`，绝不将社区阈值宣称为官方写死常量 |
| `Elemental Discharge` 单次消耗的感电层数、冻结次数及先后顺序 | `empirical_estimate` | 单场传奇 Boss 录像的状态栏：感电每次少一层，先消旧层与先消新层均出现；4 次冻结均从剩余 `3` 次直接归零。玩家实测报告「一次吃完 3 次冻结＝3 份冰伤」，本仓库未收录其单次伤害数据；PoB2 `v0.28.1` 只计一份，无官方说明 | `solvers` 的 `replayBlueflame` 以 `shockConsumption` / `freezeConsumption` 由调用方显式选择；`dischargeDamage` 按实际消耗次数生成冰霜基础伤害（消耗 3 次或 4 次时分别计 3 份或 4 份），火转冰的部分只算一次。均不接入 CLI 与默认 DPS |
| `Elemental Discharge` 伤害放行口径：只造成与被消耗异常匹配的**最终**元素伤害类型（转换与「获得额外」之后）；命中条件随触发来源变化（见下行） | `empirical_estimate` | 同一角色、同一 Boss 的逐帧录像，装备含 100% 火转冰：附加 32% 火时，仅消耗点燃的 8 发为 27,431–40,526（均值 33,868）；改为附加 32% 冰后，3 发为 2,681 / 4,487 / 4,206（含 `Volatile Ice` 自身命中）。再加 100% 电转冰时，消耗点燃＋感电的 1 发为 34,269，未见电伤份额。与技能说明及 PoB2 `v0.28.1`（`60e8e7c4`）`sup_int.lua` 的 `DealNoFire` / `DealNoCold` / `DealNoLightning` 一致。消耗前状态仅为玩家观察；全转混沌时是否绕过限制仅有一名玩家报告，与 PoB2 的 `DealNoChaos` 不一致，仅在下行实验模型中显式传入 | `dischargeDamage` 先按本次消耗选择各系基础伤害，调用方通过第三个参数 `resolveHit` 用同一份基础伤害计算转换与额外获得，再按消耗的异常过滤最终类型。仅消耗点燃时，100 火焰基础伤害全部转冰并额外获得 46% 火焰伤害，最终只保留 46 火伤。多份冰霜基础对其余元素额外伤害的贡献按玩家反馈建模，未收录独立逐系测量。未传回调时只适用于各系互不影响的情形，不可直接输入三异常面板结果 |
| `Elemental Discharge` 全基础与双触发假设 | `empirical_estimate` | 玩家木桩对照，每组 10 次，低等级辅助与高等级武器合计。开启 60% 对元素异常敌人增伤时，仅点燃约 +1.4%，点燃并感电约 +35.0%（基础增伤 78%，全额预测 +33.7%）。混合读数不能确定触发顺序或单独证明辅助享受该词缀。玩家魔力风暴对照，单感电 2206 → 3960（+1754），感电加冻结 5453 → 7243（+1790）。增量接近，支持电伤只计一次。样本量未知，未单独验证转混沌、火转冰及武器先后顺序 | 可选 `estimateDischargeHit` 先对一份完整基础算转化和额外获得。辅助首击按消耗的异常放行元素，后续每次仅放行冰，显式转混沌逐击保留。武器另算一次，仅放行火与转混沌。武器按触发前感电和冻结，辅助按剩余感电层数计算承伤，每击先扣一次冻结，最后一次耗尽后不再按冻结目标算。首击感电条件可选 `before` 或 `remaining`。顶层状态表示首击，`damage` 是合计，`groups` 按顺序给出每击数值、条件与重复次数。未模拟重新施加、其他异常或武器冷却。保留原函数与默认 DPS |
| 双解放联动 | `empirical_estimate` | 玩家报告单打 1 层，点燃触发双解放并由武器感电时 4 层，再加冻结为 6 层。假设每击计一层且未触顶，扣掉触发技后分别为 3 和 5 击。层数无法单独确定结算顺序或感电易伤。 | 可选 `estimateDualDischarge` 独立计算武器冷却和解放秒伤。假设初始辅助不享受武器新挂的感电，新感电与第一次冻结合并消耗。详见下方示例。 |
| `Elemental Discharge` 触发技能等级是否双重受益（被辅助技能 `+1` 级时触发技能 `+2` 级） | `unverified` | 仅一名玩家的实机观察；PoB2 `v0.28.1` 只计一次 | 不写入等级计算，报告等级与伤害时以引擎值为准 |
| `Earthshatter`（尖刺战吼）的余震期望伤害：被新尖刺顶掉的尖刺仍会触发余震并在结算前继续计入每根尖刺的品质增伤，计数可超过 10 根上限 | `empirical_estimate` | 玩家在 1.0.0、21 级尖刺战吼构筑中实测；PoB2 `v0.28.1` 的默认 `CombinedDPS` 只按 `Slam` 伤害套计算，未计余震、额外裂缝、分叉与每根尖刺的品质增伤；玩家于官方论坛 Bug 帖 #4012410 报告余震疑似按 `Explosion` 而非 `Slam` 伤害效用结算，未经 GGG 官方确认，可能随版本修复；超过 10 根的计数与品质放大亦无官方说明 | `solvers` 的 `estimateEarthshatterDps` 要求调用方提供 `countedSpikes`（不封顶 10）与 `explosionHit`（由调用方按 `Explosion` 伤害套及其余全局乘区折算）；不自动读取构筑、不接入 CLI 与默认 DPS |
| `Earthshatter`（尖刺战吼）的期望 DPS 口径 | `empirical_estimate` | 按 1.0 的 Surpassing 规则，余震几率超过 100% 时线性超过每次 1 个，114% 的期望为每根尖刺 1.14 次；每点有效品质每根尖刺 +0.3% more，命中品质乘区按 `1 + 0.003 × Q × N` 相加；此为玩家实测口径，未经 GGG 官方确认，不含直接 Slam 命中或手动战吼引爆 | `estimateEarthshatterDps` 按 `f × F × (A/100) × D_exp × (1 + 0.003 × Q × N)` 返回期望余震次数/秒、品质乘区与期望余震 DPS，不接入 CLI 与默认 DPS |

## 双解放联动示例

传入按毫秒排序的消耗记录。可以用 `replayBlueflame` 的有效消耗行作为起点，逐行附上武器实际能施加的异常。调用方决定初始状态、触发频率、异常免疫和施加结果。这里假设武器每次就绪都能成功感电并冻结，冷却 1000 毫秒，仅用于演示。

```ts
import { estimateDualDischarge } from "@pob4agents/solvers";

const result = estimateDualDischarge(
  [0, 500, 1000].map(at => ({
    at,
    before: { ignited: true, shocks: 0, freezeUses: 0 },
    spent: { ignite: 1, shock: 0, freeze: 0 },
    weaponApplies: { shock: true, freezeUses: 3 },
  })),
  {
    durationMs: 2000,
    weaponCooldownMs: 1000,
    weapon: { base: { fire: 100, lightning: 0, cold: 0 } },
    support: { base: { fire: 10, lightning: 20, cold: 50 } },
    shockCondition: "remaining",
  },
);
```

初始辅助打 10，武器打 100，辅助追击依次打 70、50、50。500 毫秒时武器冷却中，只有初始辅助打 10。合计 11 击、570 伤害，按完整 2 秒窗口算 285 秒伤。改为只挂感电时，两次武器就绪各打 3 击。结果不含触发技本身、持续伤害或无限循环重施，不改变默认 DPS。

窗口包括起点，结束时刻留给下一窗口。同一时刻按输入顺序处理。可用 `weaponReadyAtMs` 设置首次就绪时间，跨窗口时把返回的就绪时间减去已模拟时长，最低取零。每个来源可提供独立的 `resolveHit` 计算转化和额外获得。默认汇总目标倍率前的伤害；需要承伤修正时，`damagePerHit` 根据单击分组、来源和剩余感电层数返回单击伤害，重复次数由函数处理。
