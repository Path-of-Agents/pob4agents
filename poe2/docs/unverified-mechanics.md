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
| `Undying Hate` / `Heroic Tragedy` 永恒珠宝大点种子 LUT | `upstream_unimplemented` | `PathOfBuilding-PoE2` 上游未实装大点替换种子查找表 | 仅可评估基石替换与 `+3 Tribute`，严禁承诺或反查具体种子大点 |
| 咒符（护符，`Charm`，1.0 上限 6 栏）Boss 战常驻覆盖率百分比 | `unverified` | 依赖战斗节奏、充能获取与被击频率，无统一确定性公式 | 禁止硬编码覆盖率或将咒符计入常驻抗性面板 |
| `Tame Beast` 野外随机金怪光环自动打分 | `unverified` | 无权威全量词缀组合权重数据库 | 拒绝自动打分 |
| `Tempest Bell` 敲钟频率、`Infernal Cry` 增伤循环、`Verglas` 冰晶生命额外冰伤、`Verisium Manifestations` 召唤/符文结界循环、`Glacial Bolt` 多冰晶重叠、`Sorcery Ward` `CalcDefence.lua` 5,000 硬封顶，以及部分 1.0 新基石/升华未模拟机制（如 `Embrace the Night` / `Nightguard`、部分决斗者/暗影红字） | `PoB2未模拟` | PoB2 `v0.26.0` 引擎尚未完整模拟上述机制（`SorceryWardPlayer` 已在 `Data/Skills/other.lua:17084-17097` 写入 `5000` 上限但 `CalcDefence.lua` 尚未对 `ElementalAegisValue` 截断；`SupportVerglasPlayer` 与 `VerisiumManifestationPlayer` 在 `Modules/` 无挂钩） | 一律标注 `[PoB2未模拟]` 或按实证红线手动封顶，严禁外部编造假 DPS 或假 EHP |
| `Meta` 能量触发率 | `upstream_fixed` | PoB2 `v0.26.0`（`3d6df1a6`）已由 `Modules/CalcTriggers.lua` 完整模拟（含 1.0 100% 异常阈值上限、能量成本、上限与触发率），菜谱条目 `meta-energy-trigger-rate-unsimulated` 已转 `upstream_fixed` | 按引擎 `TriggerRate` 报告触发频率，不再标注 `[PoB2未模拟]` |
| 角色物品稀有度（Player IIR）精确边际递减曲线与社区收益区间（`~100–125%` / `>150%`） | `empirical_estimate` | GGG 仅确认角色 IIR 与区域 IIR 分桶相乘且角色 IIR 存在边际递减，从未公开具体衰减函数或精确拐点常数 | 仅作经验区间提示并标注 `empirical_estimate`，绝不将社区拐点写入精确公式或硬性阈值 |
| 丝克玛试炼扎罗克（Zarokh）暗金圣物精确掉率表与社区 `120%` / `155%+` 祭坛配装经验阈值 | `empirical_estimate` | 官方仅确认扎罗克保底掉落暗金圣物且受怪物掉落圣物数量缩放，未公布精确暗金圣物掉率表；`120%` 与配合 `+30%` 恩赐的 `155%+` 属社区刷图配装经验口径 | 仅作经验配装参考并标注 `empirical_estimate`，绝不将社区阈值宣称为官方写死常量 |
| `Elemental Discharge` 单次消耗的感电层数、冻结次数及先后顺序 | `unverified` | 单场传奇 Boss 录像的状态栏：感电每次少一层，先消旧层与先消新层均出现；4 次冻结均从剩余 `3` 次直接归零。社区攻略按「一次吃完 3 次冻结＝3 份冰伤」计算，但尚无排除锁血的单次伤害对照 | `solvers` 的 `replayBlueflame` / `dischargeBase` 以 `shockConsumption` / `freezeConsumption` / `coldPerFreezeUse` 由调用方显式选择，不设默认值，不接入 CLI 与默认 DPS |
| `Elemental Discharge` 伤害放行口径：按被消耗异常放行对应**基础**点伤，随后照常转换与「获得额外」；该次命中自身享受消耗前的感电 / 冻结状态 | `empirical_estimate` | 玩家实机对照（基础火伤全转混沌后，仅消耗点燃仍有伤害）与玩家对消耗前状态的观察。PoB2 `v0.28.1`（`60e8e7c4`）的 `sup_int.lua` 以 `DealNoFire` / `DealNoCold` / `DealNoLightning` 按**最终**伤害类型放行，100% 火转冰且只消耗点燃时会低估；无官方说明 | `dischargeBase` 只给出转换前的相对基础份额（火 1、电 1、冰 2.5），不改写引擎结果；引擎 `Elemental Discharge` 数值在有转换时须提示此差异 |
| `Elemental Discharge` 触发技能等级是否双重受益（被辅助技能 `+1` 级时触发技能 `+2` 级） | `unverified` | 仅一名玩家的实机观察；PoB2 `v0.28.1` 只计一次 | 不写入等级计算，报告等级与伤害时以引擎值为准 |
