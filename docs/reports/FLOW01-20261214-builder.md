# FLOW01 施工报告

施工范围为 F1-01、F1-02、F1-03。派发配置为 `gpt-6.2-sol` / `high`。任务卡定级为 L3 / B，评分 1/2/2/0，涉及跨模块流程及权限与恢复风险。工区为 `<CLEAN_REPO>`，基线与交付时 HEAD 均为 `main @ cd07f2b141c558c8f02b49ec8f6135693c6c9eb6`。源码与测试由本次工作树差异及下表指纹标识。

## 施工结果

- **F1-01** 审阅、工作流、Prompt 的来源入口接入侧边预览。抽屉切换时清除旧正文，恢复外层滚动、输入焦点和选区。维护核验单独走只读请求。App 在整页离开前保护未保存输入，取消浏览器后退时恢复完整历史条目。Prompt 已复制当前正文、库内即时操作和成功结束审阅保持原有交互。
- **F1-02** Studio 以会话内存按构想保存未提交输入，按轮次保留勾选和引文修正。构想内联创建迁移快照并继续原流。v2 轮次列表按更新时间加载，兼容无时间戳记录，显示空取消轮次的恢复入口。历史读取逐轮复核来源，受限轮次只返回脱敏摘要。旧版轮次修正只读，采纳仍使用服务端版本冲突门禁。
- **F1-03** 知识库问答通过请求 ID 恢复，前端串行只读轮询，切换历史时继续跟踪原请求。历史先复核来源再限量，独立定位最近可访问的成功答案。已受理的流断连后继续落盘，服务启动时将未完成的执行和保存状态收敛，保留已落盘的回答与保存检查点。
- **兼容性** 前端 API 桶维持 130 个运行时导出，旧问答 `/current`、问答详情与 Studio 采纳响应契约由定向回归覆盖。Quick Capture 只有在路由成功时才关闭结果弹窗。审阅页面独立挂载仍可按其原回调行为工作。

## 交付边界

本轮施工与本地自测结果见检查表。FLOW01 整体由协调者安排技术及产品独立验收，返修后的双视口 Edge 自测记录见下方，批次签收待独立复验。已保留本轮生产构建 `dist/`。本轮各文件和 Git 操作均以 `<CLEAN_REPO>` 为工作目录，旧目录及旧数据没有施工写入。Git 暂存区为空，未提交、推送、合并或更改 Git 配置。

## 验证记录

Windows PowerShell，Node `v24.18.0`。每次测试运行在 `os.tmpdir()` 下新建独立 `<TEMP_DIR>`，对测试进程设置隔离的 `FMCG_DATA_DIR` 与不存在的 `FMCG_LLM_CONFIG_FILE`，清除继承的 `FMCG_LLM_*` 和 `EMBEDDING_*`。测试运行器只允许 Node 的回环连接。需要模型响应的现有回归使用测试显式注入的 fixture 或回环 Provider。4 并发复跑将旧测试固定的依赖缓存目录重定向到 `<TEMP_DIR>`，为移除继承 Node 参数的旧服务器夹具恢复回环限制。全程产品真实 LLM 请求 **0**，真实 Embedding 请求 **0**。

| 实际命令 | 退出码 | 结果 |
| --- | ---: | --- |
| 定向命令见下方 | 0 | 80 通过、0 失败、0 跳过，包含新增 FLOW01 用例及指定回归 |
| `node --import tsx --import ./tests/support/css-stub.mjs --test tests/app-navigation.test.tsx` | 0 | 3 通过、0 失败、0 跳过，覆盖抽屉对旧导航测试的兼容 |
| `node --import tsx --import ./tests/support/css-stub.mjs --test tests/rawedit01-ui.test.tsx` | 0 | 3 通过、0 失败、0 跳过，覆盖独立挂载编辑态离页保护 |
| `npm.cmd run check`，首轮默认并发 | 1 | 类型、格式、lint 与 guard 通过。全量 1,344 通过、3 失败、0 跳过，本轮构建阶段未执行 |
| `npm.cmd run check`，修正后默认并发 | 0 | 类型和格式通过，lint 0 错误、752 告警，guard 0 违规。全量 1,347 通过、0 失败、0 跳过。生产构建成功 |
| `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/*.test.ts tests/*.test.tsx` | 0 | 1,347 通过、0 失败、0 跳过，WORK01 HTTP 通过 |
| `npm.cmd run hygiene` | 0 | 根目录临时目录 0 个，临时文件 0 个，0 B |
| `git diff --check` | 0 | 差异空白检查通过。32 个源码和测试文件均为 LF，`core.autocrlf=false` |

首轮全量失败分别为旧 jsdom 中的抽屉事件构造器不匹配、独立 Raw 编辑器的污态返回回调被触发、WORK01 隔离 HTTP 服务未在等待窗口内就绪。前两项已修正并通过单独回归，WORK01 在修正后的默认并发运行重新通过。新增用例合计 11 项，包括 8 项 UI 和 3 项真实本地 HTTP。测试根目录、日志、回放和命令临时文件均已清理，旧测试目录中的既有文件保持原状。

