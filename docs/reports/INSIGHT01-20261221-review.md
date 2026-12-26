# INSIGHT01 独立验收报告

- **验收日期**：2026-12-21
- **批次 ID**：`INSIGHT01`（支持跨事项发现共性需求：`I1-01`～`I1-04`）
- **开发副本与基线**：内置 NVMe 稳定副本 `<CLEAN_REPO>`，`main @ b4d1385600e2df077e266b5210402c36ecedcb19`
- **工具版本**：Windows Node `v24.18.0`、Microsoft Edge `159.0.4402.72`
- **产品真实模型与 Embedding 请求**：`0`

## 1. 双层独立验收结论

1. **本轮施工与两轮返修交付（`I1-01`～`I1-04`）**：**`PASS`**（独立技术验收经两轮定向返修彻底关闭普通工作事项出口撤权泄露、`.ops/` 终态日志超限启动失败及缓存提醒两处 P1 漏口后，第 3 轮复验双层 **`PASS`**；独立产品与体验验收终版双视口全链路 **`PASS`**）
2. **`INSIGHT01` 批次整体结论**：**`PASS`**（无剩余产品、交互、技术或安全阻塞项，待用户确认体验及提交/推送授权）

## 2. 跨平台协作与独立角色记录

| 阶段 / 角色 | 平台与实测模型 | Orca Task / Dispatch | 结论与说明 |
|---|---|---|---|
| 方案审查（产品） | 独立 Antigravity（新会话） | `task_e1cb40f9ce91` / `ctx_56ea1bf054bd` | `PASS_WITH_NOTES`（4 项回看保态、可见构想筛选与 PB07 间接 Raw 贯通、边界态、窄屏排版建议合入定稿） |
| 方案审查（技术，5 轮） | 独立 Codex（`gpt-6.3-astra` / `medium`，`admitted`） | `task_8b7b3dbd78ba` / `ctx_864c1d8a4327` → `ctx_5f599347f736` → `ctx_19fda291a9c6` → `ctx_5e95642b49ca` → `task_b5ded7d4802f` / `ctx_0bf6930e09c8` | 拦截不确定血缘封闭、成员历史血缘、`.staging/` 零孤儿发布、收尾预期摘要三态判据、`workDisplay`/`analysis-runs` 独立出口守卫，第 5 轮 **`PASS_WITH_NOTES`** 放行 |
| L3 施工与两轮定向返修 | Codex（`gpt-6.2-sol` / `high`，`admitted`） | `task_ba5b459b283c` / `ctx_55c8215ae5e5` → `task_2cba23855c7f` / `ctx_ff4e392f70fb` → `task_6f3c9a7d6d9a` / `ctx_67fa2bf2e4be` | 完成 `I1-01`～`I1-04`、生产构建及 R1/R2 全部 4 处 P1 返修与生产 HTTP 回归 |
| 独立技术与安全验收（首轮 → 二轮 → 三轮复验） | 独立 Codex（`gpt-6.3-astra` / `medium`，`admitted`，新会话） | `task_957fcd06e22d` / `ctx_8714012533bd` → `task_5997566abb15` / `ctx_dc87e56bda70` → `task_13452fe4e804` / `ctx_bf64ef3c8b1d` | 首轮拦截普通工作事项出口撤权泄露与 `.ops/` 10,001 条终态日志启动失败；二轮确认日志 PASS 并拦截缓存提醒删除/损坏泄露及撤权写态；三轮双层全 **`PASS`** |
| 独立产品与体验验收（终版） | 独立 Antigravity（`gemini-4-neon` / `high`，新会话） | `task_72d1a924bd43` / `ctx_254cbe87d31a` | 终版双层全 **`PASS`**（前置旧尝试 `ctx_229a5a4e4ea7` / `ctx_660fd5e47e7b` 因接口区域 400 中止停用；终版完成 UI 回归与真实 Edge 双视口全链路实测） |

## 3. 范围边界、关键返修与红线确认

