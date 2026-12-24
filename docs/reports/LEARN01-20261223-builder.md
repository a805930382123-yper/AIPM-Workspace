# LEARN01 施工自测报告（Builder）

- **任务编号**：`LEARN01`（延伸已有学习地图，`L1-01` ～ `L1-04`）
- **施工角色**：Antigravity 常规施工 Agent（`model=gemini-helium`，`effort=high`，独立新会话）
- **基线提交**：`main @ 6ab6853a219fe60beadbd29c9daf8b1cd3eb0159`（`<CLEAN_REPO>`）
- **定稿任务卡**：`docs/handoffs/LEARN01-20261223-task.md`（SHA-256：`6C74F34A57C384A30EE68B3470747B0A885F9A75A03AF6C2812F38D64B98D3A0`）
- **执行边界**：未执行 `git commit` / `git push` / `git merge`，未修改 `docs/status.md`、`docs/handoffs/LEARN01-20261223-task.md` 及 `app/api.ts`（严格保持 130 项运行时导出）。

---

## 1. 交付概要（`L1-01` ～ `L1-04`）

1. **`L1-01` 路径聚合与独立状态存储**（`services/wiki/learning-map.ts`、`services/storage/recovery.ts`）
   - 固定 4 步单归属路径：`channel` → `store` → `sellthrough-metric` → `stockout-case`。
   - 判定优先级：第 4 步 `stockout-case` 先判（`tags` 精确去除首尾空白含 `'缺货案例'`，或 `type !== 'metric'` 且标题/别名/标签命中 `缺货|断货|缺品` 或独立英文词边界 `/(?<![a-z0-9])(oos|stock-?out|out[- ]of[- ]stock)(?![a-z0-9])/i`）；`type='metric'` 的「缺货率」归第 3 步；第 3 步内命中 `动销|售罄|周转` 或 `/(?<![a-z0-9])(sell-?out|sellthrough)(?![a-z0-9])/i` 置顶。
   - 对外 `LearningMapItem` 严格显式白名单投影 7 字段：`{ id, title, type, category, updated, isDemo, learned }`，无对象展开透传。
   - 独立持久化至 `<FMCG_DATA_DIR>/state/learning-map/progress.json`，同源 `isLearningProgressRecord` 严格校验（含 ISO 日期有效性、UUID 去重、5000 条上限与零额外字段）；写前超 5000 条返 `400 LEARNING_MAP_LIMIT_EXCEEDED` 且无隐藏计数泄露；损坏文件保持原字节并 fail-closed 返 `500`。
   - `services/storage/recovery.ts` 新增 `['learning-map', 'state/learning-map']`，`validShape` 显式锁定 `id === 'progress' && isLearningProgressRecord(v)`，拦截错误文件名（如 `other.json`）。
   - 全程只读访问 `WikiStore`，绝不写入任何 `knowledge/wiki/*.md`。

2. **`L1-02` 服务端守卫接口与防探测闭环**（`server/learning-map-api.ts`、`server/index.ts`、`app/api/learning-map.ts`）
   - 独立前缀 `/api/wiki-learning-map`，边界中间件挂载于 `express.json({ limit: '3mb', strict: true })` 之前，路由挂载于 `canWriteWeek = registerWeeklyPlanRoutes(...)` 之后；全部响应（含 400/403/409/413/415/500）带 `Cache-Control: no-store`。
   - `GET /api/wiki-learning-map` 实时调用 `wikiStore.visibleCatalog(true)` 返回 `revision`、`steps`、`summary`（`completedSteps` 仅计非空且全已学步骤）、`resumeTarget`、`stockoutTarget`；读取或撤权永不递增 `revision`。
   - `PUT /api/wiki-learning-map/learned` 与 `PUT /api/wiki-learning-map/last-read` 严格执行冻结顺序：边界守卫 → 白名单字段校验 → 单实例串行队列内：(a) `visibility.wiki(wikiId)` 中 `'restricted'` 与 `'missing'` 统一返 `403 SOURCE_RESTRICTED`（同状态码、同错误码、同中性文案，无 `revision` 泄露），`'unavailable'` 返 `500 LEARNING_MAP_SOURCE_UNAVAILABLE`；(b) 实时 `visibleCatalog(true)` 可见与路径归属校验（`PUT /learned` 中 `learned === false` 豁免归属）；(c) 校验 `baseRevision`（冲突返 `409 LEARNING_MAP_CONFLICT`，`error.details = { revision }`）；(d) 候选全量校验通过后原子落盘。
   - `app/api/learning-map.ts` 仅 `import type` 引入外部类型，写请求携带 `X-FMCG-Weekly-Plan-Token` 并在遇 `403 LEARNING_MAP_TOKEN_INVALID` 时自动刷新令牌重试一次；纳入 `tests/fe01-api-barrel.test.ts` 检查列表，`app/api.ts` 零修改（保持 130 项运行时导出）。

