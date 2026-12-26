# INSIGHT01 ｜支持跨事项发现共性需求（定稿方案与任务卡）

- **状态**：**方案已定稿（待用户审批施工授权）**——已通过独立产品方案审查（Antigravity `task_e1cb40f9ce91` / `ctx_56ea1bf054bd` `PASS_WITH_NOTES`）与独立技术方案审查（Codex `GPT-6.3-Astra Medium` `ctx_864c1d8a4327` → `ctx_5f599347f736` → `ctx_19fda291a9c6` → `ctx_5e95642b49ca` → `task_b5ded7d4802f` / `ctx_0bf6930e09c8` **`PASS_WITH_NOTES`**）并合入全部审校意见与施工备忘；**未获用户明确施工授权前严禁修改产品代码**，`RUN = NOT_RUN`
- **开发副本与基线**：内置 NVMe 稳定副本 `<CLEAN_REPO>`，`main @ b4d1385600e2df077e266b5210402c36ecedcb19`
- **对应路线图**：[AIPM-OPT-ROADMAP-20261212.md](../batches/AIPM-OPT-ROADMAP-20261212.md) 阶段 4 · `INSIGHT01`（把反复出现的问题变成可复用经验）
- **Agent Router V2 分级与分工**：**L3（复杂任务）** · Codex 工程侧 **B 模式（5 分，重点复查证据、权限与可恢复性）**（评分 `1/2/2/0 = 5`：主题分组/合并拆开与客户筛选需试用 1、跨工作事项/Raw 权限/产品构想与验证多模块耦合 2、受限会议来源隔离/撤权动态统计与持久化跨文件可恢复风险 2、历史失败 0）
  - 方案与总协调：Antigravity 主 Agent
  - 双重方案审查（已完成）：独立 Antigravity（产品，`ctx_56ea1bf054bd` `PASS_WITH_NOTES`）+ 独立 Codex **`GPT-6.3-Astra Medium`**（技术，`ctx_0bf6930e09c8` `PASS_WITH_NOTES`）
  - 施工主 Agent（定稿并获用户授权后）：Codex **`GPT-6.2-Sol High`**
  - 独立验收（施工完成后）：独立 Antigravity（产品）+ 独立 Codex **`GPT-6.3-Astra Medium`**（技术）

---

## 1. 现状诊断与核心缺口（基于 `main @ b4d1385` 源码实查）

核查 `services/work-items/{types,store}.ts`、`server/{index,work-items-api,weekly-plans-api,product-blueprints-api,workspace-search-api}.ts`、`services/workspace/visibility.ts`、`services/meeting/source-policy.ts`、`services/product-blueprints/{store,types,snapshots,prd,export}.ts`、`services/storage/files.ts`、`scripts/backup_workspace.ts`、`app/App.tsx`、`app/components/InspectorDrawer.tsx` 与 `app/pages/{WorkItemsPage.tsx,work-items/*}`，锁定五处核心设计约束与缺口：

1. **存储目录兼容已核实**：`services/work-items/store.ts:183–197` 与 `services/storage/files.ts:136–141,162–177,244–249` 为单层 JSON 扫描，绝不会误扫子目录 `work-items/insights/`；`scripts/backup_workspace.ts:15,44–49,205–217` 递归备份 `'work-items'`，天然支持新旧备份往返，无需改白名单。
2. **不确定血缘按受限封闭，且批删须严格排除短暂读错**（`services/meeting/source-policy.ts:82–95`、`services/workspace/visibility.ts:25–49,70–71,200–208`）：`visibility.ts` 将非法 `origin`、缺失依赖、混合受限+损坏与底层读错统一归为 `unavailable`；派生展示对全部 `restricted` / `unavailable` 按受限封闭，但全隐批删必须在底层独立识别真实 I/O/解析读错并一律排除出可批删集合。
3. **业务链接与不可变守卫血缘必须全仓贯通**（`services/workspace/visibility.ts:73–76,87–94,131–136,200–208`、`services/work-items/store.ts:233–267,377–385`、`services/product-blueprints/{store.ts:419–427,snapshots.ts:207–214}`）：工作事项和构想均允许业务解绑 Raw，必须统一抽出 `workItemAllRawIds(item)` 合并 `rawIds` 与不可变 `guardRawIds`，覆盖全部构想、快照、提醒、周复盘与周计划守卫入口，并在构想侧以服务端托管保护 `Pain.sourceRawIds` / `BlueprintVerification.sourceRawIds`。
4. **多文件写操作必须具备唯一提交点与零孤儿崩溃恢复**：每类多文件写操作均以单一文件落盘为唯一提交点并记录预期内容 SHA-256 摘要（或归属标记）；`start-verification` 先将新验证事项写入工作事项列表不可见的 `.staging/`，以目标构想落盘为唯一提交点再发布事项，杜绝孤儿事项与版本误判。
5. **受守卫原反馈回看消除 TOCTOU 与无守卫直达**：共性需求内回看原反馈全程经受守卫只读接口，绝不读无守卫 `/api/work-items/:id` 或 `WorkItemMaterials.tsx:36`，与工作台共享请求代次清屏并天然保留页面状态。

---

## 2. 四项拆分目标（`I1-01` ～ `I1-04`）

### `I1-01`｜权威可见来源池、去重统计与纯本地主题建议引擎（`services/work-items/insights-logic.ts`）

新增纯 TypeScript 确定性模块 `services/work-items/insights-logic.ts`（零外部 LLM 费用）：

