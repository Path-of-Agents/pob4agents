# Patch Notes 归档（`docs/patch-notes/1.0.0/`）

PoE2 `1.0.0`（Conquerors of Wraeclast）官方英文 Patch Notes 的真源副本、中文校对件，以及与之配套的机器可读事实表。真源档案的出处、校验值与复核配方在 [SOURCE.md](SOURCE.md)，事实表本体在 [`../../../assets/data/patch_notes_1_0_0_facts.json`](../../../assets/data/patch_notes_1_0_0_facts.json)。

## 目录里有什么

| 文件 | 是什么 | 许可 |
| --- | --- | --- |
| `pn-1.0.0.en.md.gz` | 官方英文 PN 的 `gzip -9` 副本（解压后 262,069 B / 2,379 行 / 1,999 条），`post/683` 的 staging 快照，含本地追加的目录表与 `<!-- SEC/SEG -->` 分段标记 | 文字版权归 Grinding Gear Games，仅引用核对 |
| `PN_1_0_DELTA.zh-CN.md` | 中文校对件：按主题提炼的 1.0 变更摘要与 0.5.5 基线对照，§11 为 2026-12-11 增量 | 本项目产出，`GPL-3.0-only` |
| `SOURCE.md` | 出处、抓取时刻、字节数/行数/条目数、两组 sha256、版权与许可分离声明、复核配方 | 本项目产出 |
| `../../../assets/data/patch_notes_1_0_0_facts.json` | 16 条高价值事实（每条带原文行号锚点），供脚本与 agent 直接消费 | 本项目产出 |

两个文件的去向不同：`facts.json` 放在 `assets/data` 顶层，正好过 `build-sea.mjs` 的 `copyFilteredDir`（对 `assets/data` 非递归、按文件名过滤），所以会被打进产物的 `assets/ssot/data/`，5 平台产物各多 9,182 B（落在产物资产目录，`pob2.exe` 本体不变）；`pn-1.0.0.en.md.gz` 只留在仓库 `docs/` 下，不进任何产物。

## 为什么进仓

PN 是这个项目唯一的版本真源：`1.0` 的机制基线（中毒 4 秒、品质上限 50%、`6` 个咒符栏位、`75` 点异界天赋、`63` 个珠宝槽）都以它为准，而官方页面随时会被再次编辑。归档进仓带来三件事：

1. **可复现**：sha256 与行号锚点一起进版本库，今天读到的第 1,784 行和三个月后读到的完全一致，任何结论都能回溯到具体一行；
2. **离线可用**：CI、离线机器和 agent 不联网也能核对事实表，不必依赖某个 bot 的本地内存副本；
3. **口径统一**：`facts.json` 把散落在校对件表格里的数字收成结构化条目，冲突时按 `line` 指到原文那一行，不用再猜谁的转述对。

## 怎么核

```bash
cd poe2

# 离线门禁：读 facts.json 的 source，逐项比对 gz 的解压内容（sha256 / 字节 / 行数 / 条目数）
node tools/patch-notes/check-pn.mjs
pnpm patch-notes:check        # 同一条，CI 静态门禁跑的就是它

# 尽力而为：拉一次官方 API，比对 publishedAt 与条目数，打印「一致 / 官方已更新 / 网络不可用」
node tools/patch-notes/check-pn.mjs --remote
pnpm patch-notes:remote

# 仓库自身的资产簿记（新增/改动 assets/data 后跑，会重算 bytes 与 sha256）
pnpm assets:manifest && pnpm arch-lint
```

`--check`（默认）失败退出码为 `1`，可以直接当门禁；`--remote` 无论官方是否已更新、网络是否可用，退出码都是 `0`——它只报告状态，因为手里没有新的真源可替。

## `facts.json` 的 schema

顶层：`schemaVersion`（当前 `1`）、`patch`（`1.0.0`）、`league`（`Conquerors of Wraeclast`）、`source`（出处与校验值，见下）、`licenseNote`（许可声明：事实表本身 `GPL-3.0-only`，所引官方文字版权归 GGG）、`facts`（条目数组）。

`source` 字段就是归档真源的绑定：`url`、`apiUrl`、`author`、`publishedAt`、`retrievedAt`、`stagedFile`、`stagedSha256`、`stagedBytes`、`stagedLines`、`itemCount`、`note`。`check-pn.mjs` 拿它跟本目录的 gz 对账，因此改归档就必须同步改这里。

每条事实：

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` | string | kebab-case 唯一标识，如 `poison-base-duration` |
| `zh` | string | 中文名，可直接进机制卡 |
| `value` | string | 1.0 的结论/数值，如 `4 seconds`、`6`、`20` |
| `previous` | string | 0.5.5 基线，用于对比；无旧机制时写「无此机制」 |
| `statement` | string | 官方英文原文摘句，长句按 `...` 截断 |
| `line` | number | 1-based 行号，指向**本目录 gz 解压后**的 md（不是官方页面） |
| `lineText` | string | 该行原文的起始片段，`line` 漂移时用它复核 |
| `note` | string | 中文注解：常见误区、关联机制或消费提醒 |
| `source` | string | 出处标识，当前恒为 `post/683` |

用法示例：

```bash
# 取某条事实的原文行（先解压到 stdout，再按行号取）
gunzip -c docs/patch-notes/1.0.0/pn-1.0.0.en.md.gz | sed -n '630p'

# 列出全部 id 与数值
node -e "const f=require('./assets/data/patch_notes_1_0_0_facts.json');
for (const x of f.facts) console.log(x.id, '=', x.value);"
```

`line` 只在 gz 内容不变时有效；归档换版就整份重新锚定，不保留旧行号。

## 硬规则

**原始 PN 查询一律直读 `pn-1.0.0.en.md.gz`。** 校对件（`PN_1_0_DELTA.zh-CN.md`）、`facts.json`、以及任何 bot 内存目录里的 staging 副本都是派生件：校对件正文是 12-08 基线（12-08 之后被官方改写的条目集中在它的 §11），`facts.json` 只覆盖 16 个高价值点。要一句原文、一个数值、一处措辞，就解压 gz 再查；派生件只用来定位和交叉验算，不能拿来当依据。
