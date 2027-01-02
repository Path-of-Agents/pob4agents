// SPDX-License-Identifier: GPL-3.0-only
import type { McpServer } from "@modelcontextprotocol/server";
import { GAME_ID } from "@pob4agents/core";
import { z } from "zod";
import { formatToolError, formatToolSuccess } from "../security.js";
import { MCP_LANG_DESCRIPTION, MCP_LANG_SCHEMA } from "../term_glossary.js";
import { registerDualTrackTool, wrapGeminiCompatibleInputSchema } from "./schema_compat.js";
import type { McpToolContext } from "./types.js";

export const MCP_GUIDE_TOPICS = ["core", "audit", "craft", "trade", "mechanics"] as const;
export type McpGuideTopic = (typeof MCP_GUIDE_TOPICS)[number];

/**
 * Concise MCP-wide anti-hallucination and workflow instructions (~1.6 KB UTF-8).
 * Delivered via MCP `instructions` during `initialize` / `server/discover`.
 */
export const MCP_SERVER_INSTRUCTIONS = [
  "PoE2 1.0 Headless PoB2 MCP Rules (mandatory across all tools):",
  "1. Tool Truth Only: Report DPS, EHP, resists, Spirit, passives, skills, and item mods ONLY from tool outputs; never guess.",
  "2. Verbatim Guard: Never fabricate unseen gem, quality, ascendancy, keystone, or unique text. Separate `inherentQualityStats`, `gemlingAltQualityStats` (`Advanced Thaumaturgy`, `active=true`), and `externalQualitySources`. Verify via `poe2_inspect_build`/`poe2_ground` (batch `queries` for multi-term); if `enginePatch` lags the asked patch, stop after 1-2 misses and mark `[PoB2未模拟]`.",
  "3. Red-Text Two-Stage Gate: When `redTextGate.required=true` or `coreSuspects` is non-empty, STOP before optimization/commit. Show source, verbatim `lines`, and `nativeConfigHints` and wait for explicit confirmation. NEVER auto-fill `red_text_ack`, guess `custom_mods`, or expose raw `gateKey` to novices. Use returned `vetCard` for third-party build first-screen vetting.",
  "4. Non-Destructive Trials: `poe2_what_if` defaults to `commit=false`; pass `commit=true` ONLY when saving is requested. Use `poe2_inspect_build(view='sets')` and `poe2_what_if(action='switch_set')` for multi-set builds.",
  "5. Chinese-First & PoE2 1.0 Rules: Reply in Chinese for Chinese prompts using official CN terms (`termGlossary`/translate truth; never paraphrase EN proper nouns or mix TW terms). Follow PoE2 1.0 (native TreeData/1_0, 10 classes/27 ascendancies, 3 weapon sets, Spirit, 6 Charms, 50% quality cap, 63 jewel sockets/-30% radius, Poison 4s, no Volatility/Scouring/Alteration/Homogenising/Recombinator); never assume PoE1. Call `poe2_get_guide` for details.",
  "6. Cookbook Submission: Call `poe2_submit_cookbook` ONLY when PoB2 miscalculates/omits a verified mechanic AND the player approved the shown draft; never fabricate `game_patch` or `repro_steps`.",
].join("\n");

/**
 * Compact inline reminder (~590 bytes UTF-8) injected into `poe2_import_build`
 * and `poe2_diagnose_build` payloads for web clients that ignore server `instructions`.
 */
export const MCP_COMPACT_AGENT_RULES = [
  "1.以工具真值为准，禁编升华/基石/品质/暗金（分inherentQualityStats、古灵gemlingAltQualityStats查active=true、externalQualitySources）；多词用poe2_ground(queries)，enginePatch落后1-2查无果标[PoB2未模拟]；2.redTextGate.required=true列coreSuspects停机，禁自填red_text_ack/custom_mods及向新手透原始gateKey；第三方车优先读vetCard；3.what_if默认commit=false；4.中文按PoE2 1.0口径禁套PoE1，详规调poe2_get_guide。",
  "5.国服专名以termGlossary/translate官译真源为准，禁意译英文专名或混用台服术语，无官译保留英文。",
].join("\n");