1. **严格区分直接 Raw 与间接 Raw，精确去重统计（严禁计算客户覆盖数）**：
   - `computeInsightStats(visibleWorkItems, visibleDirectRaws, visibleRawIdSet)`：
     - `uniqueWorkItemCount = new Set(visibleWorkItems.map(w => w.id)).size`；
     - 分别保留 `directRawIds`（仅用户显式直接选入的可见 Raw）与 `indirectRawIds`（仅由可见工作事项 `item.rawIds` 引入且不在 `directRawIds` 中的可见 Raw）；
     - `uniqueRawIds = [...new Set([...visibleDirectRaws.map(r => r.id), ...visibleWorkItems.flatMap(w => w.rawIds).filter(id => visibleRawIdSet.has(id))])]`；
     - `uniqueRawCount = uniqueRawIds.length`（同一份 Raw 关联多条事项、或同时被直接选入与被事项关联时，**严格只计一次**；**不可变历史守卫血缘绝不计入 `uniqueRawCount`**）；
     - **严禁**计算、返回或展示「客户覆盖数 / 去重客户数」；`WorkItem.customer` 仅作只读筛选（`all` / `missing` 无客户信息 / 文本关键字筛选，大小写与首尾空白不敏感）与明细原样展示（无客户标「未填写客户」，同名/别名原样保留不合并猜测，首版不引入 CRM）。
2. **纯本地主题建议聚合**（`suggestInsightClusters(visibleWorkItems, visibleDirectRaws, visibleRawMap)`）：
   - 仅处理用户**人工选择**的可见工作事项与获授权可见 Raw；
   - 基于关联可读 Raw 的 `tags` 与事项标题/反馈/分析目标/可见 Raw 标题的本地 2–4 字中文/英文实词共现（剔除停用词）生成候选分组草稿；
   - 每条建议草稿**严格保持直接与间接 Raw 分离**：`directRawIds` 仅含用户显式直接勾选并归入该组的 Raw，**绝不**将事项间接 Raw 写入 `directRawIds`；
   - 输出 `suggestedTitle`、`matchedKeywords`、`workItemIds`、`directRawIds`、`uniqueWorkItemCount`、`uniqueRawCount`；**零落盘、零模型调用**，全部交由人工审阅改名或合并/拆开后再确认保存。

---

### `I1-02`｜共性需求存储、不可变血缘、唯一提交点可恢复机制与安全 API（`services/work-items/insights-store.ts`、`server/work-insights-api.ts`、`app/api/work-insights.ts`）

1. **数据结构与成员级不可变血缘**（`work-items/insights/<uuid>.json`）：
   - **磁盘零原文缓存红线**：绝不落盘任何 Raw/WorkItem 标题、正文、客户名或引文；
     ```ts
     export type InsightBlueprintLink = {
       blueprintId: string;
       painId?: string;
       verificationWorkItemId?: string;
       linkedAt: string;
     };
     export type StoredWorkInsight = {
       id: string;
       revision: number;
       title: string;                              // 1..120 字
       note?: string;                              // <= 4000 字
       workItemIds: string[];                      // 去重 UUID
       directRawIds: string[];                     // 去重 UUID（仅直接选入 Raw，与事项间接 Raw 分离）
       memberRawHistory: Record<string, string[]>; // key = workItemId（含历史成员），value = 该事项曾涉全部去重底层 rawIds（含 rawIds 与 guardRawIds）
       directRawHistory: string[];                 // 曾直接选入的去重 rawIds（历史守卫专用，不参与计数）
       createdAt: string;
       updatedAt: string;
       blueprintLinks?: InsightBlueprintLink[];
     };
     ```
   - `validStoredInsight(value, id)` 严格校验 UUID、正整数 `revision`、长度上限、数组去重、`workItemIds.length + directRawIds.length >= 1`、`memberRawHistory` 键均为合法 UUID 且覆盖当前 `workItemIds`、以及单文件 `<= 2 MiB`（`JSON_SCAN_BUDGET.fileBytes`）；
   - **所有保存（`POST` / `PUT` / `merge` / `split`）均刷新当前成员当时 Raw 历史**：把当前全部 `workItemIds` 此刻的 `workItemAllRawIds(item)` 并集追加进 `memberRawHistory[workItemId]`，把 `directRawIds` 并集追加进 `directRawHistory`（绝不丢弃旧历史）。
