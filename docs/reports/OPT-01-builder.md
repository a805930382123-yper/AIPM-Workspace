# OPT-01 施工与验证报告

基线为 `6cf9b4a`，环境为 Windows、Node 24.18.0。批次范围为真实 HTTP 测量、后端读路径和并发修复、前端高频交互与分包。本文中的延迟是本机合成数据实测。

**本轮缺陷关闭。** 独立复核发现并关闭两处兼容问题。Windows 上同一问答文件的大写和小写 UUID 现在共享在途操作，混合大小写并发回归通过。构想可选关联从未设置到选择再清空后，脏状态回到未修改；缺键与显式 undefined 的撤销用例通过。

**OPT-01 整批独立验收通过。** 验收产品提交为 `6ca48e3cc2c1fda2d01f64898506d4771cdd491e`。独立验收实例复核服务端、Raw、C1–C4、两次 HTTP 输出及定向断言，并单独检查表格渲染与结构比较。全量测试、构建和 Edge 结果采用施工侧同版本实测。

| 必跑检查 | 本机实测结果 |
|---|---|
| typecheck、format:check、guard、build | 全部通过 |
| lint | 0 errors，748 warnings；改前 750。逐文件比对告警文本，新增 0 |
| npm test | 1,305 / 1,305 通过，失败、取消、跳过均为 0。包含 PB02 与 PB03 |
| 三条离线 eval | standard-extract 8/8（事实 21/21）、news-relevance 12/12、weekly-review 9/9；产品提交后再次回放通过 |
| Edge 冒烟 | 两个尺寸均通过，首页行动请求各 1 次，浏览器错误 0 |
| 数据和调用预算 | 使用合成夹具与隔离测试根，真实模型请求 0；冻结回放基线及用户状态台账无变更 |

## HTTP 改前与改后

同一夹具分别在基线代码和本批代码上生成，服务经过真实 Express 路由，在 127.0.0.1 随机端口响应。时钟固定以保证周计划和统计返回一致。每个接口先预热 1 次，再顺序测 20 次，从发出 GET 到完整读取响应体计时。两档规模的 10 项响应均完成规范化 SHA-256 对照，Raw 摘要逐条核对新增的 UTF-16 长度，剔除该新增字段后与基线一致。其他响应直接比对。

1× 夹具含 20 Raw、100 Wiki、20 会议、5 构想、8 周计划、15 Prompt。10× 含 300 Raw、1,000 Wiki、100 会议、20 构想、52 周计划、50 Prompt。冷启动每档单次，从创建子进程计时至监听成功，含运行时加载、初始化与索引处理，不含造数。读取次数列为探针记录的 Node 文件系统调用，包括 readFile、readdir、stat、lstat、opendir、只读 open 的调用尝试，热请求报告中位数。该数值不代表物理磁盘 I/O，未纳入流内部读块和 SQLite 内部 I/O。

| 规模 | GET 路由或阶段 | P50 或单次启动 ms，改前 → 改后 | P95 ms，改前 → 改后 | 响应字节，改前 → 改后 | 读取次数，改前 → 改后 |
|---|---|---:|---:|---:|---:|
| 1x-Current | 冷启动 | 5,138.34 → 4,639.14 | — | — | 868 → 727 |
| 1x-Current | /api/raw?summary=true | 30.39 → 14.98 | 35.88 → 15.77 | 4668 → 5028 | 27 → 27 |
| 1x-Current | /api/raw/11111111-0000-4000-8000-000000000001 | 14.97 → 14.99 | 15.63 → 16.60 | 26310 → 26310 | 1 → 1 |
| 1x-Current | /api/wiki | 30.27 → 30.14 | 43.28 → 51.04 | 734652 → 734652 | 182 → 182 |
| 1x-Current | /api/weekly-plans/current | 150.04 → 112.38 | 158.55 → 127.29 | 18254 → 18254 | 326 → 225 |
| 1x-Current | /api/stats | 60.48 → 60.29 | 67.35 → 66.54 | 1433 → 1433 | 227 → 227 |
| 10x-HeavyPM | 冷启动 | 12,507.65 → 12,505.16 | — | — | 6348 → 5147 |
| 10x-HeavyPM | /api/raw?summary=true | 269.82 → 28.31 | 303.82 → 31.07 | 70188 → 75588 | 307 → 307 |
| 10x-HeavyPM | /api/raw/11111111-0000-4000-8000-000000000001 | 14.79 → 15.26 | 15.84 → 16.18 | 26310 → 26310 | 1 → 1 |
| 10x-HeavyPM | /api/wiki | 265.86 → 224.14 | 335.91 → 287.86 | 7350524 → 7350524 | 2202 → 2202 |
| 10x-HeavyPM | /api/weekly-plans/current | 646.83 → 481.56 | 794.51 → 558.33 | 26738 → 26738 | 1391 → 957 |
| 10x-HeavyPM | /api/stats | 495.54 → 521.42 | 572.48 → 654.07 | 1435 → 1435 | 2562 → 2562 |