const GUIDE_CORE = [
  "# PoE2 MCP 核心防幻觉与工作流总纲",
  "",
  "## 核心铁律",
  "1. **仅以工具返回真值为准**：严禁凭记忆猜测 DPS、EHP、抗性、精魂、技能倍率、天赋或装备词缀。",
  "2. **未见原文绝不编造与版本落差止损**：技能宝石固有品质（`inherentQualityStats`）、古灵使徒异质品质（`gemlingAltQualityStats`，仅升华大点 `Advanced Thaumaturgy` 解锁，必须核对 `active === true`）、升华大点（`ascendancyNotables`）、基石（`keystones`）与暗金词条必须来自 `poe2_inspect_build` 或 `poe2_ground` 的实查原文；务必区分技能固有品质、古灵异质品质与升华/天赋外部品质来源（`externalQualitySources`）。多词查证优先单次调用 `poe2_ground({ queries: [...] })`（最多 10 词自动去重合并）。单概念核实 2 次仍无建模标 `[PoB2未模拟]`；若工具返回 `activeEnginePatch` / `enginePatch` 低于玩家提问版本（如 `0.5` 问 `1.0` 新升华/技能/暗金/机制），新版本专属内容跨主题合计查 1–2 次无果即停手标 `[PoB2未模拟]`，改用玩家提供的 PN/截图推演，禁换近义词空转。",
  "3. **红字两段停机确认闸门**：当 `redTextGate.required=true` 或 `coreSuspects` 非空时，先完整列出红字来源、`lines` 原文与 `nativeConfigHints`（提示 PoB2 已有原生配置开关可优先勾选），停机等待用户确认后再做优化或提交；严禁自填 `red_text_ack`、猜测 `custom_mods` 或向用户/新手暴露原始 `gateKey`。",
  "4. **变更默认非破坏性试算**：`poe2_what_if` 默认 `commit=false` 试算对比，仅在明确需要落盘保存时传 `commit=true`；切套前先用 `poe2_inspect_build(view='sets')` 查看，再用 `poe2_what_if(action='switch_set')` 试算。",
  "5. **中文汇报与 PoE2 1.0 边界**：中文提问默认全中文作答，遵循 PoE2 1.0（6 章战役、10 职业/27 升华、3 武器套、原生 `TreeData/1_0`、macOS 独立与 Steam 支持）官方口径，严禁套用 PoE1；若 PoB2 引擎尚未建模某项 1.0 机制或宿主机运行于旧版引擎，须如实标注 `[PoB2未模拟]`。",
  "",
  "## 标准调用顺序",
  "- 验车/自检首屏短卡：第三方车或首屏速检优先直读 `poe2_import_build` / `poe2_diagnose_build` 返回的零模型确定性短卡 `vetCard`（支持四态诚实语义：未知/缺槽/省略/确认为零），无需先展开全量装备与技能。",
  "- 导入：`poe2_import_build` -> 获取 `build_id`、缺失核心槽位告警、基础摘要与首屏短卡 `vetCard`。",
  "- 体检：`poe2_diagnose_build` -> 获取精简后的摘要、三段切片（条件依赖 vs 场景差）、红字 `coreSuspects`/`nativeConfigHints`、首屏短卡 `vetCard` 与高优先级 `findings`；向用户/新手提问时绝不暴露原始 `gateKey` 或 `red_text_ack` 内部参数。",
  "- 细查：`poe2_inspect_build`（`tree`/`skills`/`items`/`sets`/`config`/`notes`/`uniques`/`item_ablate`）与 `poe2_ground`（多词优先 `queries: [...]` 单次批量查询）。",
  "- 试算与导出：`poe2_what_if`（`equip`/`tree`/`skill`/`config`/`switch_set`）-> 明确确认后 `commit=true` -> `poe2_export_build`（支持 `share='poe2db'` 生成在线分享链接）。",
  "- 专题细则：`poe2_get_guide(topic='audit'|'craft'|'trade'|'mechanics')`。",
].join("\n");

