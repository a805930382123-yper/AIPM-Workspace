# INSIGHT01 施工自测报告｜2026-12-21

施工基线为 `main @ b4d1385600e2df077e266b5210402c36ecedcb19`，交付版本由下方文件 SHA-256 标识。Orca 施工会话配置为 `gpt-6.2-sol / high`，按定稿方案执行 L3、工程侧 B 模式 `1/2/2/0 = 5`。定稿任务卡指纹与委派一致。独立产品和技术验收待执行。[定稿任务卡](../handoffs/INSIGHT01-20261221-task.md)

## 实现与自测

| 任务 | 实现与施工证据 |
| --- | --- |
| I1-01 | 人工选择的来源参与确定性本地建议。事项数、资料数分别去重，直接和间接 Raw 分开存储与统计。专项验证同一 Raw 关联两事项并被直接选入时资料数为 1。客户重名、别名和空值按原样筛选和呈现。 |
| I1-02 | 主题记录保存当前成员、历史血缘、人工填写的标题和备注及构想回执。各次读取复核当前和历史来源，区分部分撤权、纯缺失和真实读取异常。损坏事项或暂时读错单独计数并排除批删。受限主题清理要求新标题并清空旧备注。全部回执独立复核构想和验证事项的可见性。 |
| I1-02 多文件恢复 | 主题、构想、事项依次锁定。事务日志记录 UTF-8 写盘字节的预期 SHA-256 和前态信息。合并按源版本逐条删除，拆分以新主题为提交点，普通关联以构想文件的精确摘要确认，验证先暂存事项并以构想提交后按摘要发布。专项模拟写前、主提交后、部分和全部收尾完成、外部版本冲突。并发读取在关联回执完成后才返回。 |
| I1-03 | 事项与构想保存服务端托管的来源血缘，解绑再改绑资料后仍能拦截撤权。专项实际检查构想 B 的 HTTP 投影、分析 v2 来源继承、依据复核、首页今日、周计划候选、提醒扫描、PRD、Markdown 和历史快照。离线桩验证已授权业务资料和血缘继承，撤权请求在 Provider 工厂调用前返回。构想容量 100 条 Raw、50 条事项（含新验证位）、200 条痛点均实测在业务写盘前拦截。 |
| I1-04 | 事项列表仍是默认入口，共性需求首次打开时才发请求。回看只读受守卫的反馈接口，抽屉禁直达。手动刷新、切回和受限响应清空对应代次的反馈、草稿、选择、统计及构想表单。专项实测过期成功响应与过期错误响应均无法恢复已清理内容。 |

事务恢复专项通过替换隔离目录中的磁盘前态和阶段标志复现中断窗口，并用新 Store 实例执行对账。新主题与操作日志随备份逐字节往返。API barrel 的 130 项运行时导出通过既有冻结测试。构想关联和发起验证均保持人工触发，发起验证新增待验证问题和分析事项。

## 工程验证

