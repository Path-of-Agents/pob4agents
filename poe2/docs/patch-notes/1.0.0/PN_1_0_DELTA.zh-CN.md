> 校对件：基于同目录 gz 真源提炼，§11 为 2026-12-11 增量；对外结论以 gz 正文为准。

# PoE2 1.0 Patch Notes 单源增量摘要（PN_1_0_DELTA）· v2

> ## status: **CONFIRMED-EN（基线 2026-12-08）· 真源已刷新至 2026-12-11 NZT**
>
> 本文件正文基于 **12-08 版**官方英文 PN（1,721 条）提炼。全机唯一真源 `poe2-1.0-pn-en.md` 已于
> 2026-12-11 刷新为 **2,379 行 / 1,999 条**（含 12/08、12/10、12/11 三次更新）。
> **12-08 之后被官方改写的条目见 §11**；凡涉及 12/10–12/11 的查询一律直读真源，勿以本文件正文为准。
>
> ## status: **CONFIRMED-EN**（2026-12-08 09:4x 转正）
>
> - **官方英文真源**：`https://pathofexile2.com/community/post/683`（`Stacey_GGG#0000`，`2026-12-08T01:14:23+00:00`）
> - **无损落盘**：本目录归档副本 `pn-1.0.0.en.md.gz`（12-08 版 **1,721 条 / 231,965 字符 / 22 节**；12-11 刷新后解压 **262,069 B / 2,379 行 / 1,999 条**，见 §11 与 `SOURCE.md`）
> - **上一版为中文前瞻稿**：`poe2-1.0-pn-zh.md`（946 条）—— 少 **+775 条**，且 **3 处数值错误 + 4 类缺项**（见 §0）。
> - 用法：本文件是**英文原文的提炼**，凡与中文稿冲突一律以本文件为准；仍需 1.0 客户端解包才能定的字段仍标 `[PENDING-UNPACK]`。

## 元信息

- **版本 / 联赛**：`1.0.0` / **Conquerors of Wraeclast**（中文官方：瓦尔克拉斯征服者）
- **发售**：2026-12-11 11:00 PST，免费；Mac 首发
- **提炼**：2026-12-08 / `bot:测试大肥鱼2`（`item:228`）
- **来源对账**：英文原文 1,721 条 ← 章节条目数见下表；中文稿 946 条为**前瞻删节版**

| EN 章节 | 条数 | 对应本文件 | EN 章节 | 条数 | 对应本文件 |
| --- | ---: | --- | --- | ---: | --- |
| The Complete Six-Act Campaign | 6 | §1 | Support Gem Changes | 303 | §2/§5 |
| Conquerors of Wraeclast League | 15 | §4 | Item Changes | 176 | §3 |
| New Platforms and Languages | 2 | §1 | Endgame Changes | 19 | §4 |
| New Class: The Duelist | 28 | §1 | League Changes | 10 | §4 |
| New Class: The Shadow | 34 | §1 | Monster Changes | 5 | §6 |
| Other New Skills | 4 | §2 | Quest Changes | 4 | §5 |
| Unique Items | 413 | §3 | User Interface Changes | 33 | §6 |
| Player Changes | 55 | §6 | Microtransaction Changes | 6 | — |
| Ascendancy Changes | 170 | §1 | General Changes and Improvements | 17 | §6 |
| Passive Skill Tree Changes | 37 | §1 | Bug Fixes | 182 | — |
| Skill Changes | 202 | §2 | | | |

---

## 0. EN vs ZH 差异总表（先看这里）

### 0.1 数值被英文原文纠正（**中文稿错的，以本表为准**）