- **文件范围与指纹**：工作树共 26 改 + 12 增（含定稿任务卡 [INSIGHT01-20261221-task.md](../handoffs/INSIGHT01-20261221-task.md) SHA-256 `7db7d5c3...`、脱敏施工报告 [INSIGHT01-20261221-builder.md](INSIGHT01-20261221-builder.md) SHA-256 `c84c4a70...`、`dist/index.html` `a6e5b79d...` 共 39 个构建文件）。施工报告表内 37 项指纹经两路独立核验逐字节 37/37 全符，报告 0 凭据、0 本机绝对路径。
- **`I1-01` 零费用本地聚合与去重非 CRM 红线**：`services/work-items/insights-logic.ts` 严格基于人工勾选的可见工作事项与获授权 Raw 生成纯本地建议分组（零模型调用）；直接 Raw 与间接 Raw 分离存储，同一 Raw 关联多条事项并同时直选时严格计 `1`，不可变历史守卫血缘不计入 `uniqueRawCount`；客户名称仅作筛选与原样展示（重名/别名不合并、缺客户标「未填写客户」），绝不计算客户覆盖数、不引入 CRM。
- **`I1-02` 主题存储、多文件可恢复提交与安全路由**：
  - 独立落盘 `work-items/insights/<uuid>.json`（兼容单层工作事项扫描与递归备份往返），全状态 `blueprintLinks` 逐条校验 `visibility.blueprint` 与 `visibility.work`，单源区分 `visible` / `confirmed_missing` / `restricted_closed` / `read_error`（真实读错单计 `readErrorCount` 绝不进 `hiddenBatchToken` 批删）；
  - 固定锁序 `WorkInsightStore.queue → ProductBlueprintStore.queue → WorkItemStore.queue`，读写与 `reconcile()` 同临界区，采用实际写盘 UTF-8 字节预期 SHA-256 与通用收尾三态判据、`.staging/` 暂存零孤儿发布；R1 返修将待恢复日志分离至 `.ops/pending/`、终态按操作 ID 写入 `.ops/` 并按单文件 O(1) 幂等查询，独立实测 `10,001` 条合法终态日志 + `2` 条待恢复日志备份往返逐字节一致、生产服务正常启动并完成对账与第 `10,001` 条 HTTP 重放（坏 `pending` 仍安全拒启 `INSIGHT_OPERATIONS_UNAVAILABLE`）；
  - `server/index.ts` 在全局 JSON 解析前挂载 `/api/work-insights` `no-store` + `localOrigin`，全写路由强制 `canWriteWeek` 与 `415`，`app/api.ts` 精确锁定 **130** 项运行时导出。
- **`I1-03` 全仓不可变守卫血缘、构想衔接与两轮撤权闭环**：
  - `WorkItem.guardRawIds` 与 `Pain/BlueprintVerification.sourceRawIds` 服务端托管防篡改，落盘前预检容量上限（Raw≤100、事项含验证位≤50、痛点≤200、2 MiB），关联构想与发起 `PB07` 验证均由人工明确确认且绝不自动改写 `fact`、`value.confidence` 或周计划任务；
  - R1 返修新增 `services/work-items/source-access.ts`，关闭普通 `GET /api/work-items`、`GET / PUT / DELETE /api/work-items/:id`、截图读写、分析历史与依据复核出口对带 `guardRawIds` 撤权验证事项的哨兵泄露（同步保留内部血缘只读扫描）；
  - R2 返修收紧 `server/index.ts` `RemindersStore` 可见性回调（对删除/损坏/读错/撤权全 fail-closed 隐藏）与 `services/automation/reminders.ts` `mark()` 写前校验，关闭删除事项再撤权、事项 JSON 损坏、保留事项撤权及 I/O 失败四类场景下的缓存提醒泄露与非法改态（`ack`/`snooze` 8/8 返回 `403 SOURCE_RESTRICTED` 且提醒文件逐字节不变）。
- **`I1-04` 工作事项页「共性需求」工作台与双视口体验**：默认「事项列表」Tab 零 `/api/work-insights*` 请求且既有 `fe06` / `uifix03` 无退化；「共性需求」懒加载保态，回看原反馈全程走受守卫 `/api/work-insights/work-items/:id` 且 `InspectorDrawer` 隐藏「直达所在页面」；主动撤权经手动刷新与回看/抽屉 `403` 同代清屏，DOM 受限哨兵为 `0`；双视口（`1440×900` 与 `390×844`）零横向溢出、触控行高 `>= 44px`。