定向测试命令如下。

```text
node --import tsx --import ./tests/support/css-stub.mjs --test tests/flow01-continuity-ui.test.tsx tests/flow01-continuity-http.test.ts tests/uifix01-ui.test.tsx tests/prompt-ui.test.tsx tests/lw02-boundaries.test.ts tests/lw02-main.test.ts tests/pb06-studio.test.ts tests/pb06-http.test.ts tests/pb06-document.test.ts tests/pb01-ui.test.tsx tests/pb04-ui.test.tsx tests/ux03-workspace-ui.test.tsx tests/wiki-review-http.test.ts tests/fe01-api-barrel.test.ts tests/fe01-router.test.tsx
```

首次施工构建入口 `dist/index.html` 的 SHA-256 为 `62393ccb32c73371f50e2ac87626629dc34c1ea0a18145ab05d7a26978392521`。已检查入口所引用的 JavaScript 与 CSS 文件存在。

## 双路独立验收后的定向返修

本轮仅修复验收提出的三项阻塞。问答子页重新显示时，已选历史会先移除缓存正文，再按 ID 重新核验，同时刷新已跟踪问答和最近成功答案。历史记录返回 403、409 或 404 时，界面提示来源受限或缺失，并显示可访问的最近成功答案。

本页发起问答后，进度由 NDJSON 流推进，等待 POST 返回持久化结果后才发详情 GET。提交在落盘前中断时保留请求 ID，供返回问答页只读恢复。已有跨页恢复用例继续覆盖首次落盘的短时 404 和零额外 POST。维护草稿的 `pre.draft-rendered` 保留换行、允许长句折行并限制在容器内。

| 返修自测命令 | 退出码 | 结果 |
| --- | ---: | --- |
| 上述 15 文件定向命令，追加 `--test-concurrency=4` | 0 | 82 通过、0 失败、0 跳过。新增两项 UI 用例，HTTP 用例补验流起始事件 |
| `npm.cmd run typecheck` | 0 | TypeScript 检查通过 |
| `npm.cmd run format:check` | 0 | 文件格式通过 |
| `npm.cmd run lint` | 0 | 0 错误、753 告警 |
| `npm.cmd run guard` | 0 | 0 违规 |
| `npm.cmd run hygiene` | 0 | 根目录临时目录、临时文件均为 0 |
| `npm.cmd run build` | 0 | 生产构建成功，最新 `dist/` 保留在仓库根目录 |
| `git diff --check` | 0 | 33 个源码与测试文件及本报告均为 LF，`core.autocrlf=false` |
| `node .scratch/flow01-repair-edge.cjs` | 0 | 生产构建经 Edge 双视口自测，使用同源合成 HTTP 夹具 |

Edge 自测结果如下。两档视口均在等待首个流事件及其后拉取流片段期间向本次请求发送 0 次详情 GET，问答各发送 1 次 POST。重新显示选中的较早历史时，预期 403 后旧正文清除，最近可访问的答案可见。

| 视口 | 页面 scrollWidth | 预期 403 | 意外 HTTP 错误 | 意外控制台错误 | 页面异常 | 外部请求 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1440×900 | 1440 | 1 | 0 | 0 | 0 | 0 |
| 390×844 | 390 | 1 | 0 | 0 | 0 | 0 |

回归使用独立 `<TEMP_DIR>`、不存在的模型配置、清除继承配置及回环网络约束。真实 LLM 与 Embedding 请求均为 0，临时运行器与测试数据已清理。上述三项施工自测通过，FLOW01 整体待双路独立复验。

返修构建入口 `dist/index.html` 的 SHA-256 为 `c188c585980f20cce3767cbd205816df55562e0eec228f8d7ccab8f74bcc476b`。

## 源码与测试指纹

下表覆盖最新工作树中的 30 个修改文件和 3 个新增源码或测试文件。派发前已有的任务卡不计入。本报告的 SHA-256 由本轮 Orca 交接提供。

