# CORE-02 施工与验收报告

验收产品提交为 `ed24acf31f40eca7ce9c5757b31323ff38aecc32`。

**本轮缺陷已关闭。** 会议公开接口与依赖方向、偏移修正后的问答契约、恢复目录在 Windows 的临时占用均已复测。

**整批达到指定交付门禁。** `npm run check` 退出 0，类型、格式、lint、仓库门禁、1,323/1,323 单测和构建均通过，跳过和取消均为 0。ESLint 为 0 错误、748 个告警，与 OPT-01 记录同数。三条离线 Eval 与冻结检索结果见下。留出题的两个错误及冷启动回退保留在报告中。

Edge 158.0.4370.61 在 1440×900 和 390×844 各验证七域快搜、流式分段、引用高亮、Esc 返回及 M04 取消/确认。两个尺寸均无未捕获页面异常；移动尺寸上，问答创建期间已有阶段轮询收到四次临时 404，随后回答与引用正常完成。实际首页 JS 解码字节为 1,086,850 → 319,548 → 323,934，本批较 OPT-01 增加 4,386 字节。

## 改动与兼容性

本批基于 `0dd2899`。可重建的结构化数据集中于原有 `state/search-index.sqlite`。规范文件仍决定来源权限和正式内容。完整文件清单可用 `git show --name-only <产品提交>` 查看。

| 模块 | 实际改动 |
| --- | --- |
| SQLite 与读路径 | schema 6 增加五域摘要、Wiki revision、FTS 词频表。Wiki 目录去正文，已有列表契约仍可获得完整正文；审核和统计读取轻量目录。设置 64 MiB mmap、8 MiB 页缓存和内存临时表。规范写入触发失效，启动按文件戳跳过未变原件，缺失或损坏时回退、重建。 |
| 来源与恢复 | 核验目标文件身份、尺寸、mtime、ctime，变更时复核正文摘要与来源策略；写入、AI、导出仍读取规范数据。新备份排除可重建索引及 WAL，旧档恢复保留规范文件。恢复启动先重建全文索引；有 Embedding 配置时在需要向量后补算。 |
| 检索 | 中文单字组合、Wiki 专名、FTS5 词频校准、AND 优先、实词与同义词分级、单位证据，配合高置信全文检索、查询向量 LRU 和分块增量复用。 |
| PDF、Audit、问答、巡检 | 文字及空白页按操作符旁路图像模型，允许单页强制；缺失 PNG 按规范 PDF 重绘并校验。Audit 的 Raw 正文窗口总预算为 24,000 字符。问答与巡检根据实际发送片段定位原句，问答支持 POST 流式返回。 |
| 桌面 | Ctrl+K 检索七域摘要，引用抽屉定位并高亮原文，Esc 保留底页；Prompt 本地填参预览保留服务端主动生成校验。会议纪要转事项对未登记 Raw 明示 M04 确认，保留 meeting_local_only 和会议串行队列。 |

## 三阶段真实 HTTP 对照

列内顺序为 OPT-01 改前 → OPT-01 改后 → CORE-02。前两次实测来自 [OPT-01 施工报告](OPT-01-builder.md)。三阶段使用同一脚本、夹具、冻结时钟和随机回环端口。1× 为 20 Raw / 100 Wiki / 20 会议 / 5 构想 / 8 周计划 / 15 Prompt，10× 为 300 / 1,000 / 100 / 20 / 52 / 50。每档冷启动测一次，各路由预热一次，随后取 20 个完整 HTTP 响应。两档共十个响应与两份历史原始结果的规范化 SHA-256 全部相同；Raw 摘要的新增长度字段由脚本独立校验。

