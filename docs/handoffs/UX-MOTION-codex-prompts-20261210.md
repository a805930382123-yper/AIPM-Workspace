# UX01–UX03 Codex 启动提示词汇总

本文件汇总工作台视觉与丝滑交互升级系列（`UX01 → UX02 → UX03`）各批次可直接复制发给 Codex 的启动提示词。

- **路线图**：[UX-MOTION-ROADMAP-20261210.md](../batches/UX-MOTION-ROADMAP-20261210.md)
- **任务卡**：[UX01](UX01-20261210-task.md) · [UX02](UX02-20261210-task.md) · [UX03](UX03-20261210-task.md)
- **执行原则**：逐批启动，每批须由独立验收者签发整体 `PASS` 并获用户确认后，再发出下一批提示词。

---

## 批次 1：UX01（视觉 Token + Motion 底座 + 全局壳层）

```text
请先按本项目 AGENTS.md、docs/coordination.md 与 Codex 用户级 $agent-router 规则进入已授权批次执行，不要自行扩大范围。

本次明确授权执行：UX01 批次。
请先读取以下规划与任务卡：
1. docs/batches/UX-MOTION-ROADMAP-20261210.md
2. docs/handoffs/UX01-20261210-task.md
3. docs/agent-quickstart.md、docs/status.md（当前状态摘要）与 docs/testing.md

用户已明确授权事项：
- 视觉方向采用方案 A（暖灰石色画布、纯白大圆角浮层卡片、同心内圆角、柔和弥散阴影、深炭黑主按钮），并与原有 AIPM 工作台样式及品牌紫点缀做好平衡；存在取舍冲突时以方案 A 为准。
- 授权本批执行 `npm.cmd install motion` 安装 `motion`（`motion/react`）作为前端动效底座。
- 仅交付 UX01（U1-01 ～ U1-05），严禁修改后端 `server/`、`services/` 及其他业务页面，产品真实模型请求为 0。

执行与验收要求：
- 严格遵守 $agent-router 评分与施工/独立验收分离机制（不同实例、默认不同模型）；施工交接并停写后，由独立验收者完成定向与全量检查（`typecheck`、`format:check`、`lint`、`guard`、`test`、`build`）以及隔离临时目录、阻断外网的真实 Edge 双视口（`1440×900` 与 `390×844`）实测。
- 动效原语必须在 `jsdom` 单测与 `prefers-reduced-motion: reduce` 下安全退化，确保既有全量单测零回归、`QuickCaptureDialog` 与侧栏导航按钮 `textContent` 及焦点管理不破坏。
- 独立验收报告须区分「本轮施工范围内结论」与「UX01 批次整体结论」并核对文件 SHA-256。
- UX01 整体 PASS 后由主 Agent 更新 `docs/status.md` 并按项目授权提交推送，然后汇报并停止，等待我确认后再决定是否启动 UX02。
```

---

## 批次 2：UX02（首页 + 本周计划 + 自动化中心）

> 前置条件：`UX01` 已独立验收 `PASS` 且已确认视觉与交互手感。

```text
请先按本项目 AGENTS.md、docs/coordination.md 与 Codex 用户级 $agent-router 规则核对 UX01 已验收 PASS 的最新 main 基线，再进入已授权批次执行。

本次明确授权执行：UX02 批次。
请先读取以下规划与任务卡：
1. docs/batches/UX-MOTION-ROADMAP-20261210.md
2. docs/handoffs/UX02-20261210-task.md
3. docs/status.md（当前状态摘要）及 UX01 的 `app/motion/` 原语导出

本批范围与红线：
- 基于 UX01 沉淀的 `app/motion/` 与暖石设计 Token，交付 U2-01 ～ U2-05：首页统计卡与「本周计划」分段 SVG 环形进度环、周期回顾双 Tab 共享滑块、跨产品周计划任务列表平滑重排与悬浮反馈条、自动化中心 3-Tab/收件箱 5 阶段漏斗/候选与提醒行收起 + 悬浮反馈、4 类弹窗 `MotionDialog` 与运行详情 `MotionDrawer` 弹簧抽屉。
- 严禁修改后端 `server/`、`services/`、轮询守卫与 `X-FMCG-Automation-Token` 安全写入边界；严禁提前改动属于 UX03 的页面；产品真实模型请求为 0。
- 严格保留既有单测的 fetch mock 请求次数断言、自动化 3 条深链路由与运行详情抽屉 `Tab`/`Shift+Tab` 焦点陷阱和 `Escape` 精准回焦。

执行与验收要求：
- 严格执行施工与独立验收分离；完成定向与全量工程门禁（`typecheck`、`format:check`、`lint`、`guard`、`test`、`build`）以及隔离临时目录、阻断外网的真实 Edge 双视口（`1440×900` 与 `390×844`）全交互实测，确保 `scrollWidth <= innerWidth` 且零控制台/页面/HTTP 错误。
- 独立报告须给出双层结论并核对文件 SHA-256；UX02 整体 PASS 后由主 Agent 更新 `docs/status.md`、提交并推送，汇报后停止等待我确认是否启动 UX03。
```

---

## 批次 3：UX03（知识库问答 + 产品构想 + 草稿审阅 + 全站收口）

> 前置条件：`UX02` 已独立验收 `PASS` 且已确认启动收官批。

```text
请先按本项目 AGENTS.md、docs/coordination.md 与 Codex 用户级 $agent-router 规则核对 UX02 已验收 PASS 的最新 main 基线，再进入已授权批次执行。

本次明确授权执行：UX03 批次（工作台交互升级收官批）。
请先读取以下规划与任务卡：
1. docs/batches/UX-MOTION-ROADMAP-20261210.md
2. docs/handoffs/UX03-20261210-task.md
3. docs/status.md（当前状态摘要）与 docs/testing.md

本批范围与红线：
- 交付 U3-01 ～ U3-05：知识库问答阶段 `BlurSwap` 衔接、回答光学虚焦渐显与来源微胶囊/`SmoothCollapse` 溯源展开；产品构想 5 区共享滑块、AI 草稿逐条采纳/忽略平滑补位与差异对比精修；草稿审阅与知识工作流列表反馈；Raw/会议档案/工作事项/Prompt 工作台的弹窗（`MotionDialog`）、会议历史抽屉（`MotionDrawer`）、多 Tab 滑块与 Prompt 复制按钮行内 `已复制` 虚焦切换。
- 严禁修改后端 `server/`、`services/`；严禁弱化 Raw 原文不可被 AI 改写、正式 Wiki/Prompt 人工确认门禁、产品构想未保存脏状态守卫、受限来源保护及会议纪要历史抽屉 `Escape` 返回「此份纪要更多操作」summary 的焦点契约；产品真实模型请求为 0。

执行与验收要求：
- 严格执行施工与独立验收分离；完成定向回归、完整 `npm.cmd run check`、三条离线 `eval`、`npm.cmd run hygiene` 及隔离临时目录、阻断外网的真实 Edge 双视口（`1440×900` 与 `390×844`）全站贯通实测。
- 独立报告须给出双层结论并核对文件 SHA-256；UX03 整体 PASS 后由主 Agent 更新 `docs/status.md`（注意 ≤ 24 KiB 门禁）、提交推送并核验远端 Windows Node 22/24 CI，汇报整系列 UX01–UX03 收官结果后停止。
```