3. **`L1-03` 全宽路径卡片、窄屏修复与跨模块撤权清屏**（`app/pages/wiki/WikiLearningPath.tsx`、`useWikiLearningMap.ts`、`WikiOverview.tsx`、`useWikiWorkspace.ts`、`WikiDetail.tsx`、`WikiMetricCompare.tsx`、`wikiShared.ts`、`app/wiki.css`）
   - 全宽 `section.panel.wiki-learning-path` 置于 `.wiki-workspace` 正上方，默认折叠，展开为桌面 4 列横排、窄屏单列堆叠，单步超 3 篇折叠，独立于左侧搜索/分类筛选。
   - 解除 `app/wiki.css` `@media (max-width: 760px)` 与 `@media (max-width: 800px)` 中 `.wiki-list-panel` 的 `max-height: 330px` 硬裁切（改为 `max-height: none; overflow: visible`）。
   - 「继续学习」按钮按 `resumeTarget.reason` 区分 3 类文案；学习地图开页统一走 `openWiki(id)`；`startCreate(preset?)` 包装防 `MouseEvent` 误入参并在 `schema` 未就绪时保留 `preset`；`onCompareMetric` 收窄为 `(item: { id: string; title: string }) => void`；「从 Raw 整理」走 `switchSubView('raw-to-wiki')`；路径卡片与 `WikiDetail` 共用 `aria-pressed` 切换按钮与取消已学状态反馈。
   - `useWikiLearningMap` 维护单页 `PUT` 串行写队列，合并待发 `lastRead`，出队取最新 `revision`，旧 `GET` 不覆盖较新成功 `PUT`，`409 LEARNING_MAP_CONFLICT` 读取 `error.details.revision` 刷新提示且不盲重放。
   - 跨模块同窗 `workspace-source-revoked` 闭环（防重入 `emitSourceRevoked`）：覆盖 `GET /api/wiki/:id` `403 MEETING_SOURCE_RESTRICTED` / `404` / `409 KNOWLEDGE_SOURCE_MISSING`、`WikiMetricCompare` 自查上述三码（含后端 `assertRawNotMeeting` 真实返回的 `409 MEETING_SOURCE_RESTRICTED`）、学习地图 `PUT` `403 SOURCE_RESTRICTED`；严格排除 `409 LEARNING_MAP_CONFLICT` 与 `403 LEARNING_MAP_TOKEN_INVALID`。
   - `useWikiWorkspace` 补充跨列表/详情/保存回读/删除的统一代际校验与 `AbortController`；触发撤权立即同步清空 `selected`/`selectedId`/`items`/`categoryCounts`/`form`/`deleteTarget`/`deleteReferences`/`metricPrefill` 与学习路径旧态并联动刷新，确保可见及 `hidden` DOM 零哨兵。

4. **`L1-04` 口径对比 → 缺货案例衔接与既有测试兼容**（`app/pages/WikiPage.tsx`、`app/pages/wiki/WikiMetricCompare.tsx`）
   - 在 `WikiMetricCompare` 顶部 `.metric-compare-toolbar` 正下方新增可选衔接条（不破坏独立单测）。
   - 点击衔接条先刷新最新 `GET /api/wiki-learning-map` 取 `stockoutTarget` 切回 `overview` 打开缺货案例，仅在 `GET /api/wiki/:id` 成功且仍选中该页后才持久化 `lastRead`；若为缺口则自动展开并聚焦第 4 步并展示中性提示。
   - 补齐 `fe05-wiki-split`、`fmcg01-metric-compare-ui`、`wiki-selection`、`uifix01-ui`、`uifix04-ui` 5 份既有 UI 测试精确 `/api/wiki-learning-map` 路由桩；在 `tests/perf01-polling-ui.test.tsx` 增加首页 `/api/wiki-learning-map` 请求数为 `0` 的显式断言。