| 项 | 中文稿 | 英文原文（正确） |
| --- | --- | --- |
| Poison 基础持续时间 | 3 秒 | **4 秒**（原 2 秒） |
| Bleeding 基础强度 | 未提 | **物理 DPS = 击中前减免物理伤害的 30%**（原 15%）；对怪物 8 秒 |
| Ignite 基础持续时间 | 未提 | **5 秒**（原 4 秒） |
| Arcane Surge | 未提 | **8 秒**（原 4 秒） |
| Exposure | 未提 | 默认 **-30%** 元素抗（原 -20%） |
| 新增基石数 | 4 个 | **6 个**（多出 Trarthan Ingenuity、Arcane Archery） |
| 新增技能条数 | 51 项 | **Duelist 24 + Shadow 29 + 其他 4 = 57 项**（逐条列名） |
| 传奇条目 | 47 条改动 / 67 个新名 | **413 条**（含新传奇逐条 + 既有传奇逐条改动） |
| 辅助宝石条目 | 189 条 | **303 条** |
| 技能条目 | 139 条 | **202 条** |

### 0.2 中文稿整类缺项（4 类，不是措辞差异）

1. **天赋树珠宝槽**：`Jewel Sockets no longer appear on the main attribute highways`，全树共 **63 个珠宝槽**，位于 Notable 之后并承担树内连接；旧角色用 `/reclaimjewels` 取回被挪走的珠宝。
2. **法术等级词缀全面降级并改前缀**：Staff +4/all、+5/tag（原 +6/+7）；Wand +3/all、+4/tag（原 +4/+5）；Focus **+1**/all（原 +2）；且全部**从后缀改为前缀**；法杖/法杖/法器上的 inc spell/类型伤害前缀改为 **more**（数值待定，官方明说 "not been finalised"）。
3. **异界天赋树整体重建**：Core Atlas Tree 完全重做，**满配需 75 点**，点数只来自「据点内有图标的地图或任务目标」，旧的「替玩家打完据点地图给点」机制移除。中文稿只有「巅峰 3 点」。
4. **精魂灵体（Rite of the Passage）九种全重做**：Owl / Serpent / Primate / Bear / Boar / Ox / Wolf / Stag / Cat 各自的加成与召唤物逐条给出（例：Stag 给 +3% 全最大元素抗、10% 技能速度、5% 移速、20% 伤害作为额外闪电）。中文稿完全未提。

### 0.3 中文稿独有、英文原文没有的条目（**移入待核，未删除**）

- 中文稿「新基石 4 个」中的**位置描述**（东南/西北等）与英文一致，但其**名称对应关系**需按英文重挂（例如中文「凋零崩解」= `Withering Disintegration`）。
- 中文稿记录的多条传奇中文名与英文原名**并非一一对应**（中文「深渊之唤」↔ 英文 `Abyssus`、「幻芒圣盾」↔ `Aegis Aurora`），**对外一律用英文名**。
- 中文稿的 6 条任务名与英文一致（Recruit the Ezomytes / Maraketh / Vaal、Clearing the Way、Howling Winds、Siege of Oriath），保留。

---

## 1. 职业与升华（Classes & Ascendancies）

> 关联消费：`game-data/src/classes/class_i18n.ts`、`wegame/tables.ts`、`red_text_probe.lua`、`eval/poe2-gt/fixtures/builds/`

### 官方英文正名（**已确定，可直接落表**）

| 中文 | 英文官方名 | 备注 |
| --- | --- | --- |
| 决斗者 | **The Duelist** | 新职业，起手区在 Oriath 竞技场 |
| └ 骑士 / 武器大师 | **The Knight** / **The Master at Arms** | 两个升华随 1.0 上线；官方另有说明 Master at Arms 天赋树晚公布 |
| 暗影 | **The Shadow** | 新职业，匕首 / 陷阱 / 阴影 |
| └ 刺客 / 潜行者 | **The Assassin** / **The Infiltrator** | 社区译本里的 `Stalker` 是误传 |
| 塔盾 / 纹章盾 / 圆盾 | **Tower Shields / Crest Shields / Targes** | 盾牌三分类 |
| 重铸台 | **Forgemaster's Bench** | 中文稿写「锻造大师工作台」，英文为 Forgemaster's Bench |
| 拥抱黑夜 / 夜卫 | **Embrace the Night / Nightguard** | 中文稿「夜卫」= Nightguard |
| 天界合金 / 迅捷合金 | **Celestial Alloy / Swift Allow**（原文如此拼写） | 溶剂：Chilling / Blazing / Crackling / Void **Fluxes** |

