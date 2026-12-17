# SEARCH01 施工报告

## 施工范围与状态

- 基线 `main @ d186962f70ec717323fce68e18d0c4ffdf08a118`。首次施工时的任务卡指纹 `76ee0d4955085a76c72e574ac7c63b8ec7ad3ba3d76582005f893634bf8f7cef`。
- 为使 `services/workspace/visibility.ts` 可交接且纳入格式门禁，Git 与 Prettier 各增加针对该源码目录的忽略规则例外。
- 施工配置 `gpt-6.2-sol` / `high`。仅在任务指定开发副本施工，工作树保留变更，HEAD 仍为上述基线。
- S1-01 的施工自测与 S1-02 的离线指标见下文。SEARCH01 批次待独立产品与技术验收。

## S1-01 快搜与周计划

- 快搜摘要仅含 `kind`、`id`、`title`，周标题只投影周键。快搜和周计划共用来源可见性检查。构想同时检查 Studio 批量采纳、Raw、Wiki、工作事项和验证关联。首页最近使用同样复核构想可见性，因此历史指针无法绕过这些检查。
- 5 个预览接口按对象返回最小字段，先设 `Cache-Control: no-store` 并校验本机来源。非法标识、目标不存在、受限或缺链分别验证。Raw 检查器与 Wiki 详情补齐同等前置保护。周预览跨所有原记录按 `scheduledWeek` 聚合，剔除三类不可见关联后仍返回有效空视图。
- 周计划保留既有 `weeklySummaries()` 契约。写操作先验证数据完整性，链接与 AI 来源必须通过可见候选检查。只读、幂等重放及写后投影在生成任务、逾期任务、历史及预警前过滤受限项。对应源记录与版本按原规则保存，既有受限任务未因投影被删除。
- 顶栏和快捷键可打开快搜。分类计数与列表状态独立，预览可返回保留搜索词与分类，撤权立即清除旧命中。七类直达沿用页面自身的最近使用记录，接入取消和 Studio 忙碌守卫，离开周计划时清理其 URL 参数。

## S1-02 调前证据与冻结

调优前原脚本 `node --import tsx scripts/eval-core02-heldout.ts` 实测 **8/10**。留出夹具逐字节锁定，SHA-256 `d87ac5d4337eac558471c3c860af5e827aaaa24aec7d16a2b7cbed044d6a4249`。

| 既有失误 | 调前 queryGroups 的顺序（原始 coverageWeight） | 词项 df | FTS 候选与调前判断 |
| --- | --- | --- | --- |
| 摇篮货架巡检时看什么 | `[摇篮 货架]:4`、`[巡]:1`、`[巡 巡检 检]:2`、`[检]:1`、`[检 检时 时]:2`、`[时]:1`、`[时 时看 看]:2`、`[看]:1`，均为非泛词。 | `摇篮:1, 货架:1, 巡:1, 巡检:1, 检:1, 检时:0, 时:0, 时看:0, 看:0` | 候选「摇篮货架」命中前四组，调前权重合计 10.161780。阈值 11.864645，首块被过滤。 |
| 薄荷仓的消防预算是多少 | `[薄荷]:2`、`[仓]:1`、`[消防]:2`、`[预算]:2`、`[多少]:0`，最后一组为泛词。 | `薄荷:0, 仓:1, 消防:0, 预算:0, 多少:0` | 候选「桦木仓补签」只命中「仓」。短问句阈值为 0，误返回该页。 |

调前先复现 8/10 并初采词组、df、候选和阈值，于 **2026-12-15T07:59:08.1340426Z** 落盘并记录合成夹具 SHA-256 `1f29910fe89be1123b82197473427bcfe04604095617af900caceb3249549b97`。当次 `git diff -- services/search config/fmcg-synonyms.json` 为空。冻结后、检索代码首改前，用实际的 `namesInQuery` 补核了第一题的标题保护分词与阈值，表中为补核后的基线数据。合成夹具包含 12 篇可见 Wiki、两篇受限 Wiki 和一份通过正式会议 Raw 登记 API 物化的合成受限来源。传递受限页仅靠问答派生字段的 `wikiIds` 回指已受限 Wiki。两个冻结指纹均在回归测试中复核。首次运行合成评测前已完成检索调优和既有短词混排回归，之后未调整词典、命中规则、阈值或合成样本。

