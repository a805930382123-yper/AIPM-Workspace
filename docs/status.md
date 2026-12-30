# 工程状态

<!-- ENG03 inserted:start -->
## 当前状态摘要

- **UI05 全站 UI 风格统一与交互打磨（2026-12-30）**　按方案 A（暖石 + 纯白 + 炭黑主按钮 + 靛紫聚焦）统一全局 Token、按钮、分段器、快搜抽屉与弹窗，清除首页绿色主题/宋体/插画与重复速记按钮，统一工作空间/Wiki/存量页色系；侧栏分组与面包屑正名为「日常工作」，窄屏顶栏去灰滚动条并同行固定设置。施工范围与产品/三视口视觉验收（27 图，0 px 溢出）双层 PASS，整仓无中断 1,896/1,896 通过，零业务越界、真实模型调用 0；原版 `core02-edge.mjs` 因基线 `WK04` 旧导航名漂移单列 BLOCKED（临时校正版双视口通过）。用户已实机确认并授权提交推送。[任务卡](handoffs/UI05-20261230-task.md) · [施工报告](reports/UI05-20261230-builder.md) · [独立验收](reports/UI05-20261230-review.md)

- **P10 综合验收与模型接入（2026-12-30）**　本地功能与接入通过，模型数值仍需核对。讨论、整理、协作和交付已贯通。标明共用模型，按原因提示失败，分开整理明确标记的虚构案例。定向 327/327，整仓 1,896/1,896，三组回放通过。仅用虚构采购样例调用现有 GPT 2 次，均成功，无重试，授权已用完。第二次示例少算 40 元。建议与整理预览提醒本人复算，金额不能直接采信。未实测 GLM，未切换日常版。[任务卡](handoffs/P10-20261230-task.md) · [用法](reports/P10-20261230-delivery.md) · [验收](reports/P10-20261230-review.md) · [路线图](reference/workspace-v2/03-transition.md)

- **P9 本机交付（2026-12-29）**　已通过本地验收，用户已体验 P9c。P9a 用虚构数据试跑 Demo，P9b 复制排版好的草稿和汇报，P9c 处理企微反馈并按需排期。本人选择去向和确认日程，未接外部账号。[Demo](reports/P9a-20261229-delivery.md) · [飞书](reports/P9b-20261229-delivery.md) · [企微](reports/P9c-20261229-delivery.md) · [P9a 验收](reports/P9a-20261229-review.md) · [P9b 验收](reports/P9b-20261229-review.md) · [P9c 验收](reports/P9c-20261229-review.md)

- **P8 讨论中找回依据（2026-12-29）**　已通过本地验收。保存讨论后只在有新线索时轻提醒一次。可核对原话，主动顺着讨论，或略过。只用获准的本机资料，归属不清不补查历史。覆盖报表门店范围、签收与可配、包装换版，其他问题可手查。定向 188/188，整仓 1814/1814，三组回放、浏览器与 P7 备份往返通过。真实模型调用为 0。未切换日常版，后续批次待授权。[任务卡](handoffs/P8-20261229-task.md) · [使用与回退](reports/P8-20261229-delivery.md) · [验收](reports/P8-20261229-review.md) · [路线图](reference/workspace-v2/03-transition.md)

- **P7 接着讨论，整理成简明草稿（2026-12-28）**　已通过本地验收。每次只突出一个追问，按需转到构想、Demo 或评审。整理时分开列出情况、建议和还没弄清楚的问题。定向 148/148，整仓 1774/1774，三组回放、浏览器和 P6 备份往返通过。两个独立试用入口只用本机规则和模拟问答，真实模型调用为 0。未切换日常服务。下一步收集体验反馈，后续批次待授权。[任务卡](handoffs/P7-20261228-task.md) · [使用与回退](reports/P7-20261228-delivery.md) · [验收](reports/P7-20261228-review.md) · [路线图](reference/workspace-v2/03-transition.md)