| 规模 | 请求或阶段 | P50 或单次启动 ms | P95 ms | 响应字节 | 文件读取调用中位数或启动总数 |
| --- | --- | ---: | ---: | ---: | ---: |
| 1x-Current | 冷启动 | 5,138.34 → 4,639.14 → 5755.18 | — | — | 868 → 727 → 727 |
| 1x-Current | /api/raw?summary=true | 30.39 → 14.98 → 14.21 | 35.88 → 15.77 → 15.79 | 4668 → 5028 → 5028 | 27 → 27 → 7 |
| 1x-Current | /api/raw/:id | 14.97 → 14.99 → 14.69 | 15.63 → 16.60 → 16.99 | 26310 → 26310 → 26310 | 1 → 1 → 1 |
| 1x-Current | /api/wiki | 30.27 → 30.14 → 24.25 | 43.28 → 51.04 → 39.91 | 734652 → 734652 → 734652 | 182 → 182 → 12 |
| 1x-Current | /api/weekly-plans/current | 150.04 → 112.38 → 121.93 | 158.55 → 127.29 → 135.49 | 18254 → 18254 → 18254 | 326 → 225 → 212 |
| 1x-Current | /api/stats | 60.48 → 60.29 → 14.22 | 67.35 → 66.54 → 16.38 | 1433 → 1433 → 1433 | 227 → 227 → 22 |
| 10x-HeavyPM | 冷启动 | 12,507.65 → 12,505.16 → 17039.70 | — | — | 6348 → 5147 → 5145 |
| 10x-HeavyPM | /api/raw?summary=true | 269.82 → 28.31 → 12.96 | 303.82 → 31.07 → 15.53 | 70188 → 75588 → 75588 | 307 → 307 → 7 |
| 10x-HeavyPM | /api/raw/:id | 14.79 → 15.26 → 13.64 | 15.84 → 16.18 → 15.76 | 26310 → 26310 → 26310 | 1 → 1 → 1 |
| 10x-HeavyPM | /api/wiki | 265.86 → 224.14 → 74.17 | 335.91 → 287.86 → 89.28 | 7350524 → 7350524 → 7350524 | 2202 → 2202 → 12 |
| 10x-HeavyPM | /api/weekly-plans/current | 646.83 → 481.56 → 475.65 | 794.51 → 558.33 → 582.98 | 26738 → 26738 → 26738 | 1391 → 957 → 885 |
| 10x-HeavyPM | /api/stats | 495.54 → 521.42 → 14.91 | 572.48 → 654.07 → 20.82 | 1435 → 1435 → 1435 | 2562 → 2562 → 22 |

探针计数覆盖 Node 的文件读取、目录枚举及状态查询；SQLite 内部页读取与操作系统物理 I/O 不在计数内。10× stats 热请求从 2,562 次文件调用降至 22 次，Wiki 从 2,202 次降至 12 次。周计划仍需核验关联来源，10× 为 885 次，P95 由 558.33 升至 582.98 ms。10× 冷启动单次由 12.51 秒升至 17.04 秒。以上延迟包含本机调度开销，表内保留退化项。

## 检索与离线验收

冻结 25 问使用获准只读复制、经 SHA 核验的 95 篇 Wiki 与 9 份 Raw。A–D 命中且定位正确 20/20，E 误召回 0/5，补充题 5/5，长页定位 9/9。10 道留出题 8/10，货架巡检题漏检、消防预算题误召回。千页 6,000 块、30 次查询的 FTS 均值 15.70 ms、P95 26.41 ms。首次高置信 5.11 ms、向量缓存命中 6.27 ms、回环模拟远端 11.37 ms，各为一个实测案例；真实 LLM 与 Embedding 调用均为 0。[检索评测详情](CORE-02-retrieval.md)

审核队列先建立扫描与索引双路径逐字段等价测试，覆盖全部视图、顺序、提醒及 revision。独立复核 33/33，另有会议模块与投影定向 27/27。外部收紧 Raw 来源且保持长度和 mtime 时，依赖项被隐藏，编辑遭拒；损坏 SHA 时，严格读取失败。旧档、索引缺失/损坏、恢复后按需补算、PDF 文字页零模型调用及 PNG 重绘均有回归。Windows 遇到打开的数据库文件不可删除时，用例先关闭句柄再删除。[独立验收记录](CORE-02-review.md)