---

## 2. 变更文件清单与 SHA-256（共 23 个 LEARN01 文件）

### 新增文件（7 个）
| 相对路径 | SHA-256 |
| --- | --- |
| `services/wiki/learning-map.ts` | `FFB1093BA0322C4EC67417D0A37888FDA1FB61E551A05867A429BA8CFDAF69F1` |
| `server/learning-map-api.ts` | `AA918A8A4AEC9F02ED6732297A99BE3C379FD3CC6FA5C84E37B4A5541476CA23` |
| `app/api/learning-map.ts` | `FD72F1877A69B161A33ED5BFFA87CD34819B56FF70087BB319C02BA15C8BDBDA` |
| `app/pages/wiki/useWikiLearningMap.ts` | `34370DBDABCC8A001D80A3A3C640EA8580E2F5947EE24DABCF1E220A4F9A3944` |
| `app/pages/wiki/WikiLearningPath.tsx` | `B836F88B4B11783B4A0600520CDB9A9991948B63A11DDBE552CC56B4DF336A82` |
| `tests/learn01-learning-map.test.ts` | `9E072979E2E694FBD0E5F689949123DAFE42EB5D01A6F9C01E6FB5105D50D727` |
| `tests/learn01-learning-map-ui.test.tsx` | `1A9F30F2D45BB7267E628F12822A2EAF218AA3D40D331E3B7116E792C8515BED` |

### 修改文件（16 个）
| 相对路径 | SHA-256 |
| --- | --- |
| `services/storage/recovery.ts` | `32B9584BC521EDE790A7397165CF7A14103E01FCEEB0B1E645B007DC140B175B` |
| `server/index.ts` | `83BB1212FB787A5D06769E3BF92F4B89D8576919C7F4CCE5F59F99A8FF4D1FD1` |
| `app/pages/wiki/wikiShared.ts` | `4A8BC58F102CC30AB32ACEB23C7EA9B5189A0599E72BAE8BFD6413483DEA1134` |
| `app/pages/wiki/useWikiWorkspace.ts` | `99DD506F2100C8129FE8E52DAE8BD48CB28BBE220C02C18655CD2E3319750D1C` |
| `app/pages/wiki/WikiDetail.tsx` | `8D986AAB00B73F487F523B8C57D465128F63246D745B5AB5B01CB9AE971E3430` |
| `app/pages/wiki/WikiOverview.tsx` | `2EE5097C913BE3719A0B3967892412AFF378AD9F30046F5EC887D783E446054B` |
| `app/pages/wiki/WikiMetricCompare.tsx` | `6FC5A2A76B2DFE6942B5349E27D6F14B56DB355106D8874DA3E4C305A1370471` |
| `app/pages/WikiPage.tsx` | `D73033E5A51A52F360C2DE106B96B39A91719991F28A50243FAED599D3C494C9` |
| `app/wiki.css` | `D706FFDD1F3F34C6EBE789D75BDEDCD6B8BA7CFC933687A79EFDF7CBAFA70876` |
| `tests/fe01-api-barrel.test.ts` | `6C85073184A64862F136AB63F128165902F6CFA3FE4B83085135DA8B2D72051B` |
| `tests/fe05-wiki-split.test.tsx` | `CD57A1C7CFFFCBFDCEC2475CE78598C7EC2EA8DC1EE6C233099B6DD77FDE67BA` |
| `tests/fmcg01-metric-compare-ui.test.tsx` | `FD1C33494C9814EF2D81D2C5F73E5E70D42A32EFE0742FFEF96680B36664644D` |
| `tests/wiki-selection.test.tsx` | `4FB8DB479271D84986C73BFB13013FB6495B0E36E3A4E2FEBB80E48F4A2FE548` |
| `tests/uifix01-ui.test.tsx` | `AC1F2DCC2887B6259380F6130353461412B3B1A0FBC5C666D5D7A292FF32E29C` |
| `tests/uifix04-ui.test.tsx` | `CD174E4CD497E0A15D8681C3A540C42DC696A39B5257AC86D605E23F149BEA0D` |
| `tests/perf01-polling-ui.test.tsx` | `2D5E4FBB48B879937CB6712857B711C0B158BF7E71DABF7EC0281332B573903F` |