2. **不确定血缘封闭、读错独立识别与全状态回执过滤**：
   - **底层独立判定（不将真实读错混同为确定受限/确定可删）**：
     - 读盘辅助直接区分 4 类单源状态：
       1. `visible`：读盘成功且策略检查通过；
       2. `confirmed_missing`：仅当 Raw 确认不存在（`undefined` / `404`），或工作事项确认不存在（`404`）且其 `memberRawHistory[workItemId]` 全部历史 Raw 均为 `visible` 或 `confirmed_missing`；
       3. `restricted_closed`：策略受限（`meeting_local_only` / 非法 `origin`）或工作事项存在但其底层依赖缺失/受限（`SourcePolicyError` / 缺依赖）；
       4. `read_error`：真实 I/O 失败、磁盘读取异常或目标文件 JSON 损坏（**绝不归入可批删全隐集合！**）。
     - **展示侧红线**：`restricted_closed` 与 `read_error` 在展示投影上均严格按受限封闭（零原文/标题/备注泄露）；但 `read_error` 单独计入 `readErrorCount`，**严禁**纳入 `hiddenCount` / `hiddenBatchToken` 批删集合！
   - **每次读取逐次复核当前与历史全血缘**：
     - 对每个 `workItemId` 同时复核当前事项（含 `workItemAllRawIds(item)`，覆盖新增受限 R3 与验证事项 `guardRawIds`）及 `memberRawHistory[workItemId]` 全部历史 Raw（覆盖解绑 R2 后 R2 变受限）；对每个 `directRawId` 与 `directRawHistory` 及历史 `memberRawHistory` 逐条复核；
     - **全状态 `blueprintLinks` 逐条过滤**（适用于正常可见、纯缺失与受限封闭**所有状态**）：对每条回执逐一以 `visibility.blueprint(blueprintId)` 核验构想可见性，且若有 `verificationWorkItemId` 同步以 `visibility.work(verificationWorkItemId)` 核验；任一非 `'visible'` 即从返回 `blueprintLinks` 剔除，绝不泄露受限构想或验证事项 ID/标题；
     - **投影与写封闭规则**：
       1. **剩余可见成员数为 `0`**：若该主题所有成员与历史复核均零 `read_error`（确证全隐），列表隐去并计入 `hiddenCount` 与 `hiddenBatchToken`；若任一环节发生 `read_error`，隐去并仅计入 `readErrorCount`（不纳入 `hiddenBatchToken`）；单条 `GET /:id` 返 `403 SOURCE_RESTRICTED`（若含 `restricted_closed` / `read_error`）或 `404 WORK_INSIGHT_NOT_FOUND`（若纯 `confirmed_missing`）；
       2. **仍有剩余可见成员且存在 `restricted_closed` 或 `read_error`**：明细与统计仅计剩余干净可见成员；**固定占位脱敏全部自由文本**（`title = '来源受限的主题（待清理）'` + `titleRedacted: true`、`note = undefined` + `noteRedacted: true`、无建议词、回执仅保留复核可见的安全 ID 与可见构想标题），仅输出纯计数 `removedMemberCount`；**禁止 `PUT`、`merge`、`split`、`link-blueprint`、`start-verification`**（返 `409 INSIGHT_CONTAINS_RESTRICTED_SOURCE`）；
       3. **`POST /api/work-insights/:id/prune-unavailable`**：接收 `{ baseRevision, title? }`；原含 `restrictedClosed === true` 时**强制传入全新 `title`（1..120 字）并清空磁盘旧 `note`**，仅保留已逐条重验干净可见的 `workItemIds` 与 `directRawIds` 并重建干净 `memberRawHistory` / `directRawHistory`（清理后剩余为 `0` 返 `409 INSIGHT_EMPTY_AFTER_PRUNE`）；原为纯 `confirmed_missing` 时移除已删 ID 且保留原标题/备注；
       4. **仍有剩余可见成员且纯 `confirmed_missing`**：移除已删项并标 `removedMemberCount`，剩余明细与 `title` / `note` 正常可读可编辑。
   - **单主题、合并、拆分与全隐批删的完整输入契约**：
     - `PUT /api/work-insights/:id`：`{ baseRevision, title, note?, workItemIds, directRawIds }`（冲突返 `409 REVISION_CONFLICT`；受限封闭态拒写；保留旧历史血缘并追加新成员当前 Raw）；
     - `DELETE /api/work-insights/:id`：`{ baseRevision }`（冲突返 `409 REVISION_CONFLICT`；仅删主题记录，不删原事项或 Raw；全隐主题已知 ID 删除零哨兵返 `{ deleted: true }`）；
     - `POST /api/work-insights/merge`：`{ operationId, targetId, sourceIds, title, note?, baseRevisions: Record<string, number> }`（`sourceIds` 去重非空、不含 `targetId`、总参与数 `2..20`、`baseRevisions` 须精确覆盖 `targetId` 与全部 `sourceIds`；全员无 `restrictedClosed`；合并取成员与历史血缘并集，按 `(blueprintId, painId, verificationWorkItemId)` 去重合并 `blueprintLinks`）；
     - `POST /api/work-insights/:id/split`：`{ operationId, baseRevision, newTitle, newNote?, moveWorkItemIds, moveRawIds }`（无 `restrictedClosed`；`moveWorkItemIds` 与 `moveRawIds` 均须属于当前可见直接成员，且两类移动成员**合计非空并严格为全部直接成员（`workItemIds` ∪ `directRawIds`）的真子集**——确保拆后双方各至少保留 1 条直接成员，绝不将间接 Raw 写入 `directRawIds`；原主题保持原标题、备注与既有 `blueprintLinks`，新主题使用 `newTitle` / `newNote`、`blueprintLinks: []`，双方均继承原主题全部历史血缘）；
     - `POST /api/work-insights/prune-hidden`：`{ operationId, hiddenBatchToken, expectedCount }`（绑定当前确证可删全隐固定集合 `{ id, expectedRevision }[]` 的 SHA-256 摘要，排除任何 `read_error`；变更返 `409 HIDDEN_SET_CHANGED`）；
     - `POST /api/work-insights/:id/link-blueprint`：`{ operationId, insightBaseRevision, blueprintId, blueprintBaseRevision }`（普通关联，**绝不创建任何工作事项**）；
     - `POST /api/work-insights/:id/start-verification`：`{ operationId, insightBaseRevision, blueprintId, blueprintBaseRevision, questionText, severity }`（校验 `questionText.trim()` `1..4000` 字、`severity ∈ 'high' | 'medium' | 'low'`）。
