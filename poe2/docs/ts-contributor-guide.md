# PoE2 纯 TypeScript Monorepo 贡献指南（`poe2/`）

本指南面向参与 `pob2`（`poe2/`）开发的协作者。PoE2 已完成纯 TypeScript 架构切换，旧 Python 实现已退役并删除（历史代码留在 Git 记录里），仓根门禁禁止其回到原路径；只需 Node.js 与 pnpm，1 分钟即可跑通全套本地门禁、离线单测和独立 SEA 打包。

> [!IMPORTANT]
> **动手前先记住三条硬边界**：
> 1. **双产品物理隔离**：`poe1/cli/`（Python，`GPL-3.0-or-later`）与 `poe2/`（纯 TypeScript，`GPL-3.0-only`）零耦合；严禁把任何 `poe2/` 代码回拷到 `poe1/cli/`。
> 2. **资产单一真源（Asset SSOT）**：PoE2 运行时 Lua 脚本与静态数据只存在于 `poe2/assets/{lua,data}/`（禁止复制，禁止建 symlink）。
> 3. **首行 SPDX 与单运行时原则**：`poe2/` 内所有代码文件第 1 行（shebang 后第 2 行）必须带 `SPDX-License-Identifier: GPL-3.0-only`；用户侧只分发 5 平台纯 Node SEA 独立程序（已停发 PyPI `pob4agents2`，绝不混装 Python + Node 双运行时）。

---

## 1. 30 秒跑通本地环境

前置依赖：

- **Node.js `>= 26`**（LTS，推荐最新 26.x；CI 使用 Node 26）
- **`pnpm@12.16.1`**（由 `poe2/package.json` 的 `packageManager` 锁定，依赖版本统一由 `pnpm-workspace.yaml` 的 `catalog:` 管理）
- **Python `3.11+`**（仅运行仓根布局门禁 `.github/scripts/check_layout.py` 或验证 `poe1/` 时需要；PoE2 自身开发、单测与 Golden Parity 均**零 Python 依赖**）

在仓库根目录执行：

```bash
python3 .github/scripts/check_layout.py
pnpm -C poe2 install --frozen-lockfile
pnpm -C poe2 lint && pnpm -C poe2 arch-lint && pnpm -C poe2 typecheck && pnpm -C poe2 test
```

全部退出 `0`，说明仓根布局、架构门禁、类型检查与全量离线单测已就绪。

---

## 2. 双产品边界与分发模型

仓库内两个产品独立维护、协议分明，可同时安装在同一台机器上互不冲突：

