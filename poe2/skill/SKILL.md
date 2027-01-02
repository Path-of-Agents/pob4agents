---
name: pob-poe2
description: "PoE2 1.0 (流放之路2/降临) headless PoB2 (`pob2`; pob4agents2, alias p4a2): diagnose, what-if, craft, securable trade, tablet/relic, WeGame, Spirit/instill/rune. 精魂 护符 涂灌 符文 做装 市集 碑牌 圣物 预兆 Waystone 开荒."
---

# PoE2 PoB2 Skill (`pob4agents2`/`p4a2`, `pob2`)

> **首屏红线**
> 1. **默认 Markdown 优先**：直读 Markdown；全红字用 `diagnose --all-red`，禁 `export --xml` 手解、禁 `/tmp/*.json` 拆解及翻源码/`tree.lua`。
> 2. **体检限 5–8 步**：第三方车直出免模型验车卡（`--card vet|self-fix`）；常规 `load <src> --intake`，`RED-TEXT-GATE` 停闸，初诊 `item inspect --slots "S1,S2"` 限 1–2 槽，禁续跑 `summary`/`audit`/`--help`。
> 3. **禁 `;`/`&&` 串烧（只读豁免）**：碰 Daemon（含 `ground --verify`）及慢命令务必单跑；离线多查用 `pob2 ground -q "a" -q "b"`、`data --queries @q.json`、`data <子命令> -q`。
> 4. **禁整块回读截断文件**：用 Markdown、`--fields`/`--section`（错路径回 `availableFields`）或切片。
> 5. **长码与权限**：`>4,096` 字走 `--clipboard`/`@file`/`-`，禁回显原文/Cookie；`POE2-RUNTIME-DIR-PERMISSION` 设 `POB2_RUNTIME_DIR=<工作区>/.pob2-runtime`。
> 6. **官译零篡改**：沿用国服官译；未出镜查 `pob2 data translate`，真无留英文，严禁意译或混用台服词。
> 7. **做装止步**：拿到 `plan-v2`/`next-v2` 即答，不反查 `craft odds --outcomes`。
> 8. **不猜 BD**：未明目标时 `diagnose` 只报面板与红字，**不替选流派**，先问目标。
> 9. **预算与 `.build`**：控长加 `--max-output-bytes <n>`（`--out` 豁免）；默认精简 JSON，全量 `--full`；导 `.build` 用 `export --format build --out f.build`（禁 `--json`）。

## 1. 四阶段流程与红线
1. **导入**：`load` 支 `--clipboard`/`@file`/`-`/URL/d2core/WeGame；WeGame 转述 `warnings`；缺文件 1 查停。
2. **红字闸门**：`diagnose` 读 `redTextGate`；`required=true` 停问，禁跑 `tree plan|prune`/`instill rank`/`rune rank`/`skills supports`/`diagnose --node-power`/`fix-gaps`/换装/市集及自填 `--red-text-ack`/`--custom-mods`。
3. **细查与试算**：按需 `items`/`skills [supports]`/`spirit`/`ground`；单概念 2 查无果标 `[PoB2未模拟]`；**版本落差止损**遇 `enginePatch` 落后跨主题 1–2 查无果转 PN/截图。
4. **CoW 与落地**：`what-if` 默认 `applied=false`，非空 `restoreFallback` 原样转述；改天赋先 `tree plan`，多套用无 Daemon `tree route`（禁手写 XML）；确认后 `--apply` 或 `export`。
5. **Cookbook 投稿触发**：玩家确认 PoB2 算错/未模拟时先问，同意后读 `references/knowledge-and-verify.md` §5 跑 `pob2 cookbook draft`。
6. **错误码**：`rc=1` 如 `POE2-UNKNOWN-BASE`/`POE2-CROSS-GAME-BLOCK`/`POE2-NO-OP`；`rc=5` 引擎错（`status`/`stop`/`bootstrap`）。