3. **固定锁序、唯一提交点与收尾三态摘要判据、`.staging/` 零孤儿发布与读隔离临界区**：
   - **全局固定锁序（严禁重入或反向嵌套）**：**`WorkInsightStore.queue → ProductBlueprintStore.queue → WorkItemStore.queue`**；
   - **读与对账同一临界区**：`initialize()` 启动时以及 `list()`、`get()` 和全部写操作进入 **`WorkInsightStore.queue`** 后，均先执行 `reconcile()` 再执行业务读写，杜绝队列外对账与多文件写交错；
   - **全阶段预存预期摘要与收尾三态判据（覆盖每两次落盘之间及最后一次业务写后至 `applied` 标记前的任意崩溃点）**：
     - 任一多文件写操作在执行首次业务落盘前，预生成统一 `updatedAt` 与新 UUID（如 `newInsightId`、`painId`、`verificationWorkItemId`），**严格按 `services/storage/files.ts:52–54` `writeJsonAtomic` 实际写盘字节（含 2 空格缩进与末尾换行，UTF-8）**预计算**主提交文件**与**每个收尾文件**的预期完成态 SHA-256，并在 `.ops/<operationId>.json` 仅存纯元数据（`operationId`、`kind`、`requestDigest`、`stage: 'prepared' | 'committed_primary' | 'applied' | 'aborted' | 'conflict'`、预期摘要字段、`beforeRevision` / `sourceBeforeRevisions` 与纯 UUID/时间戳清单，**绝不持久化自由文本或原文**）；
     - **通用收尾三态判据**（用于主提交确认后的每一个收尾文件更新）：
       1. 磁盘当前文件 SHA-256 **精确匹配**该收尾文件的预期完成态摘要（`expectedOriginalSha256` / `expectedInsightSha256` / `expectedWorkItemSha256`）→ **确认该收尾写已完成**，直接推进下一步或置 `applied`（**绝不把成功但未及写 `applied` 的操作误判为 `conflict`！**）；
       2. 磁盘仍处于本操作前态（仍为 `beforeRevision`，或 `start-verification` 目标事项尚不存在）→ 按原计划前向补写收尾文件 → 推进下一步或置 `applied`；
       3. 既不匹配预期完成态摘要又不匹配前态 → 存在并发外部修改，标 `conflict` 隔离（绝不覆盖并发编辑）；
     1. **`merge`**：唯一提交点 = `targetId` 写入合并后完整 JSON（`expectedTargetSha256`），`.ops` 同步记录每个待删源的 `sourceBeforeRevisions: Record<string, number>`。崩溃于 `targetId` 写前 → `targetId` 哈希不匹配且仍为 `targetBeforeRevision` → 标 `aborted`；崩溃于 `targetId` 写后（含删源中途或全部删完但未写 `applied`）→ `reconcile()` 核验 `targetId` 磁盘 SHA-256 === `expectedTargetSha256` → 逐条检查每个 `sourceId`：**若已不存在视为已删；若仍存在须先核验磁盘 `revision === sourceBeforeRevisions[sourceId]` 才删除，版本不符则停止删除并标 `conflict`** → 全部源确认删除后置 `applied`；
     2. **`split`**：唯一提交点 = 新拆出主题 `work-items/insights/<newInsightId>.json` 落盘（`expectedNewSha256`），`.ops` 同步预存原主题收尾预期摘要 `expectedOriginalSha256` 与 `originalBeforeRevision`。崩溃于新文件写前 → 文件不存在 → 标 `aborted`；崩溃于新文件写后（含原主题已写完但未写 `applied`）→ `reconcile()` 核验新文件 SHA-256 === `expectedNewSha256` → 对原主题执行**收尾三态判据**（匹配 `expectedOriginalSha256` 直接置 `applied`；仍为 `originalBeforeRevision` 则剔除 `moveWorkItemIds / moveRawIds` 保持原标题/备注/`blueprintLinks` 落盘后置 `applied`；其余标 `conflict`）；
     3. **`link-blueprint`**：普通关联（**绝不创建任何工作事项**），始终递增目标构想 `revision` 与 `updatedAt` 并原子落盘；唯一提交点 = 目标构想 `blueprintId` 落盘，**严格仅以构想磁盘 SHA-256 === `expectedBlueprintSha256` 判据确认提交（严禁以「已含预期链接」作替代判据，杜绝预存相同链接时写前崩溃误补回执！）**；`.ops` 同步预存 `expectedInsightSha256` 与 `insightBeforeRevision`。崩溃于构想写前 → 构想 SHA-256 不匹配 → 标 `aborted`；崩溃于构想写后（含主题回执已写完但未写 `applied`）→ 对 `insightId` 执行**收尾三态判据**（匹配 `expectedInsightSha256` 直接置 `applied`；仍为 `insightBeforeRevision` 则前向补写 `blueprintLinks` 回执后置 `applied`；其余标 `conflict`）；
     4. **`start-verification`（`.staging/` 暂存零孤儿两步提交 + 全阶段预期摘要！）**：
        - **Step 1（独立读写不可见暂存）**：校验全部权限/容量/版本后，预计算 `expectedBlueprintSha256`、`expectedWorkItemSha256`、`expectedInsightSha256`，将待发布的验证 `WorkItem` 完整 JSON（含稳定 `verificationWorkItemId`、`kind: 'product_analysis'`、`rawIds` 与不可变 `guardRawIds`）原子写入 `work-items/insights/.staging/<operationId>.json`（`WorkItemStore` 单层只读 `work-items/*.json`，绝不暴露暂存文件，消除孤儿事项风险！）；
        - **Step 2（唯一提交点 = 目标构想落盘）**：将含完整 `question`（稳定新 `painId`、`questionText`、`severity`、`sourceRawIds: guardRawIds`）、`BlueprintVerification`（稳定新 `verificationWorkItemId`、`sourceRawIds: guardRawIds`）与并集 `links` 的构想原子落盘；主提交确认判据为构想磁盘 SHA-256 === `expectedBlueprintSha256` 或构想已包含本操作专属新生成 UUID 对 `(painId, verificationWorkItemId)`；
        - **Step 3（发布事项与登记回执）**：
          - 经 `WorkItemStore.queue` 对 `work-items/<verificationWorkItemId>.json` 执行**收尾三态判据**：若已存在且 SHA-256 === `expectedWorkItemSha256` 视为已发布并删除 `.staging/<operationId>.json`；若尚不存在则由 `.staging/<operationId>.json`（缺失时由构想已落盘的 `pain.text` / `verification` 与守卫血缘按相同 `updatedAt` 重建）**发布前严格比对实际写盘字节 SHA-256 === `expectedWorkItemSha256`**（不符则标 `conflict` 拒发），通过后原子发布并删暂存；若已存在但内容不匹配标 `conflict` 拒复用；
          - 再对 `insightId` 执行**收尾三态判据**：若 `insightId` 磁盘 SHA-256 === `expectedInsightSha256` 直接置 `applied`；若仍为 `insightBeforeRevision` 且未撤权则前向补写 `blueprintLinks` 回执后置 `applied`；若版本不符或撤权则标 `conflict`；
        - **全写点崩溃恢复**：构想落盘前崩溃（含 `.staging/` 已落盘）→ `reconcile()` 删除 `.staging/<operationId>.json` 并标 `aborted`（零孤儿事项、零残留暂存）；构想落盘后、事项发布前后或主题回执落盘前后任意点崩溃 → `reconcile()` 按上述三态判据无歧义前向收尾并置 `applied`；服务启动 `initialize()` 立即执行 `reconcile()`；
     5. **`prune-hidden`**：`.ops` 持久化固定有序清单 `targets: Array<{ id, expectedRevision }>` 与 `hiddenBatchToken`；崩溃在删首条前、中途或全部删完但未写 `applied` → `reconcile()` 按 `targets` 逐条复核（仍存在且仍为 `expectedRevision` 且确证 0 可见无读错才删；已不存在计入本操作已完成；版本不符标 `conflict`）→ 汇总 `{ deletedCount }` 并置 `applied`；
   - **重放顺序（先识已提交再验旧版本）**：带 `operationId` 的请求进入临界区先执行 `reconcile()`，再在验 `baseRevision` **之前**查 `.ops/<operationId>.json`：`applied` 且 `requestDigest` 一致直接只读返回当前白名单投影；`applied` 指纹不同或 `conflict` 返 `409 OPERATION_CONFLICT`；`aborted` 允许原请求按当前最新状态重新执行。
