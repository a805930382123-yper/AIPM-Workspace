# SEARCH01 独立验收报告

- **验收日期**：2026-12-15
- **批次 ID**：`SEARCH01`（工作区 7 类快搜直达、受限零泄露与问答检索独立评测调优：`S1-01`、`S1-02`）
- **开发副本与基线**：内置 NVMe 稳定副本 `<CLEAN_REPO>`，`main @ d186962f70ec717323fce68e18d0c4ffdf08a118`
- **工具版本**：Windows Node `v24.18.0`、Microsoft Edge `159.0.4402.55`
- **产品真实模型与 Embedding 请求**：`0`

## 1. 三层独立验收结论

1. **`S1-01` 工作区 7 类快搜直达与受限零泄露**：**`PASS`**（Round 1 发现顶栏快搜按钮未覆盖 `.secondary-button` 的 `min-height: 38px` 导致与 32px「快速记一条」错位且视觉权重偏重，返修后 Round 2 双路复验全部关闭并 `PASS`）
2. **`S1-02` 问答检索独立评测与通用召回调优**：**`PASS`**（Round 1 技术验收发现 `fts-retriever.ts` 通用谓词约束漏判「周」单位、「不需要」否定与无逗号条件句，返修补齐通用规则与 SQLite 回归后 Round 2 双路复验全部 `PASS`）
3. **`SEARCH01` 批次整体结论**：**`PASS`**（独立 Antigravity 产品复验 **`PASS`** + 独立 Codex `GPT-6.3-Astra Medium` 技术复验 **`PASS`**）
4. **历史 25 问**：**未验证**（显式单列。当前干净开发副本不存在获准且哈希相符的 95 页 Wiki + 9 份 Raw 外部历史语料快照；严禁读取本机正式 `workspace/`，也未以合成评测集代签）

## 2. 跨平台协作与独立角色记录

| 阶段 / 角色 | 平台与实测模型 | Orca Task / Dispatch | 结论与说明 |
|---|---|---|---|
| 方案审查（产品） | 独立 Antigravity（新会话） | `ctx_147cbd36248e` | `PASS_WITH_NOTES`（交互细化全部合入定稿） |
| 方案审查（技术） | 独立 Codex（`gpt-6.3-astra` / `medium`，`admitted`） | `ctx_14dcd8c2ed8e` → `ctx_b8c3aff249c0` → `ctx_b24a0e7bdc30` | `PASS_WITH_NOTES`（技术防雷与红线全部合入定稿） |
| 施工主 Agent（首轮 + 返修） | Codex（`gpt-6.2-sol` / `high`，`admitted`） | `task_35e4ff3023c2` / `ctx_4c45163b74ec` → `task_ae2578671a05` / `ctx_836176dc27a4` | 完成 `S1-01`、`S1-02` 及 Round 1 两项缺陷定向返修、刷新 `dist/` 与 51 项指纹 |
| 独立产品验收（Round 1 → Round 2） | 独立 Antigravity（新会话） | `task_2af151019a29` / `ctx_718c651e0c0f` → `task_e83cf0f5a5ba` / `ctx_ac9a6ee1e750` | Round 1 `S1-01 FAIL`（顶栏 38px 错位）/ `S1-02 PASS`；Round 2 三层全 **`PASS`**（历史 25 问未验证） |
| 独立技术验收（Round 1 → Round 2） | 独立 Codex（`gpt-6.3-astra` / `medium`，`admitted`，新会话） | `task_0d6b51304aab` / `ctx_8e29d4aca475` → `task_43e88d5fb9cf` / `ctx_3bb259a211a2` | Round 1 `S1-01 FAIL`（澄清本机原生管理页边界）/ `S1-02 FAIL`（通用谓词约束缺口）；Round 2 三层全 **`PASS`**（历史 25 问未验证） |

## 3. 范围边界、指纹核验与红线确认