- **P6 多轮讨论整理为工作草稿（2026-12-28）**　已通过本地验收。讨论可给本机下一步，按轮预览后一次追加正文与待确认问题，保留手写内容，按需送入深度协作。定向 131/131，整仓 1757/1757，三组回放、浏览器及备份往返通过。只用合成样例和回环模型。尚未切换日常版。P5 不能读取写入新字段的空间，回退要用升级前独立备份。下一步收集体验反馈，后续批次待授权。[任务卡](handoffs/P6-20261228-task.md) · [使用与回退](reports/P6-20261228-delivery.md) · [验收](reports/P6-20261228-review.md) · [路线图](reference/workspace-v2/03-transition.md)

- **P5 深度协作、成品文件与交接演练（2026-12-27）**　已通过本地验收。可从一句话按需生成、修改和打包老板汇报、技术核对清单、Demo 故事线。默认本机整理，模型按项确认，失败只补缺项。定向 106/106、整仓 1732/1732、三组回放与 P4 备份往返通过。WPS 已打开三类文件。模型仅本机回环，飞书和开发工具仅演练，未切换日常服务。下一步先收集体验反馈，真实外送及后续批次待单独授权。[任务卡](handoffs/P5-20261227-task.md) · [使用与回退](reports/P5-20261227-delivery.md) · [验收](reports/P5-20261227-review.md) · [路线图](reference/workspace-v2/03-transition.md)

- **P4 个人记忆、专题与研究（2026-12-27）**　已验收。个人偏好须确认，工作经验按合作方或产品和原依据复用。每日资讯支持专题、当前工作匹配、多来源对照及独立行业周报。定向 71/71，整仓复跑 1697/1697，三组回放通过。一次隔离服务就绪超时及对照见报告。只用合成数据与回环模型，未切换日常实例。[任务卡](handoffs/P4-20261227-task.md) · [使用与回退](reports/P4-20261227-delivery.md) · [验收](reports/P4-20261227-review.md) · [路线图](reference/workspace-v2/03-transition.md)

- **P3 工作空间业务升级（2026-12-26）**　访谈准备与复盘、群反馈、产品适配、构想、Demo 故事线、向上汇报和主动评审已验收。整仓复跑 1673/1673，三组回放通过。旧资讯状态偶发读数差异已在 P2、P3 对照复现，见报告。模型只做本机回环验证，未切换日常服务。[任务卡](handoffs/P3-20261226-task.md) · [使用与回退](reports/P3-20261226-delivery.md) · [验收](reports/P3-20261226-review.md)

- **P2 一句话工作空间（2026-12-26）**　讨论、手稿、八类引用和 Markdown 导出已验收。整仓 1655/1655，三组回放通过。模型仅做本机回环验证，常驻实例未切换。[任务卡](handoffs/P2-20261226-task.md) · [使用与回退](reports/P2-20261226-delivery.md) · [验收](reports/P2-20261226-review.md)

- **P1c 企微文本导入与个人周报（2026-12-26）**　模拟样例、备份往返、1626/1626 和三组回放通过。首次确认导入前建议备份，真实格式待核对。[任务卡](handoffs/P1c-20261226-task.md) · [使用与回退](reports/P1c-20261226-delivery.md) · [验收](reports/P1c-20261226-review.md)

- **P1b 个人排期与每日手排（2026-12-26）**　个人日历和周任务排日通过验收，1598/1598。[任务卡](handoffs/P1b-20261226-task.md) · [交接](reports/P1b-20261226-delivery.md) · [验收](reports/P1b-20261226-review.md)

- **WKFIX01 知识库合流回归修复（2026-12-26）**　原 5 个静态错误与 19 个失败清零。整仓 1575/1575、三组回放通过。[任务卡](handoffs/WKFIX01-20261226-task.md) · [交接](reports/WKFIX01-20261226-delivery.md) · [验收](reports/WKFIX01-20261226-review.md)

- **P1a 首页总览与只读日历（2026-12-26）**　总览、日周月视图、分源重试和资讯初载只读通过。原合流问题见 WKFIX01。[任务卡](handoffs/P1a-20261226-task.md) · [交接](reports/P1a-20261226-delivery.md) · [验收](reports/P1a-20261226-review.md)

