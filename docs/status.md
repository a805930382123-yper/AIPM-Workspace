# 工程状态

<!-- ENG03 inserted:start -->
## 当前状态摘要

- **WK05 智能问答升级 & WK06 动态知识体系与知识地图（双路独立终验 PASS，2026-12-25，未提交）**：并行互斥施工并完成共享接线。WK05 交付多轮会话持久化（`state/knowledge-conversations/`）与刷新零调用恢复、三模式（`strict_kb`/`kb_first` 默认/`enhanced_research`）与来源分层、跨客户组合范围与收窄历史 fail-closed 隔离、SSRF 逐跳防护、D5 1 步确认回存抽屉；WK06 交付 13→8 业务域+待分类无损映射（`state/wiki-taxonomy.json`）、动态子主题、正反链与共同来源图谱、保 ID 分类移动与 `409`、受限源零泄露及缺口建议区；`app/api.ts` 锁 130 导出。双路独立终验 PASS（16 套回归 110/110、对抗探针 55/55、离线评测 10/10+10/10、双视口 Edge `0px` 溢出，外部调用 0；`WK05-A09` 真实公网单列 `NOT_RUN`）；提交与 `WK07` 待授权。[WK05 卡](handoffs/WK05-20261225-task.md) · [WK05 验收](reports/WK05-20261225-review.md) · [WK06 卡](handoffs/WK06-20261225-task.md) · [WK06 验收](reports/WK06-20261225-review.md)

- **WK04 综合首页与原始资料整合（PASS，2026-12-25，`727fd01`）**：落实 D1-方案 A（默认「今日工作」+ 单一「Wiki资料库」、取消独立 Raw 导航）；交付概览统一四态输入、原始资料三视图、Wiki 百科、地图槽位与管理 4 工具；双独立终验 PASS（27 套 200/200、Edge 159 双视口 14/14 0 溢出）。[路线图](batches/WIKI-V2-ROADMAP-20261223.md) · [卡](handoffs/WK04-20261225-task.md) · [验收](reports/WK04-20261225-review.md)

- **WK03 Wiki 自动生成与持续维护（工程+真实模型双 PASS，`4697747`/`466ec0e`）**：D2 安全网、块级人工保护、冻结提交/撤回、D4 双口径与跨客户隔离；`WK03-TUNE`（135/135、探针 119/119）与 `gpt-6.1-terra` 11 样本复测（22 调用：致命 0、召回 91.7%、聚合/双口径 100%、重写 0%）全达标。[卡](handoffs/WK03-20261224-task.md) · [验收](reports/WK03-20261224-review.md) · [试用](reports/WK03-20261225-trial.md)

- **WK02 自动入库与智能整理（PASS，`11e2d7d`）**：跨入口单点自动流水线、来源笔记、30k+ 长文分段断点、D3 扫描 PDF 10 页熔断与 207 批量轮询；双独立 PASS（131/131、探针 6/6）。[卡](handoffs/WK02-20261224-task.md) · [验收](reports/WK02-20261224-review.md)

- **WK01 原文直接问答（PASS，`4973b21`）**：SQLite v7 物理隔离 Raw 索引与 Opt-In 向量授权（历史外发 0）、fail-closed 隔离、空 Wiki 直答与 UTF-16/PDF/图片回源；双独立 PASS（90/90）。[卡](handoffs/WK01-20261223-task.md) · [验收](reports/WK01-20261223-review.md)

