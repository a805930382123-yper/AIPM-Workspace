# Wiki 资料库 V2.0｜专项工程路线图（审查修订版）

- **制定日期**：2026-12-23
- **目标分支**：`a805930382123-yper/知识库方案调整与修改`
- **代码基线**：`5307c82eee3093d96d2fe6c1661f07c08ba06ac7`（PB07）；已核对缓存 `origin/main` 增量 `b4d1385`（FMCG01 指标口径对比）
- **协作机制**：2026-12-23 新版 **Agent Router V2**（Orca + Antigravity + Codex 双平台多角色协作，常规施工采用 Antigravity `Gemini Helium High`，不再启用 Hermes；Codex 原 Astra 职责统一采用 `GPT-6.3-Astra Medium`）
- **方案基线与独立审查记录**：
  - 原产品方案：`Wiki资料库-V2.0-产品方案与施工计划.md`（2026-12-21）
  - Antigravity 独立产品审查（`dispatchId: ctx_bab1191d17c6`，`gemini-4-neon` / `high`）：有条件通过
  - Codex 独立技术审查（`dispatchId: ctx_4da29c12411a`，`gpt-6.3-astra` / `medium`）：需修订后通过
- **当前授权状态**：2026-12-25 **Wiki 资料库 V2.0 全七批已全部完成并双路独立终验 PASS**：`WK01`（`4973b21`）、`WK02`（`11e2d7d`）、`WK03 + WK03-TUNE`（`4697747`/`466ec0e`，真实模型试用 PASS）、`WK04`（`727fd01`）、`WK05 + WK06`（`e87353d`，含 [WK05 真实模型与公网抽测](../reports/WK05-20261225-trial.md) PASS）均已提交推送；收官批次 **`WK07`（存量兼容、集成与交付，见 [WK07 终验](../reports/WK07-20261225-review.md) 与 [使用说明](../wiki-v2-guide.md)）已双路独立终验 PASS（未提交）**，最终提交推送及后续合入主线待用户明确授权。

---

## 一、专项整体定级与八维评估（Agent Router V2）

| 批次 | 优先级 | 核定级别 | 八维简评（明确度/复杂度/依赖/数据接口/架构/回归/定位/资源） | 主施工角色 | 独立审查配置 |
|---|---|---|---|---|---|
| **专项整体** | P0 | **L4** | 中/高/高/高/高/高/高/已验证可用 | Antigravity 主协调 + Codex 核心 + `Gemini Helium High` 常规子任务 | Antigravity 独立产品 + Codex `gpt-6.3-astra/medium` 技术 |
| **WK01 原文直接问答** | P0 | **L4**（由原 L3 上调） | 中/高/高/高/高/高/高/可用 | Codex（检索+问答核心）+ `Gemini Helium High`（独立前端引文与状态提示） | 双独立审查 |
| **WK02 自动入库与智能整理** | P0 | **L3** | 中/高/高/高/中/高/高/可用 | Codex（触发/长文分段/状态拆解）+ `Gemini Helium High`（导入与进度 UI） | 双独立审查 |
| **WK03 Wiki 自动生成与持续维护** | P0 | **L4** | 中/高/高/高/高/高/高/可用 | Codex（专用写入通道/事务/人工保护/AI 维护）+ `Gemini Helium High`（待办/动态呈现） | 双独立审查 + 第一轮真实小样本试用 |
| **WK04 综合首页与原始资料整合** | P0 | **L3** | 高/中/高/中/中/高/中/可用 | Codex（路由与入口集成）+ `Gemini Helium High`（概览/原始资料/管理视图组件） | 双独立审查 |
| **WK05 智能问答升级** | P1 | **L4**（由原 L3 上调） | 中/高/高/高/高/高/高/可用 | Codex（会话/跨客户隔离/三模式/联网安全/回存）+ `Gemini Helium High`（会话面板 UI） | 双独立审查 |
| **WK06 动态知识体系与知识地图** | P1 | **L3** | 高/中/高/中/中/中/中/可用 | Codex（分类映射/反链权限/缺口分析）+ `Gemini Helium High`（目录与地图独立组件） | 双独立审查 |
| **WK07 存量兼容、集成与交付** | P0 | **L3** | 高/中/高/高/中/高/高/可用 | Codex（旧库升级/备份恢复/回归联调） | 双独立终验 + 综合业务试用 |

> **级别上调依据**：WK01 涉及 SQLite v6→v7 索引表隔离演进、历史 Raw 零自动外发 Embedding 强门禁、受限来源 fail-closed 全链路复核及问答核心链路重构；WK05 涉及多轮上下文跨客户防泄露、三模式边界、公开联网 SSRF 防护与回存维护闭环，均达到 L4 复杂度。