## 2. PoE2 `1.0` 铁律（PoB2 `v0.28.1` `TreeData/1_0`）
- **真源**：未读原文暗金/基底（`Mageblood`/`Runeforged`）只列名，禁套 PoE1。
- **1.0 实况**：6 章、10 职业/27 升华（Duelist 3 套/Shadow）、6 护符、63 珠宝槽（半径 -30%）、Poison 4s、无 Volatility；常规辅助（Rapid Attacks II）同组同族限 1 可跨组，唯一仅 Lineage Support/全局保留。
- **共享起点与切换点**：6 组共享起点与 `isSwitchable` 按职业/升华切词缀；`data tree` 支 `--class`、透 `switchVariants`、标 `classesStart`/`shared:`，禁凭起点反推职业。
- **抗性/精魂**：满抗+溢抗（Exposure `-30%`）禁配平；未保留精魂 `<0` 先核多套/重复组/6 护符。
- **做装**：`T1` 最强，品上 50%，破溃 `>=4` 可分裂词（`Desecrated` 不可分裂），限 1 `Crafted`（破裂占槽，含 `Essence of the Breach`；`Desecrated` 限 1），无重铸/改造/同化/合成器及 4 Ritual 混沌预兆；优先 `plan-v2`。
- **市集 `securable` 铁律**：`trade`/`tablet`/`relic` 锁 `securable` 直购，禁 `--status`；`trade search` 支 `--stat "<中/英词条>"` 解 ID，整套用 `trade shopping-list`；Cookie 仅 `POB2_POESESSID`/`POB2_CN_POESESSID`，禁落盘 `.md`。

## 3. 核心命令入口（`--target` 槽位，`--slot` 装备，`--want` 做装）
```powershell
pob2 load <src> --card vet|self-fix [--card-format md|qq]  # 验车/自检首屏短卡（也支 diagnose --card）
pob2 load <src> [--intake] [--target main|compare] | pob2 import <src> [--load] | pob2 compare [REF] | pob2 diff <src>
pob2 diagnose [--include items,skills,spirit] [--all-red] [--node-power] | pob2 items [--squire] | pob2 skills [supports] | pob2 export [--format code|xml|build] [--share poe2db]
pob2 tree <plan|prune|steiner|route|weapon-set|jewel-radar|view> [--viz] | pob2 what-if <equip|tree|skill|config|set|apply> [--apply]
pob2 item inspect (--slot S | --slots "S1,S2") | pob2 item db --slot S | pob2 instill <rank|lookup|bridge> | pob2 rune <rank|inspect>
pob2 fix-gaps [--apply] | pob2 spirit [--full-repack] | pob2 trade <link|search|shopping-list|appraise|recommend> | pob2 craft <plan-v2|next-v2> --want "<mod>"
pob2 data (--queries @q.json | <subcmd> -q "a" -q "b") | pob2 atlas <inspect|choices|route> | pob2 tablet <plan|inspect|regex> | pob2 relic plan | pob2 regex waystone --avoid "<词>" | pob2 cookbook draft --json @file
```
- **天赋图**：`tree plan|prune|jewel-radar|route|steiner` 落盘 `last_tree_scene.json`（`--viz` 出图）；`tree view [--last] [--html --open|--svg|--poe2db]`。

## 4. 按需参考
- I/O、错误码、`tree route`/`what-if`、低频工具（`lang`/`undo`/`redo`/`about`/`changelog`）：`references/audit-and-whatif.md`
- `item`/`craft`、1.0 做装合法性与定序：`references/craft-and-items.md`、`references/craft-playbook.md`
- `trade`（`shopping-list`/词条直查）/`tablet`/`relic`/`regex waystone`：`references/trade-and-tablets.md`
- `verify`/`ablate`/`knowledge`（`audit`/`remember`/`promote`/`forget`）/Cookbook §5：`references/knowledge-and-verify.md`
- **xQc**（`pob2 extreme [src]` 公测，1–2m）：`references/extreme-mode.md`
- 6 章开荒/商人正则/`.build`：`references/campaign-leveling.md`