| 路径 | SHA-256 |
| --- | --- |
| `app/App.tsx` | `0fdc5e28958ec853cb01c275d97f29daf3690fd153a7380498542b70fa6418c2` |
| `app/api/llm.ts` | `4314917788b4b8d81de36a23d66f7bb9a33f575a9505d225cddbe255abfdea31` |
| `app/api/product-blueprints.ts` | `5fdd123eecd9d33b3e9dd931cc0d50da99b15ccfaee4bd0f28a426a6d91ddfc8` |
| `app/api/wiki.ts` | `4859c56e5db03a12e46deb3bd2d6fdca4fdf04c4b1b820e1620236cc33428dc2` |
| `app/b04.css` | `a4fa74d41094eeceb412b62e9276dd81dd48894fe380a3466b43681d6e09dfb6` |
| `app/components/InspectorDrawer.tsx` | `739f6f2a804c3909d196a4521abacb74638c416b4e7de4a9aa87034d03ee1b3c` |
| `app/components/PromptFeedback.tsx` | `fcda625d622aa24b5644648c312a4e0adf36ae0c4d7e0eab939662a6e89dd4cf` |
| `app/components/QuickCaptureDialog.tsx` | `63076b6c4743edc6bfc3c626350c09420d4e745ee35ffcebf68738c9139c1205` |
| `app/components/WikiQuestionPanel.tsx` | `354ba66b81b737ceb1705e79fa363d3e6277ecb73a1e934a9a092b01c8eec98f` |
| `app/pages/DraftReviewPage.tsx` | `4e567c5affb0e0496b96e224c1b543f8b79d1951b823c8b99aef94576d9312dd` |
| `app/pages/KnowledgeMaintenanceReview.tsx` | `fb921698dc14893f9739897ce0ce04b671057c79571b9e3cafbc4d1d617557aa` |
| `app/pages/KnowledgeWorkflowPage.tsx` | `8340f8aaa30150c751a1970a3245a09213509d9b63719e9effccf2849ad0b6b7` |
| `app/pages/ProductBlueprintPage.tsx` | `1ab736d4260f347266fd89fc85ab696de99f0e1cbb0fa4b38b295eede356da35` |
| `app/pages/PromptAiWorkbench.tsx` | `c9904e2ba2d39319b820382f6d3b787554929f5eabe6c143ebfea5b913bec2bc` |
| `app/pages/PromptLibraryPage.tsx` | `3bfbcac820d9eaef7feaa050a7300b87ff3ec602229d0dbf8f0c516f9acb8072` |
| `app/pages/RawOutcomeReview.tsx` | `ff59de4c2320665bb06558ced8486a6d27255a83e904fe558a2064feb5a4b2f2` |
| `app/pages/WikiPage.tsx` | `f805111c2fec57b0abc65f39527891e6210ccd7372fd7d0b06672026671568c5` |
| `app/pages/draft-review/DraftPageEditors.tsx` | `90eb40d1c6a66a12833b3e31966836af9b314d27965f2d816cbaa113c4cbe684` |
| `app/pages/draft-review/draftReviewModel.ts` | `26fa0f1f2049a33ec17491fa8bc55cd98c1f4eb372f1ab50b839b4253a8fa677` |
| `app/pages/draft-review/useDraftReviewState.ts` | `e32297039e507ec8f40d7157eb06c7b350eb965277ef80a9d1cd45c674aecfcc` |
| `app/pages/product-blueprint/BlueprintWorkspace.tsx` | `5a0b47880c329993a5128e8a0bf9b0698de2d62f35b2d4577e37b6b3bbb34986` |
| `app/pages/product-blueprint/StudioPanel.tsx` | `4858ae6f428bb521e5881725b00493f5200857f9c2c9ee5bcd615e24f84ca2b2` |
| `app/pages/product-blueprint/studioSessionStore.ts` | `a58e58c8cfbae7545bc8f7399ae0eaed202064adff8879e356b2d575e3ac44cf` |
| `app/pages/prompt/PromptDetail.tsx` | `df33d8ff933843ca1040543d455f728b4dd86f8c023f66ba9dd3a05f3c1185e8` |
| `app/pages/prompt/VersionDetail.tsx` | `9b5f938b83ff3caef102e40dfeb83b8c7a64b2a3fab31dc39de328372d0d7f77` |
| `app/pages/prompt/usePromptLibrary.ts` | `15670b0abaf46c2914180dd1e3aab8608bfaae4fcac0692473ca053ecb2ca51b` |
| `app/pages/wiki/useWikiWorkspace.ts` | `57ce15400fa00286e93160c18944e9ee8065ce60c8dccb91d5ec4c49cf8f1bbd` |
| `server/knowledge-api.ts` | `178e81e7df5a31ff88452408855476a332304ef996c6be547f1dafc4ef774251` |
| `server/product-blueprints-api.ts` | `2d063c9706c797d74f1f351f211b694165fe7e24adbe0b1e241e76b8821f693a` |
| `services/llm/knowledge-answers.ts` | `9a63768e7d87c7e4979e25809f25326612c47bb60c34d64cd3c2592c62ada6da` |
| `services/product-blueprints/studio-runs.ts` | `aae093d7fff5eba6f51185f5d6319c243be3b1814d710637a5fa626585aedb82` |
| `tests/flow01-continuity-http.test.ts` | `8c9443dc199c2b6480ba9c936a4bb9ca649be4c154dcc12e367ac867c1af27cc` |
| `tests/flow01-continuity-ui.test.tsx` | `e1d550c8ea912b6896d277f5f1f360d6ab48eff502e385815d3a15f115dbe832` |