覆盖计量仅作用于无指定页的独立问句并保留门店事实路径。使用原字符跨度、语料 IDF 和碎片衰减，连续双字独立参与匹配，重叠跨度仅取同一位置最强权重。长短问句共用覆盖门槛，候选需支持实体之外的多字属性，问句的显式否定、条件与数量约束保留在证据校验中。保留共享索引分词与 `intl-zh-v3`。

| 评测 | 实测 |
| --- | --- |
| CORE02 留出集 | **10/10**，同一冻结夹具。 |
| 合成正例 | **10/10**，仅首块通过 UTF-16 逐字引文检查。FN 空。 |
| 合成负例 | **10/10** 零召回，普通负例 8/8。FP 空。 |
| N09、N10 | **2/2** 预过滤命中并被真实溯源拦截，过滤后 records、chunks、context 均为空。敏感哨兵各 0 次。 |
| 零召回问答 | 10/10 返回 `insufficient`，`attempts = 0`，`citations = []`，mock `complete` / `stream` 均 0 调用。 |
| Wiki Batch 3 补充评测 | F1–F5 全部通过，受限候选未进入上下文与 mock 请求，外部请求 0。 |

**历史 25 问：未验证。** 本轮隔离环境没有获准且哈希相符的历史快照。

## 实测命令与结果

执行使用 Node `v24.18.0`。产品服务和数据写入隔离于 `os.tmpdir()`。运行入口清除继承的 `FMCG_LLM_*`、`EMBEDDING_*`，配置文件指向隔离目录中不存在的文件。离线评测与浏览器网络均限制在本地或进程内，产品真实 LLM 和 Embedding 请求均为 **0**。

| 命令 | 结果 |
| --- | --- |
| 定向运行（见下方完整命令） | 三个新增测试文件与重点回归共 **92/92**。 |
| `npm.cmd run check` | `typecheck`、`format:check` 通过，lint 0 error，guard 0 违规。默认并发测试 **1358/1364**。六个既有 `llm-http.test.ts` 用例等待子服务启动超时。测试子进程还持有失败夹具的 mock 监听，结束该进程后收集到首轮完整汇总。 |
| `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 --test-reporter=dot tests/*.test.ts tests/*.test.tsx` | 同一全量范围 **1364/1364**，退出码 0。 |
| `npm.cmd run build` | 通过，Vite 转换 775 个模块并刷新根目录 `dist/`。最终改动的 `server/index.ts` 与 HTTP 测试另经 Prettier、ESLint 和定向运行验证。 |
| `npm.cmd run hygiene` | 通过，最终仓库根目录临时目录 0。 |
| `node --import tsx scripts/docs-link-check.ts`、`git diff --check` | 通过，Markdown 相对链接断链 0，diff 空白错误 0。 |
| `node --import tsx scripts/eval-core02-heldout.ts` | **10/10**。 |
| `node --import tsx scripts/eval-wiki-batch-3.ts` | **5/5**。 |
| `node --import tsx scripts/eval-search01-qa.ts` | 正例 **10/10**，负例 **10/10**，受限 **2/2**，泄露 **0**。 |
| `node scripts/core02-edge.mjs`（本进程配置 `NODE_OPTIONS=--import=tsx`） | Edge 双视口通过，含真实抽屉和本地 mock SSE。首次直接运行在 Node strip-only 模式遇到 TypeScript 参数属性加载错误，补齐运行环境后按同一脚本复跑。 |
| `node --import tsx .scratch/search01-edge.mts` | 自测临时脚本复用 HTTP 隔离夹具，在已构建的生产服务上通过双视口。脚本及临时数据已清理。 |