## 复现命令

每次验证均清除继承的 `FMCG_LLM_*` / `EMBEDDING_*`，将 `FMCG_DATA_DIR` 设为新建系统临时目录、配置文件设为其中不存在的路径。全量测试使用四个逻辑处理器。模型交互用录制回放或隔离回环模拟。冻结快照与原始临时日志不随代码提交。

```powershell
npm run check
npm run eval -- --chain standard-extract --recording live-20261115-baseline
npm run eval -- --chain news-relevance --recording synthetic-v1
npm run eval -- --chain weekly-review --mode replay
node --import tsx scripts/run-retrieval-eval.ts $snapshot $report --core02
node --import tsx scripts/eval-wiki-batch-3.ts
node --import tsx scripts/eval-core02-heldout.ts
node --import tsx scripts/bench-1000-pages.ts
node --import tsx scripts/bench-opt-http.mjs
node --import tsx scripts/core02-edge.mjs
```

三条离线回放分别通过 8/8（事实 21/21）、12/12、9/9。留出评测脚本按 8/10 返回非零。早期全量检查发现会议公开方法与模块依赖越界，现已通过原 BE04 契约；旧问答测试已按本批新契约同时验证偏移修正、杜撰引文拒绝和来源限制。两次全量测试分别在 PB04 和会议合并 Raw 的恢复目录重命名遇到 Windows EPERM。恢复最终改名复用原子写入的有限重试，七项备份与来源定向复测通过。状态台账为 24,313 / 24,576 字节，未改动历史记录。

## 产品及验证文件清单

```
README.md
app/App.tsx
app/MeetingMinutes.tsx
app/PdfPages.tsx
app/api/llm.ts
app/api/raw.ts
app/components/InspectorDrawer.tsx
app/components/WikiQuestionPanel.tsx
app/inspector.css
app/pages/SettingsPage.tsx
app/pages/product-blueprint/BlueprintCanvas.tsx
app/pages/product-blueprint/Sections.tsx
app/pages/prompt/PromptDetail.tsx
app/pages/wiki/WikiDetail.tsx
evals/fixtures/core02-heldout.json
scripts/backup_workspace.ts
scripts/core02-edge-port.mjs
scripts/core02-edge.mjs
scripts/eval-core02-heldout.ts
scripts/retrieval-quality-gate.ts
scripts/run-retrieval-eval.ts
server/index.ts
server/knowledge-api.ts
server/meeting-api.ts
server/raw-pdf.ts
services/audit/service.ts
services/llm/knowledge-answers.ts
services/llm/knowledge-inspections.ts
services/llm/quote-range.ts
services/meeting/meeting-catalog.ts
services/meeting/raw-bridge.ts
services/meeting/store.ts
services/product-blueprints/store.ts
services/prompt/store.ts
services/raw/assets.ts
services/raw/pdf-pages.ts
services/raw/store.ts
services/search/directory-projection.ts
services/search/fts-retriever.ts
services/search/hybrid-retriever.ts
services/search/indexer.ts
services/search/meeting-metadata.ts
services/search/metadata.ts
services/search/sqlite-store.ts
services/search/tokenizer.ts
services/stats/index.ts
services/storage/files.ts
services/weekly-plans/store.ts
services/wiki/review-service.ts
services/wiki/store.ts
tests/core02-evidence.test.ts
tests/core02-metadata.test.ts
tests/core02-review.test.ts
tests/lw02-boundaries.test.ts
tests/pdf01-http.test.ts
tests/prompt-ui.test.tsx
tests/search-embeddings.test.ts
tests/search-sqlite-index.test.ts
tests/wiki-freshness.test.ts
tests/wiki-review-http.test.ts
```
