---
name: pob-poe2
description: PoE2 1.0 (流放之路2/降临) headless PoB2 (`pob2`; pob4agents2, alias p4a2): diagnose, what-if, craft, securable trade, tablet/relic, WeGame, Spirit/instill/rune. 精魂 护符 涂灌 符文 做装 市集 碑牌 圣物 预兆 Waystone 开荒.
---

# PoE2 Headless PoB2 Skill (`pob4agents2`, alias `p4a2`, command `pob2`)

> **首屏红线**
> 1. **默认 Markdown 优先**：`load`/`diagnose`/`skills`/`items`/`spirit` 直读 Markdown；展全红字用 `diagnose --all-red`，禁 `export --xml` 手解。
> 2. **禁 `/tmp` 拆 JSON**：禁 `--json`/`--fields` 重定向 `/tmp/*.json` 用 `python -c`/`node -e` 拆解。
> 3. **体检限 5–8 步**：`load`→`diagnose`→`items`/`skills`/`spirit` 即答；命中 `RED-TEXT-GATE` 停闸，禁续跑 `summary`/`audit`/`--help` 或遍历 `item inspect`（初诊 1–2 槽）。
> 4. **禁 `;`/`&&` 串烧（只读豁免）**：碰 Daemon（含 `ground --verify`）及慢命令务必单跑；无 Daemon `ground`/`data` 可 `;` 串跑，多词优先 `pob2 ground -q "a" -q "b"`。
> 5. **禁整块回读截断文件**：落盘（`output.txt`）禁整块 `read_file`，改 Markdown、`--fields`/`--section` 或极小切片。
> 6. **长码与权限**：`>4,096` 字走 `--clipboard`/`@file`/`-`，禁回显原文/Cookie；`POE2-RUNTIME-DIR-PERMISSION`/`EACCES` 设 `POB2_RUNTIME_DIR=<工作区>/.pob2-runtime`。
> 7. **纯中文汇报**：中文提问全中文作答（Presence→存在范围、Shock Effect→感电效果），索要英文时附英文；缺译直接通顺意译，禁为译名跑命令。
> 8. **做装止步**：拿到 `plan-v2`/`next-v2` 路线结论即作答，不反查 `craft odds --outcomes` 拆权重表。

## 1. 实证执行红线
1. **禁翻源码/裸 `--json`**：取字段用 `--json --fields`/`--section` 或查 `references/`，禁裸 `--json` 与读 `node_modules`/源码。
2. **两查与版本落差止损**：单概念查 2 次无果标 `[PoB2未模拟]`；`enginePatch` 低于提问版本时跨主题 1–2 次无果即改用玩家 PN/截图推演；缺文件试 1 次即停。
3. **CoW `restoreFallback`**：`what-if` 默认 `applied=false` 试算；非空 `restoreFallback` 必原样转述。
4. **信封与错误码**：JSON 含 `ok`/`game:"poe2"`；`rc=1` 如 `POE2-UNKNOWN-BASE`/`POE2-CROSS-GAME-BLOCK`/`POE2-NO-OP`（见 §4）；`rc=5` 引擎故障（`status`/`stop`/`bootstrap`）。
5. **红字闸门**：`redTextGate.required=true` 先停问，禁跑 `tree plan`/`tree prune`/`instill rank`/`rune rank`/`diagnose --node-power`/`fix-gaps`/换装/市集，禁自填 `--red-text-ack`/`--custom-mods`。
6. **天赋铁律**：改天赋前先跑 `pob2 tree plan`；先剪空槽与废枝，不走 `>5` 点裸路拿珠宝槽除非胜过邻近轮盘，`>=10` 点远端只涂油/跳点。