- **PB07 验证结果进入产品决策和 PRD 整体 PASS（2026-12-18）**：修复 `verificationQuotes()` 零匹配吐无关例句（仅保留 `score > 0` 并跳过受限 Raw，保留手工选 Raw 与侧边回源）；新增服务端托管验证决策接口 `POST /api/product-blueprints/:id/verifications/decision`（4 类人工判断、适用范围、3 类决策与理由，严禁 `PUT`/Studio 伪造改删或偷换已回填事实，绝不自动改 `value.confidence`/`pain.kind`/周任务，`app/api.ts` 保持 130 项导出）；以统一 `verificationRestricted()` 将主 Raw、工作事项独有 Raw `B` 与历史 `sourceRawIds` 受限同步传播至事实正文/引文与两份托管决策，队列内先验来源再判只读重放或 `409`；PRD 在原问题旁展示事实与决策（同事实不重复、已结案退出待确认、四态分原因回流），Markdown 兼容非受限旧构想且受限态含 `namesFor` 零泄露，`blueprint_meta` 升 `v3`；返修关闭清空 `links.workItemIds` 后快照漏记 `B` 缺陷（新快照固化 `verificationWorkItemIds`/`workRawIds` 并兜底两类存量旧快照）；验证面板上线 `1440×900` `2×2` 并排工作台（`390×844` 单列）与画布第 5 区联动；定向 88/88（PB07 15/15）、补测 13/13、全量 1,384/1,384、双视口 Edge 全通，真实模型请求 0。[任务卡](handoffs/PB07-20261218-task.md) · [施工报告](reports/PB07-20261218-builder.md) · [独立验收](reports/PB07-20261218-review.md)

- **PERF01 首页轻量读取、隐藏页暂停轮询与慢请求基线对照优化整体 PASS（2026-12-18）**：`GET /api/wiki` 增量支持 `summary=true` 与 `limit=1..100`（零 `body`、前置 `no-store`，保留无参全量契约），首页切为 `?summary=true&limit=4`（10× 下 `2,918 B` ≤ `32 KiB`，零全量拉取），Wiki/Prompt/PromptAI/Raw 全入口同步轻量切换且详情按需拉正文，`app/api.ts` 锁定 130 项导出；抽出 `visibilityPolling` 收口首页 4s 与自动化 7 处 3s 轮询（隐藏 60s 零新请求、中止零误报、恢复单次刷新）；周计划批核验采用单请求去重与 `blueprint_meta` `v2` 双入口版本戳（保留损坏优先与三类错误拒写口径），10× `/api/weekly-plans/current` P95 由 `1,003.11` 降至 `67.78–73.75 ms`（读盘 `2,558 → 68`）、`/api/home/today` 同步提速 ~10×，冷启动无劣化、12/12 跨版本 `digest` 一致；定向 136/136、全量 1,369/1,369、10× 与 CORE02 双视口 Edge 全通，真实模型请求 0。[任务卡](handoffs/PERF01-20261217-task.md) · [施工报告](reports/PERF01-20261218-builder.md) · [独立验收](reports/PERF01-20261218-review.md)

- **SEARCH01 工作区 7 类快搜直达与问答检索独立评测调优整体 PASS（2026-12-15，历史 25 问：未验证）**：顶栏补齐双视口 32px 等高轻权重「搜索」入口与 7 类分类计数、互斥空态、预览返回保词回焦及 7 类直达守卫；`search-summary` 零正文（周仅 `weekKey`）、5 条 `inspect-*` 与 Raw/Wiki 预览补齐前置 `no-store`/`localOrigin`/受限 `403`，修复周计划含受限构想落地页投影零泄露；冻结 20 题独立合成评测集并完成无硬编码通用召回与约束调优（保留 `intl-zh-v3`）；Round 2 双路复验关闭顶栏高度与谓词约束 2 项缺陷，定向 93/93、全量 1,364/1,364、留出 10/10、合成正负各 10/10 且受限泄露 0、补充 5/5、双视口 Edge 全通，真实模型请求 0。[任务卡](handoffs/SEARCH01-20261215-task.md) · [施工报告](reports/SEARCH01-20261215-builder.md) · [独立验收](reports/SEARCH01-20261215-review.md)

- **HOME01 首页今日工作清单、继续上次工作与周计划直达整体 PASS（2026-12-15）**：新增 `GET /api/home/today`（5 源桶权威去重、3 档排序、单源重试与上海跨年时钟）及 `GET /api/home/recent`（7 类受限复核、仅存三字段指针），移除旧重复面板并下移资讯/统计/运行状态，补齐 7 类直达、返回保留筛选、周计划关联跳转与历史周回顾联动；定向 75/75、全量 1,357/1,357、双视口 Edge 首轮 0 缺陷通过，真实模型请求 0。[任务卡](handoffs/HOME01-20261215-task.md) · [施工报告](reports/HOME01-20261215-builder.md) · [独立验收](reports/HOME01-20261215-review.md)