10× Raw 摘要 P50 降低约 89.5%，其热路径把完整文件读取换成文件状态检查，所以耗时下降而调用次数持平。周计划 P50 降低约 25.6%，读取次数减少 434 次。冷启动少了 1,201 次读取，单次实测耗时持平。10× stats P95 增加约 14.3%，1× Wiki P95 也有回升。表中保留了这些结果。单机两次运行受系统负载影响，未归因的延迟变化不可作为持续收益。

## 关键修改

- Wiki 恢复完成后只重建索引一次。空待恢复目录与已有待恢复记录分别计数；恢复用例还验证派生索引、单条日志和待恢复记录清理。
- 周计划直接使用一次构想文件扫描的摘要投影。保留坏记录反馈，按请求复用已检查的 Wiki 与事项来源。周计划不显示 Raw 引文；详情路径继续执行事实引文校验和可见性处理。原 list/get 依赖仍可供现有调用方使用。
- Raw 摘要在首次读取或文件变化时分块校验 SHA 并计算 UTF-16 长度，热查询按文件状态复用摘要。完整列表和按 ID 读取仍沿用原契约。Raw 页面和事项预览按需获取正文，切换与刷新处理迟到响应，编辑器继续使用原版本冲突检查。
- 新闻翻译取消不同批次之间的全局等待，保留同内容在途请求复用、逐项验证与原子缓存写入。问答允许不同 ID 并发，操作同一记录的调用等待该记录的在途操作；Windows 的锁键按文件系统大小写语义归一。测试实测两个不同问题同时进入模拟 Provider，同一问题的重复请求只生成一次。
- YAML 规则按路径和文件元数据缓存原始文本，会议分类目录在校验文件状态后复用已验证记录，变更后重新读取。模型可用状态仅在结构变化时通知 Context 消费端；页面隐藏时停止轮询，恢复可见时刷新。

## 复现与隔离

每个验证进程使用全新的系统临时目录作为 `FMCG_DATA_DIR`，先移除继承的 `FMCG_LLM_*` 和 `EMBEDDING_*`，再将 `FMCG_LLM_CONFIG_FILE` 指向临时目录内不存在的文件。HTTP 夹具绑定系统分配的端口。离线评测沿用冻结录制；工程测试使用模拟 Provider。基线首屏 JS 由生产构建取得，为 1,086,850 字节。

```sh
node --import tsx scripts/bench-opt-http.mjs
npm run typecheck
npm run format:check
npm run lint
npm run guard
npm test
npm run eval -- --chain standard-extract --recording live-20261115-baseline
npm run eval -- --chain news-relevance --recording synthetic-v1
npm run eval -- --chain weekly-review --mode replay
npm run build
node --import tsx scripts/bench-opt-http.mjs --edge
```

全量测试以当前验证进程树的 4 个逻辑处理器执行（Node availableParallelism 实测 4），保留仓库的测试命令和超时。基线 lint 为 750 warnings。状态台账在开工前为 24,313 / 24,576 字节，本批未编辑。

## 前端交付与浏览器实测