---

## 二、审查后必须纳入的实质性方案修订（开工前冻结）

### 1. 架构与安全硬修订（来自 Codex 技术审查 P0/P1）
1. **WK01 历史 Raw 零自动外发强隔离（P0）**：
   - `search-index.sqlite` 升至 `schema_version = 7`；新增独立 `raw_chunks`、`raw_chunks_fts` 及独立 Raw 向量缓存/统计，**严禁**将 Raw 写入现有 `chunks`/`pages` 或进入现有 `EmbeddingBackfill` 队列。
   - Raw 默认仅建本地 FTS5 索引；Raw 向量外发许可单独持久化，绑定来源版本（`bodySha256`）与供应商标识，发送锁内重验、写回比对版本、撤权清缓存；索引重建、备份恢复、切换模型均不得自动产生外发许可。
2. **受限来源全链路 Fail-Closed 隔离（P0）**：
   - 全链路禁用 `isMeetingRestricted`（其对畸形 `origin` 返回 `false`），统一改用 `assertRawNotMeeting` 拒绝缺失、畸形与 `meeting_local_only` 记录。
   - 派生 Wiki 递归校验统一复用 `assertWikiSourcesAllowed` 且**禁用 `allowMissing`**；在索引入口、召回排名前、模型发送前、历史/预览/回存及 WK06 反链计数全节点复核。
   - 混合客户页无法证明段落归属时退回已授权 Raw；旧 Wiki 不得以当前 Raw SHA 补签旧派生事实。
3. **WK03 正式 Wiki 自动写入最小豁免与人工保护（P0，须获用户明确授权后启用）**：
   - 严禁全局解除 `assertFormalWriteAllowed()`、清空 `AsyncLocalStorage` 自动化上下文或允许 HTTP 请求自报自动模式。
   - 仅通过服务端内部专用 Wiki 写入口消费限定目标（仅合规新导入资料触发的 Wiki 主题维护）与动作的显式授权；Prompt、产品构想、验证决策、周任务在存储层继续硬拦截不可达。
   - `commit-service` / `commit-freeze` / `commit-executor` 新增显式 `authorizationMode`（禁止以缺失 digest 冒充自动），冻结策略版本、根版本、目标 revision/正文摘要、变更与 `operationId`，执行与恢复锁内逐项复核。
   - **人工内容保护**：仅更新系统登记的稳定块 ID 且上次生成摘要匹配的 Markdown 区块；锚点丢失、重复、被人工改写或旧页无基线时一律保留原文并暂缓该项。
4. **定位、状态、长文、会话与备份补齐（P1）**：
   - WK01 使用 JS 原生 UTF-16 半开区间；PDF 按页切块、空页无定位、`hasEditedPdfBody`（含资讯 PDF 基线特例）修订后取消页链；图片独立 `mediaId/textSha256` 坐标；Raw 修订/删除/媒体变化立即失效索引并防异步旧结果复活。
   - WK02 统一 Raw 保存后登记并由单一启动点触发（复用 `PIPE01` 启动与恢复，按 Raw 版本+媒体+模式+策略幂等）；突破 `jobs.ts` / `knowledge-deep.ts` 30,000 字符硬上限（分段指纹、段内转全局坐标、覆盖/缺口记录、仅重试失败段）；`raw/state.ts` 与 `home/actions.ts` 将索引/笔记/维护状态分列。
   - WK05 持久化至 `state/knowledge-conversations`；缩范围时整轮重验问题/回答/摘要与来源；公开联网搜索复用 `url-import.ts` DNS 与逐跳 SSRF 校验并限时限量。
   - WK07 同步扩展 `services/storage/recovery.ts` 覆盖范围/笔记/会话/授权/维护日志校验，恢复后仅本地重建索引（零外发）。