- **FLOW01 核对来源、切页与返回续做整体 PASS（2026-12-14）**：审阅与 Prompt 侧边预览保焦点/滚动及整页离页守卫、产品构想 Studio 按构想/轮次隔离与 v2 历史轮次找回、知识库问答按请求 ID 自动回 `ask` 子页只读恢复进度与历史入口（恢复 0 额外生成请求）；Round 2 关闭 3 项真机缺陷，定向 82/82、4 并发全量 1,347/1,347、双视口 Edge 全通，真实模型请求 0。[任务卡](handoffs/FLOW01-20261214-task.md) · [施工报告](reports/FLOW01-20261214-builder.md) · [独立验收](reports/FLOW01-20261214-review.md)

- **FIX01 独立完整开发副本恢复整体 PASS（2026-12-14）**：标准全克隆基线 `0bc5137`（含 Agent Router V2 与 `GPT-6.3-Astra Medium` 升级），三份受损源码零 NUL 匹配、6,561/6,561 逐字节及重插冷读 0 漂移，首轮 `check` 1,336/1,336、`hygiene` 与双视口 Edge 三页通过；旧目录原位保全，后续路线按批授权推进。[优化路线图](batches/AIPM-OPT-ROADMAP-20261212.md) · [任务卡](handoffs/FIX01-20261212-task.md) · [施工记录](reports/FIX01-20261214-builder.md) · [独立验收](reports/FIX01-20261214-review.md) · [Router 核查](reports/AGENT-ROUTER-20261212-check.md)

- **UX01–UX03 收官 PASS（2026-12-11）**：全站暖石与动效通过，1,336/1,336、三离线 eval、双视口 Edge 达标。[UX01](reports/UX01-20261210-review.md)·[UX02](reports/UX02-20261210-review.md)·[UX03](reports/UX03-20261210-review.md)

- **会议纪要阅读重构整体 PASS**（产品 `bc74721`）：添加、替换、历史抽屉、双尺寸 Edge 与定向 65/65 通过。软删后旧下载返回 404，Raw 独立保留，彻底清空移除原件；删除与清空回归 21/21，全量 1,298/1,298。[重构验收](reports/MEETING-REFACTOR-review.md) · [上一轮多分场验收](reports/MEETING-MULTI-3-review.md)。

- **PB01–PB05 产品构想与周计划系列整体 PASS（2026-11-29～12-01）**：覆盖五区构想骨架（`bd5e1d3`，1,232/1,232）、跨产品个人周计划（`205df5c`，1,251/1,251）、提醒与周报接入（`4148757`，1,265/1,265）、AI 草稿辅助与门店试用（`33a94c9`，1,276/1,276）及假设验证/模板/阶段快照（`44e7c0e`，1,282/1,282），各批双视口 Edge、离线评测与 Windows Node 22/24 CI 均通过。[路线图](batches/PB-ROADMAP-20261128.md) · [PB01](reports/PB01-20261129-review.md) · [PB02](reports/PB02-20261129-review.md) · [PB03](reports/PB03-20261129-review.md) · [PB04](reports/PB04-20261130-review.md) · [PB04 试用](reports/PB04-20261130-trial.md) · [PB05](reports/PB05-20261201-review.md)。

- **FE07 整体 PASS，ENG04 波次 2 前端页面拆分全部收官（2026-11-29）**。AutomationPage 从 955 行缩至 720 行，8 组读取逻辑与原实现等价。定向 41/41、全量 1,225/1,225、三条离线 eval 及双尺寸真实 Edge 验收通过。产品提交 `7e36f48` [Windows Node 22/24 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/46166179238) · [Round 2 签发](reports/FE07-20261129-review.md) · [任务卡](handoffs/FE07-20261129-task.md)。

