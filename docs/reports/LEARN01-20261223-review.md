# LEARN01 独立验收报告

- **验收日期**：2026-12-23 ～ 2026-12-24
- **批次 ID**：`LEARN01`（延伸已有学习地图，`L1-01` ～ `L1-04`，优化路线图阶段 4 收官）
- **开发副本与基线**：内置 NVMe 稳定副本 `<CLEAN_REPO>`，`main @ 6ab6853a219fe60beadbd29c9daf8b1cd3eb0159`
- **工具版本**：Windows Node `v24.18.0`、Microsoft Edge `159.0.4402.78`
- **产品真实模型与 Embedding 请求**：`0`

## 1. 双层独立验收结论

1. **本轮施工与两轮定向返修交付（`L1-01` ～ `L1-04`）**：**`PASS`**（独立产品与双视口 Edge 验收经 R1 复验双层 **`PASS`**；独立技术、安全与备份恢复验收经 R1/R2 复验彻底关闭全部 P1/P2 缺陷与延迟竞态，双层 **`PASS`**）
2. **`LEARN01` 批次整体结论**：**`PASS`**（无剩余产品、交互、技术、安全或备份恢复阻塞项；全部更改仍保留在未提交工作树，等待用户确认体验与提交/推送授权）

## 2. 跨平台协作与独立角色记录

| 阶段 / 角色 | 平台与实测模型 | Orca Task / Dispatch | 结论与说明 |
|---|---|---|---|
| 方案审查（产品，2 轮） | 独立 Antigravity（`gemini-4-neon` / `high`，新会话） | `task_ce75a244ea26` / `ctx_6b76a3f7c5e0` → `task_5fdce69e2822` / `ctx_a3655eed2254` | 首轮拦截侧栏窄宽与 `390×844` 330px 硬裁切、第 4 步误吞「缺货率」、撤权清屏与续读语义消歧，二轮 **`PASS`** |
| 方案审查（技术与安全，3 轮） | 独立 Codex（`gpt-6.3-astra` / `medium`，`admitted`，新会话） | `task_01d2fbe0adc3` / `ctx_170965d1c3b6` → `task_c7abecfdbd84` / `ctx_f7c1ef141a9d` → `task_7208039952c6` / `ctx_c4214fd464d0` | 冻结 7 字段白名单投影、`'restricted'`/`'missing'` 同返 `403` 防探测、混合依赖 `500`、5000 上限与 `RecoveryRegistry` 显式文件名校验、三条真实撤权错误码广播路径，三轮 **`PASS`** |
| L2 常规施工与 R1/R2 定向返修 | 独立 Antigravity（`gemini-helium` / `high`，新会话） | `task_dbc04faa7e1f` / `ctx_10f7fa931a7a` → `task_bd7d3a7e62ad` / `ctx_5e70d76fcf9a` → `task_987839c93133` / `ctx_e74b7c789e5b` | 完成 `L1-01` ～ `L1-04` 全部 23 个代码/测试文件、生产构建与 R1/R2 定向返修，终版全量测试 **1,433 / 1,433** 通过 |
| 独立产品与双视口 Edge 验收（首轮 → R1 复验） | 独立 Antigravity（`gemini-4-neon` / `high`，新会话） | `task_064b407897de` / `ctx_3ff0e140bdfa` → `task_446b3e07409a` / `ctx_123f34d8de61` | 首轮拦截已选同页丢失 `last-read`、缺口保存新 Wiki 未刷新路径卡片及隐藏 `#wiki-view-raw-to-wiki` 未同步 Raw 权限标记；R1 复验双层 **`PASS`** |
| 独立技术、安全与备份验收（首轮 → R1 → R2 终核） | 独立 Codex（`gpt-6.3-astra` / `medium`，`admitted`，新会话） | `task_ddd74d5ea6da` / `ctx_5d449f529b31` → `task_ab1809d14840` / `ctx_23e1be7ee734` → `task_dd8ce5b55370` / `ctx_84f976a1d319` | 首轮确认后端 HTTP 防探测与新旧 v1 备份恢复全通并拦截 `wiki:refresh`/`refreshReviewPage` 吞撤权错误及同页续读；R1 关闭全部原缺陷并拦截 2 项延迟竞态（`schema` 与 `refreshRaws` 耦合、延迟详情在切新建后误写 `last-read`）；R2 终核双层 **`PASS`** |

## 3. 范围边界、关键返修与红线确认