const GUIDE_AUDIT = [
  "# PoE2 MCP 体检、红字闸门与原文核验规范",
  "",
  "1. **缺失核心槽位先止损**：导入后若 `missingCoreSlots` 非空，先向用户指出缺失槽位并确认导入来源是否完整。",
  "2. **读懂精简诊断载荷**：`poe2_diagnose_build` 为适配 24 KB 响应预算做了优先级投影，优先保留 `summary`、`redTextGate`、`audit.unsupportedMods.coreSuspects`（含 `lines` 与 `nativeConfigHints`）与高优先级 `findings`；在极限响应预算下 `findings` 可能被裁剪甚至清空，调用方务必检查 `findingsOmitted` 与 `projection`（含 `droppedSections`）元数据。需要全量装备、天赋、技能或备注时，按视图调用 `poe2_inspect_build`。",
  "3. **红字两段停机确认**：",
  "   - 当 `redTextGate.required=true` 时，禁止直接执行 `commit=true` 落盘、换装、做装或市集推荐。",
  "   - 逐条展示 `coreSuspects` 的来源名称、`lines` 原文与影响方向；若附带 `nativeConfigHints`，优先提示用户 PoB2 已有对应原生配置变量可勾选；向用户提问时绝不暴露原始 `gateKey` 或 `red_text_ack` 内部参数。",
  "   - 仅在用户明确回复确认后，才可传对应的 `red_text_ack` 或按用户指令调整配置。",
  "4. **升华、基石与技能品质防串台**：",
  "   - 调用 `poe2_inspect_build(view='tree')` 读取 `ascendancyNotables`、`keystones` 与 `specs` 原文。",
  "   - 调用 `poe2_inspect_build(view='skills')` 读取 `activeSkillDetails`：分别核对 `inherentQualityStats`（技能自身常规固有品质）、`gemlingAltQualityStats`（古灵使徒 `Advanced Thaumaturgy` 专属异质品质，仅当 `active === true` 时生效，`active === false` 时 `totalAtGemQuality === 0`）与 `externalQualitySources`（升华/天赋外部品质来源）；注意 `totalAtGemQuality` 严格对应宝石自身品质，若存在外部品质加成则会额外提供 `effectiveQuality` 与 `totalAtEffectiveQuality`，切勿把古灵异质品质或外部品质加值误说成技能固有品质。",
  "5. **多套配置与版本核验**：调用 `poe2_inspect_build(view='sets')` 查看 `itemSets`/`skillSets`/`specs`/`configSets`，用 `poe2_what_if(action='switch_set', commit=false)` 试算切套前后变化；同时核对 `versionStamp`（`gamePatch`/`treeVersion`/`reviewStatus`）确认已加载原生 `TreeData/1_0`（63 珠宝槽 / 半径 -30% / 3 武器套），若宿主机为旧版引擎则注明版本落差。",
].join("\n");

