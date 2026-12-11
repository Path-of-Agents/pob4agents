# 1.0.0 Patch Notes 真源归档（SOURCE）

本目录存放 Path of Exile 2 `1.0.0`（Conquerors of Wraeclast，2026-12-11 上线）**官方英文 Patch Notes 的 gzip 副本**、中文校对件与机器可读事实表。任何对原始 PN 的查询都直读本目录的 `pn-1.0.0.en.md.gz`，不读派生副本（理由见 [README.md](README.md)）。

## 出处

| 项 | 值 |
| --- | --- |
| 官方页面 | <https://pathofexile2.com/community/post/683> |
| 官方 API | <https://pathofexile2.com/internal-api/community/posts/683> |
| 作者 | `Stacey_GGG#0000` |
| 官方首发时刻（`publishedAt`） | `2026-12-08T01:14:23+00:00` |
| 官方后续追加 | 12-08、12-10、12-11（NZT）三次，均在副本正文的 `## Updated Patch Notes:` 段内以 `*(NEW)*` / `*(REMOVED)*` 标注 |
| 抓取时刻（`retrievedAt`） | `2026-12-11T14:06+08:00`（该次刷新已包含上述三次追加） |

## 归档件与校验值

| 文件 | 字节 | 行数 / 条目数 | sha256 |
| --- | ---: | ---: | --- |
| `pn-1.0.0.en.md.gz` | 72,745 | — | `406e58faf2f7170a75d04dcdb259ab192e538b37d933078478b043bd3d8b5020` |
| 解压后 `pn-1.0.0.en.md` | 262,069 | 2,379 行 / 1,999 条 | `99067b10bd116c8c5d12b067a383ad34f8686861117ec9a1dab91060f4fb2a7d` |

- **条目数** 指解压后正文中以 `- ` 开头（允许缩进，含子层条目）的行数，实测 1,999。
- 解压后的 md 保留 staging 副本的原始换行（CRLF），因此字节数不可与按 LF 统计的口径对比。
- gz 由 `gzip -9 -n` 生成：不写入原文件名与 mtime，同一输入重跑得到同一 gz 字节。

## 这份副本不是「逐字节官方原文」

staging 副本是官方 ProseMirror AST 逐节点落盘的结果，落盘时**本地追加**了两样东西，正文文字本身未改写、未截断、顺序未变：

1. 文件头部的目录表（`## 章节速览目录`，L8–L34，含章节名、条目数、字符数与行号范围，L36 的分隔线一并属于本地追加）；
2. 正文的分段标记 `<!-- SEC:nn:SEG:x:START -->` / `<!-- SEC:nn:SEG:x:END -->`，共 23 段 / 46 条标记，用于按章节定位。

因此它的定位是**可核对无损副本**，不是官方页面的字节级镜像：引用到具体措辞、标点或排版时仍以官方页面为准，行号则只对本目录的副本成立。

## 版权与许可分离

官方 Patch Notes 的文字版权归 **Grinding Gear Games** 所有。这些文字**不受本仓库 `GPL-3.0-only` 覆盖**，此处仅作引用与核对用途（详见 [../../../ATTRIBUTION.md](../../../ATTRIBUTION.md)）；转载或再分发原文请遵守 GGG 的条款。

本项目自己产出的两份文件——`../../../assets/data/patch_notes_1_0_0_facts.json`（结构化事实）与本目录的中文校对件 `PN_1_0_DELTA.zh-CN.md`——适用本仓库的 `GPL-3.0-only` 许可，其中的英文短句仅为定位与核对所必需的最小引用。

## 复核配方

```bash
cd poe2/docs/patch-notes/1.0.0

# 1. 解压后的正文必须与文首记录的 md sha256 一致
gunzip -c pn-1.0.0.en.md.gz | sha256sum
# 期望: 99067b10bd116c8c5d12b067a383ad34f8686861117ec9a1dab91060f4fb2a7d

# 2. gz 自身字节
sha256sum pn-1.0.0.en.md.gz
# 期望: 406e58faf2f7170a75d04dcdb259ab192e538b37d933078478b043bd3d8b5020

# 3. 行数与条目数
gunzip -c pn-1.0.0.en.md.gz | wc -l                       # 2379
gunzip -c pn-1.0.0.en.md.gz | grep -cE '^[[:space:]]*- ' # 1999

# 4. 仓库内自检脚本（读 facts.json 的 source 逐项比对，离线可跑）
node ../../../tools/patch-notes/check-pn.mjs
```

第 4 步就是 CI/离线可跑的那条门禁；`--remote` 会尽力拉一次官方 API 取当前 `publishedAt`，网络不可用时只提示状态，不判失败。
