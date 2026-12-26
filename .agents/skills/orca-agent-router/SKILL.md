---
name: orca-agent-router
description: 在 AIPM Workspace 判断 Orca 派发身份、恢复进度、选择 L1–L4 路由、交接施工或组织产品与技术审查时使用。直接咨询不触发跨平台派发。
---

# AIPM Workspace 跨平台协作

按 [项目协作规则](../../../docs/coordination.md#跨平台协作机制) 区分跨平台调度和 Codex 内部角色。用户当前指令优先于技能中的默认流程，仍须遵守系统、开发者与授权边界。

## 0. 入口自检与防递归护栏

任何 Agent（Antigravity 或 Codex）读取本技能时，先判定当前会话身份：

1. **被 Orca 派发的 Worker 会话（提示词含 Orca preamble 的 `Task ID` / `Dispatch ID`）**：
   - 严格锁定为被指派的单一角色（`Antigravity 常规施工 Agent（Gemini Helium High）`、`Codex 施工主 Agent`、`Antigravity 独立审查 Agent` 或 `Codex 独立审查 Agent`）。
   - 不得重新进入顶层跨平台路由或通过 `orca orchestration` 反向调度主协调 Agent 或跨平台派发其他 Agent。
   - **若你是 Antigravity 常规施工 Agent（`Gemini Helium High`）**：在授权范围内完成施工、必要自测并通过 `worker_done` 汇报；如遇复杂度明显跃升、无法解决的技术阻塞或关键功能缺陷，**不得**自行调度 Codex，应立即通过 `ask` 或 `worker_done` 附带完整升级交接信息向 Antigravity 主 Agent 申请升级。
   - **若你是 Codex 施工主 Agent**：可在 Codex 内部按用户级 `$agent-router` 自主拆解并调度 Codex 子 Agent 施工与自测；完成后通过 `worker_done` 汇报；如需将边界清晰的常规子任务交给 `Gemini Helium High`，通过主协调 Agent 转派。
   - **若你是独立审查 Agent（Antigravity 或 Codex）**：仅执行审查并通过 `worker_done` 返回带明确依据的结论与问题清单，不直接修改待验收产物，不发起二次派发。
2. **用户直接发起的 Antigravity 主会话**：
   - 担任 **Antigravity 主 Agent（产品主 Agent 与总协调者）**，执行协作细则中的起始阶段判定、L1–L4 等级判定、Orca 跨平台调度、升级/降级协调与最终成果汇总。
3. **用户直接发起的 Codex 独立会话（无 Orca Worker preamble）**：
   - 遵守项目 `AGENTS.md` 与对应平台规范执行用户当轮任务；**不得**自动通过 Orca 反向调度 Antigravity（除非用户明确要求发起跨平台协作）。

- 状态与恢复按 [只读预检](../../../docs/coordination.md#项目状态预检) 汇报，不修改、不派发、不提交。只要方案时交付方案。
- 涉及派发、交接或审查时查 [协作细则](references/dispatch.md)，按阶段选读分工、定级、升级、启动及验收要求。执行前核实实际平台和模型、预算、合规与授权，禁止未经授权切换额外付费 API 或暴露凭证。
- Codex 内部使用用户级 `$agent-router` 和 [项目覆盖](../../../docs/coordination.md#agent-router-现行规则)。施工和独立审查分属不同实例，按原门禁分别报告本轮缺陷和整个批次。提交、推送、合并、部署及下一批均须明确授权。
