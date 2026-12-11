# 工作台视觉与丝滑交互升级路线图（UX01–UX03）

## 背景与用户决策（2026-12-10）

参考 `@dev_ya`（Yanis Lebzar）基于 `motion`（`@motiondotdev`）制作的微交互标杆，用户已明确 3 项决定：

1. **视觉方向（方案 A 为基、与既有工作台取得平衡）**：采用暖灰石色画布、纯白大圆角浮层卡片、同心内圆角、柔和弥散阴影与高对比深炭黑主操作，同时保留原有 AIPM 品牌辨识度与克制紫色语义点缀，确保业务信息密度与可读性不下降；出现取舍冲突时以方案 A 为准。
2. **动效底座**：授权安装 `motion`（`motion/react`），以临界阻尼弹簧、共享 `layoutId` 滑块、列表 `layout` 重排与光学虚焦淡变（`blur + opacity`）取代硬切。
3. **分批交付与执行方式**：按 `UX01 → UX02 → UX03` 逐批交由 Codex 按 `$agent-router` 闭环施工与独立验收；每批独立验收 PASS 后汇报并等待用户确认，不自动启动下一批。

规划基线：`main` `0dd2899869d7bb7d59a6d0d4baf6684dd561f5dc`。各批次 Codex 启动提示词汇总见 [UX-MOTION-codex-prompts-20261210.md](../handoffs/UX-MOTION-codex-prompts-20261210.md)。全系列均为纯前端视觉与交互升级，**不修改后端 API（`server/`、`services/`）、不修改持久化数据结构、不放宽 Raw 不可由 AI 改写或正式 Wiki/Prompt 人工确认门禁、产品真实模型请求为 0**。

## 分批交付计划

| 批次 | 交付内容 | 暂定评分 | 进入条件 |
|---|---|---|---|
| [UX01 视觉 Token、Motion 底座与全局壳层](../handoffs/UX01-20261210-task.md) | 安装 `motion`；建立暖石+炭黑+克制紫蓝设计 Token 与圆角/投影层级；沉淀 `app/motion/` 7 个复用原语；升级侧栏 `layoutId` 滑块、顶栏面包屑过渡、主视口切换与「快速记一条」弹窗 | `0/1/1/0 = 2`，A 标准 | 用户已授权（首批） |
| [UX02 首页、本周计划与自动化中心](../handoffs/UX02-20261210-task.md) | 首页与本周计划卡片接入分段环形进度环与滚动数字；周计划任务勾选/处理平滑重排；周期回顾与自动化 3-Tab/收件箱漏斗共享滑块；候选与提醒行平滑收起 + 深色悬浮反馈条；自动化 4 类弹窗与运行详情弹簧抽屉 | 暂定 `0/1/1/0 = 2`，A 标准 | UX01 独立验收 PASS 且获用户确认 |
| [UX03 知识库问答、产品构想、草稿审阅与全站收口](../handoffs/UX03-20261210-task.md) | Wiki 问答阶段虚焦衔接与来源微胶囊；产品构想 5 区滑块与 AI 草稿逐条采纳/Diff 过渡；草稿审阅与知识工作流列表补位；Raw/会议/工作事项/Prompt 弹窗抽屉与复制反馈全站一致化 | 暂定 `0/1/1/0 = 2`，A 标准 | UX02 独立验收 PASS 且获用户确认 |

## 共同工程红线

1. **零业务边界回归**：不改持久化格式、不改人工确认门禁、不增加未预期网络请求、不触碰正式 `workspace/` 与 `.env.local`。
2. **无障碍与性能**：顶层统一接入 `<MotionConfig reducedMotion="user">`，CSS 保留 `@media (prefers-reduced-motion: reduce)`；优先使用 `transform` / `opacity` / `filter` 合成层动画，长列表（>50 条）克制使用全量 `layout` 防止掉帧。
3. **测试确定性**：`jsdom` 测试环境下动效自动退化为瞬时渲染（无退出残留节点），确保既有 1,298+ 单测与新增 UI 测试零闪烁通过。
4. **双视口零溢出**：每批独立验收均须在隔离 `os.tmpdir()` 与随机回环端口下启动真实生产构建，使用真实 Edge 在 `1440×900` 与 `390×844` 验证 `scrollWidth <= innerWidth`、`pageErrors: []`、`consoleErrors: []`、`externalRequests === 0`。
5. **证据与体积门禁**：遵守 [evidence-policy.md](../evidence-policy.md) 与 [testing.md](../testing.md)，报告与脚本严禁包含本机绝对路径或密钥。