- **文件范围与指纹**：工作树共 16 改 + 10 增（含 `.gitignore`/`.prettierignore` 最小例外 `!/services/workspace/`、任务卡 [SEARCH01-20261215-task.md](../handoffs/SEARCH01-20261215-task.md) SHA-256 `e038f786...`、脱敏施工报告 [SEARCH01-20261215-builder.md](SEARCH01-20261215-builder.md) SHA-256 `00ac8edb...`）。51/51 项交付指纹（含 `dist/index.html` `43915b3f...`、`app/styles.css` `2313f1c0...`、`services/search/fts-retriever.ts` `861620cf...`、`tests/search-runtime.test.ts` `303959f4...` 及两份冻结评测夹具 `evals/fixtures/core02-heldout.json` `d87ac5d4...`、`evals/cases/qa-retrieval/synthetic-v1.json` `1f29910f...`）双路独立核验全部一致，施工报告 0 本机绝对路径、0 用户名、0 凭据。
- **`S1-01` 安全与契约核验**：
  - `GET /api/workspace/search-summary` 仅返回 `{ kind, id, title }`（周标题仅 `weekKey`，零正文）；5 条 `inspect-*` 路由与 Raw/Wiki 预览前置 `Cache-Control: no-store` 与 `localOrigin` 校验，4 类受限/缺链返 `403`，周预览跨 `records` 聚合过滤后空周返 `200`；
  - 周计划落地页（`/sources`、`/current`、`/:weekKey` 及写后返回）在工作区含受限构想或工作事项时投影前过滤、零泄露且返回 `200`，同时保留 `productBlueprints.weeklySummaries()` 既有契约与写入损坏拦截；
  - `RawPage`、`MeetingPage`、`PromptLibraryPage` 保留本机自有记录原生管理页入口（符合既有 M04/B07 契约与新版任务卡第 1 节界定）；
  - `app/api.ts` 保持精确 130 项运行时导出，`app/api/search.ts` 纳入 `tests/fe01-api-barrel.test.ts` 校验。
- **`S1-02` 算法边界核验**：共享分词与 `TOKENIZER_VERSION = 'intl-zh-v3'` 未改动，检索逻辑与同义词表零题词硬编码；Round 2 独立 SQLite 探针复测「每3周保养一次」「不需要保养吗」「如果断电…（无逗号条件）」三类负例均零召回，逐项补齐同义维护证据后均首块命中目标页。

## 4. 独立实测命令与证据摘要

所有测试、评测与真实浏览器验收均在 `os.tmpdir()` 隔离 `FMCG_DATA_DIR`、不存在的 `FMCG_LLM_CONFIG_FILE`、清除 `FMCG_LLM_*`/`EMBEDDING_*`、阻断外网下执行，测毕关闭进程并清理临时目录。

| 验证项 | 实际命令 / 方式 | 独立实测结果 |
|---|---|---|
| 定向回归（17 文件） | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4`（3 份 `search01` 新增测试 + 14 份重点回归） | 退出 `0`，**93 / 93 PASS**（0 fail / 0 skipped） |
| 全量测试 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 --test-reporter=dot tests/*.test.ts tests/*.test.tsx` | 退出 `0`，**1,364 / 1,364 PASS**（Round 1 全量 + Round 2 定向 93/93 复验） |
| 离线评测（三套） | `node --import tsx scripts/eval-core02-heldout.ts` / `eval-wiki-batch-3.ts` / `eval-search01-qa.ts` | 留出集 **10/10**（首条候选命中或无候选口径）；补充集 **5/5**；20 题冻结合成集正例 **10/10**（首块 UTF-16 逐字引文）、负例 **10/10**（`FN=[]`、`FP=[]`、`insufficient`、`attempts=0`、`citations=[]`、mock `complete/stream=0`）、`N09/N10` 预命中溯源拦截 **2/2** 且受限泄露 **0**，外部请求 **0** |
| 静态、构建与卫生门禁 | `npm.cmd run typecheck`、`format:check`、`lint`、`guard`、`hygiene`、`docs-link-check.ts`、`git diff --check`、隔离 `build` | 全部退出 `0`：`lint` 0 错误（755 既有告警）、`guard` 0 违规、`hygiene` 0 残留、`docs-link-check` 0 断链 |
| 真实 Edge 双视口（产品 + 技术双路） | 隔离生产 `dist/` + 阻断外网，Edge `159.0.4402.55` 实测 `1440×900` 与 `390×844` + `scripts/core02-edge.mjs` | **PASS**：两视口 `.topbar-search-btn` 与 `.topbar-capture-btn` 同为 `32px` 等高对齐，快搜轻视觉权重且悬停/焦点轮廓清晰；390px 隐藏 `<kbd>`、`.local-badge` 收紧为 `13×13` 圆点；文档/顶栏/面包屑/抽屉零横向溢出；全部 + 7 类过滤计数、空态重置、7/7 预览返回保词回焦与直达、预览期间 `aipm.recentTargets` 不变、直达后更新、6 类受限对象及周任务零泄露、Prompt/Studio 脏编辑与忙碌守卫、`core02-edge.mjs` 双视口均通过；`pageErrors: []`、`consoleErrors: []`、`httpErrors: []`、`externalRequests: []`、真实模型请求 `0` |

## 5. 遗留缺陷与签收状态

- **遗留缺陷**：无（Round 1 两项缺陷已于 Round 2 全部关闭并双路复验通过；历史 25 问按规范单列未验证）。
- **交付状态**：用户已在内置浏览器亲手体验确认满意并明确授权提交推送，随 `SEARCH01` 产品提交同步更新 `docs/status.md` 并推送至 `origin/main`。
