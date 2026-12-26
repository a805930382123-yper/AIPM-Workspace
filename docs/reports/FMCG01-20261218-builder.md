# FMCG01 施工与自测报告

基线为 `main @ 5307c82eee3093d96d2fe6c1661f07c08ba06ac7`。交付版本为该基线上的工作树，由下列 SHA-256 锁定。施工自测通过后移交独立产品与技术验收，批次整体结论待独立验收。

L2 常规施工由 Hermes 完成主要产品源码与 UI 单测，触发 GLM 5 小时限额（HTTP 429）后，由 Codex `gpt-6.2-sol / high` 接力审校、补齐后端单测、修复回归、构建并自测。

## 施工结果

- **F1-01** 对照 YAML 核实 `metric` 八栏，覆盖 AI 展开、反投影、检查点校验与 `prepare` 拒绝非空字段并兼容空对象。通过既有共享校验核实草稿补丁、摘要、存储记录与合并字段组拒绝指标 AI 内容；实测旧指标草稿逐页审阅后提交、旧 Wiki 读写、人工字段持久化与带字段切型原子拒绝。
- **F1-02** 沿用权威目录及带守卫的正文接口。拒绝响应会清除直接命中侧，挂起可能受递归影响的 Wiki，撤销在途请求并阻断迟到响应。首轮 Edge 自测发现挂起侧仍露出标题和回源按钮，修复后增加对应断言并通过双视口复测。复核通过的人工引文基于最新可读 Raw 重新归因。HTTP 专项覆盖受限会议、非法 `origin`、递归问答和巡检派生、PDF 派生与缺失来源，受限响应哨兵检出 0。
- **F1-03** 覆盖 Raw/Raw、Wiki/Wiki、Wiki/Raw 的显式分母差异及纯占比缺项。按 Markdown 标题层级解析来源事实、已归位摘录和允许的正文，排除未核对段落、代码围栏、日期和网址，并保留冲突待人工处理。测试覆盖 UTF-16 偏移、重复范围、显式 Raw 证据锚点、跨 Raw 多义、旧引文的重新核对和磁盘字节一致性。
- **F1-04** Wiki 概览和首页按原有路径加载，口径对比进入时读取独立目录。验证指标详情预填、仅选单侧、同源提示、空字段引导、资料不足、互换和切换 Tab 保态。桌面显示七维三列对照，移动端以维度为单位堆叠。

## 12 月 21 日第一轮返修

首轮独立产品与体验验收通过。独立技术验收确认 F1-01、F1-04 和首轮全量测试通过，并指出以下两处缺陷。本轮施工自测分别验证了修复，批次结论待独立技术复验。

- **F1-02 守卫竞态**。最新目录已返回而派生 Wiki 正文守卫仍挂起时，口径对比从两侧下拉选项排除所有挂起来源，挂起侧使用空值和「正在复核来源权限…」占位。守卫返回 200 后才恢复相应的标题、选项和选中态。403 后清空并更新目录。新增回归由 A 的抽屉 409 触发，覆盖 B 的迟到 403，以及独立可见 Wiki 通过延迟复核后恢复。
- **F1-03 分母误提取**。渠道、统计对象、周期等键值行保留自身字面值，裸斜线枚举保持原义。只有具备明确公式语境的斜线才用于分子分母拆解。Raw 与 Wiki 共用代码围栏过滤逻辑，公式保留 `× 100%`、`* 100%` 或 `x 100%` 原文，分母引用收缩至乘数前的精确 UTF-16 区间。新增 Raw/Wiki 纯占比分母缺失、两类 Raw 围栏和多种显式公式回归。

较早的试跑出现一次 F04-08 服务启动超时，最终全量复跑中该项通过。

本轮返修改动为 `app/pages/wiki/WikiMetricCompare.tsx`、`services/wiki/metric-compare.ts`、`tests/fmcg01-metric-compare-ui.test.tsx`、`tests/fmcg01-metric-compare.test.ts` 和本报告。

## 12 月 21 日第二轮返修