- **文件范围与指纹**：本批交付共 23 个代码与测试文件（7 新增 + 16 修改），附定稿任务卡 [LEARN01-20261223-task.md](../handoffs/LEARN01-20261223-task.md)（SHA-256 `6C74F34A...`）、脱敏施工报告 [LEARN01-20261223-builder.md](LEARN01-20261223-builder.md)（SHA-256 `EE6F0B57...`）及最新生产构建 `dist/index.html`（SHA-256 `0DB71E65...`）。23/23 文件指纹经独立核验逐一吻合，报告零本机绝对路径、零凭据。工作树另有非本批触碰的既有协作规则文档改动（`AGENTS.md`、`.agents/skills/orca-agent-router/`、`docs/{agent-quickstart,coordination,github-sync}.md`），全流程未触碰、未混入本批代码。
- **`L1-01` 路径单归属、白名单投影与独立持久化**：
  - `services/wiki/learning-map.ts` 固定 4 步单归属路径（`channel → store → sellthrough-metric → stockout-case`），第 4 步先判显式标签 `'缺货案例'` 或 `(type !== 'metric' && 命中缺货词/英文词边界)`，确保 `type='metric'` 的「缺货率」保留在第 3 步并支持「口径对比」，第 3 步动销/售罄/周转指标置顶；
  - 对外 `LearningMapItem` 严格 7 字段白名单投影（无 `body`/`sources`/`aliases`/`tags` 泄露）；
  - 进度独立原子落盘至 `state/learning-map/progress.json`（上限 5000 条写前自检拒写 `400 LEARNING_MAP_LIMIT_EXCEEDED` 且无隐藏计数泄露；损坏保留原字节并 fail-closed 返 `500`；`services/storage/recovery.ts` 显式锁定 `id === 'progress' && isLearningProgressRecord(v)` 拦截 `other.json`）；全程只读 `WikiStore`，`knowledge/wiki/*.md` SHA-256 严格 `0` 变动。
- **`L1-02` 服务端守卫接口与防探测闭环**：
  - 独立前缀 `/api/wiki-learning-map`，边界中间件挂于 `express.json({ limit: '3mb', strict: true })` 之前，全部响应（含 `400/403/409/413/415/500`）均带 `Cache-Control: no-store`；
  - 两 `PUT` 在单实例串行队列内严格按冻结顺序执行：`'restricted'`（直接及递归派生）与 `'missing'` 统一返 `403 SOURCE_RESTRICTED`（同状态码、同错误码、同中性文案且不泄露 `revision`），混合受限+缺损依赖热缓存下 fail-closed 返 `500 LEARNING_MAP_SOURCE_UNAVAILABLE`，任一拒写均保持进度文件逐字节不变；
  - `app/api.ts` 未被修改，精确锁定 **130** 项运行时导出；`app/api/learning-map.ts` 仅 `import type` 引入外部类型并纳入 `tests/fe01-api-barrel.test.ts`；`scripts/backup_workspace.ts` 保持 v1 格式不变。
- **`L1-03` / `L1-04` 全宽路径体验、口径对比续读与 R1/R2 返修闭环**：
  - `section.panel.wiki-learning-path` 全宽置于 `.wiki-workspace` 正上方（桌面 4 列横排、窄屏单列堆叠、默认折叠、单步超 3 篇折叠），同步解除 `app/wiki.css` 窄屏 `.wiki-list-panel` `max-height: 330px` 硬裁切，双视口横向溢出全程 `0 px`；
  - 「口径对比」顶部工具栏下方衔接条刷新权威 `stockoutTarget` 切回阅读第 4 步案例并在详情成功后持久化 `lastRead`；「继续学习」按 `resumeTarget.reason` 清晰区分 3 类文案；
  - **R1 返修闭合**：`wiki:refresh` / `refreshReviewPage` / `save()` 回读按真实三码（`403 MEETING_SOURCE_RESTRICTED` / `404` / `409 KNOWLEDGE_SOURCE_MISSING`）广播 `workspace-source-revoked` 全屏清屏；`detailLoadSeq` + `openWiki(..., { forceReload: true })` 修复已选同页点击丢 `last-read` 与切 Tab 误补发；新建/编辑/删除/审核联动 `learning.refresh()` 即时消除缺口滞留；撤权同步清空并代际重拉 `raws`，隐藏 `#wiki-view-raw-to-wiki` 实时标示 `· 本机专用`。
  - **R2 返修闭合**：`/api/wiki/schema` 脱离 `refreshRaws()` 独立加载（首屏 Raw 挂起遇撤权不再丢弃 `schema`）；`startCreate` / `startEdit` 立即中止在途详情并清空待写 `lastRead`，`openedId` 与 `pendingLastRead` 受 `!workspace.form` 守卫（延迟详情释放不再误写 `last-read`）；`refreshReviewPage` 与 `save()` 回读补齐 `AbortController` 信号中止。

## 4. 独立实测命令与证据摘要

所有测试、对抗探针与真实 Microsoft Edge 双视口验收均在隔离 `os.tmpdir()`、不存在的 `FMCG_LLM_CONFIG_FILE`、清空 `FMCG_LLM_*`/`EMBEDDING_*`、阻断非回环外网条件下执行，测毕关闭子进程并彻底清理临时目录。