- **WK07 Wiki 资料库 V2.0 兼容与集成（2026-12-25，`ce9cb28`）**　七批终验通过。旧库升级自动向量回填 2→0，受限会议过滤通过。新旧根 S01–S15、备份恢复、删库重建、性能对照与双视口均已验。合流后回归见 WKFIX01。[WK07 卡](handoffs/WK07-20261225-task.md) · [交付](reports/WK07-20261225-delivery.md) · [终验](reports/WK07-20261225-review.md) · [WK05 实测](reports/WK05-20261225-trial.md)

- **WK05 & WK06 智能问答升级与动态知识地图（双路终验 PASS，`e87353d`）**：WK05 交付多轮会话持久化、三模式（`strict_kb`/`kb_first`/`enhanced_research`）、跨客户组合范围与收窄历史 fail-closed 隔离、SSRF 防护、D5 一步保存及 `gpt-6.1-terra` + 真实公网 HTTPS 抽测 PASS；WK06 交付 13→8 业务域、动态子主题、正反链图谱、保 ID 移动与受限零泄露（16 套 110/110、对抗 55/55）。[WK05](reports/WK05-20261225-review.md) · [WK06](reports/WK06-20261225-review.md)

- **WK01–WK04 Wiki 资料库 V2.0 基础批次（全 PASS，`4973b21`/`11e2d7d`/`4697747`/`466ec0e`/`727fd01`）**：依次交付 SQLite v7 原文直答（WK01）、统一自动入库/来源笔记/30k+ 长文分段/D3 扫描 PDF 熔断（WK02）、D2 自动维护/人工保护/D4 双口径及 `gpt-6.1-terra` 小样本试用 PASS（WK03）、D1-方案 A 统一「Wiki资料库」与概览整合（WK04）。[路线图](batches/WIKI-V2-ROADMAP-20261223.md) · [WK01](reports/WK01-20261223-review.md) · [WK02](reports/WK02-20261224-review.md) · [WK03](reports/WK03-20261224-review.md) · [WK04](reports/WK04-20261225-review.md)

- **LEARN01 示范学习路径（原批次 PASS，`d7bca4e`）**：渠道、门店、动销指标、缺货案例四步学习进度独立保存为 `state/learning-map/progress.json`，保留撤权清屏与守卫成功后的续读。在 V2 中从概览进入 Wiki 百科展开路径，缺口可进入管理生成草稿。[任务卡](handoffs/LEARN01-20261223-task.md) · [验收](reports/LEARN01-20261223-review.md)

- **INSIGHT01 跨事项共性需求（原批次 PASS，`a02050d`）**：工作事项页保留「共性需求」工作台、人工选源、本地聚合、Raw 守卫血缘及构想跨页联动。[任务卡](handoffs/INSIGHT01-20261221-task.md) · [验收](reports/INSIGHT01-20261221-review.md)

- **FMCG01 动销率双来源口径对比（原批次 PASS，`b4d1385`）**：保留人工指标证据字段、双源精确引用与守卫复核。V2 将口径对比放在 Wiki 顶栏右侧工具区，可由指标详情预填并续读缺货案例。[任务卡](handoffs/FMCG01-20261218-task.md) · [验收](reports/FMCG01-20261218-review.md)

- **12 月 14–18 日的六批交付**　产品决策与 PRD（PB07）、首页性能（PERF01）、搜索（SEARCH01）、首页（HOME01）、切页续做（FLOW01）与完整副本恢复（FIX01）均已验收。SEARCH01 的历史 25 问未验证。[原始摘要及验收链接](archive/status-2026-12a.md)

- **UX01–UX03 收官 PASS（2026-12-11）**：全站暖石与动效通过，1,336/1,336、三离线 eval、双视口 Edge 达标。[UX01](reports/UX01-20261210-review.md)·[UX02](reports/UX02-20261210-review.md)·[UX03](reports/UX03-20261210-review.md)