- **FE06 工作事项页面拆分整体 PASS（2026-11-29）**。入口从 1,333 行缩至 172 行，分析面板源码与基线一致。两份新增测试先在原实现通过；定向 34/34、全量 1,223/1,223、三条离线 eval 和真实 Edge 双尺寸验收通过。产品提交 `ddb2199` [Windows Node 22/24 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/46163352565) · [Round 2 签发](reports/FE06-20261128-review.md) · [任务卡](handoffs/FE06-20261128-task.md)。

- **FE05 Wiki 页面拆分整体 PASS（2026-11-28）**。入口从 2,029 行缩至 223 行，公开接口与五个视图保持兼容。定向 58/58、全量 1,214/1,214、三条离线 eval 和桌面/窄屏真实 Edge 验收通过。产品提交 `2434828` [Windows Node 22/24 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/46159033764) · [Round 2 签发](reports/FE05-20261128-review.md) · [任务卡](handoffs/FE05-20261128-task.md)。

- **FE04 Raw 页面拆分整体 PASS（2026-11-28）**。入口从 2,513 行减至 289 行，保留 3 项公开导出。17 份定向回归 85/85、全量 1,210/1,210、三条离线 eval 和真实 Edge 桌面/窄屏验收通过。产品提交 `96e88ed` [Windows Node 22/24 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/46155209728) · [Round 2 签发](reports/FE04-20261128-review.md) · [任务卡](handoffs/FE04-20261128-task.md)。

- **BE05 整体 PASS，波次 3 后端核心 BE01–BE05 五批全部收官（2026-11-28）。** PDF 清理拆为 7 个无环模块，8 段提示词逐字节一致；定向 78/78、全量 1,205/1,205、三条离线 eval 通过，全仓告警 754 → 750。`d186a7c` [Windows Node 22/24 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/46151190883) · [Round 2 签发](reports/BE05-20261128-review.md) · [任务卡](handoffs/BE05-20261128-task.md)。

- **BE04 PASS**。会议存储拆为 6 个模块，全量 1,187/1,187，`625d8b2` 双版本 CI 通过。[签发与 CI](reports/BE04-20261128-review.md)。

- **BE03 PASS**。知识工作流拆为 7 个模块，全量 1,177/1,177，KB02 两项与基线等价。[签发与 CI](reports/BE03-20261128-review.md)。

- **BE02 整体 PASS（2026-11-28）**。草稿存储与审阅拆为 7 个无环模块，全仓 1,173/1,173。PA01 八项历史失败与基线一致。产品提交 `20f5a78` 的 Windows Node 22/24 CI 通过。[Round 2 独立签发](reports/BE02-20261128-review.md) · [产品 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/46133059890)。

- **LLM-Wiki 3-3 与 Batch 3 整体 PASS（2026-11-28）**。Wiki 列表、分类和首页 Wiki 统计读取可重建索引，沿用当前来源权限；索引失效时回退 Markdown。冻结 25 问的 100 条对照与 3-2 一致，本轮补充 5 问全部通过。全仓 1,163/1,163，产品提交 `f99edfe` 的 Windows Node 22/24 CI 通过。[整批独立验收](reports/3-3-review.md) · [逐题评测](reports/3-3-eval.md) · [产品 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/46128912910)。

- **LLM-Wiki 3-2 PASS（2026-11-28）**。跨模型检查点续跑、草稿人工提示、主备健康与离线操作验收通过，两项回归已关闭。`ceff6cc`，1,156/1,156，CI 通过；[验收](reports/3-2-review.md) · [任务卡](handoffs/LLMWIKI-3-2.md) · [CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/46030737982)。

- **LLM-Wiki 3-1 PASS（2026-11-27）**。主备 Provider、重轻分档与独立 Embedding 接入，分端账本记录尝试。`59261d5`，1,153/1,153。[验收](reports/3-1-review.md) · [任务卡](handoffs/LLMWIKI-3-1.md) · [施工](reports/3-1-builder.md)。

- **LLM-Wiki Batch 2B 整体 PASS（2026-11-27）**。关系反链、一跳检索、普通 Raw 草稿向量查重签收。`098fb5a`，1,151/1,151。[任务卡](handoffs/LLMWIKI-2B-3.md) · [施工](reports/2B-3-builder.md) · [验收](reports/2B-3-review.md)