第 2 轮独立产品定向复验双层通过。第 2 轮独立技术复验确认守卫竞态和分母误提取均已修复，并发现冒号显式公式、无等号乘百分比公式和 Wiki 计算方式段内除法式的漏提。本轮施工自测验证了修复，批次结论待独立技术复验。

- **F1-03 显式公式与互斥冲突**。可识别指标名或口径名引出的冒号公式，以及独立成行的乘 100% 公式。Wiki 二级及三级「计算方式」允许数量措辞明确的裸除法式，保留既有白名单及人工说明、无来源归位段的边界。显式字段与普通元数据斜线继续按原字段解释，日期、网址、代码围栏与纯占比措辞仍不产生猜测的分母。
- **回归证据**。修复前三个新增测试均复现失败。修复后 Raw 与 Wiki 中同时出现门店与 SKU 两种显式公式时，公式、分子和分母均为 `null`，保留两处逐字依据并显示冲突提示，与单一门店公式比对为 `incomplete`。单一冒号公式及无等号公式分别验证字段全文与 UTF-16 证据偏移。补充了二级、三级计算段、两类围栏、枚举与元数据的回归。
- 本轮改动限于 `services/wiki/metric-compare.ts`、`tests/fmcg01-metric-compare.test.ts`、本报告及生产构建。

## 当前工作树的命令与结果

Node.js `24.18.0`，Microsoft Edge `159.0.4402.72`。验证使用 `os.tmpdir()` 隔离数据，清除 `FMCG_LLM_*` 和 `EMBEDDING_*`，指定不存在的配置文件，并在 Node 测试中用仅允许回环连接的预加载脚本阻断外部网络。Edge 另使用本机拒绝代理及浏览器请求拦截。`CORE02` 的两个流式调用由本机合成服务应答。真实模型和 Embedding 请求均为 **0**。

| 检查 | 执行命令与结果 |
| --- | --- |
| 新增专项 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/fmcg01-*.test.ts tests/fmcg01-*.test.tsx`，20/20 |
| 定向回归 | 与专项使用同一测试入口，显式展开 `fmcg01-*`、`r1618-*`、`b09-template-update`、`r13-merge`、`r13-merge-ui`、`kb02-*`、`kb03-*`、`fe05-wiki-split`、`fe01-api-barrel`、`wiki-selection`、`flow01-continuity-ui`、`search01-*`、`perf01-*`、`pb07-*`，432/432 |
| 全量 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/*.test.ts tests/*.test.tsx`，1404/1404，0 失败，0 跳过 |
| 类型与格式 | `npm.cmd run typecheck` 和 `npm.cmd run format:check` 均退出 0 |
| Lint | `npm.cmd run lint` 退出 0，0 error，755 项仓库警告。触达文件的 7 项警告与基线的规则及内容相同，新增 0。本轮返修的两个代码与测试文件通过 `eslint --max-warnings=0` |
| 工程守卫 | `npm.cmd run guard`、`npm.cmd run hygiene`、`node --import tsx scripts/docs-link-check.ts`、`git diff --check` 均退出 0 |
| 生产构建 | `npm.cmd run build` 退出 0 |

## 第一轮返修的生产端到端证据

以下是第一轮返修工作树上的真实 Edge 证据。`node --import tsx <TMP>/fmcg01-edge.mjs` 与 `node --import tsx scripts/core02-edge.mjs` 均退出 0。

两份合成 Raw 分别写明门店分母和 SKU 分母。验证七维并排、分母警示、`× 100%` 前的分母锚点、手工归位、两侧抽屉逐字高亮、关闭回焦和切换 Tab 保态。归位前后原文文件字节一致。随后用 Raw 和 Wiki 两种格式分别核对纯占比材料，`KA/便利店` 与 `KA/商超` 各自完整保留，两个分母均显示「未说明」，只触发分母未明示的提示。