### `[CONFIRMED]` 关键条目

| 变更项 | 0.5.5 基线 | 1.0 英文原文 | 动作 |
| --- | --- | --- | --- |
| 职业 / 升华数 | 8 / 23 | **10 / 27** | `classes.ts` 换表；`GT-08`/`GT-11` 已改 |
| 新增基底 | — | 单手剑 20+、双手剑 20+、匕首 20+、陷阱 20+（另 120+ 其他） | 基底目录重建 |
| 新基石 ×6 | 4（中文稿） | **Emergency Aid**（伙伴低血用你的生命药剂）、**Trarthan Ingenuity**（任意主手武术武器可用手雷技能，手雷消耗 10 点魔力药剂充能）、**Arcane Archery**（可同时装弓与法杖，法杖加成 -50%）、**Withering Disintegration**、**Indomitable Will**、**Embrace the Night** | 中文稿缺 Trarthan Ingenuity 与 Arcane Archery |
| 基石重做 | — | **Pain Attunement**（低血被击中后 8 秒 20% more 伤害；被击中时暴击伤害加成 +50% more）、**Dance with Death**（移到达决斗者区，Parry 相关一整套） | 红字/事实卡同步 |
| 天赋树新增 | — | 决斗者 140 / 暗影 166 / 女猎手 31 / 裂隙 22 / Fragment 20 / 图腾 37 / 物理法术+定身 23 / 魔力药剂 23 / 药剂 35 / **Decay 12** / 吸纳 5 / 点燃 8 | 合计 522，树数据 1.0 整包替换 |
| 天赋树移除 | — | 暴击率、**流血 / 中毒 / Incision**、**护甲粉碎 / 致盲 / Daze / 穿刺**、球上限途径（+2 → +1） | 比中文稿多出流血/中毒/Incision/Daze |
| Slam Aftershock 术语 | — | 全部改名为 **Surpassing**，可获得量提高 | 词条匹配需同步 |
| 升华重做范围 | — | EN 逐条覆盖 19 个既有升华（Warbringer → Invoker），中文稿只提 4 个 | Ascendancy 170 条需逐条对表 |
| 天赋树数据 | 0_5 | 官方：树数据与 JSON「将于发售前不久提供」 | `[PENDING-UNPACK]` |

---

## 2. 武器与技能（Weapons, Gems & Supports）

> 关联消费：`rune/socket_rules.ts`、`trade/query_builders.ts`、`craft_jackpot_whitelist.json`、`stale_base.ts`、`skills/pob2`

### `[CONFIRMED]`