## 2. PoE2 `1.0` 核心铁律（PoB2 `v0.26.0` 原生 `TreeData/1_0`）
- **真源**：数据必出 `pob2`；未读 `item inspect`/`ground` 原文的暗金/基底（`Mageblood`/`Runeforged` 等）只列名，禁按 PoE1 脑补。
- **1.0 实况**：6 章战役、10 职业/27 升华（含 Duelist 3 武器套/Shadow）、PoB2 `v0.26.0` 原生 `TreeData/1_0`；未建模标 `[PoB2未模拟]`。
- **1.0 防御/战斗/辅助**：6 护符、63 珠宝槽（半径 -30%）、Poison 4s、Volatility 移除；常规辅助（Rapid Attacks II）同组同族限 1 可跨组，全构筑限 1 仅 Lineage Support 与全局保留。
- **抗性/精魂**：满抗+溢抗（Exposure `-30%`）禁三抗配平；未保留精魂 `<0` 不可进图，先核双武器组、重复组与 6 护符。
- **1.0 做装**：`T1` 最强，品质上限 50%，破溃需 `>=4` 可分裂词缀（`Desecrated` 不可分裂），限 1 `Crafted`（破裂占槽，`Desecrated` 限 1），无重铸/改造/同化/合成器及 4 Ritual 混沌预兆；定序见 `craft-playbook.md`，优先 `plan-v2`。
- **WeGame/Trade2**：WeGame 必转述 `warnings`；`trade`/`tablet` 锁 `securable` 禁密语/`--status`；Cookie 仅走 `POB2_POESESSID`/`POB2_CN_POESESSID`；实时市集结果禁落盘 `.md` 复用，每次现跑。

## 3. 核心命令速查（`--target` 构筑槽，`--slot` 装备槽，做装目标用 `--want`）
```powershell
pob2 load <src> [--target main|ref] | pob2 import <src> [--load] # --clipboard/@file/-/URL/d2core/WeGame
pob2 notes [<d2core_url>] [--var N] [--no-comments] [--section S] # 暗黑核免引擎直读全攻略+评论区
pob2 diagnose [--all-red] [--node-power] [--fields F] | pob2 summary | pob2 audit
pob2 compare [REF] | pob2 diff <src> | pob2 ground "<kw>" | pob2 ground -q "<k1>" -q "<k2>"
pob2 <items|skills|tree|config|notes|export> [--slot S] [--xml] [--share poe2db] [--drop-weapon-set 1|2|3]
pob2 tree <plan|prune|rank-wheels|steiner|weapon-set [clear N --apply]|jewel-radar> [--metric CombinedDPS|TotalEHP|balanced]
pob2 what-if <equip|tree|skill|config|apply> ... [--apply] # CoW回滚; undo/redo
pob2 verify <item|tree|gem|config> --expect up|down|flat | pob2 ablate | pob2 knowledge <status|audit|show|remember|promote|forget>
pob2 cookbook draft (--json @file|- | --category ...) # 机制草稿预填(先展示待确认)
pob2 item <inspect|db> --slot S | pob2 instill <rank|lookup|bridge> | pob2 rune <rank|inspect> --slot S
pob2 fix-gaps [--apply] | pob2 spirit [--apply] | pob2 trade <link|recommend> --slot S [--ehp-weight W]
pob2 tablet <plan|inspect|regex> | pob2 relic plan | pob2 regex waystone --avoid "<词>" | --list # 无需 --target
pob2 craft <inspect|odds|plan|plan-v2|next|next-v2|omens|base-price|verify-playbook|emulate> --want "<mod>"
pob2 bootstrap | pob2 status [--no-start] | pob2 update [--check] | pob2 lang | pob2 stop
```

## 4. 按需参考（不预读）
- I/O、错误码/迁移、1.0 战斗/基石/灵体/升华、防御转化与 `what-if`：`references/audit-and-whatif.md`
- `item`/`craft`、`0.2.1+` 地板、1.0 做装/法系词缀/盾牌/珠宝、`stale-base` 与定序：`references/craft-and-items.md`、`references/craft-playbook.md`
- `trade`（`securable`/`POB2_*`）、`tablet`/圣物、`regex waystone` 与 1.0 异界/征服者：`references/trade-and-tablets.md`
- 验证/消融/记忆、Cookbook、1.0 事实卡与探针边界、`craft omens`/`base-price`：`references/knowledge-and-verify.md`
- 1.0 六章战役/试炼开荒路线、商人正则与 `.build`：`references/campaign-leveling.md`
