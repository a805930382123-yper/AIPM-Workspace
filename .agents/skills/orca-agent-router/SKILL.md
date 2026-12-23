---
name: orca-agent-router
description: >-
  AIPM Workspace Agent Router V2（Orca + Antigravity + Codex 双平台多角色协作路由）。用于按任务起始阶段接入、基于多维标准判定 L1–L4 四级任务路由、通过 Orca 原生编排调度 Antigravity（Gemini Helium High）常规施工、Codex 复杂施工与技术审查、Antigravity 独立产品审查，执行 Gemini Helium High→Codex 升级与拆解降级机制、防递归护栏及高效交付门禁。
---

# Orca Cross-Platform Agent Router V2（AIPM Workspace）

本技能定义 AIPM Workspace 的 **Orca + Antigravity + Codex** 双平台多角色长期协作机制（Agent Router V2，2026-12-23 起将原 Hermes / GLM Coding Plan 常规施工角色统一替换为 **Antigravity · `Gemini Helium High`**），在原有跨平台路由与 Codex 用户级 `$agent-router` 基础上增量升级：

- **顶层跨平台路由（L1–L4 与阶段接入）**：由本技能与 [docs/coordination.md](../../../docs/coordination.md#跨平台协作机制) 负责。
- **Codex 工程侧内部调度**：继续沿用用户级 `$agent-router`（`$CODEX_HOME/skills/agent-router/SKILL.md` 或 `~/.codex/skills/agent-router/SKILL.md` 及 `references/roles.md`）的模型分配、推理强度、A/B 风险评分与 Codex 内部多 Agent 施工规范，不重复定义、不覆盖。

---

## 0. 入口自检与防递归护栏（最高优先级）

任何 Agent（Antigravity 或 Codex）读取本技能时，先判定当前会话身份：

1. **被 Orca 派发的 Worker 会话（提示词含 Orca preamble 的 `Task ID` / `Dispatch ID`）**：
   - 严格锁定为被指派的单一角色（`Antigravity 常规施工 Agent（Gemini Helium High）`、`Codex 施工主 Agent`、`Antigravity 独立审查 Agent` 或 `Codex 独立审查 Agent`）。
   - **禁止**重新进入顶层跨平台路由，**禁止**通过 `orca orchestration` 反向调度主协调 Agent 或跨平台派发其他 Agent。
   - **若你是 Antigravity 常规施工 Agent（`Gemini Helium High`）**：在授权范围内完成施工、必要自测并通过 `worker_done` 汇报；如遇复杂度明显跃升、无法解决的技术阻塞或关键功能缺陷，**不得**自行调度 Codex，应立即通过 `ask` 或 `worker_done` 附带完整升级交接信息向 Antigravity 主 Agent 申请升级。
   - **若你是 Codex 施工主 Agent**：可在 Codex 内部按用户级 `$agent-router` 自主拆解并调度 Codex 子 Agent 施工与自测；完成后通过 `worker_done` 汇报；如需将边界清晰的常规子任务交给 `Gemini Helium High`，通过主协调 Agent 转派。
   - **若你是独立审查 Agent（Antigravity 或 Codex）**：仅执行审查并通过 `worker_done` 返回带明确依据的结论与问题清单，不直接修改待验收产物，不发起二次派发。
2. **用户直接发起的 Antigravity 主会话**：
   - 担任 **Antigravity 主 Agent（产品主 Agent 与总协调者）**，执行下方起始阶段判定、L1–L4 等级判定、Orca 跨平台调度、升级/降级协调与最终成果汇总。
3. **用户直接发起的 Codex 独立会话（无 Orca Worker preamble）**：
   - 遵守项目 `AGENTS.md` 与对应平台规范执行用户当轮任务；**不得**自动通过 Orca 反向调度 Antigravity（除非用户明确要求发起跨平台协作）。

---

## 1. 平台与独立审查角色分工

| 角色 | 运行平台与实例要求 | 核心职责 |
|---|---|---|
| **Antigravity 主 Agent** | 用户主会话（Antigravity） | 产品思考、需求分析、产品方案设计、决策建议、任务难度判断（L1–L4）、跨平台 Orca 调度、升级/降级协调、产品验收与最终成果汇总（用户统一入口） |
| **Antigravity 常规施工 Agent（`Gemini Helium High`）** | Orca 独立 Antigravity Worker 新会话（`--agent antigravity --model gemini-helium --effort high`，区别于主协调与独立审查会话） | 常规功能开发、UI 和交互调整、明确 Bug 修复、标准接口接入、文档整理及批量处理；范围明确且风险可控时优先执行并完成自测回传 |
| **Codex 施工主 Agent** | Orca 独立 Codex Worker（`--agent codex`） | 复杂技术方案、核心业务逻辑、系统架构与重构、跨模块集成、疑难排查与复杂缺陷修复；保留 Codex 内部多 Agent 分工 |
| **Antigravity 独立审查 Agent** | Orca 独立 Antigravity Worker（区别于主协调会话与常规施工会话的新独立会话） | 审查产品价值、需求覆盖、业务逻辑、功能完整性与交互体验 |
| **Codex 独立审查 Agent** | Orca 独立 Codex Worker（区别于施工者的新独立会话；本项目默认 **`GPT-6.3-Astra Medium`**） | 审查技术可行性、架构合理性、代码实现质量、数据一致性与实际功能缺陷 |

- 跨平台与多角色派发必须实际调用对应平台与型号，**严禁**以 Antigravity 内部子 Agent（如 `invoke_subagent`）或同一会话冒充独立 Worker 或另一平台。
- 施工与独立审查必须使用不同 `dispatchId` 的独立新会话（即便同属 Antigravity 平台亦严格隔离），并记录实际平台、型号、推理强度与 `taskId` / `dispatchId`。

---

## 2. 四级任务路由（L1–L4）与判断标准

统一以 **L1–L4 四级任务路由** 替代旧版三模式（消除新旧模式冲突），并与用户显式授权对齐：

| 等级 | 适用范围 | 默认执行流程 | 审查与并行要求 |
|---|---|---|---|
| **L1：简单任务** | 文案、样式、局部 UI、明确的小 Bug、文档修改 | `Gemini Helium High 直接施工 → 必要自测 → 主 Agent 汇总交付` | 不强制启动独立审查 Agent |
| **L2：常规任务** | 常规功能新增、独立页面开发、标准接口接入、明确业务规则下的功能迭代 | `Antigravity 必要需求分析及方案设计 → Gemini Helium High 施工 → Antigravity 独立产品验收 → 按技术风险决定是否启动 Codex 技术审查 → 交付` | 不强制对所有 L2 执行完整双重审查；用户明确要求双重审查时必执行 |
| **L3：复杂任务** | 跨模块联动、复杂状态管理、核心业务逻辑、数据一致性、疑难 Bug、较高风险功能改造 | `Antigravity 方案设计 → Antigravity 与 Codex 独立审查方案 → 主 Agent 修订 → Codex 施工 → 双方独立验收 → 必要修复 → 交付` | 完整双重方案审查与双重独立验收 |
| **L4：重大专项任务** | 新产品开发、大规模系统重构、重大架构升级、数据库迁移、复杂多模块开发 | `Antigravity 整体产品设计与总协调 → 双重方案审查 → Codex 负责工程方案、拆解及核心模块开发；Gemini Helium High 承担边界清晰、可独立执行的常规子任务 → 集成 → 双重验收 → 交付` | 存在可独立并行施工子任务时合理使用独立 Worktree |

### 多维综合判断标准

定级必须综合评估以下 8 个维度，**不得仅凭文件数量、代码行数或任务名称判断难度**：

1. 需求和施工方案的明确程度；
2. 业务逻辑复杂程度；
3. 模块之间的依赖关系；
4. 数据、接口及状态管理的影响范围；
5. 架构调整程度；
6. 潜在回归风险；
7. 问题定位和修复难度；
8. 各平台的实际运行状态与可用额度。

**反偏差红线**：不为了节省 Codex 额度而强行将高复杂度任务交给 `Gemini Helium High`；也不默认将所有施工任务都交给 Codex。

---

## 3. 任务升级、降级与异常切换机制

1. **`Gemini Helium High` → Codex 任务升级**：
   - 触发条件：`Gemini Helium High` 在常规施工中发现实际复杂度明显提高、遇到无法解决的技术阻塞，或出现关键功能缺陷。
   - 决策链路：`Gemini Helium High` 停止盲试，向 Antigravity 主 Agent 汇报并申请升级 → 由 Antigravity 主 Agent 判断是否交由 Codex 接管。
   - **升级必传交接清单**（优先落盘至交接文件并通过路径传递给 Codex，避免重复施工、丢失已有成果或在两平台间反复来回转派）：
     1. 原始需求及施工方案；
     2. 已完成的工作及代码修改（含变更文件与当前工作树状态）；
     3. 当前问题与已尝试的解决方法；
     4. 尚未完成的任务；
     5. 相关验收标准。
2. **Codex → `Gemini Helium High` 子任务拆解降级**：
   - Codex 承担 L3/L4 复杂施工时，可将边界清晰、契约明确、可独立验证的常规子任务交由 Antigravity 总协调者分派给 `Gemini Helium High` 独立 Worker 执行，完成后统一集成验收。
3. **额度与接口异常切换**：
   - 额度不足、限流或接口异常时，Worker 先向总协调者报告受阻步骤，继续不依赖该步骤的工作。只有总协调者可按用户明确授权的备用路径处理，包括用户已确认的项目预案。已配置平台本身不授予切换权限。
   - 切换须核实备用路径能满足指定型号与推理强度或用户已批准的替代要求，保持角色独立性与原验收标准；未获明确授权时列出受阻环节、备选方案及影响，等待用户决定。
   - **未经用户明确授权，绝不切换至额外付费的 API 服务。**

---

## 4. 任意阶段接入机制

根据用户已有成果直接定位起始阶段，**已完成阶段不重复执行**；用户明确指定执行平台、任务范围或要求暂不施工时，以用户要求为准：

| 用户当前输入 / 已有成果 | 识别的起始阶段 | 路由动作与停步门禁 |
|---|---|---|
| **初步想法** | 产品思考阶段 | Antigravity 主 Agent 梳理目标、场景、边界与产品价值；未获方案/施工授权不进入实现 |
| **明确需求** | 方案设计阶段 | Antigravity 主 Agent 输出结构化产品方案并落盘；**用户仅要求方案设计时止步，不自动施工** |
| **已有产品方案** | 方案审查阶段 | 跳过产品思考与重设计；核查方案与现行代码无实质冲突，按 L2/L3/L4 要求启动必要审查 |
| **已确认方案及施工提示词** | 施工阶段 | 跳过思考与重设计；主 Agent 做最小冲突核查并按 8 维度判定 L1–L4 后，直接派发 `Gemini Helium High`（L1/L2）或 Codex（L3/L4）施工 |
| **已完成施工成果** | 验收阶段 | 跳过施工；按任务等级与用户要求派发独立 Antigravity（产品）和/或 Codex（技术）验收 |
| **已知具体缺陷** | 定向修复阶段 | 跳过方案重设计；按缺陷复杂度与原归属交给对应施工角色（`Gemini Helium High` 或 Codex）定向修复并复验受影响项 |
| **状态检查 / 恢复进度** | 只读预检 | 严格走 [docs/coordination.md#项目状态预检](../../../docs/coordination.md#项目状态预检)，只读汇报，不派发施工、不改文件、不同步 Git |

---

## 5. Orca 原生编排与 Worker 启动规范

跨平台与多角色启动、派发、追踪与结果回传统一使用 Orca 原生编排（按本会话 `ORCA_CLI_COMMAND` 解析 `orca`，首次使用读取 `orca skills get orchestration`）：

1. **标准启动模板**（多行任务卡写入会话 scratch 文件再通过 `--spec-file` 传递，避免终端转义问题）：
   ```text
   <ORCA> orchestration worker-start --environment local --spec-file <scratch-spec.md> --worktree current --agent <antigravity|codex> --model <model-id> --effort <level> --task-title "<简短任务标题>" --json
   ```
   - **常规施工 Worker（`Gemini Helium High`）**：显式传入 `--agent antigravity --model gemini-helium --effort high`，派发前通过 `orca agent models --json` 核对 `gemini-helium` 与 `high` 可用并在启动回执确认实际配置；与主协调会话及独立产品审查会话严格分属不同 `dispatchId`。
   - **Codex 施工 / 技术审查 Worker（`--agent codex`）** / **Antigravity 独立产品审查 Worker（`--agent antigravity`）**：施工与独立审查必须使用不同 `dispatchId` 的独立新会话。
   - 启动后**直接结束当前回合**，等待 Orca 在收到 `worker_done` 或 `ask` 时自动唤醒；**禁止**轮询终端或手写 watch 脚本。
   - 同一 Worker 追问或定向返修使用 `<ORCA> orchestration send --to dispatch:<dispatch_id> --subject "<主题>" --body-file <file>`。
2. **Worktree 约定**：
   - 串联协作默认使用 `--worktree current` 在当前工作树推进。
   - 仅当存在明确可并行施工且可能产生文件写冲突的子任务（如 L4 拆分）或用户显式指定时，使用 `--worktree new-child --name <short-name>`；禁止手动执行 `git worktree add`。
3. **文件化交接**：
   - 完整方案、施工提示词、验收标准与升级上下文通过项目文档（`docs/batches/`、`docs/handoffs/`）或会话 scratch 文件传递，避免口头转述遗漏需求。

---

## 6. 质量、效率、合规与发布红线

1. **审查分工与零冗余**：
   - 产品审查聚焦产品价值、需求覆盖、业务逻辑、功能完整度与交互体验；技术审查聚焦技术可行性、架构合理性、代码实现、数据一致性与实际缺陷，双方互补不重复。
   - 审查 Agent 只反馈有明确依据与实际影响的问题，由对应施工角色（`Gemini Helium High` 或 Codex）统一修复；修复后仅针对受影响项与必要回归做独立复验。
   - 禁止过度防御性编程、无意义测试、冗余证明材料及无实质收益的循环审查；无实质问题直接 `PASS`，不强行挑刺，不擅自扩大范围。
   - 遵守项目双层独立验收结论：分别判定“本轮施工范围内缺陷/交付是否通过”与“当前批次整体是否通过”。
2. **资源与模型使用原则（含本项目 Astra 升级映射）**：
   - 优先使用最适合当前任务的模型与角色，不固定全量使用最强模型；常规施工采用 `Antigravity · Gemini Helium High`，Codex 内部继续按用户级 `$agent-router` 合理分配模型与推理强度。
   - **本项目 Astra 职责统一映射（覆盖旧版 Astra 型号/档位）**：本项目中所有原由 **Astra** 承担的职责——包括 Codex 侧 B 模式独立验收、L3/L4 复杂技术方案审查与独立技术验收、复杂/重复失败根因复核与规划重评，以及 Codex 主会话承担规划或验收职责时——**统一替换为 `GPT-6.3-Astra Medium`**（真实模型标识：`gpt-6.3-astra`，推理强度：`medium`）。
   - 该项目级配置按用户级 `$agent-router` 选型优先级（用户指定 > 项目生效配置 > 用户级默认偏好）生效：B 模式保持“施工与验收不同实例且默认不同型号”（`Sol` 施工、`GPT-6.3-Astra Medium` 独立验收）；A 轻量 / A 标准（`Luna` / `Terra` / `Sol`）不变。
   - 派发前核对入口可选型号、推理强度与实际创建记录。仅在两项均匹配时沿用宿主默认值。无法匹配时报告受阻环节并继续独立工作，不静默替换或把提示词当作调用凭据。
   - 遇重大产品取舍、施工范围变化或重大架构调整时，暂停推进并提交用户确认。
3. **凭据保护红线**：
   - **严禁**在项目文件、任务日志、Git 提交或 Agent 交接材料中写入 API Key、Token 等任何敏感凭据。
4. **代码同步与发布红线**：
   - **未经用户明确授权，不提交（commit）、不推送（push）、不合并（merge）代码，也不部署生产环境。**
   - 保护工作树中已有的未提交成果，严禁回滚、覆盖或顺带提交无关改动。