| 变更项 | 1.0 英文原文 | 动作 |
| --- | --- | --- |
| 法术等级词缀（**中文稿缺**） | Staff：all **+4**（原 +6）/ tag **+5**（原 +7）；Wand：all **+3**（原 +4）/ tag **+4**（原 +5）；Focus：all **+1**（原 +2）；**全部后缀→前缀** | 召唤/法系 BD 基线重算；`craft` 前端缀池换 |
| 法术伤害前缀 | Staff/Wand/Focus 的 inc spell / inc 类型伤害 → **more 类型伤害**，数值未定稿 | `[PENDING-UNPACK]`（官方明说 not finalised） |
| 新增后缀 | Staves/Wands/Foci 追加额外后缀，细节未定稿 | `[PENDING-UNPACK]` |
| 战弩 | 未激活弹药也按各自装填时间装填；每发榴弹消耗 1 次冷却；额外榴弹快速连发 | 战弩 DPS 模型重写 |
| 旗帜 | 每种旗帜最多 1 面、100 荣耀、全等级 10 秒、光环 4.5–6.1 米、攻击传奇所得荣耀 -50% | — |
| 图腾/代施 | 技能消耗由玩家支付；物体用玩家的冷却，并可消耗玩家的球/灌注 | 图腾 BD 重算 |
| 锤类 | 移除攻速惩罚，改「Added Attack Time」（如 Armour Breaker 100% base + 0.15s） | 攻速语义变化 |
| 先祖加持 | 召 2 名先祖，伤害按玩家算但总降 50% | — |
| 辅助宝石 | **303 条**改动；Volatility 相关辅助登录时删除；多族不再可获得（中毒/流血/无情暴击/精准暴击，冰火电穿透并入 Elemental Penetration） | 辅助族谱重建 |
| 新增技能 | 57 项（Duelist 24 / Shadow 29 / 其他 4，含 Molten Forge、Blood Rage、Spirits of Solerai、Soul Extraction） | skill 索引换 |
| 符文 Socket-Bound | **Aldur's Legacy Runes 现在全部 Socket-Bound**，且不能镶进 Martial Artist 的 Runic Meridian Tattoos；`/reclaimsocketboundtattooedrunes` 取回 | `isSocketBound` 口径扩大，`rune rank` 必须过滤 |
| Rune of Acrobatics → **Rune of Liberation** | 镶武器 **+1 Charm Slot**（原为另一效果） | 与咒符 6 联动 |
| Legacy of Elevore | 改为 Deflect 时使用随机咒符（原：每秒充能 +1 与 +1 咒符栏位） | — |

---

## 3. 做装与通货（Crafting, Currencies, Bases & Uniques）

> 关联消费：`craft/src/rules/version_rules.ts`、`weights_overrides.json`、`clipboard_parser.ts`、`mdp/solver.ts`、`inspector.ts`

### `[CONFIRMED]`

| 变更项 | 1.0 英文原文 | 动作 |
| --- | --- | --- |
| **品质硬上限** | **50%**（原 40%）；该上限只作用于物品自身品质，不含外部来源赋予的品质 | `GT-21` 越界告警阈值改 |
| Fracturing Orb | 仅可用于**至少 4 条 Fracturable Modifiers** 的稀有物品（原：4 条任意词缀） | 门槛判定改 |
| Desecrated Modifiers | 明确**不可 Fracture** | 与中文稿一致 |
| Essence of the Breach | 以 Fractured Modifier 形式给出 **+20% Maximum Quality** | 新增来源 |
| 天界合金 | 用于武术武器改给 **5–8% 暴击率**（原 5–8% 攻速） | 合金产品线改 |
| 迅捷合金 | 腰带不再给「药剂每秒 0.75–1 充能」 | — |
| 溶剂（Fluxes） | Chilling/Blazing/Crackling/Void 各把 **1 条**随机词缀转为对应类型，不再多条 | 做装期望改 |
| 腰带基底 | 咒符栏位 **+1–2**（原 +1–3） | 与咒符 6 配套 |
| 皮革腰带 / 亚麻腰带隐式 | 生命/魔力药剂回复 **30–40%**（原 20–30%），可用神圣石更新 | — |
| Medved's Tending 灵魂词缀 | 生命/魔力/精魂 **1–15%**（原 1–20%） | — |
| 基底改名 | Spear 基底 `Sword Spear` → **`Bladed Spear`** | 基底目录 |
| 传奇 | **413 条**（新传奇逐条 + 既有传奇逐条改动）；新增传奇官方计数以 GGG 新闻稿 40 个「新设计」与原文逐条名单并存 | 需逐条 modId 映射 `[PENDING-UNPACK]` |
| 起点之树项链 | Lament / Portent / Absent 三型权重化：Absent 最稀有 | 断言勿锁稀有度 |
| 咒符上限来源 | 全局 6；腰带 +1–2；Rune of Liberation +1 | `GT-07` 已改 |

### `[PENDING-UNPACK]`
- 1.0 `ModsView` 权重、ilvl 阈值、后缀新增清单（官方明说未定稿）。
- 413 条传奇的中文名↔英文名映射与逐条 modId。
- 新符文与 Legacy 符文的精确 modId 与 Bound 状态。

