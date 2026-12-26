# WKFIX01 · 独立验收与基线对照

2026-12-26 · [任务卡](../handoffs/WKFIX01-20261226-task.md) · [交接与复测命令](WKFIX01-20261226-delivery.md) · [合流后的原始失败清单](P1a-20261226-review.md)

**缺陷复测通过。** 原 5 个静态错误已清零。原失败的 13 个测试文件从 53/72 提升至 74/74，无跳过。另在会话 HTTP 套件增加 2 个重试测试。全仓净增 4 项，未修改 CI、测试命令或 lint 规则。

**本批本地验收通过。** 独立产品审阅、技术复核、浏览器实测、完整工程检查和三组离线回放均已完成。本文与受验代码同提交，远端两套检查由推送后该提交的 [GitHub Actions](https://github.com/a805930382123-yper/AIPM-Workspace/actions/workflows/ci.yml) 运行记录另行验证。无生产部署。

## 受验版本和环境

基线提交 `5fe45492e5faf905c55ebda59f046a2636075e8f`。Windows，Node v24.18.0，npm 11.16.0。主协调在系统临时目录中按 LF 克隆同一基线，先复现原失败，叠加冻结变更后复测。数据根独立，清除继承的模型配置，指定不存在的配置文件。问答实测只使用本机回环替身。

| Git 子树 | 受验标识 |
|---|---|
| `app` | `1935773e5be9e9eaff96b533eeae0b6aa67fd084` |
| `services` | `d5d14cf4188e9fd99e10b58e9d85df19fa947e05` |
| `tests` | `427086066900a1f86c7b95e2f795ad05316d858a` |

用首次添加本报告的提交定位实际交付代码，避免把后续主线当作受验版本。

```powershell
$commit = git log --diff-filter=A -1 --format=%H -- docs/reports/WKFIX01-20261226-review.md
git rev-parse $commit "${commit}:app" "${commit}:services" "${commit}:tests"
```

## 失败分类

| 原失败 | 根因与复验依据 |
|---|---|
| Raw 导入与详情 13 项 | 旧按钮、生成时机、上传列表及来源笔记响应与 V2 不符。按当前流程测双击单次提交、等待保存、网页失败后保留输入、附件优先、扫描 PDF、仅本地归档及资料详情失败重试。新增提示测试先复现错误承诺，再验证正式 Wiki 自动写入必须启用且授权。 |
| 工作台和行内引文 3 项 | 旧的全局请求替身缺少知识地图数据，行内引文替身也缺少资料快照。补齐实际响应后继续检查键盘、焦点、首页刷新、逐字引文和实际读取范围。另实测发现会话重试无效，补测失败尾轮恢复、禁止重放和权限变化。 |
| 旧库与审核 3 项 | 现行索引为 v7。升级旧库时复现非预期回填，修后验证向量、UTF-16 坐标保留，用户主动回填仍有效。有受限页时目录曾全量重读 Markdown，修后验证正常路径不读 Wiki 正文，文件变化时回退。已修订的原文不能支撑旧引文，负例要求依据不足、零调用，另以有效来源核对引文、审核和变更后 409。 |
| 静态错误 5 项 | 问答面板渲染期间读取 ref 两处，Raw 详情渲染期间写 ref 两处，网页搜索无效赋值一处。对应三个文件的 ESLint `--quiet` 从 5 个错误变为 0。 |

## 产品与浏览器证据

主协调以临时服务、随机端口、独立数据和构建副本运行 Edge。浏览器与服务限制连接到本机，资料来自合成文本和仓内扫描件测试样本。每次运行核对请求、异常及响应内容。产品验收实例 `wkfix_product`（`gpt-6.1-terra` high）独立阅读代码差异、操作脚本、结果和截图，复用下述实际操作记录。

| 操作 | 结果 |
|---|---|
| 1440 × 960 和 390 × 844 打开[速记](WKFIX01-20261226/quick-mobile.png) | Alt+N 只打开一个窗口，Esc 回焦，Ctrl+Enter 保存一次并刷新计数。两种宽度均检查正常模式授权提示、仅本地归档和原文空白。 |
| 两种宽度粘贴和上传 | 粘贴正文带链接，双击只保存一次。保留换行和首尾空格。选择文件后切换标签仍保留所选文件。每个宽度共保存 3 条 Raw，正式 Wiki 增量为 0。 |
| 在首页进入知识问答并新建对话，模拟首次失败 | 基线点击明确重试后仍为失败，总计调用 1 次。修后[同一轮完成](WKFIX01-20261226/qa-retried.png)，两次请求使用同一 ID，第二次不把自身作为历史。普通重放、成功后再次重放及刷新均无新增模型调用。 |
| 点击「逐字引文」和「打开原文」 | 验证引用接口和目标资料 ID 相同，页面[高亮的原句](WKFIX01-20261226/qa-source.png)与证据逐字一致，UTF-16 为 `[0, 14)`。 |
| 选择单页扫描 PDF，保留已粘贴正文及 URL，切回粘贴标签并选仅本地归档 | 实际上传一次，原件 SHA-256 一致，无文字层，未读取 URL。[逐页查看](WKFIX01-20261226/scan-view.png)时图片实际解码，未产生额外写入或外部调用。 |

引文回源和 PDF 路径实测宽度为 1440。未使用真实外部模型、在线网页或付费 OCR。浏览器未实测多页 PDF 引文跳页。失败页面的早期探针曾等待流结束或误用普通资料按钮，调整为等待页面答复完成及使用「查看 PDF 页面」后完整复跑，未据探针异常更改产品。

## 独立技术复核

技术验收实例 `wkfix_review`（`gpt-6.3-astra` medium）核对 23 个产品及测试文件，逐文件 SHA-256 一致。`git diff --check` 通过。独立副本的 UI 12 文件 69/69。首轮未带入版本库的审核周期配置，补齐 `config/review-cycles.json` 和规则后，旧库及新鲜度套件 6/6，临时独立探针 3/3。临时探针未入仓。

- 失败后切换模式或撤销资料权限不会再次调用模型。恢复授权后仍为原轮次，历史不含自己。
- 连续四次冷启动交替授权，SQLite 页面数依次为 1、0、1、0。
- 只变更 Raw 权限，不改 Wiki 文件，直接及间接依赖页在摘要和完整目录中均同步隐藏与恢复。

```sh
node --import tsx --import ./tests/support/css-stub.mjs --test tests/wiki-freshness.test.ts tests/fe04-raw-split.test.tsx tests/pdf01-ui.test.tsx tests/quickux01-ui.test.tsx tests/rawocr03-ui.test.tsx tests/rawurl01-ui.test.tsx tests/rawzh01-ui.test.tsx tests/ui-b04.test.tsx tests/ui.test.tsx tests/ui04-interface.test.tsx tests/ux01-motion-ui.test.tsx tests/ux03-workspace-ui.test.tsx tests/wk02-raw-ui.test.tsx
node --import tsx --test tests/probe.test.ts tests/wiki-freshness.test.ts
```

## 主协调集成结果

| 实际命令 | 结果 |
|---|---|
| [基线文件和静态检查定向命令](WKFIX01-20261226-delivery.md) | 基线 19 项失败，修后失败 0。5 项静态错误归零。 |
| `npm.cmd run check` | 退出 0。类型、格式、静态检查、仓库体积、测试和构建均通过。ESLint 保留原有 799 条警告。测试 1575/1575，取消、失败、跳过均为 0。 |
| `npm.cmd run eval -- --chain standard-extract --mode replay --recording live-20261115-baseline` | 8/8，事实 21/21。 |
| `npm.cmd run eval -- --chain news-relevance --mode replay --recording synthetic-v1` | 12/12。 |
| `npm.cmd run eval -- --chain weekly-review --mode replay` | 9/9。 |

主协调未发现本批剩余本地阻塞。E 盘备份、常驻实例、真实工作区及密钥未改。下一批须另获授权。