## 4. 独立实测命令与证据摘要

所有测试、探针与真实浏览器验收均在隔离 `os.tmpdir()`、不存在的 `FMCG_LLM_CONFIG_FILE`、清除 `FMCG_LLM_*`/`EMBEDDING_*`、阻断非回环连接下执行，测毕关闭进程并彻底清理自建临时目录。

| 验证项 | 实际命令 / 方式 | 独立实测结果 |
|---|---|---|
| 新增专项（含生产启动与提醒 HTTP） | `INSIGHT_PRODUCTION_PROBE=1` 下 `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/insight01-work-insights.test.ts tests/insight01-work-insights-ui.test.tsx` | 退出 `0`，**15 / 15 PASS**（零跳过） |
| 前端专项与 UI 回归 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/insight01-work-insights-ui.test.tsx tests/fe06-work-items-split.test.tsx tests/uifix03-ui.test.tsx` | 退出 `0`，**13 / 13 PASS**（零跳过，5.32s） |
| 技术定向回归 | `INSIGHT_PRODUCTION_PROBE=1` 下同命令 24 文件定向回归（含 R2 前后自动化/提醒/工作事项/构想/备份） | 退出 `0`，R2 轮 **90/90 + 36/36**、R3 轮 **88 / 88 PASS**（零跳过） |
| 全量测试 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/*.test.ts tests/*.test.tsx` | 退出 `0`，首轮独立技术 **1,416 / 1,416 PASS**，R2 终版施工自测 **1,419 / 1,419 PASS**（零失败、零跳过） |
| 只读静态与仓库门禁 | `npx.cmd tsc --noEmit --incremental false`、`format:check`、`lint`、`guard`、`hygiene`、`docs-link-check.ts`、`git diff --check` | 全部退出 `0`：`lint` 0 错误（755 存量警告，触达及返修文件新增 `0`）、`guard` 0 违规、`hygiene` 0 残留、`docs-link-check` 0 断链 |
| 独立生产 HTTP 对抗探针 | 隔离 `server/index.ts --production` 随机端口实测：10,001 终态 + 2 待恢复日志启动/备份往返/重放、跨源/415、预存链接写前崩溃、末写重放、构想 A/B 与分析 `providerFactory` 0 次、工作事项与缓存提醒四类异常态（删除撤权/损坏/保留撤权/I/O 失败） | 全部退出 `0`：受限哨兵均 `0`，旧提醒 ID `ack`/`snooze` **8/8** 返回 `403 SOURCE_RESTRICTED` 且磁盘文件逐字节不变，普通提醒与事项 CRUD 正常 |
| 真实 Edge 双视口（产品 + 技术） | 隔离生产 `dist/` 实测 INSIGHT01 端到端链路 + `node --import tsx scripts/core02-edge.mjs`（Edge `159.0.4402.72`，`1440×900` & `390×844`） | **PASS**：双视口 0 横向溢出（`1440×900` 双列 479px、`390×844` 单列 324px、`minRowHeight 44px`），正常路径 `pageErrors / consoleErrors / httpErrors / externalRequests` 均为 `[]`；主动撤权仅见预期 `403` 2 条（回看 + 抽屉），DOM 哨兵与真实模型/外网请求均为 `0` |

## 5. 只读零写入与交付状态

- **验收零写入**：独立技术验收（三轮）与独立产品验收（终版）前后，`git status --short`、`dist/index.html` SHA-256（`a6e5b79d...`）及 `tsconfig.tsbuildinfo` SHA-256/UTC ticks（`639334424291235502`）均严格零改动；全部隔离进程与临时目录已彻底清理。
- **遗留缺陷**：无。
- **交付状态**：用户已在内置浏览器隔离生产预览环境下亲手体验确认满意并明确授权提交推送，随 `INSIGHT01` 产品提交同步更新 `docs/status.md` 并推送至 `origin/main`。
