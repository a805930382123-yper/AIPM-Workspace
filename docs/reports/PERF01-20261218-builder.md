# PERF01 施工自测报告｜2026-12-18

- **施工基线** `main @ 8ace407400c9c984e6a1ce32fcab15c23564dc61`。交付为 `<CLEAN_REPO>` 的工作树差异与生产构建。
- **分工** 方案与总协调为 Antigravity，定稿前由独立 Antigravity 与 GPT-6.3-Astra Medium 审阅。施工为委派配置 `gpt-6.2-sol / high`，沿用任务卡 L3、A 标准 `1/2/1/0 = 4`。本报告记录施工自测，批次结论待独立产品与技术验收。
- **施工结论** P1-01～P1-04 自测通过。

## 实现

- Wiki GET 支持 `summary=true`、`limit=1..100`、分类与全文关键字组合，统一在序列化时移除摘要正文。首页、知识库与关联选择入口使用摘要，Wiki 详情继续按需加载。原全量响应与 API barrel 130 项运行时导出通过回归。
- 首页按 4 秒、自动化 7 个轮询实例按 3 秒调度。隐藏事件取消定时器和在途请求，恢复事件立即刷新一次。代际令牌隔离已取消回调，前台短暂失败后继续轮询。
- 周计划使用现有 Blueprint、Raw、Wiki 投影和一次 WorkItem 扫描，复用单次请求内的来源判定。合法受限与损坏分开处理，损坏优先。Studio 采纳与验证事项的血缘参与核验。`blueprint_meta` 升级文件戳并增设血缘字段。周计划来源路由保留 200 与 errors，详情、当前周和写入保留来源错误口径，周文件损坏保留存储错误口径。

## 同协议 HTTP 基准

实际命令为 `node --import tsx scripts/bench-opt-http.mjs --baseline-only` 和 `node --import tsx scripts/bench-opt-http.mjs --baseline-json=<TEMP_DIR>/before.jsonl`。改前以冻结基线产品代码运行升级脚本。改后在构建通过后运行同一脚本。每个规模 3 个独立临时目录冷启，每路在第三个实例预热 1 次、测量 20 次。固定产品时钟，递归排序 JSON 对象键并保留数组顺序。Raw 摘要的正文长度独立核验后再参与规范化。文件读取统计 Node 文件系统探针计数。

| 规模 | 改前 3 次冷启动 ms | 改后 3 次冷启动 ms | 中位数 ms | 变化 | 冷启动读取中位数 |
| --- | --- | --- | ---: | ---: | ---: |
| 1x-Current | 4153.56 / 4260.02 / 4884.06 | 4709.49 / 4290.49 / 4028.78 | 4260.02 → 4290.49 | 0.72% | 725 → 725 |
| 10x-HeavyPM | 12919.98 / 14707.46 / 16457.10 | 12529.69 / 11970.79 / 13999.89 | 14707.46 → 12529.69 | -14.81% | 5145 → 5145 |