删除 A 的独立 Wiki 底层 Raw 后，抽屉实收 409。两个权威目录实收 200，返回的 Wiki 目录仍包含 B 的递归派生标题。测试把 B 的守卫请求延迟至目录渲染后，检查整个对比容器、两侧所有 `option` 和 `option:checked` 的标题哨兵计数均为 0，B 的选中值为空且占位提示正在复核。保持 B 守卫挂起并撤销 B 的底层 Raw 权限后，计数仍为 0。释放请求得到真实 403，复核清空结束后计数继续为 0。

| 视口 | 布局 | 横向溢出 | 精确高亮 | 延迟守卫标题哨兵 | 主动撤权响应 |
| --- | --- | ---: | ---: | ---: | --- |
| 1440×900 | 三列对照，原文并排 | 0 px | 2/2 | 0 | 409、403 各一次 |
| 390×844 | 按维度纵向卡片，原文堆叠 | 0 px | 2/2 | 0 | 409、403 各一次 |

两视口的正常路径 `pageErrors / consoleErrors / httpErrors / externalRequests` 均为 `[]`。主动撤权阶段单列计入两个预期的 HTTP 拒绝及其 Chromium 控制台诊断，其余四类记录仍为空。FMCG01 Edge 使用空资讯快照启动首页，防止测试触发资讯采集。CORE02 在两个视口各验证一个离线流式结果、抽屉回源和会议守卫，四类错误数组均为空。受限响应体哨兵与真实模型请求均为 0，临时数据和脚本已清理。

## 交付文件指纹

任务卡在接手时已存在，其 SHA-256 与调度输入一致。本报告的 SHA-256 由交接消息提供。下表包含其余全部工作树变更。路径均相对仓库根目录。

| 文件 | 状态 | 字节 | SHA-256 |
| --- | --- | ---: | --- |
| `app/api/metric-compare.ts` | 新增 | 2404 | `0e038277535e1de01f5140ad11fe68925d197349517170e89f3db2a5e5ddaccd` |
| `app/components/InspectorDrawer.tsx` | 修改 | 12697 | `57e1ac854cdbad5a647fe4c48f0aa43cd1169d8a6f7d0a3718d64ba40238ca3c` |
| `app/pages/wiki/WikiDetail.tsx` | 修改 | 11430 | `19b06caf65b29c067f0b01b25fb59db2121a76a42b79a0256a2c901e6cc462db` |
| `app/pages/wiki/WikiMetricCompare.tsx` | 新增 | 36275 | `8c5f822a7aaea399a300ce0f799dd97686624bbe63d51952833c3538cc2ebbf4` |
| `app/pages/wiki/WikiOverview.tsx` | 修改 | 9545 | `e2e470a09724a436fade1e0db745024b2167df99dc3b7d3788608d16371af10d` |
| `app/pages/wiki/wikiShared.ts` | 修改 | 1399 | `9569d81cabd6e9524542e19a22a7460b62b277a41f2ede7eab13bad801e0b49a` |
| `app/pages/WikiPage.tsx` | 修改 | 8961 | `33609bff12d9ab2dd085f61026422d5c7824fa0070f69c3bfacd26194a46c549` |
| `app/wiki.css` | 修改 | 44096 | `4fc3819c6262c65c2597b16f7375748ba8d1687a3764fcfb9802c91b7c40b6be` |
| `docs/handoffs/FMCG01-20261218-task.md` | 交接原件 | 28903 | `b779c44e6417b5ba303e977fd9aeae85acbad3e8557adf0e7cc7e7b8fcde6b31` |
| `services/llm/checkpoints.ts` | 修改 | 19563 | `0956216311ea5c15a8ba00a137f3d3ea65507ea6885734b6a8e68b615cc5a755` |
| `services/llm/knowledge-planning.ts` | 修改 | 16732 | `5b4f8cbdd0313c4793c7be77944f861da947c56d361f2b67f7ca5fdad253ef29` |
| `services/wiki/metric-compare.ts` | 新增 | 28544 | `c6f3aad26a88c679c843134799e33ffefeeeaaa359962e390860d4064adde333` |
| `services/wiki/render.ts` | 修改 | 17688 | `1cd3aa670b984027f0288bb33272b97cfad5b971cfd7ed733f409b8f830cd477` |
| `services/wiki/template-fields.ts` | 修改 | 14718 | `bb90c40a39412387b6df428931977ba23e4efb41a59fa65f0f762e84f15b48bd` |
| `tests/fe01-api-barrel.test.ts` | 修改 | 7080 | `00e0483518f377a9b070ea744a43ca879aba588df967fd0129dc3c11bcdc6f1a` |
| `tests/fmcg01-metric-compare-ui.test.tsx` | 新增 | 37518 | `1d4c9733d91213b39dfb9e69afc06d9eb874ff12a4943acde351377fdd857123` |
| `tests/fmcg01-metric-compare.test.ts` | 新增 | 34447 | `57125f46e142cf559f65f3c7cabf54f606cee59b76d213dd9d15da9be37e01a7` |