任务卡列出的 `tests/llm-knowledge.test.ts` 在基线缺失。定向运行纳入现有 `llm-flow.test.ts` 与 `provider-knowledge-reasoning.test.ts`，并由全量运行覆盖现有 LLM HTTP 和知识问答套件。

```text
node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/search01-quicksearch-http.test.ts tests/search01-quicksearch-ui.test.tsx tests/search01-qa-retrieval.test.ts tests/core02-metadata.test.ts tests/flow01-continuity-ui.test.tsx tests/home01-today-ui.test.tsx tests/home01-today-http.test.ts tests/pb01-store.test.ts tests/pb06-document.test.ts tests/search-runtime.test.ts tests/search-sqlite-index.test.ts tests/llm-flow.test.ts tests/provider-knowledge-reasoning.test.ts tests/fe01-api-barrel.test.ts tests/fe01-router.test.tsx tests/ux01-motion-ui.test.tsx tests/ux03-workspace-ui.test.tsx
```

## 真实 Edge 自测

使用真实 Microsoft Edge 通道，现有 CORE02 脚本报告版本 `159.0.4402.55`。独立浏览器上下文仅允许隔离生产服务的回环请求。

| 视口 | 直达并写入最近使用 | 受限预览拒绝 | 周计划读取 | Prompt / Studio 守卫 | pageErrors / consoleErrors / 意外 httpErrors / externalRequests |
| --- | --- | --- | --- | --- | --- |
| 1440 × 900 | 7/7 | 4 条 403 | 3 条落地读 200，空周预览 200 | Prompt 取消 1，Studio 同页取消 2，Studio 忙碌拦截 1 | 0 / 0 / 0 / 0 |
| 390 × 844 | 7/7 | 4 条 403 | 3 条落地读 200，空周预览 200 | Prompt 取消 1，Studio 同页取消 2，Studio 忙碌拦截 1 | 0 / 0 / 0 / 0 |

- 桌面键盘与顶栏入口均可打开，窄屏从顶栏开启并隐藏快捷键提示。验证 `全部` 加七类过滤、动态计数、零结果及清空。两视口校验顶栏、面包屑、抽屉和文档无横向溢出。
- 每类验证网络预览投影、预览期间最近使用存储逐值不变、返回搜索框回焦和保留词与分类、直达后主页恢复该目标。摘要与浏览器搜索列表零受限哨兵，周摘要无目标字段。跨原始周的可见顺延任务在目标周出现，受限任务在预览和落地三条接口中零泄露。
- Prompt 在取消导航后保留编辑内容和抽屉。Studio 已加载目标构想后，取消同页切至另一构想或周计划都保留编辑态。忙碌状态用浏览器本地拦截的一条模拟流验证，无请求发送至真实模型。各视口验证浏览器存储无搜索词、正文和受限 ID，并检查离开周计划后的查询参数。
- 有意的 403 用独立 HTTP 请求断言。结束后关闭 Edge，停止隔离服务，清理自测目录。

## 双路验收返修（2026-12-15）

- S1-01 自测通过。快搜和快速记录均以 32px 渲染并等高对齐。快搜使用透明底、较淡边框和 500 字重，普通态前景与画布的实测对比度为 4.83:1。悬停变底色，键盘聚焦显示 3px 轮廓。
- S1-02 自测通过。问答证据校验覆盖新增的计量与周期单位、否定和上下界表达。识别数量时排除连字符编号的数字尾段。条件从句优先用逗号划界，无逗号时使用已索引的实体名或显式转折位置，缺少这些线索时按原句边界处理。证据句须包含条件词组，识别出结果部分的词项时还须在同句命中该部分的词项。共用分词、索引词项、版本和两份冻结夹具保留原样。
- 新增独立 SQLite 回归，验证周期、否定、上下界、五种条件引导词、有无逗号、条件与谓词分句时的排除，以及匹配证据和普通问句的首召。