| 规模 | 路由 | 改前 P50 / P95 ms | 改后 P50 / P95 ms | 字节 | 读取中位数 | 跨版本摘要 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| 1x-Current | `/api/raw?summary=true` | 14.60 / 15.64 | 14.60 / 15.82 | 5028 → 5028 | 7 → 7 | 一致 |
| 1x-Current | `/api/raw/11111111-0000-4000-8000-000000000001` | 14.67 / 15.73 | 14.76 / 16.28 | 26310 → 26310 | 1 → 1 | 一致 |
| 1x-Current | `/api/wiki` | 21.20 / 42.31 | 13.49 / 27.45 | 734652 → 734652 | 12 → 12 | 一致 |
| 1x-Current | `/api/weekly-plans/current` | 257.67 / 308.34 | 14.32 / 17.18 | 18254 → 18254 | 593 → 28 | 一致 |
| 1x-Current | `/api/stats` | 15.34 / 16.71 | 15.07 / 16.96 | 1433 → 1433 | 22 → 22 | 一致 |
| 1x-Current | `/api/home/today` | 294.34 / 388.87 | 18.33 / 31.13 | 850 → 850 | 616 → 51 | 一致 |
| 1x-Current | `/api/wiki?summary=true&limit=4` | — | 15.06 / 16.66 | 2957 | 12 | 新增 |
| 1x-Current | `/api/wiki?summary=true` | — | 13.02 / 14.36 | 70182 | 12 | 新增 |
| 10x-HeavyPM | `/api/raw?summary=true` | 13.01 / 14.88 | 12.65 / 14.08 | 75588 → 75588 | 7 → 7 | 一致 |
| 10x-HeavyPM | `/api/raw/11111111-0000-4000-8000-000000000001` | 15.15 / 16.16 | 14.60 / 15.88 | 26310 → 26310 | 1 → 1 | 一致 |
| 10x-HeavyPM | `/api/wiki` | 65.67 / 91.69 | 73.74 / 87.41 | 7350524 → 7350524 | 12 → 12 | 一致 |
| 10x-HeavyPM | `/api/weekly-plans/current` | 906.82 / 1003.11 | 63.18 / 73.75 | 26738 → 26738 | 2558 → 68 | 一致 |
| 10x-HeavyPM | `/api/stats` | 14.93 / 17.64 | 15.03 / 17.95 | 1435 → 1435 | 22 → 22 | 一致 |
| 10x-HeavyPM | `/api/home/today` | 945.28 / 1034.29 | 76.30 / 100.75 | 993 → 993 | 2636 → 146 | 一致 |
| 10x-HeavyPM | `/api/wiki?summary=true&limit=4` | — | 14.25 / 17.09 | 2918 | 12 | 新增 |
| 10x-HeavyPM | `/api/wiki?summary=true` | — | 24.27 / 34.40 | 702854 | 12 | 新增 |

10× 周计划 P50 改善 93.03%，P95 改善 92.65%，读取减少 97.34%。首页四项摘要为 2918 B，满足 32 KiB 上限。共享路由 12/12 次跨版本 SHA-256 比对一致，单次运行内各路由的 20 个样本也保持一致。

共享路由规范化摘要如下，改前与改后各项相同。

| 规模 | 路由 | SHA-256 |
| --- | --- | --- |
| 1x-Current | `/api/raw?summary=true` | `73710f77f99125785fd3a96c610f8418a652f3e33bca67a38b19daace72b683c` |
| 1x-Current | `/api/raw/11111111-0000-4000-8000-000000000001` | `3e27778256308d9092098db31339b3cbfbe379ce602d3b73cbed69409b79a0f6` |
| 1x-Current | `/api/wiki` | `bd846422102982e983fc48f662a83f9f5432d1e0c172efce437b9fa055806e49` |
| 1x-Current | `/api/weekly-plans/current` | `8103eb2b66ad9b1eeaed76aa7fbe0dc3dbc114b75495edbcbfc1a6e1b0d731dc` |
| 1x-Current | `/api/stats` | `48683d3a3fdbea3ec210c457701825d47d77a25d0a2d5f3297369ee461c54d5e` |
| 1x-Current | `/api/home/today` | `eeadaa15ddfc75c79fca20fa73d095c67964cf96b415eb549c72b6e7b1dd50d9` |
| 10x-HeavyPM | `/api/raw?summary=true` | `165d71c67fee38421f0d0ce3d0a397f725972ae092e8be2a829519aa10a76e0d` |
| 10x-HeavyPM | `/api/raw/11111111-0000-4000-8000-000000000001` | `3e27778256308d9092098db31339b3cbfbe379ce602d3b73cbed69409b79a0f6` |
| 10x-HeavyPM | `/api/wiki` | `f5fbe0460cbd0e8fce1157d22fe0e8302119a1381b51aaa715048dba31bd9a39` |
| 10x-HeavyPM | `/api/weekly-plans/current` | `813166efd0ff6d6128158a5ae9df1862feee2ae7a5509fa3ba952fb54cb40bd1` |
| 10x-HeavyPM | `/api/stats` | `83a4fb2790061fb77852e721c72d4bb592c9f5d4c740465904515ed0cd577921` |
| 10x-HeavyPM | `/api/home/today` | `735623fbec2d8d03332bea8440a9eea80207bd3e39c6314b13c8d324bc36481b` |