- Prompt 的关联入口透传 Wiki ID。改前点开「快消渠道主题 2」会落到「快消渠道主题 0」。改后同一操作到达指定 Wiki，单测核对目标页独有正文。
- 非首页业务域按路由拆包，侧栏悬停预加载。首页独立加载资讯摘要和工作事项标签，保留跨页打开生成器的行为。首页首次初始化的 actions 请求由 2 次降为 1 次。
- 两处阅读器统一使用整表一次 Markdown 解析和受控的行内渲染。长表测试核对 30 行 × 6 列正文、滚动、行内格式和链接。被选中的草稿卡片独立去抖查重；产品构想利用不可变字段引用判断修改，并识别撤销到初始值的情况。
- Edge 158.0.4370.61 使用隔离站点和浏览器上下文验证首页、Raw 摘要、选中正文、Prompt→Wiki、长表格。两个尺寸分别为 1440×900 和 390×844，控制台错误、页面异常和 HTTP 4xx/5xx 均为 0。30 次滚动的帧间隔 P95 分别为 17.1 和 16.8 ms。此项反映当前合成长表的滚动体验。
- 生产版首页实际加载 JS 合计从 **1,086,850 降至 319,548 字节（减少约 70.6%）**，两尺寸一致，采用解码后的脚本字节计量。

## 改动文件

以下为相对项目根的 52 个代码、脚本与测试文件，另有本报告。

```text
app/App.tsx
app/api/raw.ts
app/components/FormalNoteReader.tsx
app/components/NoteGrid.tsx
app/components/RawWebContent.tsx
app/equalFields.ts
app/hooks/llmAvailability.tsx
app/pages/HomePage.tsx
app/pages/NewsHome.tsx
app/pages/NewsPage.tsx
app/pages/RawPage.tsx
app/pages/WorkAnalysisPanel.tsx
app/pages/WorkItemsPage.tsx
app/pages/draft-review/useDraftReviewState.ts
app/pages/product-blueprint/BlueprintWorkspace.tsx
app/pages/raw/RawDetail.tsx
app/pages/raw/SynthesisDialog.tsx
app/pages/raw/useRawDetail.ts
app/pages/raw/useRawRecord.ts
app/pages/raw/useRawSelection.ts
app/pages/work-items/WorkItemDetail.tsx
app/pages/work-items/useWorkItemDetail.tsx
scripts/bench-opt-browser.mjs
scripts/bench-opt-http.mjs
scripts/bench-opt-probe.mjs
scripts/bench-opt-seed.mts
server/index.ts
services/llm/knowledge-answers.ts
services/llm/rules.ts
services/meeting/meeting-catalog.ts
services/news/translations.ts
services/product-blueprints/store.ts
services/prompt/store.ts
services/raw/store.ts
services/storage/static-rules.ts
services/weekly-plans/sources.ts
services/weekly-plans/store.ts
services/wiki/store.ts
tests/app-m05-raw-navigation.test.tsx
tests/app-navigation.test.tsx
tests/kb02-storage-ui.test.tsx
tests/lw02-boundaries.test.ts
tests/news16-translations.test.ts
tests/pb01-store.test.ts
tests/pb01-ui.test.tsx
tests/quickux01-ui.test.tsx
tests/raw-integrity.test.ts
tests/ui-b04.test.tsx
tests/ui-interaction.test.tsx
tests/uifix01-ui.test.tsx
tests/uifix04-ui.test.tsx
tests/wiki.test.ts
```

## 在冻结代码上复现改前数据

在当前项目根执行下列 PowerShell 命令。两次运行共用当前已安装的依赖及同一套基准脚本，夹具与服务数据分别创建。脚本产生的读盘数和延迟均取自真实服务进程。

```powershell
$repo = (Get-Location).Path
$baseline = Join-Path ([IO.Path]::GetTempPath()) ('aipm-opt-baseline-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $baseline | Out-Null
git archive --format=zip --output="$baseline/src.zip" 6cf9b4a server services rules config app public package.json scripts/eval
Expand-Archive -LiteralPath "$baseline/src.zip" -DestinationPath $baseline
New-Item -ItemType Junction -Path "$baseline/node_modules" -Target "$repo/node_modules" | Out-Null
Copy-Item scripts/bench-opt* "$baseline/scripts"
Push-Location $baseline
node --import tsx scripts/bench-opt-http.mjs | Tee-Object -FilePath "$baseline/before.jsonl"
Pop-Location
node --import tsx scripts/bench-opt-http.mjs | Tee-Object -FilePath "$baseline/after.jsonl"
```
