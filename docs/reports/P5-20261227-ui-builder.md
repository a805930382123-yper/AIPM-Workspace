# P5 界面施工交接

施工基线 `069032cf564a7ea6ee15630d565df303d03ba179`。交接版本由下表的文件 SHA-256 标识。独立复核后的两项界面返修已复测并停写，交由主会话整体验收。

工作空间顶部的「深度协作」入口独立于深度评审。打开后可选成果、写一句话或带入当前工作。当前工作的记录标明带入状态，空输入须明确选择材料才可预览。默认本机整理，模型、视角及资料按需展开。预览展示生成范围、实际依据和模型调用信息，确认后查看各项状态，可取消或重新预览缺失项。

同一工作空间可回看已保存成果，手改冲突时保留编辑内容并展示已保存版本。切换空间后回到原空间可恢复本页暂存的编辑，刷新后由服务端恢复已保存成果。重新聚焦先退出旧预览并复核，受保护的成果从界面撤下。下载以服务端复核过的成果保存版本为准，支持 Markdown、按成果对应的 Office 文件及选定成果的 ZIP。交接演练单独预览与确认，提供重新复核后可下载的演练材料和模拟回执。

## 施工自查

- `node --import tsx --import ./tests/support/css-stub.mjs --test tests/p5-ui.test.tsx tests/p4-ui.test.tsx tests/p3-ui.test.tsx tests/p2-ui.test.tsx tests/p2-entry-ui.test.tsx` 通过 31 项。使用系统临时目录下的 `aipm-p5-ui-*` 数据目录和不存在的模型配置路径，清除继承的 `FMCG_LLM_*` 与 `EMBEDDING_*`，结束后清理临时目录。HTTP 夹具采用合成响应，外部调用为 0。
- `tsc --noEmit --strict --noUnusedLocals --noUnusedParameters --noFallthroughCasesInSwitch --isolatedModules --allowImportingTsExtensions --resolveJsonModule --target ES2022 --module ESNext --moduleResolution Bundler --lib ES2022,DOM,DOM.Iterable --types vite/client,node --jsx react-jsx --skipLibCheck app/pages/WorkspacePage.tsx tests/p5-ui.test.tsx` 通过。提前执行的整仓检查遇到并行成品文件模块尚未齐备，最终整仓检查由主会话合流后执行。
- `prettier --check` 检查下表全部文件，通过。`eslint` 检查下表 TS/TSX 文件，通过且无告警。
- 按首轮 Edge 实操反馈修正了空输入推进、窄屏复选项排列及成果重复标题。施工自查覆盖 React 交互、请求与下载绑定；修正后的 Edge 布局、真实 Office 打开与整批结论以主会话独立验收为准。

## 独立复核后返修

- 技术清单的四列表格使用已有 Markdown 解析器转成语义表。保留转义竖线、行内格式、正文及人工编辑原文。窄屏显示横向滚动提示，表格区可键盘聚焦。图片和链接显示文字。
- 取消请求携带当前成果投影的执行标识。收到旧执行冲突后重新读取进度，取消当前执行需用户再点击。测试模拟同一轮在其他标签页重试后的旧取消，并核对两个请求的执行标识和实际终态。
- 用上节相同的临时环境和测试命令复测，33 项通过，包含新增的真实生成内容渲染与旧执行取消两项。`npm run typecheck`、返修文件的 `prettier --check` 及三份 TS/TSX 的 `eslint` 均通过。
- 执行 `node --import tsx <临时目录>/viewport.cjs <临时目录>`，沿用本机 Edge、临时浏览器上下文、实际界面和真实生成的合成清单，API 由内存夹具提供。首次夹具构建将服务端内容模块打进浏览器，改为在 Node 生成清单后复测通过。1440 px 可同时看到四列表头，表格可视宽与实际宽均为 588 px。390 px 和 360 px 表格可视宽分别为 260 px、230 px，表格实际宽为 512 px，均可使用方向键滚动，页面宽分别保持 390 px、360 px。检查了桌面及 360 px 截图，三尺寸均测得外部请求和页面脚本错误为 0。

| 文件 | SHA-256 |
| --- | --- |
| `app/api/client.ts` | `57833b8c9f2a028f50185a3b9ac37fb7f1dbea20867921479cc423b18573fb96` |
| `app/api/collaboration.ts` | `0a82805f2cf2f4ca1462f8b8c1166262a3fd00458548cacfb74c05a39cb090c2` |
| `app/pages/WorkspacePage.tsx` | `c9b65336c9bea89eab4ceec64b8263fd78d700515ee7eb3743309a8a46bdbd6c` |
| `app/pages/workspaces/WorkspaceEditor.tsx` | `f894f8c2df1294f0cb3911ac6dc21a1d9128d2f87a50fd715f88789827e1c79a` |
| `app/pages/workspaces/CollaborationDialog.tsx` | `b5ccb1778e5795f44423175374c5e55eaac172e9fb35d55536065b83a6883e23` |
| `app/pages/workspaces/CollaborationResults.tsx` | `73e18d9c2da981a925c7a504fcbe4db40b47892d3405b5e9c65e829639667f71` |
| `app/pages/workspaces/useCollaborationSession.ts` | `54d299945bbcf92b71887e8805670cd8fcd7860de24a504f5e33e48d22d9c9a0` |
| `app/pages/workspaces/collaborationDisplay.ts` | `ae1e6bd8b7654cb80a7819c9535e3500e7a7f243c73b0bbcdb5b99a4772e4841` |
| `app/pages/workspaces/checklistPreview.ts` | `11a007de3e91aa61a2242737657ccacfaf260795cb8df5022bfc67507a94c619` |
| `app/pages/workspaces/collaboration.css` | `fe6131d3a73fe38292dec23afdc2640aa036519bcf3df5bb2e9baae2a1e6789c` |
| `tests/p5-ui.test.tsx` | `4afa1d3875754fd67cf2709d05e487bfb6027c31f84a477aeeb560c3cfe3728e` |