## 验证门禁

| 检查 | 实际命令 | 结果 |
| --- | --- | --- |
| 定向回归 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=2 $files`，$files 按下方列表展开 | 136/136，失败 0，跳过 0 |
| 全量测试 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/*.test.ts tests/*.test.tsx` | 1369/1369，失败 0，跳过 0 |
| 类型 | `npm.cmd run typecheck` | exit 0 |
| 格式 | `npm.cmd run format:check` | exit 0 |
| Lint | `npm.cmd run lint` | 0 error，755 条存量 warning。对比 35 个触达模块，新增 0 项 |
| 仓库守护 | `npm.cmd run guard` | exit 0 |
| 工作区卫生 | `npm.cmd run hygiene` | exit 0，根目录临时目录 0 |
| 文档链接 | `node --import tsx scripts/docs-link-check.ts` | exit 0 |
| 差异检查 | `git diff --check` | exit 0 |
| 生产构建 | `npm.cmd run build` | exit 0，生成 39 个 dist 文件 |
| 双规模 HTTP | `node --import tsx scripts/bench-opt-http.mjs --baseline-json=<TEMP_DIR>/before.jsonl` | exit 0，12/12 共享路由摘要一致 |
| 真实 Edge 10× | `node --import tsx scripts/bench-opt-http.mjs --edge --scale=10x` | 2/2 个视口通过 |
| 真实 Edge CORE02 | `node --import tsx scripts/core02-edge.mjs` | 2/2 个视口通过，回环流式模型 2 次 |

前期并行运行出现既有测试的服务启动超时。报告使用定向复跑与单独运行的全量复跑结果。

定向范围为 `perf01-*`、`home01-*`、`homeui01-*`、`lifeos-l3-home-ui`、`lifeos-l4-guidance-ui`、`pb01-*`、`pb02-*`、`pb03-*`、`pb06-*`、`search01-*`、`ux02-home-auto-ui`、`fe01-api-barrel`、`fe05-wiki-split`、`fe07-automation-polling`、`wiki-selection`、`app-navigation`、`uifix01-ui`、`uifix02-ui`、`uifix04-ui`、`fe03-prompt-split`、`prompt-ui`、`core02-metadata`。

| Edge 验证 | 版本 | 视口 | 首页摘要 B | 隐藏时长 / 新候选请求 / 恢复刷新 | pageErrors / consoleErrors / httpErrors / externalRequests |
| --- | --- | --- | ---: | --- | --- |
| 10× 首页 | 159.0.4402.55 | 1440×900 | 2918 | 9000 ms / 0 / 1 | [] / [] / [] / [] |
| 10× 首页 | 159.0.4402.55 | 390×844 | 2918 | 9000 ms / 0 / 1 | [] / [] / [] / [] |
| CORE02 | 159.0.4402.55 | 1440×900 | — | — | [] / [] / [] / [] |
| CORE02 | 159.0.4402.55 | 390×844 | — | — | [] / [] / [] / [] |

运行使用 `<TEMP_DIR>`、不存在的 `FMCG_LLM_CONFIG_FILE`、清理继承的 `FMCG_LLM_*` 和 `EMBEDDING_*`、Node 回环连接限制及 Edge 外站代理阻断与请求拦截。真实 LLM 和 Embedding 请求 0。CORE02 仅使用回环模拟服务。10× Edge 通过原生标签页触发浏览器可见性变化。

## 文件 SHA-256

任务卡指纹核对通过。下表包含全部差异文件与任务卡，构建文件单列。报告自身指纹随交接回传。

