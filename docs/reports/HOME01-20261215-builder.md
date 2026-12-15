# HOME01 施工报告

本轮交付 H1-01 至 H1-03，施工派发配置为 `gpt-6.2-sol` / `high`，Task ID 为 `task_7ca804b6b7f9`。任务卡定级为 L3，Codex 工程侧评分为 1/2/1/0，共 4 分，对应已完成双路方案审查的 A 标准。工区为 `<CLEAN_REPO>`，基线和交付 HEAD 均为 `main @ 14d47300fb42a3cfd6bba14ebbd31bdc4607066d`。

## 施工结果

- **H1-01** 首页统一渲染五个来源桶，用实时周任务和工作事项去重，按逾期与阻塞、今日到期与进行中、待审与待验证排序。实时跟进和验证校验完整 Raw 来源。来源读取失败后可重试对应桶，重试跨上海自然日则全量刷新。旧行动事项读取和版本预检保留原接口。今日工作清单、周计划和继续上次工作先于资讯、运行状态、知识动态、概览及更多工具呈现。
- **H1-02** 在七个模块成功打开对象时记录轻量指针，最多写入 10 条，首页最多显示 6 条经服务端实时复核的记录。校验涵盖 Raw、Wiki 递归来源、工作事项全部 Raw、构想来源、会议保密级别、周计划文件与 Prompt 关联来源。Prompt 定位使用历史条目中的目标 ID，构想、会议及周计划沿用各自的查询键。首页筛选和 Tab 状态由 App 会话保留。
- **H1-03** 可用的周计划任务关联可前往工作事项及对应构想分区。切换构想时检查未保存的输入。历史周回顾跟随已打开的周，重复请求可切换已挂载的回顾。未来周禁止生成。为让首页的周计划读取绕开写入队列，周计划 `current(now)` 直接读取快照并沿用原有投影规则。
- **回归适配** FLOW01 继续检验 Studio 草稿只驻留会话内存，并将浏览器持久化的断言收紧到最近使用指针的三个字段。UIFIX02 继续检验首页读取状态、资讯草稿入口、统计卡滚动与筛选，将其夹具和断言对齐新的今日接口及「待审草稿」分类。

## 验证记录

Windows PowerShell，Node `v24.18.0`。运行器在 `os.tmpdir()` 下创建独立 `<TEMP_DIR>`，设置 `FMCG_DATA_DIR`，把 `FMCG_LLM_CONFIG_FILE` 指到不存在的文件，清除继承的 `FMCG_LLM_*` 与 `EMBEDDING_*`。最终检查运行器限制 Node 连接到回环地址，模型响应来自现有测试替身或显式注入的回环 Provider。Edge 浏览器拦截非同源请求。产品真实 LLM 请求 **0**，真实 Embedding 请求 **0**。

| 实际命令 | 退出码 | 结果 |
| --- | ---: | --- |
| 下方 14 文件定向命令，4 并发 | 0 | 60 通过，0 失败，0 跳过 |
| `npm.cmd run check`，首轮默认并发 | 1 | 类型、格式、lint 和 guard 通过。全量 1,355 通过，2 失败，0 跳过，失败为 FLOW01 的零 localStorage 条目断言和 UIFIX02 的旧首页读取与筛选断言 |
| 下方 FLOW01、UIFIX02 定向命令，分别执行 | 0、0 | FLOW01 10 通过，UIFIX02 5 通过，均 0 失败、0 跳过 |
| `npm.cmd run check`，修正后默认并发 | 0 | 类型与格式通过，lint 0 错误、755 告警，guard 0 违规。全量 1,357 通过，0 失败，0 跳过。生产构建通过 |
| `npm.cmd run build` | 0 | 独立生产构建通过，供 Edge 自测使用 |
| `node --import tsx .scratch/home01-edge.mts` | 0 | 生产构建、真实本机 API 和 Edge 双视口通过。单源错误由首个今日接口响应注入，恢复由实际单源接口完成 |
| `npm.cmd run hygiene` | 0 | 根目录临时目录 0 个，临时文件 0 个，0 B。已清理自测夹具、日志和回放产物 |
| `git diff --check` | 0 | 差异空白检查通过，施工文件和报告使用 UTF-8 LF，`core.autocrlf=false` |

```text
node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/home01-today-http.test.ts tests/home01-today-ui.test.tsx tests/homeui01-ui.test.tsx tests/lifeos-l3-home-ui.test.tsx tests/pb02-ui.test.tsx tests/pb03-ui.test.tsx tests/ux02-home-auto-ui.test.tsx tests/app-navigation.test.tsx tests/auto02-actions.test.ts tests/fe01-api-barrel.test.ts tests/fe01-router.test.tsx tests/prompt-ui.test.tsx tests/pb01-ui.test.tsx tests/pb04-ui.test.tsx
node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/flow01-continuity-ui.test.tsx
node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/uifix02-ui.test.tsx
```

HTTP 新用例使用回环 Express 和真实存储验证单源重试、七类复核、已读和暂缓不遮盖实时待办，以及上海时间 `2027-01-03 23:59:59.999` 至 `2027-01-04 00:00:00` 的 `2026-W53 → 2027-W01` 切换。DOM 新用例验证桶替换、筛选与计数、非 404 错误、最近使用清理、返回筛选、Prompt 目标切换和历史周回顾。

| Edge 视口 | 页面宽度 | 文档滚动宽度 | 自测结果 |
| --- | ---: | ---: | --- |
| 1440×900 | 1440 | 1440 | 3 条待办，逾期在首位，两类提醒去重，失败来源单独恢复，暂缓草稿、直达与回顾通过 |
| 390×844 | 390 | 390 | 同一场景通过，今日工作清单位于资讯与运行状态之前 |