const GUIDE_CRAFT = [
  "# PoE2 1.0 MCP 做装与装备分析规范",
  "",
  "1. **PoE2 1.0 做装硬边界**：",
  "   - 词缀阶位以 `T1` 为最高；物品本体品质硬上限提升至 `50%`（仅限物品自身品质，不含升华等外部品质），`Essence of the Breach` 以分裂词缀赋予 `+20%` 最大品质上限。",
  "   - `Fracturing Orb` 须稀有物品至少具备 `4` 条可分裂词缀，`Desecrated`（渎灵）词缀明确不可分裂；单件最多 1 条 `Crafted` 词缀（分裂仍占槽），`Desecrated` 独立最多 1 条。",
  "   - 已移除重铸石（Scouring）、改造石（Alteration）、同化预兆（Homogenising Omens）、合成器（Recombinator）及 4 种 Ritual 混沌预兆；重铸台改名 `Forgemaster's Bench`。",
  "   - 溶剂（`Chilling`/`Blazing`/`Crackling`/`Void Flux`）仅转化 1 条随机词缀；`Celestial Alloy` 在战斗武器给 5–8% 局部暴率，`Swift Alloy` 移除腰带每秒药剂充能；法杖/魔杖/法器 `+法术等级` 降级并后缀改前缀（Staff `+4/+5`、Wand `+3/+4`、Focus `+1`），且增伤前缀改 `more`；战斗武器改局部暴率（T1 57–66%），手套去暴伤加暴率；盾牌细分 `Tower Shields`/`Crest Shields`/`Targes`（圆盾改招架）+ `Bucklers`；`Fox Idol` 胸甲不再激活自身 Bonded（导入器保留旧文本向后兼容）。`1.0` 游戏数据已解包，做装工具在当前已核验权重快照上叠加 1.0 合法性规则提示。",
  "2. **工具调用边界**：",
  "   - 查现穿装备原文与词缀拆分：`poe2_craft_and_item(mode='item_inspect', ...)` 或 `poe2_inspect_build(view='items', slot=...)`。",
  "   - 查基底词缀池与权重：`mode='craft_inspect'`；查单步概率：`mode='craft_odds'`；求最优步骤与期望成本：`mode='craft_plan_v2'`。",
  "   - 涂灌/符文实测收益排行：`mode='instill_rank'` / `mode='rune_rank'`（红字闸门未确认前勿直接给最终推荐）。",
  "3. **结论止步原则**：`craft_plan_v2` 给出清晰路线与边界披露后即可直接作答，不必重复反查底层词缀权重表。",
].join("\n");

const GUIDE_TRADE = [
  "# PoE2 1.0 MCP 市集、石板与异界图正则规范",
  "",
  "1. **仅限一口价（securable）**：`poe2_trade_and_regex(mode='trade_link')` 强制锁定 `securable` 即时直购，禁止密语交易或绕过锁定状态。",
  "2. **凭据零接触**：严禁在任何参数中传递 `POESESSID`、Cookie 或鉴权头；服务端会自动拦截 `POE2-COOKIE-REJECTED`。",
  "3. **实时快照禁复用**：严禁将市集挂单/估价结果落盘 `.md`/笔记并在后续轮次或跨时段复用；用户再次要求查市集、比价或换装推荐时必须重新实时查询，不得读取旧文件或前文历史冒充当前市集状态。",
  "4. **参数与模式**：",
  "   - `mode='trade_link'`：支持 `realm`（`intl`/`tw`/`cn`）、`league`（如 `Conquerors of Wraeclast`）、`budget`（正数或正数字字符串）、`currency` 与 `max_level`，并至少提供 `item_text`/`base`/`name`/`slot` 之一。",
  "   - `mode='tablet_plan'`：石板策略规划（支持 `strategy`、`realm`、`budget` 档位 `'starter'|'mid'|'endgame'`、弹性 `slots` 1..6、`waystone_mods`、`unique_name`）。",
  "   - `mode='tablet_regex'`：石板筛选正则（仅支持 `strategy`、`realm`、`preset`、`max_chars`，不要传 `budget`）。",
  "   - `mode='waystone_regex'`：异界图洗图避坑正则，先按构筑机制确认需规避词缀。",
  "5. **1.0 终局与异界口径**：`Conquerors of Wraeclast` 含 Standard/HC/SSF/Private（HC 死亡转标准征服者）；核心异界树重建为满配 75 点（仅来自据点带图标地图或任务目标）；巅峰首领天赋点 `6 -> 3`（先祖秘藏不变）；5 种首领碎片掉率不再吃石板的引路石数量词缀；6 张地图死亡即失败不可重复；引路石弹窗显示目标区怪物等级；指挥官可派兵消耗引路石扫荡异界。",
].join("\n");

