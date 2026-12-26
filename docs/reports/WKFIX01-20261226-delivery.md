# WKFIX01 · 知识库合流回归修复交接

2026-12-26 · [任务卡](../handoffs/WKFIX01-20261226-task.md) · [独立验收](WKFIX01-20261226-review.md) · [Wiki 使用指南](../wiki-v2-guide.md)

## 给使用者

- 快速记一条或导入资料时，勾选「仅本地归档」可保留正文和原件，自动处理停在本地。正常导入时，是否整理笔记和自动更新 Wiki 取决于现有策略与授权。保存回执只确认实际保存的内容。详情里可查看各环节进度。
- 知识问答当前对话的最后一轮失败后，可按原问题、模式和范围点「明确重试本次问题」。同一轮有一次明确重试机会，保留在原位置。模型不可用时不能提交。重试后仍失败，可按提示检查配置或资料权限，再作为新问题提交。刷新或重放同一请求不会自行开启新一轮。
- 历史 Wiki 依据与当前原文无法核对时，系统保留历史记录，不再把旧内容当作当前依据。可选择经核实的来源重新提问。此次没有重写原文、自动审批草稿或修改已有授权。

## 共用基线与分工

D 盘主线 `5fe45492e5faf905c55ebda59f046a2636075e8f`，即 [P1a](P1a-20261226-review.md) 的交付版。三个独立施工实例分别完成以下工作，均为 Codex 内部 `gpt-6.2-sol` high。定向套件有交集，不能累加为总数。

| 施工实例 | 修复和保留的行为 | 施工自测 |
|---|---|---|
| `wkfix_raw` | 统一速记、导入及结果的授权说明。移除渲染期间对轮询 ref 的写入。旧的导入后立即生成流程已由独立环节替代，按现有真实请求校验防重复、先保存后打开、来源笔记同 ID 重试、仅本地模式与保留原文。 | 71/71 |
| `wkfix_ui` | 速记与动效测试补齐地图响应。引文测试使用带资料快照的真实响应结构。重试选用当前可读取的失败尾轮，排除自身上下文，持久记录一次重试并更新原轮次。 | 63/63 |
| `wkfix_services` | 旧库升级推迟向量回填。被排除出搜索表的文件按文件戳在进程内参与目录核验，由原有权限逻辑检查当前来源和派生链。外部文件变动时安全回退。保留网页标题的主机名回退。 | 数据及审核 11/11，索引与升级 34/34，搜索 2/2 |

## 可复测的检查

按[测试说明](../testing.md)使用临时数据目录、空配置路径和隔离的模型环境。下方第一组为基线原失败涉及的全部 13 个文件。第二组为相关行为覆盖。远端 Windows 两个 Node 版本使用[现行工作流](../../.github/workflows/ci.yml)。

```sh
node --import tsx --import ./tests/support/css-stub.mjs --test tests/fe04-raw-split.test.tsx tests/pdf01-ui.test.tsx tests/rawocr03-ui.test.tsx tests/rawurl01-ui.test.tsx tests/rawzh01-ui.test.tsx tests/ui-b04.test.tsx tests/ui.test.tsx tests/ui04-interface.test.tsx tests/quickux01-ui.test.tsx tests/ux01-motion-ui.test.tsx tests/ux03-workspace-ui.test.tsx tests/wiki-freshness.test.ts tests/wiki-review-http.test.ts
node --import tsx --import ./tests/support/css-stub.mjs --test tests/wk02-raw-ui.test.tsx tests/wk03-auto-wiki-ui.test.tsx tests/wk04-wiki-hub-ui.test.tsx tests/wk05-conversations-qa.test.ts tests/wk05-qa-ui.test.tsx tests/flow01-continuity-ui.test.tsx tests/flow01-continuity-http.test.ts tests/lw02-main.test.ts tests/lw02-boundaries.test.ts
node --import tsx --import ./tests/support/css-stub.mjs --test tests/search-sqlite-index.test.ts tests/search-embeddings.test.ts tests/perf01-wiki-summary-http.test.ts tests/wk07-upgrade-integration.test.ts
node node_modules/eslint/bin/eslint.js app/components/WikiQuestionPanel.tsx app/pages/raw/useRawDetail.ts services/llm/web-search.ts --quiet
```

## 交付边界

本批未改测试入口、静态检查规则、依赖、持续集成配置、首页、常驻服务及正式数据。新增的可选重试标记随新回答存储，原有记录可继续读取，无需批量迁移。升级路径在临时旧库上复验，未操作用户资料库。P1b 和企微导入仍按[后续方案](../reference/workspace-v2/03-transition.md)另行安排。