- **LLM-Wiki 2B-2 / 2B-1 PASS（2026-11-27）**。`dbd7b4d`（1,148/1,148）实现有界一跳邻页检索与关闭开关（[2B-2](reports/2B-2-review.md) · [施工](reports/2B-2-builder.md) · [卡](handoffs/LLMWIKI-2B-2.md)）；`4263606` 实现 Wiki 反链与离线回退，冻结 25 问双路 50 行一致（[2B-1](reports/2B-1-review.md) · [施工](reports/2B-1-builder.md) · [卡](handoffs/LLMWIKI-2B-1.md)）。

- **LLM-Wiki Batch 2A 整体 PASS（2026-11-26）**。2A-3 复核工作台贯通 Raw/提醒/人工处理，冻结 25 问双路 50/50 一致，1,139/1,139（[2A-3](reports/2A-3-review.md) · [施工](reports/2A-3-builder.md) · [卡](handoffs/LLMWIKI-2A-3.md)）；`2A-2`（[验收](reports/2A-2-review.md)）与 `2A-1` 1,136/1,136（[验收](reports/2A-1-review.md) · [施工](reports/2A-1-builder.md) · [卡](handoffs/LLMWIKI-2A-1.md)）均通过。

- **LLM-Wiki Batch 1B 整体 PASS（2026-11-26）**。`74be77d`，阈值 0.42 下真实 Hybrid A/B/C/D 为 7/7、4/5、5/5、3/3，E 误召回 4/5，B1 命中、E2 空，长页 9/9、纯向量引文 20/20，基准与回滚达标。[实测](../evals/reports/batch-1b-final-live.md) · [终验](reports/1B-final-review.md) · 历史：[1B-1](reports/1B-1-review.md) · [1B-2](reports/1B-2-review.md) · [1B-3](reports/1B-3-review.md) · [实测](../evals/reports/batch-1b-real.md) · [0.36](../evals/reports/batch-1b-real-036.md) · [返修](reports/1B-fts-repair-review.md)。

- **RAWOCR05–06 微信图片处理（PASS）**：执行链路（`8f4e7ba`）与筛选精读（`17ab0bc`）通过独立验收，正文图 1–2 精读、推广图 3–6 跳过，原文与六图哈希一致。[卡](handoffs/RAWOCR05-runtime-task.md) · [一轮](reports/RAWOCR05-review.md) · [整单](reports/RAWOCR06-review.md)

- **LLM-Wiki Batch 1A（PASS）**：A/B/C/D 7/7、3/5、5/5、3/3，E 4/5；长页 9/9，千页建库 1,584.05 ms、P95 32.29 ms，1,099/1,099；B1/B4 漏检与 4 负样本留档。[卡](handoffs/LLMWIKI-1A-4.md) · [快照](../evals/reports/batch-1a-baseline.md) · [验收](reports/1A-4-review.md)

- 工作台结项（`aff5b32`，109 项通过，[交付矩阵](delivery-matrix.md) · [复核](reports/CLOSE01-review.md)）。LLM-Wiki Batch 3、FE03、BE01、[BE02](handoffs/BE02-20261128-task.md) 已签收。
- **工程批次结论**：
  - **BE01 PASS**。正式 Wiki 提交拆为 5 个模块，保留事务、锁与恢复语义。`83c4af4` [Windows Node 22/24 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/46039895051) · [独立验收](reports/BE01-20261128-review.md)。
  - **FE03 PASS**。Prompt 与草稿页入口 315/458 行，1,143/1,143。[验收](reports/FE03-review.md) · [卡](handoffs/FE03-task.md)。
  - **FE02 PASS**。Inbox 与会议页拆为 8 模块，定向 44/44。[验收](reports/FE02-20261125-review.md)。
  - **ENG05 PASS**。6 条规则恢复 error，告警 770 → 761。[验收](reports/ENG05-20261124-review.md)。
  - **FE01 PASS**。API 分域、轻路由与异步 Hook 已验收，1,062/1,062。[验收](reports/FE01-20261123-review.md)。
  - **`CLOSE01`（2026-11-23，PASS）**：63 A + 46 R 核对通过，恢复门禁通过（[复核](reports/CLOSE01-review.md)）。