---

## 4. 异界、碑牌与高塔（Endgame, Atlas, Tablets, Waystones）

> 关联消费：`tablet.ts`、`tablet_relic_dict.ts`、`strategies_config.ts`、`regex/waystone.ts`

### `[CONFIRMED]`

| 变更项 | 1.0 英文原文 | 动作 |
| --- | --- | --- |
| **Core Atlas Tree 重建** | 完全重做，节点数大幅减少，部分「加难度」节点变成多选；**满配需 75 点** | 异界点数规划全变 |
| Atlas 点数来源 | 只来自**据点内有图标的地图或任务目标**；点数供给远多于需求；旧的「替你打完据点地图给点」机制移除 | `GT-25` 类断言改 |
| 巅峰首领 | 每只给 **3** 点（原 6），Expedition 不受影响 | — |
| 首领碎片 | 不再吃石板的「区域引路石数量」词缀，仍吃引路石自身词缀 | — |
| 可失败地图 | The Jade Isles / Sacred Reservoir / Derelict Mansion / Sealed Vault / The Patriarch Halls / The Matriarch Halls | 风险提示 |
| Ancient Modifiers | 不再出现在 City Biomes；Azmeri Bloodline 改为额外附身 1 随机灵体 + 2 Azmeri Spirits | — |
| 多里亚尼 | Dam the River 增「Azmeri 灵体可影响稀有怪」；Archaic Corruption 增 13% 额外腐化精华；Head of the Snake 仅文案；Stitch the Flesh 文案明确复活不超过 6 | 数值/文案分开处理 |
| 贾多 | Eastern Knowledge 被 **Secrets of the Azmeri** 取代；Stolen Relics 的宝箱改为 **Ornate Strongbox** | 大师选项重排 |
| 鬼灵天赋 | 按 empowerment 给加成，成功则生成该灵体，几率仍按附身分摊；Sacred Sap 相关再给「死亡释放几率 -20%」 | — |
| 掉落池 | Twilight Reliquary 新增 **2,259** 个 foiled 传奇；Corrupted Precursor Beacon 新增 **48** 个传奇奖励，且开放 Sword/Dagger/Trap 与全武器类 `of Unmaking` 保底词缀 | 掉率相关题勿沿用旧值 |
| 联赛改动 10 条 | Simulacrum 碎片不再延到结束才掉；Abyss 预兆不再 100% 且随数量词缀缩放；4 个 Ritual Omen（Chaotic Rarity/Quantity/Monsters/Effectiveness）不再可获得；Abyss boss 交互按钮更明显；召唤阵检查点条件 | — |

### `[PENDING-UNPACK]`
- 碑牌位置（地图仪 vs 塔）与充能上限（英文原文未提位置，仍需引擎实核）。
- 引路石新词缀文本与复活曲线。

---

## 5. 抗性、精魂与试炼（Resists, Spirit, Campaign & Trials）

### `[CONFIRMED]`