### 2. 产品与体验硬修订（来自 Antigravity 产品审查 P0/P1）
1. **首页与主导航定位（P0，WK04 前待用户拍板 D1）**：保留 HOME01「今日工作」全部能力，合并原「知识库 + Raw」为单一主导航「Wiki资料库」（内部默认页统一命名「Wiki资料库」），由用户选定启动默认页。
2. **自动写入安全网（P1，WK03 前待用户拍板 D2）**：配套「首次启用说明 + 三档可切换处理模式（全自动 / 仅索引与笔记 / 仅本地归档）+ 最近自动变更明细与单次撤回」。
3. **FMCG01 口径对比协同（P1，WK03 前待用户拍板 D4）**：保留指标详情页一键「口径对比」与 Wiki 百科工具栏入口；WK03 自动维护 `metric` 指标页时输出符合 `metric-compare.ts` 可解析结构。
4. **统一输入框意图消歧（P1）**：拖入附件为空时主按钮「导入资料」、含问题时「导入并提问」；粘贴纯 URL 默认「导入为资料 / 导入并提问」；长文本粘贴或提问夹带 URL 默认「提问（不入库）」，旁侧提供显式存为资料操作。
5. **跨模块衔接（P1）**：`Alt+N` 快速记一条接入自动处理链；每日资讯自动抓取仅留收件箱、人工入库后才触发一次处理；显式 `rawId`/`wikiId` 路由优先级高于 `wikiQuestionResumeKey`；快搜 7 类与最近访问同步术语并保兼容路由。
6. **三模式问答与保存防污染（P1，WK05 前待用户拍板 D5）**：知识库优先强视觉分区+零命中提示条；增强研究公开搜索词脱敏并展示读取轨迹；保存为知识保留 1 步轻量确认抽屉，不将外部网页或模型通用补充冒充内部来源。
7. **13 类 `category` → 8 大业务目录 + 5 类 Scope 映射（P1）**：`company_business`/`customer` 自动补标对应 Scope，保留旧 `category` ID 兼容；导入提供 1 键可选范围，修改 Raw 范围同步联动更新索引及单源派生 Wiki 范围。
8. **大页数扫描 PDF 熔断（P1，WK02 前待用户拍板 D3）**：文字层 PDF 全自动；扫描 PDF 默认自动识别前 10 页（可配置），超额页保留原件按需触发。
9. **WK03 试用量化门禁（P1）**：扩样至 `S01、S02～04、S05～06、S08～09、S10、S14`；致命项全 0 + 关键事实召回 ≥85%、主题聚合 100%、双口径并列 100%、需人工重写/删除页 ≤15%，并明确不达标降级预案。

---

## 三、五项共享数据契约（每项交付成功 / 空 / 失败样例）

| 契约 | 必需字段（含审查补齐项） | 首次冻结 → 使用方 |
|---|---|---|
| 1. 资料处理状态 `RawPipelineStatus` | `rawId`、`bodySha256`、`bodyRevision`、`contractVersion`、`indexStatus`（本地 FTS/可选向量分列）、`noteStatus`、`wikiMaintenanceStatus`、`failedStage`、`availableActions`（含单独重试动作） | WK01/WK02 → WK04、WK07 |
| 2. 适用范围 `KnowledgeScope` | `scopeType`（`industry`/`company`/`customer_project`/`personal`/`unclassified`）、`entityRef`（客户/项目 ID 或名称）、`confirmed`、`sourceBasis`、`filterSemantics`（交/并集及未知归属规则）；权限判定完全由服务端执行 | WK01 → WK03、WK05、WK06 |
| 3. 检索命中结果 `UnifiedRetrievalHit` | `sourceKind`（`raw`/`raw_media`/`note`/`wiki`）、`recordId`、`chunkId`、`quote`/`rawText`、UTF-16 `startOffset`/`endOffset`、`pageNumber?`、`rootRawIds`、`rootBodySha256Map`、`scope`、`hitSource`（`fts`/`vector`/`both`/`relation`）、`score` | WK01 → WK03、WK05 |
| 4. 维护结果 `WikiMaintenanceOutcome` | `operationId`、`authorizationMode`（`manual_confirm`/`auto_approved`）、`policyVersion`、`action`（`create`/`update`/`link`/`noop`/`deferred`）、`targetWikiId?`、`targetRevision?`、`blockIds?`、`conflictReason?`、`sourceRawIds`、`summary`、`rollbackAvailable` | WK02/WK03 → WK04、WK06 |
| 5. 对话记录 `KnowledgeConversation` | `conversationId`、`turns[]`（`turnId`、`requestId`、`mode`、`scopeSnapshot`、`permissionVerifiedAt`、`question`、`answerId`、`citationRefs`、`externalSearchTrace?`、`status`） | WK05 → WK04、WK07 |

---

## 四、依赖拓扑、可并行任务与文件归属

```text
WK01 (L4 原文直接问答)
  └─▶ WK02 (L3 自动入库与智能整理)
        └─▶ WK03 (L4 Wiki自动维护 + 第一轮真实小样本试用)
              ├─▶ WK04 (L3 综合首页与原始资料整合) ──┐
              ├─▶ WK05 (L4 智能问答升级) ─────────────┼─▶ 联调 ─▶ WK07 (L3 存量兼容与总验)
              └─▶ WK06 (L3 动态知识体系与知识地图) ───┘
```