| 返修后实测命令 | 结果 |
| --- | --- |
| 上文 17 份定向测试命令 | **93/93**，失败 0 |
| `npm.cmd run typecheck`、`npm.cmd run format:check`、`npm.cmd run lint`、`npm.cmd run guard` | 均通过，lint 0 error、755 条 warning，guard 0 违规 |
| `npm.cmd run build`、`npm.cmd run hygiene` | 构建 775 模块并刷新根目录 `dist/`，卫生检查通过 |
| `node --import tsx scripts/docs-link-check.ts`、`git diff --check` | 均通过 |
| `node --import tsx scripts/eval-core02-heldout.ts` | **10/10**，夹具 SHA-256 见下表 |
| `node --import tsx scripts/eval-wiki-batch-3.ts` | **5/5**，外部请求 0 |
| `node --import tsx scripts/eval-search01-qa.ts` | 正例 **10/10**，负例 **10/10**，N09/N10 **2/2** 拦截、受限泄露 **0**。FN、FP 均为空，mock `complete` 和 `stream` 调用均为 0 |
| `node scripts/core02-edge.mjs`（`NODE_OPTIONS=--import=tsx`） | Edge 两个视口均通过，包含抽屉和本地 mock SSE |
| `node --input-type=module -`（临时 Playwright 探针经 stdin 执行） | 真实 Edge `159.0.4402.55` 双视口访问生产服务，实测如下 |

| 视口 | 快搜与快速记录计算高度 | 文档滚动宽度（抽屉关闭 / 打开） | 顶栏 / 面包屑 / 抽屉滚动宽度 |
| --- | --- | --- | --- |
| 1440 × 900 | 32 / 32 px | 1440 / 1440 px | 1152 / 108 / 489 px |
| 390 × 844 | 32 / 32 px | 390 / 390 px | 390 / 108 / 389 px |

两个视口的顶栏、面包屑和抽屉滚动宽度均等于各自可见宽度。浏览器探针记录的外部请求、页面异常、console error 和 HTTP error 均为 0。隔离数据位于 `os.tmpdir()`，浏览器、回环服务和临时数据均已清理。真实 LLM / Embedding 请求均为 0。

两项返修施工自测均通过。SEARCH01 整批结论待独立产品与技术复验。历史 25 问未验证。HEAD 仍是上文基线。

新增回归文件 `tests/search-runtime.test.ts` 的 SHA-256 为 `303959f44de2df79760598fb897861b51c3d354ef85014bf3d673e8cd6f7f5aa`。下表原有 51 项已逐项刷新，包含更新后的任务卡与生产构建资源。

## 交付文件 SHA-256

文件清单包含施工改动、生成的生产入口与 Vite 资源、原任务卡及两份锁定夹具。报告自身 SHA-256 由交接消息提供。