- **维护与业务待办**：[拆分清单](reports/ENG04-20261122-split-plan.md)后续波次待用户决策。`tests/prompt-ai-http.mjs` B08 mock 漂移与 `docs-archive-check` 基线既有 `architecture:8` 10 B 漂移留档；62 页 PDF 草稿待决定入库，正式写入须人工确认。
- **规范与归档索引**：[证据规范](evidence-policy.md) · [2026-10](archive/status-2026-10.md) · [2026-11 初](archive/status-2026-11a.md) · [2026-11 中](archive/status-2026-11b.md)

## 工程整固历史完成摘要（ENG03–FE02，均 PASS）

FE02、ENG05 与 FE01 详见上表。ENG04 拆分计划（`6a5eff6`）和 ENG03 状态归档（`3c9c273`）已通过独立验收。[ENG04](reports/ENG04-20261122-review.md) · [ENG03](reports/ENG03-20261122-review.md)。
<!-- ENG03 inserted:end -->
## ENG02 工作区清理与同步核实完成（PASS，2026-11-22）

按[任务卡](handoffs/ENG02-20261122-task.md)及用户 G3 决策（D1–D10 默认、授权清理失效代理与修复回归）执行。Agent Router 评分 `1/0/1/1 = 3`（A 标准，验收先审计划）：主会话规划协调，施工子 Agent（`c49fa5ca-2510-4577-8823-7c662930a67e`，`Model: inherit`）完成 G2 清点、G4/G5 施工与阻塞 3 返修，独立验收子 Agent（`c1451d75-cd00-4b8a-a5a9-8626802c8dd2`，`Model: inherit`）先审计划并完成 4 轮独立复验。

双层独立结论（见[施工报告](reports/ENG02-20261122-builder.md)、[独立验收报告](reports/ENG02-20261122-review.md)）：
- **本轮施工与返修范围内交付**：全部 **`PASS`**（主交付 `9136910`、阻塞 3 自动化页返回 Tab 与 `uifix01-ui` 回归返修 `ad86f7e`、阻塞 2 远端同步与 CI 核验 `1a7c445`、阻塞 1 经管理员 `chkdsk` 修复磁盘找回 D1 7 文件后工作树归零）。账本 A 541 项守恒闭环（提交 D4/D5 共 2 项、归档 526 项 SHA-256 526/526 匹配、恢复完整 13 项），账本 B 214 个根目录临时目录（4.10 GiB）清零（归档 169 个、删除可再生 45 个）；已删除合入分支 `codex/quickux01-delivery`；新增 `.scratch/` 忽略、`docs/testing.md` 临时数据约定及 `npm run hygiene`（`scripts/workspace-hygiene.ts`）；全部交付文件 ENG02-05 扫描 0 凭据 / 0 本机路径 / ≤1MB。
- **ENG02 批次整体**：**`PASS`**（ENG02-01 ～ ENG02-07 全部 **7 / 7 `PASS`**，0 `FAIL`、0 `BLOCKED`）。移除 `.git/config` 失效代理 `127.0.0.1:58319` 后推送与 `.githooks/post-commit` 自动同步恢复，提交 `ad86f7e` 的[远端 Windows Node 22/24 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/45029169276) 两个作业全部 `success`（含 `typecheck`、`npm test`、3 条 `eval` 与 `build`）；工作树与根目录临时目录均归零，`docs-link-check` 901 文件 0 断链 0 告警。本批停止交付，待用户明确授权后方可开启 [ENG03](handoffs/ENG03-20261122-task.md)。

## 工程整固 ENG02–ENG04 任务卡规划（2026-11-22）

根据只读项目评审的建议 1–4，规划三批不改变产品行为的整固工作：