const GUIDE_MECHANICS = [
  "# PoE2 1.0 机制边界（严禁套用 PoE1 经验）",
  "",
  "1. **职业、精魂与技能辅助**：",
  "   - PoE2 1.0 为 10 职业 / 27 升华（含 `The Duelist`[`The Knight`/`The Master at Arms`，解锁第 3 武器套]、`The Shadow`[`The Assassin`/`The Infiltrator`]；PoB2 `v0.27.0` 原生支持 `TreeData/1_0`）。",
  "   - 独立精魂池（`SpiritUnreserved` 已扣减保留精魂，当 `SpiritUnreserved < 0` 即精魂超支、无法正常启用全部保留技能），核对精魂缺口先检查多武器组（Weapon Set 1/2/3）、重复技能组与 9 种精魂灵体重做。",
  "   - 常规辅助宝石可跨技能组复用（同组同族限 1）；全构筑唯一仅适用于血脉辅助（Lineage Support）与全局保留类辅助；1.0 触发辅助同时支持攻击与法术，非击中攻击（Hollow Form/投掷陷阱）不可连击中类辅助。",
  "2. **防御、珠宝与伤害转化**：",
  "   - 护甲在元素抗性之前参与减伤（按 `poe2_ground` 机制卡核实），伤害转化采用两步最终转化规则；混沌伤对 ES 造成 2 倍伤害，流血与中毒无视 ES。",
  "   - 偏转（Deflection）、50% 基础格挡上限、盾牌三细分（Tower/Crest/Targes 改招架 + Bucklers）、护符上限增至 **6 栏**（腰带 +1–2、武器 `Rune of Liberation` +1）、多武器组天赋（基础 2 套，决斗者 `Master at Arms` 解锁第 3 套，`allocMode` 0/1/2/3）；天赋树 63 珠宝槽移出主干道且所有范围珠宝半径 **-30%**；Witch Hunter `Sorcery Ward` 上限降为 `5,000`。",
  "3. **1.0 核心战斗、品质与触发边界**：",
  "   - Poison 基础 **4s**（新 `Necrotic Poison` 不占上限）、新 `Decay` 减益、`Opening Blows`（`65/80/90/95%` 血量门槛）、Bleeding `30%`/8s、Ignite `5s`、Arcane Surge `8s`、Exposure `-30%`、**`Volatility` 全面移除**、Critical Weakness `+1%` 总暴率/8s/10 层、Withered `5%` DoT 易伤、Corrupted Blood 半血翻倍重做、Armour Break/Sunder `25%`/15s、Impale `20` 层（施加不可提取/中毒引爆）、能量球上限 `+2->+1`、双手 `1.3x`/`-9%`。",
  "   - 技能具体品质效果以 `poe2_inspect_build(view='skills')` 返回的 `inherentQualityStats`（常规固有）与 `gemlingAltQualityStats`（古灵 `Advanced Thaumaturgy` 专属，须核对 `active === true`）原文为准；武器/护甲品质为本地 1% MORE，切勿把升华异质品质混为技能固有品质；无 PoE1 0.033s CoC 档位（改用元能量 Meta Energy），遇不确定机制先调 `poe2_ground`（多词用 `queries: [...]` 一次查清），若 `activeEnginePatch` / `enginePatch` 低于提问版本且跨主题 1–2 次无果即标 `[PoB2未模拟]`，改用玩家 PN/截图推演。",
].join("\n");

const GUIDE_CONTENT_MAP: ReadonlyMap<McpGuideTopic, string> = new Map([
  ["core", GUIDE_CORE],
  ["audit", GUIDE_AUDIT],
  ["craft", GUIDE_CRAFT],
  ["trade", GUIDE_TRADE],
  ["mechanics", GUIDE_MECHANICS],
]);

interface GuideResourceDescriptor {
  readonly topic: McpGuideTopic;
  readonly name: string;
  readonly uri: string;
  readonly title: string;
  readonly description: string;
}