- **会议纪要阅读重构整体 PASS**（产品 `bc74721`）：添加、替换、历史抽屉、双尺寸 Edge 与定向 65/65 通过。软删后旧下载返回 404，Raw 独立保留，彻底清空移除原件；删除与清空回归 21/21，全量 1,298/1,298。[重构验收](reports/MEETING-REFACTOR-review.md) · [上一轮多分场验收](reports/MEETING-MULTI-3-review.md)。

- **PB01–PB05 产品构想与周计划系列整体 PASS（2026-11-29～12-01）**：覆盖五区构想骨架（`bd5e1d3`，1,232/1,232）、跨产品个人周计划（`205df5c`，1,251/1,251）、提醒与周报接入（`4148757`，1,265/1,265）、AI 草稿辅助与门店试用（`33a94c9`，1,276/1,276）及假设验证/模板/阶段快照（`44e7c0e`，1,282/1,282），各批双视口 Edge、离线评测与 Windows Node 22/24 CI 均通过。[路线图](batches/PB-ROADMAP-20261128.md) · [PB01](reports/PB01-20261129-review.md) · [PB02](reports/PB02-20261129-review.md) · [PB03](reports/PB03-20261129-review.md) · [PB04](reports/PB04-20261130-review.md) · [PB04 试用](reports/PB04-20261130-trial.md) · [PB05](reports/PB05-20261201-review.md)。

- **FE04–FE07 前端页面拆分收官 PASS（2026-11-28～29）**：Raw（`96e88ed`，1,210/1,210）、Wiki（`2434828`，1,214/1,214）、工作事项（`ddb2199`，1,223/1,223）与自动化（`7e36f48`，1,225/1,225）全拆收官，三离线 eval 与双尺寸 Edge 及 Windows Node 22/24 CI 全通。[FE04](reports/FE04-20261128-review.md) · [FE05](reports/FE05-20261128-review.md) · [FE06](reports/FE06-20261128-review.md) · [FE07](reports/FE07-20261129-review.md)

- **BE01–BE05 后端核心拆分收官 PASS（2026-11-28）**：Wiki 提交（`83c4af4`）、草稿审阅（`20f5a78`，1,173/1,173）、知识工作流（1,177/1,177）、会议存储（`625d8b2`，1,187/1,187）与 PDF 清理（`d186a7c`，1,205/1,205）全部收官，三离线 eval 与双版本 CI 全通。[BE01](reports/BE01-20261128-review.md) · [BE02](reports/BE02-20261128-review.md) · [BE03](reports/BE03-20261128-review.md) · [BE04](reports/BE04-20261128-review.md) · [BE05](reports/BE05-20261128-review.md)

- **LLM-Wiki Batch 1A–3 & RAWOCR05–06 PASS（2026-11-26～28）**：1A（1,099/1,099）、1B（`74be77d`）、2A（1,139/1,139）、2B（`098fb5a`，1,151/1,151）、3-1（`59261d5`，1,153/1,153）、3-2（`ceff6cc`，1,156/1,156）、3-3（`f99edfe`，1,163/1,163）与 RAWOCR05–06（`8f4e7ba`/`17ab0bc`）全部签收。[1A](reports/1A-4-review.md) · [1B](reports/1B-final-review.md) · [2A](reports/2A-3-review.md) · [2B](reports/2B-3-review.md) · [3-1](reports/3-1-review.md) · [3-2](reports/3-2-review.md) · [3-3](reports/3-3-review.md) · [RAWOCR06](reports/RAWOCR06-review.md)

