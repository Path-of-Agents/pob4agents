# PoE2 Mechanics Cookbook (实测机制手册 / Single Source of Truth)

本目录是 `pob2` **PoE2 实测机制 Cookbook** 的单一真源（SSOT）。每个机制独立一个 Markdown 文件，位于 `poe2/cookbook/entries/<slug>.md`，经构建期编译为紧凑运行产物 `poe2/assets/data/mechanics_cookbook.json.gz`（编译产物自动剔除长正文，仅保留触发索引与精炼摘要，在 `pob2 diagnose` / MCP `poe2_diagnose_build` 中 `<1ms` 自动按构筑命中推送，并同步接入 `pob2 ground` / `poe2_ground` / `pob2 knowledge`）。

This directory is the single source of truth (SSOT) for verified **Path of Exile 2** mechanics that Path of Building 2 cannot simulate, miscalculates, or presents in a counter-intuitive way that misleads build diagnosis.

---

## 1. 准入标准与严格非目标 / Admission Criteria & Non-Goals

### 收录条件（必须同时满足）
1. **PoB2 算不准或算不出来**：该机制在当前版本 PoB2 中未模拟、面板显示 0% 变化、或面板基线会严重误导优化决策（例如多段重叠、非自身击碎惩罚、隐藏增益等）。
2. **可复核证据**：至少提供 1 条可验证证据来源（PoB2 `.lua` 源码行号、游戏内可复现测试、实测录屏、官方补丁说明或权威 Wiki 原文）。
3. **拒绝二手攻略农场单独作为证据**：`fextralife.com`、`mobalytics.gg`、`icy-veins.com` 等攻略站不可单独作为唯一来源，必须附带 PoB2 Lua、游戏内实测、录屏、官方补丁或权威 Wiki 交叉印证。

### 严格非目标（一律拒收）
- **不收录 PoB2 已经算准的常规机制或普通技能联动**：凡是运行一次 `pob2 what-if` 或 `pob2 ablate` 就能得出准确数值差的结果，一律不收录；Cookbook 不是手写静态联动图或配装攻略站。
- **不收录未经核实的社区传闻或猜测倍率**：严禁编造 DPS/EHP 估算公式。

---

## 2. 严重度分级 / Severity Tiers

| `severity` | 含义 / Meaning | `diagnose` 运行时行为 / Runtime Behavior |
|---|---|---|
| `gate` | **硬停闸（重要）**：直接影响核心配装、武器/召唤物取舍或生存/输出基线判断 | 命中后并入 `unsupportedMods.coreSuspects` 与 `redTextGate`（`RED-TEXT-GATE`），必须填写 `gate_question` / `gate_question_zh` 向玩家确认后再做优化推荐 |
| `advisory` | **软提示（一般）**：单句避坑提醒（如「PoB2 面板显示 0% 变化，切勿误删该辅助宝石」） | 不触发 `RED-TEXT-GATE`，输出到 `cookbookNotes`（单次 `diagnose` 最多返回 5 条） |

### 跨版本防腐烂自动降级（Anti-Rot）
- 若条目的 `patch_verified` 主次版本（如 `0.5`）落后于当前运行引擎版本（如 `1.0`）：
  1. 自动打标 `stale: true` 并附带待复核提示；
  2. `severity: gate` 自动软降级为 `advisory`，防止大版本更新后旧机制卡死诊断流程；
- `status: upstream_fixed` 或 `status: retired` 在编译期即移出运行时触发索引（仅保留归档元信息供 `knowledge status/audit` 统计）。

---

## 3. Frontmatter 字段规范 / Frontmatter Schema

文件名必须与 `slug` 一致：`poe2/cookbook/entries/<slug>.md`（kebab-case）。

| Field | Required | Constraint |
|---|---|---|
| `slug` | Yes | Kebab-case (`^[a-z0-9]+(?:-[a-z0-9]+)*$`), globally unique, matches filename |
| `title` / `title_zh` | Yes | Concise EN / ZH titles |
| `category` | Yes | `skill \| support \| unique \| ascendancy \| keystone \| interaction \| defence \| combat` |
| `severity` | Yes | `gate \| advisory` |
| `status` | Yes | `active \| needs_reverify \| upstream_fixed \| retired` |
| `triggers` | Yes | `skills`, `items`, `passives`, `all_of` (lowercase EN & ZH aliases; `active` entries require >= 1 trigger) |
| `misconception` / `misconception_zh` | Yes | Common pitfall / misleading PoB2 panel behavior |
| `summary` / `summary_zh` | Yes | `summary <= 280` chars, `summary_zh <= 160` chars |
| `gate_question` / `gate_question_zh` | If `gate` | Required when `severity: gate`, each `<= 160` chars |
| `evidence_tier` | Yes | `engine_verified \| empirical_verified \| wiki_cross_checked` |
| `patch_verified` | Yes | Verified game patch (`major.minor` or `major.minor.patch`, e.g. `"0.5.5"`) |
| `verified_at` | Yes | ISO date (`YYYY-MM-DD`) |
| `contributor` | Yes | Attribution handle |
| `sources` | Yes | Min 1 `{ type, ref, note? }`; `type` in `pob2_lua \| ingame_test \| video \| wiki \| reddit \| patch_notes` |

CI 自动执行以下硬门禁：
1. 字段 Schema 与字符上限检查；
2. 间接提示词注入与原始 HTML/脚本标签扫描（中英双语）；
3. 来源域名质检与 `slug` 唯一性检查；
4. 编译产物漂移检查（`poe2/assets/data/mechanics_cookbook.json.gz` 与源码逐字节一致）。

---

## 4. 本地编译与校验 / Local Build & Verification

在 `poe2/` 目录下运行：

```bash
pnpm cookbook:build   # 编译 entries/*.md -> assets/data/mechanics_cookbook.json.gz 并同步 assets/manifest.json
pnpm cookbook:check   # 校验全部条目安全护栏并验证产物零漂移（CI 门禁同款）
```