## 完整生产构建指纹

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `dist/aipm-mark.svg` | 710 | `69a5954a1822d7c2e2aba8afca5009238a56d2616364c35cb3b28c3dd9f1fab5` |
| `dist/assets/AutomationPage-CZk5Lgpu.js` | 71917 | `cd97af074d38a87494f6758ca85cca1e12e99e3f8cacb96407e71fbd3be6097a` |
| `dist/assets/AutomationPage-DXkGS5AI.css` | 25273 | `6438bc8d07c07f67c2e545bf512cfa3a2dfdef984a6a45a0db5e7d1693d881bf` |
| `dist/assets/DraftReviewPage-n08x5UvO.js` | 101442 | `55eb4c7ce0f95a861b82498b56dd945a8d247652135f21e0a7f5cabbc58e288d` |
| `dist/assets/FormalNoteReader-B2irmfBH.js` | 1126 | `8768d8bd9bbdf26eedc931502492ca19adbac1c5aa7409c77f72b841173b46a0` |
| `dist/assets/KnowledgeWorkflowPage-CyKbJ5Gy.js` | 9619 | `a19c192bbe2abcfd71f43e9f3317281517c6815386380ec5669f9837d2405c28` |
| `dist/assets/MeetingPage-Dm7VUGGi.css` | 20799 | `3f0af706939789e9ce4667297620ff994dcc6638038d5cd1c320f09c08b68ac0` |
| `dist/assets/MeetingPage-DwFPffMQ.js` | 62586 | `180c2c1562815eb11c49266026bacd3292fdea1d59794c3744215d9e3ba84235` |
| `dist/assets/NewsPage-D8ZnR0mL.js` | 43242 | `7af8da0487c5671ed97c79ad9b2f4377eb1be69e63fd90f6572b0b7c0bf3dd53` |
| `dist/assets/ProductBlueprintPage-B-Pnqnq6.css` | 5814 | `ea16e04e85dd484984b964a2334c1b6dde9bda2c96ef17d40474fc8c128248ba` |
| `dist/assets/ProductBlueprintPage-CQtTosA2.js` | 93548 | `947f97bd27a2933e912a99679595721ba3779c21e111c0dd8c4317b7ae6e945e` |
| `dist/assets/PromptLibraryPage-BulEAXwx.css` | 12766 | `230fd47ca278ad96c9f819ba2521ac5129441d0baf57a6aa6e4f6759e3927589` |
| `dist/assets/PromptLibraryPage-C8Mkiksr.js` | 68144 | `439cba010a293dd75ec3bb99da811ff33925bdc59c14991a3d6b2204b1941700` |
| `dist/assets/RawPage-DTp6bOrf.js` | 78694 | `f6df09afe9d8f69fb41ac84ea25ce7b2fd7d3fe54c5e436165e1d6db957dfd21` |
| `dist/assets/SettingsPage-AyWnJvJK.js` | 11122 | `0592f06801c3b798dcbe986f55899aedc26455f82bfd4c7fb91834815a61ae89` |
| `dist/assets/WikiPage-61Ljcius.css` | 35605 | `ab0cf62f6b6da03f492a17b4e97b8d969de6171e0db85ecc7b2b1333ebfc0660` |
| `dist/assets/WikiPage-DgYnYp9W.js` | 128428 | `4c11ec25202ceb7f27195de576963f7eddfac43f7b089b5471f02a28cbe074d5` |
| `dist/assets/WorkItemsPage-CdJE5WEV.js` | 53336 | `3712860904582f1cd919e74c1d0111467557342f3fd068ba8238e7db0fa9dde1` |
| `dist/assets/index-CONpDmqS.css` | 88546 | `637df31033b72e5653346982c5ac66e79225a8e7dd95869689c44c01fe92f99d` |
| `dist/assets/index-DUi7rjEO.js` | 119680 | `e5aa3b5afc90c3f7f58d3cbf7d67f3d03eea02e9b927a595a5abaa017f86ab14` |
| `dist/assets/index-DimLrvoQ.js` | 474102 | `3ab1e9879ebf7ac2a8455b9ba7473967bae283df1ce140bc70bb262261fcc0fd` |
| `dist/assets/structured-note-LLyT-T1U.js` | 3794 | `c5ff378aa1156102f4f4525f217d99143899110fb1ba12b0e8580dd58f5139f8` |
| `dist/assets/template-fields-Bu0fcme5.js` | 2798 | `0d0396221b85f578c7bec968dc7acc1de1c6114b3460892ae169b1f987f3b38d` |
| `dist/assets/types-D7Wcub3q.js` | 522 | `e9f5c9f4c846a563c109da167cff39e33fff9dd82ebac28be06ba496b5f1598f` |
| `dist/assets/useRawRecord-CY8XoDuw.js` | 771 | `be5d3570375ddf97daf43328d357f228f8c652d4eb950c62c0a65deb34d62e28` |
| `dist/assets/work-items-BeiXrvVo.js` | 698 | `fe34ec5503f8325aad1a8d9966bbf64bc7ef43468af45f77f09f049b3e78ac97` |
| `dist/icons/sources/aihot.png` | 11220 | `0d1a020140feab2944182f844afc55f5a45d6c4b247339fa47fd8ce2a3692e39` |
| `dist/icons/sources/anthropic.png` | 2946 | `3934dfa68cda8736d74a81e34118d7ffb988cdfb1933d37ca183418702dccbc3` |
| `dist/icons/sources/huggingface.png` | 11814 | `1afb18b32366b2d941567d01cad703d8d5e8a56661ddaefb0f393f491a6f0c24` |
| `dist/icons/sources/karpathy.png` | 22768 | `4feb1155415564a6445758ff6ea73b97c6783ca74f52c8c883c5567f97f35587` |
| `dist/icons/sources/kpmg.png` | 3050 | `ecd0872449f558d9632c85d8569952e50754e0d330bc6b518d61847d6d0c5fb4` |
| `dist/icons/sources/mintel.png` | 1955 | `032e0480c711d783b342af4262462cf168e002d2a2ea0a01b28fc54a08a45887` |
| `dist/icons/sources/nbs.png` | 675 | `5e683a3e6adbbb8d3c5aec03bf53047658ddf544378d79137d65915228c35e7e` |
| `dist/icons/sources/niq.png` | 3036 | `bc3e608a8d3f3b37a4e10b5e999857c0755b345b2a99c88eef8bb6985e01151f` |
| `dist/icons/sources/openai.png` | 4046 | `67abf4c3e08b06cfb4f132425c64c3ea9a36e1ccfad3c4874670ea9ad0e8b74f` |
| `dist/icons/sources/pwc.png` | 3152 | `ac77b83cbaff8f1aaafee1b8002acd075664c5a17a1a6114f5ba38154f16215f` |
| `dist/icons/sources/simonw.png` | 34175 | `40c2fa7d7bc3c8870a4c038235ade1987c8abf3d14b660eabffe28a336ccf773` |
| `dist/icons/sources/worldpanel.png` | 1223 | `dc35f0695858b752f8cb41ad68b0ec46de3f6ef85aeae2f0b456f0c74ea9da87` |
| `dist/index.html` | 536 | `e382692e1c7d3158cd881270e78149de5874aa55fbfb58aa834f33e0c1ce9f90` |