- **早期结项与工程整固 PASS（2026-11-23～25）**：工作台结项 `CLOSE01`（`aff5b32`，109 项，[矩阵](delivery-matrix.md) · [复核](reports/CLOSE01-review.md)）、FE01（1,062/1,062，[验收](reports/FE01-20261123-review.md)）、ENG05（[验收](reports/ENG05-20261124-review.md)）、FE02（[验收](reports/FE02-20261125-review.md)）、FE03（1,143/1,143，[验收](reports/FE03-review.md)）。
- **维护与业务待办**：[拆分清单](reports/ENG04-20261122-split-plan.md)后续波次待用户决策。`tests/prompt-ai-http.mjs` B08 mock 漂移与 `docs-archive-check` 基线既有 `architecture:8` 10 B 漂移留档；62 页 PDF 草稿待决定入库，正式写入须人工确认。
- **规范与归档索引**：[证据规范](evidence-policy.md) · [2026-10](archive/status-2026-10.md) · [2026-11 初](archive/status-2026-11a.md) · [2026-11 中](archive/status-2026-11b.md)

## 工程整固历史完成摘要（ENG03–FE02，均 PASS）

FE02、ENG05 与 FE01 详见上表。ENG04 拆分计划（`6a5eff6`）和 ENG03 状态归档（`3c9c273`）已通过独立验收。[ENG04](reports/ENG04-20261122-review.md) · [ENG03](reports/ENG03-20261122-review.md)。
<!-- ENG03 inserted:end -->
## ENG02 工作区清理与同步核实完成（PASS，2026-11-22）

按[任务卡](handoffs/ENG02-20261122-task.md)及用户 G3 决策（D1–D10 默认、授权清理失效代理与修复回归）执行。Agent Router 评分 `1/0/1/1 = 3`（A 标准，验收先审计划）：主会话规划协调，施工子 Agent（`c49fa5ca-2510-4577-8823-7c662930a67e`，`Model: inherit`）完成 G2 清点、G4/G5 施工与阻塞 3 返修，独立验收子 Agent（`c1451d75-cd00-4b8a-a5a9-8626802c8dd2`，`Model: inherit`）先审计划并完成 4 轮独立复验。

双层独立结论（见[施工报告](reports/ENG02-20261122-builder.md)、[独立验收报告](reports/ENG02-20261122-review.md)）：
- **本轮施工与返修范围内交付**：全部 **`PASS`**（主交付 `9136910`、阻塞 3 自动化页返回 Tab 与 `uifix01-ui` 回归返修 `ad86f7e`、阻塞 2 远端同步与 CI 核验 `1a7c445`、阻塞 1 经管理员 `chkdsk` 修复磁盘找回 D1 7 文件后工作树归零）。账本 A 541 项守恒闭环（提交 D4/D5 共 2 项、归档 526 项 SHA-256 526/526 匹配、恢复完整 13 项），账本 B 214 个根目录临时目录（4.10 GiB）清零（归档 169 个、删除可再生 45 个）；已删除合入分支 `codex/quickux01-delivery`；新增 `.scratch/` 忽略、`docs/testing.md` 临时数据约定及 `npm run hygiene`（`scripts/workspace-hygiene.ts`）；全部交付文件 ENG02-05 扫描 0 凭据 / 0 本机路径 / ≤1MB。
- **ENG02 批次整体**：**`PASS`**（ENG02-01 ～ ENG02-07 全部 **7 / 7 `PASS`**，0 `FAIL`、0 `BLOCKED`）。移除 `.git/config` 失效代理 `127.0.0.1:58319` 后推送与 `.githooks/post-commit` 自动同步恢复，提交 `ad86f7e` 的[远端 Windows Node 22/24 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/45029169276) 两个作业全部 `success`（含 `typecheck`、`npm test`、3 条 `eval` 与 `build`）；工作树与根目录临时目录均归零，`docs-link-check` 901 文件 0 断链 0 告警。本批停止交付，待用户明确授权后方可开启 [ENG03](handoffs/ENG03-20261122-task.md)。

## 工程整固 ENG02–ENG04 任务卡规划（2026-11-22）

根据只读项目评审的建议 1–4，规划三批不改变产品行为的整固工作：

- [ENG02 工作区清理与同步核实](handoffs/ENG02-20261122-task.md)
- [ENG03 证据存放规范与文档瘦身](handoffs/ENG03-20261122-task.md)
- [ENG04 代码格式化与静态检查基线](handoffs/ENG04-20261122-task.md)