| 路径 | SHA-256 |
| --- | --- |
| `.gitignore` | `cc73b9e543ddd539989b6d10c35c9550254c602ba16d9b2e4395778b258eae8b` |
| `.prettierignore` | `693b358ca2d5d1b8889a9b47025fa741d534456fbf7b5d57a31dca69a1022ffa` |
| `app/App.tsx` | `85f86820b5d2ff550bb97009096932cc7656f6ce2c4da67cdf85687448978c83` |
| `app/api/search.ts` | `3263a58b5540b15b19fabb0f3f151a36df7b0b9b30519d79c5d88a895ae07fa3` |
| `app/components/Icon.tsx` | `1add6cebe9ab9e898acd2397390ac59b6066c0ee57f59a84ec634a0ad3fd51ab` |
| `app/components/InspectorDrawer.tsx` | `53848ef1d647f02b3a6a4984e6f99478dfea593da341f811a4ac2aa7c81e981e` |
| `app/inspector.css` | `3e76f5279c4a76b684003ebd0c327b9da8ea2b5c44de6f72937ccab377eafac3` |
| `app/styles.css` | `2313f1c09dc0c49cf3aa9811fba6640020ce04b9ce002dbe79ccfffe0f5c3be5` |
| `config/fmcg-synonyms.json` | `c78228b6216f620842fe4d5e3c8921a040b67f3d0b92ccc4a39c4af5fb376ecb` |
| `dist/assets/AutomationPage-DXkGS5AI.css` | `6438bc8d07c07f67c2e545bf512cfa3a2dfdef984a6a45a0db5e7d1693d881bf` |
| `dist/assets/AutomationPage-vTCOnRxG.js` | `74e5e88ecb43a71d265253cb55b43acf6bcb5725609e42b6eff5cc4c9123a7a8` |
| `dist/assets/DraftReviewPage-BMkjWkSh.js` | `053d5061e748bcc3fbea37628543bdf8df6f7a5c56d8d8596589ab253c84423a` |
| `dist/assets/FormalNoteReader-BO9fPmM5.js` | `230af0bbbbcc37bae0f55167ffbc31053446459edfc3569a879440db5a186270` |
| `dist/assets/KnowledgeWorkflowPage-DLaM5RWR.js` | `66c0b72b9a924c13d538e655444255c112ddef3bbfbd68f6031a88482be5665f` |
| `dist/assets/MeetingPage-BL1BAlB0.js` | `bbc9dcb5a1e1583bce8f7898c38b5b183f488f6a7091d51941cf62cb838ca367` |
| `dist/assets/MeetingPage-Dm7VUGGi.css` | `3f0af706939789e9ce4667297620ff994dcc6638038d5cd1c320f09c08b68ac0` |
| `dist/assets/NewsPage-DvSOr8QJ.js` | `8cab354a9afd400092d164fab5b59338803e794d85b6cfb71256e77ca497265b` |
| `dist/assets/ProductBlueprintPage-T9vatY_E.js` | `b690632b8b9339374dc2b3c9b9627e0912aaebeb7b8104623b1b7eb11adb6b90` |
| `dist/assets/ProductBlueprintPage-tNhfIlD2.css` | `68238096345be385efa9bc32584853ea2244c0c9a3a9b18c60dfe26b4b475f9f` |
| `dist/assets/PromptLibraryPage-B2RcqYHH.js` | `077e452c3f5331c2a01e6f6520bb9109d567eb68a0f484fe783e1e382298782f` |
| `dist/assets/PromptLibraryPage-BulEAXwx.css` | `230fd47ca278ad96c9f819ba2521ac5129441d0baf57a6aa6e4f6759e3927589` |
| `dist/assets/RawPage-_S6ONOVc.js` | `027cea7b5df8317c09d12d54f32601161aa2f5c1bd258df4b460dbf354313533` |
| `dist/assets/SettingsPage-DCGICIbZ.js` | `ec38f2f70f0041c3d9890596c53c019a2da2751dd701cdd1d436f7771c02d25a` |
| `dist/assets/WikiPage-Bg_7Kg3M.js` | `5406ffe08ea13ef0ef2ea84a2340cbf49610d57a2cc8a50ed64211ae0e219d5c` |
| `dist/assets/WikiPage-CWcJT6Rx.css` | `97be1811d506cc08bf1de51e428dfa70b4fa561fec0c3fea019c72ec2df31286` |
| `dist/assets/WorkItemsPage-DY-KCvcj.js` | `b5cc804194b2f1448f923e8e01e50bf1692022e40671fae62413716e41a01b36` |
| `dist/assets/index-CKsLVl7c.js` | `1ec3a12dfffc197cd740a90e5326938190754a16e5015114f333632016c3cc17` |
| `dist/assets/index-CONpDmqS.css` | `637df31033b72e5653346982c5ac66e79225a8e7dd95869689c44c01fe92f99d` |
| `dist/assets/index-CWrFKqTO.js` | `982645154235b780a499cf34f52df5759240d5a36eb5605060ff8747a6f530b7` |
| `dist/assets/structured-note-BGNPbIW2.js` | `099d2e7e773f3ad483b4bcebb720c657db87db04d8c490f32037b24f23938047` |
| `dist/assets/template-fields-mILv-scj.js` | `a3d83928648a97d028ea3ffa5e0ffcc29e8383d39b0cf8bae0e0aa387abf0ce1` |
| `dist/assets/types-D7Wcub3q.js` | `e9f5c9f4c846a563c109da167cff39e33fff9dd82ebac28be06ba496b5f1598f` |
| `dist/assets/useRawRecord-DdfB8Xuk.js` | `2d10e0067f836a308e56a8849bf05cf7063680d3efd27e358b7663b9a2db803a` |
| `dist/assets/work-items-BdB78SlD.js` | `906e6e483bd4580296bb123737e12685cad7fd4cd15c73d12a62ae48ccd8aa17` |
| `dist/index.html` | `43915b3fd41e8026271dba7db3cbb23cdfa9b5a062c970b9999ec644e20094f5` |
| `docs/handoffs/SEARCH01-20261215-task.md` | `e038f7861b3a9c8aaa7dc86dd23c25e48f7986e291c32802239a4728a50b68b8` |
| `evals/cases/qa-retrieval/synthetic-v1.json` | `1f29910fe89be1123b82197473427bcfe04604095617af900caceb3249549b97` |
| `evals/fixtures/core02-heldout.json` | `d87ac5d4337eac558471c3c860af5e827aaaa24aec7d16a2b7cbed044d6a4249` |
| `scripts/eval-search01-qa.ts` | `57e2ab806d6dd3db9914992ad906390147f0853dfc75fa45f0993f5b9b39895d` |
| `server/index.ts` | `1491340c73b9909803e1104de086c31c950fd695dabf4796bc6cfb70c0a5ebb7` |
| `server/workspace-search-api.ts` | `d416c8a93f7b8ec7d5611e0a65e89b46debf5f126e586c2961828e0ab3eccb06` |
| `services/product-blueprints/store.ts` | `1734844e73ab4c02f8aeb15058b96fa134b822b07d3b00f9f2297bdc935f67dc` |
| `services/search/fts-retriever.ts` | `861620cf65ba9b75d9e8bf9d9886a177614ea1788f07892e6cea35f9ce40de25` |
| `services/search/tokenizer.ts` | `6d9e4248596ed554ae40919044780d3abf543a8c0c65bb4ebe79e5a6da9e56da` |
| `services/weekly-plans/sources.ts` | `74f08f22b3ad32bcb3afa5c1e49b0136dd51f2cde2e50e47e5c7b9a51968a003` |
| `services/weekly-plans/store.ts` | `d51c50269b0cf49991db7e83ed0310f365f33901e2bee2389a486ec84a572e3d` |
| `services/workspace/visibility.ts` | `ad30990268b03b1b6a4e4cc2b59b31630c23050fde0b32ce6e8f64216304e37c` |
| `tests/fe01-api-barrel.test.ts` | `9058d38cfc211ece5c144db6b01107ceec64a29c75b53bd2e537458c630a2cb2` |
| `tests/search01-qa-retrieval.test.ts` | `d40b6b6737acdc647f129d9879ccb67c29f263d9fd7c1240ab7c7ac0850a0a49` |
| `tests/search01-quicksearch-http.test.ts` | `8dc1f4b0ffc83439334751a5431ab5db6f661e140856dd30be4d88cc8488d529` |
| `tests/search01-quicksearch-ui.test.tsx` | `1d82b0aad3a1e21bf942f4dff82f30ea1762db256a2d5cece828b56ea22e91e5` |