| 变更项 | 1.0 英文原文 | 动作 |
| --- | --- | --- |
| 咒符上限 | **6**（原 3）；腰带隐式 +1–2；Rune of Liberation（武器）+1 | `GT-07` 已改 |
| **精魂灵体九种重做** | Owl（25% ES 充能率 / 30% 伤害 / 20% 额外冰）、Serpent（20% 额外混沌 / 中毒强度 +50% / 30% 伤害）、Primate（30% 召唤伤害 / +23% 混沌抗 / +3% 最大混沌抗）、Bear（30% 生命再生率 / 60% 晕眩阈值 / 60% 晕眩积蓄 / 8% 减伤）、Boar（20% 额外物理 / 流血强度 +50% / 8% 减伤）、Ox（减速效能 -50% / 60% 异常阈值与护甲 / 8% 减伤）、Wolf（10% 技能速度 / 5% 移速 / 破甲 = 击中伤害 10%）、Stag（+3% 全最大元素抗 / 10% 技能速度 / 5% 移速 / 20% 额外闪电）、Cat（60% 闪避 / 30% 暴击率 / 10% 技能速度 / 5% 移速） | 精魂分支建模，`spirit.ts` 需承认灵体 buff |
| 战役经验 | 全战役经验上调，减少等级跟不上怪物的情况 | 曲线题改 |
| 试炼 | Sekhemas 里**打在 Ward 上的伤害现在造成 Honour 损失** | 新规则 |
| 间章移除 | EA 角色若在间章，被送回 Act 4 城镇 Kingsmarch，继续打 Act 5–6；有终局城镇权限者仍可往返 | — |
| 停用任务 | Recruit the Ezomytes / Maraketh / Vaal、Clearing the Way、Howling Winds、Siege of Oriath（6 条） | `quest_rewards.ts` 删 6 个 ID |
| Finding the Forge | 改为 Act 1 在 Clearfell 治愈兜帽密师后由 **Renly** 发起 | 任务链改 |
| 丝克玛 | Rattlecage, the Earthbreaker 首杀掉 **Uncut Spirit Gem** | 精魂来源 |

### `[PENDING-UNPACK]`
- `QuestRewards.lua` 1.0 结构；五/六章逐任务奖励。
- WS1/WS2 独立精魂是否变化（英文原文未提，按不变处理但不封口）。

---

## 6. 防御与核心机制（Defences & Core Mechanics）

### `[CONFIRMED]`

| 变更项 | 1.0 英文原文 | 说明 |
| --- | --- | --- |
| **Poison** | 基础 **4 秒**（原 2）；中文稿的 3 秒是错的 | `GT-01` 已改 |
| **Necrotic Poison**（新） | 不占「同时中毒数」上限的特殊毒；Gas Cloud 只施加**单层** Necrotic Poison，目标在云里期间持续存在，不再反复叠毒 | 新机制，PoB2 零建模 |
| **Decay**（新） | Contagion / Essence Drain / Profane Ritual 施加的减益，可被 Soul Extraction 之类技能移除 | 新机制 |
| **Opening Blows**（新） | 击中前目标生命 ≥ 阈值即算：普通 **65%**、魔法 **80%**、稀有 **90%**、传奇 **95%** | 取代「满血时」类触发 |
| Corrupted Blood | 受伤时额外 Life Loss，最多至半血，等量移除使该次损失翻倍，溢出回复无害移除，施加它的击中不能同时移除它 | `GT-48` 已按此写 |
| Bleeding | 基础强度 = 击中减免前物理 DPS 的 **30%**（原 15%）；对怪物 **8 秒** | 流血 BD 变强 |
| Ignite | 基础 **5 秒**（原 4）；Wildfire 类传播 0.5 秒/次（原 1 秒） | — |
| Arcane Surge | **8 秒**（原 4） | — |
| Volatility | **不再可获得**，所有来源移除，相关辅助登录时删除 | 登录即失效 |
| Exposure | 默认 **-30%** 元素抗（原 -20%） | — |
| Critical Weakness | 改为 **+1% Total 暴击率**，8 秒，上限 **10** 层 | — |
| Armour Break | 15 秒；Fully Broken 25%；Sundered 额外 25% | `GT-05` 已改 |
| Impale | 默认上限 **20**（原 60）；提取为 **不可缩放的**次要物理伤害；施加穿刺的击中一律不能提取 | `GT-48` 已写 |
| Freeze / Pin | 普通/魔法 1 次、稀有 2 次、传奇 3 次可消耗 | — |
| Withered | 5% increased **DoT taken**，10 层 | — |
| Jagged Ground | 4 秒，范围内敌人移速 -40% | — |
| Archon of Undeath | 只给亡灵召唤生物；命令技能冷却回复 +100% | — |
| Combo | 固定 6 秒后衰减 | — |
| 双持 | 双武器同时命中取平均攻速；武器触发用该武器伤害，其他触发轮换 | — |
| 药剂改革 | 明确目标：让药剂投资不亚于吸血流；被动/技能/传奇/物品四处同步改 | 多题受影响 |
| 持续吟唱 | 结束/被打断后**必须松开再按**才会再次施放（Parry 例外） | 手感 |
| 措辞 | 技能/辅助/词条描述里多数 `Enemy` 改 `Target`（覆盖冰晶、Tempest Bell 等玩家造物） | 文本正则需适配 |
| Hazard | 仅在 armed 状态可触发；持续时间只在 armed 时递减；到时触发的不再忽略 arming time | 新规则 |
| 怪物 | Mighty Silverfist / Zekoa / Quadrilla Sergeant 驯服后基础暴击 15%（原 25%）且去掉额外暴伤；Powered Zealot 的 Spark 作为 Spectre 可打飞行敌人 | — |
| 其他 | 「Close Range」措辞取消，直接写 2 米；值为 1 Power（原 5）；伙伴独立 15 秒复活 | — |