| 产品 | 目录 | 技术栈与分发 | 开源协议 |
| :--- | :--- | :--- | :--- |
| **PoE1 CLI (`pob`)** | `poe1/cli/` | Python 3.11+：PyPI `pob4agents` + 独立便携包 + Scoop（`bucket/pob.json`） | `GPL-3.0-or-later` |
| **PoE2 CLI (`pob2`)** | `poe2/` | 纯 TypeScript（`@pob4agents/*` 11 包 DAG）：5 平台独立 Node SEA + Scoop（`bucket/pob2.json`）+ [GitCode 官方镜像](https://gitcode.com/exilemoulei/pob4agents) | `GPL-3.0-only` |

两套产品严格隔离命名空间：`POB_*` vs `POB2_*`、`pob4agents` vs `pob4agents2`、`v*` vs `poe2-v*`、`X-PoB-Token` vs `X-PoB2-Token`。`.github/scripts/check_layout.py` 会扫描代码、配置、安装脚本与 workflow，同时禁止任何跨游戏引用及已退役目录回流。

---

## 3. 目录树与 11 包分层 DAG（L0 -> L2）

```text
.
├── poe1/                           # PoE1 (GPL-3.0-or-later)，与 PoE2 零耦合
└── poe2/                           # PoE2 (GPL-3.0-only)；pnpm 工作区根
    ├── LICENSE / ATTRIBUTION.md / CHANGELOG.md
    ├── assets/                     # PoE2 资产单一真源 (Asset SSOT)
    │   ├── manifest.json           # SSOT 资产清单
    │   ├── lua/                    # headless_runner.lua 等运行时桥接脚本（以 manifest.json 为准）
    │   └── data/                   # mechanics_facts.json, modsview_weights.json.gz, CHANGELOG.md 等
    ├── skill/                      # PoE2 Agent Skill 真源（打包进 SEA 并由 pob2 setup 部署）
    ├── docs/                       # 架构文档、命令/市集指南与 unverified-mechanics.md
    ├── packages/                   # 12 个 @pob4agents/* 内部包 (L0 -> L2)
    │   ├── schema/                 # L0 · Pure Isomorphic
    │   ├── core/                   # L0 · Pure Isomorphic
    │   ├── game-data/              # L1 · Pure Isomorphic
    │   ├── craft/                  # L1 · Pure Isomorphic
    │   ├── solvers/                # L1 · Pure Isomorphic
    │   ├── platform/               # L1 · Node-only
    │   ├── lua-bridge/             # L1 · Node-only (唯一允许 koffi)
    │   ├── game-store/             # L1 · Node-only
    │   ├── updater/                # L1 · Node-only
    │   ├── build-import/           # L2 · Node-only (含 /pure 纯子路径)
    │   ├── importers/              # L2 · Node-only (含 /pure 纯子路径)
    │   └── analyzer/               # L2 · Engine-backed (0 koffi)
    ├── apps/
    │   └── cli/                    # L3+L4 · CLI、常驻 Daemon、SEA 与发版脚本
    └── tools/
        ├── arch-lint/              # Babel TS AST + manifest 架构门禁
        ├── data-pipeline/          # Trade2 三服元数据快照（目标 poe2/assets/data）与 1.0 漂移检测
        └── golden-parity/          # CONTRACT.md 与夹具 vs TS CLI 黑盒对拍
```

### 分层依赖图

```mermaid
flowchart TD
  schema["L0: schema (Pure)"]
  core["L0: core (Pure)"]
  gamedata["L1: game-data (Pure)"]
  craft["L1: craft (Pure)"]
  solvers["L1: solvers (Pure)"]
  platform["L1: platform (Node)"]
  bridge["L1: lua-bridge (koffi owner)"]
  gamestore["L1: game-store (Node)"]
  updater["L1: updater (Node)"]
  buildimport["L2: build-import (Node + /pure)"]
  importers["L2: importers (Node + /pure)"]
  analyzer["L2: analyzer (Engine-backed)"]
  cli["L3+L4: poe2/apps/cli"]

  core --> schema
  gamedata --> schema
  gamedata --> core
  craft --> schema
  craft --> core
  craft --> gamedata
  solvers --> schema
  solvers --> core
  solvers --> gamedata
  platform --> schema
  platform --> core
  bridge --> schema
  bridge --> core
  bridge --> gamedata
  bridge --> platform
  gamestore --> schema
  gamestore --> core
  gamestore --> gamedata
  gamestore --> bridge
  updater --> core
  updater --> gamedata
  updater --> platform
  updater --> bridge
  buildimport --> schema
  buildimport --> core
  buildimport --> gamedata
  buildimport --> gamestore
  buildimport --> platform
  buildimport --> bridge
  importers --> schema
  importers --> core
  importers --> gamedata
  importers --> gamestore
  importers --> platform
  importers --> bridge
  analyzer --> schema
  analyzer --> core
  analyzer --> gamedata
  analyzer --> gamestore
  analyzer --> craft
  analyzer --> solvers
  analyzer --> bridge
  analyzer --> buildimport
  analyzer --> importers
  cli --> analyzer
  cli --> buildimport
  cli --> importers
  cli --> updater
  cli --> gamestore
  cli --> platform
  cli --> bridge
  cli --> solvers
  cli --> craft
  cli --> gamedata
  cli --> core
  cli --> schema
```

### 包清单与允许依赖白名单

依赖只能由高层指向低层，受 `tools/arch-lint` 的 `dag` 规则同时检查 `package.json` 与 TS AST 导入：

| 包名 | 层级 | 允许的内部依赖 | 运行时纯度约束 | 核心职责 |
| :--- | :--- | :--- | :--- | :--- |
| `@pob4agents/schema` | L0 | 无（外部仅 `zod` v4） | **Pure Isomorphic**（0 `node:*`、0 `koffi`） | DTO、统一 JSON 信封、错误码、指纹与 JSON Schema 导出 |
| `@pob4agents/core` | L0 | `schema` | **Pure Isomorphic**（0 `node:*`、0 `koffi`） | `AppError`、退出码、`BridgeTransport` 接口、`foldHan`、脱敏与 `--fields` 投影 |
| `@pob4agents/game-data` | L1 | `schema`, `core` | **Pure Isomorphic**（0 `node:*`、0 `koffi`） | 游戏规则与数据表：职业及其三服名称、天赋树版本与节点解锁、Lua 表扫描、Squire、亲和与辅助匹配、情绪冲突、cookbook/事实卡/参考卡/记忆规则、1.0 ground 风险表、跨游戏与过时基底护栏，以及离线游戏数据的纯目录解析器与表（`catalog/`：宝石品质、辅助与可获取性、传奇、任务奖励、碑牌与圣物） |
| `@pob4agents/craft` | L1 | `schema`, `core`, `game-data` | **Pure Isomorphic**（0 `node:*`、0 `koffi`） | PoE2 `1.0+` 做装词缀解析、合法性校验、单步概率与 MDP 路线求解 |
| `@pob4agents/solvers` | L1 | `schema`, `core`, `game-data` | **Pure Isomorphic**（0 `node:*`、0 `koffi`） | 抗性补满留余量、精魂背包、碑牌规划/查价、涂灌/符文、圣物覆盖与 `<=50` 字符三服正则压缩 |
| `@pob4agents/platform` | L1 | `schema`, `core` | Node-only（0 `koffi`） | 运行时/缓存目录解析、原子写文件、文件锁、代理解析与校验、`USER_AGENT`、错误分类与 `UpdateAppError` 基类 |
| `@pob4agents/lua-bridge` | L1 | `schema`, `core`, `game-data`, `platform` | **Node-only（全仓唯一 `koffi` 宿主）** | `koffi` 加载 `lua51.dll`、`win_lua_host`、POSIX 定制 LuaJIT 启动、SSOT `asset_locator` 与 CoW 事务 |
| `@pob4agents/game-store` | L1 | `schema`, `core`, `game-data`, `lua-bridge` | Node-only（0 `koffi`） | 离线游戏数据仓储（`GameDataStore`）、资产与引擎加载器、亲和目录、`data`/`supports`/天赋树查询与 `ground` 事实卡检索核验 |
| `@pob4agents/updater` | L1 | `core`, `game-data`, `platform`, `lua-bridge` | Node-only（0 `koffi`） | 引擎引导（`bootstrap`）、SHA-1 增量更新、Ed25519 签名校验与 5 平台 SEA 产物命名 |
| `@pob4agents/build-import` | L2 | `schema`, `core`, `game-data`, `game-store`, `platform`, `lua-bridge` | Node-only（提供 `./pure` 纯解析子路径） | 分享码/XML/pobb.in/poe2db/poe.ninja/Solved Exile/d2core/WeGame 免密导入、本地 `Builds/` 扫描、加载后修复与 PoE2DB 构建导出 |
| `@pob4agents/importers` | L2 | `schema`, `core`, `game-data`, `game-store`, `platform`, `lua-bridge` | Node-only（提供 `./pure` 纯解析子路径） | 通货/传奇价格估算与 Trade2 客户端（三服元数据、限流与一口价查询） |
| `@pob4agents/analyzer` | L2 | `schema`, `core`, `game-data`, `game-store`, `craft`, `solvers`, `lua-bridge`, `build-import`, `importers` | Engine-backed（0 `koffi`） | 构筑摘要、4 维脱水审计、5 维对比、珠宝雷达与 CoW 事务试改编排 |
| `@pob4agents/pob2-cli` | L3+L4 | 任意 `@pob4agents/*`（禁止 `tools/*`） | Node-only（0 `koffi` 直引[^1]） | CLI 入口、常驻 Daemon、`setup`、SEA 打包与发版工具 |
| `@pob4agents/arch-lint` | Tool | 无 | Node-only | Babel TS AST（`@babel/parser`）+ manifest 架构门禁 |
| `@pob4agents/data-pipeline` | Tool | 无 | Node-only | Trade2 三服元数据快照抓取、`poe2/assets/data` 更新与 `1.0` 漂移检测 |
| `@pob4agents/golden-parity` | Tool | 无 | Node-only | `CONTRACT.md`、工作负载规格与夹具 vs TS CLI 黑盒对拍（零 Python 依赖） |

> [!TIP]
> 前 5 个 Pure Isomorphic 包（`schema`、`core`、`game-data`、`craft`、`solvers`）在 `tsconfig.json` 中显式锁定 `"types": []`，保证 `src/` 零 Node 依赖，可无痛复用到浏览器或扩展端；只有 `test/`（经 `tsconfig.test.json`）使用 `node:test` 与 `node:assert/strict`。

---

## 4. 资产单一真源（Asset SSOT）与核心契约

PoE2 运行时 Lua 脚本与静态数据唯一存放在：

```text
poe2/assets/lua/    # headless_runner.lua 等运行时桥接脚本（以 manifest.json 为准）
poe2/assets/data/   # mechanics_facts.json, modsview_weights.json.gz, CHANGELOG.md 等
poe2/assets/manifest.json
```

代码里严禁手写相对路径拼资产目录，统一调用 `@pob4agents/lua-bridge` 导出的 `locatePoe2Assets()`，查找优先级如下：

1. **显式调用参数**：`options.assetsDir` 或成对传入 `options.luaDir` + `options.dataDir`。
2. **环境变量覆写**：`POB2_ASSETS_DIR`（需包含 `lua/` 与 `data/` 子目录）。`POB2_DATA_DIR` 只表示引擎的 `Data/` 目录，不参与资产定位，也不设 `POB2_LUA_DIR`。
3. **独立 SEA 内置目录**：`<dirname(process.execPath)>/assets/ssot`（或上一级 `../assets/ssot`）。
4. **开发仓自动发现**：向上查找 `poe2/assets/lua/headless_runner.lua`。

> [!WARNING]
> - **禁止 symlink**：Windows 非管理员环境与打包链路对符号链接脆弱，`check_layout.py` 与 `arch-lint` 都会直接拒绝。
> - **禁止重复拷贝**：不要把 `.lua`、静态数据包或 `SKILL.md` 复制到 `packages/`、`apps/`、`tools/`（`tools/data-pipeline/fixtures/` 与 `tools/golden-parity/fixtures/` 中的轻量对拍夹具除外）。

### 更新说明（`<!-- announce -->`）与首启水位契约

- `poe2/assets/data/CHANGELOG.md`（与 `poe2/CHANGELOG.md` 同步，打包进 SEA）中的版本区块默认静默；只有带独立一行 `<!-- announce -->` 注释的版本，才会在升级后的首次非 JSON 命令末尾播报一次。
- 运行目录（`POB2_RUNTIME_DIR`，其次 `<POB2_HOME>/.runtime`，默认 Windows `%LOCALAPPDATA%/pob4agents2`（无 `LOCALAPPDATA` 时为 `~/.pob4agents2`）、POSIX `${XDG_DATA_HOME:-~/.local/share}/pob4agents2`）记录 `changelog_seen.txt`；设置 `POB2_NO_CHANGELOG_NOTICE=1`、`--json`、`--quiet`、`--offline`（或 `POB2_OFFLINE=1`）或命令非零退出时均不播报、不推进水位。

### Trade2 一口价（`securable`）与 `auth_guard.ts` 单文件收口

1. **硬锁 `securable`**：所有 Trade2 链接、搜索、估价、推荐与碑牌查询必须锁死 `query.status.option = "securable"`（Zod `z.literal("securable")` 双重兜底）；严禁暴露 `--status` 参数或放开密语列表。
2. **三服 `POB2_*` 鉴权与宿主白名单**：
   - `intl` / `tw`：`POB2_POESESSID`（兼容 `POB2_POE_COOKIE`），宿主白名单锁定 `www.pathofexile.com` / `pathofexile.tw`。
   - `cn`：`POB2_CN_POESESSID`，宿主白名单锁定 `poe.game.qq.com`（离线单测仅允许 `POB2_CN_TRADE_BASE_URL=http://127.0.0.1:<port>`）。
3. **三层无感降级**：Authenticated L1（`weight <= 160`）-> Guest L1（国际/台服无 Cookie 或失效时 `count <= 45` + 本地 24 维重排）-> L0 短链（国服无 Cookie 或遇限流/离线时 0 请求）；配置了 Cookie 但返回 `401/403` 时输出单行过期提示且绝不回显明文。
4. **单文件退场边界**：全部 Cookie 读取、宿主校验、`delete process.env.*` 清理与脱敏全部收口在 `packages/importers/src/trade/live/auth_guard.ts`，其他模块严禁直接读 Cookie 环境变量，CLI 严禁提供 `--cookie` / `--poesessid` 参数。

### 防 Agent 烧爆 Token 契约（`#TG-TS1 ~ #TG-TS10`）与三语避坑契约（`#34-B1 ~ #34-B6`）

规范全文见 [`tools/golden-parity/CONTRACT.md`](../tools/golden-parity/CONTRACT.md) 第 7、8 节，核心不变量如下：

- **`#TG-TS1`**：裸内联参数超过 4,096 码点直接退出 `1`（`POE2-INPUT-TOO-LARGE`）且零原文回显；`--clipboard` 独占在 `apps/cli/src/cli/clipboard.ts`。
- **`#TG-TS2`**：默认数据目录权限被拒返回 `POE2-RUNTIME-DIR-PERMISSION` 并提示 `POB2_RUNTIME_DIR`；`bootstrap` 先做 `<= 5s` 连通性预检；`redactSecrets` / `redactUrlCredentials` 严禁对未信任文本裸调 `new URL()`。
- **`#TG-TS3`**：无实际变动的 `what-if`（空 `ops`/空 `variants`/0 匹配编辑/`noOp`）统一退出 `1`（`POE2-NO-OP`）。
- **`#TG-TS4`**：无状态终端 stdout 文本高水位阀——仅作用于终端人类可读输出，超过 `16,000` 码点（`<= 16,000` 原样透传）折叠为预览并引导用 `--fields`/`--section`/`--slot`/`--limit` 收窄或用 `--out <file>` 落盘；显式 `--out <file>` 原样完整写文件，按 Unicode 码点安全计数与切片、绝不破坏 `--json`、绝不自动落盘溢出文件。
- **`#TG-TS5`**：SEA 内置 `poe2/skill/**`，由 `pob2 setup` 一键部署到 `.claude` / `.agents` / `.dsh` 的 `skills/pob2`。
- **`#TG-TS6`**：拦截 PoE1 输入时绝不硬编码 `pob` 命令或 `POB_*` 变量名，通过 `details.otherProduct` 与本地化提示引导。
- **`#34-B1 ~ #34-B6`**：简体中文剪贴板按数值精确匹配档位（禁止一律塌缩 T1）；前置剥离国/台服局部词缀前缀（`该装备的`/`此物品的` 等）；`Expert`/`Advanced` 旧 `0.1` 基底给出 stale-base 告警（`data base` 为 `POE2-STALE-BASE`，`craft inspect|next|odds|plan` 为 `STALE_BASE_PREFIX`），禁止静默映射；CoW 回滚零漂移并诚实透传 `restoreFallback`；8 类碑牌（INTL `Tablet` / TW `碑牌` / CN `石板`）与 4 个单次满充暗金原生支持（严禁写死 `uses >= 10`）。

---

## 5. 日常开发命令速查

从仓库根目录运行（使用 `pnpm -C poe2`，也可 `cd poe2` 后省略 `-C poe2`）：

| 命令 | 实际执行内容 | 什么时候跑 |
| :--- | :--- | :--- |
| `python3 .github/scripts/check_layout.py` | 仓根布局、SPDX、LICENSE 与退役目录守卫（加 `--self-test` 验证规则自测） | 新增/移动文件或提交前 |
| `pnpm -C poe2 install --frozen-lockfile` | 按锁文件安装工作区依赖 | 首次拉取或同步依赖 |
| `pnpm -C poe2 lint` | `biome check .`（格式、导入排序、lint） | 每次提交前（`format` 自动排版） |
| `pnpm -C poe2 arch-lint` | 12 项架构与 Skill 预算门禁 | 改依赖、新增文件或提交前 |
| `pnpm -C poe2 typecheck` | `tsc -b` 全工作区复合类型检查 | 改类型签名或提交前 |
| `pnpm -C poe2 test` | `tsc -b && pnpm -r --if-present test`（`node --test`） | 每次改动后 |
| `pnpm -C poe2 data-pipeline` | Trade2 三服元数据漂移离线校验 | 改元数据或 Trade2 逻辑后 |
| `pnpm -C poe2 golden-parity` | 构建 CLI 后跑全部对拍套件（同 `--filter @pob4agents/golden-parity run parity:all`） | 改 CLI 行为或错误码后 |

单包迭代与本地 SEA 构建：

```bash
# 单包构建与测试
pnpm -C poe2 --filter @pob4agents/craft run build && pnpm -C poe2 --filter @pob4agents/craft test

# 本地运行 CLI 冒烟
pnpm -C poe2 --filter @pob4agents/pob2-cli run start -- --version --json

# 构建单文件独立 SEA（产物在 poe2/apps/cli/dist/sea/）
pnpm -C poe2 --filter @pob4agents/pob2-cli run build:sea

# 运行全量黄金对拍（零 Python）
pnpm -C poe2 --filter @pob4agents/golden-parity run parity:all
```

---

## 6. 硬门禁与代码质量红线

`.github/workflows/ci-ts.yml`（Node 26）在 Ubuntu 上运行一次 `pnpm lint`、`pnpm arch-lint`、`pnpm typecheck`、`pnpm data-pipeline` 与发版工具自测，在 Ubuntu、Windows 与 macOS 上运行 `pnpm test`、SEA 构建、干净目录冒烟与安装脚本自测，在 Ubuntu 与 Windows 上运行 `pnpm golden-parity`（实时对拍套件只在此运行；`pnpm test` 中的 golden-parity 单测只跑离线检查与合成 GT 夹具上的 `gt` 套件）。本地提交前必须全绿。

1. **Biome（`poe2/biome.json`）**：2 空格缩进、100 列宽、LF、自动排序 imports、强制 `node:` 协议导入、禁用 `noExplicitAny`。
2. **TypeScript 严格模式（`poe2/tsconfig.base.json`）**：`strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride`、`verbatimModuleSyntax`、`NodeNext`（相对路径导入必须以 `.js` 结尾）。
3. **架构门禁（`tools/arch-lint`，13 条规则）**：

| 规则 ID | 强制约束 | 正确写法 |
| :--- | :--- | :--- |
| `dag` | 严格遵守第 3 节依赖白名单，禁止循环依赖与跨包相对路径导入 | 跨包一律走 `@pob4agents/*` workspace 依赖 |
| `isomorphic` | `packages/{schema,core,game-data,craft,solvers}` 的 `src/` 禁用 `node:*`、裸内置模块、`koffi`、剪贴板包及 `process`/`Buffer`/`__dirname`/`__filename` | I/O 与剪贴板逻辑放到 `apps/cli` 或 Node-only 包，或通过接口注入 |
| `koffi-owner` | 全仓仅 `packages/lua-bridge` 可声明或导入 `koffi` | 其他包通过 `@pob4agents/lua-bridge` 调用 |
| `type-safety` | `0` 显式 `any`、`0` `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`、`0` `as <Type>` / `<Type>expr` 类型断言 | 仅允许 `as const`；外部数据一律用 Zod 或类型守卫收窄 |
| `code-budget` | 源码 `<= 650L` 且 `<= 24,000B`（CRLF）；测试 `<= 1,000L` 且 `<= 38,000B`；单函数 `<= 200L` | 接近上限前按职责拆文件；严禁添加 ignore 注释 |
| `asset-ssot` | `packages/`、`apps/`、`tools/` 内禁止 symlink、`.lua`、重复静态数据包与重复 `SKILL.md`；核验 `poe2/assets/{lua,data}` 与 `sea-assets.json` 同步 | 运行时资产一律走 `locatePoe2Assets()`，Skill 真源仅留 `poe2/skill/` |
| `skill-budget` | `poe2/skill/SKILL.md` 严控 `<= 6.5 KB`、`<= 160` 行、单行 `<= 220` 字符 | 详细参数与长案例下沉到 `poe2/skill/references/` |
| `no-local-paths` | 禁止硬编码本机绝对路径（Windows 盘符或 `/Users/...`、`/home/...`） | 用环境变量、`path.resolve` 或 `os.tmpdir()` |
| `env-injection` | `packages/*` 非测试代码禁止直接读取 `process.env`（含 `process["env"]`、`globalThis.process.env`、`const { env } = process`），仅允许作可注入 `env` 参数或选项的默认值 | 通过参数或选项注入 `env`，仅在默认值处写 `env = process.env` 或 `options.env ?? process.env` |
| `folder-cycles` | 禁止同一工作区 `src/` 下顶层子目录之间通过相对路径导入形成循环依赖（`src/` 根目录文件与测试文件除外） | 保持 `src/` 顶层子目录单向依赖；公共逻辑下沉至底层目录或双方共同导入的独立目录 |
| `env-namespace` | `poe2/assets/lua/**/*.lua` 桥接脚本禁止引用 PoE1 的 `POB_*` 环境变量名（字符串与长括号字面量全扫描，含注释） | 仅读取启动器注入的 `POB2_*` 环境变量（见 `packages/lua-bridge/src/engine_command.ts`） |
| `test-preload` | 各工作区 `package.json` 中所有运行 `node --test`（含 `tsx --test`）的脚本必须预加载工作区根目录的 `test-home.mjs`，并拒绝无法静态解析的命令形式 | 写作 `node --import ../../test-home.mjs --test ...`（`node` 前仅允许 `NAME=value` 或裸 `cross-env`/`env`/`npx`/`pnpm exec\|dlx`） |
| `release-keys` | 仓库根目录 `install-poe2.sh` 的 `RELEASE_PUBLIC_KEYS=( ... )` 与 `install-poe2.ps1` 的 `$ReleasePublicKeys = @( ... )` 必须与 `packages/updater/src/net/signature.ts` 的 `RELEASE_PUBLIC_KEYS` 逐个一致且顺序相同；任一清单缺失、为空或含非 base64 公钥行亦失败；对该变量的任何其他顶层（不缩进）赋值（`+=`、单个元素、单行清单、`declare`/`readonly` 前缀，PowerShell 中任意大小写、`${...}` 花括号变量名、作用域或类型约束）同样失败，缩进的重新赋值（安装脚本的自检）不读；行首看不出的赋值（`Set-Variable`、叠加特性、`declare --`、`&&` 或 `;` 之后、`read -a`）不在检查范围内，留给评审 | 轮换密钥时以 `signature.ts` 为真源，按相同顺序逐个复制到两个安装脚本，每行一个 base64 公钥 |

---

## 7. 5 平台纯 SEA 构建与发布链路

PoE2 发版由 `.github/workflows/release-poe2.yml` 驱动（触发条件为匹配 `poe2/packages/core/src/game_profile.ts` 中 `PACKAGE_VERSION` 的 `poe2-v*` 标签；产品版本号只写在这一处），全程零 Python、不发布 PyPI：

1. **前置门禁**：跑通 `check_layout.py`、`lint`、`arch-lint`、`typecheck`、`test` 与全量 Python-free `golden-parity`。
2. **5 平台独立 SEA 矩阵**：在 `windows-x64`、`macos-arm64`、`macos-x64`、`linux-x64`、`linux-arm64` 上由 `apps/cli/scripts/build-sea.mjs` 打包单文件 `pob2` / `pob2.exe` + `assets/ssot/` + `LICENSE` + `ATTRIBUTION.md`（Windows 附 `koffi.node`；macOS 自动执行 `codesign --remove-signature` -> `NODE_SEA` 注入 -> ad-hoc 签名；Linux/macOS 由 `apps/cli/scripts/build-posix-runtime.sh` 编译并随包附带固定版本 LuaJIT `2460b3f` + `luautf8 0.1.6` 至 `runtime/bin/`，同时为每个 POSIX 平台产出一份独立 runtime 压缩包供 `updater` 使用）。每个平台在打包前于自己的 runner 上对刚构建的二进制运行 `pnpm sea-e2e` 黑盒套件（POSIX 平台按打包形态、随包 runtime 在位；用例不启动引擎）。
3. **签名与发布校验**：由纯 Node 脚本 `apps/cli/scripts/release-tools.mjs` 生成 `SHA256SUMS.txt` 并进行 Ed25519 签名（`SHA256SUMS.txt.sig`；发布文件清单以 `apps/cli/release-assets.json` 为唯一真源），正式 `poe2-v*` 发版使用 `--latest` 接管 GitHub `/releases/latest`（draft 与 prerelease 仍保持 `--latest=false`），并通过 `latest-check` 校验 `/releases/latest` 指向 `poe2-v[0-9]*`；客户端更新仍以 `bucket/pob2.json` 为渠道发现真源。发版后自动更新 `bucket/pob2.json`（Scoop），并由 `mirror-gitcode.yml` 同步至官方 GitCode 镜像（`https://gitcode.com/exilemoulei/pob4agents`）。
4. **发版检查注记（Gate 2 上游引擎 Pin 防降级守卫）**：当 `apps/cli/engine-upstream.json` 以 `<base>+dev.<sha>`（如 `0.26.0+dev.3d6df1a6`）锁定上游瘦身引擎归档时，自更新门禁实行**等值即拦**策略——远端 `master` 仍停留在同基础版本 `0.x.y`（如 `0.26.0`）时不会覆盖已安装的 `+dev` pin（防止回退），仅当上游提升至严格更高的 `0.x.y`（如 `0.26.1`）才自动放行。因此每次同步后续上游 `0.x.y` 补丁发版时，必须同步抬升 `engine-upstream.json` 的 pin base 版本并验证 `packages/updater/test/archive_pin_026_guard.test.ts` 通过。

[^1]: `poe2/apps/cli/scripts/build-sea.mjs` 仅在 esbuild 打包配置中声明 `external: ["koffi"]`，CLI 源码本身不直接依赖或导入 `koffi`。