| 文件 | SHA-256 |
| --- | --- |
| `app/api/wiki.ts` | `cf9665dd0eacb7bc988bb069543a0f80c0dedaf39cb1c84c18a597de99d580fa` |
| `app/components/WikiInspectionPanel.tsx` | `0f571a9e2fbdd4ad3217352dc1b2397b7bfe6e288dc292ee9e0940c38f054489` |
| `app/hooks/visibilityPolling.ts` | `81ebc62f10b030866d80d6f53f7badb7596e8cc2a1517a3ae1d55c4367ea2baa` |
| `app/pages/HomePage.tsx` | `5d126e19082c2bdc23411dd07ec1bf7c68de1db72e68808a9d3275c1eb4cdc1c` |
| `app/pages/PromptAiWorkbench.tsx` | `c2448c72fc6fc976f7e46c27b8921247cf97530a3301b617bd52afe724c4a5b7` |
| `app/pages/RawOutcomeReview.tsx` | `c1ad87a0b02a090106a24e40ea658671269b71394e80e3742e605980f093a1d7` |
| `app/pages/automation/useAutomationPolling.ts` | `9bf48c53d7ab4a0325be863739e54f90277bf9c7c0ad27736bbfe64c87c36b81` |
| `app/pages/prompt/PromptEditor.tsx` | `3c3d9486093e13ada883af9a40a68bfc250c7da5ac4833bf7118a00943492f62` |
| `app/pages/prompt/usePromptLibrary.ts` | `4c32bf56f939b8677f1a11f2f075f3487a7b91f3242d861141986c5725dd3f80` |
| `app/pages/raw/SynthesisDialog.tsx` | `8b88ee3bc6e0ebbaa6c2a0af89ae80b666ec1ab17142de5d654ca77e8d01d4a6` |
| `app/pages/raw/useRawSelection.ts` | `bbe2d6ad6d0c0c22af27c43232aec18bfc7b9143af1aa496b6b51189f89c98f4` |
| `app/pages/wiki/WikiDeleteDialog.tsx` | `d8b0050da6ed985da7d6eb404d00ae573adccc7f4c976de6e29147a820ba312e` |
| `app/pages/wiki/useWikiWorkspace.ts` | `e07f3cec197106dc2b2e568eced2f34cc9c980bd9cd6ff1a48def5d9bf458c00` |
| `docs/handoffs/PERF01-20261217-task.md` | `42309579f61fc04acc1f3f53e2d1c5d4f9c58dc168e2161c420d0d167485d466` |
| `scripts/bench-opt-browser.mjs` | `f9f8213f2520ba052899e660db972402a3c87938427c0a876d6d51bdfde737db` |
| `scripts/bench-opt-http.mjs` | `30c7bcd704cd7acd2512c2da10668221aad435f2caeea0db33523578fd691287` |
| `scripts/bench-opt-seed.mts` | `737a2058ec74a90c8c3f58a4dc3dc12dfe07d6d9b3e9b6d595588031cc71f137` |
| `scripts/core02-edge.mjs` | `5024a1ca3f5a1a1755476a3862ab2fa99e0e9f28b5ad1f8b6730480d9dbafdc8` |
| `server/index.ts` | `62148d36d16a81f2618fe56206590f8e85fce50f786275482a5a1c6df0c78be8` |
| `services/product-blueprints/store.ts` | `39479c5ab19d7b1c596d1af618519ee86f719f313475f36adc316a38b18073cd` |
| `services/weekly-plans/sources.ts` | `bb59e3d258e9b5a9a9eaadca916255bca44cbbc4fdd9158ee9e381111624a926` |
| `services/weekly-plans/store.ts` | `30d8376ccd7704bab22f14d4966a0a3e3cc35f8e80862d1437f5c77e91400144` |
| `services/workspace/visibility.ts` | `e3ee3b666dca33007c918bc3cf903e2c164ffc319e2f416b01c4fbd18f346f5c` |
| `tests/app-navigation.test.tsx` | `db21856301f21c2aad390e8bf1c35df895ea7dd4a969633a1dedcbf1a65b5cb0` |
| `tests/fe03-prompt-split.test.tsx` | `309f49e8795c9660a27057e80596840a90cf29f82b3332a7d75b450fdd9eed20` |
| `tests/home01-today-ui.test.tsx` | `3959e9c7f1f454b3a6527e49c037fe78006c6c53a8837b670bfd5090383d9fd1` |
| `tests/homeui01-ui.test.tsx` | `79d711060a5891d255706bab5165036bd73e1d37db391ef6148ef3790d9d19d9` |
| `tests/lifeos-l3-home-ui.test.tsx` | `5663450373120005daa009121646c16c000f912d70aad126832ac1a9107bb04b` |
| `tests/lifeos-l4-guidance-ui.test.tsx` | `06fc84c4c6ffd3ec1ae0fad141b4f426dbce6eea672b08f5cfd51982bc9157de` |
| `tests/perf01-polling-ui.test.tsx` | `c8e966ee2aed25f8c55706373582448b793098fe1fa01245d479b45b986fcbb6` |
| `tests/perf01-weekly-sources.test.ts` | `695453243d38c64a5f1c12636c883760754c39b36aaae67d47353e24e7f3bc94` |
| `tests/perf01-wiki-summary-http.test.ts` | `c774ce10014c1e0029d8e5f9385deb73644b21c23c1d4da7da34f3807d2c3f94` |
| `tests/prompt-ui.test.tsx` | `3e1204734c7dab0281845ceea3c7c80b966c4bf6bdc8af3a536f472b44221d8c` |
| `tests/uifix01-ui.test.tsx` | `0c4e827a5a0deff1ca6bcd0ae87e0d7ae5b0ec5a8cab8efefb74ce8398ea7cfa` |
| `tests/uifix02-ui.test.tsx` | `efd1e06a50dd7f97bc2c22daf41c6bceb43c7c1680d631c35eab2e84c6727479` |
| `tests/uifix04-ui.test.tsx` | `4cc80dfdeb235938f163cc49182ea62aa39c00c9939a965b023b69a3b5f45efd` |