### `[PENDING-UNPACK]`
- 护甲 / 闪避 / 偏斜 / ES 公式未在 PN 出现，按不变处理但须引擎实算抽样。
- 60 孔珠宝与永恒珠宝征服者枚举未提。
- GGG OAuth / Stash API 未提。

---

## 7. 对 `item:228` 题库的直接冲击（本轮已执行）

| 题 | 本轮处置 |
| --- | --- |
| GT-01 | 中毒改 **4 秒**；追加 Necrotic Poison / Gas Cloud 口径；腐化之血与流血区分保留 |
| GT-05 | 粉碎 15 秒 / 完全粉碎 25% / Sundered 25%（EN 原文核对一致） |
| GT-07 | 咒符 6；腰带隐式 +1–2；Rune of Liberation +1（武器） |
| GT-08 | 10 职业 / 27 升华；官方英文正名（Duelist→Knight / Master at Arms；Shadow→Assassin / Infiltrator） |
| GT-12 | 珠宝槽由「未公布」改「**63 个、位于 Notable 之后、移出主属性干道、`/reclaimjewels` 取回**」；半径 -30% 保留 |
| GT-46 | 球上限 +2→+1（EN 原文一致） |
| GT-47 | 拥抱黑夜 / Nightguard（EN 原文一致：无精魂、基础 100、每级 +10、保留 5 秒） |
| GT-48 | 腐化之血 + 穿刺 20 层 + 不可缩放次要伤害 |
| 新增 GT-49 | **Opening Blows 阈值** 65/80/90/95（中文稿完全没有） |
| 新增 GT-50 | **Decay / Necrotic Poison / Gas Cloud 单层毒** |
| 其余 | 依赖解包数据的题继续挂 `needs_1_0_rebaseline` |

## 8. 跨 Bot 消费交接清单

- **`bot:P4A2`（item 381）**：优先吃 §0.1 数值纠正（中毒 4 秒、品质 50%、法术等级词缀降级并改前缀）与 §0.2 四类缺项（63 珠宝槽、Atlas 75 点、九种灵体、法术等级前缀化）；`poe2-pre-1.0` 分支核销时以英文原文为准。
- **`bot:P4A2反馈bot`**：`wont-do-list.md` 5 项闸门可按 confirmed-en 复核；本 bot 的 `automation:9b66c996` 已随运行结束，后续复查位见 §9。
- **`bot:说人话助手`（item 380）**：英文官译已全部落位（Conquerors of Wraeclast / The Duelist / The Knight / The Master at Arms / The Shadow / The Assassin / The Infiltrator / Tower Shields / Crest Shields / Targes / Forgemaster's Bench / Embrace the Night），`TODO(1.0-UNPACK)` 占位可清零。
- **`bot:发版Bot` / `bot:运维`**：版本 1.0.0、联赛名、发售时间 2026-12-11 11:00 PST 可直接用。

## 9. 本文件边界