4. **HTTP 路由注册与前置安全边界**（`server/index.ts:399,819–826`、`server/weekly-plans-api.ts:8–22`、`server/work-insights-api.ts`）：
   - 在 `server/index.ts:399` 全局 `app.use(express.json(...))` **之前**注册 `/api/work-insights` 前置中间件，先设 `Cache-Control: no-store` 并校验 `localOrigin(req)`；
   - 复用 `server/index.ts:820` 的 `canWriteWeek` 令牌；全部非 GET 写路由（含 `POST /suggest`、`POST`、`PUT`、`DELETE`）一律强制校验 `canWriteWeek(req)` 与 `req.is('application/json')` `415`；
   - 静态路径严格先于动态 `/:id` 注册：
     - `GET /api/work-insights/sources`（权威可见 `{ workItems, raws, blueprints }`，`blueprints` 经 `visibility.blueprint` 全血缘过滤，活跃优先、`archived` 显式标注）
     - `GET /api/work-insights/work-items/:workItemId`（受守卫单条原反馈详情，经 `visibility.work` 含 `guardRawIds` 全血缘校验，仅 `visible` 返回白名单 `{ id, kind, title, status, customer, updatedAt, feedback?, analysis?, history, raws(仅可见 id/title) }`；受限/不确定返 `403 SOURCE_RESTRICTED`，缺失返 `404`）
     - `POST /api/work-insights/suggest`、`POST /api/work-insights/merge`、`POST /api/work-insights/prune-hidden`
     - `GET /api/work-insights`、`POST /api/work-insights`
     - `GET /api/work-insights/:id`、`PUT /api/work-insights/:id`、`DELETE /api/work-insights/:id`
     - `POST /api/work-insights/:id/prune-unavailable`、`POST /api/work-insights/:id/split`、`POST /api/work-insights/:id/link-blueprint`、`POST /api/work-insights/:id/start-verification`
   - 所有成功与错误响应均走白名单字段投影，最终提交前重核依赖可见性；
   - **`app/api.ts` 精确锁定 130 项运行时导出**：客户端请求放入 `app/api/work-insights.ts`（< 40 KiB / < 800 行、仅 `import type` 引入 `services/`）并纳入 `tests/fe01-api-barrel.test.ts:159–171` 检查列表。

---

### `I1-03`｜不可变守卫血缘全仓贯通（含 `workDisplay` 与分析守卫）及服务端托管防篡改（`services/work-items/{types,store,analysis-runs}.ts`、`services/product-blueprints/{types,store,design,prd,export,snapshots,studio-runs}.ts`、`services/workspace/visibility.ts`、`services/home/today.ts`、`services/automation/weekly-review-snapshot.ts`、`services/search/metadata.ts`）

1. **全仓统一 `workItemAllRawIds(item)` 贯通全部守卫、展示投影、分析入口与快照路径**：
   - `WorkItem` 新增向后兼容可选字段 **`guardRawIds?: string[]`**（`validStoredItem` 兼容缺省与去重 UUID 数组；`WorkItemStore.update` **严禁客户端伪造、修改或删除 `guardRawIds`**，仅由服务端保留）；
   - 在 `services/work-items/types.ts` 导出共享辅助 `workItemAllRawIds(item) = [...new Set([...item.rawIds, ...(item.guardRawIds ?? [])])]`，**全仓全部独立读取事项血缘的出口统一收口**：
     1. **`services/product-blueprints/store.ts:463–475,495–503,555,576–584,601–603`（`workDisplay` 投影前全血缘校验）**：在 `workDisplay(id)` 返回 `{ id, available: true, title: item.title }` 之前，逐条通过 `this.raw(rawId)` 校验 `workItemAllRawIds(item)` 全部可用；任一受限/缺失即返回 `{ id, available: false }`（隐藏 `title`，一并封闭 `GET /api/product-blueprints/:id`、`export.ts` 与 `weeklySummaries()`，确保构想 B 即使仅普通关联该验证事项而无 `verification` 条目也零哨兵泄露！）；
     2. **`services/work-items/analysis-runs.ts:297–306,438–479` 与 `services/work-items/basis-review.ts:198–242`（分析与依据复核独立校验 `guardRawIds` 且不扩大可选业务 Raw）**：`start()` 保持业务可选校验 `if (!item.rawIds.includes(rawId))` **不扩大**（仅存在于 `guardRawIds` 而不在当前 `item.rawIds` 中的资料不可选作业务资料；仍属当前 `item.rawIds` 且授权有效的交集资料按正常业务规则可选）；在调用 `providerFactory()` 之前独立逐条校验 `item.guardRawIds ?? []`（存在性 + `assertRawNotMeeting`），任一受限/不可用即以 `403`/`409` 拒绝且**模型调用次数严格为 `0`**；将 `item.guardRawIds ?? []` 传递并入 v2 分析记录的 `sourceRawIds` 供后续承接轮次继承校验，并在 `basisReviews` 入口同步校验 `item.guardRawIds ?? []`；
     3. **`services/workspace/visibility.ts:73–76,87–94,131–136,200–208`**（覆盖 `visibility.work`、`visibility.blueprint` 递归 `links.workItemIds` 及 `weeklySources()`）；
     4. **`services/work-items/store.ts:233–248,253–267`**（`scanForReminders()` 与 `scanForWeeklyReview()`）、**`services/home/today.ts:43`**（`visibleWork`）、**`services/automation/weekly-review-snapshot.ts:349,379`**；
     5. **`services/product-blueprints/store.ts:419–427,563–574,900–965`**（`checkStudioSources`、`verificationRestricted`、`recordVerificationDecision`、`listPendingVerifications`）、**`services/product-blueprints/studio-runs.ts:151`**（同步检查 `pains[].sourceRawIds` / `verifications[].sourceRawIds`）与 **`services/product-blueprints/snapshots.ts:131–141,207–214`**；
   - 确保即便验证事项事后解绑 `item.rawIds` 并改绑干净 Raw、再作为**另一构想 B 的普通 `links.workItemIds`**、**周计划候选**、**首页今日事项**或**产品分析事项**，只要底层 `guardRawIds` 撤权，全仓所有出口均严格拦截且零模型调用、零哨兵泄露！