### 生产构建

| 文件 | SHA-256 |
| --- | --- |
| `dist/aipm-mark.svg` | `69a5954a1822d7c2e2aba8afca5009238a56d2616364c35cb3b28c3dd9f1fab5` |
| `dist/assets/AutomationPage-DXkGS5AI.css` | `6438bc8d07c07f67c2e545bf512cfa3a2dfdef984a6a45a0db5e7d1693d881bf` |
| `dist/assets/AutomationPage-gxSRDIYs.js` | `502fd300c353b9ee23dd5bf06c380be1e5bba001dcd6cfa2d5f11756a4b99a5c` |
| `dist/assets/DraftReviewPage-RPt21eci.js` | `34b55645251273c2a152139a70a5edc7f9c8636b597c304ee4bf838d637bbac1` |
| `dist/assets/FormalNoteReader-D4emuUIn.js` | `6cadbe623df98b731131d318f0b91779956ef34ad3f4428e6f138ed3de664e90` |
| `dist/assets/KnowledgeWorkflowPage-lHDyPafV.js` | `11d4293c5f2d0d5ffcc761d51ccd66307f6edc3143673d194fa2a6e84329d60b` |
| `dist/assets/MeetingPage-CdPTjtbQ.js` | `35bc76f26b6aa31ea6aab8af22a6ad0f6041e7b690bc77dfd9f5290bab54dc42` |
| `dist/assets/MeetingPage-Dm7VUGGi.css` | `3f0af706939789e9ce4667297620ff994dcc6638038d5cd1c320f09c08b68ac0` |
| `dist/assets/NewsPage-CfON4ZGk.js` | `12e5d486fe36b61afe7cd685ee6ffa065b42ebd5d3fa472e955e4f99798d73a5` |
| `dist/assets/ProductBlueprintPage-DDiU0YQJ.js` | `cd9d8b9d20b6fe4f5e363d39b23c41cabd45cf84f956e194dec92b4eaaf83b9e` |
| `dist/assets/ProductBlueprintPage-tNhfIlD2.css` | `68238096345be385efa9bc32584853ea2244c0c9a3a9b18c60dfe26b4b475f9f` |
| `dist/assets/PromptLibraryPage-BrOMax2c.js` | `a0e832e4f5c1e434f1832cf30475e86ed72207e840e0c6493485758c6051e4a7` |
| `dist/assets/PromptLibraryPage-BulEAXwx.css` | `230fd47ca278ad96c9f819ba2521ac5129441d0baf57a6aa6e4f6759e3927589` |
| `dist/assets/RawPage-BEp-InKH.js` | `5e3bd20f6f45fa90a1609a0efa13619562669f85f83a64741395467e1a90f4ff` |
| `dist/assets/SettingsPage-CJ0V7OEv.js` | `619f652e8eee98fe0f239c8237e3d8c3c7ecf195545063386280182a0da5ac78` |
| `dist/assets/WikiPage-BdgqbIpP.js` | `e963339ccfbe8f4edd6bdeecac807eb2da0885e0d1e8e62410d6770501afc558` |
| `dist/assets/WikiPage-CWcJT6Rx.css` | `97be1811d506cc08bf1de51e428dfa70b4fa561fec0c3fea019c72ec2df31286` |
| `dist/assets/WorkItemsPage-DA_lhTpw.js` | `33ac24850309a00fd52a1540b99eac09892027608f8a7b719147b07878df5ca1` |
| `dist/assets/index-CONpDmqS.css` | `637df31033b72e5653346982c5ac66e79225a8e7dd95869689c44c01fe92f99d` |
| `dist/assets/index-DSqsPFuR.js` | `8404ab4e2f8a29522ed02b9b388ecd50cd46bb95577a3c23145b03589e2900fd` |
| `dist/assets/index-Dnn4Ms6J.js` | `2b2375fc8a562d1b431ad13f978972d4201aa314277707bae73235714a85cde7` |
| `dist/assets/structured-note-ChQSa_JW.js` | `d2a4a2a914bf623af5b5af9d654500f42ae1dbd2ac5e65850a55db6eb9011ba1` |
| `dist/assets/template-fields-mILv-scj.js` | `a3d83928648a97d028ea3ffa5e0ffcc29e8383d39b0cf8bae0e0aa387abf0ce1` |
| `dist/assets/types-D7Wcub3q.js` | `e9f5c9f4c846a563c109da167cff39e33fff9dd82ebac28be06ba496b5f1598f` |
| `dist/assets/useRawRecord-MuN25173.js` | `c80620562c709ee537b566aa083d517c2a9ed33ff99e284848d105f720869eb0` |
| `dist/assets/work-items-CMsWkS_d.js` | `bedf683f0ad69779f4b629dd767b4446934d580c667ca40d1e85c5c63fb42968` |
| `dist/icons/sources/aihot.png` | `0d1a020140feab2944182f844afc55f5a45d6c4b247339fa47fd8ce2a3692e39` |
| `dist/icons/sources/anthropic.png` | `3934dfa68cda8736d74a81e34118d7ffb988cdfb1933d37ca183418702dccbc3` |
| `dist/icons/sources/huggingface.png` | `1afb18b32366b2d941567d01cad703d8d5e8a56661ddaefb0f393f491a6f0c24` |
| `dist/icons/sources/karpathy.png` | `4feb1155415564a6445758ff6ea73b97c6783ca74f52c8c883c5567f97f35587` |
| `dist/icons/sources/kpmg.png` | `ecd0872449f558d9632c85d8569952e50754e0d330bc6b518d61847d6d0c5fb4` |
| `dist/icons/sources/mintel.png` | `032e0480c711d783b342af4262462cf168e002d2a2ea0a01b28fc54a08a45887` |
| `dist/icons/sources/nbs.png` | `5e683a3e6adbbb8d3c5aec03bf53047658ddf544378d79137d65915228c35e7e` |
| `dist/icons/sources/niq.png` | `bc3e608a8d3f3b37a4e10b5e999857c0755b345b2a99c88eef8bb6985e01151f` |
| `dist/icons/sources/openai.png` | `67abf4c3e08b06cfb4f132425c64c3ea9a36e1ccfad3c4874670ea9ad0e8b74f` |
| `dist/icons/sources/pwc.png` | `ac77b83cbaff8f1aaafee1b8002acd075664c5a17a1a6114f5ba38154f16215f` |
| `dist/icons/sources/simonw.png` | `40c2fa7d7bc3c8870a4c038235ade1987c8abf3d14b660eabffe28a336ccf773` |
| `dist/icons/sources/worldpanel.png` | `dc35f0695858b752f8cb41ad68b0ec46de3f6ef85aeae2f0b456f0c74ea9da87` |
| `dist/index.html` | `c8deeb2518c3f66bb2dc5fcf3d470c4d4fd0609f2aef3cc1cfba043f7616f49b` |