### 跨批次与批内文件独占归属

| 角色 / 施工线 | 平台与型号 | 独占写入范围 | 并行协同边界 |
|---|---|---|---|
| **主 Agent / 指定集成人** | Antigravity 主协调（或指定 Codex 集成人） | `app/App.tsx`、`app/api.ts`（锁 130 导出）、`app/router/`、`server/index.ts`、`docs/batches/`、`docs/handoffs/`、`docs/status.md`、`tests/fe01-api-barrel.test.ts` | 其他线交付独立模块、类型与接线说明，集成人统一装配 |
| **检索与索引线** | Codex | `services/search/`、`services/raw/store.ts`（索引钩子） | WK01 独占 SQLite v7 与双路检索；先冻结契约样例供问答/UI 并行 |
| **问答核心线** | Codex | `services/llm/knowledge-answers.ts`、`server/knowledge-api.ts`、`services/wiki/question-input.ts`、`app/api/llm.ts`、WK05 会话与联网模块 | WK01/WK05 独占问答后端，联网模块独立解耦 |
| **自动化与长文线** | Codex | `services/llm/jobs.ts`、`services/llm/knowledge-deep.ts`、`services/llm/checkpoints.ts`、`services/automation/pipeline/`、`services/raw/state.ts`、`server/raw-import.ts` | WK02 单点拥有任务启动权，不触碰正式 Wiki 写事务 |
| **Wiki 维护与事务线** | Codex | `services/wiki/commit-*.ts`、`services/wiki/maintenance.ts`、`services/wiki/human-review.ts`、`services/wiki/template-fields.ts`、`services/llm/knowledge-maintenance.ts`、`services/automation/context.ts` | WK03 候选生成与专用写入通道严格分离，由单人集成事务与恢复 |
| **常规前端与 UI 组件线** | Antigravity `Gemini Helium High`（`--agent antigravity --model gemini-helium --effort high`） | WK01: `RawDetail` 索引状态提示 + `WikiQuestionPanel` 原文引用预览；WK02: 导入进度/重试组件；WK04: 概览/原始资料/管理子组件；WK05: 会话面板 UI；WK06: 目录/地图独立组件 | 仅操作各自组件与样式，不并发改写 `App.tsx`/`WikiPage.tsx`/`WikiOverview.tsx`/`app/api.ts` |

---

## 五、与主线（`b4d1385` FMCG01 及后续批次）冲突治理策略

1. **高冲突文件**（`app/pages/WikiPage.tsx`、`WikiOverview.tsx`、`WikiDetail.tsx`、`wikiShared.ts`、`InspectorDrawer.tsx`、`app/wiki.css`、`services/wiki/template-fields.ts`、`render.ts`、`services/llm/knowledge-planning.ts`、`checkpoints.ts`）：
   - WK01 不触碰 `WikiPage.tsx`/`WikiOverview.tsx`/`template-fields.ts`（仅在 `WikiQuestionPanel` 与 `RawDetail` 做增量兼容）；
   - WK03/WK04 施工前与用户确认是否先合入 `origin/main` 的 `b4d1385`（FMCG01），或在专项分支按 `b4d1385` 契约预留 `metric-compare` 槽位与 `aiTemplateSections` 白名单。
2. **中/低冲突文件**（`metric-compare.ts`、`WikiMetricCompare.tsx`、`fe01-api-barrel.test.ts`、`docs/status.md`）：保持新增 API 放在领域文件（如 `app/api/wiki.ts`）不改动 `app/api.ts` 精确 130 导出数；历史文档原样保留。
3. **主线 `INSIGHT01` / `LEARN01` 预期交叉**：`INSIGHT01` 共用授权回源但保持人工事项关联独立；`LEARN01` 复用知识地图组件槽位且学习进度独立存储。

---

## 六、真实模型调用与预算原则

- WK01～WK07 开发与常规回归一律使用隔离 `os.tmpdir()` `aipm-*` 数据根 + 不存在的 `FMCG_LLM_CONFIG_FILE` + 清除继承凭据 + 本地回环替身（真实 LLM/Embedding/联网请求数 **= 0**）。
- 真实模型/Embedding/联网调用仅在用户另行明确授权的节点（如 WK03 第一轮小样本试用、WK05 增强研究真实验证、WK07 终验）按项目既有预算账本执行，本专项不扩大或重置授权。