2. **构想 `Pain.sourceRawIds` / `BlueprintVerification.sourceRawIds` 服务端托管防篡改与全血缘守卫**：
   - `Pain` 与 `BlueprintVerification` 新增向后兼容可选字段 `sourceRawIds?: string[]`（去重 UUID 数组，旧构想缺省 100% 兼容）；
   - **服务端托管防篡改**（`services/product-blueprints/store.ts:996–1019,1033–1060,1162–1187`、`design.ts`）：`PUT /api/product-blueprints/:id`（含 `document` / `users` / `pains`）与 Studio `applyProposal` 严禁客户端伪造、修改或删除 `sourceRawIds`，正常保存时服务端自动从磁盘原值保留；
   - **`detail()`、`createVerification`（`805–838`）、`confirmVerification`（`856–870`）及批量路径**：`pain.sourceRawIds` 含受限/不可用 Raw 时投影置 `pain.text = ''`、`pain.evidenceRedacted = true`（`PUT` 回存保护磁盘原值，恢复后拒写过时脱敏投影）；`verificationRestricted` 同步纳入 `entry.sourceRawIds ?? []` 与 `pain.sourceRawIds ?? []`；既有验证创建、回填与批量路径均拒绝受限源；
   - **`prd.ts`、`export.ts`（含 `namesFor`）、`visibility.ts:223–229`、`blueprint_meta` `v4`（同步 `metadata.ts` 双入口）与 `snapshots.ts`**：全部纳入 `pains[].sourceRawIds`、`verifications[].sourceRawIds` 与关联事项 `guardRawIds`，全出口零哨兵泄露且解绑后快照仍返回 `{ available: false }`。
3. **`linkInsightSources` 与 `startInsightVerification`（容量预检 + 全血缘复核 + 零静默跳过）**：
   - 服务端从干净主题导出两份去重集合（禁客户端注入）：业务链接 `businessRawIds`（`uniqueRawIds`）+ `workItemIds`，以及不可变守卫血缘 `guardRawIds`（`businessRawIds` ∪ 主题 `memberRawHistory` ∪ `directRawHistory`）；
   - 在 `ProductBlueprintStore.queue` 内执行：`checkStudioSources(b)` + `visibility.blueprint(blueprintId)` 全血缘复核 → 逐条复核全部 `workItemIds` / `businessRawIds` / `guardRawIds` 均 `visible`（**零静默跳过**）→ 任何落盘前按 `store.ts:64–68,143–158,268–279,373–380,394–414,824–838` 预检去重后 `rawIds <= 100`、`workItemIds`（`startInsightVerification` 含新验证事项占 1 位）`<= 50`、`pains <= 200`、`2 MiB`、`validStored` 与 PB05 结构；
   - **绝对非自动变更红线**：绝不写 `kind: 'fact'`、不改 `value.confidence`、不改周计划任务；调用 `this.save(b)` 失效 `blueprint_meta`；仅返回安全白名单回执 `{ blueprint: { id, revision, title }, painId?, verificationWorkItemId? }`。

---

### `I1-04`｜工作事项页「共性需求」工作台 UI、受守卫原反馈回看与双视口体验（`app/pages/work-items/WorkInsightsPanel.tsx`、`WorkItemsPage.tsx`、`app/App.tsx`、`app/components/InspectorDrawer.tsx`、`app/styles.css`）

1. **无破坏接入与天然保态**：
   - `WorkItemsPage.tsx` 列表模式顶部新增双 Tab **「事项列表」**（默认，保持 `tests/fe06-work-items-split.test.tsx:91,137,163–173` 与 `tests/uifix03-ui.test.tsx:810–849` 100% 兼容，默认零 `/api/work-insights*` 请求！）与 **「共性需求」**（懒挂载 `hasOpenedInsights` + `hidden` tabpanel 保态）；
   - `App.tsx:404–414,788` 向 `WorkItemsPage` 增传可选 `onOpenBlueprint={openBlueprint}`（不影响未传此 prop 的既有单测）。