> 说明：工作树另有非本任务触碰的既有未提交变更（`AGENTS.md`、`.agents/skills/orca-agent-router/`、`docs/agent-quickstart.md`、`docs/coordination.md`、`docs/github-sync.md`），本施工会话未做任何修改。

---

## 3. 自测验证与工程门禁结果

| 检查项 / 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit --incremental false` | `PASS`（exit `0`，无错误） |
| `npm run format:check` | `PASS`（exit `0`，`All matched files use Prettier code style!`） |
| `npm run lint` | `PASS`（exit `0`，`0 errors`，`760 warnings` 低于基线 `825`） |
| 新增文件定向 `eslint`（含 `useWikiLearningMap.ts`、`WikiLearningPath.tsx`、`learning-map.ts`、`learning-map-api.ts`、`app/api/learning-map.ts`、`WikiPage.tsx`、`WikiDetail.tsx`、`WikiOverview.tsx`、`wikiShared.ts`、`learn01-*`） | `PASS`（`0 errors`，`0 warnings`） |
| `npm run guard` | `PASS`（exit `0`，6626 跟踪文件，0 违规） |
| `npm run hygiene` | `PASS`（exit `0`，根目录临时目录 `0`） |
| `git --no-optional-locks diff --check` | `PASS`（exit `0`） |
| `npm run build` | `PASS`（exit `0`，`built in 5.18s`，`dist/` 产物已刷新） |
| 定向回归套件（`fe01-api-barrel`、`fe05-wiki-split`、`fmcg01-metric-compare*`、`wiki-selection`、`uifix01-ui`、`uifix04-ui`、`perf01-*`、`learn01-*`） | `PASS`（**59 / 59** 通过，`0 fail`，`53.38s`） |
| 全量测试（`node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/*.test.ts tests/*.test.tsx`） | `PASS`（**1,427 / 1,427** 通过，`0 fail`，`0 cancelled`，`0 skipped`，`0 todo`，`469.63s`） |

### 施工中修复的缺陷记录
1. `useWikiWorkspace.ts`：初版 `selectedId` 加载 `useEffect` 校验 `selectionVersion`，导致初加载期间重复点击当前选中项时放弃了原本有效的首读请求；修正为 `selectedId` 详情加载按 `selectedIdRef.current === selectedId && workspaceGen.current === myGen` 校验（保留 `wiki:refresh`、`save` 回读对 `selectionVersion` 的严格校验）。
2. `useWikiWorkspace.ts`：`onSourceRevoked` 触发后因旧 `useEffect([refreshList])` 的 `finally` 代际失配导致 `loading` 停留在 `true`；修正为在 `onSourceRevoked` 发起的新 `refreshList().finally()` 中收敛 `setLoading(false)`。
3. `tests/learn01-learning-map.test.ts`：混合来源用例改为先经正常流程创建关联两个可见 Raw 的 Wiki，再原地附加 `meeting_local_only` 并移除另一 Raw 以真实还原混合态；并在 `t.after` 中补齐 `metadata.close(); await indexer.close();` 释放 `DirectoryProjectionCache` 文件监听句柄，确保进程干净退出。
4. `app/pages/wiki/useWikiLearningMap.ts` 与 `app/pages/WikiPage.tsx`：消除新增文件 `react-hooks/exhaustive-deps` 与 `react-hooks/set-state-in-effect` 告警，达成新增文件 `0 error / 0 warning`。

---

## 4. 真实 Microsoft Edge 双视口实测（隔离生产 `dist/`）

- **浏览器版本**：Microsoft Edge `159.0.4402.78`（Playwright `msedge`，阻断所有外网请求，隔离 `<OS_TMP>/aipm-learn01-*`）
- **正常路径（`1440×900` & `390×844`）**：
  - `1440×900`：全宽路径折叠/展开/口径对比/续读四阶段横向溢出均为 **`0 px`**；`knowledge/wiki/*.md` SHA-256 零变动；`pageErrors: []`、`consoleErrors: []`、`httpErrors: []`、`externalRequests: []`。
  - `390×844`：第 4 步缺货案例、分类芯片（渠道/全部）与原 Wiki 列表项全部可滚可达可点击；四阶段横向溢出均为 **`0 px`**；`knowledge/wiki/*.md` SHA-256 零变动；`pageErrors: []`、`consoleErrors: []`、`httpErrors: []`、`externalRequests: []`。
  - 链路闭环：第 2 步缺口显示 → 第 3 步「动销指标」进「口径对比」→ 工具栏下方点击衔接条进第 4 步缺货案例 → 标记已学 / 取消已学（显示中性反馈）→ 刷新页面点击「继续学习」精确续读原案例。
- **负例撤权路径（`1440×900` & `390×844`）**：
  - 预先懒加载挂载 `WikiMetricCompare`（保持隐藏 DOM），随后原地撤权底层 Raw 为 `meeting_local_only`，点击「标为已学」触发 `PUT /api/wiki-learning-map/learned` 返回 `403 SOURCE_RESTRICTED`；
  - 两个视口均即时显示中性撤权提示，可见及隐藏 DOM 哨兵（`EDGE-SENTINEL`、`EDGE-BODY-SENTINEL`、`HIDDEN-SENTINEL`）严格为 **`0`**，横向溢出 **`0 px`**。
- **基线回归脚本 `scripts/core02-edge.mjs`（最终 `dist/`）**：`PASS`（Edge `159.0.4402.78`，`1440×900` 与 `390×844` 双视口均 `firstLoadJsBytes: 474315`、`sections: 1`、`drawer: true`、`m04: true`、`pageErrors/consoleErrors/httpErrors/externalRequests: []`、`realModelRequests: 0`）。
- **临时产物清理**：全部临时脚本与数据目录均位于系统临时目录并在 `finally` 中自动删除，仓库根目录临时目录为 `0`。

---

## 5. 零真实模型调用确认

全部自动化测试、备份恢复测试与双视口 Edge 实测均在隔离 `os.tmpdir()`、`FMCG_LLM_CONFIG_FILE` 指向不存在路径、清空 `FMCG_LLM_*` / `EMBEDDING_*` 环境变量及阻断外网条件下执行，真实 LLM / Embedding 请求严格为 **`0`**。

---

## 6. 待主协调 Agent / 独立验收跟进

- 本批 `L1-01` ～ `L1-04` 施工与 R1 定向返修已就绪，未执行提交/推送/合并。请主协调 Agent 安排独立 Antigravity（产品与双视口 Edge）及独立 Codex `GPT-6.3-Astra Medium`（技术、撤权安全与新旧备份恢复）进行 R1 复验。

---

## 7. R1 定向返修记录（基于双路独立验收反馈 `ctx_5d449f529b31` + `ctx_3ff0e140bdfa`）

- **最新生产构建产物**：`dist/index.html`（SHA-256：`D29F7B74D023E9EF1844490F875CA16667DF11215E815CAD993B8C8875903314`）
- **本轮仅修改 4 个文件**：`app/pages/wiki/useWikiWorkspace.ts`、`app/pages/wiki/WikiOverview.tsx`、`app/pages/WikiPage.tsx`、`tests/learn01-learning-map-ui.test.tsx`（未修改后端文件、`app/api.ts`、`docs/status.md` 及定稿任务卡）。

### 四项缺陷修复
1. **`[P1]` `wiki:refresh` 与 `refreshReviewPage` 撤权错误透传**（`app/pages/wiki/useWikiWorkspace.ts`）
   - `wiki:refresh` 引入 `refreshAbortRef` 与代际校验，`.catch` 中对 `isWikiRevokedError(e)`（`403 MEETING_SOURCE_RESTRICTED` / `404` / `409 KNOWLEDGE_SOURCE_MISSING`）派发 `emitSourceRevoked({ kind: 'wiki', id })`；并在 `onSourceRevoked` 与卸载清理时中止在途请求。
   - `refreshReviewPage(id)` 改为 `try/catch`，对 `isWikiRevokedError(e)` 派发 `emitSourceRevoked({ kind: 'wiki', id })`，非撤权错误维持原有清空与提示。
   - 同步加固 `save()` 回读 `GET /api/wiki/${saved.id}` 的 `catch`，使用 `savedId ?? targetId` 判断并触发撤权广播。
2. **`[P1]` 同页学习路径/续读强制新鲜读取与 `pendingLastRead` 防滞留**（`app/pages/wiki/useWikiWorkspace.ts`、`app/pages/WikiPage.tsx`）
   - `useWikiWorkspace` 暴露 `detailLoadSeq`（仅在详情加载或保存回读成功写入 `setSelected` 时递增），扩展 `openWiki(id, citation?, options?: { forceReload?: boolean })` 在同页且 `forceReload` 时递增 `detailReload` 强制发起新鲜 `GET /api/wiki/:id`。
   - `WikiPage` 将 `pendingLastRead` 记录绑定 `afterLoadSeq`；仅当 `activeSubView === 'overview'`、`openedId === pending.wikiId` 且 `detailLoadSeq > pending.afterLoadSeq` 时写入 `recordLastRead`；切离 `overview`、切换其他页、详情加载报错（`onDetailLoadError`）或触发 `workspace-source-revoked` 时立即清空，杜绝滞留误触发。
3. **`[P1]` Wiki 变更后同步刷新学习路径卡片**（`app/pages/WikiPage.tsx`、`app/pages/wiki/WikiOverview.tsx`）
   - 以稳定 ref 包装 `handleWikiChanged`（同步触发外层 `onChanged()` 与 `learning.refresh()`）及 `handleReviewed`，覆盖新建/编辑/删除/审核/Audit 变更路径，确保缺口卡片与进度摘要实时同步，且不破坏首页零学习地图请求约束。
4. **`[P2]` 同窗撤权清空并重拉 `raws`**（`app/pages/wiki/useWikiWorkspace.ts`）
   - 新增 `rawAbortRef` 与 `workspaceGen` 守卫的 `refreshRaws()`；在 `onSourceRevoked` 中立即中止在途 raw 请求、同步 `setRaws([])` 清屏并在新代际下重新拉取 `/api/raw?summary=true`，确保隐藏 `#wiki-view-raw-to-wiki` 及时标示 `· 本机专用` 且旧响应不回填。

### R1 复测与工程门禁结果
| 检查项 / 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit --incremental false` | `PASS`（exit `0`） |
| `npm run format:check` | `PASS`（exit `0`，全部文件符合 Prettier 格式） |
| `npm run lint` | `PASS`（exit `0`，`0 errors`，`755 warnings` 低于基线 `825`；本轮修改的 `WikiPage.tsx`、`WikiOverview.tsx`、`tests/learn01-learning-map-ui.test.tsx` 均为 `0 warnings`） |
| `npm run guard` | `PASS`（exit `0`，6626 跟踪文件，0 违规） |
| `npm run hygiene` | `PASS`（exit `0`，根目录临时目录 `0`） |
| `node --import tsx scripts/docs-link-check.ts` | `PASS`（exit `0`，1098 个 Markdown 文件，0 断链） |
| `git --no-optional-locks diff --check` | `PASS`（exit `0`） |
| `npm run build` | `PASS`（exit `0`，`built in 5.39s`） |
| `tests/learn01-learning-map-ui.test.tsx`（含 4 项 R1 复现用例） | `PASS`（**7 / 7**，`6.92s`） |
| 全量测试（`--test-concurrency=4`） | `PASS`（**1,431 / 1,431**，`0 fail`，`0 cancelled`，`0 skipped`，`0 todo`，`465.76s`） |
| 真实 Edge `159.0.4402.78` 双视口 R1 复测（隔离 `dist/`） | `PASS`：`1440×900` 与 `390×844` 均验证 `samePageLastRead: true`、`gapSaveRefreshedMap: true`、`wikiRefreshRevoked: true`、`hiddenRawMarkedLocalOnly: true`、`zeroSentinels: true`、`overflowPx: 0`、正常路径四类错误 `[]`、`realModelRequests: 0` |
| `node --import tsx scripts/core02-edge.mjs`（R1 `dist/`） | `PASS`（Edge `159.0.4402.78` 双视口 `firstLoadJsBytes: 474315`、`sections: 1`、`drawer: true`、`m04: true`、四类错误 `[]`、`realModelRequests: 0`） |

---

## 8. R2 极简定向返修记录（闭合 Codex R1 复验补测的 2 项竞态）

- **最新生产构建产物**：`dist/index.html`（SHA-256：`0DB71E65B0663DDA3AE51749C32FE2E31C48C7A7CFE1173A3317E5C38699B0E4`）
- **本轮仅修改 3 个文件**：`app/pages/wiki/useWikiWorkspace.ts`、`app/pages/WikiPage.tsx`、`tests/learn01-learning-map-ui.test.tsx`（未修改任何后端文件、`app/api.ts`、`docs/status.md` 及定稿任务卡，未执行 `git commit` / `git push` / `git merge`）。

### 三项精准修复
1. **`[P2]` 独立加载 `/api/wiki/schema`**（`app/pages/wiki/useWikiWorkspace.ts`）：将 `/api/wiki/schema` 与 `refreshRaws()` 拆分为两个独立 `useEffect`；`schema` 仅受卸载 `active` 守卫，不再受 `rawAbortRef` 或撤权 `workspaceGen` 中止丢弃，确保首屏 `/api/raw?summary=true` 挂起期间触发撤权后「手动创建 Wiki」与「补充此步 Wiki」仍可用。
2. **`[P2]` 进入新建/编辑模式时取消在途详情加载与待写 `lastRead`**（`app/pages/wiki/useWikiWorkspace.ts`、`app/pages/WikiPage.tsx`）：
   - `startCreate` 与 `startEdit` 中立即调用 `detailAbortRef.current?.abort()` 与 `onDetailLoadErrorRef.current?.(selectedIdRef.current ?? '')`；
   - `WikiPage` 将 `openedId` 收紧为 `activeSubView === 'overview' && !workspace.form && workspace.selected?.id === selectedId ? selectedId : null`，并将 `workspace.form` 纳入 `pendingLastRead` `useEffect` 依赖，一旦 `activeSubView !== 'overview' || workspace.form !== null` 立即清空 `pendingLastReadRef.current = null`。
3. **补齐 `AbortSignal`**（`app/pages/wiki/useWikiWorkspace.ts`）：为 `refreshReviewPage`（`reviewAbortRef`）和 `save()` 回读 `GET /api/wiki/${saved.id}`（`saveReadbackAbortRef`）补齐 `AbortController` 与 `{ signal }`，并在 `onSourceRevoked` 与卸载清理时中止、在 `catch` 中忽略 `AbortError`。

### R2 复测与工程门禁结果
| 检查项 / 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit --incremental false` | `PASS`（exit `0`） |
| `npm run format:check` | `PASS`（exit `0`，全部文件符合 Prettier 格式） |
| `npm run lint` | `PASS`（exit `0`，`0 errors`，`755 warnings` 低于基线 `825`；`WikiPage.tsx` 与 `learn01-learning-map-ui.test.tsx` 均为 `0 warnings`） |
| `npm run guard` | `PASS`（exit `0`，6626 跟踪文件，0 违规） |
| `npm run hygiene` | `PASS`（exit `0`，根目录临时目录 `0`） |
| `node --import tsx scripts/docs-link-check.ts` | `PASS`（exit `0`，1098 个 Markdown 文件，0 断链） |
| `git --no-optional-locks diff --check` | `PASS`（exit `0`） |
| `npm run build` | `PASS`（exit `0`，`built in 6.63s`） |
| 9 份定向回归套件（含 2 项 R2 延迟竞态用例） | `PASS`（**50 / 50**，`46.92s`） |
| 全量测试（`--test-concurrency=4`） | `PASS`（**1,433 / 1,433**，`0 fail`，`0 cancelled`，`0 skipped`，`0 todo`，`443.15s`） |
| `node --import tsx scripts/core02-edge.mjs`（R2 `dist/`） | `PASS`（Edge `159.0.4402.78` 双视口 `firstLoadJsBytes: 474315`、`sections: 1`、`drawer: true`、`m04: true`、四类错误 `[]`、`realModelRequests: 0`） |