两个视口均记录 `pageErrors: []`、`consoleErrors: []`、`httpErrors: []`、`externalRequests: []`。浏览器通过一次点击打开最近工作事项，返回首页时今日到期筛选仍保留，从历史周任务可分别打开构想、事项与对应历史周回顾。

## 交接边界

H1-01 至 H1-03 施工自测通过。HOME01 批次整体待独立 Antigravity 产品验收与独立 Codex `gpt-6.3-astra` / `medium` 技术验收。施工工作目录限定在 `<CLEAN_REPO>`，隔离测试数据位于 `<TEMP_DIR>`。E 盘文件写入、修改和删除为 0。Git 暂存区为空，提交、推送、合并与 Git 配置写入为 0。任务卡在施工前已是未跟踪文件，施工指纹表仅列本轮新增及修改的文件。

生产入口 `dist/index.html` 的 SHA-256 为 `846986d17f9630d7b35a6427f6ae4fe1f0cc34dafd013fc3c870187ae4a295ff`，入口引用的脚本和样式均存在。

## 交付文件 SHA-256

| 文件 | SHA-256 |
| --- | --- |
| `app/api/home.ts` | `38694684d9ddbc46cef083ccb602066cfca89a0ed7aeeccaf0716b0dae4558b6` |
| `app/App.tsx` | `f7ac337c772e828547350c23a54bf16456adeb7d5309b1a1823b5f9fc085c2fb` |
| `app/components/PeriodReview.tsx` | `1b483c75c60c346cc56d7631ffa91c954fec1221c0fa47bb813cd9ffae750b54` |
| `app/home.css` | `ae3d2828acd98c39ff9e4d6a0f6e70d23a8a2e361cf7075dd9048bb1bafc20a1` |
| `app/pages/home/recentTargets.ts` | `28bd27c3099d2d8baa4d56e9e296b2cc12d68ba92b4d347b67aeac51f2d515f4` |
| `app/pages/HomePage.tsx` | `76c579fa9680d40bddbcfe8b19e0dc78446b47d128df05f63f3f3f0304eb0f0f` |
| `app/pages/MeetingPage.tsx` | `d7217ba0b2c2c12308c41c409fd86c5b67204aa8a7abc2da2a2d4faaefd64625` |
| `app/pages/product-blueprint/BlueprintWorkspace.tsx` | `9a3c46bf6cf78ff3b2987d6b498fab5cd30bb8e9054fc20aca8961fb3643cc20` |
| `app/pages/ProductBlueprintPage.tsx` | `aebb1b263a99848f07406ac8e36820699ac2d3e2cf39c57bcfa1296240688466` |
| `app/pages/prompt/usePromptLibrary.ts` | `fd7d5fc46a4a33a1288723945b216a561226b392e92410d570b67cffe923003f` |
| `app/pages/PromptLibraryPage.tsx` | `4e5a9d8923d8d7161d6ce2298271cc41c0005187905c6862a9fca0e1dea66f55` |
| `app/pages/RawPage.tsx` | `b47af6f0f3eff0d35bc39a949b6602b83bc2885b6290418895ea623af81748aa` |
| `app/pages/weekly-plan/TaskList.tsx` | `b627e2b44fde1566ed2fffb25c98b1655b9ab46c577cf86f2654bf63baa981ef` |
| `app/pages/weekly-plan/WeeklyPlanPanel.tsx` | `1cf0ed4bb27c85ddf45277de7d877e0ed4581bd6627df3e0eaa11bab50da4f6f` |
| `app/pages/WikiPage.tsx` | `bde4fac283a7cc564f8ffb5c8b47df99acaba380460e48bf2f399a80e7102c57` |
| `app/pages/WorkItemsPage.tsx` | `7820ec5b781edf66e7cc6c0bbd4f46bebe1c945b75f9bf3f00a20833cf799c74` |
| `app/router/useAppRoute.ts` | `468fba455936e13d32147f1e5edb271dd8f2cf48a080b82e956b91ab985aa072` |
| `server/home-api.ts` | `c39d4ee96b014271099189752855ff20752146ce8fccfbad063ff938134a49cd` |
| `server/index.ts` | `89d2927033a3a0f3bf39b9804c1a506d90a87b8ef198709fdfb1a4662765e6c2` |
| `services/home/today.ts` | `939f6150843c2a95b9001c851c56b4bb2ecf73172fa0e0d6d21481cbd203e09d` |
| `services/home/today-model.ts` | `d660e42a02f21e3dd87290d5366f6bfbf2783baf352c2b4f5d390c30d152f0af` |
| `services/product-blueprints/store.ts` | `53c223d07df47a4c56250ed89dcb62e150c9709a4c91469cb98682f638b79396` |
| `services/weekly-plans/store.ts` | `3863af30cdc9e8a4d060e92e222b4f0bccbf1e82f9d6a9488c9ce89b7853baf4` |
| `tests/fe01-api-barrel.test.ts` | `52c11dfc529f925c7b9c5e81c01435cf84731fea8e1565db72d08fd63b40ce1b` |
| `tests/flow01-continuity-ui.test.tsx` | `7a203905a2150a7b7c8b0456bbd04f3a9889007f7acc01412d23a6fc316a5b00` |
| `tests/home01-today-http.test.ts` | `178ddf705274cfa5452a219dc8d131fa2685df70e195c8e848d36ca87cae2f98` |
| `tests/home01-today-ui.test.tsx` | `1e18d63d113faefe4d448c687e32e0b80fd8588baa11eae21431f6f6f5043503` |
| `tests/uifix02-ui.test.tsx` | `ca863efb8710ee9c0a50cb527321cc5585f859410cff19cc0d25f5ec045ac3e0` |
