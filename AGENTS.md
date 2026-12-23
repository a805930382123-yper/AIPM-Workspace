# FMCG AI PM Workspace

开发采用逐批交付。先读 `docs/agent-quickstart.md` 与 `docs/status.md` 顶部「当前状态摘要」，再按摘要指向读取当前任务卡（`docs/handoffs/`）及对应路线图（`docs/batches/`）；只读取任务所需模块。完整需求是 `docs/product-spec.md`，有歧义时按章节查询，不在每轮复制全文。

- 工程边界与存储约定：`docs/architecture.md`。
- Agent 调度入口、交接与项目验收门禁：`docs/coordination.md`。
- 验收依据：`docs/acceptance.md`，按本批 ID 阅读。
- 证据存放、仓库体积门禁与测试临时目录约定：`docs/evidence-policy.md`、`docs/testing.md`。
- 主 Agent 决定范围与接口；施工 Agent 改产品代码；验收 Agent 独立检验并写报告。
- 每批只交付当前任务卡；PASS 后才可推进已获用户授权的下一批。当前授权范围以用户最新指令和 docs/status.md 为准。
- Raw 正文不可由 AI 改写。AI 输出只进入草稿；正式 Wiki/Prompt 写入由用户明确操作触发。
- 事实、整理、推断和待确认问题分别存储。失败不得伪装成功；未实测不得标 PASS。
- 产品运行独立于 Codex、Agent CLI、Obsidian。开发协作 Agent 不进入产品运行时。
- 本地数据与密钥不提交。修改已有文件前先检查；多人共享工作区时遵守任务卡的文件所有权。

## Agent Router 入口

本项目现行协作机制为 **Agent Router V2（Orca + Antigravity + Codex 双平台多角色协作）**，沿用并增量扩展原有跨平台路由与 Codex 用户级 `$agent-router`：

- **顶层跨平台总控、L1–L4 四级路由与任意阶段接入**：见项目技能 [`.agents/skills/orca-agent-router/SKILL.md`](.agents/skills/orca-agent-router/SKILL.md) 与 [项目协作规则](docs/coordination.md#跨平台协作机制)。Antigravity 主 Agent 负责产品/方案、难度定级、Orca 调度、升级/降级协调与最终汇总；**Antigravity 常规施工 Agent（`Gemini Helium High`，`--agent antigravity --model gemini-helium --effort high`，独立新会话）**负责范围明确且风险可控的常规施工（L1/L2 及 L4 独立常规子任务）；Codex 负责复杂施工（L3/L4 核心）与独立技术审查；独立 Antigravity / Codex 新会话分别承担产品审查与技术审查；按已有成果从对应起始阶段接入，不重复已完成阶段。
- **Codex 工程侧内部调度**：继续沿用用户级 `$agent-router`（见 [docs/coordination.md#agent-router-现行规则](docs/coordination.md#agent-router-现行规则)）的模型分配、推理强度、A/B 风险评分与 Codex 内部多 Agent 施工规范；**本项目中原由 Astra 承担的全部职责（规划重评、B 模式与 L3/L4 独立技术审查、疑难复核等）现行统一替换为 `GPT-6.3-Astra Medium`（`gpt-6.3-astra` / `medium`）**。
- **防递归与平台边界护栏**：通过 Orca 派发且提示词含 Task/Dispatch ID 的 Worker 会话（Antigravity 常规施工 `Gemini Helium High` / Codex 施工 / 独立审查）严格锁定为被调度角色，禁止重入顶层跨平台路由或反向调度主 Agent；`Gemini Helium High` 常规施工遇高复杂度或技术阻塞须上报 Antigravity 主 Agent 裁决升级至 Codex，不得自行跨平台转派；用户直接在 Codex 发起的非编排会话亦不自动反向调度 Antigravity；严禁以内部子 Agent 或同一会话冒充独立 Worker 或另一平台。
- **资源合规与凭据安全**：模型与平台选型须以入口实际可见型号与创建记录为准，未经用户明确授权不得切换额外付费 API；严禁在仓库、日志或交接材料中保存任何 API Key 等敏感凭据。
- **只读预检与停步门禁**：状态检查与恢复进度仍走 [只读预检](docs/coordination.md#项目状态预检)；用户仅要求方案设计时不自动施工。

## 独立验收结论与证据

每轮主 Agent 独立验收时，必须区分：

1. 本轮施工范围内的缺陷是否修复成功；
2. 当前批次整体是否满足验收标准。

两者必须分别给出结论和证据。若本轮缺陷已关闭但批次仍存在阻塞，应明确记录剩余阻塞原因及下一步建议，不得将局部修复成功视为批次整体验收通过。

每轮验收报告应附实际测试命令、结果摘要以及对应的代码提交标识。

## GitHub 同步（仓库约定与确认门禁）

- 项目仓库：https://github.com/a805930382123-yper/AIPM-Workspace 。`origin` 使用此仓库的 HTTPS Git 地址。
- **确认门禁（优先）**：未经用户明确授权，不得提交（commit）、推送（push）、合并（merge）代码或部署生产环境。状态预检、只读任务或工作树含并行未提交改动时均仅报告差异，不自动同步。
- 经用户当轮明确确认提交后，由主 Agent 检查差异、仅暂存本次授权范围内的文件并提交推送，绝不提交其他正在进行的无关任务内容。
- 本机启用 `.githooks/post-commit`，每次提交后自动向指定 `origin` 推送当前分支。新克隆按 `docs/github-sync.md` 启用。
- 不强制推送、不覆盖远程历史；网络、认证或远程冲突导致同步失败时如实报告，保留本地提交，解决后重试推送。未验证远程提交一致前不得声称同步成功。
- `.env.local`、`workspace/`、依赖、构建目录及临时数据不上传。GitHub 同步不改变当前批次授权或验收结论。