- [ENG02 工作区清理与同步核实](handoffs/ENG02-20261122-task.md)
- [ENG03 证据存放规范与文档瘦身](handoffs/ENG03-20261122-task.md)
- [ENG04 代码格式化与静态检查基线](handoffs/ENG04-20261122-task.md)

三批暂定都是 3 分 A 标准，按 ENG02 → ENG03 → ENG04 的顺序执行。基线数据、共同约束和启动前待用户决定的 D1–D5 见[路线图](batches/ENG-HYGIENE-ROADMAP-20261122.md)。

这次只写了规划文档：没有派发施工，没有改产品代码，真实模型调用为 0。工作区里原有的未提交和未跟踪改动保持原样。各批需用户逐批明确授权后才启动。

## AUTOUX01–02 自动化 UI 两批重构全部收官（PASS，2026-11-21）

自动化页完成顶部状态横幅、3-Tab 架构与流程可视化（`AUTOUX01`，基线 `d981deb`，定向 35/35）及收件箱 5 阶段漏斗、主从双栏、滑出抽屉与 4 类弹窗统一（`AUTOUX02`，基线 `17e244e`，定向 39/39），均经双尺寸 Edge `158.0.4370.33` 独立验收通过且零后端/安全边界改动。[AUTOUX01 卡](handoffs/AUTOUX01-20261121-task.md) · [施工](reports/AUTOUX01-20261121-builder.md) · [验收](reports/AUTOUX01-20261121-review.md) · [脚本](../tests/acceptance/autoux01-review-browser.mjs) ｜ [AUTOUX02 卡](handoffs/AUTOUX02-20261121-task.md) · [施工](reports/AUTOUX02-20261121-builder.md) · [验收](reports/AUTOUX02-20261121-review.md) · [脚本](../tests/acceptance/autoux02-review-browser.mjs)

## REVIEW01 每周工作回顾草稿与归档（2026-11-21）

首页「周期回顾」可切换实时查询和自动周报。默认每周一上海时间 09:00 汇总上一完整自然周，先存事实快照，按开关选择是否起草 AI 周报。人工备注和已归档周报受版本保护，可导出 Markdown。周报仅存于自动化档案。

GPT-6.2 Sol High 施工，GPT-6.2 Astra Medium 独立验收。一次合成数据真实调用生成七条事实、一条风险，26 个引用均与快照一致；八个正式和业务文件 SHA-256 保持一致。双尺寸 Edge 操作通过。历史恢复测试夹具的阈值指纹已与原链路对齐，修后本地全量 998/998，三链回放分别为 8/8、12/12、4/4。[独立验收报告](reports/REVIEW01-20261121-review.md)

## F04-08 删除后提取返回 404（2026-11-21）

Raw 删除成功后，标准和深度提取均返回 `404 NOT_FOUND`，任务、草稿和模型请求新增均为 0。提取先受理时，删除继续返回 `409 RAW_ACTIVE_WORK`；现存的受限会议来源继续返回 403。GPT-6.2 Sol High 施工，GPT-6.2 Astra Medium 在独立 TEMP 环境复现了旧版 409，并验证了修后两种操作次序。[独立验收报告](reports/F04-08-20261121-review.md)

## WORKAUTO01 工作事项提醒完成（2026-11-21）

工程提交 `5202f86`。后台每小时扫描到期跟进、久未推进和产品事项待分析的新资料。提醒支持已读、延后、自动消解和按事项跳转。Windows 桌面通知默认开启，上海时间 22:00–08:00 免打扰，单轮默认最多三条，超量合并。扫描不会触发模型或改写事项。

GPT-6.2 Sol High 施工，GPT-6.2 Astra Medium 规划与独立验收。修复 PowerShell 5.1 读取 WinRT 设置为空时中断投递的问题。真实 WinRT 受理了测试通知和四项合并通知，同日复扫零重复；双尺寸 Edge 操作、991/991 全量测试及两套回放通过。工程 CI 的 Node 22 首轮触发已知 F04-08 删除/提取竞态，同提交复跑后 Windows Node 22 和 24 均通过。[独立验收报告](reports/WORKAUTO01-20261121-review.md) · [工程 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/44778814872)