2. **受守卫原反馈回看与手动刷新/撤权同代清屏**：
   - 共性需求内点击 **「回看原反馈」**，全程调用受守卫 **`GET /api/work-insights/work-items/:workItemId`** 在共性需求内打开受守卫原反馈回看面板（绝不读取无守卫 `/api/work-items/:id` 或触发 `WorkItemMaterials.tsx:36`），其中关联 Raw 均经 `inspectSource({ kind: 'raw', id, disableNavigate: true }, trigger)` 查看；
   - `InspectorDrawer.tsx:311–323` 支持 `source.disableNavigate === true` 隐藏「直达所在页面」按钮；
   - 提供显式 **「刷新来源与主题」** 按钮；外部撤权触发路径明确为：(a) 点击「刷新来源与主题」；(b) 点击原反馈回看或抽屉预览实收 `403/404/409`（含 `workspace-source-revoked`）；(c) 写操作实收 `403/404/409` 或从其他视图切回「共性需求」Tab；
   - **手动刷新与撤权统一同代清屏**：立即递增请求代次、`abort()` 全部在途请求，同步清空展示态（含隐藏 DOM、原反馈回看面板、未保存建议草稿、已勾选来源、统计徽章、构想选择态与抽屉预览）；加载失败保持隐藏安全占位，按请求代次丢弃迟到成功/失败响应，仅在最新代次 `200` 成功后恢复仍有效的选择与客户筛选。
3. **PM 完整边界态与双视口响应式布局（`1440×900` & `390×844` 零横向溢出）**：
   - 选源与客户筛选（全部 / 仅无客户信息 / 文本关键字，注明仅作用于工作事项、不统计客户覆盖数、不引入 CRM；切筛选保留已选并提示「已选 X 项（其中 Y 项不在当前筛选内）」+「清空已选」）、实时显示去重事项数与去重资料数；
   - 未选来源禁建议/建组；零重合引导手工建组，单条草稿保存后置灰/移出防重；支持编辑标题/备注与删除主题（二次确认明示仅删主题不删原事项与 Raw）；
   - `hiddenCount > 0` 显示中性提示 + 二次确认「清理已隐藏主题」（传 `operationId`、`hiddenBatchToken`、`expectedCount`）；`readErrorCount > 0` 单独提示读取异常且不纳入批删；部分撤权主题显示固定占位标题、脱敏提示与行内二次确认「清理不可用来源」（强制新标题、明示清空旧备注不可撤销）；
   - `< 2` 无受限主题禁合并（受限复选框禁用并提示原因）；直接可见成员 `< 2` 禁拆开，拆开仅填新主题标题/备注并选真子集；构想列表为空引导新建，重复发起验证明示已有验证入口并警示将新增待验证痛点；
   - 窄屏 `390×844`（`max-width: 800px`）：双列选源堆叠为单列（适度 `max-height` 独立纵滚、`>= 44px` 触控行高），主题卡统计/链接/按钮 `flex-wrap`、`min-width: 0`、`overflow-wrap: anywhere`，表单与原反馈回看面板单列零横向溢出。

---

## 3. 强约束与红线

1. **绝对零真实模型调用与零外部生成费用**：全部聚类基于人工选主题、已有标签与本地匹配；单测与真实 Edge 实测在隔离 `os.tmpdir()`、不存在 `FMCG_LLM_CONFIG_FILE`、清除 `FMCG_LLM_*`/`EMBEDDING_*`、阻断外网下执行，真实 LLM / Embedding 请求严格为 **`0`**。
2. **仅限会议本地内容及不确定血缘严禁进入派生分析**：`meeting_local_only`、非法 `origin`、事项缺底层依赖与混合受限+损坏均按受限封闭；真实读错单独计 `readErrorCount` 不进批删；不可变血缘经 `workItemAllRawIds(item)` 贯通全仓 5 处守卫与快照、构想 `sourceRawIds` 服务端托管防篡改，全出口受限哨兵为 **`0`**。
3. **去重计数与非 CRM 红线**：分别显示去重事项数与去重资料数，同 Raw 只计一次，不可变历史守卫血缘不计入统计；客户仅作筛选，绝不计算客户覆盖数，不引入 CRM。
4. **锁序、唯一提交点与零孤儿可恢复红线**：固定 `主题 → 构想 → 事项` 锁序禁止重入；读写与对账同临界区；唯一提交点预期 SHA-256 判据 + `.staging/` 暂存零孤儿发布；重放先识已提交再验旧版本，不覆写并发编辑；绝不自动写 `fact`、改 `value.confidence` 或改周计划任务。
5. **`app/api.ts` 导出、容量与备份兼容红线**：`app/api.ts` 精确锁定 **130 项**运行时导出（`app/api/work-insights.ts` 纳入 `tests/fe01-api-barrel.test.ts` 检查）；落盘前预检 Raw≤100、事项含验证位≤50、痛点≤200、2 MiB；旧备份 100% 兼容，新工作区 `exportWorkspace` / `restoreWorkspace` 逐字节往返一致。
6. **告警与双视口边界**：触达模块零新增 ESLint error/warning；`1440×900` 与 `390×844` 零横向溢出、正常路径 `pageErrors / consoleErrors / httpErrors / externalRequests` 为 `[]`。

---

## 4. 新增测试与验收标准