三批暂定都是 3 分 A 标准，按 ENG02 → ENG03 → ENG04 的顺序执行。基线数据、共同约束和启动前待用户决定的 D1–D5 见[路线图](batches/ENG-HYGIENE-ROADMAP-20261122.md)。

这次只写了规划文档：没有派发施工，没有改产品代码，真实模型调用为 0。工作区里原有的未提交和未跟踪改动保持原样。各批需用户逐批明确授权后才启动。

## AUTOUX01–02 自动化 UI 两批重构全部收官（PASS，2026-11-21）

自动化页完成顶部状态横幅、3-Tab 架构与流程可视化（`AUTOUX01`，基线 `d981deb`，定向 35/35）及收件箱 5 阶段漏斗、主从双栏、滑出抽屉与 4 类弹窗统一（`AUTOUX02`，基线 `17e244e`，定向 39/39），均经双尺寸 Edge `158.0.4370.33` 独立验收通过且零后端/安全边界改动。[AUTOUX01 卡](handoffs/AUTOUX01-20261121-task.md) · [施工](reports/AUTOUX01-20261121-builder.md) · [验收](reports/AUTOUX01-20261121-review.md) · [脚本](../tests/acceptance/autoux01-review-browser.mjs) ｜ [AUTOUX02 卡](handoffs/AUTOUX02-20261121-task.md) · [施工](reports/AUTOUX02-20261121-builder.md) · [验收](reports/AUTOUX02-20261121-review.md) · [脚本](../tests/acceptance/autoux02-review-browser.mjs)

## REVIEW01 每周工作回顾草稿与归档（2026-11-21）

首页「周期回顾」可切换实时查询和自动周报。默认每周一上海时间 09:00 汇总上一完整自然周，先存事实快照，按开关选择是否起草 AI 周报。人工备注和已归档周报受版本保护，可导出 Markdown。周报仅存于自动化档案。

GPT-6.2 Sol High 施工，GPT-6.2 Astra Medium 独立验收。一次合成数据真实调用生成七条事实、一条风险，26 个引用均与快照一致；八个正式和业务文件 SHA-256 保持一致。双尺寸 Edge 操作通过。历史恢复测试夹具的阈值指纹已与原链路对齐，修后本地全量 998/998，三链回放分别为 8/8、12/12、4/4。[独立验收报告](reports/REVIEW01-20261121-review.md)

## F04-08 删除后提取返回 404（2026-11-21）

Raw 删除成功后，标准和深度提取均返回 `404 NOT_FOUND`，任务、草稿和模型请求新增均为 0。提取先受理时，删除继续返回 `409 RAW_ACTIVE_WORK`；现存的受限会议来源继续返回 403。GPT-6.2 Sol High 施工，GPT-6.2 Astra Medium 在独立 TEMP 环境复现了旧版 409，并验证了修后两种操作次序。[独立验收报告](reports/F04-08-20261121-review.md)

## WORKAUTO01 工作事项提醒完成（2026-11-21）

工程提交 `5202f86`。后台每小时扫描到期跟进、久未推进和产品事项待分析的新资料。提醒支持已读、延后、自动消解和按事项跳转。Windows 桌面通知默认开启，上海时间 22:00–08:00 免打扰，单轮默认最多三条，超量合并。扫描不会触发模型或改写事项。

GPT-6.2 Sol High 施工，GPT-6.2 Astra Medium 规划与独立验收。修复 PowerShell 5.1 读取 WinRT 设置为空时中断投递的问题。真实 WinRT 受理了测试通知和四项合并通知，同日复扫零重复；双尺寸 Edge 操作、991/991 全量测试及两套回放通过。工程 CI 的 Node 22 首轮触发已知 F04-08 删除/提取竞态，同提交复跑后 Windows Node 22 和 24 均通过。[独立验收报告](reports/WORKAUTO01-20261121-review.md) · [工程 CI](https://github.com/a805930382123-yper/AIPM-Workspace/actions/runs/44778814872)