| 检查 | 实际命令 | 实测结果 |
| --- | --- | --- |
| 新增专项 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/insight01-work-insights.test.ts tests/insight01-work-insights-ui.test.tsx` | 12/12，失败 0，跳过 0 |
| 定向回归 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 @files` | 70/70，失败 0，跳过 0 |
| 全量 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/*.test.ts tests/*.test.tsx` | 1,416/1,416，失败 0，跳过 0，395.53 秒 |
| 类型 | `npm.cmd run typecheck` | exit 0 |
| 格式 | `npm.cmd run format:check` | exit 0 |
| Lint | `npm.cmd run lint` | 0 error，755 条存量 warning，触达文件新增 warning 为 0 |
| 仓库守护 | `npm.cmd run guard` | exit 0 |
| 工作区卫生 | `npm.cmd run hygiene` | exit 0，仓库根临时目录 0 |
| 文档链接 | `node --import tsx scripts/docs-link-check.ts` | exit 0，断链 0 |
| 差异检查 | `git diff --check` | exit 0 |
| 生产构建 | `npm.cmd run build` | exit 0，生成 39 个 dist 文件 |

定向文件包含 `fe06-work-items-split`、`uifix03-ui`、`pb05-verification`、`pb05-snapshots`、`pb06-document`、`pb07-*`、`fmcg01-*`、`fe01-api-barrel`、`search01-*`、`perf01-*` 和 `*backup.test.ts`。首轮定向和全量发现旧验证记录多出缺省字段，以及旧验证资料删除后的错误码变化。保持旧字段形状和错误码后，定向回归重跑通过。损坏事项的来源池专项另行复现了单条坏记录阻塞可见候选，改用可报告读取问题的工作事项扫描后复跑通过。重叠复跑期间两个 E04 HTTP 用例的隔离服务启动超时，单独执行整套命令后两项与其余用例全部通过。

## Microsoft Edge 双视口

使用 Edge `159.0.4402.72`、`server/index.ts --production` 与生成的 `dist/`。实测入口无预请求、同 Raw 去重、重名/别名/无客户筛选、跨筛选保留选择、会议资料隐藏、建议保存、手工建组、合并拆开、受守卫反馈回看、抽屉隐藏直达、关联构想、创建验证并跳至假设验证页。随后解绑验证事项的业务 Raw 并改绑干净 Raw，将它普通关联至另一构想。撤权后分别以刷新、反馈 403 和抽屉 403 清屏。通过同一服务的 HTTP 验证两份构想详情、Markdown、PRD、周计划来源和旧快照输出的受限哨兵均为 0。受限快照回读返回 `available: false`。

| 验证 | 视口 | 实测布局 | 正常路径 `pageErrors / consoleErrors / httpErrors / externalRequests` |
| --- | --- | --- | --- |
| INSIGHT01 | 1440×900 | 选源双列，各 479 px，页面和主题区域溢出 0 px | `[] / [] / [] / []` |
| INSIGHT01 | 390×844 | 选源单列，324 px，页面和主题区域溢出 0 px | `[] / [] / [] / []` |
| CORE02 | 1440×900 | 首页、来源预览、流式引用与会议入口通过 | `[] / [] / [] / []` |
| CORE02 | 390×844 | 首页、来源预览、流式引用与会议入口通过 | `[] / [] / [] / []` |

每个 INSIGHT01 视口记录两个预期浏览器 403，分别来自受守卫反馈和 Raw 抽屉，对应两个控制台 HTTP 状态提示。通过独立 HTTP 请求实测撤权后新建快照返回 409。浏览器命令为 `node --import tsx <TEMP_DIR>/insight-edge.mjs` 与 `node --import tsx scripts/core02-edge.mjs`。

单测和 Edge 使用 `os.tmpdir()` 隔离数据，清除继承的 `FMCG_LLM_*` 与 `EMBEDDING_*`，配置文件指向不存在的路径。Node 出站套接字限制在回环地址，Edge 使用回环代理和外部请求拦截。CORE02 的流式请求由回环模拟服务处理。真实 LLM 与 Embedding 请求数为 **0**。浏览器、探针和自建隔离临时目录已清理。

## 第一轮技术返修

独立技术验收报告提出的两项 P1 已完成定向返修。Orca 施工配置为 `gpt-6.2-sol / high`。本节记录返修复跑结果，原施工验证记录保留在上方。

- **撤权与普通事项出口。** 统一复核非空 `guardRawIds`。列表隐藏受限事项，普通详情和版本写入、删除、截图读写及分析历史拒绝返回受限记录。历史和依据复核同时检查运行记录的来源。内部主题和可见性扫描保留直接读取底层血缘的能力。提醒扫描停止生成受限事项的通知，已存提醒在读取和写入响应中也会过滤。
- **恢复日志与幂等。** 待恢复日志写入 `.ops/pending/`，终态按操作 ID 写入 `.ops/`。终态落盘后移除待恢复文件。重启时保留已确认的终态并清除同 ID 残留，终态查询直接读取单文件。旧根目录终态记录、待恢复记录和新主题通过备份往返验证。
- **回归证据。** 专项先完成带守卫验证事项的离线 v2 分析，再在临时 Raw 文件写入 `meeting_local_only`。列表隐藏目标且零哨兵，详情、过期版本更新和删除、分析历史、依据复核及截图返回 `403 SOURCE_RESTRICTED`。已缓存的提醒零哨兵。另将 10,001 条合法 `applied` 日志、实际待恢复日志和同 ID 待恢复残留写入临时目录。Store 初始化约 5 ms，真实生产构建服务约 2.78 秒监听。待恢复文件完成对账，第 10,001 条记录的同键 HTTP 重放返回原删除计数。

| 返修检查 | 实际命令 | 结果 |
| --- | --- | --- |
| 专项与生产启动 | `INSIGHT_PRODUCTION_PROBE=1` 下运行 `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/insight01-work-insights.test.ts tests/insight01-work-insights-ui.test.tsx` | 13/13，失败 0，跳过 0 |
| 定向 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 @files` | 81/81，失败 0，跳过 0 |
| 全量 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/*.test.ts tests/*.test.tsx` | 1,417/1,417，失败 0，跳过 0，316.46 秒 |
| 类型与格式 | `npm.cmd run typecheck`、`npm.cmd run format:check` | 均 exit 0 |
| Lint | `npm.cmd run lint` | 0 error，755 条存量 warning，触达文件新增 warning 为 0 |
| 仓库与卫生 | `npm.cmd run guard`、`npm.cmd run hygiene` | 均 exit 0 |
| 文档与差异 | `node --import tsx scripts/docs-link-check.ts`、`git diff --check` | 均 exit 0，断链 0 |
| 生产构建 | `npm.cmd run build` | exit 0 |
| CORE02 | `node --import tsx scripts/core02-edge.mjs` | Edge 159.0.4402.72 双视口通过，四类错误均为空 |

定向范围覆盖 FE06、UIFIX03、PB05、PB06 文档、PB07、FMCG01、FE01 API barrel、SEARCH01、PERF01 和备份，另覆盖事项删除、首页 HTTP 和事项提醒。测试沿用临时数据目录、回环出站限制和不存在的模型配置文件。真实模型请求数为 **0**。返修独立复验待执行。

最新生产入口 `dist/index.html` SHA-256 为 `a6e5b79d7822077fd552d0e8356d9cbf2f5219c9ac379f4a171eaadd4bed16cb`。

## 第二轮技术返修

本轮聚焦两处缓存提醒 P1。Orca 施工配置为 `gpt-6.2-sol / high`。第一轮的日志超限和普通工作事项出口已由独立复验关闭，本轮交付待独立复验。

- **读缓存时验证关联事项。** 生产提醒入口对事项查询失败统一隐藏提醒。已删除、损坏、读错和已撤权的事项均无法放行旧提醒。当前列表、历史列表和提醒设置响应共用过滤逻辑。
- **修改提醒前验证关联事项。** `ack` 与 `snooze` 在确认关联工作事项可读后才修改或保存状态。无法验证时返回 `403 SOURCE_RESTRICTED`。
- **生产 HTTP 回归。** 修复前复现了正常删除事项后缓存提醒可见，以及事项保留并撤权后旧 ID 确认返回 `200`。修复后分别验证删除再撤权、事项 JSON 损坏、事项保留并撤权三种状态。两类列表都隐藏目标，旧 ID 的确认与延后均返回 `403 SOURCE_RESTRICTED`，响应中的受限哨兵检出为 0，每次拒绝后提醒文件逐字节相同。正常事项的提醒仍可读取和确认。

| 返修检查 | 实际命令 | 结果 |
| --- | --- | --- |
| 专项与生产 HTTP | 设置 `INSIGHT_PRODUCTION_PROBE=1` 后运行 `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/insight01-work-insights.test.ts tests/insight01-work-insights-ui.test.tsx` | 15/15，失败 0，跳过 0 |
| 定向 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 @files` | 46/46，失败 0，跳过 0 |
| 全量 | `node --import tsx --import ./tests/support/css-stub.mjs --test --test-concurrency=4 tests/*.test.ts tests/*.test.tsx` | 1,419/1,419，失败 0，跳过 0，358.32 秒 |
| 类型与格式 | `npm.cmd run typecheck`、`npm.cmd run format:check` | 均 exit 0 |
| Lint | `npm.cmd run lint` | 0 error，755 条存量 warning，触达文件新增 warning 为 0 |
| 仓库与卫生 | `npm.cmd run guard`、`npm.cmd run hygiene` | 均 exit 0，仓库根临时目录 0 |
| 文档与差异 | `node --import tsx scripts/docs-link-check.ts`、`git diff --check` | 均 exit 0，断链 0 |
| 生产构建 | `npm.cmd run build` | exit 0 |

定向范围包括 `workauto01`、`work01-http`、`work-delete`、`home01-today-http`、`pb03-automation`、`pb05-*`、`pb07-*`、`fe06-work-items-split` 与 `uifix03-ui`。测试使用系统临时目录，继承的模型与向量配置已清除，模型配置路径指向不存在的文件，出站连接限制在本机回环。真实模型请求数为 **0**。

本轮生产入口 `dist/index.html` SHA-256 为 `a6e5b79d7822077fd552d0e8356d9cbf2f5219c9ac379f4a171eaadd4bed16cb`。

## 工作树 SHA-256

下表覆盖产品与测试变更，以及用于核验的定稿任务卡。报告自身 SHA-256 由 Orca 交接提供。

| 文件 | SHA-256 |
| --- | --- |
| `app/api/search.ts` | `df2416f1f6591ae7cdd79c0c8f7b6eb472feb759d0bcd91cd89582146a9d612c` |
| `app/api/work-insights.ts` | `b59e98064f89c5be5a4a4e427fa59b1d73b139ae592dfda133db54c68f3e6b2c` |
| `app/App.tsx` | `b7eafb095fc4a05f71fbe90e93928bb944e2ff21cff84f4e8b537187b9ac4a0e` |
| `app/components/InspectorDrawer.tsx` | `af4d68a2a34c4ead528d68c95c27b63570ca810775ed4b612c692632db23463a` |
| `app/pages/work-items/WorkInsightsPanel.tsx` | `4623b265c72f1882a4fe4c1fca0833b5c5d3a247eb1c35dabb495cd0b918e5a5` |
| `app/pages/WorkItemsPage.tsx` | `1349009606b457c05be84556f4370d172b236962f2da1445d98e4c0647686f65` |
| `app/styles.css` | `2ee5c1656b8f60163524bbb161fa14d3e18a7a237e8432f97b2e08f94e7a5339` |
| `docs/handoffs/INSIGHT01-20261221-task.md` | `7db7d5c3036d2ff04ef24cd80552e90e5f8ecf99e290f753336d9a1c6b9831cb` |
| `server/index.ts` | `08079dc46c615b161dbc603b0d06f3fb887d22d16712a2a2fbd543d8d008c2ce` |
| `server/work-insights-api.ts` | `abeefc3810c1f877c8371b99e054651a9446d2ef0e7f509605fc7ca5d5345ae4` |
| `server/work-items-api.ts` | `c14662be6b5b04ebd9880c423c74e6244d6acf8c15e0e62f2af20473df571731` |
| `services/automation/reminders.ts` | `477c104e423c9ae6e63bfcf7997a2377aabfb7b6cf93e4a745e7d126996925a9` |
| `services/automation/tasks/work-reminders.ts` | `8b964ba4be0e2a0f0b77b495aafef1b8859dd6c675441a67e40acffb8e799ce0` |
| `services/automation/weekly-review-snapshot.ts` | `8c4b030b1d6fd3ac8fcc6a6f91d40e0ea4d4c35159b4581e08b45627ccba7872` |
| `services/home/today.ts` | `c3838d38a9ddac2f8577451f76e6bec8514617a7927c3acaa5f210cc0fe2c9f9` |
| `services/product-blueprints/design.ts` | `47331b9392cb56b6337535a6ac4b34d65df000811e3b278b10eed3ebaae8e0e0` |
| `services/product-blueprints/prd.ts` | `f0fe4ceed52560b811b7c34e91625e32b3e5ff9ad22917364852f44c2c897a8a` |
| `services/product-blueprints/snapshots.ts` | `4073e8badbd5b85f19971e1b7f5f29b8efb6c63fdc42813468c353753f7db6d2` |
| `services/product-blueprints/store.ts` | `db398757396adf5c886dd4531e3fe8b2b360ed74c113b6361367a41aa6fc2179` |
| `services/product-blueprints/studio-runs.ts` | `fcb25dd4eb38d7e06cf7e16351442dcef4dac376da0027348cb0640d9ec1bd6f` |
| `services/product-blueprints/types.ts` | `1f37b216839b4d00190fd5b09a5ca0b5528a534ebe6b8cb48f4f2fcc8d188984` |
| `services/raw/store.ts` | `e0865300a62d1d61fe5fade352794381200dc27c4a7e616c2e8269433ff0c0ec` |
| `services/search/metadata.ts` | `956936f582fe0da21a894484402a37d100325ff21dd0497ec283b7f54a7a6f7e` |
| `services/storage/record-validators.ts` | `00342154dff3806beb88b925b7a68d4d9702f7a1c17ce5d8160fee646fd1b2b5` |
| `services/work-items/analysis-runs.ts` | `d4fd734fb61936809db65dc0e91d78090c145556595f99a8d9c78a00c469959c` |
| `services/work-items/basis-review.ts` | `6ac8f33e60fad243801c9aa6f4a1ecf21f287ce37ac8a6050de5129c8cd4df6d` |
| `services/work-items/insights-logic.ts` | `9898de6915d747d38f2f3bdfb507713995dc64639fe51d842e4f8cf263e3261e` |
| `services/work-items/insights-operations.ts` | `d197c86b0b5106ad03bde0f2dec44ce13dfea8b26eaad082f889a70fada81ae7` |
| `services/work-items/insights-store.ts` | `a43e505b1604f0df835836f6a52dc33225b9a0794d8beba0931f72566236ed1a` |
| `services/work-items/insights-types.ts` | `30ebd42f62b55c5074856319439091065e5cecada5036b38b2e9331cdeee7a20` |
| `services/work-items/source-access.ts` | `c66c61d0b10967327ae6156487479cc4ddbb9941665d590fe84967e28197ed6d` |
| `services/work-items/store.ts` | `0b25dbadfa4657ab36ae6e04c6e82e4d816d148a083451e5eee50de36d54ff2c` |
| `services/work-items/types.ts` | `fafe71499d224a877f47a07c24df685457a60f246010af59f2e1d3e8577032a7` |
| `services/workspace/visibility.ts` | `d5350aa6636f1f93b85a2911c80f2fee76b03a1d2b2d30b10ed29eeab9352675` |
| `tests/fe01-api-barrel.test.ts` | `ab21ed11107302b7a7ecbea99a3b67da8c6d93040ef2fb003b06a9ab3a37e6fc` |
| `tests/insight01-work-insights.test.ts` | `490253dda0ab9500e2dfc98d4e2bd082ddf501718ce4093be8decb4fe0a107d8` |
| `tests/insight01-work-insights-ui.test.tsx` | `8eafd27c66db9512738b39547b398ee6bf7934ff7d15dc797065c995d15519d7` |