### 新增专项自动化测试
1. **`tests/insight01-work-insights.test.ts`**（后端存储 + 本地聚合 + 全仓不可变血缘 + 撤权封闭 + 各写点故障恢复 + HTTP 门禁 + 跨构想/周计划/快照出口 + 备份往返）：
   - **去重统计与客户边界**：同 Raw 关联 2 条事项且同时直接选入断言 `uniqueWorkItemCount === 2`、`uniqueRawCount === 1`（历史血缘不计入）；客户重名/别名/缺客户筛选准确且零客户覆盖数字段；建议保存与拆分不把间接 Raw 变 `directRawIds`；
   - **受限封闭、解绑/新增、直接删除与事项缺依赖分测**：
     1. 分测 `meeting_local_only` Raw、非法 `origin` Raw、混合受限+损坏 Raw、事项存在但关联 Raw 被删、以及直接删 `directRaw`/无受限历史已删事项五组场景；
     2. 覆盖「W2 解绑 R2 再撤权 R2」「W1 事后新增受限 R3」「先解绑可见 R2 再发起验证再撤权 R2」以及**「验证事项事后解绑 R1 并改绑干净 R_clean → 作为另一构想 B 的普通 `links.workItemIds` 与周计划候选 → 撤权底层 R1」**，实测并断言：(a) **构想 B 真实 `GET /api/product-blueprints/:idB`** 返回的 `sources.workItems` 该项为 `{ id, available: false }`（无 `title`）且全出口零哨兵；(b) **撤权后改选干净 `R_clean` 发起 `POST /api/work-items/:id/analysis-runs`** 直接返回 `403` 且自定义 `providerFactory` 调用计数严格为 **`0`**（并验证未撤权时 `guardRawIds` 不在可选 `rawIds` 内且被传递入 v2 `sourceRawIds`）；(c) 构想 A、周计划 `weeklySources()` / `/api/weekly-plans/sources`、首页 `homeToday`、提醒/周复盘扫描、快照与受守卫 `GET /api/work-insights/work-items/:id` 全部受限哨兵为 **`0`**；
     3. 覆盖临时读盘错误归 `readErrorCount` 不入 `hiddenBatchToken` 批删、新增隐藏项致摘要变更返 `409 HIDDEN_SET_CHANGED`、合法 `prune-hidden` 幂等清理与全状态 `blueprintLinks` 过滤；
   - **各写点故障恢复与并发重放**：
     1. 覆盖 `merge`、`split`、`link-blueprint`、`start-verification`、`prune-hidden` 的**每个文件写后至阶段标记前（含最后一次业务写后、`stage: 'applied'` 标记写前！）**崩溃重启：包括 `.staging/` 已落盘但构想未落盘崩溃（清暂存标 `aborted`、零孤儿事项）、构想已落盘但事项未发布或回执未写崩溃（前向收尾）、**原主题已剔除或回执已落盘或末条源已删但未写 `applied` 崩溃**（精确匹配预期完成态摘要直接标 `applied` 而非 `conflict`，且同键重放只读成功）、**目标构想预存相同链接时 `link-blueprint` 写前崩溃**（标 `aborted` 绝不误补回执）、`merge` 删源前发现源版本并发改版（停止删源标 `conflict`）、`prune-hidden` 删首条后或全删后崩溃续尾；
     2. 覆盖同 `operationId` 先识已提交重放、异负载 `409 OPERATION_CONFLICT`、现存同 ID 事项归属不符拒复用、临界区并发读不露半写入态、不覆盖并发编辑；
   - **构想守卫、托管防篡改、容量预检与备份往返**：验证禁客户端注入、禁静默跳过、`visibility.blueprint` 复核、Raw>100 / 事项含验证位>50 / 痛点>200 拒写、`PUT`/`Studio` 禁伪造改删 `sourceRawIds`/`guardRawIds`、全局 JSON 解析前 `no-store`+`localOrigin`、全写路由（含 `/suggest`/`DELETE`）`canWriteWeek`+`415`、静态路由先于 `/:id`、新旧备份逐字节一致。
2. **`tests/insight01-work-insights-ui.test.tsx`**（前端交互、受守卫原反馈回看、手动刷新清屏、撤权与延迟响应哨兵单测）：
   - 验证默认「事项列表」Tab 零 `/api/work-insights*` 请求，兼容 `fe06-work-items-split` 与 `uifix03-ui`；切到「共性需求」按需懒加载；
   - 验证客户筛选（保留跨筛选已选提示、重名/别名/无客户）、去重事项数与去重资料数、本地建议与手工建组、编辑/删除、合并与拆开（单新标题 + 真子集）、全隐批删二次确认与 `readErrorCount` 分离、受限清理强制新标题；
   - 验证点击「回看原反馈」走受守卫 `GET /api/work-insights/work-items/:id`（不读无守卫 `/api/work-items/:id`），回看遇撤权 `403` 与手动点击「刷新来源与主题」同步清空原反馈面板、隐藏 DOM、草稿、选择、统计与抽屉；抽屉 `disableNavigate: true` 隐藏「直达所在页面」；延迟旧成功/旧失败响应按请求代次丢弃（零受限哨兵）；验证关联构想与发起验证及 `onOpenBlueprint(id, 'verification')` 跳转。

### 批次验收门禁（L3 完整双路独立验收）
1. **既有复用套件 100% 无回归**：`tests/fe06-work-items-split.test.tsx`、`tests/uifix03-ui.test.tsx`、`tests/pb05-verification.test.ts`、`tests/pb05-snapshots.test.ts`、`tests/pb06-document.test.ts`、`tests/pb07-*`、`tests/fmcg01-*`、`tests/fe01-api-barrel.test.ts`、`tests/search01-*`、`tests/perf01-*` 及备份恢复测试全部通过；
2. **新增 `insight01-*` 与全量测试**（`--test-concurrency=4`）100% 通过；
3. **工程门禁**：`typecheck`、`format:check`、`lint`（0 error，触达模块 0 新增 warning）、`guard`、`hygiene`、`docs-link-check`、`git diff --check`、`build` 全通；
4. **真实 Microsoft Edge 双视口（`1440×900` & `390×844`）端到端实测**：
   - 在隔离生产 `dist/` 实测完整链路（同 Raw 关联多事项 + 客户重名/别名 + 缺客户信息 + 会议受限资料不可见 → 客户筛选与勾选 → 本地建议分组与保存 → 人工合并与拆开 → 受守卫原反馈回看与 `InspectorDrawer` 安全回源 → 明确确认关联构想并发起验证跳转至 `PB07` 验证面板 → 主动撤权 Raw 后分别通过「刷新来源与主题」及回看/抽屉 `403` 触发实时清屏与脱敏，核验明细、统计及跨构想/周计划/快照全出口哨兵为 `0`），正常路径 `pageErrors / consoleErrors / httpErrors / externalRequests` 均为 `[]`（主动撤权预期 `403/409` 分列统计）、真实模型请求 `0`；同步复跑 `scripts/core02-edge.mjs` 双视口通过。