export const POE2_MCP_GUIDE_RESOURCES: readonly GuideResourceDescriptor[] = [
  {
    topic: "core",
    name: "pob2-guide-core",
    uri: "pob2://guide/core",
    title: "PoE2 MCP Core Anti-Hallucination Guide",
    description: "Core anti-hallucination rules, red-text gate, and standard MCP tool workflow.",
  },
  {
    topic: "audit",
    name: "pob2-guide-audit",
    uri: "pob2://guide/audit",
    title: "PoE2 MCP Audit & Red-Text Gate Guide",
    description:
      "Red-text two-stage confirmation gate, compact diagnose projection, and verbatim inspect workflow.",
  },
  {
    topic: "craft",
    name: "pob2-guide-craft",
    uri: "pob2://guide/craft",
    title: "PoE2 1.0 MCP Crafting Guide",
    description: "PoE2 1.0 crafting boundaries and CraftSolver v2 / item inspection rules.",
  },
  {
    topic: "trade",
    name: "pob2-guide-trade",
    uri: "pob2://guide/trade",
    title: "PoE2 1.0 MCP Trade & Regex Guide",
    description:
      "Securable-only PoE2 1.0 Trade2 links, Conquerors Atlas, tablet planning, and waystone regex rules.",
  },
  {
    topic: "mechanics",
    name: "pob2-guide-mechanics",
    uri: "pob2://guide/mechanics",
    title: "PoE2 1.0 vs PoE1 Mechanics Boundaries",
    description:
      "Key PoE2 1.0 mechanics differences (native TreeData/1_0) to prevent PoE1 assumptions.",
  },
] as const;

export function getMcpGuideContent(topic: McpGuideTopic = "core"): string {
  return GUIDE_CONTENT_MAP.get(topic) ?? GUIDE_CORE;
}

const GET_GUIDE_SCHEMA = z
  .object({
    topic: z
      .enum(MCP_GUIDE_TOPICS)
      .optional()
      .describe(
        "Guide topic: 'core' (default overview & anti-hallucination rules), 'audit' (red-text gate & diagnose/inspect), 'craft' (PoE2 crafting rules), 'trade' (securable Trade2 & regex), or 'mechanics' (PoE2 vs PoE1 boundaries).",
      ),
    lang: MCP_LANG_SCHEMA.optional().describe(MCP_LANG_DESCRIPTION),
  })
  .strict();

export function registerGuideToolAndResources(server: McpServer, ctx: McpToolContext): void {
  const { config } = ctx.services;

  registerDualTrackTool(
    server,
    "poe2_get_guide",
    {
      title: "Get PoE2 1.0 MCP Rules & Guide",
      description:
        "Read PoE2 1.0 MCP anti-hallucination rules and topic guides ('core' default, 'audit', 'craft', 'trade', 'mechanics'; aligned with PoB2 native TreeData/1_0). Zero-engine read-only reference for clients that do not read MCP resources or instructions.",
      inputSchema: wrapGeminiCompatibleInputSchema(GET_GUIDE_SCHEMA),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      maxResponseBytes: config.maxResponseBytes,
    },
    async ({ topic, lang }) => {
      try {
        const resolvedTopic: McpGuideTopic = topic ?? "core";
        const guide = getMcpGuideContent(resolvedTopic);
        return formatToolSuccess(
          {
            ok: true,
            game: GAME_ID,
            topic: resolvedTopic,
            availableTopics: [...MCP_GUIDE_TOPICS],
            guide,
            bytes: Buffer.byteLength(guide, "utf8"),
          },
          config.maxResponseBytes,
          { lang, assetsDir: config.assetsDir, skipGlossary: true },
        );
      } catch (err) {
        return formatToolError(err, config.maxResponseBytes);
      }
    },
  );

  for (const res of POE2_MCP_GUIDE_RESOURCES) {
    server.registerResource(
      res.name,
      res.uri,
      {
        title: res.title,
        description: res.description,
        mimeType: "text/markdown",
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: getMcpGuideContent(res.topic),
          },
        ],
      }),
    );
  }
}