| 验证项 | 实际命令 / 方式 | 独立实测结果 |
|---|---|---|
| 只读静态与仓库门禁（终版复验） | `npx tsc --noEmit --incremental false`、`format:check`、`lint`、`guard`、`hygiene`、`node --import tsx scripts/docs-link-check.ts`、`git --no-optional-locks diff --check` | 全部退出 `0`：`lint` 0 错误（755 存量警告，本批及 R1/R2 改动文件新增 `0`）、`guard` 0 违规（6,626 文件）、`hygiene` 0 残留、`docs-link-check` 0 断链（1,098 文件） |
| 9 份定向技术与 UI 回归（Codex R2 终核） | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/learn01-learning-map-ui.test.tsx tests/learn01-learning-map.test.ts tests/fe01-api-barrel.test.ts tests/fe05-wiki-split.test.tsx tests/fmcg01-metric-compare-ui.test.tsx tests/wiki-selection.test.tsx tests/uifix01-ui.test.tsx tests/uifix04-ui.test.tsx tests/perf01-polling-ui.test.tsx` | 退出 `0`，**50 / 50 PASS**（0 fail / 0 skip；含首页 `/api/wiki-learning-map` 零请求显式断言） |
| 7 份前端 UI 回归（Antigravity R1 复验） | 同上 7 份前端 UI 测试套件 | 退出 `0`，**40 / 40 PASS**（0 fail / 0 skip，15.20s） |
| 全量测试（R2 终版施工自测） | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/*.test.ts tests/*.test.tsx` | 退出 `0`，**1,433 / 1,433 PASS**（0 fail / 0 cancelled / 0 skip / 0 todo，443.15s） |
| 独立生产 HTTP 防探测与新旧 v1 备份恢复探针（Codex） | 隔离 `server/index.ts --production` 随机端口实测：跨源 `403` / 缺令牌 `403` / `415` / 非法 JSON `400` / 超 `3mb` `413` / 未知字段 `400` / `409 details` / 全程 `no-store`；热缓存直接+递归受限与缺失等价 `403` 无 `revision`；混合缺损 `500`；损坏 `progress.json` `500` 保字节与 `other.json` `RecoveryRegistry` `shape`；新旧 v1 备份恢复至不存在目录及已存在空目录共 4 次生产启动 | 全部 **PASS**：`GET` 零哨兵，拒写磁盘字节不变，5 份 Wiki SHA-256 零变动，4 次备份恢复生产启动 0 告警、新 v1 `progress.json` 逐字节一致且 `resumeTarget` 吻合，真实模型请求 `0` |
| 独立 JSDOM 撤权与延迟竞态探针（Codex R1/R2） | `wiki:refresh` 与 `refreshReviewPage` 6 组三码撤权、预开同页连续三次 `last-read`、首屏 Raw 挂起遇 `wiki:refresh` `403` 保 `schema` 建页、延迟详情切入新建释放响应 `last-read` 零误写 | 全部 **PASS**：6/6 广播清屏、同页 `GET +3 / PUT +3`、2/2 延迟竞态探针完全闭合 |
| 真实 Microsoft Edge 双视口端到端验收（Antigravity） | 隔离生产 `dist/`，Edge `159.0.4402.78`，`1440×900` & `390×844` 全流程（首页零请求、4 列/单列、缺货率留第 3 步、超 3 篇折叠、缺口新建即时刷新、口径对比衔接、同页 `last-read` 与切 Tab 零补发、3 类续读文案、`390×844` 第 4 步/分类芯片/原列表可达可点、11 份 Wiki SHA-256 零变动、同窗撤权可见及隐藏 `WikiMetricCompare` / `#wiki-view-raw-to-wiki` 同步清零/标示本机专用） | **PASS**：全阶段横向溢出 `0 px`，正常路径 `pageErrors / consoleErrors / httpErrors / externalRequests` 均为 `[]`，派生 Wiki 哨兵 `0`，真实模型请求 `0` |
| 基线回归 `scripts/core02-edge.mjs`（最终 R2 `dist/`） | `node --import tsx scripts/core02-edge.mjs`（Codex 独立复跑最终 R2 `dist/`） | **PASS**：Edge `159.0.4402.78` 双视口均 `firstLoadJsBytes: 474315`、`sections: 1`、`drawer: true`、`m04: true`、四类错误 `[]`、真实模型请求 `0` |

## 5. 只读零写入与交付状态

- **验收零写入**：独立产品与技术两路终验前后，`git --no-optional-locks status --short`（31 项）、`dist/index.html` SHA-256（`0DB71E65B0663DDA3AE51749C32FE2E31C48C7A7CFE1173A3317E5C38699B0E4`）及 `tsconfig.tsbuildinfo` SHA-256（`F9B8FBE96F068FE498477ECE425316FD2E8ED5225F3E972D6FC03428B33A72E7`）均严格零变动；全部隔离进程与系统临时目录已清零。
- **遗留缺陷**：无。
- **交付状态**：用户已在 Orca 内置浏览器隔离生产预览环境下完成本地体验确认并明确授权更新 `docs/status.md`、仅暂存 `LEARN01` 授权范围提交并推送至 `origin/main`（工作树中非本批的既有协作规则文档改动已隔离保留未提交）。