- 本文件是**英文原文的提炼**（1,721 条 → 本文件），不代替 1.0 客户端解包：`[PENDING-UNPACK]` 项需引擎/数据实测后回填。
- 未在 PN 出现的机制（护甲公式、抗性上限、WS 独立精魂、工匠石孔位路线）不视为已变，也不视为不变，靠 `run_gate1.py` 全量回归兜底。
- 原始英文真源仍保留在 `poe2-1.0-pn-en.md`（22 节带行号），需要逐条核对时按章节行号查。
- 中文稿 `poe2-1.0-pn-zh.md` 仅作历史对照，**不再作为依据**。

---

## 11. 2026-12-11 NZT 增量（官方 12/08、12/10、12/11 三次更新，已核对真源）

真源：`poe2-1.0-pn-en.md`（2,379 行 / 1,999 条，`post/683` 的 `### Updated Patch Notes` 段逐条标注 `*(NEW)*` / `*(REMOVED)*`）。以下只列**推翻或改写本文件正文**的条目。

| 项 | 本文件正文（12-08） | 12-11 真源 | 影响 |
| --- | --- | --- | --- |
| **提取穿刺** | 爆炸造成「等同储存穿刺伤害」的不可缩放次要物理伤害 | 改为 **储存伤害的 20%**，并对所有命中目标施加 **Festering Wounds**（每层 +2% 该目标所受中毒效果，4 秒，最多 20 层） | **已改 GT-48**（新增断言与真值） |
| **Staff / Wand +Spell Gem 等级** | Staff `+4 all / +5 tag`、Wand `+3 all / +4 tag`，均改前缀 | **这四条已从正文静默移除**；剩下的是 Sceptre 的 Minion Gem 等级改前缀、Focus `+1 all Spell Gems`（前缀），以及 Amanamu's `+1 all Minion Skills`（前缀） | 正文 §2 该行**作废**；Staff/Wand 的最终值待 1.0 解包实锤 |
| **Wand/Staff/Focus 新后缀** | 「数值未定稿，check back soon」 | 该「未定稿」说明本身已被 **`*(REMOVED)*` 移除**，即已定稿（数值见真源 Item Changes 段） | 正文 §3 的 `[PENDING-UNPACK]` 可收窄 |
| **Dance with Death 基石** | 重做并移到决斗者区（Parry 一整套） | **改为彻底移除**；身上带该基石属性的现有物品改为 **Withering Disintegration** | 正文 §1 该行作废 |
| Stout Crossbow | 攻速 1.45（原 1.55） | **不再可获得** | 基底目录 |
| Rupture | — | 更名为 **Compound Fracture** | 名称索引 |
| Armour Explosion | — | 1–20 级 **40–145% 攻击伤害**、半径 1.6 米 | 数值 |
| Ravenous Swarm | 攻击快 40%、有持续时间 | 改为**无持续时间**，4–20 级召唤 3–5 只；攻击额外破甲 3–127 | 数值 |
| Acidic Concoction | — | 不再消耗中毒生成爆发；命中中毒敌人改为**把毒转成坏死之毒并刷新持续时间**（另有气云版本条目） | 与 GT-50 的 Necrotic Poison 关联 |
| Contagion | — | 击杀时把每种中毒**各分给一名**身边敌人（原为广播给所有敌人） | 传染模型 |
| 新增 `Undead` 召唤物标签 | — | 新增 Undead 类型标签，覆盖 Raise Zombie / Raging Spirits / Soul Crystal / 骷髅系等 | 亡灵执政官等只吃 Undead 的条目受影响 |
| Wildwood Persistence | — | 追加 **免疫腐化之血**，且元素伤害也计入流血强度 | 防御侧 |
| Original Sin / Sunsplinter | — | Rebalanced（存在范围内敌人混沌抗 = 0 / `+2/+1/+1`） | 传奇数值 |

**口径**：§1–§10 仍是 12-08 的提炼，可用于历史对照与差异定位；**任何对外结论、题库真值、机制卡以 12-11 真源为准**。题库当前只重校了受增量直接影响且有明确新数值的条目（GT-48），其余待档 2 与 1.0 解包一并重锚。
